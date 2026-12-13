// The student's own files: an earlier mailing campaign (never write twice, remember what bounced), a list of people,
// or a list of companies to leave out. Read on this computer and kept in the data folder; nothing is sent anywhere.
import crypto from 'node:crypto';
import { writeJson } from '../store.mjs';
import { domainState, setDomain } from './verify.mjs';
import { patternOf, splitName, displayName, isGeneric } from './names.mjs';
import { fold } from './find.mjs';
import { contacts, lists, isExcluded } from './campaign.mjs';

/** CSV with quotes, any of , ; or tab -> array of rows. */
export function parseCsv(text) {
  const s = String(text).replace(/^﻿/, '');
  const first = s.slice(0, s.indexOf('\n') + 1 || s.length);
  const sep = [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) { if (c !== '"') cell += c; else if (s[i + 1] === '"') { cell += c; i++; } else quoted = false; continue; }
    if (c === '"') quoted = true;
    else if (c === sep) { row.push(cell.trim()); cell = ''; }
    else if (c === '\n') { row.push(cell.trim()); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell.trim()); rows.push(row); }
  return rows.filter((r) => r.some(Boolean));
}

const COLS = {
  email: /^(e-?mail|adresse( e-?mail)?)$/, name: /^(name|nom|full ?name|nom complet|rh full name)$/, company: /^(company|entreprise|societe|employer)$/,
  title: /^(title|poste|fonction|headline)$/, url: /^(linkedin|url|profile|profil)$/, status: /^(status|statut)$/,
  reason: /^(reason|bounce_reason|motif)$/, sent: /^(sent_at|date d.envoi)$/, country: /^(country|pays)$/,
};
/** Rows of either format as objects with the column names above. */
function records(text) {
  const t = String(text).trim();
  if (t.startsWith('[') || t.startsWith('{')) {
    const j = JSON.parse(t);
    const list = Array.isArray(j) ? j : j.rows || j.contacts || Object.values(j);
    return list.filter((x) => x && typeof x === 'object').map((x) => ({ ...x, url: x.linkedin || x.url, title: x.title || x.poste, sent: x.sent_at || x.sentAt, reason: x.bounce_reason }));
  }
  const [head = [], ...rows] = parseCsv(t);
  const keys = head.map((h) => Object.keys(COLS).find((k) => COLS[k].test(fold(h))) || fold(h));
  return rows.map((r) => Object.fromEntries(keys.map((k, i) => [k, r[i] || ''])));
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;
function outcome(r) {
  const s = fold(r.status);
  if (/opt.?out|unsubscri|stop/.test(s)) return 'optout';
  if (/bounce|invalid|fail/.test(s) || r.reason) return 'bounced';
  if (/repl|repondu/.test(s)) return 'replied';
  if (/^(sent|followed_up|auto_reply|envoye)/.test(s) || r.sent) return 'sent';
  return '';
}

/** Never write twice to these, learn which address shapes reach each company and which ones bounce. */
function history(rows) {
  const l = lists();
  const done = { sent: new Set(l.history.sent), bounced: new Set(l.history.bounced), optout: new Set(l.optout) };
  const shapes = new Map(); // domain -> { good: Set, bad: Set, dead, replied }
  const out = { sent: 0, bounced: 0 };
  for (const r of rows) {
    const email = String(r.email || '').toLowerCase().trim();
    const what = outcome(r);
    if (!what || !EMAIL.test(email)) continue;
    if (what === 'bounced') { done.bounced.add(email); out.bounced++; } else { done.sent.add(email); out.sent++; }
    if (what === 'optout') done.optout.add(email);
    const domain = email.split('@')[1];
    if (!shapes.has(domain)) shapes.set(domain, { good: new Set(), bad: new Set() });
    const d = shapes.get(domain);
    if (what === 'bounced' && /domain does not exist|nxdomain|domain not found/i.test(r.reason || '')) d.dead = true;
    const shape = r.name && !isGeneric(email) ? patternOf(r.name, email) : null;
    if (shape) (what === 'bounced' ? d.bad : d.good).add(shape);
    if (shape && what === 'replied') d.replied = shape;
  }
  for (const [domain, d] of shapes) {
    const st = domainState()[domain] || {};
    const good = new Set([...(st.goodShapes || []), ...d.good]);
    // one person leaving makes an address bounce: a shape is only bad where no message of that shape ever arrived
    const bad = [...new Set([...(st.badShapes || []), ...d.bad])].filter((x) => !good.has(x));
    const pattern = d.replied || st.pattern || [...d.good][0];
    setDomain(domain, { goodShapes: [...good], badShapes: bad, ...(pattern ? { pattern } : {}), ...(d.dead && !good.size ? { mx: false } : {}) });
  }
  const next = { ...l, optout: [...done.optout], history: { sent: [...done.sent], bounced: [...done.bounced] } };
  writeJson('outreach/lists.json', next);
  const all = contacts();
  for (const r of all) if (['new', 'ready', 'approved'].includes(r.status) && (done.sent.has(r.email?.toLowerCase()) || done.bounced.has(r.email?.toLowerCase()))) r.status = 'duplicate';
  writeJson('outreach/contacts.json', all);
  return out;
}

/** People the student already listed (alumni file): their address is then looked up like any search result. */
function people(rows, { school, regions }) {
  const all = contacts();
  const l = lists();
  const seen = new Set(all.flatMap((r) => [r.name && fold(r.name), r.email?.toLowerCase()]).filter(Boolean));
  let added = 0;
  for (const r of rows.slice(0, 3000)) {
    const name = displayName(r.name), company = String(r.company || '').trim().slice(0, 80);
    const email = EMAIL.test(r.email || '') ? r.email.toLowerCase() : '';
    if (!name || !company || !splitName(name) || seen.has(fold(name)) || (email && seen.has(email))) continue;
    if (!regions.includes('EU') && r.country && !/maroc|morocco|المغرب/i.test(r.country)) continue;
    seen.add(fold(name)); if (email) seen.add(email);
    const row = { id: crypto.randomBytes(6).toString('hex'), status: 'new', created: new Date().toISOString(), kind: school ? 'alumni' : 'field', name, company,
      title: String(r.title || '').slice(0, 120), domain: email ? email.split('@')[1] : '', region: 'MA', email, emailStatus: email ? 'unchecked' : 'none',
      url: /^https:\/\/([a-z]+\.)?linkedin\.com\//.test(r.url || '') ? r.url : '', source: 'import' };
    if (isExcluded(row, l)) continue;
    all.push(row); added++;
  }
  writeJson('outreach/contacts.json', all);
  return { people: added };
}

export function importFile({ name, text }, profile) {
  if (typeof text !== 'string' || text.length > 8_000_000) throw new Error('file too large');
  let rows;
  try { rows = records(text); } catch { throw new Error('this file could not be read (CSV or JSON)'); }
  const has = (k) => rows.some((r) => r[k]);
  if (has('email') && rows.some((r) => outcome(r))) return { sent: 0, bounced: 0, people: 0, excluded: 0, ...history(rows) };
  if (has('name') && has('company')) {
    const school = /alumni|ensmr|enim|laur[ée]at/i.test(`${name} ${text.slice(0, 4000)}`);
    return { sent: 0, bounced: 0, excluded: 0, ...people(rows, { school, regions: profile?.regions?.length ? profile.regions : ['MA'] }) };
  }
  if (has('company')) {
    const l = lists();
    const companies = [...new Set([...l.excluded.companies, ...rows.map((r) => fold(r.company)).filter((c) => c.length >= 2)])];
    writeJson('outreach/lists.json', { ...l, excluded: { ...l.excluded, companies } });
    const all = contacts();
    const next = lists();
    for (const r of all) if (['new', 'ready', 'approved'].includes(r.status) && isExcluded(r, next)) r.status = 'excluded';
    writeJson('outreach/contacts.json', all);
    return { sent: 0, bounced: 0, people: 0, excluded: companies.length - l.excluded.companies.length };
  }
  throw new Error('no address, name or company column found in this file');
}
