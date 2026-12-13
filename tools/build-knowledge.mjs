// Adds what an earlier mailing campaign proved about companies to seed/companies.json: their domain, how their
// addresses are written and the shared inboxes that really received mail. Company facts only: no person, no personal
// address leaves the source folder. Run by the maintainer:  node tools/build-knowledge.mjs <campaign folder>
// <folder> holds pfe_outreach_rh_alumni/campaign, .pfe_employer_build_1127 and auto-apply/offers/ma-companies.json.
import fs from 'node:fs';
import path from 'node:path';
import { isGeneric, isFreeHost, patternOf } from '../engine/outreach/names.mjs';
import { sameName, guessDomain, fold } from '../engine/outreach/find.mjs';
import { parseCsv } from '../engine/outreach/import.mjs';

const root = process.argv[2];
if (!root) throw new Error('usage: node tools/build-knowledge.mjs <campaign folder>');
const read = (p) => { try { return fs.readFileSync(path.join(root, p), 'utf8'); } catch { console.warn('missing', p); return ''; } };
const lines = (p) => read(p).split('\n').filter((l) => l.trim().startsWith('{')).map((l) => JSON.parse(l));

const SEED_FILE = new URL('../seed/companies.json', import.meta.url);
const seed = JSON.parse(fs.readFileSync(SEED_FILE, 'utf8'));
const SKIP = /\.(gov|edu|gouv|ac)(\.[a-z]{2})?$|\.gov\.ma$/;

// ---------- what reached its target ----------
const domains = new Map(); // domain -> { names: Map, shapes: Map, replied, inboxes: Set, bounced: Set }
const at = (email) => {
  const d = email.split('@')[1];
  if (!domains.has(d)) domains.set(d, { names: new Map(), shapes: new Map(), replied: '', inboxes: new Set(), bounced: new Set() });
  return domains.get(d);
};
const proven = (email, { name = '', company = '', replied = false } = {}) => {
  email = String(email || '').toLowerCase().trim();
  const host = email.split('@')[1];
  if (!host || isFreeHost(host) || SKIP.test(host)) return;
  const d = at(email);
  if (company) d.names.set(company, (d.names.get(company) || 0) + 1);
  if (isGeneric(email)) { d.inboxes.add(email); return; }
  const local = email.split('@')[0];
  const shape = (name && patternOf(name, email)) || (/^[a-z]{2,}\.[a-z]{2,}$/.test(local) ? 'first.last' : /^[a-z]\.[a-z]{2,}$/.test(local) ? 'f.last' : '');
  if (shape) d.shapes.set(shape, (d.shapes.get(shape) || 0) + 1);
  if (shape && replied) d.replied = shape;
};
const campaign = JSON.parse(read('pfe_outreach_rh_alumni/campaign/campaign.json') || '[]');
const rows = Array.isArray(campaign) ? campaign : campaign.rows || Object.values(campaign);
const bounced = new Set(rows.filter((r) => /bounced|invalid/.test(r.status || '')).map((r) => String(r.email).toLowerCase()));
for (const [, , , , email] of parseCsv(read('pfe_outreach_rh_alumni/campaign/invalid_emails.csv')).slice(1).map((r) => r)) if (email) bounced.add(email.toLowerCase());
for (const r of rows) if (/sent|followed_up|replied/.test(r.status || '') && !bounced.has(String(r.email).toLowerCase())) proven(r.email, { name: r.name, company: r.company, replied: r.status === 'replied' });
const checked = [...lines('.pfe_employer_build_1127/claude_qev_results.jsonl').filter((x) => x.result === 'valid' && x.accept_all !== 'true'),
  ...lines('.pfe_employer_build_1127/claude_hunter_results.jsonl').filter((x) => x.status === 'valid')];
