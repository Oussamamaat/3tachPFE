// Student data lives in DATA_DIR (%APPDATA%\3tachPFE in the app). Atomic JSON writes.
import fs from 'node:fs';
import path from 'node:path';

let dataDir = process.env.DATA_DIR || null;

export function setDataDir(d) { dataDir = path.resolve(d); fs.mkdirSync(dataDir, { recursive: true }); }
export function getDataDir() { return dataDir && path.resolve(dataDir); }
export function dir(...parts) {
  if (!dataDir) throw new Error('DATA_DIR not set');
  const root = path.resolve(dataDir);
  const p = path.resolve(root, ...parts);
  // Never let a name escape the data dir.
  if (p !== root && !p.startsWith(root + path.sep)) throw new Error('path outside data dir');
  return p;
}

export function readJson(name, fallback) {
  try { return JSON.parse(fs.readFileSync(dir(name), 'utf8')); } catch { return fallback; }
}

export function writeJson(name, value) {
  const p = dir(name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, p);
}

export function appendLine(name, line) {
  const p = dir(name);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.appendFileSync(p, line.endsWith('\n') ? line : line + '\n');
}
