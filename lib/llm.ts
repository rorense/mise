import { claudeCompletion } from '@/lib/anthropic';
import { geminiCompletion } from '@/lib/gemini';
import { chatCompletion } from '@/lib/openai';
import type { AiProvider } from '@/lib/secrets';

export type LlmMessage = {
  role: 'user' | 'assistant';
  content: string;
};

/** Models wrap JSON in a markdown fence despite being told not to. */
export function cleanModelJson(raw: string): string {
  return raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
}

export async function llmCompletion(
  provider: AiProvider,
  apiKey: string,
  system: string,
  messages: LlmMessage[]
): Promise<string> {
  if (provider === 'gemini') {
    return geminiCompletion(apiKey, system, messages);
  }
  if (provider === 'anthropic') {
    return claudeCompletion(apiKey, system, messages);
  }
  return chatCompletion(apiKey, system, messages);
}
