// What Claude may bring to the app: leads, never facts taken on trust. Each one is checked here (the page is read, or
// the search result already held), and addresses are only ever built and verified by the app. Nothing here sends.
import crypto from 'node:crypto';
import { readJson, writeJson } from '../store.mjs';
import { contacts, lists, isExcluded, addContact, discover } from './campaign.mjs';
import { seed, seedMatch, sameName, getPage, droppedResults, fold } from './find.mjs';
import { hasMx, domainState } from './verify.mjs';
import { splitName, displayName } from './names.mjs';
import { jsonLdJobs, ranker, rerank, decode } from '../apply/harvest.mjs';

const str = (v, max, what) => {
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw new Error(`${what} is missing or too long`);
  return v.trim();
};
const textOf = (html) => decode(String(html).replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');

/** A public https page, short address (a long one could carry data out of the computer). */
function pageUrl(v) {
  let u; try { u = new URL(str(v, 300, 'link')); } catch { throw new Error('not a link'); }
  if (u.protocol !== 'https:' || u.port || u.username || u.search.length > 80) throw new Error('only a plain https page link is accepted');
  return u;
}
async function read(u, open) {
  const html = await open(u.hostname.toLowerCase(), u.pathname + u.search);
  if (!html) throw new Error('the app could not read this page');
  return html;
}

/** Target companies in the student's sectors, and what is still unknown about each. */
export function coverage(profile) {
  const sectors = (profile.targeting?.sectors || []).map(fold);
  const rows = contacts().filter((r) => r.email);
  const held = new Set(rows.map((r) => r.domain).filter(Boolean));
  const names = new Set(rows.map((r) => fold(r.company)));
  const state = domainState();
  const all = seed().filter((c) => c.sectors.some((s) => sectors.includes(fold(s))));
  const out = all.map((c) => ({ company: c.name, domain: c.domain || null, contact: held.has(c.domain) || names.has(fold(c.name)), format: state[c.domain]?.pattern || c.pattern || null }));
  return { companies: out.length, withContact: out.filter((c) => c.contact).length, withoutDomain: out.filter((c) => !c.domain).length, withoutFormat: out.filter((c) => !c.format).length,
    missing: out.filter((c) => !c.contact).slice(0, 80) };
}

export const dropped = () => droppedResults(40).map(({ title, snippet, link }) => ({ title, snippet, link }));

/** One person Claude found: name and employer must be readable on the page given. */
export async function suggestLead({ name, company, title = '', link } = {}, { open = getPage } = {}) {
  const person = displayName(str(name, 80, 'name'));
  if (!person || !splitName(person)) throw new Error('give a first and a last name');
  company = str(company, 80, 'company');
  title = String(title).slice(0, 120);
  const u = pageUrl(link);
  const held = Object.values(readJson('outreach/serper.json', {})).flat().find((r) => r.link.split('?')[0] === u.href.split('?')[0]);
  const parts = fold(person).split(/[^a-z]+/).filter((w) => w.length >= 3);
  let checked;
  if (held) {
    const text = fold(`${held.title} ${held.snippet}`);
    if (!parts.every((w) => text.includes(w)) || !text.includes(fold(company))) throw new Error('that search result does not name this person at this company');
    checked = 'search result';
  } else if (/(^|\.)linkedin\.com$/.test(u.hostname)) {
    // LinkedIn is never browsed by the app: the profile address must at least carry the person's name
    if (!/^\/in\//.test(u.pathname) || !parts.some((w) => fold(decodeURIComponent(u.pathname)).includes(w))) throw new Error('this LinkedIn link does not look like that person’s profile');
    checked = 'profile link, not opened';
  } else {
    const text = fold(textOf(await read(u, open)));
    if (!parts.every((w) => text.includes(w)) || !text.includes(fold(company))) throw new Error('the page does not name this person and this company');
    checked = 'page read';
  }
  const known = contacts().find((r) => r.name && fold(r.name) === fold(person));
  if (known) return { added: false, why: 'already a contact', id: known.id };
  const row = { kind: /recrut|talent|\brh\b|\bhr\b|drh|ressources humaines/i.test(title) ? 'rh' : 'field', name: person, company, title, domain: '', region: 'MA', email: '', emailStatus: 'none', url: u.href, source: 'claude' };
  if (isExcluded(row, lists())) throw new Error('this company is on the exclusion list');
  return { added: true, id: addContact(row).id, checked, next: 'find_contacts builds and verifies the address' };
}

/** A corrected website: it must receive mail and its home page must carry the company's name. */
export async function setCompanyDomain({ company, domain } = {}, { open = getPage, mx = hasMx } = {}) {
  company = str(company, 80, 'company');
  domain = str(domain, 100, 'domain').toLowerCase().replace(/^www\./, '');
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(domain)) throw new Error('not a domain');
  if ((await mx(domain)) !== true) throw new Error('this domain receives no mail');
  const html = fold(await open(domain, '/'));
  const names = fold(company).split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !/^(maroc|morocco|group|groupe|sarl)$/.test(w));
  if (!html || !names.length || !names.every((w) => html.includes(w))) throw new Error('its home page does not carry this company name');
  const set = readJson('outreach/domains-set.json', {});
  set[fold(company)] = domain;
  writeJson('outreach/domains-set.json', set);
  const rows = contacts();
  let again = 0;
  for (const r of rows) if (r.status === 'new' && r.name && sameName(r.company, company) && r.emailStatus !== 'verified') { Object.assign(r, { domain: '', email: '', emailStatus: 'none', why: '' }); again++; }
  writeJson('outreach/contacts.json', rows);
  return { domain, contactsToRecheck: again, replaces: seedMatch(company)?.domain || null };
}

