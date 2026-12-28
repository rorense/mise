import { isRecord } from '@/lib/guards';
import { newId } from '@/lib/id';
import { cleanModelJson, llmCompletion, type LlmMessage } from '@/lib/llm';
import type { AiProvider } from '@/lib/secrets';
import { isSectionHeadingLabel, normalizeSectionTitle } from '@/domain/scaling';
import type { Ingredient, Recipe, SourceType, Step } from '@/types/recipe';

/** Long enough for a recipe page with a story in front; the rest is comments and footer. */
const MAX_SOURCE_CHARS = 60_000;

const MAX_ATTEMPTS = 3;

const SYSTEM = `You are a recipe extraction engine. Output ONLY valid minified JSON matching this TypeScript shape (no markdown fences):
{
  "title": string,
  "baseServings": number,
  "cuisine": string | null,
  "tags": string[],
  "ingredients": { "quantity": number, "unit": string | null, "name": string, "notes": string | null, "scalable": boolean, "amountMode": "exact" | "to_taste", "section": string | null }[],
  "steps": { "instruction": string, "scalableQuantities": { "placeholder": "{{qty_1}}", "baseQuantity": number, "unit": string }[] }[]
}

Source:
- The content may hold structured recipe data and page text for the same recipe. Use both: the structured data shows which ingredients, steps and servings belong to the recipe, and the page text shows how ingredients are grouped. Where one gives a fuller amount than the other, such as "2 tbsp olive oil" against "2 olive oil", use the fuller one.
- Do not add amounts, times or temperatures that the source does not give.
- baseServings: the source's number of servings, or the lower number of a range. Estimate it only if the source gives none.
- tags: short lowercase tokens like "dinner", "vegetarian".

Ingredients:
- Use only these units: g, kg, ml, l, cm, °C, cup, cups, tsp, tbsp, pinch. Never use imperial.
- Preserve cup/cups/tsp/tbsp/pinch from the source when present; do NOT convert these to ml. Convert other non-metric units to metric.
- For eggs, cloves and sprigs use unit null and the source's number. Do not round it.
- For a range, use the lower number.
- An amount always goes in "quantity" and "unit", never only in "notes".
- When the source gives an amount, keep it with amountMode "exact", even for salt and pepper and even if it also says "to taste".
- When the source gives no amount, use amountMode "to_taste", quantity 0, unit null and scalable false. Keep it as an ingredient row; never leave it out.
- Set scalable to true for every other ingredient, unless the source says its amount stays the same for any number of servings.
- If the source splits ingredients into components (e.g. "Sponge Cake", "Simple Syrup"), set each ingredient's "section" to its component title, otherwise null. Do not add rows for the titles themselves.

Steps:
- Keep every distinct action, in the source's order, with its heat level, timing, temperatures, texture and visual cues, and doneness checks. Do not collapse several actions into one vague line.
- Avoid vague instructions like "cook until done" unless the source gives no better detail.
- Where a step names an ingredient amount that should scale with servings, replace the number with a placeholder like {{qty_1}} (numbered per step) and list it in that step's scalableQuantities with the same placeholder, its baseQuantity and its unit. Keep the unit in the sentence: "Add {{qty_1}} g flour".
- Do NOT use placeholders for anything that does not scale: times, temperatures, tin sizes, counts of equipment.
- If a step has no scalable amount, set scalableQuantities to [].`;

const FRACTION_CHARACTERS: Record<string, string> = {
  '½': '1/2',
  '⅓': '1/3',
  '⅔': '2/3',
  '¼': '1/4',
  '¾': '3/4',
  '⅛': '1/8',
  '⅜': '3/8',
  '⅝': '5/8',
  '⅞': '7/8',
};

/** Reads the amount a value starts with: 2, "1.5", "1/2 cup", "1 ½ tsp". */
function parseQuantityValue(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw >= 0 ? raw : null;
  if (typeof raw !== 'string') return null;
  const value = raw
    .replace(/[½⅓⅔¼¾⅛⅜⅝⅞]/g, (character) => ` ${FRACTION_CHARACTERS[character]}`)
    .replace(/⁄/g, '/')
    .trim();
  // Also "1-1/2 cups" and "2 and 1/4 cups".
  const fraction = value.match(/^(?:(\d+)(?:[\s-]+|\s+and\s+))?(\d+)\s*\/\s*(\d+)/);
  if (fraction) {
    const [, whole = '0', numerator, denominator] = fraction;
    if (Number(denominator) === 0) return null;
    return Number(whole) + Number(numerator) / Number(denominator);
  }
  const decimal = value.match(/^(?:\d+(?:\.\d+)?|\.\d+)/);
  return decimal ? Number(decimal[0]) : null;
}

