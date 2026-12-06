// Auto-apply 4a: parsing board pages, keeping offers about the student's field, the packet letter, the ledger in Suivi.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setDataDir, writeJson, readJson } from '../../engine/store.mjs';
import { jsonLdJobs, rank, regionOf, slugWords, offers, INTERN_TITLE } from '../../engine/apply/harvest.mjs';
import { asContact, letterTex } from '../../engine/apply/packet.mjs';
import * as A from '../../engine/apply/applications.mjs';
import * as T from '../../engine/track.mjs';
import { template, lint } from '../../engine/outreach/compose.mjs';

setDataDir(fs.mkdtempSync(path.join(os.tmpdir(), 'tach-apply-')));
const profile = { regions: ['MA', 'EU'], course: 'Génie Minéral', wish: 'traitement des minerais', personal: { first_name: 'Sara', last_name: 'Test', email: 'sara@example.org' },
  pfe: { from: '2027-02', to: '2027-06' }, targeting: { keywords: ['flottation', 'traitement des minerais'], sectors: ['mines', 'phosphate'], titles: ['ingénieur procédés'] } };
const offer = (x) => ({ id: 'rk:1', company: 'Mines Co', title: 'Stagiaire PFE Flottation', location: 'Khouribga, Morocco', url: 'https://www.rekrute.com/offre-emploi-x-1.html',
  description: 'Stage PFE au sein de la direction des mines : optimisation de la flottation.', postedAt: new Date().toISOString(), source: 'rekrute', region: 'MA', ...x });

test('JSON-LD JobPosting is read from plain script tags and from Next.js flight data', () => {
  const ld = { '@context': 'https://schema.org', '@type': 'JobPosting', title: 'Stage PFE', hiringOrganization: { name: 'X' }, description: '<p>a</p>' };
  assert.equal(jsonLdJobs(`<script type="application/ld+json">${JSON.stringify(ld)}</script>`)[0].title, 'Stage PFE');
  const flight = `self.__next_f.push([1,${JSON.stringify(JSON.stringify(ld))}])`;
  assert.equal(jsonLdJobs(flight)[0].hiringOrganization.name, 'X');
});

test('internship words in titles, not "international" or "internal"', () => {
  for (const s of ['Stagiaire PFE', 'Summer Intern', 'Internship – Process', 'Praktikum Verfahrenstechnik', 'Stage de fin d’études']) assert.ok(INTERN_TITLE.test(s), s);
  for (const s of ['International Sales Manager', 'Internal Auditor', 'Analista de Controles Internos', 'Internet Engineer', 'Ingénieur procédés confirmé']) assert.ok(!INTERN_TITLE.test(s), s);
});

test('rank keeps internships about the student\'s field, in the student\'s regions', () => {
  const r = rank(offer(), profile);
  assert.ok(r && r.region === 'MA' && r.score >= 5);
  assert.equal(rank(offer({ title: 'Ingénieur flottation confirmé' }), profile), null, 'a job, not an internship');
  assert.equal(rank(offer({ title: 'Stage développeur web', description: 'React et Node' }), profile), null, 'not the student\'s field');
  assert.equal(rank(offer({ location: 'Dubai, UAE', region: '' }), profile), null, 'Gulf not chosen');
  assert.equal(rank(offer({ validThrough: '2020-01-01' }), profile), null, 'expired');
  assert.ok(rank(offer({ location: 'Lyon, France', region: '' }), profile).score < r.score, 'Morocco first');
  assert.equal(regionOf({ location: 'Abidjan' }), 'AFRICA');
  assert.ok(slugWords(profile.targeting).has('flottation'));
});

test('the same offer on two boards is listed once', () => {
  writeJson('apply/offers.json', { 'rk:1': { ...offer(), score: 7, status: 'new' }, 'stg:9': { ...offer({ id: 'stg:9', source: 'stagiaires.ma' }), score: 6, status: 'new' } });
  assert.deepEqual(offers().map((o) => o.id), ['rk:1']);
});

test('the letter names the offer and the company, from web text clipped to one line', () => {
  const c = asContact(offer({ title: 'Stage PFE\nFlottation', company: 'Mines Co' }));
  assert.equal(c.offerTitle, 'Stage PFE Flottation');
  const m = template(profile, c);
  assert.match(m.subject, /^Candidature – Stage PFE Flottation – Mines Co$/);
  assert.deepEqual(lint(m, profile, c), []);
  assert.match(letterTex(profile, 'Bonjour,\n\n50% & co', 'fr'), /50\\% \\& co/);
});

test('applying: ledger row tracked in Suivi with an outcome; an offer address becomes a ready email', async () => {
  A.markApplied('rk:1', 'ui');
  assert.throws(() => A.markApplied('rk:1', 'ui'), /already/);
  const row = T.rows().find((r) => r.id === 'rk:1');
  assert.equal(row.route, 'application');
  assert.equal(T.markOutcome('rk:1', 'interview', 'ui').stage, 'interview');
  assert.ok(T.events(new Date(Date.now() + 1000)).some((e) => e.key === 'ev.applied'));
  assert.ok(A.alreadyApplied(offer({ id: 'x:2' })));

  const s = readJson('apply/offers.json', {});
  s['stg:9'].company = 'Phos SA';
  s['stg:9'].description = 'Stage PFE mines. Envoyez votre CV à stages@phos.ma avant le 30.';
  writeJson('apply/offers.json', s);
  assert.equal(A.offerEmail(s['stg:9']), 'stages@phos.ma');
  const r = await A.emailOffer('stg:9', profile, { actor: 'ui' });
  const c = readJson('outreach/contacts.json', []).find((x) => x.id === r.contact);
  assert.equal(c.status, 'ready');
  assert.equal(c.email, 'stages@phos.ma');
  assert.match(c.subject, /Phos SA/);
  assert.throws(() => A.getOffer('../../x'), /bad offer id/);
});

import { ruleAnswer, MANUAL } from '../../engine/apply/answers.mjs';
test('form answers seen on real Greenhouse / Lever forms (Mirakl, Pigment 2026-12-06)', () => {
  const ctx = { profile: { ...profile, personal: { ...profile.personal, city: 'Rabat' }, pfe: { from: '2027-02', to: '2027-07' } }, offer: { region: 'EU' }, lang: 'fr', learned: {} };
  const a = (label, kind, options) => ruleAnswer({ label, kind, options, required: true }, ctx)?.value;
  assert.equal(a('Privacy*', 'combobox', ['Acknowledge']), 'Acknowledge');
  assert.equal(a('Are you fluent in French? *', 'combobox', ['Yes', 'No']), 'Yes');
  assert.equal(a('What is your level in English? *', 'checkbox-group', ['Beginner', 'Intermediate', 'Fluent', 'Bilingual']), undefined, 'English level: the student answers');
  assert.equal(a('Are you able to start your internship in January, February or March 2027? *', 'combobox', ['Yes', 'No']), 'Yes');
  assert.equal(a('Are you able to start your internship in September 2027? *', 'combobox', ['Yes', 'No']), undefined);
  assert.equal(a('Are you currently enrolled at a university in France, and are you able to commit to our internship program for 6 months? ✱', 'radio', ['Yes', 'No']), 'No');
  assert.equal(a('Current location ✱', 'text'), 'Rabat');
  assert.equal(a('LinkedIn URL ✱', 'text'), MANUAL);
});
