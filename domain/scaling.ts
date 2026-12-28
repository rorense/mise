import type { Ingredient, ScalableQuantity, Step } from '@/types/recipe';

const COUNTABLE_UNITS = new Set(
  [
    '',
    'piece',
    'pieces',
    'whole',
    'clove',
    'cloves',
    'leaf',
    'leaves',
    'sprig',
    'sprigs',
    'strip',
    'strips',
  ].map((u) => u.toLowerCase())
);

const UNIT_ALIASES: Record<string, string[]> = {
  g: ['g', 'gram', 'grams'],
  kg: ['kg', 'kilogram', 'kilograms'],
  ml: ['ml', 'milliliter', 'milliliters', 'millilitre', 'millilitres'],
  l: ['l', 'liter', 'liters', 'litre', 'litres'],
  tsp: ['tsp', 'teaspoon', 'teaspoons'],
  tbsp: ['tbsp', 'tbs', 'tablespoon', 'tablespoons'],
  cup: ['cup', 'cups'],
  x: ['x'],
};

/** Counted rather than measured: eggs, cloves, or half an onion. */
function isCounted(unit: string | null): boolean {
  return COUNTABLE_UNITS.has(unit?.trim().toLowerCase() ?? '');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatNumericQuantity(quantity: number): string {
  if (Math.abs(quantity - Math.round(quantity)) < Number.EPSILON) {
    return String(Math.round(quantity));
  }
  return String(Number(quantity.toFixed(2)));
}

const KITCHEN_FRACTION_DENOMINATORS = [2, 3, 4, 8];
const FRACTIONAL_DISPLAY_UNITS = new Set(['tsp', 'tbsp', 'cup']);

function normalizeUnit(unit: string | null): string | null {
  if (!unit) return null;
  const normalizedUnit = unit.trim().toLowerCase();
  for (const [canonical, aliases] of Object.entries(UNIT_ALIASES)) {
    if (aliases.includes(normalizedUnit)) return canonical;
  }
  return normalizedUnit || null;
}

function toKitchenFraction(quantity: number): string {
  const sign = quantity < 0 ? '-' : '';
  const abs = Math.abs(quantity);
  const whole = Math.floor(abs);
  const frac = abs - whole;
  if (frac < Number.EPSILON) return `${sign}${whole}`;

  let bestNumerator = 0;
  let bestDenominator = 1;
  let bestError = Number.POSITIVE_INFINITY;
  for (const denominator of KITCHEN_FRACTION_DENOMINATORS) {
    const numerator = Math.round(frac * denominator);
    const error = Math.abs(frac - numerator / denominator);
    if (error < bestError) {
      bestError = error;
      bestNumerator = numerator;
      bestDenominator = denominator;
    }
  }

  let nextWhole = whole;
  let numerator = bestNumerator;
  // Ascending denominators with a strict `<` already leave the fraction reduced.
  const denominator = bestDenominator;
  if (numerator === denominator) {
    nextWhole += 1;
    numerator = 0;
  }
  if (numerator === 0) {
    // Not "0", which says to leave it out, nor "1/8", which can be far too much.
    return nextWhole === 0 ? 'under 1/8' : `${sign}${nextWhole}`;
  }

  if (nextWhole === 0) return `${sign}${numerator}/${denominator}`;
  return `${sign}${nextWhole} ${numerator}/${denominator}`;
}

/** Whether a fraction says the amount exactly, give or take two-decimal storage. */
function isKitchenFraction(quantity: number): boolean {
  return KITCHEN_FRACTION_DENOMINATORS.some(
    (denominator) =>
      Math.abs(quantity - Math.round(quantity * denominator) / denominator) < 0.006
  );
}

/**
 * True when the text right after a placeholder already spells out the unit, as
 * in "Add {{qty_1}} g sugar" — in which case substituting the number alone
 * avoids "50 g g sugar".
 */
function beginsWithUnit(text: string, unit: string): boolean {
  const canonical = normalizeUnit(unit);
  if (!canonical) return false;
  const aliases = UNIT_ALIASES[canonical] ?? [canonical];
  return aliases.some((alias) =>
    new RegExp(
      String.raw`^\s*${escapeRegExp(alias)}(?=$|[\s)\]}.,;:!?])`,
      'i'
    ).test(text)
  );
}

/**
 * An import can leave the unit out of the list although the sentence has it:
 * "Add {{qty_1}} cup milk". Without this the cup would be rounded like an egg.
 */
function unitInText(text: string): string {
  return [...Object.keys(UNIT_ALIASES), 'pinch', 'cm'].find((u) => beginsWithUnit(text, u)) ?? '';
}

function substitutePlaceholder(
  instruction: string,
  { placeholder, baseQuantity, unit: listedUnit }: ScalableQuantity,
  baseServings: number,
  currentServings: number
): string {
  const segments = instruction.split(placeholder);
  if (segments.length === 1) return instruction;
  let out = segments[0];
  for (let i = 1; i < segments.length; i += 1) {
    const following = segments[i];
    const unit = listedUnit || unitInText(following);
    const quantity = scaleAmount(baseQuantity, unit, baseServings, currentServings);
    const rendered = beginsWithUnit(following, unit)
      ? formatQuantityValue(quantity, unit)
      : formatQuantity(quantity, unit || null);
    out += rendered + following;
  }
  return out;
}

function cleanInstructionSpacing(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\(\s*\)/g, '')
    .replace(/\[\s*\]/g, '')
    .replace(/\{\s*\}/g, '')
    .trim();
}

