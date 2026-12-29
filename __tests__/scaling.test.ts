import {
  buildChatIngredientLines,
  formatIngredientAmount,
  formatQuantity,
  renderStepInstruction,
  scaleForIngredient,
  scaleQuantity,
  splitIngredientSections,
  stepServings,
} from '@/domain/scaling';
import { ingredient } from '@/test-utils/ingredient';
import type { Ingredient, ScalableQuantity } from '@/types/recipe';

describe('scaleQuantity', () => {
  it('scales linearly', () => {
    expect(scaleQuantity(400, 4, 2)).toBe(200);
  });
});

describe('scaleForIngredient', () => {
  it('keeps non-scalable quantities', () => {
    const salt = ingredient({ quantity: 5, unit: 'g', name: 'salt', scalable: false });
    expect(scaleForIngredient(salt, 4, 8)).toBe(5);
  });

  it('rounds eggs to whole numbers', () => {
    const eggs = ingredient({ quantity: 3, name: 'free-range eggs', scalable: true });
    expect(scaleForIngredient(eggs, 4, 1)).toBe(1);
  });
});

it('shows a to-taste ingredient without its stored amount', () => {
  const salt = ingredient({ quantity: 2, name: 'salt', scalable: true, amountMode: 'to_taste' });
  expect(formatIngredientAmount(salt, 4, 10)).toBe('to taste');
});

describe('counted ingredients', () => {
  const amount = (quantity: number, from: number, to: number, unit: string | null = null) =>
    formatIngredientAmount(ingredient({ quantity, unit, name: 'onion', scalable: true }), from, to);

  it.each([
    [0.5, '1/2'],
    [1.5, '1 1/2'],
    [0.33, '1/3'],
    [3, '3'],
    [2.4, '2.4'],
  ])('shows %d as written at the recipe servings', (quantity, expected) => {
    expect(amount(quantity, 4, 4)).toBe(expected);
  });

  it.each([
    [1, 4, 1, '1/2'],
    [0.5, 4, 2, '1/2'],
    [0.25, 4, 8, '1/2'],
    [0.5, 4, 8, '1'],
    [3, 4, 6, '5'],
    [2, 4, 40, '20'],
  ])('scales %d from %d to %d servings as %s', (quantity, from, to, expected) => {
    expect(amount(quantity, from, to)).toBe(expected);
  });

  it('treats cloves the same way', () => {
    expect(amount(1, 4, 1, 'cloves')).toBe('1/2 cloves');
  });

  it('leaves a missing amount missing', () => {
    expect(amount(0, 4, 8)).toBe('0');
  });
});

describe('stepServings', () => {
  it('moves by one with no upper limit, and stops at one', () => {
    expect(stepServings(12, 1, 4)).toBe(13);
    expect(stepServings(24, 1, 24)).toBe(25);
    expect(stepServings(2, -1, 4)).toBe(1);
    expect(stepServings(1, -1, 4)).toBe(1);
  });

  it('moves to whole numbers and can return to a recipe for 2.5', () => {
    expect(stepServings(2.5, 1, 2.5)).toBe(3);
    expect(stepServings(2.5, -1, 2.5)).toBe(2);
    expect(stepServings(2, 1, 2.5)).toBe(2.5);
    expect(stepServings(3, -1, 2.5)).toBe(2.5);
  });
});

describe('formatQuantity', () => {
  it.each([
    [0, '0 tsp'],
    [1 / 32, 'under 1/8 tsp'],
    [1 / 16, 'under 1/8 tsp'],
    [0.1, '1/8 tsp'],
    [1.875, '1 7/8 tsp'],
    [1.99, '2 tsp'],
  ])('never rounds %d tsp down to nothing', (quantity, expected) => {
    expect(formatQuantity(quantity, 'tsp')).toBe(expected);
  });

  it('formats kitchen spoon and cup units as fractions', () => {
    expect(formatQuantity(0.8, 'tsp')).toBe('3/4 tsp');
    expect(formatQuantity(1.25, 'tbsp')).toBe('1 1/4 tbsp');
    expect(formatQuantity(0.5, 'cup')).toBe('1/2 cup');
    expect(formatQuantity(2, 'cup')).toBe('2 cup');
  });

  it('keeps numeric output for non-fractional units', () => {
    expect(formatQuantity(12.5, 'g')).toBe('12.5 g');
  });
});

