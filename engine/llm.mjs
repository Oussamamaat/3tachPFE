// One OpenAI-compatible client for Gemini, Groq, OpenRouter and Ollama.
// The model never gets tools: it only returns text. Recipients and send decisions never come from it.
import { json } from './net.mjs';

export const PROVIDERS = {
  gemini: { baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.5-flash', keyUrl: 'https://aistudio.google.com/apikey', trains: true },
  groq: { baseURL: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile', keyUrl: 'https://console.groq.com/keys' },
  openrouter: { baseURL: 'https://openrouter.ai/api/v1', model: 'meta-llama/llama-3.3-70b-instruct:free', keyUrl: 'https://openrouter.ai/keys' },
  ollama: { baseURL: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b', keyUrl: 'https://ollama.com/download', local: true },
};

/** cfg: { provider, model?, key } */
export async function chat(cfg, { system, user, jsonMode = false, maxTokens = 900, temperature = 0.4 }) {
  const p = PROVIDERS[cfg.provider];
  if (!p) throw new Error('unknown LLM provider');
  if (!p.local && !cfg.key) throw new Error('No API key saved for the AI model');
  const t0 = Date.now();
  const { status, body } = await json(`${p.baseURL}/chat/completions`, {
    method: 'POST',
    timeout: p.local ? 180000 : 60000,
    headers: { 'content-type': 'application/json', ...(cfg.key ? { authorization: `Bearer ${cfg.key}` } : {}) },
    body: JSON.stringify({
      model: cfg.model || p.model,
      temperature, max_tokens: maxTokens,
      ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    }),
  });
  if (status === 401 || status === 403) throw new Error('The AI service refused this API key');
  if (status === 429) throw new Error('LLM quota reached, try later');
  if (status >= 400) throw new Error(`LLM error ${status}`);
  const text = body?.choices?.[0]?.message?.content ?? '';
  return { text, ms: Date.now() - t0 };
}

export async function chatJson(cfg, opts) {
  const { text } = await chat(cfg, { ...opts, jsonMode: true });
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('LLM returned no JSON');
  return JSON.parse(m[0]);
}

export async function testLlm(cfg) {
  const { text, ms } = await chat(cfg, { system: 'Reply with the single word OK.', user: 'ping', maxTokens: 5, temperature: 0 });
  return { ok: /ok/i.test(text), ms };
}
