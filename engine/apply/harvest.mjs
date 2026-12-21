// Harvest internship offers from public, read-only sources, then keep and rank the ones that match the student's
// own targeting (course, wish, lists). Ported from auto-apply-template/scripts/fetch-offers.mjs + lib/ats.mjs:
// same sources and politeness (robots.txt-permitted sitemaps, delays, per-run caps), but every request goes through
// net.mjs and the IT-only filter is replaced by the student's targeting.
import fs from 'node:fs';
import { request, isAllowed } from '../net.mjs';
import { readJson, writeJson } from '../store.mjs';
import { report } from '../progress.mjs';
import { mentioned } from '../targeting.mjs';
import { fold, emailsInPage, publishedEmails, plain } from '../outreach/find.mjs';

const SOURCES = JSON.parse(fs.readFileSync(new URL('./sources.json', import.meta.url), 'utf8'));
const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; 3tachPFE/0.1; student internship search)' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const INTERN_TITLE = /\b(stage|stages|stagiaire|stagiaires|pfe|intern(?![a-z])|interns|internship|praktikum|praktikant|trainee|werkstudent|graduation project|end[- ]of[- ]stud|fin d.[ée]tudes)/i;

async function text(url, opts = {}) {
  const r = await request(url, { headers: UA, timeout: 30000, ...opts });
  if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
  return (await r.text()).slice(0, 15_000_000);
}
async function json(url, opts) { try { return JSON.parse(await text(url, opts)); } catch { return null; } }
// A site's own list: a refusal is an error the run reports, not "no offers".
const listOf = async (url, opts) => JSON.parse(await text(url, opts));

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

const newest = (a, b) => String(b.lastmod || '').localeCompare(String(a.lastmod || ''));
// catalogue topics and aggregator posts are named by subject: say they are internships so the ranking sees it
const pfeTitle = (t) => (INTERN_TITLE.test(t) ? t : `PFE – ${t}`);
const SHARE = /joblia\.ma|facebook|whatsapp|telegram|twitter|x\.com\/|instagram|youtube|pinterest|linkedin\.com\/(sharing|shareArticle)|gravatar|wp\.com|createNewAlert/i;

