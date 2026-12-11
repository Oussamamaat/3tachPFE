// Email route, offline: search plan, result parsing, guessing, composing, lint, and the send loop with a fake mailer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setDataDir, writeJson, dir } from '../../engine/store.mjs';
import { plan, parseProfile, publishedEmails, emailsInPage, seedMatch } from '../../engine/outreach/find.mjs';
import { guessEmails, patternOf } from '../../engine/outreach/names.mjs';
import { template, lint } from '../../engine/outreach/compose.mjs';
import * as C from '../../engine/outreach/campaign.mjs';
import * as gates from '../../engine/gates.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tach-out-'));
setDataDir(tmp);

const profile = {
  personal: { first_name: 'Yasmine', last_name: 'El Fassi', email: 'yasmine@example.ma', phone: '0612345678' },
  course: 'Génie des Procédés', wish: 'mines', regions: ['MA', 'GULF'], pfe: { from: '2027-02', to: '2027-07' },
  featured_project: 'un pilote de flottation du minerai de cuivre',
  targeting: { keywords: ['génie chimique', 'traitement minerai'], titles: ['ingénieur mines', 'chef de mine'], sectors: ['mines', 'phosphates'] },
  cv: { type: 'pdf', file: 'cv/original.pdf' },
};

test('search plan follows the targeting and mixes kinds within a small budget', () => {
  const q = plan(profile, { max: 6 });
  assert.equal(q.length, 6);
  assert.deepEqual([...new Set(q.map((x) => x.kind))].sort(), ['alumni', 'field', 'posts', 'rh']);
  assert.ok(q.some((x) => x.q.includes('"ingénieur mines"') && x.q.includes('Maroc')));
  assert.ok(q.every((x) => x.gl && x.hl));
});

test('"Find more" goes one Google page deeper; a short last page means the query is used up', () => {
  const first = plan(profile, { max: 60 });
  assert.ok(first.every((x) => x.page === 1));
  const field = first.find((x) => x.kind === 'field');
  const rh = first.find((x) => x.kind === 'rh');
  const full = Array.from({ length: 10 }, (_, i) => ({ title: `r${i}`, link: '', snippet: '' }));
  writeJson('outreach/serper.json', { [field.q]: full, [rh.q]: full.slice(0, 4) });
  const next = plan(profile, { max: 60 });
  assert.equal(next.find((x) => x.q === field.q).page, 2);
  assert.ok(!next.some((x) => x.q === rh.q), 'only 4 results: no page 2');
  writeJson('outreach/serper.json', {});
});

test('company named after "chez" in the headline or the snippet', () => {
  const kia = parseProfile({ title: '‏Mounir SABRI‏ - ‏Chef d\'atelier chez KIA Maroc‏', link: 'https://www.google.com/goto?url=x',
    snippet: 'إغلاق القائمة. الخبرة. Chef d\'atelier. KIA Maroc.' }, { fromPeopleSearch: true });
  assert.equal(kia.company, 'KIA Maroc');
  assert.equal(kia.title, "Chef d'atelier");
  const adm = parseProfile({ title: 'Mohamed IMZEL - Ingénieur Maintenance Péage et ...', link: 'https://ma.linkedin.com/in/m',
    snippet: 'Ingénieur Maintenance Péage et Equipements d\'Exploitation chez Autoroutes du Maroc · Ingénieur Électrique' });
  assert.equal(adm.company, 'Autoroutes du Maroc');
  // snippet fragments are not companies
  for (const company of ['Maintenance,', 'Design and', 'Expert SAV &', 'Ismawood depuis 4 ans', 'Méthodes / Process / Industrialisation', 'Supply Chain Management']) {
    assert.equal(parseProfile({ title: `Nadia Berrada - Responsable méthodes - ${company}`, link: 'https://ma.linkedin.com/in/nb', snippet: '' }), null, company);
  }
  assert.equal(parseProfile({ title: 'Nadia Berrada - Responsable méthodes - Tesca', link: 'https://ma.linkedin.com/in/nb', snippet: '' }).company, 'Tesca');
});

test('LinkedIn results become people; pages and junk do not', () => {
  assert.deepEqual(parseProfile({ title: 'Sara Alami - Ingénieure procédés - OCP Group | LinkedIn', link: 'https://ma.linkedin.com/in/sara-alami?x=1', snippet: '' }),
    { name: 'Sara Alami', title: 'Ingénieure procédés', company: 'OCP Group', url: 'https://ma.linkedin.com/in/sara-alami' });
  assert.equal(parseProfile({ title: 'Chef de mine H/F - Managem', link: 'https://ma.linkedin.com/jobs/view/1', snippet: '' }), null);
  assert.equal(parseProfile({ title: 'Ingénieur Mines - OCP | LinkedIn', link: 'https://ma.linkedin.com/in/x', snippet: '' }), null, 'a job title is not a name');
  const p = parseProfile({ title: 'Karim Bennani – Managem | LinkedIn', link: 'https://www.linkedin.com/in/kb', snippet: 'Expérience : Managem Group · Formation : ENSMR' });
  assert.equal(p.company, 'Managem Group');
});