/** An amount the model left in the notes, as in "50 g, softened" or "1 batch of my jam". */
function amountFromNotes(notes: string): { quantity: number; unit: string | null } | null {
  const match = notes.match(
    /^([\d\s./⁄½⅓⅔¼¾⅛⅜⅝⅞-]+)(kg|g|ml|l|cups?|tsp|tbsp|pinch|batch(?:es)?)\b/i
  );
  const quantity = match ? parseQuantityValue(match[1]) : null;
  if (!match || !quantity) return null;
  const unit = match[2].toLowerCase();
  return { quantity, unit: unit.startsWith('batch') ? null : unit };
}

function isSameTitle(a: string, b: string): boolean {
  return a.localeCompare(b, undefined, { sensitivity: 'accent' }) === 0;
}

function sectionOf(row: unknown): string {
  return isRecord(row) && typeof row.section === 'string'
    ? normalizeSectionTitle(row.section)
    : '';
}

function parseIngredients(raw: unknown): Ingredient[] {
  if (!Array.isArray(raw)) throw new Error('"ingredients" must be an array.');
  const out: Ingredient[] = [];
  let activeSection = '';

  const openSection = (title: string) => {
    if (isSameTitle(title, activeSection)) return;
    activeSection = title;
    out.push({
      id: newId(),
      quantity: 0,
      unit: null,
      name: title,
      scalable: false,
      amountMode: 'exact',
      isSectionHeading: true,
      sortOrder: out.length,
    });
  };

  raw.forEach((row, index) => {
    const name = isRecord(row) && typeof row.name === 'string' ? row.name.trim() : '';
    if (!isRecord(row) || !name) {
      throw new Error(`Ingredient ${index + 1} has no name.`);
    }
    const section = sectionOf(row);
    if (section) openSection(section);

    const hasNoAmount =
      row.quantity === null || row.quantity === undefined || row.quantity === '';
    let quantity = hasNoAmount ? 0 : parseQuantityValue(row.quantity);
    // Words such as "some" are fine here; anywhere else they hide a real amount.
    if (quantity === null && row.amountMode === 'to_taste') quantity = 0;
    if (quantity === null) {
      throw new Error(
        `Ingredient ${index + 1} ("${name}"): quantity ${JSON.stringify(row.quantity)} is not a number.`
      );
    }
    let unit =
      row.unit === null || row.unit === undefined ? null : String(row.unit).trim() || null;
    const notes =
      row.notes === null || row.notes === undefined
        ? undefined
        : String(row.notes).trim() || undefined;

    // The prompt asks for "section" instead of heading rows, but a model can
    // still send one. Title case alone is no proof: "Olive Oil" has it too.
    const isHeading =
      quantity === 0 &&
      !unit &&
      row.scalable === false &&
      row.amountMode !== 'to_taste' &&
      (isSectionHeadingLabel(name) || isSameTitle(sectionOf(raw[index + 1]), name));
    if (isHeading) {
      openSection(normalizeSectionTitle(name));
      return;
    }

    let scalable = row.scalable !== false;
    const recovered = quantity === 0 && notes ? amountFromNotes(notes) : null;
    if (recovered) {
      ({ quantity, unit } = recovered);
      scalable = true;
    }
    const toTaste = quantity === 0;
    out.push({
      id: newId(),
      quantity,
      unit: toTaste ? null : unit,
      name,
      notes,
      scalable: !toTaste && scalable,
      amountMode: toTaste ? 'to_taste' : 'exact',
      isSectionHeading: false,
      sortOrder: out.length,
    });
  });
  return out;
}

const PLACEHOLDER_RE = /\{\{\w+\}\}/g;

