// Tracking: stages, the student's interview/refusal marks, follow-ups stopping, home events.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setDataDir, writeJson, dir } from '../../engine/store.mjs';
import * as T from '../../engine/track.mjs';
import * as C from '../../engine/outreach/campaign.mjs';
import * as gates from '../../engine/gates.mjs';
import { createApi, dispatch } from '../../engine/api.mjs';

setDataDir(fs.mkdtempSync(path.join(os.tmpdir(), 'tach-track-')));
const now = new Date(); // events() looks at the last 7 days: a fixed date fails a week later
const at = (d) => new Date(now.getTime() - d * 864e5).toISOString();
const row = (id, extra) => ({ id, kind: 'rh', company: 'Co ' + id, domain: id + '.ma', region: 'MA', email: `rh@${id}.ma`, emailStatus: 'verified', subject: 's', text: 't', problems: [], ...extra });
writeJson('outreach/contacts.json', [
  row('a', { status: 'replied', sentAt: at(3), repliedAt: at(1), reply: { from: 'rh@a.ma', subject: 'Re: s', snippet: 'Appelez-moi' } }),
  row('b', { status: 'sent', sentAt: at(2), followupDue: '2026-12-14' }),
  row('c', { status: 'bounced', sentAt: at(2) }),
  row('d', { status: 'followed_up', sentAt: at(9), followupAt: at(2) }),
  row('e', { status: 'ready' }),
]);

test('only what was sent is tracked, newest activity first, with a stage each', () => {
  const r = T.rows();
  assert.equal(r.length, 4);
  assert.equal(r[0].id, 'a');
  assert.deepEqual(Object.fromEntries(r.map((x) => [x.id, x.stage])), { a: 'reply', b: 'sent', c: 'bounced', d: 'follow' });
  assert.deepEqual(T.counts(), { all: 4, reply: 1, sent: 2, interview: 0, refused: 0, bounced: 1 });
});

test('marking an interview wins over the inbox state, stops the follow-up, and can be undone', () => {
  assert.equal(T.markOutcome('b', 'interview', 'ui').stage, 'interview');
  const b = C.contacts().find((x) => x.id === 'b');
  assert.equal(b.followupDue, null, 'no follow-up after an interview');
  assert.equal(T.counts().interview, 1);
  assert.equal(T.markOutcome('b', null, 'ui').stage, 'sent');
  assert.throws(() => T.markOutcome('e', 'interview', 'ui'), /nothing was sent/);
  assert.throws(() => T.markOutcome('a', 'hired!', 'ui'), /outcome must be/);
});

test('home events: last 7 days only, replies and interviews first in time order', () => {
  T.markOutcome('a', 'interview', 'ui');
  const ev = T.events(new Date(Date.now() + 1000));
  const keys = ev.map((e) => e.key);
  assert.ok(keys.includes('ev.interview') && keys.includes('ev.reply') && keys.includes('ev.bounced') && keys.includes('ev.sent'));
  assert.ok(!T.events(new Date(now.getTime() + 60 * 864e5)).length, 'old activity drops out');
});

test('the API exposes tracking to the app and to Claude, with input checks', async () => {
  const api = createApi({ secrets: { has: () => false, get: () => null, set() {}, del() {} } });
  const r = await dispatch(api, 'track', {}, 'claude');
  assert.equal(r.rows.length, 4);
  await assert.rejects(dispatch(api, 'markOutcome', { id: '../x', outcome: 'interview' }, 'claude'), /bad ids/);
  assert.equal((await dispatch(api, 'markOutcome', { id: 'c', outcome: 'refused' }, 'claude')).stage, 'refused');
});

test('daily limits: saved one at a time, enforced by the gates, bad numbers refused', async () => {
  const api = createApi({ secrets: { has: () => false, get: () => null, set() {}, del() {} } });
  await dispatch(api, 'setLimits', { caps: { emails_per_day: 2 } }, 'ui');
  await dispatch(api, 'setLimits', { caps: { applications_per_day: 1 } }, 'ui');
  assert.deepEqual((await dispatch(api, 'status', {}, 'ui')).caps, { emails_per_day: 2, applications_per_day: 1, per_company_per_day: 4 });
  const monday = new Date(2026, 11, 7, 10);
  assert.equal(gates.check('email', { approved: true, sentToday: 1, now: monday }).ok, true);
  assert.deepEqual(gates.check('email', { approved: true, sentToday: 2, now: monday }).reasons, ['daily_cap']);
  assert.deepEqual(gates.check('application', { approved: true, sentToday: 1, now: monday }).reasons, ['daily_cap']);
  for (const bad of [-1, 1.5, 'x', 2001]) await assert.rejects(dispatch(api, 'setLimits', { caps: { emails_per_day: bad } }, 'ui'));
});
