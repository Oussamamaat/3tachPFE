// Turns a company directory PDF (table: name | activity | phone | address+email | website) into the app's company
// directory. Run once by the maintainer:  node tools/build-directory.mjs <file.pdf> [--private <data folder>]
// Company mailboxes and landlines go to seed/directory.json (shipped). Addresses that may name a person and mobile
// numbers are written only to <data folder>/directory-private.json, never into the repository.
import fs from 'node:fs';
import path from 'node:path';
import { promises as dns } from 'node:dns';
import { isCompanyAddress, isFreeHost } from '../engine/outreach/names.mjs';
import { emailsInPage, isPublicHost, fold } from '../engine/outreach/find.mjs';

const { getDocumentProxy, getResolvedPDFJS } = await import('unpdf');
const args = process.argv.slice(2);
const pdfFile = args[0];
const privateDir = args.includes('--private') ? args[args.indexOf('--private') + 1] : null;
if (!pdfFile) throw new Error('usage: node tools/build-directory.mjs <file.pdf> [--private <data folder>]');

// ---------- 1. read the table, cell by cell ----------
const COL = (x) => (x < 137 ? 'name' : x < 258 ? 'act' : x < 336 ? 'phone' : x < 477 ? 'addr' : 'web');
async function readRows(file) {
  const pdf = await getDocumentProxy(new Uint8Array(fs.readFileSync(file)));
  const { OPS } = await getResolvedPDFJS();
  const rows = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const ops = await page.getOperatorList();
    // the clip rectangles of the first column are the table cells: they give each row's top and bottom
    let cells = [];
    ops.fnArray.forEach((fn, i) => {
      if (fn !== OPS.constructPath) return;
      const box = ops.argsArray[i][2];
      if (!box) return;
      const [x0, y0, x1, y1] = box;
      if (x0 < 37 && x1 > 132 && x1 < 138 && y1 - y0 > 10 && y1 - y0 < 400) cells.push([y0, y1]);
    });
    cells = cells.filter((c) => !cells.some((o) => o !== c && o[0] <= c[0] + 0.5 && o[1] >= c[1] - 0.5 && o[1] - o[0] > c[1] - c[0] + 0.5));
    cells = [...new Map(cells.map((c) => [`${Math.round(c[0])}:${Math.round(c[1])}`, c])).values()].sort((a, b) => b[1] - a[1]);
    const items = (await page.getTextContent()).items.filter((i) => i.str.length).map((i) => ({ x: i.transform[4], y: i.transform[5], w: i.width, s: i.str }));
    // Word cuts words into several pieces: a space only where the pieces are really apart
    const join = (line) => line.sort((a, b) => a.x - b.x).reduce((t, i, k) => t + (k && i.x - (line[k - 1].x + line[k - 1].w) > 1.2 ? ' ' : '') + i.s, '').replace(/\s+/g, ' ').trim();
    for (const [y0, y1] of cells) {
      const lines = {};
      for (const it of items.filter((i) => i.y >= y0 && i.y < y1)) ((lines[COL(it.x)] ||= {})[Math.round(it.y)] ||= []).push(it);
      const col = (k) => Object.keys(lines[k] || {}).sort((a, b) => b - a).map((y) => join(lines[k][y])).filter(Boolean);
      const row = { name: col('name'), act: col('act'), phone: col('phone'), addr: col('addr'), web: col('web') };
      if (row.name.length) rows.push(row);
    }
  }
  return rows;
}

// ---------- 2. fields of one row ----------
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const SOCIAL = /facebook|linkedin|google|youtube|instagram|twitter/;
const CITIES = ['Casablanca', 'Rabat', 'Tanger', 'Kénitra', 'Fès', 'Marrakech', 'Agadir', 'Mohammedia', 'Témara', 'Salé', 'Meknès', 'Oujda', 'El Jadida', 'Safi', 'Laâyoune', 'Settat', 'Berrechid', 'Nador', 'Tétouan'];
const SECTORS = [
  [/solaire|[ée]olien|renouvelable|photovolta|biomasse/, ['renouvelables', 'énergie']],
  [/p[ée]trol|\bgaz\b|hydrocarbur|carburant|butane|propane|raffin/, ['énergie']],
  [/climatisation|\bfroid\b|frigorif|plomberie|ventilation|chauffage|thermique|isolation/, ['efficacité énergétique', 'BTP']],
  [/[ée]lectri|[ée]lectro|[ée]clairage|batterie|c[âa]ble|transformat|courant/, ['électricité', 'énergie']],
  [/traitement des eaux|assainissement|pompage|piscine/, ['traitement des eaux', 'eau']],
  [/bureau d.[ée]tude|ing[ée]nierie|contr[ôo]le/, ["bureaux d'études"]],
  [/\bmines?\b|minier/, ['mines']],
  [/environnement|d[ée]chets/, ['environnement']],
  [/chaudronnerie|fabrication|industri|m[ée]caniq|maintenance/, ['industrie']],
  [/b[âa]timent|g[ée]nie civil|travaux|construction/, ['BTP']],
];
function parse(row) {
  const name = row.name.join(' ').replace(/\s*\(.*$/, '').replace(/\s+/g, ' ').trim();
  if (!name || /^(la soci[ée]t[ée]|les? |liste)/i.test(name)) return null;
  const act = fold(row.act.join(' '));
  const addr = row.addr.join('\n').replace(/([-.@_])\n/g, '$1').replace(/\n(?=[@.])/g, '');
  const emails = [...new Set((addr.match(EMAIL) || []).map((e) => e.toLowerCase().replace(/\.$/, '')))];
  const phones = [...new Set((row.phone.join(' ').replace(/\+212\s?/g, '0').match(/\b0\s?[5-8](?:[\s.\-]?\d){8}\b/g) || []).map((x) => x.replace(/\D/g, '')))];
  const site = (row.web.join('').match(/(?:www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})/i) || [])[1];
  const own = emails.map((e) => e.split('@')[1]).find((h) => !isFreeHost(h));
  const sectors = [...new Set(['énergie', ...SECTORS.filter(([re]) => re.test(act)).flatMap(([, s]) => s)])];
  const city = CITIES.find((c) => fold(row.addr.join(' ')).includes(fold(c))) || '';
  const domain = (site || own || '').toLowerCase().replace(/^www\./, '');
  return { name, sectors, city, domain: SOCIAL.test(domain) || isFreeHost(domain) ? '' : domain, emails, phones };
}

