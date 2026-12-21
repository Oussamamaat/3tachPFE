// Sending when things go wrong: offline, wrong password, lost line, changes made during a run, reminders, "stop" replies, false claims.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { Readable } from 'node:stream';
import { setDataDir, writeJson, readJson, dir } from '../../engine/store.mjs';
import { template, lint, claimsWorkAt } from '../../engine/outreach/compose.mjs';
import * as C from '../../engine/outreach/campaign.mjs';
import * as gates from '../../engine/gates.mjs';
import { send, sendFault, ownWords } from '../../engine/mail.mjs';
import { rows as tracked } from '../../engine/track.mjs';
import { createApi, dispatch } from '../../engine/api.mjs';

setDataDir(fs.mkdtempSync(path.join(os.tmpdir(), 'tach-send-')));
fs.mkdirSync(dir('cv')); fs.writeFileSync(dir('cv/original.pdf'), '%PDF-1.4');
const profile = { personal: { first_name: 'Yasmine', last_name: 'El Fassi', email: 'y@example.com', phone: '' }, course: 'Génie des Procédés', wish: 'procédés', pfe: {}, regions: ['MA'],
  targeting: { keywords: ['recherche CVC'], titles: [], sectors: [] }, cv: { type: 'pdf', file: 'cv/original.pdf' },
  featured_project: 'Stage PFA – Étude d’une unité de flottation', experience: [{ title: 'Stage PFA – Étude d’une unité de flottation', org: 'NOVEC (Groupe CDG), Rabat' }] };
const MON = () => new Date(2026, 11, 7, 10);
const mk = (n, x = {}) => { const c = { id: `c${n}`, kind: 'inbox', name: '', company: `Société ${n}x`, domain: `co${n}.ma`, region: 'MA', email: `rh@co${n}.ma`, emailStatus: 'published' }; return { ...c, ...template(profile, c), problems: [], status: 'approved', ...x }; };
const sent = [];
const ok = async (_a, m) => { sent.push(m); return { messageId: `<${sent.length}@x>` }; };
const run = (o = {}) => C.sendDue({ account: { user: 'me@x.ma' }, profile, now: MON, sleep: async () => {}, sendFn: ok, ...o });
const st = () => Object.fromEntries(C.contacts().map((r) => [r.id, r.status]));
const err = (code, x = {}) => Object.assign(new Error(code), { code, ...x });
beforeEach(() => { sent.length = 0; for (const f of ['outreach', 'gates.json']) fs.rmSync(dir(f), { recursive: true, force: true }); });

test('no internet, a wrong password or a Gmail limit stops the run and blames no contact', async () => {
  for (const e of [err('EDNS'), err('ECONNECTION'), err('EAUTH', { responseCode: 535 }), err('EENVELOPE', { responseCode: 550, response: '550 5.4.5 Daily user sending limit exceeded' })]) {
    writeJson('outreach/contacts.json', [mk(1), mk(2)]);
    for (let i = 0; i < 3; i++) assert.ok((await run({ sendFn: async () => { throw e; } })).stopped);
    assert.deepEqual(st(), { c1: 'approved', c2: 'approved' }, e.code);
  }
  assert.equal((await run()).sent, 2, 'back online, everyone is still there');
});

test('a refused address fails alone, even when its name looks like an error word; a test changes nobody', async () => {
  writeJson('outreach/contacts.json', [mk(1, { email: 'auth@corporate.ma' }), mk(2)]);
  const e = err('EENVELOPE', { responseCode: 550, response: '550 5.1.1 auth@corporate.ma unknown 42146d' });
  const flaky = async (a, m) => { if (m.to === 'auth@corporate.ma') throw e; return ok(a, m); };
  await run({ sendFn: flaky }); await run({ sendFn: flaky });
  assert.deepEqual(st(), { c1: 'failed', c2: 'sent' });
  writeJson('outreach/contacts.json', [mk(3)]);
  await run({ redirectTo: 'me@x.ma', sendFn: async () => { throw e; } }); await run({ redirectTo: 'me@x.ma', sendFn: async () => { throw e; } });
  assert.equal(C.contacts()[0].tries, undefined);
});

test('a line lost while the email was leaving is never sent twice', async () => {
  writeJson('outreach/contacts.json', [mk(1), mk(2)]);
  await run({ sendFn: async () => { throw err('ETIMEDOUT', { maybeSent: true }); } });
  assert.deepEqual(st(), { c1: 'sent', c2: 'approved' });
  await run();
  assert.deepEqual(sent.map((m) => m.to), ['rh@co2.ma']);
});

