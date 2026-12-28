import { canApplySuggestion } from '@/domain/adjustments';
import { isIngredientSectionHeading } from '@/domain/scaling';
import { isRecord } from '@/lib/guards';
import { cleanModelJson, llmCompletion } from '@/lib/llm';
import { newId } from '@/lib/id';
import type { AiProvider } from '@/lib/secrets';
import type { Recipe, RecipeAdjustmentSuggestion } from '@/types/recipe';

const SYSTEM = `You analyze cook notes and propose minimal recipe edits.
Output ONLY valid minified JSON in this shape:
{"suggestions":[{"type":"ingredient_quantity","ingredientId":"...","nextQuantity":0,"confidence":0,"reason":"...","noteEvidence":"..."},{"type":"ingredient_amount_mode","ingredientId":"...","nextAmountMode":"exact","nextScalable":true,"nextQuantity":0.5,"nextUnit":"tsp","confidence":0,"reason":"...","noteEvidence":"..."},{"type":"step_instruction","stepId":"...","nextInstruction":"...","confidence":0,"reason":"...","noteEvidence":"..."}]}

Rules:
- Propose at most 6 suggestions.
- Only reference existing ingredientId or stepId from the input.
- Only suggest changes directly supported by the note.
- confidence must be 0..1.
- Keep step edits small and specific, not full rewrites.
- Use metric conventions and realistic quantities.
- nextAmountMode is "exact" or "to_taste". Always include nextScalable.
- When the note gives an amount for an ingredient with amountMode=to_taste, use ingredient_amount_mode with nextAmountMode "exact", that amount in nextQuantity and its unit in nextUnit: g, kg, ml, l, cup, cups, tsp, tbsp, pinch, or null for things you count. If the note gives no amount, do not suggest "exact". Leave nextQuantity and nextUnit out of every other ingredient_amount_mode suggestion.
- When suggesting any recipe change, also include ingredient list updates whenever the note implies ingredient amounts or amount modes should change.
- If a suggested step change depends on ingredient amount/taste handling, include matching ingredient_quantity or ingredient_amount_mode suggestions for the same evidence.
- Do not add/remove ingredients or steps.`;

const UNITS = new Set(['g', 'kg', 'ml', 'l', 'cup', 'cups', 'tsp', 'tbsp', 'pinch']);