/** An offer found anywhere: the page must show it; it is then ranked like every other. */
export async function addOfferLink({ link, title, company, location = 'Maroc' } = {}, profile, { open = getPage } = {}) {
  const u = pageUrl(link);
  const html = await read(u, open);
  const job = jsonLdJobs(html)[0];
  title = job?.title ? decode(job.title) : str(title, 150, 'title');
  company = job?.hiringOrganization?.name ? decode(job.hiringOrganization.name) : str(company, 80, 'company');
  const text = textOf(job?.description || html).slice(0, 5000);
  const seen = fold(textOf(html) + ' ' + text);
  if (!job && (!seen.includes(fold(company)) || !fold(title).split(/[^a-z0-9]+/).filter((w) => w.length >= 4).every((w) => seen.includes(w)))) throw new Error('the page does not show this title and company');
  const id = `cl:${crypto.createHash('sha1').update(u.href).digest('hex').slice(0, 12)}`;
  const offer = { id, company, title, location: str(location, 100, 'location'), url: u.href, description: text, postedAt: job?.datePosted || new Date().toISOString(), source: 'claude', region: '' };
  if (!ranker(profile)(offer)) throw new Error('not listed: it must be an internship, in one of the student’s regions, about their field');
  const raw = readJson('apply/raw.json', {});
  raw[id] = { ...offer, fetchedAt: new Date().toISOString() };
  writeJson('apply/raw.json', raw);
  rerank(profile, { raw });
  return { id, listed: true };
}

/** Sharper searches written by Claude. Without confirm it only says what they would cost. */
export async function runSearches({ queries, confirm = false } = {}, { profile, keys }) {
  if (!Array.isArray(queries) || !queries.length || queries.length > 10) throw new Error('give 1 to 10 searches');
  const list = queries.map((q) => str(q, 250, 'search'));
  const cache = readJson('outreach/serper.json', {});
  const cost = list.filter((q) => !cache[q]).length;
  if (!confirm) return { credits: cost, alreadyPaid: list.length - cost, next: 'ask the student, then call again with confirm: true' };
  if (!keys.serper) throw new Error('no Serper key');
  const extra = list.map((q) => ({ q, gl: 'ma', hl: 'fr', region: 'MA', shape: 'claude', loose: true,
    kind: /linkedin\.com\/posts/.test(q) ? 'posts' : /ENSMR|ENIM/i.test(q) ? 'alumni' : /recrut|talent|"rh|\bRH\b/i.test(q) ? 'rh' : 'field' }));
  return { credits: cost, ...(await discover({ profile, keys, queries: extra })) };
}

