import { llmCompletion, type LlmMessage } from '@/lib/llm';

const MESSAGES: LlmMessage[] = [{ role: 'user', content: 'Extract this' }];

const originalFetch = global.fetch;
const mockFetch = jest.fn();

function reply(body: unknown) {
  mockFetch.mockResolvedValue({ ok: true, json: async () => body });
}

describe('llmCompletion', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    global.fetch = mockFetch;
  });
  afterAll(() => {
    global.fetch = originalFetch;
  });

  it('sends OpenAI a reasoning request without temperature', async () => {
    reply({ choices: [{ message: { content: ' {"title":"Curry"} ' } }] });

    await expect(llmCompletion('openai', 'sk-test', 'Rules', MESSAGES)).resolves.toBe(
      '{"title":"Curry"}'
    );

    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({
      model: 'gpt-6.3-astra',
      reasoning_effort: 'high',
      messages: [{ role: 'system', content: 'Rules' }, ...MESSAGES],
    });
  });

  it('sends Gemini a thinking request without temperature', async () => {
    reply({ candidates: [{ content: { parts: [{ text: ' {"title":"Curry"} ' }] } }] });

    await expect(llmCompletion('gemini', 'key', 'Rules', MESSAGES)).resolves.toBe(
      '{"title":"Curry"}'
    );

    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toContain('/v1beta/models/gemini-4-carbon:generateContent');
    expect(JSON.parse(init.body)).toEqual({
      systemInstruction: { parts: [{ text: 'Rules' }] },
      contents: [{ role: 'user', parts: [{ text: 'Extract this' }] }],
      generationConfig: { thinkingConfig: { thinkingLevel: 'high' } },
    });
  });
});
