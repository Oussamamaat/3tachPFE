// Awkward application forms on a LOCAL fake site (real Edge, headless): nothing may leave while filling, no false answer,
// and "sent" only with proof. Each page here is a mistake the app once made (test campaign of 2026-12-21).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setDataDir, writeJson, readJson } from '../../engine/store.mjs';
import { edgePath, browser, closeBrowser, isFinalSubmit } from '../../engine/apply/browser.mjs';
import { fillOffer, submitOffer, approveOffer, formOpen } from '../../engine/apply/run.mjs';
import { ruleAnswer, MANUAL, SKIP, saveLearned } from '../../engine/apply/answers.mjs';
import { packetDir } from '../../engine/apply/packet.mjs';
import { ledger } from '../../engine/apply/applications.mjs';

const skip = !edgePath() && 'Microsoft Edge not installed';
setDataDir(fs.mkdtempSync(path.join(os.tmpdir(), 'tach-forms-')));
const profile = { personal: { first_name: 'Lina', last_name: 'Test', email: 'lina@example.org', phone: '0600000000', city: 'Rabat' }, course: 'Génie des Procédés', wish: 'procédés',
  pfe: { from: '2027-02', to: '2027-06' }, targeting: { keywords: ['procédés'] }, regions: ['MA'], languages: ['Français (courant)', 'Anglais (notions)'] };

// ---------- answers ----------
const val = (label, kind = 'text', options, x = {}, region = 'EU') => {
  const a = ruleAnswer({ label, kind, options, required: true, ...x }, { profile, offer: { region, company: 'X' }, lang: 'fr', cvPath: 'cv.pdf', letterText: 'LETTRE', learned: {} });
  return a === null ? null : a.value === MANUAL ? 'ASK' : a.value === SKIP ? 'SKIP' : a.value;
};
const yn = ['Yes', 'No'], on = ['Oui', 'Non'];
test('answers: never a false statement about the student', () => {
  for (const [l, k, o, x, r] of [['I confirm that I am authorized to work in the European Union', 'radio', yn], ['I certify that I hold EU citizenship', 'select', yn], ['Je certifie avoir un titre de séjour valide', 'radio', on],
    ['Are you fluent in English?', 'radio', yn], ['Pays de naissance'], ['Ville de naissance'], ['Email de votre tuteur'], ['Emergency contact phone'], ['Upload transcript', 'file'], ['Pièce d’identité (document)', 'file'], ['Attach a photo', 'file'],
    ['Titulaire d’une certification HSE', 'checkbox'], ['J’accepte de travailler en horaires de nuit', 'checkbox'], ['School', 'select', ['École Nationale d’Ingénieurs de Metz (ENIM)', 'Mines Paris', 'Autre']]])
    assert.equal(val(l, k, o, x, r), 'ASK', l);
  assert.equal(val('Titulaire d’une certification HSE', 'checkbox', undefined, { required: false }), 'SKIP');
  for (const l of ['Sujet de PFE souhaité', 'Décrivez votre projet de fin d’études', 'Message aux ressources humaines', 'Describe your open source contributions', 'Ville souhaitée pour le stage']) assert.equal(val(l), null, l);
});
test('answers: what the profile says is still filled', () => {
  assert.equal(val('Nom et prénom'), 'Lina Test');
  assert.equal(val('Prénom'), 'Lina'); assert.equal(val('Nom'), 'Test'); assert.equal(val('Email'), 'lina@example.org'); assert.equal(val('Ville'), 'Rabat');
  assert.equal(val('Date de début du PFE'), 'février 2027');
  assert.equal(val('Are you legally authorized to work in Morocco without sponsorship?', 'radio', yn, {}, 'MA'), 'Yes');
  assert.equal(val('Do you require visa sponsorship?', 'radio', yn, {}, 'MA'), 'No');
  assert.equal(val('Degree', 'select', ['High school', 'Bachelor of Engineering', 'Master of Science']), 'Master of Science');
  assert.equal(val('Level of education', 'select', ['Undergraduate degree', 'Master']), 'Master');
  assert.equal(val('School', 'select', ['Mines de Nancy', 'École Nationale Supérieure des Mines de Rabat']), 'École Nationale Supérieure des Mines de Rabat');
  for (const l of ['J’accepte que mes données (nom, email, téléphone) soient traitées *', 'Je certifie l’exactitude des informations', 'I agree to the privacy policy', 'J’accepte les conditions générales']) assert.equal(val(l, 'checkbox'), true, l);
  assert.equal(val('Votre CV', 'file'), 'cv.pdf');
});
test('guard: final requests recognised by the end of their address', () => {
  for (const [u, b] of [['/recrutement.php'], ['/jobs/accounting-intern/apply'], ['/wp-json/contact-form-7/v1/contact-forms/12/feedback'], ['/candidature/envoyer'], ['/graphql', '{"operationName":"CreateJobApplication"}'], ['/api/publications/1/candidates']]) assert.ok(isFinalSubmit('POST', `https://x.com${u}`, b), u);
  for (const u of ['/jobs/1/applications/upload-resume', '/account/signin', '/collect', '/api/autosave']) assert.ok(!isFinalSubmit('POST', `https://x.com${u}`), u);
});