/** Jobzyn job page (Next.js flight data): title and company from <title>, the rest from the job object. */
export function jobzynOffer(html, url, id) {
  const slug = String(url).split('/jobs/')[1]?.split(/[?#]/)[0] || '';
  const head = decode((String(html).match(/<title>([^<]*)<\/title>/) || [])[1] || '').match(/^(.*?)\s+@\s+(.*?)\s*\|\s*Jobzyn/);
  if (!head) return null;
  let flight = '';
  for (const m of String(html).matchAll(/self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g)) { try { flight += JSON.parse('"' + m[1] + '"'); } catch {} }
  const seg = flight.slice(Math.max(0, flight.indexOf(`"slug":"${slug}"`))).slice(0, 60000);
  const str = (v) => { try { return textOf(JSON.parse(`"${v}"`)); } catch { return ''; } };
  const cities = ((seg.match(/"city":\[([^\]]*)\]/) || [])[1] || '').split(',').map((c) => c.replace(/"/g, '').trim()).filter(Boolean);
  const body = [...seg.matchAll(/"(?:introduction|content)":"((?:[^"\\]|\\.)*)"/g)].slice(0, 7).map((m) => str(m[1])).filter(Boolean);
  return { id, company: head[2], title: head[1], location: cities.map((c) => `${c}, Morocco`).join(' · '), url, description: body.join('\n').slice(0, 5000),
    postedAt: (seg.match(/"publishedAt":"\$D([^"]+)"/) || [])[1] || null, source: 'jobzyn', region: cities.length ? 'MA' : '' };
}

const MA = {
  // PFE aggregator: every post is an internship, so all are read over time, those about the student's field first.
  pfedaba: async (cfg, seen, words) => {
    const cands = sitemapUrls(await text('https://pfedaba.ma/sitemap.xml')).filter((u) => u.loc.includes('/stages/'))
      .map((u) => ({ ...u, id: `pfd:${u.loc.split('/').pop().split('-').pop()}`, hit: slugHit(u.loc.split('/').pop(), words) }))
      .sort((a, b) => b.hit - a.hit || newest(a, b));
    return details(cands, seen, cfg.max_details ?? 40, 1200, (html, c) => {
      const j = jsonLdJobs(html)[0];
      if (!j) return null;
      const o = ldOffer(j, c.id, 'pfedaba', c.loc);
      return { ...o, title: pfeTitle(o.title) };
    });
  },
  // Relay of company campaigns: the real apply link and, on some posts, the address to write to.
  joblia: async (cfg, seen, words) => {
    const maxAge = Date.now() - (cfg.max_age_days ?? 60) * 864e5;
    const cands = sitemapUrls(await text('https://joblia.ma/offre-sitemap.xml'))
      .filter((u) => u.loc.includes('/offres-emploi/') && (!u.lastmod || +new Date(u.lastmod) >= maxAge))
      .map((u) => { const slug = u.loc.replace(/\/$/, '').split('/').pop(); return { ...u, slug, id: `jbl:${slug}` }; })
      .filter((u) => internish(u.slug) || slugHit(u.slug, words)).sort(newest);
    return details(cands, seen, cfg.max_details ?? 40, 1200, (html, c) => {
      const j = jsonLdJobs(html)[0];
      if (!j) return null;
      const o = ldOffer(j, c.id, 'joblia', c.loc);
      const article = (html.match(/<article[\s\S]*?<\/article>/) || [html])[0];
      const link = [...article.matchAll(/href="(https?:\/\/[^"]+)"/g)].map((m) => decode(m[1])).find((u) => !SHARE.test(u)) || '';
      const mail = emailsInPage(article).find((e) => !e.endsWith('@joblia.ma')) || '';
      return { ...o, url: link && isAllowed(link) ? link : c.loc, applyUrl: link,
        description: [o.description.slice(0, 4400), mail && `Candidature par email : ${mail}`, link && `Postuler : ${link}`].filter(Boolean).join('\n') };
    });
  },
  jobzyn: async (cfg, seen, words) => {
    // the sitemap lists the bare host, which only redirects to www
    const cands = sitemapUrls(await text('https://www.jobzyn.com/sitemap.xml')).filter((u) => /\/companies\/[^/]+\/jobs\//.test(u.loc))
      .map((u) => ({ ...u, loc: u.loc.replace('://jobzyn.com/', '://www.jobzyn.com/') }))
      .map((u) => ({ ...u, slug: u.loc.split('/jobs/')[1] })).map((u) => ({ ...u, id: `jz:${u.slug}` }))
      .filter((u) => internish(u.slug) || slugHit(u.slug, words)).sort(newest);
    return details(cands, seen, cfg.max_details ?? 30, 1200, (html, c) => jobzynOffer(html, c.loc, c.id));
  },
  // Company PFE books: one feed request carries every topic with its full text (company form or address inside).
  pfebooks: async (cfg) => {
    let xml = '';
    for (const where of ['', '&search_location=Maroc']) xml += await text(`https://pfebooks.com/?feed=job_feed&posts_per_page=${cfg.max_items ?? 300}${where}`);
    return rssItems(xml).map((it) => {
      const body = [textOf(xmlTag(it, 'content:encoded') || xmlTag(it, 'description')).replace(/\[[^\]]{0,3}\]\s*$/, ''), decode(xmlTag(it, 'job_listing:job_category'))].filter(Boolean).join(' · ');
      const location = decode(xmlTag(it, 'job_listing:location'));
      const due = body.match(/(?:date limite|deadline)[^0-9]{0,20}(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/i);
      return { id: `pfb:${(xmlTag(it, 'guid').match(/p=(\d+)/) || [])[1] || xmlTag(it, 'link')}`, company: decode(xmlTag(it, 'job_listing:company')),
        title: pfeTitle(decode(xmlTag(it, 'title'))), location, url: xmlTag(it, 'link'), description: body.slice(0, 5000),
        validThrough: due ? `${due[3]}-${due[2].padStart(2, '0')}-${due[1].padStart(2, '0')}T23:59:59` : null, postedAt: isoDate(xmlTag(it, 'pubDate')),
        source: 'pfebooks', region: /maroc|morocco/i.test(location) ? 'MA' : '' };
    }).filter((o, i, all) => o.title && o.url && all.findIndex((x) => x.id === o.id) === i);
  },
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
const intern = (title) => INTERN_TITLE.test(String(title || ''));
const DETAIL_CAP = 15; // new detail pages read per company and run; the rest wait for the next run

const xmlTag = (x, n) => ((x.match(new RegExp(`<${n}[^>]*>([\\s\\S]*?)</${n}>`)) || [])[1] || '').replace(/<!\[CDATA\[|\]\]>/g, '').trim();
const rssItems = (xml) => [...String(xml).matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => m[1]);
const isoDate = (s) => { const d = new Date(s || NaN); return Number.isNaN(+d) ? null : d.toISOString(); };

// Company job APIs. Each takes (slug, cache): cache = the raw offer cache (id -> offer), so a posting whose details were
// read on an earlier run is not fetched again. Only internships are kept (the ranking drops the rest anyway), which keeps
// the cache and seen.json small and avoids downloading thousands of job descriptions.
export const ATS = {
  // Career sites Moroccan employers use. Talentsoft, "host|Company": public RSS; the place may only be on the posting's page.
  talentsoft: async (entry, cache = {}) => {
    const [host, name] = String(entry).split('|');
    const out = [];
    let fetched = 0;
    for (const it of rssItems(await text(`https://${host}/handlers/offerRss.ashx?LCID=1036&top=200`))) {
      const url = decode(xmlTag(it, 'link'));
      const title = decode(xmlTag(it, 'title')).replace(/^\d{4}-\d+\s*-\s*/, '');
      if (!url || !intern(title)) continue;
      const id = `ts:${host.split('.')[0]}:${(url.match(/idOffre=(\d+)/) || [])[1] || xmlTag(it, 'guid')}`;
      if (cache[id]) { out.push(cache[id]); continue; }
      let location = [...it.matchAll(/<category>([^<]*)<\/category>/g)].map((m) => decode(m[1]).trim())
        .filter((c) => c && !c.includes('/') && !/^(stage|cdi|cdd|alternance|int[ée]rim|freelance|internship|apprentissage|vie|temps (plein|partiel))$/i.test(c)).pop() || '';
      if (!location && fetched++ < DETAIL_CAP) {
        try { location = textOf(((await text(url)).match(/Lieu\s*:\s*([^.<"]{2,60})/) || [])[1]); } catch { /* next run */ }
        await sleep(500);
      }
      out.push({ id, company: name || host, title, location, url, description: textOf(decode(xmlTag(it, 'description'))).slice(0, 5000), postedAt: isoDate(xmlTag(it, 'pubDate')), source: 'talentsoft', region: '' });
    }
    return out;
  },
  // Teamtailor, "host|Company": public RSS with city and country.
  teamtailor: async (entry) => {
    const [host, name] = String(entry).split('|');
    return rssItems(await text(`https://${host}/jobs.rss`)).map((it) => {
      const url = xmlTag(it, 'link');
      const location = [...new Set([...it.matchAll(/<tt:location>([\s\S]*?)<\/tt:location>/g)].map((m) => [xmlTag(m[1], 'tt:city'), xmlTag(m[1], 'tt:country')].filter(Boolean).join(', ')).filter(Boolean))].join(' · ');
      return { id: `tt:${host.split('.')[0]}:${(url.match(/\/jobs\/(\d+)/) || [])[1] || xmlTag(it, 'guid')}`, company: name || host, title: decode(xmlTag(it, 'title')), location, url,
        description: textOf(decode(xmlTag(it, 'description'))).slice(0, 5000), postedAt: isoDate(xmlTag(it, 'pubDate')), source: 'teamtailor', region: '' };
    }).filter((o) => o.title && o.url && intern(o.title));
  },
  // Cornerstone, "tenant|siteId|Company": the career page hands every visitor an anonymous token for its own search.
  cornerstone: async (entry) => {
    const [corp, site, name] = String(entry).split('|');
    const page = await text(`https://${corp}.csod.com/ux/ats/careersite/${site}/home?c=${corp}`);
    const ctx = JSON.parse((page.match(/csod\.context=(\{.*?\});/s) || [])[1] || 'null');
    if (!ctx) return [];
    const body = { careerSiteId: +site, careerSitePageId: +site, pageNumber: 1, pageSize: 100, cultureId: ctx.cultureID || 1, searchText: '', cultureName: ctx.cultureName || 'en-US',
      states: [], countryCodes: [], cities: [], placeID: '', radius: null, postingsWithinDays: null, customFieldCheckboxKeys: [], customFieldDropdowns: [], customFieldRadios: [] };
    const d = await json(`${ctx.endpoints.cloud}rec-job-search/external/jobs`, { method: 'POST', headers: { ...UA, 'Content-Type': 'application/json', Authorization: `Bearer ${ctx.token}` }, body: JSON.stringify(body) });
    const day = (s) => { const m = String(s || '').match(/^(\d{2})\/(\d{2})\/(\d{4})/); return m ? `${m[3]}-${m[2]}-${m[1]}` : null; };
    return (d?.data?.requisitions || []).map((r) => ({
      id: `cs:${corp}:${r.requisitionId}`, company: name || corp, title: textOf(r.displayJobTitle),
      location: (r.locations || []).map((l) => [l.city, countryName(l.country)].filter(Boolean).join(', ')).filter(Boolean).join(' · '),
      url: `https://${corp}.csod.com/ux/ats/careersite/${site}/home/requisition/${r.requisitionId}?c=${corp}`, description: textOf(r.externalDescription).slice(0, 5000),
      postedAt: day(r.postingEffectiveDate), validThrough: day(r.postingExpirationDate) ? `${day(r.postingExpirationDate)}T23:59:59` : null,
      source: 'cornerstone', region: (r.locations || []).some((l) => l.country === 'MA') ? 'MA' : '',
    })).filter((o) => o.title && intern(o.title));
  },
  // List first (titles only, small), then the full text of the internships only: `?content=true` on boards like Stripe or
  // GitLab is several MB for a handful of internships.
  greenhouse: async (slug, cache = {}) => {
    const list = (await listOf(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`))?.jobs || [];
    const out = [];
    let fetched = 0;
    for (const j of list) {
      if (!intern(j.title)) continue;
      const id = `gh:${slug}:${j.id}`;
      if (cache[id]) { out.push(cache[id]); continue; }
      if (fetched++ >= DETAIL_CAP) continue;
      const d = await json(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs/${j.id}`);
      if (!d) continue;
      out.push({ id, company: d.company_name || j.company_name || slug, title: d.title || j.title, location: ((d.location || j.location)?.name || '').trim(),
        url: d.absolute_url || j.absolute_url, description: strip(decode(d.content)).slice(0, 5000), postedAt: d.first_published || j.first_published || d.updated_at || j.updated_at || null,
        source: 'greenhouse', region: '' });
    }
    return out;
  },
  lever: async (slug) => { const d = await listOf(`https://api.lever.co/v0/postings/${slug}?mode=json`); return Array.isArray(d) ? d.filter((j) => intern(j.text)).map((j) => ({
    id: `lv:${slug}:${j.id}`, company: slug, title: j.text, location: [].concat(j.categories?.location || []).join(', '), url: j.hostedUrl,
    description: (j.descriptionPlain || strip(j.description)).slice(0, 5000), postedAt: j.createdAt ? new Date(+j.createdAt).toISOString() : null, source: 'lever', region: '' })) : []; },
  ashby: async (slug) => ((await listOf(`https://api.ashbyhq.com/posting-api/job-board/${slug}?includeCompensation=false`))?.jobs || []).filter((j) => intern(j.title)).map((j) => ({
    id: `as:${slug}:${j.id}`, company: j.company || slug, title: j.title, location: j.location || '', url: j.jobUrl, description: (j.descriptionPlain || '').slice(0, 5000),
    postedAt: j.publishedAt || null, source: 'ashby', region: '' })),
  // The list has no description: without one, an internship could only match on its title. Read the posting's text
  // (once, cached) so keywords and sectors count like on the other sources.
  smartrecruiters: async (entry, cache = {}) => {
    const [slug, country] = entry.split('@');
    const d = await listOf(`https://api.smartrecruiters.com/v1/companies/${slug}/postings?limit=100${country ? `&country=${country}` : ''}`);
    const out = [];
    let fetched = 0;
    for (const j of d?.content || []) {
      if (!intern(j.name)) continue;
      const id = `sr:${slug}:${j.id}`;
      if (cache[id]?.description) { out.push(cache[id]); continue; }
      const o = { id, company: j.company?.name || slug, title: j.name,
        location: [j.location?.city, countryName(j.location?.country)].filter(Boolean).join(', '), url: `https://jobs.smartrecruiters.com/${slug}/${j.id}`,
        description: '', postedAt: j.releasedDate || null, source: 'smartrecruiters', region: (j.location?.country || '').toUpperCase() };
      if (fetched++ < DETAIL_CAP) {
        const s = (await json(`https://api.smartrecruiters.com/v1/companies/${slug}/postings/${j.id}`))?.jobAd?.sections || {};
        o.description = textOf([s.jobDescription?.text, s.qualifications?.text, s.additionalInformation?.text].filter(Boolean).join(' ')).slice(0, 5000);
      }
      out.push(o);
    }
    return out;
  },
  // Workday public CXS API, slug "tenant|wdN|site": search internship words, read new postings' details (cached).
  workday: async (slug, cache = {}) => {
    const [t, wd, site] = String(slug).split('|');
    if (!/^[a-z0-9-]+$/i.test(t || '') || !/^wd\d+$/.test(wd || '') || !site) return [];
    const base = `https://${t}.${wd}.myworkdayjobs.com`;
    const H = { 'Content-Type': 'application/json', Accept: 'application/json', ...UA };
    const seen = new Map();
    for (const term of ['intern', 'stage', 'internship']) {
      const d = await listOf(`${base}/wday/cxs/${t}/${site}/jobs`, { method: 'POST', headers: H, body: JSON.stringify({ appliedFacets: {}, limit: 20, offset: 0, searchText: term }) });
      for (const p of d?.jobPostings || []) if (p.externalPath && INTERN_TITLE.test(p.title)) seen.set(p.externalPath, p);
    }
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
    return out;
  },
};

// ---------- region of an offer, from its location text ----------
// whole words: "Romania" holds "oman", "Capital" holds "ital"
const GULF = /\b(united arab emirates|uae|dubai|abu dhabi|saudi|riyadh|jeddah|qatar|doha|kuwait|bahrain|oman|muscat)\b/i;
const AFRICA = /(senegal|sénégal|dakar|c[ôo]te d.ivoire|abidjan|cameroon|cameroun|gabon|nigeria|kenya|ghana|tunisi|alg[ée]ri|egypt|south africa|mali|burkina|rwanda|ethiopia)/i;
const EU = /\b(france|paris|lyon|germany|deutschland|berlin|munich|belgium|belgique|brussels|netherlands|amsterdam|spain|espa[ñn]a|espagne|madrid|barcelona|italy|italia|italie|milan|rome|portugal|lisbon|switzerland|suisse|zurich|gen[eè]ve|austria|österreich|autriche|ireland|dublin|sweden|denmark|finland|norway|poland|pologne|czech\w*|romania|roumanie|hungary|luxembourg|united kingdom|england|scotland|london|slovakia|slovaquie|bulgaria|estonia|latvia|lithuania|greece|croatia|slovenia|serbia|europe)\b|(^|, ?)(FR|DE|BE|NL|ES|IT|PT|CH|AT|IE|SE|DK|FI|NO|PL|CZ|LU|RO|HU|GB|UK)$/i;
export function regionOf(o) {
  if (o.region === 'MA' || /\b(maroc|morocco|casablanca|rabat|tanger|tangier|marrakech|f[eè]s|mekn[eè]s|agadir|k[ée]nitra|safi|khouribga|jorf|el jadida|benguerir|ouarzazate|oujda|mohammedia|settat|nador)\b/i.test(o.location)) return 'MA';
  if (GULF.test(o.location) || ['AE', 'SA', 'QA', 'KW', 'BH', 'OM'].includes(o.region)) return 'GULF';
  if (AFRICA.test(o.location)) return 'AFRICA';
  if (EU.test(o.location) || ['FR', 'DE', 'BE', 'NL', 'ES', 'IT', 'PT', 'CH', 'AT', 'IE', 'SE', 'DK', 'FI', 'NO', 'PL', 'CZ', 'LU', 'RO', 'HU', 'GB', 'SK', 'BG', 'EE', 'GR', 'HR', 'SI'].includes(o.region)) return 'EU';
  return '';
}

// The student's terms compiled once per run (same rule as outreach/find.mjs relevant(): whole words, accents and case
// folded, singular or plural, terms of 4+ letters), instead of one RegExp and one fold of a 5,000-character
// description per term and per offer.
const QUARRY = /\bcarrieres? (a ciel|de (granulat|pierre|calcaire|marbre|gypse|sable)|d.extraction)|(mines?|exploitation) (et|de) (la )?carrieres?\b/; // not "votre carrière"
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const termRe = (x) => { const f = fold(x); if (f === 'carrieres') return QUARRY; return f.length >= 3 ? new RegExp(`(^|[^a-z0-9])${esc(f.replace(/[sx]$/, ''))}[sx]?([^a-z0-9]|$)`) : null; };
const hits = (res, text) => res.reduce((n, re) => n + (re && re.test(text) ? 1 : 0), 0);

// Another trade in the title: a marketing or Java internship at an energy company is not an energy internship. A trade
// the student wrote in their own lists is theirs.
const TRADES = [
  /marketing|communicat|social media|community manager|evenementiel|graphi(ste|c)|copywrit|content (manager|creat)|relation client|customer/,
  /ressources humaines|human resources|\brh\b|\bhr\b|recrut(ement|eur)|recruit|talent|sourc(er|ing)|payroll/,
  /jurid|juriste|legal|\blaw\b|\bdroit\b|\bavocat/, /comptab|accounting|audit|controlling|controle (de gestion|interne)|financ|tresorerie|fiscal|\btax\b|investment|\bbank/,
  /achat|acheteu|purchas|procurement|commercial|\bsales\b|vente|business develop|aussendienst/,
  /develop(peur|per|peuse)|full ?-?stack|front ?-?end|back ?-?end|\bjava\b|javascript|angular|react\b|devops|software|logiciel|data (scien|engine|anal|platform|&)|(machine|deep) learning|\bia\b|\bai\b|\bgenai\b|cyber|salesforce|\bsap\b|\bsql\b|cloud/,
  /assistan\w* (de direction|administrati)|secretar|traduct|translat|journalis|assurance (vie|h|f)|expert assurance|insurance/,
];
// not a final-year engineering internship, or one that needs a language the student has not listed
const LEVEL = /\balternance|apprenti|\btechnicien|\bbts\b|bac ?\+ ?[23]\b(?!.*bac ?\+ ?5)|berufs/;
const GERMANIC = /praktik|werkstudent|stageplaats|afstudeer|\([mwfdx]\s?[/|]\s?[mwfdx]\s?[/|]\s?[dx]\)|\bim raum\b/i;
// Company names as people know them: some job sites only give an internal code. Used in letters, so it must be right.
export const companyName = (c) => SOURCES.names?.[c] || (/^[a-z]{4,}$/.test(c || '') ? c[0].toUpperCase() + c.slice(1) : c);

/**
 * Keep and rank: an internship, in one of the student's regions, about what the student wants. Higher = better.
 * score: titles in the offer title 3, sector/keyword in title 2, anywhere in the text 1 each (max 6), Morocco +2, fresh +1.
 * ranker(profile) compiles the student's lists once and returns o -> {score, region} | null.
 */
export function ranker(profile, now = Date.now()) {
  const t = profile.targeting || {};
  const regions = profile.regions?.length ? profile.regions : ['MA'];
  const titles = (t.titles || []).map(termRe);
  const others = [...(t.sectors || []), ...(t.keywords || [])].map(termRe);
  const all = [...titles, ...others];
  // specific words prove the subject; a sector alone ("industrie", "énergie") is in every company's introduction
  const sharp = [...(t.titles || []), ...(t.keywords || [])].map(termRe);
  const own = fold([profile.course, profile.wish, ...(t.sectors || []), ...(t.keywords || [])].join(' | '));
  const foreign = TRADES.filter((re) => !re.test(own));
  // the usual words of the student's course ("thermique", "electrotech…"), from the field list
  const field = mentioned([profile.course, ...(t.keywords || [])].filter(Boolean).join(', ')).slice(0, 2).flatMap((p) => p.match).map((m) => new RegExp(fold(m), 'i'));
  const languages = fold([...(profile.languages || [])].map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));
  return (o) => {
    const region = regionOf(o);
    if (!regions.includes(region)) return null;
    // boards mix jobs and internships: the title must say it is one (hi-talents lists internships only)
    if (!INTERN_TITLE.test(o.title) && o.source !== 'hi-talents') return null;
    if (o.validThrough && Date.parse(o.validThrough) < now) return null;
    // the company's own name is not a subject: "VINCI Energies" also hires in marketing
    const clean = (s) => { const x = plain(s), co = fold(companyName(o.company)); return co.length > 3 ? x.split(co).join(' ') : x; };
    const ti = clean(o.title), text = clean(`${o.title} ${o.description || ''}`);
    // a campaign ("X recrute 25 stagiaires en qualité, finance…") names several trades: the student's own is enough
    if (foreign.some((re) => re.test(ti)) && !(/\brecrute\b/.test(ti) && hits(all, ti))) return null;
    if (LEVEL.test(ti) && !LEVEL.test(own)) return null;
    if (GERMANIC.test(o.title) && !/allemand|german|deutsch|neerlandais|dutch/.test(languages)) return null;
    const inText = hits(all, text);
    const byField = !hits(all, ti) && field.some((re) => re.test(ti)); // "thermique", "énergétique": the course's usual words
    if (!inText && !byField) return null;
    if (!hits(all, ti) && !byField && !hits(sharp, text) && !field.some((re) => re.test(text))) return null;
    const age = o.postedAt ? (now - Date.parse(o.postedAt)) / 864e5 : 99;
    const score = (byField ? 2 : 0) + 3 * hits(titles, ti) + 2 * hits(others, ti) + Math.min(6, inText) + (region === 'MA' ? 2 : 0) + (age <= 14 ? 1 : 0);
    return { score, region };
  };
}
export const rank = (o, profile, now = Date.now()) => ranker(profile, now)(o);

// ---------- raw cache: every internship read, whatever the targeting, so a change of lists re-ranks without the network ----------
const RAW_TTL = 60 * 864e5; // an offer no source has listed for 60 days is forgotten
function loadRaw() {
  const raw = readJson('apply/raw.json', null);
  if (raw) return raw;
  // first run after the update: the Workday details already read are kept
  const at = new Date().toISOString();
  return Object.fromEntries(Object.entries(readJson('apply/wd-cache.json', {})).map(([id, o]) => [id, { ...o, fetchedAt: at }]));
}
function pruneRaw(raw, now = Date.now()) {
  for (const [id, o] of Object.entries(raw)) {
    if (now - Date.parse(o.fetchedAt || 0) > RAW_TTL || (o.validThrough && Date.parse(o.validThrough) < now)) delete raw[id];
  }
  return raw;
}

/**
 * Rank every known offer again for the profile as it is now (no network). The student's work is never lost: an offer
 * with a packet, a filled form or another status than 'new' stays; an untouched one that no longer matches (lists changed,
 * offer expired, not listed for 60 days) leaves the list. Earlier fields (packet, fill, approval…) are kept.
 */
export function rerank(profile, { raw = loadRaw(), now = Date.now() } = {}) {
  const store = readJson('apply/offers.json', {});
  const score = ranker(profile, now);
  const touched = (s) => (s.status && s.status !== 'new') || s.packet || s.fill;
  const at = new Date(now).toISOString();
  let listed = 0;
  for (const id of new Set([...Object.keys(store), ...Object.keys(raw)])) {
    const prev = store[id];
    const { fetchedAt, ...o } = raw[id] || prev;
    o.company = companyName(o.company);
    const r = score(o);
    const stale = !raw[id] && prev && now - Date.parse(prev.firstSeen || 0) > RAW_TTL;
    if (r && !stale) { store[id] = { ...prev, ...o, ...r, status: prev?.status || 'new', firstSeen: prev?.firstSeen || at }; listed++; }
    else if (prev && !touched(prev)) delete store[id];
  }
  writeJson('apply/offers.json', store);
  return { listed };
}

/** Run tasks with at most n at once. */
export async function pool(tasks, n) {
  let i = 0;
  const worker = async () => { while (i < tasks.length) await tasks[i++](); };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, tasks.length)) }, worker));
}

/**
 * One harvest run. Returns { found, kept, listed, errors }. Offers are stored in apply/offers.json keyed by id.
 * Sources run in parallel (`concurrency` at once), but every host is still read one request at a time with the same
 * delays as before: the boards' politeness rules do not change, the run just stops waiting on ~100 hosts in a row.
 */
export async function harvest(profile, { only = null, log = () => {}, concurrency = 6, slowDown = 20000 } = {}) {
  const seen = readJson('apply/seen.json', {});
  const raw = loadRaw();
  const words = slugWords(profile.targeting);
  const regions = profile.regions?.length ? profile.regions : ['MA'];
  const got = [];
  const errors = [];
  const hosts = new Map(); // host key -> tasks, run in order
  const add = (host, name, fn) => {
    if (!hosts.has(host)) hosts.set(host, []);
    hosts.get(host).push(async () => { try { const r = await fn(); got.push(...r); log(`${name}: ${r.length}`); } catch (e) { errors.push(`${name}: ${e.message}`); } });
  };
  if (regions.includes('MA')) for (const [name, cfg] of Object.entries(SOURCES.morocco)) if (!only || only.includes(name)) add(name, name, () => MA[name](cfg, seen, words));
  // Company job APIs: international companies, many with Moroccan, European or Gulf sites. Greenhouse, Lever, Ashby and
  // SmartRecruiters each serve every company from one host; each Workday tenant has its own.
  // The remote-first foreign boards carry IT posts: not worth the wait for another field looking only in Morocco.
  const abroad = regions.some((r) => r !== 'MA') || /informatique|logiciel|software|data|d[ée]veloppeur|esn|cloud|devops|r[ée]seau|cyber|t[ée]l[ée]com/i
    .test([...(profile.targeting?.sectors || []), ...(profile.targeting?.keywords || []), ...(profile.targeting?.titles || [])].join(' '));
  // Every Workday company sits behind one server that limits requests: one queue, the companies read longest ago first,
  // and once it says "too many requests" twice the rest waits for the next run (their known offers stay listed).
  const lastRead = readJson('apply/workday-read.json', {});
  let limited = 0;
  const workday = async (slug) => {
    if (limited > 1) return [];
    try { const r = await ATS.workday(slug, raw); lastRead[slug] = Date.now(); return r; } catch (e) {
      if (!/HTTP 429/.test(e.message)) throw e;
      if (++limited > 1) throw new Error('too many requests, the rest is read next time');
      await sleep(slowDown);
      return workday(slug);
    }
  };
  for (const api of ['talentsoft', 'teamtailor', 'cornerstone', 'workday', 'smartrecruiters', 'greenhouse', 'lever', 'ashby']) {
    if (only && !only.includes(api)) continue;
    if (!abroad && ['greenhouse', 'lever', 'ashby'].includes(api)) continue;
    for (const slug of api === 'workday' ? [...SOURCES.workday].sort((a, b) => (lastRead[a] || 0) - (lastRead[b] || 0)) : SOURCES[api] || []) {
      const host = ['talentsoft', 'teamtailor', 'cornerstone'].includes(api) ? String(slug).split('|')[0] : api;
      add(host, `${api}:${String(slug).split('|')[0]}`, () => (api === 'workday' ? workday(slug) : ATS[api](slug, raw)));
    }
  }
  const total = [...hosts.values()].reduce((n, list) => n + list.length, 0);
  let finished = 0;
  report('sources', 0, total);
  await pool([...hosts.values()].map((list) => async () => { for (const task of list) { await task(); report('sources', ++finished, total); } }), concurrency);
  const at = new Date().toISOString();
  for (const o of got) { seen[o.id] = 1; raw[o.id] = { ...o, fetchedAt: at }; }
  pruneRaw(raw);
  writeJson('apply/raw.json', raw);
  writeJson('apply/seen.json', seen);
  writeJson('apply/workday-read.json', lastRead);
  const score = ranker(profile);
  const kept = got.filter((o) => score(o)).length;
  const { listed } = rerank(profile, { raw });
  // company addresses published by the offers that match: they go to Contacts without any search
  const mails = got.filter((o) => score(o)).flatMap((o) => publishedEmails(o.description).filter((e) => !/@(joblia|pfebooks|pfedaba|jobzyn|stagiaires|rekrute)\./.test(e)).slice(0, 2).map((email) => ({ company: o.company, email, url: o.url, region: regionOf(o) })));
  return { found: got.length, kept, listed, errors, mails };
}

/** Ranked offers, best first; the same offer posted on two boards is shown once. */
export function offers() {
  const all = Object.values(readJson('apply/offers.json', {})).sort((a, b) => b.score - a.score || String(b.postedAt).localeCompare(String(a.postedAt)));
  const seen = new Set();
  // the same offer on two boards, worded a little differently ("Stagiaire Ingénieur PFE en Thermique du Bâtiment")
  const key = (o) => `${fold(o.company).replace(/[^a-z0-9]/g, '')}|${[...new Set(fold(o.title).split('|')[0].split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !/^(stages?|stagiaires?|pfe|intern|internship|ingenieure?|des|les|une?|sur|pour|and|the|for|mois|maroc|morocco|20\d\d)$/.test(w)))].sort().join(' ')}`;
  return all.filter((o) => { const k = key(o); if (seen.has(k) && o.status === 'new') return false; seen.add(k); return true; });
}

/** Offers kept by an older version of the matching rules are sorted again once, from what was already read. */
export function refreshRules(profile) {
  if (readJson('apply/rules.json', {}).v === RULES || !Object.keys(readJson('apply/raw.json', {})).length) return;
  if (!profile.targeting?.keywords?.length && !profile.targeting?.sectors?.length) return;
  rerank(profile);
  writeJson('apply/rules.json', { v: RULES });
}
const RULES = 3;
