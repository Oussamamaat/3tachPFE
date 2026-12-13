// One OpenAI-compatible client for Gemini, Groq, OpenRouter and Ollama.
// The model never gets tools: it only returns text. Recipients and send decisions never come from it.
import { setTimeout as sleep } from 'node:timers/promises';
import { json } from './net.mjs';

// Default models are aliases that providers keep pointing at a current model. Free model lists change often,
// so testLlm() falls back to a model the account really has (GET /models) and the caller saves it.
export const PROVIDERS = {
  gemini: { baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-flash-lite-latest', keyUrl: 'https://aistudio.google.com/apikey', trains: true },
  groq: { baseURL: 'https://api.groq.com/openai/v1', model: 'llama-3.3-70b-versatile', keyUrl: 'https://console.groq.com/keys' },
  openrouter: { baseURL: 'https://openrouter.ai/api/v1', model: 'openrouter/free', keyUrl: 'https://openrouter.ai/keys' },
  ollama: { baseURL: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b', keyUrl: 'https://ollama.com/download', local: true },
};

// A failure the wizard can explain: key | quota | busy | model | offline | ollama-off | ollama-pull | other.
export class LlmError extends Error {
  constructor(reason, message) { super(message); this.reason = reason; }
}

const headers = (cfg) => ({ 'content-type': 'application/json', ...(cfg.key ? { authorization: `Bearer ${cfg.key}` } : {}) });
const errText = (body) => String(body?.error?.message || body?.[0]?.error?.message || body?.raw || '').slice(0, 200);

function classify(status, body) {
  const msg = errText(body);
  if (status === 401 || status === 403 || /api.?key|unauthori[sz]ed|invalid.*key/i.test(msg)) return new LlmError('key', 'The AI service refused this API key');
  if (status === 429) return new LlmError('quota', 'LLM quota reached, try later');
  if (status === 503 || status === 502 || /high demand|overloaded|unavailable/i.test(msg)) return new LlmError('busy', `LLM busy: ${msg}`);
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
  if (!p.local && !cfg.key) throw new LlmError('key', 'No API key saved for the AI model');
  const t0 = Date.now();
  // Gemini "thinks" by default and the thinking eats max_tokens; keep it low for short factual writing.
  // ('minimal' was refused by gemini-flash-latest in Dec 2026; if a model refuses the level, ask again without it.)
  let think = cfg.provider === 'gemini' ? 'low' : null;
  let model = cfg.model || p.model;
  const ask = () => send(cfg, '/chat/completions', {
    method: 'POST',
    body: JSON.stringify({
      model,
      // thinking tokens count against max_tokens: leave room for them, or the answer is cut mid-sentence
      temperature, max_tokens: maxTokens + (think ? 1024 : 0),
      ...(think ? { reasoning_effort: think } : {}),
      ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    }),
  });
  let { status, body } = await ask();
  if (status === 400 && think && /thinking|reasoning/i.test(errText(body))) { think = null; ({ status, body } = await ask()); }
  // A busy model ("high demand") usually answers a few seconds later; Gemini's other free model often has room.
  const busy = () => status === 503 || status === 502;
  if (busy()) { await sleep(2000); ({ status, body } = await ask()); }
  if (busy() && cfg.provider === 'gemini') { model = model === 'gemini-flash-latest' ? 'gemini-flash-lite-latest' : 'gemini-flash-latest'; ({ status, body } = await ask()); }
  if (status >= 400) throw classify(status, body);
  if (!Array.isArray(body?.choices)) throw new LlmError('other', 'LLM returned no answer');
  const text = body.choices[0]?.message?.content ?? '';
  return { text, ms: Date.now() - t0, cut: body.choices[0]?.finish_reason === 'length' };
}

export async function chatJson(cfg, opts) {
  const { text } = await chat(cfg, { ...opts, jsonMode: true });
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('LLM returned no JSON');
  return JSON.parse(m[0]);
}

// Preferred models per provider, best first, chosen among what the account lists.
const PREFER = {
  // flash-lite first: in Dec 2026 it answered in ~6 s while gemini-flash-latest took 25–60 s under load.
  gemini: [/^gemini-flash-lite-latest$/, /^gemini-flash-latest$/, /^gemini-[\d.]+-flash-lite$/, /^gemini-[\d.]+-flash$/, /flash/],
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
