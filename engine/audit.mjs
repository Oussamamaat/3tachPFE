// Append-only audit trail: every send, submit, override and limit change.
import fs from 'node:fs';
import { appendLine, dir } from './store.mjs';
import { redact } from './redact.mjs';

export function audit(actor, action, detail = {}) {
  const row = { at: new Date().toISOString(), actor, action, detail };
  appendLine('audit.log', redact(JSON.stringify(row)));
  return row;
}

export function readAudit(limit = 200) {
  try {
    const lines = fs.readFileSync(dir('audit.log'), 'utf8').trim().split('\n');
    return lines.slice(-limit).map((l) => JSON.parse(l));
  } catch { return []; }
}

// Plain log for troubleshooting, always redacted.
export function log(level, msg, extra) {
  const line = `${new Date().toISOString()} ${level} ${msg}${extra === undefined ? '' : ' ' + JSON.stringify(extra)}`;
  appendLine('logs/app.log', redact(line));
}
