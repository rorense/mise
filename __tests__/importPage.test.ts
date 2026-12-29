import { extractJsonLdRecipe, htmlToText } from '@/lib/import/jsonLd';
import { importFromUrl } from '@/lib/import/pipeline';
import { llmCompletion } from '@/lib/llm';

jest.mock('@/lib/llm', () => ({
  ...jest.requireActual('@/lib/llm'),
  llmCompletion: jest.fn(),
}));

const RECIPE = {
  '@type': 'Recipe',
  name: 'Bread',
  recipeYield: '2 loaves',
  recipeIngredient: ['500 g flour', '10 g salt'],
  recipeInstructions: [
    { '@type': 'HowToStep', text: 'Knead for 10 minutes.', image: 'step.jpg', url: '#step-1' },
  ],
  review: [{ reviewBody: 'I used 700 g flour' }],
  image: ['bread.jpg'],
};
const script = (data: unknown, type = '"application/ld+json"') =>
  `<script type=${type}>${typeof data === 'string' ? data : JSON.stringify(data)}</script>`;

describe('extractJsonLdRecipe', () => {
  it.each([
    ['a plain recipe', script(RECIPE)],
    ['a list', script([{ '@type': 'WebSite' }, RECIPE])],
    ['a graph', script({ '@graph': [{ '@type': 'WebPage' }, RECIPE] })],
    ['a page about a recipe', script({ '@type': 'WebPage', mainEntity: RECIPE })],
    ['several types', script({ ...RECIPE, '@type': ['Recipe', 'NewsArticle'] })],
    ['an unquoted script type', script(RECIPE, 'application/ld+json')],
    ['a broken script first', script('{oops') + script(RECIPE)],
  ])('finds %s', (_, html) => {
    expect(JSON.parse(extractJsonLdRecipe(html) ?? 'null')).toEqual({
      name: 'Bread',
      recipeYield: '2 loaves',
      recipeIngredient: ['500 g flour', '10 g salt'],
      recipeInstructions: [{ '@type': 'HowToStep', text: 'Knead for 10 minutes.' }],
    });
  });

  it('returns nothing for a page without a recipe', () => {
    expect(extractJsonLdRecipe(script({ '@type': 'WebSite' }) + '<p>Hi</p>')).toBeNull();
  });
});

it('keeps list items and headings on their own lines', () => {
  expect(
    htmlToText(`<style>p{}</style><h2>For the
      dough</h2><ul><li><b>500 g</b> flour</li><li>10 g salt</li></ul>Mix.<br/>Bake.`)
  ).toBe('For the dough\n500 g flour\n10 g salt\nMix.\nBake.');
});

it('sends the structured recipe ahead of the text of a long page', async () => {
  const html = `<p>${'My summer in Italy. '.repeat(10_000)}</p>${script(RECIPE)}`;
  jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue({ ok: true, text: async () => html } as Response);
  const complete = llmCompletion as jest.MockedFunction<typeof llmCompletion>;
  complete.mockRejectedValue(new Error('stop here'));

  await expect(importFromUrl('https://example.com/bread', 'openai', 'key')).rejects.toThrow();
  const request = complete.mock.calls[0][3][0].content;
  expect(request).toContain('500 g flour');
  expect(request.indexOf('500 g flour')).toBeLessThan(request.indexOf('My summer in Italy'));
  expect(request.length).toBeLessThan(61_000);
});
