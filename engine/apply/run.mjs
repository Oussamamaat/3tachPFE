// Fill one application form in the app's Edge, then (only through the gates) submit it. Ported from
// auto-apply-template platforms.mjs openForm + run.mjs, cut down to what a student needs:
// - the app never creates accounts or types passwords: a sign-in page is handed to the student, who signs in once
//   (the Edge profile keeps the session) and clicks "Fill" again;
// - CAPTCHAs are never automated: the tab is handed over and a notification tells the student;
// - forms in several steps (Workday, SmartRecruiters…): the app presses "Next" while nothing is missing, never the last
//   button. A step it cannot pass is handed to the student, and "Fill again" goes on from the step on screen.
import path from 'node:path';
import fs from 'node:fs';
import { readJson, writeJson } from '../store.mjs';
import { audit } from '../audit.mjs';
import * as gates from '../gates.mjs';
import { browser, armedPages, handedPages, protect } from './browser.mjs';
import { fillForm, captchaVisible, postingClosed, scan, hold, isApplication, deepButton } from './form.mjs';
import { submitApplication, findSubmitButton, confirmation, before } from './submit.mjs';
import { learned } from './answers.mjs';
import { packetDir } from './packet.mjs';
import { getOffer, ledger, alreadyApplied } from './applications.mjs';

const pages = new Map(); // offer id -> the tab holding its form (lives as long as the app)

export function detect(url) {
  const u = String(url || '');
  if (/greenhouse\.io/.test(u)) return 'greenhouse';
  if (/lever\.co/.test(u)) return 'lever';
  if (/ashbyhq\.com/.test(u)) return 'ashby';
  if (/smartrecruiters\.com/.test(u)) return 'smartrecruiters';
  if (/myworkday(jobs)?\.com/.test(u)) return 'workday';
  if (/stagiaires\.ma/.test(u)) return 'stagiaires';
  if (/rekrute\.com/.test(u)) return 'rekrute';
  if (/linkedin\.com/.test(u)) return 'linkedin';
  return 'generic';
}

