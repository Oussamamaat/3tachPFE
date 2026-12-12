// Every text the screens ask for exists in French and in English, and the wizard never traps the student:
// each step has a way forward that does not need a successful test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../../ui/i18n.js', import.meta.url), 'utf8').replace(/export function[\s\S]*/, '').replace(/^let lang.*$/m, '');
const { fr, en } = await import('data:text/javascript,' + encodeURIComponent(src.replace(/^const (fr|en) =/gm, 'export const $1 =')));
const read = (f) => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8');
const views = fs.readdirSync(new URL('../../ui/views', import.meta.url)).map((f) => `views/${f}`);

test('FR and EN have exactly the same keys', () => {
  assert.deepEqual(Object.keys(fr).filter((k) => !(k in en)), []);
  assert.deepEqual(Object.keys(en).filter((k) => !(k in fr)), []);
});

test('every literal t(\'key\') used by a screen is defined', () => {
  const missing = [];
  for (const f of ['app.js', 'dom.js', ...views]) for (const m of read(f).matchAll(/\bt\('([a-zA-Z0-9_.]+)'/g)) if (!(m[1] in fr)) missing.push(`${f}: ${m[1]}`);
  assert.deepEqual(missing, []);
});

test('Réglages and the wizard rail have all their texts', () => {
  for (const k of ['cv', 'profile', 'mail', 'serper', 'qev', 'hunter', 'llm']) assert.ok(`rg.${k}` in fr && `rg.${k}.why` in fr, k);
  for (let i = 0; i < 6; i++) assert.ok(`wz.s${i}` in fr && `wz.s${i}` in en, `step ${i}`);
});

test('wizard: every step offers a way on without a passing test', () => {
  const w = read('views/wizard.js');
  for (const fn of ['stepCv', 'stepMail', 'stepKeys', 'stepLlm']) {
    const body = w.slice(w.indexOf(`function ${fn}`));
    assert.match(body.slice(0, body.search(/\n}\n/)), /skip:/, `${fn} has a skip`);
  }
  assert.ok(!/p\.confirmed\[k\]/.test(w), 'no per-line confirm buttons that can leave the next button disabled');
});
