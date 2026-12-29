import * as FileSystem from 'expo-file-system/legacy';
import { getDatabase } from '@/db/client';
import { canApplySuggestion } from '@/domain/adjustments';
import { newId } from '@/lib/id';
import { MEDIA_DIRS } from '@/lib/media';
import { findDurations } from '@/lib/stepTimers';
import type {
  CookLog,
  Ingredient,
  IngredientAmountMode,
  RecipeAdjustment,
  RecipeAdjustmentStatus,
  RecipeAdjustmentSuggestion,
  Recipe,
  RecipeVersion,
  RecipeListItem,
  SourceType,
  Step,
} from '@/types/recipe';
import type * as SQLite from 'expo-sqlite';

type RecipeRow = {
  id: string;
  title: string;
  source_url: string;
  source_type: SourceType;
  main_image_uri: string | null;
  base_servings: number;
  last_servings: number | null;
  is_favorite: number;
  want_to_cook: number;
  is_archived: number;
  cuisine: string | null;
  created_at: string;
  updated_at: string;
};

type IngredientRow = {
  id: string;
  recipe_id: string;
  quantity: number;
  unit: string | null;
  name: string;
  notes: string | null;
  scalable: number;
  amount_mode: IngredientAmountMode;
  is_section_heading: number;
  sort_order: number;
};

type StepRow = {
  id: string;
  recipe_id: string;
  order_idx: number;
  instruction: string;
  scalable_quantities_json: string;
};

type CookLogRow = {
  id: string;
  recipe_id: string;
  cooked_at: string;
  photo_uri: string | null;
  notes: string | null;
  rating: number | null;
  created_at: string;
};

type RecipeAdjustmentRow = {
  id: string;
  recipe_id: string;
  cook_log_id: string;
  status: RecipeAdjustmentStatus;
  suggestions_json: string;
  created_at: string;
  applied_at: string | null;
};

type RecipeVersionRow = {
  id: string;
  recipe_id: string;
  label: string;
  snapshot_json: string;
  created_at: string;
};

type QueuedAiActionRow = {
  id: string;
  action_type: 'cook_log_adjustment';
  payload_json: string;
  created_at: string;
  attempts: number;
  last_error: string | null;
};

function mapIngredient(r: IngredientRow): Ingredient {
  return {
    id: r.id,
    quantity: r.quantity,
    unit: r.unit,
    name: r.name,
    notes: r.notes ?? undefined,
    scalable: r.scalable !== 0,
    amountMode: r.amount_mode,
    isSectionHeading: r.is_section_heading === 1,
    sortOrder: r.sort_order,
  };
}

function mapStep(r: StepRow): Step {
  let scalableQuantities: Step['scalableQuantities'] = [];
  try {
    scalableQuantities = JSON.parse(r.scalable_quantities_json) ?? [];
  } catch {
    scalableQuantities = [];
  }
  return {
    id: r.id,
    order: r.order_idx,
    instruction: r.instruction,
    scalableQuantities,
  };
}

function mapCookLog(r: CookLogRow): CookLog {
  return {
    id: r.id,
    recipeId: r.recipe_id,
    cookedAt: r.cooked_at,
    photoUri: r.photo_uri ?? undefined,
    notes: r.notes ?? undefined,
    rating: r.rating ?? undefined,
    createdAt: r.created_at,
  };
}

function parseRecipeAdjustmentSuggestions(
  json: string
): RecipeAdjustmentSuggestion[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? (parsed as RecipeAdjustmentSuggestion[]) : [];
  } catch {
    return [];
  }
}

function mapRecipeAdjustment(r: RecipeAdjustmentRow): RecipeAdjustment {
  return {
    id: r.id,
    recipeId: r.recipe_id,
    cookLogId: r.cook_log_id,
    status: r.status,
    suggestions: parseRecipeAdjustmentSuggestions(r.suggestions_json),
    createdAt: r.created_at,
  };
}

function mapRecipeVersion(r: Omit<RecipeVersionRow, 'snapshot_json'>): RecipeVersion {
  return {
    id: r.id,
    recipeId: r.recipe_id,
    label: r.label,
    createdAt: r.created_at,
  };
}

async function loadTagsForRecipe(
  db: SQLite.SQLiteDatabase,
  recipeId: string
): Promise<string[]> {
  const rows = await db.getAllAsync<{ name: string }>(
    `SELECT t.name as name FROM recipe_tags rt
     JOIN tags t ON t.id = rt.tag_id
     WHERE rt.recipe_id = ?
     ORDER BY t.name COLLATE NOCASE`,
    [recipeId]
  );
  return rows.map((r) => r.name);
}

/**
 * Each version is a full copy of the recipe and goes into every backup, so only
 * the newest are kept.
 */
const MAX_VERSIONS_PER_RECIPE = 20;