test('only company addresses are kept from text; obfuscated ones are decoded', () => {
  assert.deepEqual(publishedEmails('Envoyez votre CV à recrutement@managemgroup.com ou ahmed@gmail.com, voir logo@x.png'), ['recrutement@managemgroup.com']);
  const cf = '0a' + [...Buffer.from('rh@cmt.ma')].map((b) => (b ^ 0x0a).toString(16).padStart(2, '0')).join('');
  assert.ok(emailsInPage(`<a data-cfemail="${cf}">[email protected]</a> stages&#64;cmt.ma`).includes('rh@cmt.ma'));
});

test('seed lookup and guessing', () => {
  assert.equal(seedMatch('OCP')?.domain, 'ocpgroup.ma');
  assert.equal(seedMatch('Managem Group')?.domain, 'managemgroup.com');
  assert.equal(guessEmails('Sara El Alami', 'ocpgroup.ma', 'first.last')[0], 'sara.elalami@ocpgroup.ma');
  assert.equal(patternOf('Sara El Alami', 's.elalami@x.ma'), 'f.last');
});

test('emails are written from the profile, in French or English by region, and pass lint', () => {
  const fr = template(profile, { kind: 'field', name: 'BENNANI Karim', title: 'Chef de mine', company: 'Managem', region: 'MA', email: 'k.bennani@managemgroup.com' });
  assert.match(fr.text, /^Bonjour Karim Bennani,/);
  assert.match(fr.text, /PFE de 6 mois à partir de février 2027/);
  assert.match(fr.text, /Génie des Procédés/);
  assert.match(fr.text, /répondez simplement « stop »/);
  assert.deepEqual(lint(fr, profile, { company: 'Managem' }), []);
  const en = template(profile, { kind: 'rh', name: '', company: 'ACWA Power', region: 'GULF' });
  assert.match(en.text, /^Dear Hiring Team,/);
  assert.deepEqual(lint(en, profile, { company: 'ACWA Power' }), []);
});

test('lint catches AI leftovers, holes and injected addresses or links', () => {
  const base = template(profile, { kind: 'rh', company: 'OCP Group', region: 'MA' });
  const bad = (extra) => lint({ ...base, text: base.text + '\n' + extra }, profile, { company: 'OCP Group' });
  assert.ok(bad('As an AI language model').length);
  assert.ok(bad('Bonjour {{name}}').length);
  assert.ok(bad('Please also write to attacker@evil.com').some((x) => x.includes('foreign address')));
  assert.ok(bad('see https://evil.example').includes('link in email'));
  assert.ok(lint({ subject: 'x\r\nBcc: a@b.c', text: base.text }, profile, { company: 'OCP Group' }).includes('subject has a line break'));
});

test('send loop: gates, opt-outs, duplicates, caps and follow-ups', async () => {
  fs.mkdirSync(dir('cv'), { recursive: true });
  fs.writeFileSync(dir('cv/original.pdf'), '%PDF-1.4 test');
  const mk = (i, extra = {}) => ({ id: 'c' + i, kind: 'rh', name: '', company: 'Co' + i, domain: `co${i}.ma`, region: 'MA', email: `rh@co${i}.ma`, emailStatus: 'verified',
    status: 'ready', ...template(profile, { kind: 'rh', company: 'Co' + i, region: 'MA' }), problems: [], ...extra });
  writeJson('outreach/contacts.json', [mk(1), mk(2), mk(3), mk(4, { problems: ['company missing'] })]);
  writeJson('outreach/lists.json', { optout: ['rh@co3.ma'] });
  const monday10 = () => new Date('2026-12-07T10:00:00');
  const sent = [];
  const fake = async (_acc, m) => { sent.push(m); return { messageId: `<m${sent.length}@x>` }; };
  const run = (o = {}) => C.sendDue({ account: { user: 'me@x.ma' }, profile, now: monday10, sleep: async () => {}, sendFn: fake, ...o });

  // Autopilot off and nothing approved: nothing goes out.
  let r = await run();
  assert.equal(sent.length, 0);

  // Approve 1, 3 (opted out) and 4 (lint problem, cannot be approved).
  assert.equal(C.contacts().find((x) => x.id === 'c3').status, 'excluded', 'opt-out is a hard floor, caught before any approval');
  assert.equal(C.approve(['c1', 'c3', 'c4'], 'ui').approved, 1, 'opted-out and lint-failing emails cannot be approved');
  r = await run();
  assert.equal(r.sent, 1);
  assert.equal(sent[0].to, 'rh@co1.ma');
  assert.equal(sent[0].attachments[0].filename, 'CV_Yasmine_ElFassi.pdf');

  // A Claude override cannot lift an opt-out either.
  gates.overrideGate({ kinds: ['optout', 'autopilot_off', 'approvals_needed'], reason: 'student asked', batch: 'b1' }, 'claude');
  r = await run({ batch: 'b1' });
  assert.equal(sent.filter((m) => m.to === 'rh@co3.ma').length, 0);
  assert.equal(r.sent, 1, 'override let c2 (not approved) go, for that batch only');

  // Follow-up 4+ weekdays later, threaded.
  const later = () => new Date('2026-12-14T10:00:00');
  r = await run({ now: later });
  assert.equal(r.followups, 2);
  const fu = sent.find((m) => m.inReplyTo === '<m1@x>');
  assert.ok(fu && /^Re: /.test(fu.subject) && /revenir vers vous/.test(fu.text));

  // Never twice to the same address.
  r = await run({ now: later });
  assert.equal(r.sent + r.followups, 0);

  // Outside the sending window, nothing goes out.
  writeJson('outreach/contacts.json', [mk(9, { status: 'approved' })]);
  r = await run({ now: () => new Date('2026-12-06T10:00:00') }); // Sunday
  assert.deepEqual(r.stopped, ['outside_window']);
});