export function scaleQuantity(
  baseQty: number,
  baseServings: number,
  currentServings: number
): number {
  if (baseServings <= 0 || currentServings === baseServings) return baseQty;
  return (baseQty / baseServings) * currentServings;
}

/**
 * Scales an amount. Counted items are rounded to whole ones, so 3 eggs for 4
 * become 5 for 6. Below one they go to a half, never to none. At the recipe's own
 * servings every amount stays as written.
 */
function scaleAmount(
  baseQty: number,
  unit: string | null,
  baseServings: number,
  currentServings: number
): number {
  const scaled = scaleQuantity(baseQty, baseServings, currentServings);
  if (!isCounted(unit) || currentServings === baseServings || baseQty <= 0) return scaled;
  return scaled < 1 ? Math.max(0.5, Math.round(scaled * 2) / 2) : Math.round(scaled);
}

/**
 * The next whole number of servings up or down, stopping at the recipe's own
 * number on the way: from 2, a recipe for 2.5 goes to 2.5 and then to 3.
 */
export function stepServings(
  current: number,
  direction: 1 | -1,
  baseServings: number
): number {
  const next =
    direction === 1 ? Math.floor(current) + 1 : Math.max(1, Math.ceil(current) - 1);
  const passesBase = (baseServings - current) * (baseServings - next) < 0;
  return passesBase ? baseServings : next;
}

export function scaleForIngredient(
  ingredient: Ingredient,
  baseServings: number,
  currentServings: number
): number {
  if (ingredient.amountMode === 'to_taste') return 0;
  if (!ingredient.scalable) return ingredient.quantity;
  return scaleAmount(ingredient.quantity, ingredient.unit, baseServings, currentServings);
}

/** The number on its own, rounded the way its unit calls for. */
function formatQuantityValue(quantity: number, unit: string | null): string {
  const canonicalUnit = normalizeUnit(unit);
  const useFraction =
    (canonicalUnit && FRACTIONAL_DISPLAY_UNITS.has(canonicalUnit)) ||
    (isCounted(unit) && isKitchenFraction(quantity));
  return useFraction ? toKitchenFraction(quantity) : formatNumericQuantity(quantity);
}

export function formatQuantity(
  quantity: number,
  unit: string | null
): string {
  const rounded = formatQuantityValue(quantity, unit);
  return unit ? `${rounded} ${unit}` : rounded;
}

/** UI/chat suffix: only for ingredients explicitly marked to taste, not for exact amounts that do not scale. */
export function ingredientShowsAdjustToTasteHint(ingredient: Ingredient): boolean {
  return ingredient.amountMode === 'to_taste';
}

export function formatIngredientAmount(
  ingredient: Ingredient,
  baseServings: number,
  currentServings: number
): string {
  if (ingredient.amountMode === 'to_taste') {
    return 'to taste';
  }
  const quantity = scaleForIngredient(ingredient, baseServings, currentServings);
  return formatQuantity(quantity, ingredient.unit);
}

/**
 * Signals that only a heading would carry: a trailing colon or dash, a leading
 * "For …", or step/part numbering. Deliberately excludes title case, which any
 * ordinary ingredient can have.
 */
