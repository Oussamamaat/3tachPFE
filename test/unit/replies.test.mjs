// What a recruiter's words mean, and what follows for the rest of the company. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setDataDir, writeJson } from '../../engine/store.mjs';
import * as C from '../../engine/outreach/campaign.mjs';
import { ownWords } from '../../engine/mail.mjs';
import { inventedTool, lint, template } from '../../engine/outreach/compose.mjs';
import { publishedEmails } from '../../engine/outreach/find.mjs';

setDataDir(fs.mkdtempSync(path.join(os.tmpdir(), 'tach-replies-')));
const profile = { personal: { first_name: 'Yasmine', last_name: 'Testeur', email: 'y@example.com' }, course: 'Informatique', pfe: { from: '2027-02', to: '2027-07' }, skills: ['MATLAB', 'AutoCAD'],
  featured_project: 'Dimensionnement CVC', experience: [{ title: 'Dimensionnement CVC', org: 'Atlas', bullets: ['Plans sur AutoCAD'] }] };

test('stop, in the words people really use', () => {
  for (const x of ['STOP', 'Bonjour, stop', 'Ne m’écrivez plus', 'Désabonnez-moi', 'Arrêtez de m’envoyer des mails', 'Please unsubscribe me', 'Merci de ne plus me contacter.', 'Je ne souhaite plus recevoir vos messages', 'Do not contact me again',
    'Merci de me retirer de votre liste', 'Veuillez ne plus nous écrire à cette adresse', 'Supprimez mon adresse', 'Remove us from your list']) assert.ok(C.saysStop(x), x);
  for (const x of ['Votre profil nous intéresse, passez jeudi.', 'Stop by our office on Monday', 'Merci de ne pas nous écrire à cette adresse : envoyez votre CV à stages@x.ma', 'Nous n’avons pas de stage actuellement.',
    'Parfait !\nSi vous préférez ne plus recevoir de message de ma part,\nrépondez simplement « stop ».', 'We cannot stop thinking about your project']) assert.ok(!C.saysStop(x), x);
});

test('the quoted email under an answer is cut, whatever the mail program', () => {
  for (const q of ['*De :* Yasmine <y@example.com>\n*Envoyé :* lundi', 'Date : lundi\nDe : Yasmine\nObjet : PFE', 'Expéditeur : y@example.com', 'Le lun. 7 déc. 2026 à 10:00, Yasmine Testeur\n<y@example.com> a écrit :\ntexte']) assert.equal(ownWords(`D'accord.\n\n${q}`), "D'accord.", q);
});

test('after an answer or a stop, colleagues wait until the student approves them again', async () => {
  const row = (id, co, over = {}) => ({ id, company: co, domain: `${co}.ma`, email: `${id}@${co}.ma`, emailStatus: 'verified', kind: 'rh', region: 'MA', name: '', problems: [], pick: true, ...template(profile, { company: co, email: id, kind: 'rh', region: 'MA' }), status: 'ready', ...over });
  const day = (d) => new Date(Date.now() - d * 864e5).toISOString();
  writeJson('outreach/contacts.json', [row('a1', 'alpha', { status: 'optout', sentAt: day(12), repliedAt: day(11) }), row('a2', 'alpha'), row('a3', 'alpha', { status: 'sent', sentAt: day(9), followupDue: day(3).slice(0, 10) }),
    row('b1', 'beta', { status: 'replied', sentAt: day(3), repliedAt: day(2) }), row('b2', 'beta', { status: 'approved', approvedAt: day(4) }), row('b3', 'beta', { status: 'approved', approvedAt: day(1) }), row('c1', 'gamma')]);
  const w = C.waiting();
  assert.deepEqual([w.approved, w.ready, w.followups].map((l) => l.map((r) => r.id)), [['b3'], ['c1'], []]);
});

test('an approved email never leaves signed by the previous student', async () => {
  const sent = [];
  const other = { ...profile, personal: { ...profile.personal, first_name: 'Karim' } };
  writeJson('outreach/contacts.json', [{ id: 'x1', company: 'alpha', domain: 'alpha.ma', email: 'x1@alpha.ma', emailStatus: 'verified', region: 'MA', problems: [], ...template(profile, { company: 'alpha', email: 'x', kind: 'rh', region: 'MA' }), status: 'approved' }]);
  writeJson('cv/original.pdf', {});
  const r = await C.sendDue({ account: {}, profile: { ...other, cv: { type: 'pdf', file: 'cv/original.pdf' } }, sleep: async () => {}, now: () => new Date('2026-12-21T10:00:00'), sendFn: async (_a, m) => { sent.push(m); return { messageId: 'm' }; } });
  assert.equal(sent.length, 0);
  assert.deepEqual(r.skipped[0].reasons, ['other_cv']);
});

test('no tool the CV does not give for that work; no accommodation or support address', () => {
  assert.equal(inventedTool('Pendant mon stage chez Atlas, j’ai utilisé MATLAB.', profile), 'matlab');
  assert.equal(inventedTool('Pendant mon stage chez Atlas, j’ai utilisé AutoCAD.', profile), '');
  assert.equal(inventedTool('Je maîtrise MATLAB.', profile), '');
  assert.equal(inventedTool('Pendant mon stage, j’ai étudié la CVC et l’efficacité énergétique.', { ...profile, skills: ['CVC & Énergétique'] }), '', 'a heading of the CV is not a tool');
  assert.equal(inventedTool('Pendant mon stage chez Atlas, j’ai utilisé Simulink.', { ...profile, skills: ['MATLAB / Simulink'] }), 'simulink');
  const t = template(profile, { company: 'Alpha', kind: 'field', title: 'Head of Operations', region: 'MA', email: 'a' });
  assert.match(t.text, /année d'Informatique/); assert.doesNotMatch(t.text, /d'head/);
  assert.deepEqual(lint(template(profile, { company: 'Alpha', name: 'Jean-Claude Test', kind: 'rh', region: 'MA' }), profile, { company: 'Alpha', name: 'Jean-Claude Test' }), []);
  assert.deepEqual(publishedEmails('Reasonable accommodation because of a disability: careers@sap.com. '), []);
  assert.deepEqual(publishedEmails('us-askhr@abb.com candidate.support@x.com stages@abb.com'), ['stages@abb.com']);
});
