// Harvest internship offers from public, read-only sources, then keep and rank the ones that match the student's
// own targeting (course, wish, lists). Ported from auto-apply-template/scripts/fetch-offers.mjs + lib/ats.mjs:
// same sources and politeness (robots.txt-permitted sitemaps, delays, per-run caps), but every request goes through
// net.mjs and the IT-only filter is replaced by the student's targeting.
import fs from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { request } from '../net.mjs';
import { readJson, writeJson } from '../store.mjs';
import { relevant, fold } from '../outreach/find.mjs';

const SOURCES = JSON.parse(fs.readFileSync(new URL('./sources.json', import.meta.url), 'utf8'));
const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; 3tachPFE/0.1; student internship search)' };
export const INTERN_TITLE = /\b(stage|stages|stagiaire|stagiaires|pfe|intern(?![a-z])|interns|internship|praktikum|praktikant|trainee|werkstudent|graduation project|end[- ]of[- ]stud|fin d.[ée]tudes)/i;

async function text(url, opts = {}) {
  const r = await request(url, { headers: UA, timeout: 30000, ...opts });
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  return (await r.text()).slice(0, 3_000_000);
}
async function json(url, opts) { try { return JSON.parse(await text(url, opts)); } catch { return null; } }

// HTML entities: numeric ones, accented letters (&eacute; = e + acute accent: French boards write accents this way) and common signs.
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', laquo: '«', raquo: '»',
  hellip: '…', ndash: '–', mdash: '—', times: '×', euro: '€', deg: '°', oelig: 'œ', OElig: 'Œ', szlig: 'ß' };
