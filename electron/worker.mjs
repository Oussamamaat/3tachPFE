// Electron runner for engine workers: utilityProcess (works with the RunAsNode fuse off), minimal env, hard timeout.
import { utilityProcess } from 'electron';
import { workerPath } from '../engine/worker-run.mjs';

export function runWorkerElectron(name, payload, timeout = 20000) {
  return new Promise((resolve, reject) => {
    const child = utilityProcess.fork(workerPath(name), [], {
      stdio: 'ignore', serviceName: `3tachPFE ${name}`,
      env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH },
    });
    let done = false;
    const finish = (fn, v) => { if (done) return; done = true; clearTimeout(t); child.kill(); fn(v); };
    const t = setTimeout(() => finish(reject, new Error('took too long, stopped')), timeout);
    child.once('message', (m) => (m.ok ? finish(resolve, m.result) : finish(reject, new Error(m.error))));
    child.once('exit', (code) => finish(reject, new Error(`worker exited (${code})`)));
    child.once('spawn', () => child.postMessage(payload));
  });
}