for (const x of checked) if (!bounced.has(x.email.toLowerCase())) proven(x.email);
// names for domains only known from a check
for (const [company, email] of parseCsv(read('pfe_outreach_rh_alumni/campaign/generic_hr.csv')).slice(1)) { const d = domains.get(String(email).toLowerCase().split('@')[1]); if (d && company) d.names.set(company, (d.names.get(company) || 0) + 1); }

// ---------- the employer map: sector of each company ----------
const SECTOR = [[/automotive/, ['automobile', 'équipementiers']], [/aerospace|airline/, ['aéronautique']], [/logistic|port\b/, ['logistique']], [/bank|insurance|payment|credit/, ['banque']],
  [/telecom/, ['télécom']], [/mining/, ['mines']], [/chemical/, ['chimie']], [/renewable/, ['renouvelables', 'énergie']], [/energy/, ['énergie']], [/utilit/, ['eau', 'énergie']],
  [/engineering/, ["bureaux d'études"]], [/\bit\b|bpo/, ['ESN']], [/consult|audit/, ['conseil']], [/software/, ['logiciel']], [/industry|consumer|composite|wiring/, ['industrie']], [/health|pharma/, ['pharmaceutique']]];
const sectorsOf = (s) => [...new Set(SECTOR.filter(([re]) => re.test(fold(s))).flatMap(([, v]) => v))];
const map = JSON.parse(read('auto-apply/offers/ma-companies.json') || '[]');
const employers = Array.isArray(map) ? map : map.companies || [];
const ATS = /talent-soft|teamtailor|csod|workable|greenhouse|lever\.co|ashby|smartrecruiters|workday|successfactors|taleo|oraclecloud|recruitee|linkedin|rekrute|jobzyn|icims|breezy|zohorecruit|personio|github|google/;
const siteOf = (url) => { try { const h = new URL(url).hostname.toLowerCase(); return ATS.test(h) ? '' : h.replace(/^(www|careers?|jobs?|recrutement|emploi|carrieres?|talents?)\./, ''); } catch { return ''; } };

// ---------- merge ----------
const byDomain = new Map(seed.companies.map((c) => [c.domain, c]));
let patterns = 0, inboxes = 0, added = 0;
for (const [domain, d] of domains) {
  const best = [...d.shapes].sort((a, b) => b[1] - a[1])[0];
  const pattern = d.replied || (best && best[1] >= 2 ? best[0] : '');
  const mine = [...d.inboxes].filter((e) => !bounced.has(e));
  let c = byDomain.get(domain);
  if (!c) {
    const name = [...d.names].sort((a, b) => b[1] - a[1])[0]?.[0]?.trim();
    if (!name || (!pattern && !mine.length) || seed.companies.some((x) => fold(x.name) === fold(name))) continue;
    const e = employers.find((x) => sameName(x.name, name));
    c = { name, domain, city: '', sectors: sectorsOf(e?.sector || ''), pattern: '', inboxes: [], region: 'MA' };
    seed.companies.push(c); byDomain.set(domain, c); added++;
  }
  if (pattern && !c.pattern) { c.pattern = pattern; patterns++; }
  for (const e of mine) if (!c.inboxes.includes(e)) { c.inboxes.push(e); inboxes++; }
}
let mapped = 0;
for (const e of employers) {
  if (seed.companies.some((c) => sameName(c.name, e.name)) || !sectorsOf(e.sector).length) continue;
  const domain = siteOf(e.careers_url) || await guessDomain(e.name).catch(() => '');
  if (!domain || byDomain.has(domain)) continue;
  const c = { name: e.name, domain, city: '', sectors: sectorsOf(e.sector), pattern: '', inboxes: [], region: 'MA' };
  seed.companies.push(c); byDomain.set(domain, c); mapped++;
}
fs.writeFileSync(SEED_FILE, JSON.stringify(seed, null, 1) + '\n');
console.log({ companies: seed.companies.length, fromCampaign: added, fromMap: mapped, newPatterns: patterns, newInboxes: inboxes });