test('against a real mail server: lost after the text = may have left, refused before = not', async () => {
  const serve = async (onLine, fn) => {
    const srv = net.createServer((s) => { s.on('error', () => {}); s.write('220 x\r\n'); let data = false, buf = ''; s.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\r\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 2);
      if (data) { if (l === '.') s.destroy(); continue; } const r = onLine(l); if (r === '354') data = true; if (r === null) return s.destroy(); s.write(`${r} ok\r\n`); } }); });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try { await fn(nodemailer.createTransport({ host: '127.0.0.1', port: srv.address().port, secure: false, ignoreTLS: true })); } finally { srv.close(); }
  };
  const msg = { to: 'a@b.ma', subject: 's', text: 't' };
  await serve((l) => (/^DATA/.test(l) ? '354' : '250'), async (t) => { await assert.rejects(send({ user: 'me@x.ma' }, msg, t), (e) => sendFault(e) === 'uncertain'); });
  await serve((l) => (/^EHLO|^HELO/.test(l) ? null : '250'), async (t) => { await assert.rejects(send({ user: 'me@x.ma' }, msg, t), (e) => sendFault(e) === 'offline'); });
  await serve((l) => (/^RCPT/.test(l) ? '550' : '250'), async (t) => { await assert.rejects(send({ user: 'me@x.ma' }, msg, t), (e) => sendFault(e) === 'contact'); });
});

test('changes made while a batch is leaving count at once: exclusion, edit, pause', async () => {
  writeJson('outreach/contacts.json', [1, 2, 3, 4, 5].map((n) => mk(n)));
  const during = async (a, m) => {
    if (m.to === 'rh@co1.ma') { C.exclude({ contact: 'c2' }, 'ui'); C.exclude({ domain: 'co3.ma' }, 'ui'); C.editDraft('c4', { subject: 'Nouveau Société 4x', text: C.contacts()[3].text }, profile); }
    if (m.to === 'rh@co4.ma') gates.saveSettings({ paused: true }, 'ui');
    return ok(a, m);
  };
  const r = await run({ sendFn: during });
  assert.deepEqual(sent.map((m) => m.to), ['rh@co1.ma', 'rh@co4.ma']);
  assert.equal(sent[1].subject, 'Nouveau Société 4x');
  assert.deepEqual(r.stopped, ['paused']);
  assert.deepEqual(st(), { c1: 'sent', c2: 'excluded', c3: 'excluded', c4: 'sent', c5: 'approved' });
  gates.overrideGate({ kinds: ['paused'], reason: 'x', batch: 'b' }, 'claude');
  assert.equal((await run({ batch: 'b' })).sent, 0, 'nobody lifts the pause but the student');
});

test('an exclusion made while drafts are written is kept', async () => {
  writeJson('outreach/contacts.json', [1, 2].map((n) => mk(n, { status: 'new', subject: undefined, text: undefined })));
  const p = C.draftAll({ profile }); // the first draft is being written
  C.exclude({ contact: 'c1' }, 'ui'); C.exclude({ domain: 'co2.ma' }, 'ui');
  await p;
  assert.deepEqual(st(), { c1: 'excluded', c2: 'excluded' });
});

test('reminders: due alone is enough, none without reading the inbox, none once the company answered', async () => {
  const old = { status: 'sent', sentAt: '2026-12-01T10:00:00Z', followupDue: '2026-12-05', messageId: '<a@x>' };
  writeJson('outreach/contacts.json', [mk(1, old), mk(2, { ...old, domain: 'same.ma' }), mk(3, { status: 'replied', sentAt: old.sentAt, domain: 'same.ma' })]);
  assert.deepEqual(C.waiting(MON()).followups.map((r) => r.id), ['c1']);
  assert.equal(tracked().find((r) => r.id === 'c2').note, null, 'tracking promises nothing that will not leave');
  assert.deepEqual((await run({ inboxRead: false })).stopped, ['inbox_unread']);
  assert.equal(sent.length, 0);
  assert.equal((await run()).followups, 1);
});

test('an unticked draft never leaves on its own, and ticking is remembered', async () => {
  gates.saveSettings({ autopilot: true, approvals_done: 5 }, 'ui');
  writeJson('outreach/contacts.json', [mk(1, { status: 'ready' }), mk(2, { status: 'ready' }), mk(3, { status: 'ready', text: '' })]);
  C.pick(['c1'], false, 'ui');
  await run();
  assert.deepEqual(sent.map((m) => m.to), ['rh@co2.ma'], 'nor does an empty one');
});

test('ticking one person back brings back that person only', () => {
  writeJson('outreach/contacts.json', [mk(1), mk(2), mk(3, { domain: 'co1.ma' })]);
  C.exclude({ contact: 'c2' }, 'ui'); C.exclude({ domain: 'co1.ma' }, 'ui');
  C.include({ contact: 'c1' }, 'ui');
  assert.deepEqual(st(), { c1: 'ready', c2: 'excluded', c3: 'excluded' });
  assert.equal(C.isExcluded(C.contacts()[0]), false, 'and it really can leave');
});