const APPLY_RE = /^\s*(apply|apply now|apply for this (job|position)|i.m interested|je suis int[ée]ress[ée]|postuler( maintenant| [àa] cette offre)?|je postule|candidater|send my application|envoyer ma candidature|apply (on|at) (the )?(company|employer)['’]?s? (site|website)|postuler sur le site)(?![a-z])(?!.*\b(indeed|linkedin|google|seek|facebook)\b)/i;
const AGGREGATOR = /hi-talents|hi-interns|welcometothejungle|jobteaser|stage\.fr|hellowork|indeed\.|emploi\.ma/i;
const settle = (page, ms = 2500) => page.waitForLoadState('domcontentloaded').catch(() => {}).then(() => page.waitForTimeout(ms));
const visBtn = (page, re) => page.locator('a:visible, button:visible, [role=button]:visible, input[type=submit]:visible').filter({ hasText: re }).first();
async function clickIf(page, re, timeout = 6000, linkOnly = false) {
  const b = visBtn(page, re);
  if (!(await b.count())) return false;
  // "Postuler" may be the form's own send button: never clicked here
  if (await b.evaluate((e) => { const f = e.form || e.closest('form'); return !!f && e.tagName !== 'A' && /^(submit|image)$/.test(e.type || '') && (f.method === 'post' || !!f.querySelector('input:not([type=hidden]):not([type=submit]), textarea, select')); }).catch(() => false)) return false;
  if (linkOnly && !(await b.evaluate((e) => !!e.closest('a[href]:not([href="#"]):not([href^="javascript"])')).catch(() => false))) return false;
  await b.click({ timeout }).catch(() => b.click({ force: true, timeout }));
  return true;
}
const dismissCookies = (page) => clickIf(page, /^\s*(accept( all)?( cookies)?|tout accepter|accepter( tout| les cookies)?|j.accepte|allow all|agree|ok)\s*$/i, 2000).catch(() => {});

/** From the offer page to the application form (follows a listing's apply link up to 3 hops). */
export async function openForm(page, url) {
  const kind = detect(url);
  if (kind === 'lever' && !/\/apply\/?$/.test(url)) url = url.replace(/\/?$/, '/apply');
  if (kind === 'ashby' && !/\/application\/?$/.test(url)) url = url.replace(/\/?$/, '/application');
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await settle(page, 3000);
  await dismissCookies(page);
  if (await postingClosed(page)) return { kind, closed: true };
  if (kind === 'greenhouse') { await clickIf(page, /^\s*apply( for this job| now)?\s*$/i).catch(() => {}); await settle(page, 1500); }
  else if (!['lever', 'ashby'].includes(kind)) {
    for (let hop = 0; hop < 3; hop++) {
      const href = await page.evaluate((src) => { const re = new RegExp(src, 'i'); const a = [...document.querySelectorAll('a[href]')].find((e) => e.offsetParent && re.test((e.innerText || '').trim()) && /^https:/.test(e.href) && new URL(e.href).host !== location.host); return a ? a.href : null; }, APPLY_RE.source).catch(() => null);
      if (href && !/linkedin\.|indeed\.|google\./i.test(href)) {
        await page.goto(href, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {}); await settle(page, 3000); await dismissCookies(page);
        if (!AGGREGATOR.test(page.url())) break;
        continue;
      }
      const popup = page.context().waitForEvent('page', { timeout: 6000 }).catch(() => null);
      // the form is already here: a "Postuler" button would send it empty
      if (!(await clickIf(page, APPLY_RE, 6000, isApplication(await scan(page).catch(() => []))))) break;
      const np = await popup;
      if (np) page = np;
      await settle(page, 3000); await dismissCookies(page);
      if (!AGGREGATOR.test(page.url())) break;
    }
  }
  await page.locator('input:not([type=hidden]):visible, textarea:visible, select:visible, iframe:visible').first().waitFor({ timeout: 20000 }).catch(() => {});
  // The form is shown inside a frame (Greenhouse on a company site): open the frame's own page
  if (!isApplication(await scan(page).catch(() => []))) {
    for (const fr of page.frames()) {
      if (fr === page.mainFrame() || !/^https?:/.test(fr.url())) continue;
      if (isApplication(await scan(fr).catch(() => []))) { await page.goto(fr.url(), { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {}); await settle(page, 1500); break; }
    }
  }
  return { kind: detect(page.url()) === 'generic' ? kind : detect(page.url()), page, closed: await postingClosed(page) };
}

const hostOf = (u) => { try { return new URL(u).host; } catch { return ''; } };
/** The tab still shows a form to go on with: the last one, or the step the student reached after signing in or pressing Next. */
async function stillOnForm(page, fill) {
  if (!fill?.formUrl || !fill.kind || page.isClosed() || hostOf(page.url()) !== hostOf(fill.formUrl)) return false;
  if ((await page.locator('input[type=password]:visible').count().catch(() => 1)) > 0) return false;
  const fields = await scan(page).catch(() => []);
  return fields.length > 0 && (page.url() === fill.formUrl || isApplication(fields) || STEPS.includes(fill.kind) || fill.reason === 'next-step');
}
const STEPS = ['workday', 'smartrecruiters'];
const NEXT = /^\s*(next( step)?|continue|save (and|&) continue|suivant|continuer|[ée]tape suivante|enregistrer et continuer|weiter|siguiente)\s*[›»→>]?\s*$/i;

// ---------- the student sends the form themselves in Edge: noticed, and tracked like the others ----------
const filled = new WeakMap(); // tab -> what the form held when it was ready
const holds = (f) => (f.checked ? f.checked.length > 0 : f.kind === 'checkbox' ? !!f.value : !!String(f.value || '').trim());
const values = async (page) => (await scan(page).catch(() => [])).filter(holds).map((f) => ({ label: f.label, required: f.required }));
/** The page reloaded or emptied itself since it was filled: sending it would send a blank form. */
async function emptied(page) {
  const was = filled.get(page) || [], now = new Set((await values(page)).map((f) => f.label));
  const lost = was.filter((f) => !now.has(f.label));
  return lost.length > 0 && (lost.some((f) => f.required) || lost.length * 2 >= was.length);
}
const watched = new WeakMap(); // tab -> { id, base }
const sending = new Set();
async function watchTab(id, page) {
  const first = !watched.has(page);
  watched.set(page, { id, base: await before(page) });
  if (!first) return;
  page.on('response', (r) => {
    const q = r.request();
    if (!['POST', 'PUT'].includes(q.method()) || r.status() >= 400 || !armedPages.has(page)) return;
    for (const ms of [1500, 5000, 12000]) setTimeout(async () => {
      const w = watched.get(page);
      if (!w || sending.has(w.id) || page.isClosed() || !armedPages.has(page) || ledger().some((x) => x.id === w.id)) return;
      const c = await confirmation(page, w.base).catch(() => ({ ok: false }));
      if (c.ok && !ledger().some((x) => x.id === w.id)) { record(getOffer(w.id), 'submitted', `${c.how}: ${c.evidence}`.slice(0, 200)); audit('ui', 'submit', { offer: w.id, state: 'sent_by_student' }); }
    }, ms).unref?.();
  });
}
/** One ledger row per offer: added, or brought up to date. */
function record(o, state, evidence) {
  const l = ledger();
  const row = { id: o.id, company: o.company, title: o.title, url: o.url, source: o.source, region: o.region, channel: 'form', state, evidence, appliedAt: new Date().toISOString() };
  const i = l.findIndex((x) => x.id === o.id);
  if (i < 0) l.push(row); else l[i] = { ...l[i], state, evidence };
  writeJson('apply/ledger.json', l);
  const s = readJson('apply/offers.json', {});
  if (s[o.id]) { s[o.id].status = 'applied'; writeJson('apply/offers.json', s); }
}
/** The click sent nothing after all: the offer is open again. */
function unrecord(o) {
  writeJson('apply/ledger.json', ledger().filter((x) => x.id !== o.id));
  const s = readJson('apply/offers.json', {});
  if (s[o.id]) { s[o.id].status = 'ready'; writeJson('apply/offers.json', s); }
}
/** Is the filled form still open in Edge? (not after a restart, nor once its tab is closed) */
export const formOpen = (id) => { const p = pages.get(id); return !!p && !p.isClosed(); };

const setFill = (id, fill) => { const s = readJson('apply/offers.json', {}); s[id].fill = fill; if (fill.state !== 'ready') s[id].approved = false; writeJson('apply/offers.json', s); return fill; };

/**
 * Fill the form of one offer. Never submits (the guard aborts any final request while the app types).
 * Returns { state: 'ready' | 'needs-you' | 'closed' | 'no-form', reason?, missing:[{label, why}], rows }.
 */
export async function fillOffer(id, { profile, llmCfg, actor, headless = false, notify = () => {} }) {
  const o = getOffer(id);
  const d = packetDir(id);
  if (!fs.existsSync(path.join(d, 'lettre.txt'))) throw new Error('prepare the packet first');
  const ctx = await browser({ headless });
  let page = pages.get(id);
  if (!page || page.isClosed()) page = await ctx.newPage();
  protect(profile.personal);
  handedPages.delete(page); armedPages.delete(page); // typing again: guarded again
  // Refill after the student answered the missing fields (or signed in): when the tab is still on the form we filled, fill
  // what is empty right there. Reloading the offer threw away everything typed (by the app and by the student), and paid
  // the navigation, cookie banner and apply-link hops again.
  const inPlace = await stillOnForm(page, o.fill);
  const opened = inPlace ? { kind: o.fill.kind, page, closed: false } : await openForm(page, o.url).catch((e) => ({ error: e.message }));
  if (opened.error) return setFill(id, { state: 'needs-you', reason: `the page did not open (${opened.error.split('\n')[0].slice(0, 80)})`, missing: [], at: new Date().toISOString() });
  if (opened.closed) return setFill(id, { state: 'closed', reason: 'the offer is closed', missing: [], at: new Date().toISOString() });
  page = opened.page;
  pages.set(id, page);
  let rows = [], steps = 0;
  const hand = async (reason, missing = []) => {
    await hold(page, false);
    await watchTab(id, page);
    // the tab is the student's now: their own click must go through, a script of the site acting alone must not
    if (rows.length) handedPages.add(page); else armedPages.add(page);
    page.evaluate((co) => { document.title = `⚠ À vous – ${co}`; }, o.company).catch(() => {});
    notify(reason);
    return setFill(id, { state: 'needs-you', reason, missing, kind: opened.kind, formUrl: page.url(), at: new Date().toISOString() });
  };
  const fields = await scan(page).catch(() => []);
  if (!fields.length && await captchaVisible(page)) return hand('captcha'); // a page that is only a check; a box next to the form comes last
  if ((await page.locator('input[type=password]:visible').count()) > 0) return hand('sign-in');
  // name + email alone may be the first step of a form: only with a button that says so
  const real = isApplication(fields) || (isApplication(fields, 2) && (await findSubmitButton(page) || await deepButton(page, NEXT, 'next')));
  if (!inPlace && !real && !STEPS.includes(opened.kind)) return hand('no-form'); // a search box or a newsletter is not an application
  const files = fs.readdirSync(d);
  const cv = files.find((f) => /^CV_.*\.(pdf|docx?)$/i.test(f));
  const pageLang = async () => ((await page.evaluate(() => document.documentElement.lang || '').catch(() => '')).slice(0, 2).toLowerCase());
  const lang = { fr: 'fr', en: 'en' }[await pageLang()] || (o.region === 'GULF' ? 'en' : 'fr');
  const fillStep = async (keep) => {
    await hold(page, true);
    const got = await fillForm(page, {
      profile, offer: { ...o, region: o.region }, lang, llmCfg,
      cvPath: cv ? path.join(d, cv) : null, coverPath: files.includes('lettre.pdf') ? path.join(d, 'lettre.pdf') : null,
      letterText: fs.readFileSync(path.join(d, 'lettre.txt'), 'utf8'), appliedBefore: alreadyApplied(o), learned: learned(),
      cacheFile: path.join(d, 'ai-answers.json'), inPlace: keep,
    });
    rows.push(...got);
    return got;
  };
  const gaps = (list) => list.filter((r) => r.required && !r.ok).map((r) => ({ label: String(r.label).slice(0, 200), why: String(r.error || r.source || '').replace(/^MANUAL: /, '').slice(0, 120),
    kind: r.kind, options: (r.options || []).slice(0, 30).map((x) => String(x).slice(0, 120)) }));
  let step = await fillStep(inPlace), missing = gaps(step), button = null;
  while (!missing.length && !(button = await findSubmitButton(page)) && steps < 10 && !(await captchaVisible(page))) {
    // several steps: go on while nothing is missing. The guard still refuses any final request.
    const next = await deepButton(page, NEXT, 'next');
    if (!next || next.disabled) break;
    const sign = async () => `${page.url()}|${(await scan(page).catch(() => [])).map((f) => f.label).join('|')}`;
    const was = await sign();
    await page.locator('[data-pfe-btn="next"]').first().click({ timeout: 6000 }).catch(() => {});
    await settle(page, 2500);
    if ((await page.locator('input[type=password]:visible').count().catch(() => 0)) > 0) return hand('sign-in');
    if (await sign() === was) break; // refused, or the last step: the student looks
    steps++;
    step = await fillStep(false); missing = gaps(step);
  }
  await page.screenshot({ path: path.join(d, 'formulaire.png'), fullPage: true }).catch(() => {});
  audit(actor, 'fill', { offer: id, fields: rows.length, steps });
  if (!rows.length) return hand('no-form');
  const report = rows.map((r) => ({ label: String(r.label).slice(0, 120), value: r.value == null ? null : String(r.value).slice(0, 120), source: r.source, ok: r.ok, required: !!r.required }));
  writeJson(`apply/packets/${path.basename(d)}/fill-report.json`, report);
  if (missing.length) return hand('missing', missing);
  if (await captchaVisible(page)) return hand('captcha');
  if (!button) return hand('next-step');
  await hold(page, false);
  await watchTab(id, page);
  handedPages.add(page);
  filled.set(page, await values(page));
  return setFill(id, { state: 'ready', missing: [], kind: opened.kind, formUrl: page.url(), fields: rows.filter((x) => x.ok && x.value != null).length, button: button.label, at: new Date().toISOString(),
    rows: rows.map((r) => ({ label: String(r.label).slice(0, 120), value: r.value == null ? null : String(r.value).slice(0, 120), source: r.source, ok: r.ok })) });
}

/** The student approves THIS filled form (counts toward the first approvals, like emails). Re-filling voids it. */
export function approveOffer(id, actor) {
  const o = getOffer(id);
  if (o.fill?.state !== 'ready') throw new Error('fill the form first: nothing to approve');
  if (!formOpen(id)) { forget(id); throw new Error('the form is not open: fill it again'); } // closed tab or restart: not an approval
  const s = readJson('apply/offers.json', {});
  s[id].approved = true; s[id].approvedFill = o.fill.at;
  writeJson('apply/offers.json', s);
  const g = gates.settings();
  gates.saveSettings({ approvals_done: g.approvals_done + 1 }, actor);
  audit(actor, 'approve_application', { offer: id });
  return { approved: true };
}

const forget = (id) => { const s = readJson('apply/offers.json', {}); if (s[id]) { delete s[id].fill; s[id].approved = false; writeJson('apply/offers.json', s); } };
const today = () => new Date().toISOString().slice(0, 10);

/** Submit one filled form behind the gates. Returns the submit state; a ledger row when it was (or may have been) sent. */
export async function submitOffer(id, { actor, batch = null, dry = false }) {
  const o = getOffer(id);
  const page = pages.get(id);
  if (!page || page.isClosed()) throw new Error('the form is not open: fill it again');
  if (o.fill?.state !== 'ready') throw new Error('the form is not complete');
  const canary = readJson('apply/canary.json', {});
  const approved = !!o.approved && o.approvedFill === o.fill.at;
  const g = gates.check('application', {
    approved, batch, duplicate: ledger().some((x) => x.id === id), captcha: await captchaVisible(page),
    sentToday: ledger().filter((x) => String(x.appliedAt).slice(0, 10) === today()).length,
  });
  const reasons = [...g.reasons];
  // The first application on each kind of site goes alone, approved by the student, and must be confirmed.
  if (!approved && canary[o.fill.kind] !== 'ok') reasons.push('first_on_platform');
  if (!approved && alreadyApplied(o)) reasons.push('company_again');
  if (reasons.length) { audit(actor, 'submit_blocked', { offer: id, reasons }); return { state: 'blocked', reasons }; }
  if (await emptied(page)) {
    setFill(id, { ...o.fill, state: 'needs-you', reason: 'emptied' });
    return { state: 'needs-you', reason: 'emptied' };
  }
  armedPages.delete(page);
  sending.add(id);
  // Written before the click: whatever happens next (tab closed, laptop off), it can never be sent a second time.
  const r = await submitApplication(page, { dry, timeoutMs: 90000, onClick: () => record(o, 'unverified', 'sending') })
    .catch((e) => ({ state: ledger().some((x) => x.id === id) ? 'unverified' : 'failed', reason: e.message.split('\n')[0].slice(0, 160) }))
    .finally(() => sending.delete(id));
  if (!page.isClosed()) armedPages.add(page);
  audit(actor, 'submit', { offer: id, state: r.state });
  if (['submitted', 'unverified'].includes(r.state)) {
    record(o, r.state, r.evidence || r.reason || '');
    if (r.state === 'submitted') writeJson('apply/canary.json', { ...canary, [o.fill.kind]: 'ok' });
  } else if (r.state !== 'dry') {
    unrecord(o);
    // failed = nothing went out, safe to retry; anything else needs the student's eyes on the tab
    setFill(id, { ...o.fill, state: r.state === 'failed' ? 'ready' : 'needs-you', reason: r.reason });
  }
  return { state: r.state, reason: r.reason, evidence: r.evidence, button: r.button };
}