const MARK = { acute: '́', grave: '̀', circ: '̂', uml: '̈', cedil: '̧', tilde: '̃', ring: '̊' };
export const decode = (s) => String(s || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ' '; }
  const a = e.match(/^([a-z])(acute|grave|circ|uml|cedil|tilde|ring)$/i);
  return ENT[e] ?? (a ? (a[1] + MARK[a[2]]).normalize('NFC') : m);
});
const textOf = (html) => decode(String(html || '').replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/&[a-z]+;/gi, ' ').replace(/\s+/g, ' ').trim();
const sitemapUrls = (xml) => [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((m) => ({
  loc: (m[1].match(/<loc>([^<]+)<\/loc>/) || [])[1], lastmod: (m[1].match(/<lastmod>([^<]+)<\/lastmod>/) || [])[1] || null,
})).filter((u) => u.loc);

/** schema.org JobPosting objects from JSON-LD and Next.js flight data (ported as is). */
export function jsonLdJobs(html) {
  let t = html;
  for (const m of html.matchAll(/self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g)) { try { t += '\n' + JSON.parse('"' + m[1] + '"'); } catch {} }
  const out = [];
  let i = 0;
  while ((i = t.indexOf('"@type":"JobPosting"', i)) >= 0) {
    const ctx = t.lastIndexOf('{"@context"', i);
    const s = ctx >= 0 && i - ctx < 80 ? ctx : t.lastIndexOf('{', i);
    let depth = 0, inStr = false, e = s;
    for (; e < t.length; e++) {
      const c = t[e];
      if (inStr) { if (c === '\\') e++; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true; else if (c === '{') depth++; else if (c === '}') { if (--depth === 0) break; }
    }
    i = e;
    try { out.push(JSON.parse(t.slice(s, e + 1))); } catch {}
  }
  return out;
}
const ldLocation = (j) => [].concat(j.jobLocation || []).map((l) => {
  const a = l.address || {};
  return [...new Set([a.addressLocality, a.addressRegion, a.addressCountry === 'MA' ? 'Morocco' : a.addressCountry].filter(Boolean))].join(', ');
}).filter(Boolean).join(' · ');
const ldOffer = (j, id, source, url) => ({ id, company: decode(j.hiringOrganization?.name || ''), title: decode(j.title || ''), location: ldLocation(j), url: j.url || url,
  description: textOf(j.description).slice(0, 5000), postedAt: j.datePosted || null, validThrough: j.validThrough || null, source, region: 'MA' });

// ---------- which URLs are worth a detail fetch: the slug talks about the student's field ----------
export function slugWords(targeting) {
  const words = [...(targeting?.keywords || []), ...(targeting?.sectors || []), ...(targeting?.titles || [])]
    .flatMap((s) => fold(s).split(/[^a-z0-9]+/)).filter((w) => w.length >= 4 && !/^(ingenieur|engineer|responsable|manager|chef|directeur|genie|des|les)$/.test(w));
  return new Set(words.map((w) => w.replace(/[sx]$/, '')));
}
const slugHit = (slug, words) => fold(slug).split(/[^a-z0-9]+/).some((w) => words.has(w.replace(/[sx]$/, '')));
const internish = (slug) => /(^|-)(stage|stages|stagiaire|stagiaires|pfe|internship|intern)(-|$)/.test(fold(slug));

async function details(cands, seen, max, delay, toOffer) {
  const out = [];
  let n = 0;
  for (const c of cands) {
    if (n >= max) break;
    if (seen[c.id]) continue;
    n++;
    try { const o = toOffer(await text(c.loc), c); if (o) out.push(o); } catch { /* dead link: retried next run */ }
    await sleep(delay);
  }
  return out;
}

const MA = {
  'stagiaires.ma': async (cfg, seen, words) => {
    const maxAge = Date.now() - (cfg.max_age_days ?? 45) * 864e5;
    const urls = [];
    for (const sm of ['offre-sitemap.xml', 'offre-sitemap2.xml', 'offre-sitemap3.xml']) { try { urls.push(...sitemapUrls(await text(`https://www.stagiaires.ma/${sm}`))); } catch {} }
    const cands = urls.map((u) => ({ ...u, num: (u.loc.match(/stage-emploi-maroc\/(\d+)/) || [])[1] }))
      .filter((u) => u.num && (!u.lastmod || +new Date(u.lastmod) >= maxAge) && slugHit(u.loc.split('/').pop(), words))
      .map((u) => ({ ...u, id: `stg:${u.num}` })).sort((a, b) => +b.num - +a.num);
    return details(cands, seen, cfg.max_details ?? 60, 1200, (html, c) => { const j = jsonLdJobs(html)[0]; return j ? ldOffer(j, c.id, 'stagiaires.ma', c.loc) : null; });
  },
  rekrute: async (cfg, seen, words) => {
    const urls = sitemapUrls(await text('https://www.rekrute.com/sitemap.xml')).filter((u) => /\/offre-emploi-.+-\d+\.html$/.test(u.loc));
    const cands = urls.map((u) => { const m = u.loc.match(/offre-emploi-(.+?)-recrutement-(.+)-(\d+)\.html$/); return m ? { ...u, id: `rk:${m[3]}`, titleSlug: m[1] } : null; })
      .filter((u) => u && internish(u.titleSlug) && slugHit(u.titleSlug, words));
    return details(cands, seen, cfg.max_details ?? 30, 1500, (html, c) => {
      const t = decode((html.match(/<title>([^<]*)<\/title>/) || [])[1] || '').replace(/^Offre\s+d.emploi\s+/i, '').trim();
      const parts = t.split(/\s+-\s+/);
      const company = parts.length >= 3 ? parts.pop() : '';
      const city = parts.length >= 2 ? parts.pop() : '';
      const at = html.search(/Poste\s*:|Profil recherch|Entreprise\s*:/);
      return { id: c.id, company: company.trim(), title: parts.join(' - ').trim() || c.titleSlug.replace(/-/g, ' '), location: `${city}, Morocco`, url: c.loc,
        description: textOf(html.slice(at >= 0 ? at - 200 : 0)).slice(0, 5000).replace(/exemple@email\.com/g, ''), postedAt: c.lastmod, source: 'rekrute', region: 'MA' };
    });
  },
  'hi-talents': async (cfg, seen, words) => {
    const html = await text('https://hi-talents.com/internships');
    const slugs = [...new Set([...html.matchAll(/href="\/internships\/([a-z0-9-]+)"/g)].map((m) => m[1]))].filter((s) => slugHit(s, words));
    return details(slugs.map((s) => ({ loc: `https://hi-talents.com/internships/${s}`, id: `hit:${s}` })), seen, cfg.max_details ?? 20, 1000, (h, c) => {
      const j = jsonLdJobs(h)[0];
      if (!j) return null;
      const o = ldOffer(j, c.id, 'hi-talents', c.loc);
      o.region = /maroc|morocco/i.test(o.location) ? 'MA' : '';
      return o;
    });
  },
};

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
const countryName = (code) => { try { return code ? regionNames.of(String(code).toUpperCase()) : ''; } catch { return code || ''; } };
const strip = (h) => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

export const ATS = {
  greenhouse: async (slug) => (await json(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`))?.jobs?.map((j) => ({
    id: `gh:${slug}:${j.id}`, company: j.company_name || slug, title: j.title, location: (j.location?.name || '').trim(), url: j.absolute_url,
    description: strip(decode(j.content)).slice(0, 5000), postedAt: j.first_published || j.updated_at || null, source: 'greenhouse', region: '' })) || [],
  lever: async (slug) => { const d = await json(`https://api.lever.co/v0/postings/${slug}?mode=json`); return Array.isArray(d) ? d.map((j) => ({
    id: `lv:${slug}:${j.id}`, company: slug, title: j.text, location: [].concat(j.categories?.location || []).join(', '), url: j.hostedUrl,
    description: (j.descriptionPlain || strip(j.description)).slice(0, 5000), postedAt: j.createdAt ? new Date(+j.createdAt).toISOString() : null, source: 'lever', region: '' })) : []; },
  ashby: async (slug) => (await json(`https://api.ashbyhq.com/posting-api/job-board/${slug}?includeCompensation=false`))?.jobs?.map((j) => ({
    id: `as:${slug}:${j.id}`, company: j.company || slug, title: j.title, location: j.location || '', url: j.jobUrl, description: (j.descriptionPlain || '').slice(0, 5000),
    postedAt: j.publishedAt || null, source: 'ashby', region: '' })) || [],
  smartrecruiters: async (entry) => {
    const [slug, country] = entry.split('@');
    const d = await json(`https://api.smartrecruiters.com/v1/companies/${slug}/postings?limit=100${country ? `&country=${country}` : ''}`);
    return (d?.content || []).map((j) => ({ id: `sr:${slug}:${j.id}`, company: j.company?.name || slug, title: j.name,
      location: [j.location?.city, countryName(j.location?.country)].filter(Boolean).join(', '), url: `https://jobs.smartrecruiters.com/${slug}/${j.id}`,
      description: '', postedAt: j.releasedDate || null, source: 'smartrecruiters', region: (j.location?.country || '').toUpperCase() }));
  },
  // Workday public CXS API, slug "tenant|wdN|site": search internship words, read new postings' details (cached).
  workday: async (slug) => {
    const [t, wd, site] = String(slug).split('|');
    if (!/^[a-z0-9-]+$/i.test(t || '') || !/^wd\d+$/.test(wd || '') || !site) return [];
    const base = `https://${t}.${wd}.myworkdayjobs.com`;
    const H = { 'Content-Type': 'application/json', Accept: 'application/json', ...UA };
    const seen = new Map();
    for (const term of ['intern', 'stage', 'internship']) {
      const d = await json(`${base}/wday/cxs/${t}/${site}/jobs`, { method: 'POST', headers: H, body: JSON.stringify({ appliedFacets: {}, limit: 20, offset: 0, searchText: term }) });
      for (const p of d?.jobPostings || []) if (p.externalPath && INTERN_TITLE.test(p.title)) seen.set(p.externalPath, p);
    }
    const cache = readJson('apply/wd-cache.json', {});
    const out = [];
    let fetched = 0;
    for (const p of seen.values()) {
      const id = `wd:${t}:${p.externalPath.split('_').pop()}`;
      if (cache[id]) { out.push(cache[id]); continue; }
      if (fetched++ >= 15) continue;
      const i = (await json(`${base}/wday/cxs/${t}/${site}${p.externalPath}`, { headers: H }))?.jobPostingInfo;
      if (!i) continue;
      cache[id] = { id, company: t, title: i.title || p.title, location: [i.location, i.country?.descriptor].filter(Boolean).join(', '),
        url: i.externalUrl || `${base}/en-US/${site}${p.externalPath}`, description: strip(i.jobDescription).slice(0, 5000), postedAt: i.startDate || null, source: 'workday', region: '' };
      out.push(cache[id]);
      await sleep(400);
    }
    writeJson('apply/wd-cache.json', cache);
    return out;
  },
};

