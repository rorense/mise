import type { Ingredient } from '@/types/recipe';

/** An ingredient without an amount. Tests pass only the fields they are about. */
export function ingredient(overrides: Partial<Ingredient> = {}): Ingredient {
  return {
    id: 'i1',
    quantity: 0,
    unit: null,
    name: '',
    scalable: false,
    amountMode: 'exact',
    sortOrder: 0,
    ...overrides,
  };
}
