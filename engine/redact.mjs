// One redactor for every log line, error message and MCP output.
// Known secret values are registered at runtime (from safeStorage); patterns catch the rest.
const known = new Set();

export function registerSecret(value) {
  if (typeof value === 'string' && value.length >= 6) known.add(value);
}
export function clearSecrets() { known.clear(); }

const PATTERNS = [
  /\b(sk|pk|gsk|sk-or-v1)[-_][A-Za-z0-9_-]{16,}\b/g, // Groq / OpenRouter / OpenAI-style keys
  /\bAIza[0-9A-Za-z_-]{30,}\b/g,                     // Google (Gemini) API keys
  /\b[a-z]{4} [a-z]{4} [a-z]{4} [a-z]{4}\b/g,        // Gmail app password as Google shows it
  /\b(Bearer|token|apikey|api_key|key|password|pass)(\s*[:=]\s*["']?|["']\s*:\s*["']?|\s+(?=[A-Za-z0-9_-]*\d))[^\s"'&,}]{6,}/gi,
];

export function redact(input) {
  let s = typeof input === 'string' ? input : safeStringify(input);
  for (const v of known) s = s.split(v).join('[secret]');
  for (const re of PATTERNS) {
    s = s.replace(re, (m, a, b) => (b !== undefined && /^(Bearer|token|apikey|api_key|key|password|pass)$/i.test(a) ? `${a}${b}[secret]` : '[secret]'));
  }
  return s;
}

function safeStringify(v) {
  if (v instanceof Error) return `${v.name}: ${v.message}`;
  try { return JSON.stringify(v); } catch { return String(v); }
}
