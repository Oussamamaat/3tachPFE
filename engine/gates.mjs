// Every send and submit passes here, whether it comes from the UI or from Claude.
// Overrides are explicit, logged, and last for one batch only.
import { readJson, writeJson } from './store.mjs';
import { audit } from './audit.mjs';

export const DEFAULTS = {
  autopilot: false,
  paused: false, // "Pause everything": nothing leaves, approved or not, follow-ups included
  approvals_needed: 5,
  approvals_done: 0,
  caps: { emails_per_day: 20, applications_per_day: 10, per_company_per_day: 4 },
  window: { days: [1, 2, 3, 4, 5], from: '08:30', to: '17:30' },
};

export function settings() { return { ...DEFAULTS, ...readJson('gates.json', {}) }; }
export function saveSettings(patch, actor) {
  const next = { ...settings(), ...patch };
  writeJson('gates.json', next);
  audit(actor, 'limits', patch);
  return next;
}

let override = null; // { kinds:Set, until: batchId, reason }

export function overrideGate({ kinds, reason, batch }, actor) {
  if (!reason || !batch) throw new Error('override needs a reason and a batch id');
  override = { kinds: new Set(kinds), batch, reason };
  audit(actor, 'override', { kinds, reason, batch });
}
export function endBatch(batch) { if (override?.batch === batch) override = null; }

// Hard floors: never overridable.
const HARD = ['paused', 'optout', 'captcha', 'duplicate', 'invented'];

/**
 * check('email' | 'application', ctx) -> { ok, reasons[] }
 * ctx: { sentToday, sentTodayCompany, approved, optedOut, duplicate, lintOk, batch, now }
 */
export function check(kind, ctx = {}) {
  const s = settings();
  const reasons = [];
  if (s.paused) reasons.push('paused');
  if (ctx.optedOut) reasons.push('optout');
  if (ctx.duplicate) reasons.push('duplicate');
  if (ctx.captcha) reasons.push('captcha');
  if (ctx.lintOk === false) reasons.push('invented');
  if (!ctx.approved && !s.autopilot) reasons.push('autopilot_off');
  if (!ctx.approved && s.approvals_done < s.approvals_needed) reasons.push('approvals_needed');
  const cap = kind === 'email' ? s.caps.emails_per_day : s.caps.applications_per_day;
  if ((ctx.sentToday ?? 0) >= cap) reasons.push('daily_cap');
  if (kind === 'email' && (ctx.sentTodayCompany ?? 0) >= s.caps.per_company_per_day) reasons.push('company_cap');
  // a form the student approved can leave at any hour: only emails wait for office hours
  if (!(kind !== 'email' && ctx.approved) && !inWindow(s.window, ctx.now ?? new Date())) reasons.push('outside_window');

  const lifted = override && override.batch === ctx.batch ? override.kinds : new Set();
  const left = reasons.filter((r) => HARD.includes(r) || !lifted.has(r));
  return { ok: left.length === 0, reasons: left };
}

/** When sending can start again: the next opening of the window (after today when today's limit is reached). */
export function nextOpen(w, now, afterToday = false) {
  const [h, m] = w.from.split(':').map(Number);
  for (let i = afterToday ? 1 : 0; i < 8; i++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i, h, m);
    if (w.days.includes(d.getDay()) && d > now) return d;
  }
  return null;
}

export function inWindow(w, now) {
  if (!w.days.includes(now.getDay())) return false;
  const hm = now.toTimeString().slice(0, 5);
  return hm >= w.from && hm <= w.to;
}