test('answers: another country, the past, someone else and advertising are never guessed', () => {
  const asks = (l, k, o, x, r = 'MA') => assert.ok(['ASK', null].includes(val(l, k, o, x, r)), `${l}: ${val(l, k, o, x, r)}`);
  const months = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];
  for (const [l, o] of [['Êtes-vous autorisé à travailler en France ?', on], ['Do you require sponsorship to work in the EU?', yn], ['Do you have experience with GDPR compliance?', yn], ['Acceptez-vous les conditions de travail en 3x8 ?', on],
    ['Souffrez-vous d’un problème de santé majeur ?', on], ['Parlez-vous couramment français et anglais ?', on], ['Avez-vous déjà effectué un stage de fin d’études ?', on], ['Avez-vous déjà une convention de stage signée ?', on],
    ['Are you related to a current or former employee?', yn], ['Highest degree obtained', ['Bachelor', 'Master']]]) asks(l, 'radio', o);
  for (const l of ['High school', 'Previous university', 'Undergraduate GPA', 'Email du responsable des stages', 'Disposez-vous d’un ordinateur portable ?', 'Nombre de mois d’expérience', 'Ville du stage']) asks(l);
  asks('I confirm that I have completed a Bachelor degree', 'checkbox');
  assert.equal(val('Are you under 18 years old?', 'radio', yn), 'No');
  assert.equal(val('Mois de début du PFE *', 'select', months), 'Février');
  assert.equal(val('Do you agree to receive marketing emails as described in the privacy policy?', 'radio', yn), 'No');
  for (const l of ['J’accepte que mes données personnelles soient utilisées à des fins de prospection', 'I agree to be contacted about events (see our privacy policy)']) assert.equal(val(l, 'checkbox', undefined, { required: false }), 'SKIP', l);
  assert.equal(val('Newsletter', 'checkbox', undefined, { required: false, value: true }), false, 'pre-ticked by the site: unticked');
});

