// One OpenAI-compatible client for Gemini, Groq, OpenRouter and Ollama.
// The model never gets tools: it only returns text. Recipients and send decisions never come from it.
import { json } from './net.mjs';

// Default models are aliases that providers keep pointing at a current model. Free model lists change often,
// so testLlm() falls back to a model the account really has (GET /models) and the caller saves it.
export const PROVIDERS = {
  gemini: { baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-flash-latest', keyUrl: 'https://aistudio.google.com/apikey', trains: true },
  groq: { baseURL: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile', keyUrl: 'https://console.groq.com/keys' },
  openrouter: { baseURL: 'https://openrouter.ai/api/v1', model: 'openrouter/free', keyUrl: 'https://openrouter.ai/keys' },
  ollama: { baseURL: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b', keyUrl: 'https://ollama.com/download', local: true },
};

// A failure the wizard can explain: key | quota | model | offline | ollama-off | other.
export class LlmError extends Error {
  constructor(reason, message) { super(message); this.reason = reason; }
}

const headers = (cfg) => ({ 'content-type': 'application/json', ...(cfg.key ? { authorization: `Bearer ${cfg.key}` } : {}) });
const errText = (body) => String(body?.error?.message || body?.[0]?.error?.message || body?.raw || '').slice(0, 200);

function classify(status, body) {
  const msg = errText(body);
  if (status === 401 || status === 403 || /api.?key|unauthori[sz]ed|invalid.*key/i.test(msg)) return new LlmError('key', 'LLM key refused');
  if (status === 429) return new LlmError('quota', 'LLM quota reached, try later');
  if (status === 404 || /model.*(not found|does not exist|not supported|decommissioned|unavailable)|no endpoints/i.test(msg)) return new LlmError('model', `model not available: ${msg}`);
  return new LlmError('other', `LLM error ${status}${msg ? `: ${msg}` : ''}`);
}

async function send(cfg, path, init) {
  const p = PROVIDERS[cfg.provider];
  try {
    return await json(`${p.baseURL}${path}`, { headers: headers(cfg), timeout: p.local ? 180000 : 60000, ...init });
  } catch (e) {
    if (/Blocked/.test(e.message)) throw e;
    throw p.local ? new LlmError('ollama-off', 'Ollama is not running') : new LlmError('offline', `cannot reach ${cfg.provider}: ${e.message}`);
  }
}

/** cfg: { provider, model?, key } */
export async function chat(cfg, { system, user, jsonMode = false, maxTokens = 900, temperature = 0.4 }) {
  const p = PROVIDERS[cfg.provider];
  if (!p) throw new Error('unknown LLM provider');
  if (!p.local && !cfg.key) throw new LlmError('key', 'LLM key missing');
  const t0 = Date.now();
  const { status, body } = await send(cfg, '/chat/completions', {
    method: 'POST',
    body: JSON.stringify({
      model: cfg.model || p.model,
      temperature, max_tokens: maxTokens,
      // Gemini "thinks" by default and the thinking eats max_tokens; keep it minimal for short factual writing.
      ...(cfg.provider === 'gemini' ? { reasoning_effort: 'minimal' } : {}),
      ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    }),
  });
  if (status >= 400) throw classify(status, body);
  if (!Array.isArray(body?.choices)) throw new LlmError('other', 'LLM returned no answer');
  const text = body.choices[0]?.message?.content ?? '';
  return { text, ms: Date.now() - t0 };
}

export async function chatJson(cfg, opts) {
  const { text } = await chat(cfg, { ...opts, jsonMode: true });
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('LLM returned no JSON');
  return JSON.parse(m[0]);
}

// Preferred models per provider, best first, chosen among what the account lists.
const PREFER = {
  gemini: [/^gemini-flash-latest$/, /^gemini-[\d.]+-flash$/, /^gemini-[\d.]+-flash-lite$/, /flash/],
  groq: [/llama-3\.3-70b/, /llama-4/, /gpt-oss-120b/, /qwen/, /llama/],
  openrouter: [/^openrouter\/free$/, /:free$/],
  ollama: [/qwen2\.5/, /qwen/, /llama/, /mistral|gemma|phi/, /./],
};
const NOT_CHAT = /embed|whisper|tts|audio|image|vision-only|guard|moderation|live|veo|imagen|aqa/i;

export async function listModels(cfg) {
  const { status, body } = await send(cfg, '/models', { method: 'GET' });
  if (status >= 400) throw classify(status, body);
  return (body?.data || []).map((m) => String(m.id || '').replace(/^models\//, '')).filter((id) => id && !NOT_CHAT.test(id));
}

export function pickModel(provider, ids) {
  for (const re of PREFER[provider] || []) {
    const hits = ids.filter((id) => re.test(id)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
    if (hits.length) return hits[0];
  }
  return null;
}

/** Returns { ok, ms, model } on success, or { ok:false, reason, error }. `model` differs from cfg.model when a fallback was picked. */
export async function testLlm(cfg) {
  const ping = (model) => chat({ ...cfg, model }, { system: 'Reply with the single word OK.', user: 'ping', maxTokens: 64, temperature: 0 });
  let model = cfg.model || PROVIDERS[cfg.provider]?.model;
  try {
    try {
      const { ms } = await ping(model);
      return { ok: true, ms, model };
    } catch (e) {
      if (e.reason !== 'model') throw e;
      const alt = pickModel(cfg.provider, await listModels(cfg));
      if (!alt) throw new LlmError(cfg.provider === 'ollama' ? 'ollama-pull' : 'model', 'no usable model on this account');
      model = alt;
      const { ms } = await ping(model);
      return { ok: true, ms, model };
    }
  } catch (e) {
    return { ok: false, reason: e.reason || 'other', error: String(e.message).slice(0, 200) };
  }
}
