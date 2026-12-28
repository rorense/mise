import {
  analyzeSourceMethod,
  extractRecipeFromText,
  parseRecipeJson,
  stepsAreDetailedEnough,
} from '@/lib/import/extract';
import { llmCompletion, type LlmMessage } from '@/lib/llm';
import type { Step } from '@/types/recipe';

jest.mock('@/lib/llm', () => ({
  ...jest.requireActual('@/lib/llm'),
  llmCompletion: jest.fn(),
}));
const complete = llmCompletion as jest.MockedFunction<typeof llmCompletion>;

function reply(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    title: 'Simple Soup',
    baseServings: 4,
    cuisine: null,
    tags: [],
    ingredients: [ingredient()],
    steps: [{ instruction: 'Simmer until tender.', scalableQuantities: [] }],
    ...overrides,
  });
}

function ingredient(overrides: Record<string, unknown> = {}) {
  return {
    quantity: 300,
    unit: 'g',
    name: 'potatoes',
    notes: null,
    scalable: true,
    amountMode: 'exact',
    section: null,
    ...overrides,
  };
}

const parseIngredients = (...rows: Record<string, unknown>[]) =>
  parseRecipeJson(reply({ ingredients: rows.map(ingredient) })).ingredients;

const NO_AMOUNT = { quantity: 0, unit: null, scalable: false };

describe('ingredient amounts', () => {
  it.each([
    [2.5, 2.5],
    ['1.5', 1.5],
    ['1/2 cup', 0.5],
    ['3/4 tsp', 0.75],
    ['1 1/2', 1.5],
    ['1-1/2 cups', 1.5],
    ['2 and 1/4 cups', 2.25],
    ['1 - 1 ½ cups', 1],
    ['½', 0.5],
    ['1½ cups', 1.5],
    ['1 ⅓', 4 / 3],
    ['1⁄4', 0.25],
    ['2-3', 2],
    ['2 400 g tins', 2],
    ['1 batch', 1],
  ])('reads %j as %d', (quantity, expected) => {
    expect(parseIngredients({ quantity })[0].quantity).toBeCloseTo(expected);
  });

  it.each(['some', '1/0', -2])('refuses %j instead of guessing', (quantity) => {
    expect(() => parseIngredients({ quantity })).toThrow('Ingredient 1 ("potatoes")');
  });

  it('keeps every stated amount, whatever the ingredient is called', () => {
    expect(
      parseIngredients(
        { name: 'red bell peppers', quantity: 2, unit: null },
        { name: 'salt', quantity: 10 },
        { name: 'lemon juice', quantity: 1, unit: 'tbsp', notes: 'plus more to taste' },
        { name: 'chilli flakes', quantity: 1, unit: 'tsp', amountMode: 'to_taste' }
      )
    ).toMatchObject([
      { quantity: 2, unit: null, amountMode: 'exact', scalable: true },
      { quantity: 10, unit: 'g', amountMode: 'exact' },
      { quantity: 1, unit: 'tbsp', amountMode: 'exact' },
      { quantity: 1, unit: 'tsp', amountMode: 'exact' },
    ]);
  });

  it.each([
    { quantity: null, amountMode: 'to_taste' },
    { quantity: null, unit: null },
    { quantity: '', scalable: false },
    { quantity: 0 },
    { quantity: 'to taste', amountMode: 'to_taste' },
  ])('stores an ingredient without an amount as to taste: %j', (row) => {
    expect(parseIngredients({ ...row, name: 'Olive Oil' }, {})).toMatchObject([
      { name: 'Olive Oil', quantity: 0, unit: null, amountMode: 'to_taste', scalable: false },
      { name: 'potatoes', quantity: 300 },
    ]);
  });

  it('respects an amount that does not scale', () => {
    expect(parseIngredients({ scalable: false })[0]).toMatchObject({
      quantity: 300,
      scalable: false,
    });
  });

  it('recovers an amount the model left in the notes', () => {
    expect(
      parseIngredients(
        { ...NO_AMOUNT, name: 'butter', notes: '50 g, softened' },
        { ...NO_AMOUNT, name: 'sugar', notes: '1½ cups' },
        { ...NO_AMOUNT, name: 'Raspberry Jam', notes: '1 batch of my jam filling recipe' },
        { ...NO_AMOUNT, name: 'ginger', notes: '2 cm pieces' }
      )
    ).toMatchObject([
      { quantity: 50, unit: 'g', amountMode: 'exact', scalable: true, notes: '50 g, softened' },
      { quantity: 1.5, unit: 'cups', amountMode: 'exact' },
      { name: 'Raspberry Jam', quantity: 1, unit: null, amountMode: 'exact' },
      { name: 'ginger', quantity: 0, amountMode: 'to_taste' },
    ]);
  });
});

