import { isRecord } from '@/lib/guards';

const JSON_LD_RE =
  /<script[^>]+type=["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;

/** The parts of a schema.org Recipe that say how to cook it. */
const RECIPE_KEYS = [
  'name',
  'description',
  'recipeYield',
  'recipeCuisine',
  'recipeCategory',
  'keywords',
  'prepTime',
  'cookTime',
  'totalTime',
  'recipeIngredient',
  // The older name for recipeIngredient, still used by some sites.
  'ingredients',
  'recipeInstructions',
];

/** Per-step links and pictures, which would only crowd out the page text. */
const NOISE_KEYS = new Set(['@id', 'url', 'image', 'video', 'thumbnailUrl']);

function findRecipe(node: unknown): Record<string, unknown> | null {
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findRecipe(item);
      if (found) return found;
    }
    return null;
  }
  if (!isRecord(node)) return null;
  if ([node['@type']].flat().includes('Recipe')) return node;
  return findRecipe(node['@graph']) ?? findRecipe(node.mainEntity);
}

/** The recipe a page describes for search engines, as compact JSON. */
export function extractJsonLdRecipe(html: string): string | null {
  for (const [, script] of html.matchAll(JSON_LD_RE)) {
    let data: unknown;
    try {
      data = JSON.parse(script);
    } catch {
      continue;
    }
    const recipe = findRecipe(data);
    if (!recipe) continue;
    const kept = Object.fromEntries(RECIPE_KEYS.map((key) => [key, recipe[key]]));
    return JSON.stringify(kept, (key, value) => (NOISE_KEYS.has(key) ? undefined : value));
  }
  return null;
}

/** The page's visible text, one line per block so lists and headings stay apart. */
export function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/<br\b[^>]*>|<\/(?:p|li|div|h[1-6]|tr|section|ul|ol)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n\s*/g, '\n')
    .trim();
}
