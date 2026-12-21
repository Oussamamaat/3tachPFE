// Tracking: one list for everything sent (emails and applications), the student's outcome marks,
// and the "this week" events on the home screen. Reads outreach/contacts.json; writes only the outcome fields.
import { contacts, update, answered, siteOf } from './outreach/campaign.mjs';
import { audit } from './audit.mjs';
import { ledger, markLedger, OFFER_ID } from './apply/applications.mjs';

// Stage shown to the student. A mark set by the student (interview / refused) wins over what the inbox says.
export function stageOf(r) {
  if (r.outcome) return r.outcome;                       // 'interview' | 'refused'
  return { replied: 'reply', followed_up: 'follow', auto_reply: 'sent', sent: 'sent', bounced: 'bounced', optout: 'optout' }[r.status] || null;
}

/** Everything sent, newest activity first. note: { key, vars } for the UI to translate. */
export function rows() {
  const all = contacts(), done = answered(all);
  return all.filter((r) => r.sentAt).map((r) => {
    const stage = stageOf(r);
    const last = r.outcomeAt || r.repliedAt || r.followupAt || r.sentAt;
    let note = null;
    if (['reply', 'interview', 'handled', 'refused'].includes(stage)) note = r.reply ? { key: 'tr.n.reply', vars: { from: r.reply.from, subject: r.reply.subject } } : null;
    else if (stage === 'follow') note = { key: 'tr.n.followed', vars: { d: r.followupAt } };
    else if (stage === 'sent') note = r.status === 'auto_reply' ? { key: 'tr.n.auto' } : r.followupDue && !done.has(siteOf(r)) ? { key: 'tr.n.followDue', vars: { d: r.followupDue } } : null;
    else if (stage === 'bounced') note = { key: 'tr.n.bounced' };
    else if (stage === 'optout') note = { key: 'tr.n.optout' };
    return { id: r.id, route: 'email', company: r.company, who: r.name || '', title: r.title || '', email: r.email, sentAt: r.sentAt, last, stage, note,
      reply: r.reply || null, subject: r.subject };
  }).concat(ledger().map((a) => ({ id: a.id, route: 'application', company: a.company, who: '', title: a.title, sentAt: a.appliedAt,
    last: a.outcomeAt || a.appliedAt, stage: a.outcome || 'sent', note: null, reply: null, subject: '' }))).sort((a, b) => String(b.last).localeCompare(String(a.last)));
}

export function counts(list = rows()) {
  const c = (f) => list.filter(f).length;
  return { all: list.length, reply: c((r) => ['reply', 'interview', 'handled'].includes(r.stage)), sent: c((r) => ['sent', 'follow'].includes(r.stage)),
    interview: c((r) => r.stage === 'interview'), refused: c((r) => r.stage === 'refused'), bounced: c((r) => ['bounced', 'optout'].includes(r.stage)) };
}

/** The student says what a reply was. outcome: 'interview' | 'refused' | null (undo). */
export function markOutcome(id, outcome, actor) {
  // handled: the student has read and dealt with the reply, and it was neither
  if (![null, 'interview', 'refused', 'handled'].includes(outcome)) throw new Error('outcome must be interview, refused, handled or null');
  if (OFFER_ID.test(id)) {
    const a = markLedger(id, outcome);
    if (!a) throw new Error('nothing was sent to this contact');
    audit(actor, 'outcome', { offer: id, outcome });
    return { id, stage: a.outcome || 'sent' };
  }
  const r = contacts().find((x) => x.id === id);
  if (!r || !r.sentAt) throw new Error('nothing was sent to this contact');
  // An interview or a refusal also stops the follow-up.
  const out = update(id, { outcome: outcome || undefined, outcomeAt: outcome ? new Date().toISOString() : undefined, ...(outcome ? { followupDue: null } : {}) });
  audit(actor, 'outcome', { contact: id, outcome });
  return { id: out.id, stage: stageOf(out) };
}

/** Home "this week": the last 7 days, newest first. Each event: { tone, key, vars, at }. */
export function events(now = new Date(), limit = 6) {
  const since = new Date(now.getTime() - 7 * 864e5).toISOString();
  const out = [];
  const sentByDay = {};
  for (const r of contacts()) {
    if (r.outcome === 'interview' && r.outcomeAt >= since) out.push({ tone: 'clay', key: 'ev.interview', vars: { co: r.company }, at: r.outcomeAt });
    if (r.repliedAt >= since) out.push({ tone: 'green', key: 'ev.reply', vars: { co: r.company }, at: r.repliedAt });
    if (r.status === 'bounced' && r.sentAt >= since) out.push({ tone: 'madder', key: 'ev.bounced', vars: { co: r.company }, at: r.sentAt });
    if (r.sentAt >= since) (sentByDay[r.sentAt.slice(0, 10)] ||= []).push(r.sentAt);
  }
  for (const a of ledger()) {
    if (a.outcome === 'interview' && a.outcomeAt >= since) out.push({ tone: 'clay', key: 'ev.interview', vars: { co: a.company }, at: a.outcomeAt });
    if (a.appliedAt >= since) out.push({ tone: 'blue', key: 'ev.applied', vars: { co: a.company }, at: a.appliedAt });
  }
  for (const [day, list] of Object.entries(sentByDay)) out.push({ tone: 'blue', key: 'ev.sent', vars: { n: list.length }, at: list.sort().at(-1), day });
  return out.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}