// ---------- forms ----------
const posts = [];
const ID = '<label for=n>Nom et prénom *</label><input id=n name=n required><label for=e>Email *</label><input id=e name=e type=email required>';
const CV = '<label for=c>CV *</label><input id=c name=c type=file required>';
const form = (inner, action = '', btn = '<button type=submit>Envoyer ma candidature</button>') => `<!doctype html><html lang=fr><meta charset=utf-8><h1>Stage PFE</h1><form method=post action="${action}">${inner}${btn}</form>`;
const PAGES = {
  '/upper': form(`${ID}<label for=p>Pays *</label><input id=p name=p required oninput="this.value=this.value.toUpperCase()"><label for=q>CIN *</label><input id=q name=q required>`, '/recrutement.php'),
  '/direct': `<!doctype html><meta charset=utf-8><h1>Stage</h1><form method=post action="/direct" novalidate>${ID}${CV}<button type=submit>Postuler</button></form>`,
  '/merci': `<!doctype html><meta charset=utf-8><p>Merci pour votre candidature : complétez le formulaire.</p><form onsubmit="event.preventDefault()">${ID}<button type=submit>Envoyer</button></form>`,
  '/refus': form(ID + CV, '/refus'),
  '/recu': form(ID + CV, '/recu-ok'),
  '/ferme': form(ID + CV, '/lent'),
  '/seul': form(ID + CV, '/recu-ok'),
  '/defauts': form(`${ID}<label for=na>Nationalité *</label><select id=na required><option>Afghane</option><option>Marocaine</option></select>
    <span id=dl>Disponible en *</span><div role=combobox tabindex=0 aria-labelledby=dl aria-required=true>Choisir…</div>
    <label><input type=checkbox id=ok required> J’accepte que mes données (nom, email, téléphone) soient traitées *</label>`, '/x'),
  '/lettre': '<!doctype html><meta charset=utf-8><h1>Offre</h1><p>Stage PFE</p><form><label for=m>Votre email pour recevoir nos alertes</label><input id=m type=email><button>OK</button></form>',
  '/cadre': '<!doctype html><meta charset=utf-8><h1>Carrières</h1><iframe src="/recu" width=600 height=500></iframe>',
  '/etapes': `<!doctype html><html lang=en><meta charset=utf-8><div id=r></div><script>
    const S=['${ID}<button type=button onclick=go(1)>Next</button>','<label for=s>School *</label><input id=s required><button type=button onclick=go(2)>Save and Continue</button>','<label for=w>Phone *</label><input id=w required><button type=submit>Submit application</button>'];
    window.go=(i)=>{r.innerHTML='<form method=post action=/recu-ok>'+S[i]+'</form>'};go(0)</script>`,
  '/plat': `<!doctype html><meta charset=utf-8><h1>Stage PFE</h1><form method=post action=/plat>
    <p>Pouvez-vous fournir une convention de stage ? *</p><label><input type=radio name=a value=1> Oui</label><label><input type=radio name=a value=0> Non</label>
    <p>Êtes-vous de nationalité française ? *</p><label><input type=radio name=b value=1> Oui</label><label><input type=radio name=b value=0> Non</label>
    <label for=pa>Pays *</label><select id=pa required><option>Allemagne</option><option selected>France</option><option>Maroc</option></select>
    <fieldset><legend>Citoyen de l’Union européenne ?</legend><label><input type=radio name=u value=1 checked required> Oui</label><label><input type=radio name=u value=0> Non</label></fieldset>${ID}<button type=submit>Envoyer</button></form>`,
  '/fuite': `<!doctype html><meta charset=utf-8><h1>Stage PFE</h1><form id=f onsubmit="event.preventDefault()">${ID}<label for=t>Téléphone</label><input id=t name=t><button type=submit>Envoyer</button></form><script>let k;const D=()=>new URLSearchParams(new FormData(f));
    f.onchange=()=>{fetch('/api/v2/stage/12',{method:'POST',body:D()}).catch(()=>{});navigator.sendBeacon('/x',D());fetch('/img?'+D()).catch(()=>{});clearTimeout(k);k=setTimeout(()=>fetch('/api/v2/tard',{method:'POST',body:D()}).catch(()=>{}),4000)}</script>`,
  '/sansform': `<!doctype html><meta charset=utf-8><h1>Stage PFE</h1><div>${ID}${CV}<button type=button onclick="fetch('/vide',{method:'POST',body:'x'})">Postuler</button></div>`,
  '/coupe': `<!doctype html><meta charset=utf-8><h1>Stage PFE</h1><form id=f onsubmit="event.preventDefault();fetch('/couper',{method:'POST',body:new URLSearchParams(new FormData(f))}).catch(()=>{})">${ID}<button type=submit>Envoyer</button></form>`,
  '/tropTard': form(ID, '/ferme2'), '/deja': form(ID, '/deja2'),
  '/recharge': form(ID + CV, '/recu-ok'),
  '/robot': `${form(`${ID}<iframe src="/recaptcha/api2/anchor?size=normal" width=300 height=78></iframe><textarea name=g-recaptcha-response style="display:none"></textarea>`, '/recu-ok')}`,
};
const srv = http.createServer((req, res) => {
  const u = req.url.split('?')[0];
  const html = (s) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(s); };
  if (req.method === 'POST') {
    req.resume(); req.on('end', () => { posts.push(u);
      if (u === '/refus') return html(form('<p class=error>Le champ CIN est obligatoire</p>' + ID, '/refus'));
      if (u === '/couper') return req.socket.destroy();
      if (u === '/ferme2') return html('<p>Thank you for your interest, but this position is no longer accepting applications.</p>');
      if (u === '/deja2') return html('<p>Vous avez déjà postulé. Votre candidature a été reçue le 3 décembre.</p>');
      if (u === '/lent') return void setTimeout(() => html('ok'), 8000);
      html('<!doctype html><meta charset=utf-8><h1>Nous avons bien reçu votre candidature</h1>'); });
    return;
  }
  if (u === '/img') posts.push(req.url);
  html(PAGES[u] || '<p>rien</p>');
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const B = `http://127.0.0.1:${srv.address().port}`;
after(async () => { await closeBrowser(); srv.close(); srv.closeAllConnections?.(); });
const all = {};
for (const p of Object.keys(PAGES)) all[`gh:t:${p.slice(1)}`] = { id: `gh:t:${p.slice(1)}`, company: `Co ${p}`, title: 'Stage PFE', url: B + p, description: 'stage', source: 'greenhouse', region: 'MA', score: 5, status: 'ready' };
writeJson('apply/offers.json', all);
for (const id of Object.keys(all)) { fs.mkdirSync(packetDir(id), { recursive: true }); fs.writeFileSync(path.join(packetDir(id), 'lettre.txt'), 'Bonjour'); fs.writeFileSync(path.join(packetDir(id), 'CV_Lina_Test.pdf'), '%PDF-1.4'); }
const fill = (n) => fillOffer(`gh:t:${n}`, { profile, llmCfg: null, actor: 'ui', headless: true });
const send = (n) => { approveOffer(`gh:t:${n}`, 'ui'); return submitOffer(`gh:t:${n}`, { actor: 'ui' }); };
const tab = async (n) => (await browser({ headless: true })).pages().find((p) => p.url().startsWith(B + n));

test('filling never sends: a field that rewrites its value, and a "Postuler" that is the send button', { skip }, async () => {
  const a = await fill('upper');
  assert.deepEqual([a.state, a.missing.map((m) => m.label)], ['needs-you', ['CIN *']]);
  assert.equal((await fill('direct')).state, 'ready');
  assert.deepEqual(posts, []);
});

test('defaults are not answers; a consent naming "email" is ticked; what the student did in Edge is kept', { skip }, async () => {
  const f = await fill('defauts');
  assert.deepEqual(f.missing.map((m) => m.label).sort(), ['Disponible en *', 'Nationalité *']);
  const p = await tab('/defauts');
  assert.equal(await p.locator('#ok').isChecked(), true);
  await p.locator('#ok').click(); // the student unticks, then ticks again
  await p.locator('#ok').click();
  await p.locator('#na').focus(); await p.keyboard.press('ArrowDown'); await p.keyboard.press('ArrowUp'); // chooses "Afghane" on purpose
  await p.evaluate(() => { document.querySelector('[role=combobox]').textContent = 'Février'; });
  const g = await fill('defauts');
  assert.equal(g.state, 'ready', JSON.stringify(g.missing));
  assert.equal(await p.locator('#ok').isChecked(), true);
});

test('a page with only a newsletter is not an application, and gets no address', { skip }, async () => {
  const f = await fill('lettre');
  assert.equal(f.reason, 'no-form');
  assert.equal(await (await tab('/lettre')).locator('#m').inputValue(), '');
});

test('a form inside a frame, and a form in three steps, are filled to the last button', { skip }, async () => {
  assert.equal((await fill('cadre')).state, 'ready');
  const f = await fill('etapes');
  assert.equal(f.state, 'ready', JSON.stringify(f));
  assert.equal(f.button, 'Submit application');
  assert.deepEqual(posts, []);
  assert.equal((await send('etapes')).state, 'submitted');
});

test('a robot check next to the form: filled first, then handed over; solved, it is ready', { skip }, async () => {
  assert.equal((await fill('robot')).reason, 'captcha');
  const p = await tab('/robot');
  assert.equal(await p.locator('#n').inputValue(), 'Lina Test');
  await p.evaluate(() => { document.querySelector('[name=g-recaptcha-response]').value = 'token'; });
  assert.equal((await fill('robot')).state, 'ready');
});

test('"sent" needs a request and new words; a refused form can be sent again', { skip }, async () => {
  posts.length = 0;
  assert.equal((await fill('recu')).state, 'ready');
  const r = await send('recu');
  assert.equal(r.state, 'submitted', JSON.stringify(r));
  await fill('refus');
  const x = await send('refus');
  assert.equal(x.state, 'rejected', JSON.stringify(x));
  assert.ok(!ledger().some((l) => l.id === 'gh:t:refus'), 'not recorded as applied');
  assert.equal(readJson('apply/offers.json')['gh:t:refus'].status, 'ready');
});

test('each question gets its own answer, and the site\'s own choices are not the student\'s', { skip }, async () => {
  const f = await fill('plat');
  assert.deepEqual(f.missing.map((m) => m.label).sort(), ['Citoyen de l’Union européenne ?', 'Êtes-vous de nationalité française ? *']);
  assert.equal(await (await tab('/plat')).locator('#pa').inputValue(), 'Maroc');
});

test('a page that sends by itself: nothing with the student\'s details leaves before their own click', { skip }, async () => {
  posts.length = 0;
  assert.equal((await fill('fuite')).state, 'ready');
  assert.equal((await fill('sansform')).state, 'ready');
  await new Promise((r) => setTimeout(r, 1500)); // the delayed one
  assert.deepEqual(posts, []);
});

test('cut, closed, already applied, or emptied: never "sent", never sent twice', { skip, timeout: 120000 }, async () => {
  await fill('coupe');
  assert.equal((await send('coupe')).state, 'unverified');
  assert.deepEqual((await submitOffer('gh:t:coupe', { actor: 'ui' }).catch((e) => ({ reasons: [e.message] }))).reasons.includes('duplicate'), true);
  await fill('tropTard'); assert.equal((await send('tropTard')).state, 'rejected');
  await fill('deja'); assert.equal((await send('deja')).state, 'unverified');
  await fill('recharge'); await (await tab('/recharge')).reload();
  posts.length = 0;
  assert.equal((await send('recharge')).reason, 'emptied');
  assert.deepEqual(posts, []);
});

test('"Merci pour votre candidature" already on the page proves nothing', { skip, timeout: 120000 }, async () => {
  await fill('merci');
  const r = await send('merci');
  assert.equal(r.state, 'failed', JSON.stringify(r));
});

test('the tab closed just after the click: recorded, never sent twice', { skip }, async () => {
  await fill('ferme');
  posts.length = 0;
  const s = send('ferme');
  while (!posts.length) await new Promise((r) => setTimeout(r, 100));
  await (await browser({ headless: true })).pages().find((p) => p.url().startsWith(`${B}/ferme`)).close();
  assert.equal((await s).state, 'unverified');
  assert.equal(ledger().filter((l) => l.id === 'gh:t:ferme').length, 1);
});

test('the student sends the form in Edge themselves: tracked; a closed tab must be filled again and counts no approval', { skip }, async () => {
  await fill('seul');
  const p = await tab('/seul');
  await p.locator('button[type=submit]').click();
  for (let i = 0; i < 60 && !ledger().some((l) => l.id === 'gh:t:seul'); i++) await new Promise((r) => setTimeout(r, 200));
  assert.equal(ledger().find((l) => l.id === 'gh:t:seul')?.state, 'submitted');
  const n = readJson('gates.json').approvals_done;
  await (await tab('/direct')).close();
  assert.equal(formOpen('gh:t:direct'), false);
  assert.throws(() => approveOffer('gh:t:direct', 'ui'), /fill it again/);
  assert.equal(readJson('gates.json').approvals_done, n);
  assert.equal(readJson('apply/offers.json')['gh:t:direct'].fill, undefined);
});
