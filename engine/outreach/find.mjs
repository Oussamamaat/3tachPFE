// Find people and companies from the student's targeting (titles, sectors, regions) with Serper.
// Query shapes from .pfe_employer_build_1127/claude_search.py; every query is cached (credits are precious).
import fs from 'node:fs';
import { promises as dns } from 'node:dns';
import { json, request, allowHost } from '../net.mjs';
import { readJson, writeJson } from '../store.mjs';
import { isGeneric, displayName } from './names.mjs';

const SEED = JSON.parse(fs.readFileSync(new URL('../../seed/companies.json', import.meta.url), 'utf8')).companies;
export const seed = () => SEED;

export const PLACES = {
  MA: { gl: 'ma', hl: 'fr', where: 'Maroc' },
  EU: { gl: 'fr', hl: 'fr', where: '(France OR Belgique OR Suisse)' },
  GULF: { gl: 'ae', hl: 'en', where: '(Dubai OR "Abu Dhabi" OR Qatar OR "Saudi Arabia")' },
  AFRICA: { gl: 'sn', hl: 'fr', where: '(Sénégal OR "Côte d\'Ivoire" OR Cameroun OR Gabon)' },
};
const FREE = /^(gmail|yahoo|hotmail|outlook|live|icloud|menara|aol|gmx)\./i;
const SOCIAL = /linkedin|facebook|instagram|linktr|google|wikipedia|youtube|twitter|x\.com|rekrute|emploi\.ma|indeed|glassdoor|kompass|charika|wixsite|blogspot|societe\.com|tiktok/i;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
export const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const or = (arr) => arr.map((s) => `"${String(s).replace(/"/g, '')}"`).join(' OR ');

// Google pages are cached one by one: page 1 keeps the bare query as its key (older caches stay valid).
const pageKey = (q, page) => (page > 1 ? `${q} #page${page}` : q);
const MAX_PAGE = 5;

/**
 * The searches one "Find contacts" run makes, best first. Each costs one Serper credit (cached ones are free).
 * Every query is asked at its first page not searched yet, so "Find more contacts" goes one page deeper each time
 * instead of replaying the same ten results; a query whose last page came back short is used up.
 */
export function plan(profile, { max = 40 } = {}) {
  const t = profile.targeting || {};
  const titles = t.titles || [];
  const sectors = t.sectors || [];
  const RH = '("responsable RH" OR "talent acquisition" OR "chargée de recrutement" OR recruteur OR "HR manager")';
  const SCHOOL = '(ENSMR OR ENIM OR "Mines de Rabat")';
  const q = [];
  for (const r of profile.regions?.length ? profile.regions : ['MA']) {
    const P = PLACES[r];
    if (!P) continue;
    for (const title of titles) q.push({ kind: 'field', region: r, q: `site:linkedin.com/in "${title}" ${P.where}` });
    if (sectors.length) {
      // one recruiter search per sector finds more than one search with every sector OR-ed together
      for (const s of sectors) q.push({ kind: 'rh', region: r, q: `site:linkedin.com/in ${RH} "${s}" ${P.where}` });
      q.push({ kind: 'alumni', region: r, q: `site:linkedin.com/in ${SCHOOL} (${or(sectors)}) ${P.where}` });
      q.push({ kind: 'posts', region: r, q: `site:linkedin.com/posts (stage OR PFE OR stagiaire) (${or(sectors)}) ${P.where} ("envoyez votre CV" OR "CV à" OR "send your CV")` });
    }
    if (titles.length) {
      q.push({ kind: 'alumni', region: r, q: `site:linkedin.com/in ${SCHOOL} (${or(titles.slice(0, 6))}) ${P.where}` });
      q.push({ kind: 'posts', region: r, q: `site:linkedin.com/posts (stage OR PFE OR stagiaire) (${or(titles.slice(0, 6))}) ${P.where} ("envoyez votre CV" OR "CV à" OR "send your CV")` });
    }
  }
  const cache = readJson('outreach/serper.json', {});
  for (let i = q.length - 1; i >= 0; i--) {
    let page = 1;
    while (cache[pageKey(q[i].q, page)] && cache[pageKey(q[i].q, page)].length >= 10 && page < MAX_PAGE) page++;
    if (cache[pageKey(q[i].q, page)]) q.splice(i, 1); // last page searched came back short (or the page limit): used up
    else q[i].page = page;
  }
  // Interleave kinds so a small budget still covers HR, alumni and field people.
  const order = ['rh', 'field', 'alumni', 'posts'];
  q.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  const byKind = order.map((k) => q.filter((x) => x.kind === k));
  const out = [];
  while (out.length < Math.min(max, q.length)) for (const list of byKind) if (list.length && out.length < max) out.push(list.shift());
  return out.map((x) => ({ ...x, gl: PLACES[x.region].gl, hl: PLACES[x.region].hl }));
}

