import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `tach-${p}-`));

// Launch the real app with the probe; returns the probe's JSON.
export function runElectronProbe() {
  const dir = tmp('probe');
  const out = path.join(dir, 'probe.json');
  const electron = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
  spawnSync(electron, ['.'], {
    cwd: ROOT, timeout: 60000,
    env: { ...process.env, TACH_TEST: '1', TACH_PROBE: out, TACH_DATA_DIR: path.join(dir, 'data'), ELECTRON_ENABLE_LOGGING: '' },
  });
  return JSON.parse(fs.readFileSync(out, 'utf8'));
}
