// Builds seed/companies.json once, on the maintainer's machine. Reads the old pipeline's files (read-only)
// and keeps ONLY company, domain, city, sectors, email pattern and published shared inboxes. No people.
//   node tools/build-seed.mjs [path-to-pfe_applications]
import fs from 'node:fs';
import path from 'node:path';
import { isGeneric } from '../engine/outreach/names.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const OLD = process.argv[2] || path.resolve(ROOT, '..', 'pfe_applications');
const read = (p) => JSON.parse(fs.readFileSync(path.join(OLD, p), 'utf8'));
const host = (u) => { try { return new URL(u).hostname.replace(/^(www|careers|career|jobs|recrutement|carrieres|emploi|rh)\./, '').toLowerCase(); } catch { return ''; } };
const SOCIAL = /linkedin|facebook|instagram|linktr|google|wixsite|blogspot|youtube|twitter|x\.com/;

// Category codes of the 2026-11-27 employer build -> sector words students use (fields.json vocabulary).
const CAT = { tel: ['télécom'], industrial: ['industrie'], ai: ['logiciel'], agent: ['logiciel'], agentcx: ["centres d'appels"], cloud: ['logiciel', 'ESN'],
  platform: ['logiciel'], sec: ['logiciel'], payment: ['banque'], insurance: ['assurance'], data: ['ESN', 'logiciel'], market: ['distribution'], retail: ['distribution'],
  bank: ['banque'], digital: ['ESN'], gis: ["bureaux d'études"], energy: ['énergie'], finance: ['banque'], log: ['logistique'], erp: ['ESN', 'logiciel'],
  health: ['santé'], id: ['logiciel'], quant: ['banque'] };

// Corporate address patterns known from the outreach pipeline (build_outreach.py COMPANY_MAP), domain -> pattern.
const PATTERN = { 'ocpgroup.ma': 'first.last', 'intelcia.com': 'first.last', 'bankofafrica.ma': 'first.last', 'capgemini.com': 'first.last', 'stellantis.com': 'first.last',
  'attijariwafa.com': 'f.last', 'iam.ma': 'first.last', 'cgi.com': 'first.last', 'cdg.ma': 'f.last', 'inwi.ma': 'first.last', 'alten.com': 'first.last', 'renault.com': 'first.last',
  'safrangroup.com': 'first.last', 'se.com': 'first.last', 'atos.net': 'first.last', 'hps-worldwide.com': 'first.last', 'nttdata.com': 'first.last', 'valeo.com': 'first.last',
  'siemens.com': 'first.last', 'um6p.ma': 'first.last', 'kpmg.co.ma': 'flast', 'inetum.com': 'first.last', 'leyton.com': 'flast', 'sqli.com': 'flast', 'devoteam.com': 'first.last',
  'bosch.com': 'first.last', 'disway.com': 'flast', 's2mworldwide.com': 'flast', 'dataprotect.ma': 'flast', 'involys.com': 'flast', 'm2mgroup.com': 'flast',
  'soprasteria.com': 'first.last', 'vinci-energies.com': 'first.last', 'te.com': 'first.last', 'cisco.com': 'flast', 'deloitte.fr': 'flast' };

const out = new Map();
const add = (name, domain, city, sectors) => {
  if (!domain || SOCIAL.test(domain)) return;
  const k = domain;
  const cur = out.get(k) || { name, domain, city: city || '', sectors: [], pattern: PATTERN[domain] || null, inboxes: [], region: 'MA' };
  cur.sectors = [...new Set([...cur.sectors, ...sectors])];
  out.set(k, cur);
};

for (const r of read('.pfe_employer_build_1127/rows.json')) add(r.name, host(r.route), r.city, CAT[r.cat] || []);
for (const [name, domain, sectors] of JSON.parse(fs.readFileSync(path.join(ROOT, 'tools', 'industrial.json'), 'utf8')).companies) add(name, domain, '', sectors);

// Published shared inboxes found by the old site crawl, kept only if generic AND on the company's own domain.
const crawl = read('.pfe_employer_build_1127/claude_crawl.json');
const byName = new Map([...out.values()].map((c) => [c.name, c]));
for (const [name, v] of Object.entries(crawl)) {
  const c = byName.get(name);
  if (!c) continue;
  for (const e of Object.keys(v.emails || {})) if (isGeneric(e) && e.endsWith('@' + c.domain)) c.inboxes.push(e);
}

const companies = [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
fs.mkdirSync(path.join(ROOT, 'seed'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'seed', 'companies.json'), JSON.stringify({ built: new Date().toISOString().slice(0, 10), companies }, null, 1));
console.log(companies.length, 'companies,', companies.reduce((n, c) => n + c.inboxes.length, 0), 'inboxes,', companies.filter((c) => c.pattern).length, 'patterns');
