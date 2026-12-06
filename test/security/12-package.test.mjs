// Packaged binary + supply chain (groups 1 and 12). Skips the binary checks until `npm run dist` has run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { ROOT } from './helpers.mjs';

const require = createRequire(import.meta.url);
const exe = path.join(ROOT, 'dist', 'win-unpacked', '3tachPFE.exe');
const asarFile = path.join(ROOT, 'dist', 'win-unpacked', 'resources', 'app.asar');
const built = fs.existsSync(exe);

test('fuses are flipped in the packaged exe', { skip: !built && 'run npm run dist first' }, async () => {
  const { getCurrentFuseWire, FuseV1Options, FuseState } = require('@electron/fuses');
  const w = await getCurrentFuseWire(exe);
  assert.equal(w[FuseV1Options.RunAsNode], FuseState.DISABLE, 'RunAsNode');
  assert.equal(w[FuseV1Options.EnableNodeCliInspectArguments], FuseState.DISABLE, 'inspect');
  assert.equal(w[FuseV1Options.EnableNodeOptionsEnvironmentVariable], FuseState.DISABLE, 'NODE_OPTIONS');
  assert.equal(w[FuseV1Options.OnlyLoadAppFromAsar], FuseState.ENABLE, 'asar only');
  assert.equal(w[FuseV1Options.EnableEmbeddedAsarIntegrityValidation], FuseState.ENABLE, 'asar integrity');
  assert.equal(w[FuseV1Options.EnableCookieEncryption], FuseState.ENABLE, 'cookie encryption');
});

test('no test, probe, tool or secret files inside the app archive', { skip: !built && 'run npm run dist first' }, () => {
  const asar = require('@electron/asar');
  const files = asar.listPackage(asarFile).map((f) => f.replaceAll('\\', '/'));
  for (const bad of ['/electron/probe.mjs', '/test/', '/tools/', '/dist/', '/.env', '/secrets.enc.json', '/helper.json']) {
    assert.ok(!files.some((f) => f.startsWith(bad) || f === bad), `${bad} shipped`);
  }
  assert.ok(!files.some((f) => /\.(test\.mjs|env)$|secrets\.enc\.json$/.test(f)), 'test/secret file shipped');
  assert.ok(files.includes('/electron/main.mjs'));
});

test('lockfile committed and no high/critical advisories in runtime deps', () => {
  assert.ok(fs.existsSync(path.join(ROOT, 'package-lock.json')));
  let out;
  try { out = execSync('npm audit --omit=dev --json', { cwd: ROOT, encoding: 'utf8', timeout: 60000 }); }
  catch (e) { out = e.stdout; }
  if (!out) return; // offline: CI runs it online
  const v = JSON.parse(out).metadata?.vulnerabilities ?? {};
  assert.equal((v.high ?? 0) + (v.critical ?? 0), 0, JSON.stringify(v));
});

test('Electron is a current major (>= 40)', () => {
  const v = require(path.join(ROOT, 'node_modules', 'electron', 'package.json')).version;
  assert.ok(Number(v.split('.')[0]) >= 40, v);
});

test('dev-only hooks are gated on !app.isPackaged', () => {
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.mjs'), 'utf8');
  for (const hook of ['TACH_PROBE', 'TACH_SHOT']) {
    const line = main.split('\n').find((l) => l.includes(`process.env.${hook}`) && l.includes('if ('));
    assert.ok(line && line.includes('!app.isPackaged'), hook);
  }
});
