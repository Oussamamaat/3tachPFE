// Harvest speed and the raw-offer cache: sources in parallel but one request at a time per host, internships' details
// only, details read once, re-ranking without the network, and the student's work kept across runs. Network is a fake.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setDataDir, readJson, writeJson } from '../../engine/store.mjs';
import { harvest, rerank, offers, pool, rank, jobzynOffer, ATS } from '../../engine/apply/harvest.mjs';
import { relevant } from '../../engine/outreach/find.mjs';

setDataDir(fs.mkdtempSync(path.join(os.tmpdir(), 'tach-harvest-')));
const profile = { regions: ['MA', 'EU'], targeting: { keywords: ['flottation'], sectors: ['mines'], titles: [] } };

const calls = [];
const inflight = new Map();
const peak = { host: 0, all: 0 };
const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; });
const reply = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
globalThis.fetch = async (url) => {
  const u = new URL(url);
  calls.push(u.href);
  inflight.set(u.host, (inflight.get(u.host) || 0) + 1);
  peak.host = Math.max(peak.host, inflight.get(u.host));
  peak.all = Math.max(peak.all, [...inflight.values()].reduce((a, b) => a + b, 0));
  await new Promise((r) => setTimeout(r, 15));
  inflight.set(u.host, inflight.get(u.host) - 1);
  if (u.host === 'boards-api.greenhouse.io') {
    if (/\/jobs$/.test(u.pathname)) return reply({ jobs: [
      { id: 1, title: 'Stage PFE Procédés', location: { name: 'Paris, France' }, absolute_url: 'https://boards.greenhouse.io/x/jobs/1' },
      { id: 2, title: 'Senior Process Engineer', location: { name: 'Paris, France' }, absolute_url: 'https://boards.greenhouse.io/x/jobs/2' }] });
    if (/\/jobs\/1$/.test(u.pathname)) return reply({ id: 1, title: 'Stage PFE Procédés', company_name: `GH ${u.pathname.split('/')[3]}`, location: { name: 'Paris, France' },
      absolute_url: 'https://boards.greenhouse.io/x/jobs/1', content: '&lt;p&gt;Optimisation de la flottation&lt;/p&gt;' });
  }
  if (u.host === 'api.smartrecruiters.com') {
    if (/\/postings$/.test(u.pathname)) return reply({ content: [{ id: 'a', name: 'Internship – Process', location: { city: 'Lyon', country: 'fr' }, company: { name: 'SR Co' } }] });
    if (/\/postings\/a$/.test(u.pathname)) return reply({ jobAd: { sections: { jobDescription: { text: '<p>Circuits de <b>flottation</b> du phosphate</p>' } } } });
  }
  if (u.host === 'api.lever.co') return reply([]);
  if (u.host === 'api.ashbyhq.com') return reply({ jobs: [] });
  return new Response('not found', { status: 404 });
};
const only = ['greenhouse', 'smartrecruiters', 'lever', 'ashby'];

test('pool runs at most n tasks at once', async () => {
  let now = 0, max = 0;
  await pool(Array.from({ length: 10 }, () => async () => { now++; max = Math.max(max, now); await new Promise((r) => setTimeout(r, 5)); now--; }), 3);
  assert.equal(max, 3);
});

test('harvest: hosts in parallel, one request at a time per host; internship details only; SmartRecruiters text read', async () => {
  const r = await harvest(profile, { only });
  assert.deepEqual(r.errors, []);
  assert.equal(peak.host, 1, 'never two requests at once on one host');
  assert.ok(peak.all > 1, 'different hosts at the same time');
  assert.ok(!calls.some((c) => /content=true/.test(c)), 'Greenhouse list without every description');
  assert.ok(!calls.some((c) => /\/jobs\/2$/.test(c)), 'no detail for a job that is not an internship');
  const store = readJson('apply/offers.json', {});
  const sr = Object.values(store).find((o) => o.source === 'smartrecruiters');
  assert.ok(sr, 'kept thanks to its description (the title alone does not match)');
  assert.match(sr.description, /flottation du phosphate/);
  assert.ok(Object.values(store).some((o) => o.source === 'greenhouse' && o.region === 'EU'));
  assert.ok(r.kept >= 2 && r.listed === Object.keys(store).length);
  assert.ok(!Object.keys(readJson('apply/raw.json', {})).some((id) => id.endsWith(':2')), 'jobs are not cached, internships are');
});

