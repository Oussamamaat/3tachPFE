// One API for the UI (IPC) and the Claude helper (local HTTP / MCP).
// Gates live in the engine functions, so both callers hit the same checks.
import { readJson, writeJson } from './store.mjs';
import * as gates from './gates.mjs';
import { audit, readAudit } from './audit.mjs';
import { redact } from './redact.mjs';

const SECRET_NAMES = ['mail_password', 'serper', 'qev', 'hunter', 'llm'];

/**
 * secrets: { has(name), set(name, value), del(name) } — values never leave the main process through the API.
 * Each method: { fn(args, ctx), uiOnly?: true }. ctx.actor is 'ui' or 'claude'.
 */
export function createApi({ secrets, hooks = {} }) {
  const m = {
    status: { fn: () => {
      const prefs = readJson('prefs.json', {});
      const g = gates.settings();
      return {
        onboarded: !!prefs.onboarded,
        lang: prefs.lang || 'fr',
        name: readJson('profile.json', {})?.personal?.first_name || '',
        autopilot: g.autopilot,
        approvals: { done: g.approvals_done, needed: g.approvals_needed },
        caps: g.caps,
        window: g.window,
        counts: hooks.counts?.() ?? { contacts: 0, sent: 0, applications: 0, replies: 0, offers: 0 },
        secrets: Object.fromEntries(SECRET_NAMES.map((n) => [n, secrets.has(n)])),
      };
    } },

    setLang: { fn: ({ lang }) => {
      if (!['fr', 'en'].includes(lang)) throw new Error('lang must be fr or en');
      writeJson('prefs.json', { ...readJson('prefs.json', {}), lang });
      return { lang };
    } },

    setAutopilot: { fn: ({ on }, ctx) => {
      const g = gates.settings();
      if (on && g.approvals_done < g.approvals_needed) throw new Error(`approve ${g.approvals_needed - g.approvals_done} more item(s) first`);
      return gates.saveSettings({ autopilot: !!on }, ctx.actor);
    } },

    setLimits: { fn: ({ caps, window }, ctx) => {
      const patch = {};
      if (caps) patch.caps = { ...gates.settings().caps, ...pickNumbers(caps, ['emails_per_day', 'applications_per_day', 'per_company_per_day']) };
      if (window) patch.window = { ...gates.settings().window, ...window };
      return gates.saveSettings(patch, ctx.actor);
    } },

    overrideGate: { fn: (args, ctx) => { gates.overrideGate(args, ctx.actor); return { ok: true }; } },

    audit: { fn: ({ limit } = {}) => readAudit(limit) },

    // Secrets: write-only from the UI. Claude can see whether a key exists, never its value.
    setSecret: { uiOnly: true, fn: ({ name, value }, ctx) => {
      if (!SECRET_NAMES.includes(name)) throw new Error('unknown secret');
      if (typeof value !== 'string' || value.length > 512) throw new Error('bad value');
      value ? secrets.set(name, value.trim()) : secrets.del(name);
      audit(ctx.actor, 'secret', { name, set: !!value });
      return { ok: true };
    } },
  };
  return m;
}

export async function dispatch(api, method, args, actor) {
  const entry = Object.hasOwn(api, method) ? api[method] : null;
  if (!entry) throw new Error(`unknown method ${String(method).slice(0, 40)}`);
  if (entry.uiOnly && actor !== 'ui') throw new Error('this action is only available in the app window');
  try {
    return await entry.fn(args ?? {}, { actor });
  } catch (e) {
    throw new Error(redact(e.message));
  }
}

function pickNumbers(obj, keys) {
  const out = {};
  for (const k of keys) if (obj[k] !== undefined) {
    const n = Number(obj[k]);
    if (!Number.isInteger(n) || n < 0 || n > 2000) throw new Error(`${k} must be 0–2000`);
    out[k] = n;
  }
  return out;
}
