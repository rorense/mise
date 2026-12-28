import type { Recipe, RecipeAdjustmentSuggestion } from '@/types/recipe';

/**
 * Whether a suggestion still changes something in the recipe. Its ingredient or
 * step can be gone or already changed by the time it is reviewed, and older
 * stored suggestions can turn "to taste" into an exact amount of nothing.
 */
export function canApplySuggestion(
  recipe: Pick<Recipe, 'ingredients' | 'steps'>,
  suggestion: RecipeAdjustmentSuggestion
): boolean {
  if (suggestion.type === 'step_instruction') {
    const step = recipe.steps.find((s) => s.id === suggestion.stepId);
    return step !== undefined && step.instruction.trim() !== suggestion.nextInstruction;
  }
  const ingredient = recipe.ingredients.find((i) => i.id === suggestion.ingredientId);
  if (!ingredient) return false;
  const isToTaste = ingredient.amountMode === 'to_taste';
  if (suggestion.type === 'ingredient_quantity') {
    return (
      !isToTaste && suggestion.nextQuantity > 0 && suggestion.nextQuantity !== ingredient.quantity
    );
  }
  if (suggestion.nextAmountMode === 'to_taste') return !isToTaste;
  return isToTaste
    ? (suggestion.nextQuantity ?? 0) > 0
    : suggestion.nextScalable !== ingredient.scalable;
}
