// "Exporter mes données" and "Supprimer mes données" (law 09-08: the student can see and erase everything the app keeps).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { dir, getDataDir } from './store.mjs';

// What the app keeps about the student, readable. Never exported: secrets.enc.json (keys, mailbox password),
// helper.json (Claude token), edge/ (job-site cookies), Chromium's caches.
export const STUDENT_DATA = ['profile.json', 'prefs.json', 'gates.json', 'audit.log', 'cv', 'outreach', 'apply', 'logs'];

/** Zip of the student's data, with Windows' own tar (no dependency). Returns the zip path. */
export function exportData(outFile) {
  const items = STUDENT_DATA.filter((n) => fs.existsSync(dir(n)));
  if (!items.length) throw new Error('nothing to export yet');
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  const r = spawnSync(tar, ['-a', '-c', '-f', outFile, '-C', getDataDir(), ...items], { windowsHide: true, timeout: 120000 });
  if (r.status !== 0) throw new Error(`export failed: ${String(r.stderr || r.error?.message || '').slice(0, 200)}`);
  return outFile;
}

/**
 * Erase everything in the data folder: student data, encrypted keys, Edge profile, Claude files, caches.
 * The caller first closes Edge and the Claude helper. Returns what could not be removed (files Chromium still holds).
 */
export function wipeData() {
  const root = getDataDir();
  const left = [];
  for (const e of fs.readdirSync(root)) {
    try { fs.rmSync(path.join(root, e), { recursive: true, force: true, maxRetries: 3 }); } catch { left.push(e); }
  }
  return left;
}