/** Runs searches through Serper (batched, cached). Returns [{...query, results:[{title, link, snippet}]}]. */
export async function search(queries, key) {
  if (!key) throw new Error('Serper key missing');
  const cache = readJson('outreach/serper.json', {});
  const k = (x) => pageKey(x.q, x.page || 1);
  const todo = queries.filter((x) => !cache[k(x)]);
  for (let i = 0; i < todo.length; i += 20) {
    const batch = todo.slice(i, i + 20);
    const r = await json('https://google.serper.dev/search', {
      method: 'POST', headers: { 'X-API-KEY': key, 'Content-Type': 'application/json' },
      body: JSON.stringify(batch.map((x) => ({ q: x.q, gl: x.gl, hl: x.hl, num: 10, ...(x.page > 1 ? { page: x.page } : {}) }))),
    });
    if (r.status === 401 || r.status === 403) throw new Error('Serper refused the key');
    if (r.status === 400 && /credit/i.test(JSON.stringify(r.body))) throw new Error('Serper credits used up');
    if (r.status !== 200 || !Array.isArray(r.body)) throw new Error(`Serper error ${r.status}`);
    batch.forEach((x, j) => { cache[k(x)] = (r.body[j]?.organic || []).map((o) => ({ title: o.title || '', link: o.link || '', snippet: o.snippet || '' })); });
    writeJson('outreach/serper.json', cache);
  }
  return queries.map((x) => ({ ...x, results: cache[k(x)] || [] }));
}

const ROLE = /\b(ing[ée]nieur|engineer|responsable|manager|directeur|directrice|director|head|chef|lead|charg[ée]e?|recruteu?r|recruiter|talent|rh\b|hr\b|drh|ceo|cto|coo|g[ée]rant|fondat|founder|superviseur|technicien|consultant|analyst|sp[ée]cialiste|officer)/i;

// Bidi marks and isolates that Google adds around names when its interface is in Arabic.
const BIDI = /[‎‏‪-‮⁦-⁩]/g;
// Students and interns cannot take an intern: skip them.
const STUDENT = /(?<!\p{L})([ée]l[èe]ve|student|[ée]tudiant|futur[e]? ing|stagiaire|intern(ship)?(?!\p{L})|en recherche|looking for|pfe(?!\p{L}))/iu;
// A "company" that is really a school, a club, a job description or a follower count.
const NOT_COMPANY = /(?<!\p{L})([ée]cole|school|universit|facult|institut|ensmr|enim|forum|club|cpge|lyc[ée]e|[ée]tudiant|student|professeur|teacher|abonn[ée]s|followers|talent acquisition|hr development|recrutement|ing[ée]nierie des)|^imt$/iu;
const NOT_PERSON = /(?<!\p{L})(alumni|club|association|groupe|group|page|official|officiel|recrutement|careers|jobs)(?!\p{L})/iu;
// A snippet fragment, not a company: "Maintenance,", "Design and", "Expert SAV &", "Ismawood depuis 4 ans",
// "Méthodes / Process / Industrialisation", "Supply Chain Management", "Expérience en conception de pièces et".
const FRAGMENT = /([,&\-–—/:;+]|\s(and|et|de|des|du|en|of|the|amp))\s*$|(?<!\p{L})(depuis|since|ans|years?)(?!\p{L})|^(maintenance|m[ée]thodes?|process|industrialisation|supply chain|design|automation|exp[ée]rience|expert|engineering|production)(?!\p{L})/iu;

/**
 * One LinkedIn result -> { name, title, company, url } (or null when it isn't a usable person profile).
 * Serper sometimes returns Google redirect links (google.com/goto?url=...): the caller passes fromPeopleSearch
 * when the query was site:linkedin.com/in, so those still count as profiles.
 */
