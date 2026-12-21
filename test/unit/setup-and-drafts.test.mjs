// A student with no key, a changed CV, one person per company, the student's own files. No network: every request fails.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setDataDir, writeJson } from '../../engine/store.mjs';
import * as C from '../../engine/outreach/campaign.mjs';
import { importFile, decodeText } from '../../engine/outreach/import.mjs';
import * as T from '../../engine/track.mjs';

setDataDir(fs.mkdtempSync(path.join(os.tmpdir(), 'tach-setup-')));
const realFetch = globalThis.fetch;
globalThis.fetch = async () => { throw new Error('fetch failed'); };
after(() => { globalThis.fetch = realFetch; });

const student = (first) => ({ personal: { first_name: first, last_name: 'Testeur', email: 'eleve@example.com', phone: '+212600000000' }, school: { name: 'ENSMR' }, course: 'Génie Énergétique', wish: 'énergies renouvelables',
  targeting: { titles: ['ingénieur énergie'], sectors: ['énergie', 'électricité'], keywords: ['photovoltaïque'] }, regions: ['MA'], pfe: { from: '2027-02', to: '2027-07' }, featured_project: '', experience: [], skills: [] });
const row = (id, company, over = {}) => ({ id, status: 'ready', kind: 'rh', company, domain: `${company}.example`, email: `${id}@${company}.example`, emailStatus: 'verified', region: 'MA', name: '', subject: 's', text: 't', problems: [], created: 'x', ...over });

test('no key, or a refused one: the published company addresses are still added and drafted', async () => {
  writeJson('outreach/contacts.json', []);
  const r = await C.discover({ profile: student('Yasmine'), keys: { serper: 'refused-key' }, crawl: 0 });
  assert.ok(r.searchError, 'the reason is reported');
  assert.ok(r.added > 5, 'companies known to the app are added all the same');
  assert.ok((await C.draftAll({ profile: student('Yasmine'), limit: 5 })).drafted === 5);
});

test('another CV: the old drafts are flagged and written again for the new student; sent ones stay', async () => {
  const drafts = C.contacts().filter((r) => r.status === 'ready');
  C.update(drafts[0].id, { status: 'approved' });
  C.update(drafts[1].id, { status: 'sent', sentAt: new Date().toISOString() });
  const next = student('Karim');
  assert.ok(!C.isStale(C.contacts().find((r) => r.id === drafts[2].id), student('Yasmine')));
  assert.equal(C.contacts().filter((r) => C.isStale(r, next)).length, 4);
  assert.deepEqual(await C.rewriteStale({ profile: next }), { rewritten: 4 });
  const after = C.contacts();
  assert.equal(after.find((r) => r.id === drafts[0].id).status, 'ready', 'an approval was for the old text');
  assert.match(after.find((r) => r.id === drafts[2].id).text, /Karim Testeur/);
  assert.match(after.find((r) => r.id === drafts[1].id).text, /Yasmine Testeur/);
});

test('a text the student wrote stays when only the profile details change', () => {
  const id = C.contacts().find((r) => r.status === 'ready').id, p = student('Karim');
  C.editDraft(id, { subject: 'Mon objet', text: C.contacts().find((r) => r.id === id).text + '\nAjout.' }, p);
  assert.equal(C.isStale(C.contacts().find((r) => r.id === id), { ...p, course: 'Génie Électrique' }), false);
});

test('one person per company first; colleagues wait ten days, and stop once someone answered', () => {
  const at = (d) => new Date(Date.now() - d * 864e5).toISOString();
  const rows = [row('a1', 'alpha'), row('a2', 'alpha', { kind: 'alumni', name: 'A B' }), row('a3', 'alpha', { pick: true }),
    row('b1', 'beta', { status: 'sent', sentAt: at(3) }), row('b2', 'beta'), row('c1', 'gamma', { status: 'sent', sentAt: at(12) }), row('c2', 'gamma'),
    row('d1', 'delta', { status: 'replied', sentAt: at(20) }), row('d2', 'delta'), row('e1', 'eps', { emailStatus: 'guessed' })];
  assert.deepEqual([...C.firsts(rows)].sort(), ['a2', 'c2']);
  writeJson('outreach/contacts.json', rows);
  assert.deepEqual(C.waiting().ready.map((r) => r.id), ['a2', 'a3', 'c2'], 'the student\'s own tick counts too');
});

test('a list saved by French Excel is read: Windows letters, semicolons, Prénom and Nom apart', () => {
  writeJson('outreach/contacts.json', []);
  const bytes = Buffer.from('Prénom;Nom;Société;Adresse e-mail\r\nHélène;Bénali;Société Énergie;h.benali@energie.example\r\n', 'latin1');
  const r = importFile({ name: 'liste.csv', text: decodeText(bytes) }, student('Karim'));
  assert.equal(r.people, 1);
  const c = C.contacts()[0];
  assert.match(c.name, /Hélène Bénali/i);
  assert.equal(c.company, 'Société Énergie');
  assert.equal(decodeText(Buffer.from('é', 'utf8')), 'é');
});

test('a reply the student answered is handled: no longer waiting, no reminder', () => {
  writeJson('outreach/contacts.json', [row('r1', 'rho', { status: 'replied', sentAt: new Date().toISOString(), repliedAt: new Date().toISOString(), reply: { from: 'x@rho.example', subject: 'Re', snippet: 'Bonjour' } })]);
  assert.equal(T.markOutcome('r1', 'handled', 'ui').stage, 'handled');
  assert.equal(T.rows()[0].reply.snippet, 'Bonjour');
  assert.equal(T.rows().filter((r) => r.stage === 'reply').length, 0);
});
