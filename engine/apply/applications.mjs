// What the student does with an offer: apply on the site (the app opens it; the student submits), email the address the
// offer publishes (goes through the email route and its gates), or set it aside. Applications are kept in apply/ledger.json.
import { readJson, writeJson } from '../store.mjs';
import { audit } from '../audit.mjs';
import { publishedEmails, ASKS_FOR_CV, fold } from '../outreach/find.mjs';
import { addContact, contacts, isOptedOut } from '../outreach/campaign.mjs';
import { compose } from '../outreach/compose.mjs';
import { asContact } from './packet.mjs';

export const OFFER_ID = /^[a-z]{2,3}:[A-Za-z0-9:._-]{1,120}$/;
const store = () => readJson('apply/offers.json', {});
export const ledger = () => readJson('apply/ledger.json', []);

export function getOffer(id) {
  if (typeof id !== 'string' || !OFFER_ID.test(id)) throw new Error('bad offer id');
  const o = store()[id];
  if (!o) throw new Error('unknown offer');
  return o;
}
function setStatus(id, patch) {
  const s = store();
  Object.assign(s[id], patch);
  writeJson('apply/offers.json', s);
  return s[id];
}

/** The address an offer itself asks candidates to write to (company domain, or a free mailbox when the text asks for CVs). */
export function offerEmail(o) {
  const asks = ASKS_FOR_CV.test(o.description);
  return publishedEmails(o.description, { allowFree: asks })[0] || null;
}

/** Companies already applied to (any offer) or already emailed, folded. Read once for a whole list of offers. */
export function appliedCompanies() {
  return new Set([...ledger().map((x) => fold(x.company)), ...contacts().filter((c) => c.sentAt).map((c) => fold(c.company))].filter(Boolean));
}

/** Same company already applied to or emailed: shown to the student before applying again. */
export function alreadyApplied(o, companies = appliedCompanies()) {
  const co = fold(o.company);
  return !!co && companies.has(co);
}

/** The student applied on the site: one ledger row, tracked in Suivi. */
export function markApplied(id, actor) {
  const o = getOffer(id);
  const l = ledger();
  if (l.some((x) => x.id === id)) throw new Error('already marked as applied');
  l.push({ id, company: o.company, title: o.title, url: o.url, source: o.source, region: o.region, channel: 'web', appliedAt: new Date().toISOString() });
  writeJson('apply/ledger.json', l);
  setStatus(id, { status: 'applied' });
  audit(actor, 'applied', { offer: id });
  return { id, status: 'applied' };
}

/** Clicked by mistake: the row leaves Tracking and the offer comes back. Only for what the student marked by hand. */
export function unmarkApplied(id, actor) {
  const o = getOffer(id), l = ledger(), row = l.find((x) => x.id === id);
  if (!row || row.channel !== 'web') throw new Error('this application was sent from the app');
  writeJson('apply/ledger.json', l.filter((x) => x.id !== id));
  setStatus(id, { status: o.packet ? 'ready' : 'new' });
  audit(actor, 'applied_undo', { offer: id });
  return { id };
}

export function dismiss(id, actor, on = true) {
  const o = getOffer(id);
  if (o.status === 'applied' || o.status === 'emailed') throw new Error('already applied');
  audit(actor, 'dismiss', { offer: id, on });
  return setStatus(id, { status: on ? 'dismissed' : 'new' });
}

/** Offer with a published address -> a ready email in Contacts (the email gates and approval apply). */
export async function emailOffer(id, profile, { llmCfg = null, actor } = {}) {
  const o = getOffer(id);
  const email = offerEmail(o);
  if (!email) throw new Error('this offer publishes no address');
  if (isOptedOut(email)) throw new Error('this address asked not to be contacted');
  const c = { ...asContact(o), email, domain: email.split('@')[1], emailStatus: 'published', offerId: id, url: o.url };
  const row = addContact(c);
  if (row.status === 'new') {
    const m = await compose(profile, row, { llmCfg });
    const all = contacts();
    Object.assign(all.find((x) => x.id === row.id), { subject: m.subject, text: m.text, lang: m.lang, ai: m.ai, problems: m.problems, status: 'ready' });
    writeJson('outreach/contacts.json', all);
  }
  setStatus(id, { status: 'emailed', contact: row.id });
  audit(actor, 'offer_email', { offer: id, contact: row.id });
  return { contact: row.id };
}

/** Ledger outcome mark (interview / refused / null), same meaning as for emails. */
export function markLedger(id, outcome) {
  const l = ledger();
  const r = l.find((x) => x.id === id);
  if (!r) return null;
  r.outcome = outcome || undefined;
  r.outcomeAt = outcome ? new Date().toISOString() : undefined;
  writeJson('apply/ledger.json', l);
  return r;
}
