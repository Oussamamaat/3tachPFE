import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// Electron 45+ fetches its binary on first require (no install script): this downloads it if missing (CI).
export const ELECTRON = createRequire(import.meta.url)('electron');
export const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `tach-${p}-`));

// Launch the real app with the probe; returns the probe's JSON.
export function runElectronProbe() {
  const dir = tmp('probe');
  const out = path.join(dir, 'probe.json');
  const electron = ELECTRON;
  spawnSync(electron, ['.'], {
    cwd: ROOT, timeout: 60000,
    env: { ...process.env, TACH_TEST: '1', TACH_PROBE: out, TACH_DATA_DIR: path.join(dir, 'data'), ELECTRON_ENABLE_LOGGING: '' },
  });
  return JSON.parse(fs.readFileSync(out, 'utf8'));
}