function parseSteps(raw: unknown): Step[] {
  if (!Array.isArray(raw)) throw new Error('"steps" must be an array.');
  return raw.map((row, order) => {
    const text =
      isRecord(row) && typeof row.instruction === 'string' ? row.instruction.trim() : '';
    if (!isRecord(row) || !text) throw new Error(`Step ${order + 1} has no instruction.`);
    // Models also write {qty_1}, {{ qty_1 }} and a bare qty_1 in the list.
    const instruction = text.replace(/\{+\s*(\w+)\s*\}+/g, '{{$1}}');
    const scalableQuantities: Step['scalableQuantities'] = [];
    for (const entry of Array.isArray(row.scalableQuantities) ? row.scalableQuantities : []) {
      if (!isRecord(entry) || typeof entry.placeholder !== 'string') continue;
      const placeholder = `{{${entry.placeholder.replace(/[{}\s]/g, '')}}}`;
      const baseQuantity = parseQuantityValue(entry.baseQuantity);
      // Skipping an unusable entry leaves its placeholder unmatched, which
      // unmatchedPlaceholder() then reports.
      if (!baseQuantity || !instruction.includes(placeholder)) continue;
      scalableQuantities.push({
        placeholder,
        baseQuantity,
        unit: typeof entry.unit === 'string' ? entry.unit : '',
      });
    }
    return { id: newId(), order, instruction, scalableQuantities };
  });
}

/** Names the first step whose text has a placeholder with no amount behind it. */
export function unmatchedPlaceholder(steps: Step[]): string | null {
  for (const step of steps) {
    const known = step.scalableQuantities.map((entry) => entry.placeholder);
    const missing = step.instruction.match(PLACEHOLDER_RE)?.find((p) => !known.includes(p));
    if (missing) {
      return `Step ${step.order + 1} uses ${missing}, but its scalableQuantities has no ${missing} with a baseQuantity above 0.`;
    }
  }
  return null;
}

function countWords(text: string): number {
  return text
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
}

const METHOD_HEADING_RE =
  /^(?:method|instructions|directions|steps|preparation|how to make(?: it)?)\s*:?$/i;
const METHOD_END_RE =
  /^(?:notes|tips|nutrition(?: facts| information)?|ingredients|to serve|comments|reviews)\s*(?::.*)?$/i;

export function analyzeSourceMethod(content: string): {
  hasSubstantialMethod: boolean;
  numberedStepCount: number;
} {
  // A page often repeats these headings as jump links, so take the longest section.
  const sections: string[] = [];
  let current: string[] | null = null;
  for (const line of content.split(/\r?\n/)) {
    const label = line.trim();
    if (METHOD_HEADING_RE.test(label) || METHOD_END_RE.test(label)) {
      if (current) sections.push(current.join('\n'));
      current = METHOD_HEADING_RE.test(label) ? [] : null;
    } else {
      current?.push(line);
    }
  }
  if (current) sections.push(current.join('\n'));
  const longest = sections.reduce((a, b) => (countWords(b) > countWords(a) ? b : a), '');
  const method = longest.trim() ? longest : content;

  const numberedStepCount = (method.match(/(?:^|\n)\s*\d+[.):-]\s+\S/g) ?? []).length;
  const wordCount = countWords(method);
  const hasSubstantialMethod =
    numberedStepCount >= 2 ||
    (numberedStepCount >= 1 && wordCount >= 25) ||
    wordCount >= 50;
  return { hasSubstantialMethod, numberedStepCount };
}

function isVagueMethodStep(step: string): boolean {
  const text = step.trim();
  if (!text) return true;
  if (
    /\b(cook|bake|fry|simmer|boil|mix|stir)\s+until\s+(done|ready)\b/i.test(text)
  ) {
    return true;
  }
  if (/\b(as needed|as desired|to preference)\b/i.test(text)) {
    return true;
  }
  return false;
}

function stepHasConcreteDetail(step: string): boolean {
  const text = step.trim();
  if (!text) return false;
  if (/\d/.test(text)) return true;
  if (
    /\b(minute|minutes|hour|hours|second|seconds|°c|celsius|fahrenheit|°f|oven|preheat|low(?:\s|-)?heat|medium(?:\s|-)?heat|high(?:\s|-)?heat|simmer|boil|golden|browned|brown|translucent|thickened|softened|fragrant|tender|crisp|al dente|sear|shred|drain)\b/i.test(
      text
    )
  ) {
    return true;
  }
  return false;
}