/** Step text for many recipes at once, for the `mins<n` search filter. */
async function loadStepInstructionsForRecipes(
  db: SQLite.SQLiteDatabase,
  recipeIds: string[]
): Promise<Map<string, string[]>> {
  const byRecipe = new Map<string, string[]>();
  const rows = await db.getAllAsync<{ recipe_id: string; instruction: string }>(
    `SELECT recipe_id, instruction
     FROM steps
     WHERE recipe_id IN (${recipeIds.map(() => '?').join(',')})
     ORDER BY order_idx, id`,
    recipeIds
  );
  for (const row of rows) {
    const existing = byRecipe.get(row.recipe_id);
    if (existing) existing.push(row.instruction);
    else byRecipe.set(row.recipe_id, [row.instruction]);
  }
  return byRecipe;
}

/**
 * Drops tags no recipe references any more. Without this the filter list keeps
 * showing tags whose last recipe was deleted.
 */
async function deleteOrphanTags(db: SQLite.SQLiteDatabase): Promise<void> {
  await db.runAsync(
    `DELETE FROM tags
     WHERE NOT EXISTS (
       SELECT 1 FROM recipe_tags rt WHERE rt.tag_id = tags.id
     )`
  );
}

function toDraft(recipe: Recipe): Omit<Recipe, 'cookLogs'> {
  const { cookLogs: _cookLogs, lastServings: _lastServings, ...draft } = recipe;
  return draft;
}

async function deleteUriIfUnreferenced(
  db: SQLite.SQLiteDatabase,
  uri: string | null | undefined
): Promise<void> {
  if (!uri) return;
  const row = await db.getFirstAsync<{ used: number }>(
    `SELECT EXISTS (SELECT 1 FROM recipes WHERE main_image_uri = ?)
         OR EXISTS (SELECT 1 FROM cook_logs WHERE photo_uri = ?) AS used`,
    [uri, uri]
  );
  if (row?.used) return;
  try {
    await FileSystem.deleteAsync(uri, { idempotent: true });
  } catch {
    // "Clean up unused photos" in Settings removes a file left behind here.
  }
}

type PendingVersionSnapshot = RecipeVersion & { snapshotJson: string };

/**
 * Reads the current recipe so a snapshot can be written later. Deliberately
 * separate from the write: reads go through the shared connection, and calling
 * this from inside an exclusive transaction (which owns its own connection)
 * would read across connections.
 */
async function buildRecipeVersionSnapshot(
  recipeId: string,
  label: string
): Promise<PendingVersionSnapshot | null> {
  const currentRecipe = await getRecipeById(recipeId);
  if (!currentRecipe) return null;
  return {
    id: newId(),
    recipeId,
    label,
    snapshotJson: JSON.stringify(toDraft(currentRecipe)),
    createdAt: new Date().toISOString(),
  };
}

async function writeRecipeVersionSnapshot(
  db: SQLite.SQLiteDatabase,
  snapshot: PendingVersionSnapshot
): Promise<void> {
  const { recipeId } = snapshot;
  await db.runAsync(
    `INSERT INTO recipe_versions (id, recipe_id, label, snapshot_json, created_at)
     VALUES (?, ?, ?, ?, ?)`,
    [snapshot.id, recipeId, snapshot.label, snapshot.snapshotJson, snapshot.createdAt]
  );
  await db.runAsync(
    `DELETE FROM recipe_versions
     WHERE recipe_id = ?
       AND id NOT IN (
         SELECT id FROM recipe_versions
         WHERE recipe_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT ?
       )`,
    [recipeId, recipeId, MAX_VERSIONS_PER_RECIPE]
  );
}