describe('renderStepInstruction', () => {
  const qty = (baseQuantity: number, unit: string): ScalableQuantity => ({
    placeholder: '{{qty_1}}',
    baseQuantity,
    unit,
  });
  const render = (
    instruction: string,
    scalableQuantities: ScalableQuantity[],
    from: number,
    to: number
  ) => renderStepInstruction({ id: 's1', order: 0, instruction, scalableQuantities }, from, to);

  it('scales a quantity whose unit already follows it in the text', () => {
    expect(render('Add {{qty_1}} g sugar and mix.', [qty(100, 'g')], 4, 2)).toBe(
      'Add 50 g sugar and mix.'
    );
  });

  it('supplies the unit when the placeholder stands alone', () => {
    expect(render('Whisk in {{qty_1}}.', [qty(30, 'ml')], 2, 4)).toBe('Whisk in 60 ml.');
  });

  it('uses kitchen fractions for spoon and cup units', () => {
    expect(render('Stir in {{qty_1}} tsp vanilla.', [qty(1, 'tsp')], 4, 2)).toBe(
      'Stir in 1/2 tsp vanilla.'
    );
  });

  it.each([
    ['Beat {{qty_1}} eggs.', 3, '', 'Beat 5 eggs.'],
    ['Crush {{qty_1}} cloves garlic.', 3, 'cloves', 'Crush 5 cloves garlic.'],
    ['Add {{qty_1}} cup milk.', 0.25, '', 'Add 3/8 cup milk.'],
    ['Add {{qty_1}} g flour.', 25, '', 'Add 37.5 g flour.'],
  ])('scales "%s" from %d with unit "%s"', (instruction, baseQuantity, unit, expected) => {
    expect(render(instruction, [qty(baseQuantity, unit)], 4, 6)).toBe(expected);
  });

  it('substitutes every occurrence of the same placeholder', () => {
    expect(render('Add {{qty_1}} g now and {{qty_1}} g later.', [qty(20, 'g')], 2, 4)).toBe(
      'Add 40 g now and 40 g later.'
    );
  });

  it('never leaks an unmatched placeholder into the rendered step', () => {
    expect(render('Fold in {{qty_9}} gently.', [], 4, 4)).toBe('Fold in gently.');
  });

  it('leaves steps without placeholders untouched', () => {
    expect(render('Rest the dough for 20 minutes.', [], 4, 8)).toBe(
      'Rest the dough for 20 minutes.'
    );
  });
});

describe('splitIngredientSections', () => {
  it('treats zero-quantity heading rows as section titles', () => {
    const flour = ingredient({ quantity: 40, unit: 'g', name: 'flour' });
    const sugar = ingredient({ quantity: 100, unit: 'g', name: 'sugar' });
    expect(
      splitIngredientSections([
        ingredient({ name: 'Sponge Cake', isSectionHeading: true }),
        flour,
        ingredient({ name: 'Simple Syrup:' }),
        sugar,
      ])
    ).toEqual([
      { title: 'Sponge Cake', ingredients: [flour] },
      { title: 'Simple Syrup', ingredients: [sugar] },
    ]);
  });

  const row = (name: string, quantity = 0): Ingredient =>
    ingredient({ quantity, name, isSectionHeading: quantity === 0 });
  const outline = (...rows: Ingredient[]) =>
    splitIngredientSections(rows).map((s) => [s.title, ...s.ingredients.map((i) => i.name)]);

  it('keeps headings that have no ingredients of their own', () => {
    expect(outline(row('Cake'), row('Dry ingredients'), row('eggs', 2), row('To serve'))).toEqual([
      ['Cake'],
      ['Dry ingredients', 'eggs'],
      ['To serve'],
    ]);
  });

  it('shows a repeated heading once', () => {
    expect(outline(row('Dough'), row('dough:'), row('Dough'), row('eggs', 2))).toEqual([
      ['Dough', 'eggs'],
    ]);
  });

  it('returns one empty section for a recipe without ingredients', () => {
    expect(splitIngredientSections([])).toEqual([{ title: null, ingredients: [] }]);
  });

  it('treats numbered heading rows as section titles', () => {
    const ribs = ingredient({ quantity: 1500, unit: 'g', name: 'pork spare ribs' });
    expect(splitIngredientSections([ingredient({ name: '1. Broth Base' }), ribs])).toEqual([
      { title: '1. Broth Base', ingredients: [ribs] },
    ]);
  });

  it('does not treat plain ingredient labels as section titles', () => {
    const ingredients = [
      ingredient({ name: 'salt' }),
      ingredient({ quantity: 200, unit: 'g', name: 'potatoes' }),
    ];
    expect(splitIngredientSections(ingredients)).toEqual([{ title: null, ingredients }]);
  });
});

describe('buildChatIngredientLines', () => {
  it('preserves section headings in chat ingredient output', () => {
    const ingredients = [
      ingredient({ name: 'Sponge Cake', isSectionHeading: true }),
      ingredient({ quantity: 40, unit: 'g', name: 'flour', scalable: true }),
    ];
    expect(buildChatIngredientLines(ingredients, 4, 4)).toBe('Sponge Cake:\n- 40 g flour');
  });
});
