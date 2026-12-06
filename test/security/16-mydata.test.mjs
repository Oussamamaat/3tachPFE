// Group 11: "Exporter mes données" gives the student their data without keys, tokens or cookies;
// "Supprimer mes données" leaves nothing of theirs on the computer (data, encrypted keys, Edge profile, Claude files).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setDataDir, writeJson, dir } from '../../engine/store.mjs';
import { exportData, wipeData, STUDENT_DATA } from '../../engine/mydata.mjs';
import { ROOT, tmp } from './helpers.mjs';

const CANARY = 'CANARYwipe0011aabbccddeeff';
const walk = (d) => fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])) : [];

// A data folder as the app leaves it after some use.
function fill(d) {
  setDataDir(d);
  writeJson('profile.json', { personal: { first_name: 'Sara', last_name: `Test ${CANARY}` } });
  writeJson('prefs.json', { onboarded: true, lang: 'fr', mailbox: { address: 'sara.test@gmail.com' } });
  writeJson('gates.json', { autopilot: false });
  writeJson('outreach/contacts.json', [{ id: 'a1', email: 'rh@ciments-co.ma', text: CANARY }]);
  writeJson('apply/ledger.json', [{ id: 'rk:1' }]);
  fs.mkdirSync(dir('cv'), { recursive: true }); fs.writeFileSync(dir('cv/original.pdf'), `%PDF-1.4 ${CANARY}`);
  fs.mkdirSync(dir('logs'), { recursive: true }); fs.writeFileSync(dir('logs/app.log'), 'started\n');
  fs.writeFileSync(dir('audit.log'), '{"actor":"ui"}\n');
  writeJson('secrets.enc.json', { mail_password: Buffer.from(CANARY).toString('base64') });
  writeJson('helper.json', { url: 'http://127.0.0.1:1', token: CANARY });
  fs.mkdirSync(dir('edge/Default'), { recursive: true }); fs.writeFileSync(dir('edge/Default/Cookies'), CANARY);
  fs.mkdirSync(dir('.claude'), { recursive: true }); writeJson('.claude/settings.json', {}); fs.writeFileSync(dir('CLAUDE.md'), '#'); writeJson('.mcp.json', {});
}

test('export: a zip with the student data only — no keys, no Claude token, no Edge cookies', () => {
  const d = tmp('export'); fill(d);
  const zip = exportData(path.join(tmp('export-out'), 'export.zip'));
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  const names = spawnSync(tar, ['-tf', zip], { encoding: 'utf8' }).stdout.split(/\r?\n/).filter(Boolean).map((n) => n.replace(/\\/g, '/'));
  for (const n of ['profile.json', 'prefs.json', 'cv/original.pdf', 'outreach/contacts.json', 'apply/ledger.json', 'audit.log']) assert.ok(names.includes(n), `${n} exported`);
  assert.deepEqual(names.filter((n) => /secrets|helper\.json|^edge|\.claude|\.mcp|CLAUDE/i.test(n)), []);
  assert.ok(names.every((n) => STUDENT_DATA.includes(n.split('/')[0])), 'only listed student data');
});

test('wipe: the data folder is left empty', () => {
  const d = tmp('wipe'); fill(d);
  assert.deepEqual(wipeData(), []);
  assert.deepEqual(fs.readdirSync(d), []);
});

test('the app\'s delete button path: Edge and helper closed, folder erased, nothing of the student left', () => {
  const base = tmp('delete-e2e');
  const d = path.join(base, 'data'); fill(d);
  const evalFile = path.join(base, 'delete.js');
  fs.writeFileSync(evalFile, "window.tach.call('helper', { on: true }).then(() => window.tach.call('deleteData'))");
  const electron = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  const r = spawnSync(electron, ['.'], { cwd: ROOT, timeout: 60000,
    env: { ...process.env, TACH_TEST: '1', TACH_DATA_DIR: d, TACH_SHOT: path.join(base, 'shot.png'), TACH_EVAL: evalFile, ELECTRON_ENABLE_LOGGING: '' } });
  assert.notEqual(r.error?.code, 'ETIMEDOUT', 'the app quit after deleting');
  assert.ok(!fs.existsSync(path.join(base, 'shot.png')), 'deleteData ended the app before the screenshot');
  const left = fs.existsSync(d) ? fs.readdirSync(d) : [];
  // Chromium may write its own Local State on exit; nothing of the student's may remain.
  for (const n of [...STUDENT_DATA, 'secrets.enc.json', 'helper.json', 'edge', '.claude', '.mcp.json', 'CLAUDE.md']) assert.ok(!left.includes(n), `${n} left behind`);
  assert.deepEqual(walk(d).filter((f) => fs.readFileSync(f).toString('latin1').includes(CANARY)), []);
});