test('a second run reads no detail again and keeps the student\'s work on the offer', async () => {
  const store = readJson('apply/offers.json', {});
  const id = Object.keys(store).find((k) => k.startsWith('gh:'));
  Object.assign(store[id], { status: 'ready', packet: { at: 'x', files: ['cv'] }, fill: { state: 'ready', at: 'y' }, approved: true });
  writeJson('apply/offers.json', store);
  const before = calls.filter((c) => /\/jobs\/1$|\/postings\/a$/.test(c)).length;
  await harvest(profile, { only });
  assert.equal(calls.filter((c) => /\/jobs\/1$|\/postings\/a$/.test(c)).length, before, 'details come from the cache');
  const o = readJson('apply/offers.json', {})[id];
  assert.equal(o.status, 'ready');
  assert.deepEqual(o.packet.files, ['cv']);
  assert.equal(o.fill.state, 'ready');
  assert.equal(o.approved, true);
});

test('new lists re-rank the offers already read, with no network; touched offers stay', () => {
  globalThis.fetch = async () => { throw new Error('no network during a re-rank'); };
  const touchedId = Object.entries(readJson('apply/offers.json', {})).find(([, o]) => o.packet)[0];
  const r = rerank({ ...profile, targeting: { keywords: ['logistique'], sectors: [], titles: [] } });
  const ids = Object.keys(readJson('apply/offers.json', {}));
  assert.deepEqual(ids, [touchedId], 'untouched offers that no longer match leave the list; the one with a packet stays');
  assert.equal(r.listed, 0);
  rerank(profile);
  assert.ok(offers().some((o) => o.source === 'smartrecruiters'), 'back with the old lists, straight from the cache');
});

test('compiled ranking scores exactly like the per-term relevant() rule it replaces', () => {
  const p = { regions: ['MA', 'EU'], targeting: { titles: ['Ingénieur procédés', 'procedes'], sectors: ['mine', 'Phosphate'], keywords: ['flottation', 'Elalamine', 'IA', 'traitement des minerais'] } };
  // the rule before this change, kept here as the reference
  const old = (o) => {
    const t = p.targeting;
    const inTitle = (list) => list.filter((x) => relevant(o.title, { keywords: [x] })).length;
    const inText = [...t.titles, ...t.sectors, ...t.keywords].filter((x) => relevant(`${o.title} ${o.description}`, { keywords: [x] })).length;
    return inText ? 3 * inTitle(t.titles) + 2 * inTitle([...t.sectors, ...t.keywords]) + Math.min(6, inText) : null;
  };
  const cases = [
    ['Stage PFE – Procédés miniers', 'Usine de flottations, MINES à ciel ouvert'],
    ['Stagiaire PFE Phosphates', 'traitement des minerais et flottation, Elalamine'],
    ['PFE Ingénieur Procédés', 'mine mines minerai'],
    ['Internship', 'nothing about it'],
  ];
  for (const [title, description] of cases) {
    const o = { title, description, location: 'Khouribga', region: 'MA', postedAt: null };
    const r = rank(o, p);
    const want = old(o);
    assert.equal(r ? r.score - 2 : null, want, title); // -2: the Morocco bonus, the same in both
  }
});