/** An amount above zero, to two decimals. Some models send numbers as text. */
function parseAmount(raw: unknown): number | null {
  if (typeof raw !== 'number' && typeof raw !== 'string') return null;
  const amount = Number(Number(raw).toFixed(2));
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

function textContainsEvidence(note: string, evidence: string): boolean {
  const noteLower = note.toLowerCase();
  const evidenceLower = evidence.toLowerCase();
  if (noteLower.includes(evidenceLower)) return true;
  const tokens = evidenceLower.match(/[a-z]{4,}/g) ?? [];
  return tokens.some((token) => noteLower.includes(token));
}

function dedupeSuggestions(
  suggestions: RecipeAdjustmentSuggestion[]
): RecipeAdjustmentSuggestion[] {
  const bestByKey = new Map<string, RecipeAdjustmentSuggestion>();
  for (const suggestion of suggestions) {
    const key =
      suggestion.type === 'step_instruction'
        ? `${suggestion.type}:${suggestion.stepId}`
        : `${suggestion.type}:${suggestion.ingredientId}`;
    const current = bestByKey.get(key);
    if (!current || suggestion.confidence > current.confidence) {
      bestByKey.set(key, suggestion);
    }
  }
  return [...bestByKey.values()].sort((a, b) => b.confidence - a.confidence);
}

function parseSuggestions(
  raw: string,
  recipe: Recipe,
  note: string,
  minConfidence: number
): RecipeAdjustmentSuggestion[] {
  // Throws on an unreadable reply, so the queue tries again. An empty list is a
  // real answer: the note suggests no changes.
  const parsed: unknown = JSON.parse(cleanModelJson(raw));
  if (!isRecord(parsed) || !Array.isArray(parsed.suggestions)) {
    throw new Error('The reply had no list of suggestions.');
  }
  const ingredientById = new Map(recipe.ingredients.map((i) => [i.id, i]));
  const out: RecipeAdjustmentSuggestion[] = [];
  const add = (suggestion: RecipeAdjustmentSuggestion) => {
    if (canApplySuggestion(recipe, suggestion)) out.push(suggestion);
  };

  for (const row of parsed.suggestions) {
    if (!isRecord(row)) continue;
    const type = typeof row.type === 'string' ? row.type : '';
    const reason = typeof row.reason === 'string' ? row.reason.trim() : '';
    const noteEvidence =
      typeof row.noteEvidence === 'string' ? row.noteEvidence.trim() : '';
    const confidence = Number(row.confidence);
    if (
      !reason ||
      !noteEvidence ||
      !Number.isFinite(confidence) ||
      confidence < minConfidence ||
      confidence > 1 ||
      !textContainsEvidence(note, noteEvidence)
    ) {
      continue;
    }

    const base = { id: newId(), confidence, reason, noteEvidence };

    if (type === 'ingredient_quantity') {
      const nextQuantity = parseAmount(row.nextQuantity);
      if (typeof row.ingredientId !== 'string' || nextQuantity === null) continue;
      add({ ...base, type, ingredientId: row.ingredientId, nextQuantity });
      continue;
    }

    if (type === 'ingredient_amount_mode') {
      const { nextAmountMode, nextScalable, nextUnit } = row;
      const ingredient = ingredientById.get(String(row.ingredientId));
      if (!ingredient) continue;
      const change = { ...base, type, ingredientId: ingredient.id } as const;
      if (nextAmountMode === 'to_taste') {
        add({ ...change, nextAmountMode, nextScalable: false });
      } else if (nextAmountMode === 'exact' && typeof nextScalable === 'boolean') {
        if (ingredient.amountMode === 'exact') {
          add({ ...change, nextAmountMode, nextScalable });
          continue;
        }
        const nextQuantity = parseAmount(row.nextQuantity);
        const unit = typeof nextUnit === 'string' ? nextUnit.trim().toLowerCase() : nextUnit;
        if (nextQuantity === null) continue;
        if (unit !== null && !(typeof unit === 'string' && UNITS.has(unit))) continue;
        add({ ...change, nextAmountMode, nextScalable, nextQuantity, nextUnit: unit });
      }
      continue;
    }

    if (type === 'step_instruction') {
      const nextInstruction =
        typeof row.nextInstruction === 'string' ? row.nextInstruction.trim() : '';
      if (typeof row.stepId !== 'string' || !nextInstruction) continue;
      add({ ...base, type, stepId: row.stepId, nextInstruction });
    }
  }

  return dedupeSuggestions(out).slice(0, 6);
}

function buildUserPrompt(recipe: Recipe, note: string): string {
  const ingredients = recipe.ingredients
    .filter((ing) => !isIngredientSectionHeading(ing))
    .map((ing) =>
      [
        ing.id,
        ing.name,
        `qty=${ing.quantity}`,
        `unit=${ing.unit ?? 'null'}`,
        `amountMode=${ing.amountMode}`,
        `scalable=${String(ing.scalable)}`,
      ].join(' | ')
    )
    .join('\n');

  const steps = [...recipe.steps]
    .sort((a, b) => a.order - b.order)
    .map((step, idx) => `${idx + 1}. ${step.id} | ${step.instruction}`)
    .join('\n');

  return `Recipe title: ${recipe.title}

Cook note:
${note}

Ingredients:
${ingredients}

Steps:
${steps}`;
}

export async function suggestRecipeAdjustmentsFromCookNote(params: {
  recipe: Recipe;
  note: string;
  provider: AiProvider;
  apiKey: string;
  minConfidence?: number;
}): Promise<RecipeAdjustmentSuggestion[]> {
  const minConfidence = params.minConfidence ?? 0.7;
  const raw = await llmCompletion(
    params.provider,
    params.apiKey,
    [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: buildUserPrompt(params.recipe, params.note) },
    ]
  );
  return parseSuggestions(raw, params.recipe, params.note, minConfidence);
}
