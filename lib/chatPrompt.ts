import { buildChatIngredientLines, renderStepInstruction } from '@/domain/scaling';
import type { Recipe } from '@/types/recipe';

export function recipeToChatSystemPrompt(
  recipe: Recipe,
  currentServings: number
): string {
  const { title, baseServings, ingredients, steps } = recipe;
  const stepLines = steps.map(
    (step, i) => `${i + 1}. ${renderStepInstruction(step, baseServings, currentServings)}`
  );
  return `You are a helpful cooking assistant. The user is cooking this recipe:

Title: ${title}
Servings: ${currentServings} (recipe written for ${baseServings})

Ingredients:
${buildChatIngredientLines(ingredients, baseServings, currentServings)}

Steps:
${stepLines.join('\n')}

Answer questions about this recipe concisely and practically. All measurements should remain in metric.`;
}
