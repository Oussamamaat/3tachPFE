// Fill one application form in the app's Edge, then (only through the gates) submit it. Ported from
// auto-apply-template platforms.mjs openForm + run.mjs, cut down to what a student needs:
// - the app never creates accounts or types passwords: a sign-in page is handed to the student, who signs in once
//   (the Edge profile keeps the session) and clicks "Fill" again;
// - CAPTCHAs are never automated: the tab is handed over and a notification tells the student;
// - multi-step Workday / SmartRecruiters flows are filled page by page by the student for now (ponytail: port
//   wd-flow.mjs / smartRecruitersSteps when students hit them often).
import path from 'node:path';
import fs from 'node:fs';
import { readJson, writeJson } from '../store.mjs';
import { audit } from '../audit.mjs';
import * as gates from '../gates.mjs';
import { browser, armedPages } from './browser.mjs';
import { fillForm, captchaVisible, postingClosed } from './form.mjs';
import { submitApplication } from './submit.mjs';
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
async function clickIf(page, re, timeout = 6000) {
  const b = visBtn(page, re);
  if (!(await b.count())) return false;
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
      if (!(await clickIf(page, APPLY_RE))) break;
      const np = await popup;
      if (np) page = np;
      await settle(page, 3000); await dismissCookies(page);
      if (!AGGREGATOR.test(page.url())) break;
    }
  }
  await page.locator('input:not([type=hidden]):visible, textarea:visible, select:visible').first().waitFor({ timeout: 20000 }).catch(() => {});
  return { kind: detect(page.url()) === 'generic' ? kind : detect(page.url()), page, closed: await postingClosed(page) };
}

/** The tab still shows the form of the last fill (same address, fields visible, not a captcha or a sign-in page). */
async function stillOnForm(page, fill) {
  if (!fill?.formUrl || !fill.kind || page.isClosed() || page.url() !== fill.formUrl) return false;
  if (await captchaVisible(page)) return false;
  if ((await page.locator('input[type=password]:visible').count().catch(() => 1)) > 0) return false;
  return (await page.locator('input:not([type=hidden]):visible, textarea:visible, select:visible').count().catch(() => 0)) > 0;
}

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
  armedPages.delete(page); // typing again: guarded again
  // Refill after the student answered the missing fields (or signed in): when the tab is still on the form we filled, fill
  // what is empty right there. Reloading the offer threw away everything typed (by the app and by the student), and paid
  // the navigation, cookie banner and apply-link hops again.
  const inPlace = await stillOnForm(page, o.fill);
  const opened = inPlace ? { kind: o.fill.kind, page, closed: false } : await openForm(page, o.url).catch((e) => ({ error: e.message }));
  if (opened.error) return setFill(id, { state: 'needs-you', reason: `the page did not open (${opened.error.split('\n')[0].slice(0, 80)})`, missing: [], at: new Date().toISOString() });
  if (opened.closed) return setFill(id, { state: 'closed', reason: 'the offer is closed', missing: [], at: new Date().toISOString() });
  page = opened.page;
  pages.set(id, page);
  const formUrl = page.url();
  const hand = (reason, missing = []) => {
    armedPages.add(page); // the tab is the student's now: their own Submit click must go through
    page.evaluate((co) => { document.title = `⚠ À vous – ${co}`; }, o.company).catch(() => {});
    notify(reason);
    return setFill(id, { state: 'needs-you', reason, missing, kind: opened.kind, formUrl, at: new Date().toISOString() });
  };
  if (await captchaVisible(page)) return hand('captcha');
  if ((await page.locator('input[type=password]:visible').count()) > 0) return hand('sign-in');
  const files = fs.readdirSync(d);
  const cv = files.find((f) => /^CV_.*\.(pdf|docx?)$/i.test(f));
  const rows = await fillForm(page, {
    profile, offer: { ...o, region: o.region }, lang: o.region === 'GULF' ? 'en' : 'fr', llmCfg,
    cvPath: cv ? path.join(d, cv) : null, coverPath: files.includes('lettre.pdf') ? path.join(d, 'lettre.pdf') : null,
    letterText: fs.readFileSync(path.join(d, 'lettre.txt'), 'utf8'), appliedBefore: alreadyApplied(o), learned: learned(),
    cacheFile: path.join(d, 'ai-answers.json'), inPlace,
  });
  await page.screenshot({ path: path.join(d, 'formulaire.png'), fullPage: true }).catch(() => {});
  audit(actor, 'fill', { offer: id, fields: rows.length });
  if (!rows.length) return hand('no-form');
  const missing = rows.filter((r) => r.required && !r.ok).map((r) => ({ label: String(r.label).slice(0, 200), why: String(r.error || r.source || '').replace(/^MANUAL: /, '').slice(0, 120),
    kind: r.kind, options: (r.options || []).slice(0, 30).map((x) => String(x).slice(0, 120)) }));
  const report = rows.map((r) => ({ label: String(r.label).slice(0, 120), value: r.value == null ? null : String(r.value).slice(0, 120), source: r.source, ok: r.ok, required: !!r.required }));
  writeJson(`apply/packets/${path.basename(d)}/fill-report.json`, report);
  if (await captchaVisible(page)) return hand('captcha', missing);
  if (missing.length) return hand('missing', missing);
  armedPages.add(page);
  return setFill(id, { state: 'ready', missing: [], kind: opened.kind, formUrl, fields: rows.length, at: new Date().toISOString(),
    rows: rows.map((r) => ({ label: String(r.label).slice(0, 120), value: r.value == null ? null : String(r.value).slice(0, 120), source: r.source, ok: r.ok })) });
}

/** The student approves THIS filled form (counts toward the first approvals, like emails). Re-filling voids it. */
export function approveOffer(id, actor) {
  const o = getOffer(id);
  if (o.fill?.state !== 'ready') throw new Error('fill the form first: nothing to approve');
  const s = readJson('apply/offers.json', {});
  s[id].approved = true; s[id].approvedFill = o.fill.at;
  writeJson('apply/offers.json', s);
  const g = gates.settings();
  gates.saveSettings({ approvals_done: g.approvals_done + 1 }, actor);
  audit(actor, 'approve_application', { offer: id });
  return { approved: true };
}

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
  armedPages.delete(page);
  const r = await submitApplication(page, { dry, timeoutMs: 90000 });
  armedPages.add(page);
  audit(actor, 'submit', { offer: id, state: r.state });
  if (['submitted', 'unverified'].includes(r.state)) {
    const l = ledger();
    l.push({ id, company: o.company, title: o.title, url: o.url, source: o.source, region: o.region, channel: 'form', state: r.state, evidence: r.evidence || r.reason || '', appliedAt: new Date().toISOString() });
    writeJson('apply/ledger.json', l);
    const s = readJson('apply/offers.json', {});
    s[id].status = 'applied';
    writeJson('apply/offers.json', s);
    if (r.state === 'submitted') writeJson('apply/canary.json', { ...canary, [o.fill.kind]: 'ok' });
  } else if (r.state !== 'dry') {
    // failed = nothing went out, safe to retry; anything else needs the student's eyes on the tab
    setFill(id, { ...o.fill, state: r.state === 'failed' ? 'ready' : 'needs-you', reason: r.reason });
  }
  return { state: r.state, reason: r.reason, evidence: r.evidence, button: r.button };
}