// ---------- region of an offer, from its location text ----------
const GULF = /(united arab emirates|uae|dubai|abu dhabi|saudi|riyadh|jeddah|qatar|doha|kuwait|bahrain|oman|muscat)/i;
const AFRICA = /(senegal|sénégal|dakar|c[ôo]te d.ivoire|abidjan|cameroon|cameroun|gabon|nigeria|kenya|ghana|tunisi|alg[ée]ri|egypt|south africa|mali|burkina|rwanda|ethiopia)/i;
const EU = /(france|paris|lyon|germany|deutschland|berlin|munich|belgium|belgique|brussels|netherlands|amsterdam|spain|españa|madrid|barcelona|italy|ital|portugal|lisbon|switzerland|suisse|zurich|gen[eè]ve|austria|ireland|dublin|sweden|denmark|finland|norway|poland|czech|luxembourg|europe)/i;
export function regionOf(o) {
  if (o.region === 'MA' || /maroc|morocco|casablanca|rabat|tanger|marrakech|f[eè]s|agadir|k[ée]nitra|kenitra|safi|khouribga|jorf|el jadida|benguerir|ouarzazate|oujda|mohammedia|settat|nador/i.test(o.location)) return 'MA';
  if (GULF.test(o.location) || ['AE', 'SA', 'QA', 'KW', 'BH', 'OM'].includes(o.region)) return 'GULF';
  if (AFRICA.test(o.location)) return 'AFRICA';
  if (EU.test(o.location) || ['FR', 'DE', 'BE', 'NL', 'ES', 'IT', 'PT', 'CH', 'AT', 'IE', 'SE', 'DK', 'FI', 'NO', 'PL', 'CZ', 'LU'].includes(o.region)) return 'EU';
  return '';
}