describe('ingredient sections', () => {
  const names = (rows: ReturnType<typeof parseIngredients>) =>
    rows.map((row) => (row.isSectionHeading ? `# ${row.name}` : row.name));

  it('adds one heading per component', () => {
    expect(
      names(
        parseIngredients(
          { name: 'sugar', section: 'Simple Syrup' },
          { name: 'water', section: 'simple syrup:' },
          { name: 'cream', section: 'Topping' }
        )
      )
    ).toEqual(['# Simple Syrup', 'sugar', 'water', '# Topping', 'cream']);
  });

  it('does not repeat a heading the model also sent as a row', () => {
    expect(
      names(
        parseIngredients(
          { ...NO_AMOUNT, name: 'Dressing:' },
          { name: 'oil', section: 'Dressing' },
          { ...NO_AMOUNT, name: 'Red Pepper Sauce', quantity: null },
          { name: 'cream', section: 'Red pepper sauce' }
        )
      )
    ).toEqual(['# Dressing', 'oil', '# Red Pepper Sauce', 'cream']);
  });

  it('recognises numbered heading rows', () => {
    expect(names(parseIngredients({ ...NO_AMOUNT, name: '1. Broth Base' }, {}))).toEqual([
      '# 1. Broth Base',
      'potatoes',
    ]);
  });
});

describe('servings and step amounts', () => {
  it.each([
    ['4-6', 4],
    ['4 servings', 4],
    ['Serves 6', 6],
  ])('reads servings %j as %d', (baseServings, expected) => {
    expect(parseRecipeJson(reply({ baseServings })).baseServings).toBe(expected);
  });

  it.each([null, '', 0, 'a few'])('refuses servings %j', (baseServings) => {
    expect(() => parseRecipeJson(reply({ baseServings }))).toThrow('baseServings');
  });

  it.each(['{{qty_1}}', 'qty_1', '{qty_1}', '{{ qty_1 }}'])(
    'matches a placeholder listed as %j',
    (placeholder) => {
      for (const token of ['{{qty_1}}', '{qty_1}', '{{ qty_1 }}']) {
        const [step] = parseRecipeJson(
          reply({
            steps: [
              {
                instruction: `Add ${token} g flour.`,
                scalableQuantities: [{ placeholder, baseQuantity: '1/2', unit: 'g' }],
              },
            ],
          })
        ).steps;
        expect(step.instruction).toBe('Add {{qty_1}} g flour.');
        expect(step.scalableQuantities).toEqual([
          { placeholder: '{{qty_1}}', baseQuantity: 0.5, unit: 'g' },
        ]);
      }
    }
  );
});

const BRISKET_SOURCE = `SLOW COOKER BEEF BRISKET PASTA

Serves: 4

Cook Time: 8 hours on low or 4 hours on high

Ingredients
1.2 kg beef brisket

Method:
1. Pat the beef brisket dry and season with salt and pepper. Heat olive oil in a frying pan over medium-high heat. Sear the brisket on all sides until well browned.

2. Transfer the seared brisket to your slow cooker. Add onion, garlic, tinned tomatoes, tomato paste, red wine, beef stock, and dried Italian herbs.

3. Cover and cook on low for 8 hours or high for 4 hours, until the brisket is fall-apart tender.

4. Remove the brisket, shred it using two forks, then return it to the sauce in the slow cooker. Stir well to combine.

5. Meanwhile, cook your pasta separately according to packet instructions. Drain and add it to the slow cooker. Stir through the brisket sauce until well coated.

6. Dish it up with a generous sprinkle of grated Parmesan and fresh parsley. Season to taste.`;

function makeSteps(instructions: string[]): Step[] {
  return instructions.map((instruction, order) => ({
    id: `step-${order}`,
    order,
    instruction,
    scalableQuantities: [],
  }));
}