export async function getRecipeById(id: string): Promise<Recipe | null> {
  const db = await getDatabase();
  const r = await db.getFirstAsync<RecipeRow>(
    'SELECT * FROM recipes WHERE id = ?',
    [id]
  );
  if (!r) return null;
  const ingRows = await db.getAllAsync<IngredientRow>(
    'SELECT * FROM ingredients WHERE recipe_id = ? ORDER BY sort_order, id',
    [id]
  );
  const stepRows = await db.getAllAsync<StepRow>(
    'SELECT * FROM steps WHERE recipe_id = ? ORDER BY order_idx, id',
    [id]
  );
  const logs = await db.getAllAsync<CookLogRow>(
    'SELECT * FROM cook_logs WHERE recipe_id = ? ORDER BY cooked_at DESC, created_at DESC',
    [id]
  );
  const tags = await loadTagsForRecipe(db, id);
  return {
    id: r.id,
    title: r.title,
    sourceUrl: r.source_url,
    sourceType: r.source_type,
    mainImageUri: r.main_image_uri ?? undefined,
    baseServings: r.base_servings,
    lastServings: r.last_servings ?? undefined,
    isFavorite: r.is_favorite === 1,
    wantToCook: r.want_to_cook === 1,
    isArchived: r.is_archived === 1,
    cuisine: r.cuisine ?? undefined,
    ingredients: ingRows.map(mapIngredient),
    steps: stepRows.map(mapStep),
    tags,
    cookLogs: logs.map(mapCookLog),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export type LibrarySort =
  | 'recent_added'
  | 'recent_cooked'
  | 'most_cooked'
  | 'title';

export type LibraryFilter =
  | { type: 'none' }
  | { type: 'tag'; tag: string }
  | { type: 'cuisine'; cuisine: string }
  | { type: 'recently_cooked' }
  | { type: 'never_cooked' }
  | { type: 'favorite' }
  | { type: 'want_to_cook' }
  | { type: 'archived' };

export function getLibraryOrderBy(sort: LibrarySort): string {
  const pinned = 'r.is_favorite DESC, r.want_to_cook DESC';
  if (sort === 'recent_added') {
    return `${pinned}, r.updated_at DESC`;
  }
  if (sort === 'title') {
    return `${pinned}, r.title COLLATE NOCASE ASC`;
  }
  if (sort === 'most_cooked') {
    return `${pinned}, cook_count DESC, r.updated_at DESC`;
  }
  return `${pinned}, (last_cooked_at IS NULL) ASC, last_cooked_at DESC, r.updated_at DESC`;
}

type SearchMinutesFilter = {
  op: '<' | '<=' | '>' | '>=' | '=';
  value: number;
};

type ParsedSearchQuery = {
  textTerms: string[];
  includeIngredients: string[];
  excludeIngredients: string[];
  includeTags: string[];
  excludeTags: string[];
  includeCuisine: string[];
  excludeCuisine: string[];
  flags: {
    favorite?: boolean;
    wantToCook?: boolean;
    archived?: boolean;
    cooked?: boolean;
  };
  minutes?: SearchMinutesFilter;
};

function tokenizeSearchQuery(raw: string): string[] {
  const tokens = raw.match(/"([^"]+)"|\S+/g) ?? [];
  return tokens.map((token) =>
    token.startsWith('"') && token.endsWith('"') ? token.slice(1, -1) : token
  );
}

function parseMinutesFilter(token: string): SearchMinutesFilter | undefined {
  const match = token.match(/^mins?(<=|>=|=|<|>)(\d+)$/i);
  if (!match) return undefined;
  return {
    op: match[1] as SearchMinutesFilter['op'],
    value: Number(match[2]),
  };
}

const SEARCH_PREFIXES = [
  ['has:', 'includeIngredients'],
  ['no:', 'excludeIngredients'],
  ['tag:', 'includeTags'],
  ['-tag:', 'excludeTags'],
  ['cuisine:', 'includeCuisine'],
  ['-cuisine:', 'excludeCuisine'],
] as const;

const SEARCH_FLAGS = new Map<string, ParsedSearchQuery['flags']>([
  ['is:favorite', { favorite: true }],
  ['is:want', { wantToCook: true }],
  ['is:archived', { archived: true }],
  ['is:cooked', { cooked: true }],
  ['is:uncooked', { cooked: false }],
]);

export function parseSearchQuery(query: string): ParsedSearchQuery {
  const parsed: ParsedSearchQuery = {
    textTerms: [],
    includeIngredients: [],
    excludeIngredients: [],
    includeTags: [],
    excludeTags: [],
    includeCuisine: [],
    excludeCuisine: [],
    flags: {},
  };
  for (const token of tokenizeSearchQuery(query.trim())) {
    const lower = token.toLowerCase();
    const minutes = parseMinutesFilter(lower);
    if (minutes) {
      parsed.minutes = minutes;
      continue;
    }
    const prefixed = SEARCH_PREFIXES.find(([prefix]) => lower.startsWith(prefix));
    if (prefixed) {
      const [prefix, key] = prefixed;
      const value = token.slice(prefix.length).trim();
      if (value) parsed[key].push(value);
      continue;
    }
    const flag = SEARCH_FLAGS.get(lower);
    if (flag) Object.assign(parsed.flags, flag);
    else parsed.textTerms.push(token);
  }
  return parsed;
}

/** A range counts as its middle. Seconds are too short to matter here. */
export function estimateStepMinutes(instruction: string): number {
  return findDurations(instruction)
    .filter(({ unit }) => unit !== 's')
    .reduce(
      (total, { min, max, unit }) =>
        total + Math.round(((min + max) / 2) * (unit === 'h' ? 60 : 1)),
      0
    );
}

const MINUTES_COMPARE: Record<
  SearchMinutesFilter['op'],
  (minutes: number, value: number) => boolean
> = {
  '<': (minutes, value) => minutes < value,
  '<=': (minutes, value) => minutes <= value,
  '>': (minutes, value) => minutes > value,
  '>=': (minutes, value) => minutes >= value,
  '=': (minutes, value) => minutes === value,
};

const HAS_INGREDIENT = `EXISTS (
  SELECT 1 FROM ingredients i WHERE i.recipe_id = r.id AND lower(i.name) LIKE ?
)`;
const HAS_TAG = `EXISTS (
  SELECT 1 FROM recipe_tags rt JOIN tags t ON t.id = rt.tag_id
  WHERE rt.recipe_id = r.id AND lower(t.name) LIKE ?
)`;
const HAS_CUISINE = `lower(ifnull(r.cuisine, '')) LIKE ?`;
const HAS_COOK_LOG = `EXISTS (SELECT 1 FROM cook_logs c WHERE c.recipe_id = r.id)`;

export async function listRecipeCards(
  query: string,
  filter: LibraryFilter,
  sort: LibrarySort
): Promise<RecipeListItem[]> {
  const db = await getDatabase();
  const parsedSearch = parseSearchQuery(query);
  const archived = parsedSearch.flags.archived || filter.type === 'archived';

  let sql = `
    SELECT
      r.id,
      r.title,
      r.cuisine,
      r.is_favorite,
      r.want_to_cook,
      COALESCE(
        r.main_image_uri,
        (SELECT photo_uri FROM cook_logs cl WHERE cl.recipe_id = r.id AND cl.photo_uri IS NOT NULL ORDER BY cl.cooked_at DESC, cl.created_at DESC LIMIT 1)
      ) AS hero_uri,
      (SELECT COUNT(*) FROM cook_logs cl2 WHERE cl2.recipe_id = r.id) AS cook_count,
      (SELECT MAX(cooked_at) FROM cook_logs cl3 WHERE cl3.recipe_id = r.id) AS last_cooked_at
    FROM recipes r
    WHERE r.is_archived = ${archived ? 1 : 0}
  `;
  const params: string[] = [];

  const clauses: [clause: string, terms: string[]][] = [
    [
      `(lower(r.title) LIKE ? OR ${HAS_CUISINE} OR ${HAS_INGREDIENT} OR ${HAS_TAG})`,
      parsedSearch.textTerms,
    ],
    [HAS_INGREDIENT, parsedSearch.includeIngredients],
    [`NOT ${HAS_INGREDIENT}`, parsedSearch.excludeIngredients],
    [HAS_TAG, parsedSearch.includeTags],
    [`NOT ${HAS_TAG}`, parsedSearch.excludeTags],
    [HAS_CUISINE, parsedSearch.includeCuisine],
    [`NOT ${HAS_CUISINE}`, parsedSearch.excludeCuisine],
  ];
  for (const [clause, terms] of clauses) {
    for (const term of terms) {
      sql += ` AND ${clause}`;
      // One value for each "?" in the clause.
      params.push(...clause.split('?').slice(1).map(() => `%${term.trim().toLowerCase()}%`));
    }
  }
  if (parsedSearch.flags.favorite) {
    sql += ` AND r.is_favorite = 1`;
  }
  if (parsedSearch.flags.wantToCook) {
    sql += ` AND r.want_to_cook = 1`;
  }
  if (parsedSearch.flags.cooked === true) {
    sql += ` AND ${HAS_COOK_LOG}`;
  } else if (parsedSearch.flags.cooked === false) {
    sql += ` AND NOT ${HAS_COOK_LOG}`;
  }

  if (filter.type === 'tag') {
    sql += ` AND EXISTS (
      SELECT 1 FROM recipe_tags rt3 JOIN tags t3 ON t3.id = rt3.tag_id
      WHERE rt3.recipe_id = r.id AND t3.name = ?
    )`;
    params.push(filter.tag);
  } else if (filter.type === 'cuisine') {
    sql += ` AND r.cuisine = ?`;
    params.push(filter.cuisine);
  } else if (filter.type === 'recently_cooked') {
    sql += ` AND ${HAS_COOK_LOG}`;
  } else if (filter.type === 'never_cooked') {
    sql += ` AND NOT ${HAS_COOK_LOG}`;
  } else if (filter.type === 'favorite') {
    sql += ` AND r.is_favorite = 1`;
  } else if (filter.type === 'want_to_cook') {
    sql += ` AND r.want_to_cook = 1`;
  }
  sql += ` ORDER BY ${getLibraryOrderBy(sort)}`;

  const rows = await db.getAllAsync<{
    id: string;
    title: string;
    cuisine: string | null;
    is_favorite: number;
    want_to_cook: number;
    hero_uri: string | null;
    cook_count: number;
  }>(sql, params);

  let filteredRows = rows;
  if (parsedSearch.minutes) {
    const { op, value } = parsedSearch.minutes;
    const stepsByRecipe = await loadStepInstructionsForRecipes(
      db,
      rows.map((row) => row.id)
    );
    filteredRows = rows.filter((row) => {
      const minutes = (stepsByRecipe.get(row.id) ?? []).reduce(
        (total, instruction) => total + estimateStepMinutes(instruction),
        0
      );
      return MINUTES_COMPARE[op](minutes, value);
    });
  }

  return filteredRows.map((row) => ({
    id: row.id,
    title: row.title,
    cuisine: row.cuisine ?? undefined,
    heroUri: row.hero_uri ?? undefined,
    cookCount: row.cook_count,
    isFavorite: row.is_favorite === 1,
    wantToCook: row.want_to_cook === 1,
  }));
}

export async function getAllTags(): Promise<string[]> {
  const db = await getDatabase();
  const rows = await db.getAllAsync<{ name: string }>(
    `SELECT
       t.name as name
     FROM tags t
     LEFT JOIN recipe_tags rt ON rt.tag_id = t.id
     LEFT JOIN recipes r ON r.id = rt.recipe_id AND r.is_archived = 0
     GROUP BY t.id, t.name
     ORDER BY
       COUNT(r.id) DESC,
       MAX(r.updated_at) DESC,
       t.name COLLATE NOCASE ASC`
  );
  return rows.map((r) => r.name);
}

export async function getAllCuisines(): Promise<string[]> {
  const db = await getDatabase();
  const rows = await db.getAllAsync<{ cuisine: string }>(
    `SELECT DISTINCT cuisine FROM recipes WHERE is_archived = 0 AND cuisine IS NOT NULL AND trim(cuisine) != '' ORDER BY cuisine COLLATE NOCASE`
  );
  return rows.map((r) => r.cuisine);
}

async function writeRecipeTags(
  txn: SQLite.SQLiteDatabase,
  recipeId: string,
  tags: string[]
): Promise<void> {
  await txn.runAsync('DELETE FROM recipe_tags WHERE recipe_id = ?', [recipeId]);
  for (const tag of tags) {
    const name = tag.trim();
    if (!name) continue;
    // Tag names ignore case, so "Curry" finds an existing "curry".
    await txn.runAsync(
      'INSERT INTO tags (id, name) VALUES (?, ?) ON CONFLICT(name) DO NOTHING',
      [newId(), name]
    );
    await txn.runAsync(
      `INSERT OR IGNORE INTO recipe_tags (recipe_id, tag_id)
       SELECT ?, id FROM tags WHERE name = ?`,
      [recipeId, name]
    );
  }
  await deleteOrphanTags(txn);
}

export async function saveRecipe(recipe: Omit<Recipe, 'cookLogs'>): Promise<void> {
  const db = await getDatabase();
  const now = new Date().toISOString();
  // Read the pre-edit state before the transaction opens, so the snapshot does
  // not read across connections from inside it.
  const snapshot = await buildRecipeVersionSnapshot(recipe.id, 'Before edit');

  await db.withExclusiveTransactionAsync(async (txn) => {
    if (snapshot) {
      await writeRecipeVersionSnapshot(txn, snapshot);
    }
    await txn.runAsync(
      `INSERT INTO recipes (id, title, source_url, source_type, main_image_uri, base_servings, is_favorite, want_to_cook, is_archived, cuisine, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         title = excluded.title,
         source_url = excluded.source_url,
         source_type = excluded.source_type,
         main_image_uri = excluded.main_image_uri,
         base_servings = excluded.base_servings,
         is_favorite = excluded.is_favorite,
         want_to_cook = excluded.want_to_cook,
         is_archived = excluded.is_archived,
         cuisine = excluded.cuisine,
         updated_at = excluded.updated_at`,
      [
        recipe.id,
        recipe.title,
        recipe.sourceUrl,
        recipe.sourceType,
        recipe.mainImageUri ?? null,
        recipe.baseServings,
        recipe.isFavorite ? 1 : 0,
        recipe.wantToCook ? 1 : 0,
        recipe.isArchived ? 1 : 0,
        recipe.cuisine ?? null,
        recipe.createdAt,
        now,
      ]
    );

    await txn.runAsync('DELETE FROM ingredients WHERE recipe_id = ?', [recipe.id]);
    await txn.runAsync('DELETE FROM steps WHERE recipe_id = ?', [recipe.id]);

    for (const ing of recipe.ingredients) {
      await txn.runAsync(
        `INSERT INTO ingredients (id, recipe_id, quantity, unit, name, notes, scalable, amount_mode, is_section_heading, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          ing.id,
          recipe.id,
          ing.quantity,
          ing.unit,
          ing.name,
          ing.notes ?? null,
          ing.scalable ? 1 : 0,
          ing.amountMode ?? 'exact',
          ing.isSectionHeading ? 1 : 0,
          ing.sortOrder,
        ]
      );
    }

    for (const st of recipe.steps) {
      await txn.runAsync(
        `INSERT INTO steps (id, recipe_id, order_idx, instruction, scalable_quantities_json)
         VALUES (?, ?, ?, ?, ?)`,
        [
          st.id,
          recipe.id,
          st.order,
          st.instruction,
          JSON.stringify(st.scalableQuantities ?? []),
        ]
      );
    }

    await writeRecipeTags(txn, recipe.id, recipe.tags);
  });
}

export async function addCookLog(entry: CookLog): Promise<void> {
  const db = await getDatabase();
  // Insert last: an error after it would ask the user to log the same cook twice.
  await db.runAsync(
    'UPDATE recipes SET updated_at = ?, want_to_cook = 0 WHERE id = ?',
    [new Date().toISOString(), entry.recipeId]
  );
  await db.runAsync(
    `INSERT INTO cook_logs (id, recipe_id, cooked_at, photo_uri, notes, rating, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      entry.id,
      entry.recipeId,
      entry.cookedAt,
      entry.photoUri ?? null,
      entry.notes ?? null,
      entry.rating ?? null,
      entry.createdAt,
    ]
  );
}

export async function createRecipeAdjustment(args: {
  recipeId: string;
  cookLogId: string;
  suggestions: RecipeAdjustmentSuggestion[];
}): Promise<string | undefined> {
  if (args.suggestions.length === 0) return undefined;
  const db = await getDatabase();
  const createdAt = new Date().toISOString();
  const id = newId();
  // Insert last: the queue retries after an error, which would add these twice.
  await db.runAsync('UPDATE recipes SET updated_at = ? WHERE id = ?', [
    createdAt,
    args.recipeId,
  ]);
  await db.runAsync(
    `INSERT INTO recipe_adjustments (id, recipe_id, cook_log_id, status, suggestions_json, created_at, applied_at)
     VALUES (?, ?, ?, 'pending', ?, ?, NULL)`,
    [
      id,
      args.recipeId,
      args.cookLogId,
      JSON.stringify(args.suggestions),
      createdAt,
    ]
  );
  return id;
}

export async function enqueueCookLogAdjustmentTask(args: {
  recipeId: string;
  cookLogId: string;
  note: string;
}): Promise<void> {
  const db = await getDatabase();
  await db.runAsync(
    `INSERT INTO queued_ai_actions (id, action_type, payload_json, created_at, attempts, last_error)
     VALUES (?, 'cook_log_adjustment', ?, ?, 0, NULL)`,
    [newId(), JSON.stringify(args), new Date().toISOString()]
  );
}

export async function listQueuedAiActions(): Promise<QueuedAiActionRow[]> {
  const db = await getDatabase();
  return db.getAllAsync<QueuedAiActionRow>(
    `SELECT * FROM queued_ai_actions
     ORDER BY attempts ASC, created_at ASC`
  );
}

export async function markQueuedAiActionAttempt(
  actionId: string,
  error: string
): Promise<void> {
  const db = await getDatabase();
  await db.runAsync(
    `UPDATE queued_ai_actions
     SET attempts = attempts + 1, last_error = ?
     WHERE id = ?`,
    [error, actionId]
  );
}

export async function deleteQueuedAiAction(actionId: string): Promise<void> {
  const db = await getDatabase();
  await db.runAsync('DELETE FROM queued_ai_actions WHERE id = ?', [actionId]);
}

export async function getRecipeAdjustmentById(
  id: string
): Promise<RecipeAdjustment | null> {
  const db = await getDatabase();
  const row = await db.getFirstAsync<RecipeAdjustmentRow>(
    'SELECT * FROM recipe_adjustments WHERE id = ?',
    [id]
  );
  return row ? mapRecipeAdjustment(row) : null;
}

export async function listPendingRecipeAdjustments(
  recipeId: string
): Promise<RecipeAdjustment[]> {
  const db = await getDatabase();
  const rows = await db.getAllAsync<RecipeAdjustmentRow>(
    `SELECT * FROM recipe_adjustments
     WHERE recipe_id = ? AND status = 'pending'
     ORDER BY created_at DESC`,
    [recipeId]
  );
  return rows.map(mapRecipeAdjustment);
}

export async function ignoreRecipeAdjustment(id: string): Promise<void> {
  const db = await getDatabase();
  await db.runAsync(
    `UPDATE recipe_adjustments
     SET status = 'ignored'
     WHERE id = ? AND status = 'pending'`,
    [id]
  );
}

function applySuggestionToDraft(
  draft: Omit<Recipe, 'cookLogs'>,
  suggestion: RecipeAdjustmentSuggestion
): void {
  if (!canApplySuggestion(draft, suggestion)) return;
  if (suggestion.type === 'ingredient_quantity') {
    draft.ingredients = draft.ingredients.map((ing) =>
      ing.id === suggestion.ingredientId
        ? { ...ing, quantity: suggestion.nextQuantity }
        : ing
    );
    return;
  }
  if (suggestion.type === 'ingredient_amount_mode') {
    draft.ingredients = draft.ingredients.map((ing) => {
      if (ing.id !== suggestion.ingredientId) return ing;
      if (suggestion.nextAmountMode === 'to_taste') {
        return {
          ...ing,
          amountMode: 'to_taste',
          quantity: 0,
          unit: null,
          scalable: false,
          isSectionHeading: false,
        };
      }
      return {
        ...ing,
        ...(ing.amountMode === 'to_taste'
          ? { quantity: suggestion.nextQuantity ?? 0, unit: suggestion.nextUnit ?? null }
          : {}),
        amountMode: 'exact',
        scalable: suggestion.nextScalable,
        isSectionHeading: false,
      };
    });
    return;
  }
  draft.steps = draft.steps.map((step) =>
    step.id === suggestion.stepId
      ? { ...step, instruction: suggestion.nextInstruction }
      : step
  );
}

export async function applyRecipeAdjustment(args: {
  adjustmentId: string;
  selectedSuggestionIds: string[];
}): Promise<boolean> {
  const adjustment = await getRecipeAdjustmentById(args.adjustmentId);
  if (!adjustment || adjustment.status !== 'pending') return false;
  const recipe = await getRecipeById(adjustment.recipeId);
  if (!recipe) return false;
  const selected = adjustment.suggestions.filter((suggestion) =>
    args.selectedSuggestionIds.includes(suggestion.id)
  );

  if (selected.length === 0) {
    await ignoreRecipeAdjustment(adjustment.id);
    return true;
  }

  const draft = toDraft(recipe);
  for (const suggestion of selected) {
    applySuggestionToDraft(draft, suggestion);
  }
  await saveRecipe(draft);
  const now = new Date().toISOString();
  const db = await getDatabase();
  await db.runAsync(
    `UPDATE recipe_adjustments
     SET status = 'applied', applied_at = ?
     WHERE id = ? AND status = 'pending'`,
    [now, adjustment.id]
  );
  return true;
}

export async function listRecipeVersions(recipeId: string): Promise<RecipeVersion[]> {
  const db = await getDatabase();
  const rows = await db.getAllAsync<Omit<RecipeVersionRow, 'snapshot_json'>>(
    `SELECT id, recipe_id, label, created_at FROM recipe_versions
     WHERE recipe_id = ?
     ORDER BY created_at DESC`,
    [recipeId]
  );
  return rows.map(mapRecipeVersion);
}

export async function restoreRecipeVersion(versionId: string): Promise<boolean> {
  const db = await getDatabase();
  const version = await db.getFirstAsync<RecipeVersionRow>(
    'SELECT * FROM recipe_versions WHERE id = ?',
    [versionId]
  );
  if (!version) return false;
  let parsed: Omit<Recipe, 'cookLogs'>;
  try {
    parsed = JSON.parse(version.snapshot_json) as Omit<Recipe, 'cookLogs'>;
  } catch {
    return false;
  }
  const current = await getRecipeById(version.recipe_id);
  if (!current) return false;
  // Keep the current photo: replacing one deletes its file, so the snapshot's
  // path may point at nothing.
  await saveRecipe({
    ...parsed,
    id: version.recipe_id,
    mainImageUri: current.mainImageUri,
  });
  return true;
}

export async function deleteCookLog(id: string): Promise<void> {
  const db = await getDatabase();
  const row = await db.getFirstAsync<{
    recipe_id: string;
    photo_uri: string | null;
  }>('SELECT recipe_id, photo_uri FROM cook_logs WHERE id = ?', [id]);
  await db.runAsync('DELETE FROM cook_logs WHERE id = ?', [id]);
  // The photo file stays on disk until storage cleanup, because the recipe may
  // use it as its main photo.
  if (row) {
    await db.runAsync(
      'UPDATE recipes SET updated_at = ? WHERE id = ?',
      [new Date().toISOString(), row.recipe_id]
    );
  }
}

export async function deleteRecipe(id: string): Promise<void> {
  const db = await getDatabase();
  const photos = await db.getAllAsync<{ photo_uri: string | null }>(
    'SELECT photo_uri FROM cook_logs WHERE recipe_id = ?',
    [id]
  );
  const main = await db.getFirstAsync<{ main_image_uri: string | null }>(
    'SELECT main_image_uri FROM recipes WHERE id = ?',
    [id]
  );
  await db.runAsync('DELETE FROM recipes WHERE id = ?', [id]);
  await deleteOrphanTags(db);
  for (const row of photos) {
    await deleteUriIfUnreferenced(db, row.photo_uri);
  }
  await deleteUriIfUnreferenced(db, main?.main_image_uri);
}

export async function setRecipeFlags(
  recipeId: string,
  flags: { isFavorite?: boolean; wantToCook?: boolean }
): Promise<void> {
  const db = await getDatabase();
  const toInt = (flag?: boolean) => (flag === undefined ? null : flag ? 1 : 0);
  await db.runAsync(
    `UPDATE recipes
     SET is_favorite = COALESCE(?, is_favorite),
         want_to_cook = COALESCE(?, want_to_cook),
         updated_at = ?
     WHERE id = ?`,
    [toInt(flags.isFavorite), toInt(flags.wantToCook), new Date().toISOString(), recipeId]
  );
}

export async function setRecipeTags(recipeId: string, tags: string[]): Promise<void> {
  const db = await getDatabase();
  await db.withExclusiveTransactionAsync(async (txn) => {
    await writeRecipeTags(txn, recipeId, tags);
    await txn.runAsync('UPDATE recipes SET updated_at = ? WHERE id = ?', [
      new Date().toISOString(),
      recipeId,
    ]);
  });
}

export async function setRecipeArchived(recipeId: string, archived: boolean): Promise<void> {
  const db = await getDatabase();
  const snapshot = await buildRecipeVersionSnapshot(
    recipeId,
    archived ? 'Before archive' : 'Before unarchive'
  );
  await db.withExclusiveTransactionAsync(async (txn) => {
    if (snapshot) {
      await writeRecipeVersionSnapshot(txn, snapshot);
    }
    await txn.runAsync(
      `UPDATE recipes
       SET is_archived = ?, updated_at = ?
       WHERE id = ?`,
      [archived ? 1 : 0, new Date().toISOString(), recipeId]
    );
  });
}

export async function setRecipeServingsOverride(
  recipeId: string,
  servings: number
): Promise<void> {
  const db = await getDatabase();
  await db.runAsync(
    `UPDATE recipes
     SET last_servings = ?, updated_at = ?
     WHERE id = ?`,
    [servings, new Date().toISOString(), recipeId]
  );
}

export async function setRecipeMainImage(
  recipeId: string,
  mainImageUri?: string
): Promise<void> {
  const db = await getDatabase();
  const current = await db.getFirstAsync<{ main_image_uri: string | null }>(
    'SELECT main_image_uri FROM recipes WHERE id = ?',
    [recipeId]
  );
  if (!current) return;
  const previous = current.main_image_uri;
  await db.runAsync(
    `UPDATE recipes
     SET main_image_uri = ?, updated_at = ?
     WHERE id = ?`,
    [mainImageUri ?? null, new Date().toISOString(), recipeId]
  );
  if (previous && previous !== mainImageUri) {
    await deleteUriIfUnreferenced(db, previous);
  }
}

export async function cleanupUnusedMediaFiles(): Promise<{
  deletedCount: number;
}> {
  const root = FileSystem.documentDirectory;
  if (!root) return { deletedCount: 0 };
  const db = await getDatabase();
  const rows = await db.getAllAsync<{ uri: string }>(
    `SELECT main_image_uri AS uri FROM recipes WHERE main_image_uri IS NOT NULL
     UNION
     SELECT photo_uri FROM cook_logs WHERE photo_uri IS NOT NULL`
  );
  const active = new Set(rows.map((row) => row.uri));

  let deletedCount = 0;
  for (const dir of MEDIA_DIRS) {
    const path = `${root}${dir}`;
    const info = await FileSystem.getInfoAsync(path);
    if (!info.exists) continue;
    for (const name of await FileSystem.readDirectoryAsync(path)) {
      const uri = `${path}/${name}`;
      if (active.has(uri)) continue;
      try {
        await FileSystem.deleteAsync(uri);
        deletedCount += 1;
      } catch {
        // Tried again at the next cleanup.
      }
    }
  }
  return { deletedCount };
}

export async function getCookLogById(
  id: string
): Promise<{ log: CookLog; recipeTitle: string } | null> {
  const db = await getDatabase();
  const row = await db.getFirstAsync<CookLogRow & { recipe_title: string }>(
    `SELECT c.*, r.title as recipe_title
     FROM cook_logs c
     JOIN recipes r ON r.id = c.recipe_id
     WHERE c.id = ?`,
    [id]
  );
  return row ? { log: mapCookLog(row), recipeTitle: row.recipe_title } : null;
}

export function createManualRecipeDraft(): Omit<Recipe, 'cookLogs'> {
  const now = new Date().toISOString();
  return {
    id: newId(),
    title: '',
    sourceUrl: '',
    sourceType: 'manual',
    mainImageUri: undefined,
    baseServings: 4,
    isFavorite: false,
    wantToCook: true,
    isArchived: false,
    ingredients: [],
    steps: [],
    tags: [],
    createdAt: now,
    updatedAt: now,
  };
}

export type { RecipeListItem } from '@/types/recipe';
