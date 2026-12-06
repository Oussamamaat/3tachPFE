// One API for the UI (IPC) and the Claude helper (local HTTP / MCP).
// Gates live in the engine functions, so both callers hit the same checks.
import { readJson, writeJson } from './store.mjs';
import * as gates from './gates.mjs';
import { audit, readAudit } from './audit.mjs';
import { redact } from './redact.mjs';
import * as profile from './profile.mjs';
import { importCv, quickFields } from './cv.mjs';
import { detectHardware } from './hardware.mjs';
import { buildTargeting, refineWithLlm } from './targeting.mjs';
import { PROVIDERS, testLlm } from './llm.mjs';
import { testKey } from './keys.mjs';
import { selfTest as mailSelfTest, isEmail } from './mail.mjs';

const SECRET_NAMES = ['mail_password', 'serper', 'qev', 'hunter', 'llm'];

/**
 * secrets: { has(name), set(name, value), del(name) } — values never leave the main process through the API.
 * Each method: { fn(args, ctx), uiOnly?: true }. ctx.actor is 'ui' or 'claude'.
 */
export function createApi({ secrets, hooks = {} }) {
  const llmCfg = () => {
    const l = readJson('prefs.json', {}).llm;
    if (!l) throw new Error('choose an AI model first');
    return { provider: l.provider, model: l.model, key: PROVIDERS[l.provider]?.local ? null : secrets.get('llm') };
  };
  const mailAccount = () => {
    const mb = readJson('prefs.json', {}).mailbox;
    const pass = secrets.get('mail_password');
    if (!mb || !pass) throw new Error('mailbox not set up');
    return { user: mb.address, pass: pass.replace(/\s+/g, '') };
  };
  const m = {
    status: { fn: () => {
      const prefs = readJson('prefs.json', {});
      const g = gates.settings();
      return {
        onboarded: !!prefs.onboarded,
        mailbox: prefs.mailbox || null,
        llm: prefs.llm || null,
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

    // ---- Onboarding (Phase 1) ----
    fields: { fn: () => profile.fieldPacks().map(({ id, fr, en }) => ({ id, fr, en })) },
    getProfile: { fn: () => profile.getProfile() },
    saveProfile: { fn: (patch, ctx) => { const p = profile.saveProfile(patch); audit(ctx.actor, 'profile', { keys: Object.keys(patch) }); return p; } },

    importCv: { uiOnly: true, fn: async ({ name, bytes }) => {
      if (!hooks.runWorker) throw new Error('no worker runner');
      const r = await importCv({ name: String(name || ''), bytes }, hooks.runWorker);
      const q = quickFields(r.text, profile.fieldPacks());
      const cur = profile.getProfile();
      const keep = (a, b) => a || b;
      const p = profile.saveProfile({
        personal: { first_name: keep(cur.personal.first_name, q.first_name), last_name: keep(cur.personal.last_name, q.last_name), email: keep(cur.personal.email, q.email), phone: keep(cur.personal.phone, q.phone) },
        course: cur.course || q.course,
        featured_project: cur.featured_project || q.project,
        cv: { type: r.type, file: r.file, adaptable: r.adaptable, original: r.original },
        confirmed: {},
      });
      return { profile: p, found: q, type: r.type, adaptable: r.adaptable };
    } },

    // Suggest lists from the student's own words; nothing is saved until they confirm.
    suggestTargeting: { fn: ({ course, wish }) => buildTargeting(String(course || ''), String(wish || '')) },
    refineTargeting: { fn: async (_a, ctx) => {
      const p = profile.getProfile();
      const t = await refineWithLlm(llmCfg(), { course: p.course, wish: p.wish, current: p.targeting });
      audit(ctx.actor, 'targeting', { refined: true });
      return t; // returned for review, saved only through saveProfile
    } },

    detectHardware: { fn: () => detectHardware() },
    setLlm: { fn: ({ provider, model }, ctx) => {
      if (!PROVIDERS[provider]) throw new Error('unknown provider');
      writeJson('prefs.json', { ...readJson('prefs.json', {}), llm: { provider, model: typeof model === 'string' ? model.slice(0, 80) : undefined } });
      audit(ctx.actor, 'llm', { provider });
      return { provider };
    } },
    testLlm: { fn: () => testLlm(llmCfg()) },
    enrichProfile: { fn: () => profile.enrichWithLlm(llmCfg()) },

    testKey: { fn: ({ name }) => testKey(name, secrets.get(name)) },

    setMailbox: { uiOnly: true, fn: ({ kind, address }, ctx) => {
      if (!['ensmr', 'gmail'].includes(kind)) throw new Error('kind must be ensmr or gmail');
      if (!isEmail(address)) throw new Error('invalid address');
      writeJson('prefs.json', { ...readJson('prefs.json', {}), mailbox: { kind, address: address.trim().toLowerCase() } });
      audit(ctx.actor, 'mailbox', { kind });
      return { ok: true };
    } },
    testMail: { fn: () => mailSelfTest(mailAccount()) },

    finishOnboarding: { uiOnly: true, fn: (_a, ctx) => {
      writeJson('prefs.json', { ...readJson('prefs.json', {}), onboarded: true });
      audit(ctx.actor, 'onboarded');
      return { ok: true };
    } },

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