describe('import method validation', () => {
  it('detects substantial method text in pasted recipes', () => {
    const analysis = analyzeSourceMethod(BRISKET_SOURCE);
    expect(analysis.hasSubstantialMethod).toBe(true);
    expect(analysis.numberedStepCount).toBeGreaterThanOrEqual(6);
  });

  it('accepts condensed model steps when the source method is substantial', () => {
    const condensed = makeSteps([
      'Prepare the brisket in a pan until coloured on all sides.',
      'Add everything to the slow cooker and leave to cook.',
      'Pull the brisket apart and mix back into the sauce.',
      'Cook pasta and combine with the sauce.',
      'Serve with cheese and herbs.',
    ]);

    expect(
      stepsAreDetailedEnough(condensed, { sourceHasSubstantialMethod: true })
    ).toBe(true);
    expect(stepsAreDetailedEnough(condensed)).toBe(false);
  });

  it('still rejects empty methods without a substantial source', () => {
    expect(stepsAreDetailedEnough(makeSteps([]))).toBe(false);
    expect(
      stepsAreDetailedEnough(makeSteps(['Cook until done.']))
    ).toBe(false);
  });

  it('judges the method on its own, not the whole page', () => {
    const story = 'A long story about my grandmother and her kitchen. '.repeat(20);
    const page = (method: string) =>
      ['Ingredients', 'Method', 'Notes', story, 'Method', method, 'Notes', story, 'Comments', story].join('\n');
    expect(analyzeSourceMethod(page('Mix and serve.')).hasSubstantialMethod).toBe(false);
    expect(analyzeSourceMethod(page('Stir well. '.repeat(30))).hasSubstantialMethod).toBe(true);
    // No heading to go by: trust the model's steps.
    expect(analyzeSourceMethod(story).hasSubstantialMethod).toBe(true);
  });
});

describe('extractRecipeFromText', () => {
  const run = (content: string) =>
    extractRecipeFromText('openai', 'key', { sourceType: 'manual', sourceUrl: '', content });
  const steps = (...instructions: string[]) =>
    instructions.map((instruction) => ({ instruction, scalableQuantities: [] }));
  const GOOD_STEPS = steps(
    'Sear the brisket in a hot pan until well browned on all sides.',
    'Cook on low for 8 hours until tender.'
  );
  const UNMATCHED = steps('Add {{qty_1}} g flour and simmer for 10 minutes until it thickens.');
  const lastRequest = () => complete.mock.calls.at(-1)?.[2] as LlmMessage[];

  beforeEach(() => complete.mockReset());

  it('tells the model what was wrong with its reply', async () => {
    const bad = reply({ ingredients: [ingredient({ name: 'basil', quantity: 'some' })] });
    complete.mockResolvedValueOnce(bad).mockResolvedValueOnce(reply({ steps: GOOD_STEPS }));

    await expect(run(BRISKET_SOURCE)).resolves.toMatchObject({ title: 'Simple Soup' });
    expect(lastRequest().map((message) => message.role)).toEqual([
      'system',
      'user',
      'assistant',
      'user',
    ]);
    expect(lastRequest()[2].content).toBe(bad);
    expect(lastRequest()[3].content).toContain('Ingredient 1 ("basil"): quantity "some"');
  });

  it('retries a step placeholder that has no amount, then keeps the recipe', async () => {
    complete.mockResolvedValue(reply({ steps: UNMATCHED }));
    const recipe = await run(BRISKET_SOURCE);
    expect(complete).toHaveBeenCalledTimes(3);
    expect(lastRequest()[3].content).toContain('Step 1 uses {{qty_1}}');
    expect(recipe.steps).toHaveLength(1);
  });

  it('keeps a usable reply when a later attempt fails', async () => {
    complete
      .mockResolvedValueOnce(reply({ steps: UNMATCHED }))
      .mockRejectedValueOnce(new Error('Timed out'));
    await expect(run(BRISKET_SOURCE)).resolves.toMatchObject({ title: 'Simple Soup' });
  });

  it('accepts a brief method when the source is brief', async () => {
    complete.mockResolvedValue(reply({ steps: steps('Toss it all together.') }));
    await expect(run('Tomato salad\nToss it all together.')).resolves.toMatchObject({
      steps: [{ instruction: 'Toss it all together.' }],
    });
    expect(lastRequest()[3].content).toContain('Do not add any that are not there');
  });

  it('refuses a brief method when the source has a full one', async () => {
    complete.mockResolvedValue(reply({ steps: steps('Cook until done.') }));
    await expect(run(BRISKET_SOURCE)).rejects.toThrow('Could not find a usable method');
  });

  it('passes on a failed request straight away', async () => {
    complete.mockRejectedValue(new Error('OpenAI error 401'));
    await expect(run(BRISKET_SOURCE)).rejects.toThrow('OpenAI error 401');
    expect(complete).toHaveBeenCalledTimes(1);
  });
});
