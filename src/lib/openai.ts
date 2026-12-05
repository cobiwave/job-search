import OpenAI from 'openai';
import { LLM_JSON_SCHEMA, type CompleteFn } from '../pipeline/llm.js';

/** Adaptador mínimo: Chat Completions + Structured Outputs. El SDK reintenta 429/5xx solo. */
export function createOpenAiComplete(apiKey: string): CompleteFn {
  const client = new OpenAI({ apiKey, maxRetries: 3, timeout: 60_000 });
  return async ({ model, messages, maxOutputTokens, temperature }) => {
    const res = await client.chat.completions.create({
      model,
      messages,
      temperature,
      max_completion_tokens: maxOutputTokens,
      response_format: { type: 'json_schema', json_schema: LLM_JSON_SCHEMA },
    });
    const msg = res.choices[0]?.message;
    return {
      content: msg?.content ?? null,
      refusal: msg?.refusal ?? null,
      usage: {
        promptTokens: res.usage?.prompt_tokens ?? 0,
        completionTokens: res.usage?.completion_tokens ?? 0,
        cachedTokens: res.usage?.prompt_tokens_details?.cached_tokens ?? 0,
      },
    };
  };
}