/**
 * Keep and rank: an internship, in one of the student's regions, about what the student wants. Higher = better.
 * score: titles in the offer title 3, sector/keyword in title 2, anywhere in the text 1 each (max 6), Morocco +2, fresh +1.
 */
export function rank(o, profile, now = Date.now()) {
  const t = profile.targeting || {};
  const region = regionOf(o);
  if (!(profile.regions?.length ? profile.regions : ['MA']).includes(region)) return null;
  // boards mix jobs and internships: the title must say it is one (hi-talents lists internships only)
  if (!INTERN_TITLE.test(o.title) && o.source !== 'hi-talents') return null;
  if (o.validThrough && Date.parse(o.validThrough) < now) return null;
  const inTitle = (list) => list.filter((x) => relevant(o.title, { keywords: [x] })).length;
  const inText = [...(t.titles || []), ...(t.sectors || []), ...(t.keywords || [])].filter((x) => relevant(`${o.title} ${o.description}`, { keywords: [x] })).length;
  if (!inText) return null;
  const age = o.postedAt ? (now - Date.parse(o.postedAt)) / 864e5 : 99;
  const score = 3 * inTitle(t.titles || []) + 2 * inTitle([...(t.sectors || []), ...(t.keywords || [])]) + Math.min(6, inText) + (region === 'MA' ? 2 : 0) + (age <= 14 ? 1 : 0);
  return { score, region };
}

/** One harvest run. Returns { found, kept, errors }. Offers are stored in apply/offers.json keyed by id. */
export async function harvest(profile, { only = null, log = () => {} } = {}) {
  const store = readJson('apply/offers.json', {});
  const seen = readJson('apply/seen.json', {});
  const words = slugWords(profile.targeting);
  const regions = profile.regions?.length ? profile.regions : ['MA'];
  let found = 0, kept = 0;
  const errors = [];
  // Each source's offers are stored as soon as it answers: closing the app mid-run keeps what was found.
  const keep = (list) => {
    for (const o of list) {
      seen[o.id] = 1;
      const r = rank(o, profile);
      if (!r) continue;
      const prev = store[o.id];
      store[o.id] = { ...o, ...r, status: prev?.status || 'new', firstSeen: prev?.firstSeen || new Date().toISOString() };
      kept++;
    }
    writeJson('apply/offers.json', store);
    writeJson('apply/seen.json', seen);
  };
  const run = async (name, fn) => { try { const r = await fn(); found += r.length; keep(r); log(`${name}: ${r.length}`); } catch (e) { errors.push(`${name}: ${e.message}`); } };
  // Sources are different sites, so they are read side by side; inside one source, one request at a time (polite).
  const chains = [];
  if (regions.includes('MA')) for (const [name, cfg] of Object.entries(SOURCES.morocco)) if (!only || only.includes(name)) chains.push(run(name, () => MA[name](cfg, seen, words)));
  // Company job APIs: international companies, many with Moroccan, European or Gulf sites.
  for (const api of ['workday', 'smartrecruiters', 'greenhouse', 'lever', 'ashby']) {
    if (only && !only.includes(api)) continue;
    chains.push((async () => { for (const slug of SOURCES[api] || []) await run(`${api}:${String(slug).split('|')[0]}`, () => ATS[api](slug)); })());
  }
  await Promise.all(chains);
  return { found, kept, errors };
}

/** Ranked offers, best first; the same offer posted on two boards is shown once. */
export function offers() {
  const all = Object.values(readJson('apply/offers.json', {})).sort((a, b) => b.score - a.score || String(b.postedAt).localeCompare(String(a.postedAt)));
  const seen = new Set();
  return all.filter((o) => { const k = fold(`${o.company}|${o.title}`).replace(/[^a-z0-9|]/g, ''); return !seen.has(k) && seen.add(k); });
}