export function parseProfile({ title, link, snippet }, { fromPeopleSearch = false } = {}) {
  const isProfile = /linkedin\.com\/in\//.test(link) || (fromPeopleSearch && /^https:\/\/www\.google\.com\/goto\?/.test(link));
  if (!isProfile) return null;
  title = String(title).replace(BIDI, ''); snippet = String(snippet || '').replace(BIDI, '');
  const parts = title.replace(/\s*\|\s*LinkedIn.*$/i, '').split(/\s+[-–—|]\s+/).map((s) => s.trim()).filter(Boolean);
  const name = (parts[0] || '').replace(/,.*$/, '').trim();
  const toks = name.split(/\s+/);
  if (!/^[\p{L}][\p{L}' .-]{2,48}$/u.test(name) || toks.length < 2 || toks.length > 5 || ROLE.test(name) || NOT_PERSON.test(name) || toks.some((t) => /^\p{L}\.?$/u.test(t))) return null; // "Amine E." can't be guessed
  let headline = '', company = '';
  if (parts.length >= 3) { headline = parts[1]; company = parts[2]; }
  else if (parts.length === 2) (ROLE.test(parts[1]) ? (headline = parts[1]) : (company = parts[1]));
  if (STUDENT.test(headline) || STUDENT.test(snippet.slice(0, 160))) return null;
  // "Expérience : X", "Experience: X", Arabic "الخبرة: X"
  const exp = snippet.match(/(?:Exp[ée]rience|الخبرة)\s*:\s*([^·|\n]+?)(?:\s*·|\s*$|\s{2})/i);
  if (exp) company = exp[1].trim();
  // "Chef d'atelier chez KIA Maroc": the headline names the company (checked before the snippet guesses below)
  const at = headline.match(/\s(?:chez|at|@|à|au sein de)\s+(.+)$/i);
  if (at) { company = company || at[1].trim(); headline = headline.slice(0, at.index).trim(); }
  // "... Péage chez Autoroutes du Maroc · ..." in the snippet
  if (!company) { const m = snippet.match(/\s(?:chez|at|au sein de)\s+([A-ZÀ-Ý][^·|.,\n]{1,60}?)(?:\s*[·|.,]|\s{2}|$)/); if (m) company = m[1].trim(); }
  // Google often shows "Headline. Company School…" with no label: take the chunk after the first sentence.
  if (!company) {
    const m = snippet.match(/^[^.·]{3,140}\.\s+([^.·]{2,90})/);
    if (m) company = m[1].split(/\s(?:[ÉE]cole|Universit|University|Institut|Facult|ENSMR|ENIM|CPGE|Lyc[ée]e)/)[0].trim();
  }
  company = company.replace(/\.\.\.$|…$/, '').trim();
  if (NOT_COMPANY.test(company) || FRAGMENT.test(company) || ROLE.test(company) || !/[a-z]{2}/i.test(company)) company = ''; // also dates like "٢٠٢٠ - ٢٠٢٣"
  if (!company || company.length > 80 || /^confidential|^confidentiel|freelance|ind[ée]pendant|self.employed/i.test(company)) return null;
  return { name: displayName(name), title: headline.replace(/\s*\.\.\.$/, '').slice(0, 120), company, url: link.split('?')[0] === 'https://www.google.com/goto' ? link : link.split('?')[0] };
}

/** Does this text talk about what the student wants? (any sector, title or keyword word of the targeting) */
export function relevant(text, targeting, { titles = true } = {}) {
  const t = fold(text);
  const terms = [...(targeting?.sectors || []), ...(titles ? targeting?.titles || [] : []), ...(targeting?.keywords || [])].map(fold).filter((x) => x.length >= 4);
  // whole words only ("mines" must not match the first name "Elalamine"); singular or plural
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return terms.some((x) => new RegExp(`(^|[^a-z0-9])${esc(x.replace(/[sx]$/, ''))}[sx]?([^a-z0-9]|$)`).test(t));
}

/**
 * Published addresses in a result text: company-domain addresses. A free mailbox (gmail…) is kept only when
 * allowFree is set: a recruiting post that itself says "send your CV to x@gmail.com".
 */
export function publishedEmails(text, { allowFree = false } = {}) {
  return [...new Set((String(text).match(EMAIL_RE) || []).map((e) => e.toLowerCase().replace(/\.$/, '')))]
    .filter((e) => (allowFree || !FREE.test(e.split('@')[1])) && !/example|domain\.com|exemple|email\.com|sentry|wixpress|\.(png|jpe?g|gif|svg|webp)$/.test(e));
}
export const ASKS_FOR_CV = /(envoy\w* (votre|vos|ton) cv|cv (à|a|au|par mail)|adresse(r)? (votre|vos) (cv|candidature)|send (your|us your) (cv|resume)|candidatures? (à|a)\s)/i;

/** Company name -> domain, from the seed first; otherwise one Serper search for the official website. */
const words = (s) => fold(s).split(/[^a-z0-9]+/).filter((w) => w.length >= 2 && !/^(maroc|morocco|group|groupe|sa|sarl|ltd|inc|the|de|du|des|la|le|et|and|company|corporation)$/.test(w));
export function seedMatch(company) {
  const c = words(company);
  if (!c.length || c.join('').length < 3) return null;
  const has = (big, small) => small.every((w) => big.includes(w));
  // whole words only: "Managem" must not match "CMS Management"
  return SEED.find((s) => words(s.name).join(' ') === c.join(' '))
    || SEED.find((s) => { const n = words(s.name); return n.length && (has(n, c) || has(c, n)) && Math.min(n.join('').length, c.join('').length) >= 3; }) || null;
}

export async function resolveDomain(company, key) {
  const hit = seedMatch(company);
  if (hit) return hit.domain;
  const cache = readJson('outreach/domains.json', {});
  const k = fold(company);
  if (k in cache) return cache[k];
  if (!key) return '';
  const [{ results }] = await search([{ q: `"${company.replace(/"/g, '')}" site officiel`, gl: 'ma', hl: 'fr' }], key);
  let domain = '';
  for (const r of results) {
    let h = ''; try { h = new URL(r.link).hostname.replace(/^www\./, '').toLowerCase(); } catch {}
    const words = fold(company).split(/[^a-z0-9]+/).filter(Boolean);
    const brand = words.find((w) => w.length >= 4);
    // The site's own name must carry the brand: a job board titled "SAMSIC recrute" (dreamjob.ma) is not SAMSIC's site,
    // and the name must start with the company's first word: "Automation" is not rockwellautomation.com.
    // Government and school sites are never a company's (a guess at sam.gov came from a person at "Sam").
    const labels = h.split('.').slice(0, -1);
    const starts = labels.some((l) => l.startsWith(words[0] || '') || (brand && l.startsWith(brand)));
    if (h && !SOCIAL.test(h) && !/\.(gov|edu|mil)(\.[a-z]{2})?$|\.gouv\./.test(h) && starts && (!brand || h.replace(/[^a-z0-9]/g, '').includes(brand))) { domain = h; break; }
  }
  cache[k] = domain;
  writeJson('outreach/domains.json', cache);
  return domain;
}

// ---------- shared inboxes on the company's own site (ported from claude_crawl_lib.py) ----------
const cfdecode = (h) => { const b = Buffer.from(h, 'hex'); return [...b.subarray(1)].map((x) => String.fromCharCode(x ^ b[0])).join(''); };
export function emailsInPage(html) {
  let text = html.replace(/&#64;|&commat;|\[at\]|\(at\)/gi, '@');
  for (const m of html.matchAll(/(?:data-cfemail="|email-protection#)([0-9a-f]{8,})/gi)) { try { text += ' ' + cfdecode(m[1]); } catch {} }
  try { text = decodeURIComponent(text); } catch {}
  return publishedEmails(text);
}

// A company "domain" found on the web must not point the app at the student's own machine or home network.
const PRIVATE = /^(0\.|10\.|127\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|::1$|::$|f[cd]|fe80:|::ffff:(10|127|192\.168|169\.254)\.)/i;
export async function isPublicHost(host) {
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(host) || /\.(localhost|local|internal|lan|home|arpa|test)$/i.test(host)) return false;
  try { const all = await dns.lookup(host, { all: true }); return all.length > 0 && all.every((a) => !PRIVATE.test(a.address)); } catch { return false; }
}

export async function crawlInboxes(domain) {
  if (!(await isPublicHost(domain))) return [];
  allowHost(domain); allowHost('www.' + domain); // the student's target company site, added at run time
  const found = new Set();
  for (const p of ['/', '/contact', '/carrieres', '/recrutement', '/careers', '/nous-rejoindre']) {
    for (const h of [domain, 'www.' + domain]) {
      if (h !== domain && !(await isPublicHost(h))) continue;
      try {
        let r = await request(`https://${h}${p}`, { timeout: 12000, headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' } });
        const loc = r.headers.get('location');
        if (r.status >= 300 && r.status < 400 && loc) {
          const next = new URL(loc, `https://${h}${p}`);
          if (next.hostname.replace(/^www\./, '') !== domain) continue;
          r = await request(next.href, { timeout: 12000 });
        }
        if (r.status !== 200 || !/html/.test(r.headers.get('content-type') || 'html')) continue;
        const html = (await r.text()).slice(0, 1_500_000);
        for (const e of emailsInPage(html)) if (isGeneric(e) && e.endsWith('@' + domain)) found.add(e);
        break; // this host answered; no need to try www.
      } catch { /* site down or blocked: try the next */ }
    }
    if (found.size) break;
  }
  return [...found];
}