export function stepsAreDetailedEnough(
  steps: Step[],
  options?: { sourceHasSubstantialMethod?: boolean }
): boolean {
  const instructions = steps.map((step) => step.instruction.trim()).filter(Boolean);
  if (instructions.length === 0) return false;

  if (options?.sourceHasSubstantialMethod) {
    const totalWords = instructions.reduce((sum, line) => sum + countWords(line), 0);
    const vagueCount = instructions.filter(isVagueMethodStep).length;
    if (vagueCount === instructions.length && totalWords < 20) {
      return false;
    }
    return totalWords >= 12;
  }

  const shortCount = instructions.filter((line) => countWords(line) < 4).length;
  if (shortCount > Math.max(1, Math.floor(instructions.length / 3))) {
    return false;
  }
  const nonVagueCount = instructions.filter((line) => !isVagueMethodStep(line)).length;
  if (nonVagueCount < Math.max(1, Math.ceil(instructions.length * 0.7))) {
    return false;
  }
  const concreteCount = instructions.filter(stepHasConcreteDetail).length;
  if (instructions.length === 1) {
    return concreteCount === 1 && countWords(instructions[0]) >= 10;
  }
  return concreteCount >= Math.max(1, Math.ceil(instructions.length * 0.34));
}

/** Throws an error that says what is wrong with the reply, worded for the model. */
export function parseRecipeJson(text: string): Omit<Recipe, 'cookLogs'> {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('The reply was not valid JSON.');
  }
  if (!isRecord(data)) throw new Error('The reply was not a JSON object.');
  const title = typeof data.title === 'string' ? data.title.trim() : '';
  if (!title) throw new Error('"title" is missing.');
  // "Serves 4-6" and "4 servings" both read as 4.
  const baseServings = parseQuantityValue(
    typeof data.baseServings === 'string'
      ? data.baseServings.replace(/^\D+/, '')
      : data.baseServings
  );
  if (!baseServings) throw new Error('"baseServings" must be a number above 0.');
  const cuisine =
    data.cuisine === null || data.cuisine === undefined
      ? undefined
      : String(data.cuisine);
  const tags = Array.isArray(data.tags)
    ? data.tags.filter((t): t is string => typeof t === 'string')
    : [];
  const ingredients = parseIngredients(data.ingredients);
  const steps = parseSteps(data.steps);
  const now = new Date().toISOString();
  return {
    id: newId(),
    title,
    sourceUrl: '',
    sourceType: 'manual',
    baseServings,
    isFavorite: false,
    wantToCook: true,
    isArchived: false,
    cuisine,
    ingredients,
    steps,
    tags,
    createdAt: now,
    updatedAt: now,
  };
}

export async function extractRecipeFromText(
  provider: AiProvider,
  apiKey: string,
  payload: {
    sourceType: SourceType;
    sourceUrl: string;
    content: string;
  }
): Promise<Omit<Recipe, 'cookLogs'>> {
  const content = payload.content.slice(0, MAX_SOURCE_CHARS);
  const { hasSubstantialMethod } = analyzeSourceMethod(content);
  const request: LlmMessage[] = [
    { role: 'system', content: SYSTEM },
    {
      role: 'user',
      content: `Source type: ${payload.sourceType}
Source URL (may be empty): ${payload.sourceUrl}

Content:
${content}`,
    },
  ];

  let messages = request;
  let failure = '';
  // Good enough to review in the form if no attempt turns out better.
  let fallback: Omit<Recipe, 'cookLogs'> | null = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    let raw: string;
    try {
      raw = await llmCompletion(provider, apiKey, messages);
    } catch (error) {
      if (fallback) break;
      throw error;
    }

    let problem: string;
    try {
      const recipe = {
        ...parseRecipeJson(cleanModelJson(raw)),
        sourceUrl: payload.sourceUrl,
        sourceType: payload.sourceType,
      };
      if (
        !stepsAreDetailedEnough(recipe.steps, {
          sourceHasSubstantialMethod: hasSubstantialMethod,
        })
      ) {
        failure =
          'Could not find a usable method in this recipe. Check the source, or enter the recipe manually.';
        problem =
          'The method is too brief. Add the sequence, timing, heat and doneness cues given in the content above. Do not add any that are not there.';
        // A source that is itself brief can only give a brief method.
        if (!hasSubstantialMethod && recipe.steps.length > 0) fallback ??= recipe;
      } else {
        const unmatched = unmatchedPlaceholder(recipe.steps);
        if (!unmatched) return recipe;
        problem = unmatched;
        fallback = recipe;
      }
    } catch (error) {
      failure =
        'Could not read a recipe from this. Check that the page or text contains one, then try again.';
      problem = error instanceof Error ? error.message : 'The reply could not be read.';
    }
    messages = [
      ...request,
      { role: 'assistant', content: raw },
      { role: 'user', content: `${problem}\nReturn the whole corrected recipe as JSON only.` },
    ];
  }
  if (fallback) return fallback;
  throw new Error(failure);
}