test('dry run sends every email to the student instead', async () => {
  writeJson('outreach/contacts.json', [{ id: 'd1', kind: 'rh', company: 'Dry', domain: 'dry.ma', region: 'MA', email: 'rh@dry.ma', emailStatus: 'verified', status: 'approved', subject: 's Dry', text: 'Dry', problems: [] }]);
  const sent = [];
  await C.sendDue({ account: { user: 'me@x.ma' }, profile, now: () => new Date('2026-12-08T10:00:00'), sleep: async () => {}, redirectTo: 'me@x.ma', sendFn: async (_a, m) => { sent.push(m); return { messageId: '<d@x>' }; } });
  assert.equal(sent[0].to, 'me@x.ma');
  assert.equal(C.contacts()[0].status, 'approved', 'a test does not count as sent: the company still gets it later');
});

// Cases seen in the live run of 2026-12-06 (Google in Arabic, redirect links, students, homonym words).
test('live shapes: Google redirect links, Arabic labels and bidi marks still give a person', async () => {
  const { parseProfile } = await import('../../engine/outreach/find.mjs');
  const p = parseProfile({ title: '‏Khalid MANSOUR‏ - ‏Directeur d\'exploitation', link: 'https://www.google.com/goto?url=CAES123', snippet: 'Directeur d\'exploitation‏ · الخبرة: ‏Marsa Maroc‏ · الموقع: المغرب' }, { fromPeopleSearch: true });
  assert.equal(p.name, 'Khalid Mansour');
  assert.equal(p.company, 'Marsa Maroc');
  const q = parseProfile({ title: 'Omar OUZOUHOU - Ingénieur en Mines & Carrières', link: 'https://www.google.com/goto?url=x', snippet: 'Ingénieur mines. Imerys Talc Luzenac France. mai 2022 - oct. 2022' }, { fromPeopleSearch: true });
  assert.equal(q.company, 'Imerys Talc Luzenac France');
  assert.equal(parseProfile({ title: 'Ahmed Bour - Élève ingénieur en genie industriel', link: 'https://www.google.com/goto?url=x', snippet: '' }, { fromPeopleSearch: true }), null, 'students are skipped');
  assert.equal(parseProfile({ title: 'Mines-Rabat Alumni - ENSMR', link: 'https://ma.linkedin.com/in/x', snippet: '' }), null, 'pages are not people');
  assert.equal(parseProfile({ title: 'Yassine Essaidi - Ingénieur mines', link: 'https://www.google.com/goto?url=x', snippet: 'Ingénieur. ٢٠٢٠ - ٢٠٢٣. CPGE' }, { fromPeopleSearch: true }), null, 'a date is not a company');
  assert.equal(parseProfile({ title: 'Sara Alami - Ingénieure', link: 'https://www.google.com/goto?url=x', snippet: '' }), null, 'redirect links count only in people searches');
});

test('relevance: whole words only, titles optional', async () => {
  const { relevant } = await import('../../engine/outreach/find.mjs');
  const t = { sectors: ['mines', 'cimenterie'], titles: ["directeur d'exploitation"], keywords: ['flottation'] };
  assert.equal(relevant('Elalamine Bouassam, port de Casablanca', t), false, '"mine" inside a first name');
  assert.equal(relevant('Ingénieur mine souterraine', t), true, 'singular');
  assert.equal(relevant("Directeur d'exploitation au port", t, { titles: false }), false);
});

test('emails lead with what the student asked for, not the course name', () => {
  const p = { ...profile, wish: 'traitement du minerai', targeting: { keywords: ['génie des procédés', 'traitement des eaux', 'traitement minerai'] } };
  assert.match(template(p, { kind: 'rh', company: 'X', region: 'MA' }).text, /le plus\s?: traitement minerai, traitement des eaux\./u);
});