test('only offers in the student\'s field: no other trade, no company name or career talk taken for a subject', () => {
  const p = { course: 'Génie Énergétique', regions: ['MA', 'EU'], targeting: { titles: [], sectors: ['énergie', 'mines', 'carrières'], keywords: ['photovoltaïque'] } };
  const o = (title, description = '', company = 'X') => rank({ title, description, company, location: 'Rabat', region: 'MA' }, p);
  assert.equal(o('Stage PFE – Marketing stratégique', 'énergie photovoltaïque', 'VINCI Energies'), null);
  assert.equal(o('Développeur Java - Energie - stage', 'photovoltaïque'), null);
  assert.equal(o('Stage PFE Qualité', 'Rejoignez Atlas Energie. Donnez un élan à votre carrière. École des Mines appréciée.', 'Atlas Energie'), null);
  assert.ok(o('Stage thermique du bâtiment'), 'the usual words of the course count');
  assert.ok(o('Offre de stage PFE 2027', 'centrales photovoltaïques'));
  assert.equal(rank({ title: 'Stage énergie', location: 'Bucharest, Romania', region: '' }, p).region, 'EU');
  assert.equal(rank({ title: 'Stage énergie', location: 'Buenos Aires Capital, Argentina', region: '' }, p), null);
  // the same student in marketing keeps marketing offers
  assert.ok(rank({ title: 'Stage Marketing', location: 'Rabat', region: 'MA' }, { regions: ['MA'], targeting: { keywords: ['marketing'], sectors: [], titles: [] } }));
});

test('the same offer worded differently on two boards is shown once; internal company codes become names', () => {
  writeJson('apply/offers.json', {}); 
  const base = { company: 'alliancewd', location: 'Tanger', region: 'MA', description: 'flottation', source: 'x' };
  rerank(profile, { raw: { 'a:1': { ...base, id: 'a:1', title: 'Stagiaire Ingénieur PFE en flottation du minerai', fetchedAt: new Date().toISOString() }, 'b:1': { ...base, id: 'b:1', title: 'STAGE FLOTTATION_MINERAI | Tanger', fetchedAt: new Date().toISOString() } } });
  assert.deepEqual(offers().map((x) => x.company), ['Renault Group']);
});

test('joblia posts keep the apply link and the address; portal and job pages of the new boards are read', async () => {
  const before = globalThis.fetch;
  const ld = '{"@context":"https://schema.org","@type":"JobPosting","title":"Stage PFE flottation","hiringOrganization":{"name":"Mine Co"},"description":"flottation","jobLocation":{"address":{"addressLocality":"Safi","addressCountry":"MA"}}}';
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    const body = u.pathname === '/offre-sitemap.xml' ? '<url><loc>https://joblia.ma/offres-emploi/stage-pfe-mine-co/</loc></url>'
      : u.hostname === 'joblia.ma' ? `<script type="application/ld+json">${ld}</script><article><a href="https://www.facebook.com/x">f</a><a href="https://careers.mine.example/apply">Postuler</a> rh&#64;mine-co.ma</article>`
        : u.pathname === '/jobs.rss' ? '<item><title>Stage PFE</title><link>https://x.teamtailor.com/jobs/7-stage</link><tt:location><tt:city>Rabat</tt:city><tt:country>Morocco</tt:country></tt:location></item>' : '';
    return new Response(body, { status: body ? 200 : 404 });
  };
  try {
    const r = await harvest({ regions: ['MA'], targeting: { keywords: ['flottation'], sectors: [], titles: [] } }, { only: ['joblia'] });
    assert.deepEqual(r.mails, [{ company: 'Mine Co', email: 'rh@mine-co.ma', url: 'https://joblia.ma/offres-emploi/stage-pfe-mine-co/', region: 'MA' }]);
    assert.equal(Object.values(readJson('apply/offers.json', {})).find((o) => o.source === 'joblia').applyUrl, 'https://careers.mine.example/apply');
    assert.equal((await ATS.teamtailor('x.teamtailor.com|X'))[0].location, 'Rabat, Morocco');
  } finally { globalThis.fetch = before; }
  const jz = jobzynOffer('<title>Stage PFE @ Atlas | Jobzyn</title><script>self.__next_f.push([1,"{\\"slug\\":\\"stage-pfe\\",\\"city\\":[\\"Rabat\\"]}"])</script>', 'https://www.jobzyn.com/companies/atlas/jobs/stage-pfe', 'jz:1');
  assert.deepEqual([jz.company, jz.title, jz.location], ['Atlas', 'Stage PFE', 'Rabat, Morocco']);
});
