// Form filling and gated submit on a LOCAL fake job board (real Edge, headless; no real employer). Skipped without Edge.
// Ported from auto-apply-template/scripts/test-submit.mjs, plus the student flow: missing answer -> saved once -> refill
// -> blocked until approved -> submitted with proof, and the guard stopping any submit the app did not arm.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setDataDir, writeJson, readJson } from '../../engine/store.mjs';
import * as gates from '../../engine/gates.mjs';
import { edgePath, browser, closeBrowser, isFinalSubmit } from '../../engine/apply/browser.mjs';
import { fillOffer, submitOffer, approveOffer } from '../../engine/apply/run.mjs';
import { saveLearned } from '../../engine/apply/answers.mjs';
import { packetDir } from '../../engine/apply/packet.mjs';
import { ledger } from '../../engine/apply/applications.mjs';

const skip = !edgePath() && 'Microsoft Edge not installed';
setDataDir(fs.mkdtempSync(path.join(os.tmpdir(), 'tach-browser-')));
gates.saveSettings({ window: { days: [0, 1, 2, 3, 4, 5, 6], from: '00:00', to: '23:59' } }, 'ui');

const hits = { apply: 0, bodies: [], form: 0 };
const FORM = `<!doctype html><title>Apply</title><h1>Stage PFE Procédés</h1>
<form method="post" action="/jobs/1/applications" enctype="multipart/form-data">
<label for=fn>First name *</label><input id=fn name=fn required>
<label for=ln>Last name *</label><input id=ln name=ln required>
<label for=em>Email *</label><input id=em name=em type=email required>
<label for=ph>Phone</label><input id=ph name=ph type=tel>
<label for=sc>School</label><input id=sc name=sc>
<label for=db>Date of birth *</label><input id=db name=db required>
<label for=cv>Resume/CV *</label><input id=cv name=cv type=file required>
<label for=cl>Cover letter</label><textarea id=cl name=cl></textarea>
<label><input type=checkbox id=ok name=ok required> I agree to the privacy policy *</label>
<label><input type=checkbox id=nl name=nl> Send me the newsletter</label>
<button type=submit>Submit application</button></form>`;
const srv = http.createServer((req, res) => {
  if (req.method === 'POST') {
    let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
      if (req.url === '/jobs/1/applications') { hits.apply++; hits.bodies.push(b); res.writeHead(303, { Location: '/jobs/1/confirmation' }); return res.end(); }
      res.writeHead(404); res.end();
    });
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  if (req.url === '/jobs/1') { hits.form++; return res.end(FORM); }
  if (req.url === '/jobs/1/confirmation') return res.end('<h1>Thank you for applying!</h1>');
  res.end('<p>nothing</p>');
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const B = `http://127.0.0.1:${srv.address().port}`;
after(async () => { await closeBrowser(); srv.close(); });

const profile = { personal: { first_name: 'Sara', last_name: 'Test', email: 'sara@example.org', phone: '0600000000', city: 'Rabat' }, course: 'Génie des Procédés',
  wish: 'procédés', pfe: { from: '2027-02', to: '2027-06' }, targeting: { keywords: ['procédés'] }, regions: ['MA'] };
writeJson('apply/offers.json', { 'gh:t:1': { id: 'gh:t:1', company: 'Proc SA', title: 'Stage PFE Procédés', url: `${B}/jobs/1`, description: 'stage', source: 'greenhouse', region: 'MA', score: 5, status: 'ready' } });
const d = packetDir('gh:t:1');
fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(d, 'lettre.txt'), 'Bonjour,\n\nJe postule au stage PFE chez Proc SA.');
fs.writeFileSync(path.join(d, 'CV_Sara_Test.pdf'), '%PDF-1.4 test');

test('the guard recognises final submissions, not uploads or sign-ins', () => {
  assert.ok(isFinalSubmit('POST', 'https://x.com/jobs/1/applications'));
  assert.ok(isFinalSubmit('POST', 'https://x.com/api/graphql?op=ApiSubmitSingleApplication'));
  assert.ok(!isFinalSubmit('POST', 'https://x.com/jobs/1/applications/upload-resume'));
  assert.ok(!isFinalSubmit('POST', 'https://x.com/account/signin'));
  assert.ok(!isFinalSubmit('GET', 'https://x.com/apply'));
});

test('fill: profile facts typed, CV attached, consent ticked, newsletter not; a fact we lack is left to the student', { skip }, async () => {
  const f = await fillOffer('gh:t:1', { profile, llmCfg: null, actor: 'ui', headless: true });
  assert.equal(f.state, 'needs-you');
  assert.deepEqual(f.missing.map((m) => m.label), ['Date of birth *']);
  assert.equal(hits.apply, 0, 'filling never sends');
});

test('the student answers once; the refill is complete; submit waits for approval, then sends once with proof', { skip }, async () => {
  saveLearned('Date of birth *', 'MA', '01/01/2003');
  const loads = hits.form;
  const f = await fillOffer('gh:t:1', { profile, llmCfg: null, actor: 'ui', headless: true });
  assert.equal(f.state, 'ready', JSON.stringify(f.missing));
  assert.equal(hits.form, loads, 'refilled in the open tab, the form was not loaded again');
  const byLabel = Object.fromEntries(f.rows.map((r) => [r.label.replace(/\s*\*$/, ''), r]));
  assert.equal(byLabel['First name'].value, 'Sara');
  assert.equal(byLabel['First name'].source, 'already filled (kept)');
  assert.match(byLabel['School'].value, /Mines de Rabat/);
  assert.equal(byLabel['Date of birth'].source, 'your saved answer');
  assert.equal(byLabel['Send me the newsletter'].ok, true);
  assert.equal(byLabel['Send me the newsletter'].value, null, 'opt-in left unticked');

  const blocked = await submitOffer('gh:t:1', { actor: 'claude' });
  assert.equal(blocked.state, 'blocked');
  assert.ok(blocked.reasons.includes('first_on_platform'));
  assert.equal(hits.apply, 0);

  approveOffer('gh:t:1', 'ui');
  const r = await submitOffer('gh:t:1', { actor: 'ui' });
  assert.equal(r.state, 'submitted', JSON.stringify(r));
  assert.equal(hits.apply, 1);
  assert.match(hits.bodies[0], /Sara/);
  assert.match(hits.bodies[0], /CV_Sara_Test\.pdf/);
  assert.equal(ledger()[0].state, 'submitted');
  assert.equal(readJson('apply/offers.json')['gh:t:1'].status, 'applied');
  assert.equal(readJson('apply/canary.json').greenhouse, undefined, 'local board is not greenhouse');
  assert.equal((await submitOffer('gh:t:1', { actor: 'ui' }).catch((e) => ({ state: e.message }))).state === 'submitted', false, 'never twice');
});

test('guard: a submit click in a tab the app did not arm never reaches the site', { skip }, async () => {
  const ctx = await browser({ headless: true });
  const p = await ctx.newPage();
  await p.goto(`${B}/jobs/1`);
  const before = hits.apply;
  await p.locator('button[type=submit]').click({ noWaitAfter: true }).catch(() => {});
  await p.waitForTimeout(1500);
  assert.equal(hits.apply, before);
  await p.close();
});