test('false claims, empty emails and another student’s drafts are caught, also at approval', () => {
  const c = { company: 'Casa froid s.a.r.l' };
  const says = (s) => claimsWorkAt(s, c.company);
  assert.ok(says("J'ai effectué mon stage PFA sur l'étude des installations CVC d’une villa R+2 chez Casa froid s.a.r.l. Je recherche un PFE."));
  assert.ok(!says('Auriez-vous un PFE ouvert chez Casa froid s.a.r.l ?'));
  assert.ok(!says('Fort de mon stage PFA, je souhaite mettre à profit mes compétences chez Casa froid s.a.r.l.'));
  const good = template(profile, { kind: 'inbox', region: 'MA', ...c });
  assert.deepEqual(lint(good, profile, c), []);
  assert.match(good.text, /déjà réalisé\s?: étude d’une unité de flottation, chez NOVEC\./);
  assert.match(good.text, /plus\s?: CVC\./);
  const novec = { company: 'NOVEC' };
  assert.deepEqual(lint({ ...good, text: `${good.text}\nJ'ai fait mon stage chez NOVEC.` }, profile, novec), [], 'true: the CV says so');
  assert.ok(lint({ subject: 'Casa froid s.a.r.l', text: '' }, profile, c).includes('text missing or too short'));
  assert.ok(lint(good, { ...profile, personal: { ...profile.personal, first_name: 'Omar' } }, c).includes('signed with another name'));
  writeJson('outreach/contacts.json', [mk(1, { status: 'ready', text: '' })]);
  assert.equal(C.approve(['c1'], 'ui', profile).approved, 0);
});

test('the inbox: encoded "stop", a delay notice, a late answer after a bounce, and approvals made meanwhile', async () => {
  const s = { status: 'sent', sentAt: '2026-12-01T10:00:00Z' };
  writeJson('outreach/contacts.json', [mk(1, { ...s, messageId: '<1@x>' }), mk(2, { ...s, messageId: '<2@x>' }), mk(3, { ...s, status: 'bounced', messageId: '<3@x>' }), mk(4, { ...s, messageId: '<4@x>' }), mk(5, { status: 'ready' })]);
  const own = '<blockquote>répondez simplement « stop »</blockquote>';
  const box = [
    { uid: 1, from: 'rh@co1.ma', subject: 'Re: PFE', type: 'text/html', body: `<p>Bonjour,</p><p>Merci de ne plus me contacter.</p>${own}` },
    { uid: 2, from: 'mailer-daemon@googlemail.com', subject: 'Delivery Status Notification (Delay)', failed: 'rh@co2.ma' },
    { uid: 3, from: 'rh@co3.ma', subject: 'Re: PFE', type: 'text/plain', body: 'Venez pour un entretien.' },
    { uid: 4, from: 'rh@co4.ma', subject: 'Re: PFE', type: 'text/html', body: `Bonjour, votre profil nous intéresse. ${own}` }];
  const imapFn = () => ({ on() {}, connect: async () => { C.approve(['c5'], 'ui', profile); }, list: async () => [{ path: 'INBOX' }], getMailboxLock: async () => ({ release() {} }), search: async () => box.map((m) => m.uid), logout: async () => {},
    async *fetch() { for (const m of box) yield { uid: m.uid, envelope: { from: [{ address: m.from }], subject: m.subject, date: new Date('2026-12-03') }, headers: Buffer.from(m.failed ? `X-Failed-Recipients: ${m.failed}\r\n` : '') }; },
    fetchOne: async (uid) => ({ bodyStructure: { type: box[uid - 1].type }, source: Buffer.from('') }), download: async (uid) => ({ content: Readable.from([Buffer.from(box[uid - 1].body)]) }) });
  await C.watch({}, { imapFn });
  assert.deepEqual(st(), { c1: 'optout', c2: 'sent', c3: 'replied', c4: 'replied', c5: 'approved' });
  assert.ok(C.lists().optout.includes('rh@co1.ma'));
  assert.equal(C.contacts()[3].reply.snippet.includes('stop'), false);
  assert.equal(ownWords('Oui.\n\nLe lun. 7 déc. 2026 à 10:00, Yasmine <y@example.com> a écrit :\n> stop'), 'Oui.');
});

test('the student is told why nothing leaves', async () => {
  writeJson('outreach/contacts.json', [mk(1)]);
  const at = (d, x = {}) => C.sendState({ now: d, ...x });
  assert.equal(at(MON()).reason, null);
  assert.deepEqual([at(new Date(2026, 11, 6, 10)).reason, new Date(at(new Date(2026, 11, 6, 10)).at).getDate()], ['outside_window', 7], 'Sunday: back on Monday');
  assert.equal(at(MON(), { mailbox: false }).reason, 'no_mailbox');
  gates.saveSettings({ caps: { emails_per_day: 0 } }, 'ui');
  assert.equal(new Date(at(MON()).at).getDate(), 8);
  gates.saveSettings({ caps: gates.DEFAULTS.caps }, 'ui');
  writeJson('outreach/last-send.json', { stopped: ['offline'] });
  assert.equal(at(MON()).reason, 'offline');
  writeJson('prefs.json', { onboarded: true, mailbox: { address: 'me@x.ma' } }); writeJson('profile.json', profile);
  const api = createApi({ secrets: { has: () => true, get: () => 'x', set() {}, del() {} } });
  await dispatch(api, 'setPaused', { on: true }, 'ui');
  assert.deepEqual([(await dispatch(api, 'sendNow', {}, 'ui')).started, (await dispatch(api, 'status', {}, 'ui')).sending.reason], [false, 'paused']);
  await assert.rejects(dispatch(api, 'setPaused', { on: false }, 'claude'), /only available in the app window/);
});