// ---------- 3. which domains still receive mail, and what the company publishes today ----------
const mxCache = new Map();
async function hasMx(d) {
  if (!mxCache.has(d)) mxCache.set(d, dns.resolveMx(d).then((r) => r.length > 0, (e) => (['ENOTFOUND', 'ENODATA'].includes(e.code) ? false : null)));
  return mxCache.get(d);
}
async function siteAddresses(domain) {
  const found = new Set();
  for (const p of ['/', '/contact', '/contactez-nous', '/nous-contacter', '/recrutement', '/carrieres']) {
    for (const host of [`www.${domain}`, domain]) {
      if (!(await isPublicHost(host))) continue;
      try {
        const r = await fetch(`https://${host}${p}`, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }, signal: AbortSignal.timeout(9000) });
        if (!r.ok) continue;
        for (const e of emailsInPage((await r.text()).slice(0, 800000))) if (e.endsWith('@' + domain)) found.add(e);
        break;
      } catch { /* this host or page did not answer */ }
    }
  }
  return [...found];
}

const rows = await readRows(pdfFile);
const byName = new Map();
for (const c of rows.map(parse).filter(Boolean)) {
  const k = fold(c.name).replace(/[^a-z0-9]/g, '');
  const prev = byName.get(k);
  if (!prev) byName.set(k, c);
  else { prev.emails = [...new Set([...prev.emails, ...c.emails])]; prev.phones = [...new Set([...prev.phones, ...c.phones])]; prev.domain ||= c.domain; }
}
const companies = [...byName.values()].filter((c) => c.emails.length || c.domain || c.phones.length);

const queue = [...companies];
await Promise.all(Array.from({ length: 20 }, async () => {
  while (queue.length) {
    const c = queue.pop();
    const live = c.domain ? await hasMx(c.domain) : false;
    const today = c.domain ? await siteAddresses(c.domain) : [];
    const all = new Map();
    for (const e of c.emails) all.set(e, (await hasMx(e.split('@')[1])) === false ? 'dead' : 'unchecked');
    for (const e of today) if ((await hasMx(e.split('@')[1])) !== false) all.set(e, 'published');
    c.live = live !== false && !!c.domain;
    c.all = [...all].map(([e, s]) => ({ e, s }));
  }
}));

const shipped = [], secret = [];
for (const c of companies.sort((a, b) => a.name.localeCompare(b.name))) {
  const base = { name: c.name, sectors: c.sectors, city: c.city, domain: c.live ? c.domain : '' };
  const pub = c.all.filter((x) => isCompanyAddress(x.e, c.name, base.domain));
  const priv = c.all.filter((x) => !isCompanyAddress(x.e, c.name, base.domain));
  shipped.push({ ...base, phones: c.phones.filter((p) => !/^0[67]/.test(p)), emails: pub });
  const mobiles = c.phones.filter((p) => /^0[67]/.test(p));
  if (priv.length || mobiles.length) secret.push({ ...base, phones: mobiles, emails: priv });
}

fs.writeFileSync(new URL('../seed/directory.json', import.meta.url), JSON.stringify({ companies: shipped }, null, 1) + '\n');
if (privateDir) fs.writeFileSync(path.join(privateDir, 'directory-private.json'), JSON.stringify({ companies: secret }, null, 1));
const count = (list, s) => list.flatMap((c) => c.emails).filter((x) => !s || x.s === s).length;
console.log(JSON.stringify({ rows: rows.length, companies: shipped.length, liveDomains: shipped.filter((c) => c.domain).length,
  shipped: { addresses: count(shipped), published: count(shipped, 'published'), unchecked: count(shipped, 'unchecked'), dead: count(shipped, 'dead') },
  private: privateDir ? { companies: secret.length, addresses: count(secret) } : 'not written' }));
