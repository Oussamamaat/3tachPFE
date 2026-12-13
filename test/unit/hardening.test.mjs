// Found by QA runs on the setup and first-use path: a bad CV must not replace a good one, a half-written log line must
// not switch off the sending limits, a wrong-shaped file must not brick the app, a key must not travel to another service.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setDataDir, dir, readJson, writeJson } from '../../engine/store.mjs';
import { importCv } from '../../engine/cv.mjs';
import { saveProfile } from '../../engine/profile.mjs';
import { readAudit } from '../../engine/audit.mjs';
import { createApi, dispatch } from '../../engine/api.mjs';

const fresh = () => setDataDir(fs.mkdtempSync(path.join(os.tmpdir(), 'tach-hard-')));
const GOOD_TEX = Buffer.from('\\documentclass{article}\\begin{document}Sara Test, ingenieure en genie des procedes, ENSMR, stage de fin d\'etudes.\\end{document}');

test('a CV that fails to read never replaces the good one', async () => {
  fresh();
  const parse = async (_n, { path: p }) => ({ text: fs.readFileSync(p, 'utf8') });
  const ok = await importCv({ name: 'cv.tex', bytes: GOOD_TEX }, parse);
  assert.equal(ok.file, 'cv/original.tex');
  const bad = Buffer.from('\\documentclass{article}\\begin{document}\\end{document}');
  await assert.rejects(importCv({ name: 'new.tex', bytes: bad }, async () => ({ text: '' })), /no readable text/);
  assert.deepEqual(fs.readFileSync(dir('cv/original.tex')), GOOD_TEX);
  assert.ok(!fs.existsSync(dir('cv/incoming.tex')));
});

test('saveProfile only links the CV the app stored itself', () => {
  fresh();
  assert.throws(() => saveProfile({ cv: { type: 'pdf', file: 'secrets.enc.json' } }), /bad CV file/);
  assert.throws(() => saveProfile({ cv: { type: 'pdf', file: 'cv/original.tex' } }), /bad CV file/);
  assert.equal(saveProfile({ cv: { type: 'pdf', file: 'cv/original.pdf', original: 'x.pdf' } }).cv.file, 'cv/original.pdf');
});

test('one half-written line does not blank the audit log', () => {
  fresh();
  fs.writeFileSync(dir('audit.log'), '{"a":1}\n{"a":2}\n{"a":3');
  assert.deepEqual(readAudit().map((r) => r.a), [1, 2]);
});

test('wrong-shaped or corrupt files fall back, and a corrupt copy is kept', () => {
  fresh();
  fs.writeFileSync(dir('prefs.json'), 'null');
  assert.deepEqual(readJson('prefs.json', {}), {});
  fs.writeFileSync(dir('contacts.json'), '{}');
  assert.deepEqual(readJson('contacts.json', []), []);
  fs.writeFileSync(dir('prefs.json'), '{"onboarded":tr');
  assert.deepEqual(readJson('prefs.json', {}), {});
  assert.equal(fs.readFileSync(dir('prefs.json.corrupt'), 'utf8'), '{"onboarded":tr');
  writeJson('ok.json', { a: 1 });
  assert.deepEqual(readJson('ok.json', {}), { a: 1 });
});

test('AI model settings: key does not follow a provider change, no prototype names, blank key is no key', async () => {
  fresh();
  const store = new Map();
  const api = createApi({ secrets: { has: (n) => store.has(n), get: (n) => store.get(n) ?? null, set: (n, v) => store.set(n, v), del: (n) => store.delete(n) } });
  await dispatch(api, 'setLlm', { provider: 'gemini' }, 'ui');
  await dispatch(api, 'setSecret', { name: 'llm', value: ' AIzaKEY123456 ' }, 'ui');
  assert.equal(store.get('llm'), 'AIzaKEY123456');
  assert.equal((await dispatch(api, 'status', {}, 'ui')).llmReady, true);
  await dispatch(api, 'setLlm', { provider: 'groq' }, 'ui');
  assert.equal(store.has('llm'), false, 'old key must not be sent to the new provider');
  assert.equal((await dispatch(api, 'status', {}, 'ui')).llmReady, false);
  for (const p of ['constructor', '__proto__', 'toString']) await assert.rejects(dispatch(api, 'setLlm', { provider: p }, 'ui'), /unknown provider/);
  await dispatch(api, 'setSecret', { name: 'serper', value: '   \n' }, 'ui');
  assert.equal(store.has('serper'), false);
});

test('sendNow without a mailbox says so instead of "started"', async () => {
  fresh();
  const api = createApi({ secrets: { has: () => false, get: () => null, set() {}, del() {} } });
  await assert.rejects(dispatch(api, 'sendNow', {}, 'ui'), /mailbox not set up/);
});
