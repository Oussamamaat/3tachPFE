// The only door to the internet (besides SMTP/IMAP in engine/mail.mjs).
// Every request is checked against a host allowlist; anything else is refused and logged.
import { log } from './audit.mjs';

const BASE = [
  'google.serper.dev',
  'www.google.com', // only to read where a search result's redirect link leads (the profile address)
  'api.quickemailverification.com',
  'api.hunter.io',
  'generativelanguage.googleapis.com',
  'api.groq.com',
  'openrouter.ai',
  'api.github.com', 'github.com', 'objects.githubusercontent.com', 'raw.githubusercontent.com',
  // Moroccan boards (auto-apply harvest)
  'www.stagiaires.ma', 'stagiaires.ma', 'www.rekrute.com', 'www.emploi.ma', 'hi-talents.com', 'www.hi-talents.com',
  'pfedaba.ma', 'joblia.ma', 'www.jobzyn.com', 'pfebooks.com', 'jobs.inwi.ma',
  // ATS public APIs
  'boards-api.greenhouse.io', 'api.lever.co', 'api.ashbyhq.com', 'api.smartrecruiters.com', 'apply.workable.com',
];
// Suffix rules: *.myworkdayjobs.com, company sites discovered by the student, etc. are added at runtime.
const suffixes = new Set(['.myworkdayjobs.com', '.teamtailor.com', '.talent-soft.com', '.csod.com']);
const extra = new Set();
const LOCAL = new Set(['127.0.0.1', 'localhost']); // Ollama only, port-checked below

let recorder = null; // tests: collect every host contacted

export function allowHost(host) { extra.add(host.toLowerCase()); }
export function allowSuffix(s) { suffixes.add(s.toLowerCase()); }
export function recordTo(arr) { recorder = arr; }

export function isAllowed(urlString) {
  let u;
  try { u = new URL(urlString); } catch { return false; }
  const h = u.hostname.toLowerCase();
  if (LOCAL.has(h)) return u.protocol === 'http:' && u.port === '11434';
  if (u.protocol !== 'https:') return false;
  if (BASE.includes(h) || extra.has(h)) return true;
  for (const s of suffixes) if (h.endsWith(s)) return true;
  return false;
}

export async function request(url, opts = {}) {
  if (!isAllowed(url)) {
    log('warn', 'blocked egress', { host: safeHost(url) });
    throw new Error(`Blocked: ${safeHost(url)} is not on the allowlist`);
  }
  recorder?.push(safeHost(url));
  const { timeout = 30000, ...rest } = opts;
  return fetch(url, { ...rest, redirect: rest.redirect ?? 'manual', signal: AbortSignal.timeout(timeout) });
}

export async function json(url, opts) {
  const r = await request(url, opts);
  const text = await r.text();
  let body; try { body = JSON.parse(text); } catch { body = { raw: text.slice(0, 500) }; }
  return { status: r.status, body };
}

function safeHost(url) { try { return new URL(url).hostname; } catch { return 'invalid-url'; } }
