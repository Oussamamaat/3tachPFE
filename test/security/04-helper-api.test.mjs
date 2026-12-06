// Group 4: the Claude-helper HTTP API.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { setDataDir, readJson, dir } from '../../engine/store.mjs';
import { createApi } from '../../engine/api.mjs';
import { startHelper } from '../../server/helper.mjs';
import { tmp } from './helpers.mjs';

let h, info;
const secretsSet = {};
const api = createApi({ secrets: { has: (n) => n in secretsSet, set: (n, v) => { secretsSet[n] = v; }, del: (n) => delete secretsSet[n] } });

before(async () => { setDataDir(tmp('helper')); h = await startHelper(api); info = readJson('helper.json'); });
after(async () => { await h?.close(); });

function req({ method = 'POST', pathName = '/api/status', headers = {}, body = '{}', host = '127.0.0.1' } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host, port: h.port, method, path: pathName, headers: { host: `127.0.0.1:${h.port}`, 'content-type': 'application/json', ...headers } }, (res) => {
      let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    r.on('error', reject); r.end(body);
  });
}
const auth = () => ({ authorization: `Bearer ${info.token}` });

test('token file holds a 256-bit token', () => { assert.match(info.token, /^[0-9a-f]{64}$/); });
test('valid call works', async () => { const r = await req({ headers: auth() }); assert.equal(r.status, 200); assert.ok(JSON.parse(r.body).result); });
test('no token → 401', async () => { assert.equal((await req()).status, 401); });
test('wrong token (same length) → 401', async () => { assert.equal((await req({ headers: { authorization: `Bearer ${'0'.repeat(64)}` } })).status, 401); });
test('wrong Host (DNS rebinding) → 403', async () => { assert.equal((await req({ headers: { ...auth(), host: 'evil.com' } })).status, 403); });
test('any Origin (browser page) → 403', async () => { assert.equal((await req({ headers: { ...auth(), origin: 'http://127.0.0.1' } })).status, 403); });
test('GET → 405', async () => { assert.equal((await req({ method: 'GET', headers: auth() })).status, 405); });
test('unknown or traversal routes are refused', async () => {
  for (const p of ['/api/../etc', '/api/status/x', '/api/a%2fb', '/']) {
    const r = await req({ pathName: p, headers: auth() }).catch(() => ({ status: 'reset' }));
    assert.ok(r.status === 404 || r.status === 'reset', `${p} → ${r.status}`);
  }
});
test('no CORS headers are ever sent', async () => {
  const r = await new Promise((res) => http.request({ host: '127.0.0.1', port: h.port, method: 'OPTIONS', path: '/api/status', headers: { host: `127.0.0.1:${h.port}`, origin: 'https://evil.com' } }, res).end());
  assert.equal(r.headers['access-control-allow-origin'], undefined);
});
test('Claude cannot set secrets (UI only)', async () => {
  const r = await req({ pathName: '/api/setSecret', headers: auth(), body: JSON.stringify({ name: 'llm', value: 'x'.repeat(20) }) });
  assert.equal(r.status, 400); assert.equal(secretsSet.llm, undefined);
});
test('status never returns secret values, only presence', async () => {
  secretsSet.serper = 'SUPERSECRETVALUE123';
  const r = await req({ headers: auth() });
  assert.ok(!r.body.includes('SUPERSECRETVALUE123'));
  assert.equal(JSON.parse(r.body).result.secrets.serper, true);
});
test('oversized body is dropped', async () => {
  const r = await req({ headers: auth(), body: 'x'.repeat(2 << 20) }).catch(() => ({ status: 'reset' }));
  assert.notEqual(r.status, 200);
});
test('listens on loopback only (not on LAN addresses)', async () => {
  const lan = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal);
  if (!lan) return;
  await assert.rejects(req({ host: lan.address, headers: auth() }));
});
test('closing the helper removes the token file and the port', async () => {
  const h2 = await startHelper(api, { tokenFile: 'helper2.json' });
  const port = h2.port; await h2.close();
  assert.equal(fs.existsSync(dir('helper2.json')), false);
  await assert.rejects(new Promise((res, rej) => http.request({ host: '127.0.0.1', port, method: 'POST', path: '/' }, res).on('error', rej).end()));
});
