// Node runner for workers (tests, CLI). The app passes an Electron utilityProcess runner with the same shape.
import { fork } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WORKERS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'workers');
export const workerPath = (name) => {
  if (!/^[a-z-]+$/.test(name)) throw new Error('bad worker name');
  return path.join(WORKERS, `${name}.mjs`);
};

export function runWorkerNode(name, payload, timeout = 20000) {
  return new Promise((resolve, reject) => {
    const child = fork(workerPath(name), [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot } });
    const t = setTimeout(() => { child.kill(); reject(new Error('took too long, stopped')); }, timeout);
    child.once('message', (m) => { clearTimeout(t); child.kill(); m.ok ? resolve(m.result) : reject(new Error(m.error)); });
    child.once('exit', (code) => { clearTimeout(t); reject(new Error(`worker exited (${code})`)); });
    child.send(payload);
  });
}
