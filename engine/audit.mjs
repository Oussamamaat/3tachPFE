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
  let raw; try { raw = fs.readFileSync(dir('audit.log'), 'utf8'); } catch { return []; }
  const rows = [];
  for (const l of raw.trim().split('\n').slice(-limit)) { try { rows.push(JSON.parse(l)); } catch { /* half-written line */ } }
  return rows;
}

// Plain log for troubleshooting, always redacted.
export function log(level, msg, extra) {
  const line = `${new Date().toISOString()} ${level} ${msg}${extra === undefined ? '' : ' ' + JSON.stringify(extra)}`;
  appendLine('logs/app.log', redact(line));
}
