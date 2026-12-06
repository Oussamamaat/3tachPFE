// Groups 1–3: window config, navigation, renderer isolation — checked in the real app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runElectronProbe } from './helpers.mjs';

const p = runElectronProbe();
const r = p.renderer;

test('probe ran', () => { assert.ok(r, p.error); });

test('1. webPreferences are hardened', () => {
  assert.deepEqual(p.main.webPreferences, { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, webviewTag: false });
});

test('1. every app:// response carries the strict CSP', () => {
  assert.match(r.csp, /default-src 'none'/);
  assert.match(r.csp, /script-src 'self'(;|$)/);
  assert.doesNotMatch(r.csp, /unsafe-inline|unsafe-eval|\*/);
});

test('1. inline scripts cannot run', () => { assert.equal(r.inlineScript, 'blocked'); });

test('2. window.open is denied', () => { assert.equal(r.windowOpen, 'blocked'); });
test('2. navigating away is refused', () => { assert.match(p.main.urlAfterNavigate, /^app:\/\/ui\//); });
test('2. openExternal refuses unknown hosts, file: and javascript:', () => {
  assert.equal(r.ext1, false); assert.equal(r.ext2, false); assert.equal(r.ext3, false);
});
test('2. renderer cannot reach the internet itself', () => { assert.equal(r.fetchExternal, 'blocked'); });
test('2. app:// path traversal is refused', () => {
  assert.notEqual(r.traversal, 200); assert.notEqual(r.traversal2, 200);
});

test('3. no Node in the renderer', () => {
  for (const k of ['require', 'process', 'module', 'ipcRenderer', 'electron']) assert.equal(r[k], 'undefined', k);
});
test('3. bridge exposes exactly three frozen functions', () => {
  assert.deepEqual(r.bridgeKeys, ['call', 'notify', 'openExternal']);
  assert.equal(r.bridgeFrozen, true);
});
test('3. unknown and prototype method names are rejected', () => {
  assert.equal(r.unknownMethod, 'rejected'); assert.equal(r.protoMethod, 'rejected'); assert.equal(r.ctorMethod, 'rejected');
});