export function isSectionHeadingLabel(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return false;
  if (/to taste/i.test(trimmed)) return false;
  // Numbering such as "1) Dough" or "1 - Dough", not "2-3 bay leaves" or "1-inch".
  if (/^\d+\s*(?:[):]|\.(?!\d)|-\s+(?!\d))/.test(trimmed)) return true;
  if (/^(step|part|section)\s*\d+\b/i.test(trimmed)) return true;
  if (/[:\-–—]\s*$/.test(trimmed)) return true;
  if (/^for\b/i.test(trimmed)) return true;
  return false;
}

export function isIngredientSectionHeading(ingredient: Ingredient): boolean {
  if (ingredient.isSectionHeading === true) return true;
  const name = ingredient.name.trim();
  if (!name) return false;
  if (ingredient.amountMode !== 'exact') return false;
  if (ingredient.quantity > 0) return false;
  if (ingredient.unit) return false;
  return isSectionHeadingLabel(name);
}

export function normalizeSectionTitle(raw: string): string {
  return raw.replace(/[:\-–—]\s*$/, '').trim();
}

export function isSameSectionTitle(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

export function splitIngredientSections(ingredients: Ingredient[]): {
  title: string | null;
  ingredients: Ingredient[];
}[] {
  const sorted = [...ingredients].sort((a, b) => a.sortOrder - b.sortOrder);
  const sections: { title: string | null; ingredients: Ingredient[] }[] = [];
  let pendingTitle: string | null = null;
  let currentIngredients: Ingredient[] = [];

  for (const ingredient of sorted) {
    if (isIngredientSectionHeading(ingredient)) {
      const title = normalizeSectionTitle(ingredient.name);
      if (currentIngredients.length > 0) {
        sections.push({ title: pendingTitle, ingredients: currentIngredients });
        currentIngredients = [];
      } else if (pendingTitle && !isSameSectionTitle(pendingTitle, title)) {
        // Older imports can hold the same heading twice in a row; show it once.
        sections.push({ title: pendingTitle, ingredients: [] });
      }
      pendingTitle = title;
      continue;
    }
    currentIngredients.push(ingredient);
  }

  if (currentIngredients.length > 0 || pendingTitle || sections.length === 0) {
    sections.push({ title: pendingTitle, ingredients: currentIngredients });
  }

  return sections;
}

/**
 * Renders a step with its quantities scaled to the current serving count, so
 * "Whisk in {{qty_1}}." reads "Whisk in 60 ml." at double the base servings.
 */
export function renderStepInstruction(
  step: Step,
  baseServings: number,
  currentServings: number
): string {
  let text = step.instruction;
  for (const sq of step.scalableQuantities) {
    text = substitutePlaceholder(text, sq, baseServings, currentServings);
  }
  // A placeholder with no matching entry — from a hand-edited step, or a model
  // response that lost one — would otherwise render as raw {{qty_1}} text.
  text = text.replace(/\{\{[^{}]*\}\}/g, '');
  return cleanInstructionSpacing(text);
}

export function buildChatIngredientLines(
  ingredients: Ingredient[],
  baseServings: number,
  currentServings: number
): string {
  const lines: string[] = [];
  const sections = splitIngredientSections(ingredients);
  sections.forEach((section, sectionIdx) => {
    if (sectionIdx > 0 && lines.length > 0) {
      lines.push('');
    }
    if (section.title) {
      lines.push(`${section.title}:`);
    }
    section.ingredients.forEach((ingredient) => {
      const qty = formatIngredientAmount(ingredient, baseServings, currentServings);
      const notes = ingredient.notes ? ` (${ingredient.notes})` : '';
      const hint = ingredientShowsAdjustToTasteHint(ingredient) ? ' [adjust to taste]' : '';
      lines.push(`- ${qty} ${ingredient.name}${notes}${hint}`);
    });
  });
  return lines.join('\n');
}

export function buildSystemPrompt(
  recipeTitle: string,
  baseServings: number,
  currentServings: number,
  ingredientsBlock: string,
  stepsBlock: string
): string {
  return `You are a helpful cooking assistant. The user is cooking this recipe:

Title: ${recipeTitle}
Servings: ${currentServings} (recipe written for ${baseServings})

Ingredients:
${ingredientsBlock}

Steps:
${stepsBlock}

Answer questions about this recipe concisely and practically. All measurements should remain in metric.`;
}
