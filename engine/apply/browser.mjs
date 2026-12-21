// The app's own Edge window for applications (separate profile in the data dir, so the student's sign-ins on job sites
// stay there and nowhere else). Started by the app over a pipe: no debugging port is opened, so no other program on the
// laptop can drive it. It closes with the app. Every tab gets the submit guard: a final application request is aborted
// unless submit.mjs armed that tab for one click, after the gates said yes.
import fs from 'node:fs';
import { dir } from '../store.mjs';

let ctx = null;
export const armedPages = new WeakSet();
/** Filled tabs waiting for the student: a request leaves only once they press a button in the tab themselves. */
export const handedPages = new WeakSet();

// The student's address and phone: while the app types, nothing holding them may leave, whatever the address says.
let mine = [], names = [];
export function protect(personal = {}) {
  const phone = String(personal.phone || '').replace(/\D/g, '').slice(-9);
  const word = (s) => new RegExp('(^|[^\\p{L}])' + s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '([^\\p{L}]|$)', 'iu');
  names = [personal.first_name, personal.last_name].map((x) => String(x || '').trim()).filter((x) => x.length > 1).map(word);
  mine = [personal.email && new RegExp(personal.email.replace(/[.*+?^\${}()|[\]\\]/g, '\\$&').replace('@', '(@|%40|\\\\u0040)'), 'i'),
    phone.length === 9 && new RegExp(phone.split('').join('(?:[\\s.+-]|%20)*'))].filter(Boolean);
}
/** Does this request hold the student's details? Attached files are left out: a CV upload is not an application. */
export function carries(req) {
  const type = req.headers()['content-type'] || '';
  let body = req.postDataBuffer()?.toString('utf8') || '';
  const edge = (type.match(/boundary="?([^";]+)/) || [])[1];
  if (edge) body = body.split('--' + edge).filter((x) => !/filename="[^"]/i.test(x.slice(0, 500))).join('\n');
  const readable = (s) => { const t = s.replace(/\+/g, ' '); try { return decodeURIComponent(t); } catch { return t; } };
  const all = [req.url(), body];
  return all.some((s) => mine.some((re) => re.test(s))) || (names.length === 2 && all.some((s) => { const t = readable(s); return names.every((re) => re.test(t)); }));
}
// These sites save each step as it is filled; their final request is recognised by its address.
const SAVES_STEPS = /(^|\.)(myworkday(jobs)?\.com|smartrecruiters\.com|greenhouse\.io|lever\.co|ashbyhq\.com)$/;

export function edgePath() {
  return [`${process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'}\\Microsoft\\Edge\\Application\\msedge.exe`,
    `${process.env.ProgramFiles || 'C:\\Program Files'}\\Microsoft\\Edge\\Application\\msedge.exe`].find((p) => fs.existsSync(p)) || null;
}

/** The shared context (opened on first use). opts.headless only for tests. */
export async function browser({ headless = false, log = () => {} } = {}) {
  if (ctx) return ctx;
  const { chromium } = await import('playwright-core');
  const c = await chromium.launchPersistentContext(dir('edge'), {
    channel: 'msedge', headless, viewport: null, locale: 'fr-FR', acceptDownloads: false,
    args: ['--no-first-run', '--no-default-browser-check', '--window-size=1280,900'],
  });
  c.setDefaultTimeout(8000);
  c.on('close', () => { ctx = null; });
  await c.exposeBinding('__pfePressed', ({ page }) => { if (handedPages.has(page)) armedPages.add(page); });
  await c.addInitScript(() => {
    const pressed = (e) => {
      if (!e.isTrusted || (e.type === 'keydown' && !['Enter', ' '].includes(e.key))) return;
      const on = e.composedPath().find((x) => x.matches?.('button, a, input[type=submit], input[type=button], input[type=image], [role=button]'));
      if (on || (e.key === 'Enter' && e.composedPath()[0].tagName === 'INPUT')) window.__pfePressed?.();
    };
    window.addEventListener('pointerdown', pressed, true); window.addEventListener('keydown', pressed, true);
  });
  await guard(c, log);
  ctx = c;
  return c;
}
export async function closeBrowser() { const c = ctx; ctx = null; await c?.close().catch(() => {}); }
export const browserOpen = () => !!ctx;

/**
 * Network guard (ported from auto-apply-template/platforms.mjs installSubmitGuard): abort anything that looks like a FINAL
 * application submission. Uploads, resume parsing, sign-in and step saves pass. Context-wide: this Edge belongs to the app.
 */
export function isFinalSubmit(method, url, body = '') {
  if (!['POST', 'PUT', 'PATCH'].includes(method)) return false;
  let u; try { u = new URL(url); } catch { return false; }
  // Only the end of the address says what a request does: "/jobs/accounting-intern/apply" is not an account page.
  const last = u.pathname.replace(/\/+$/, '').split('/').pop() || '';
  const allowed = /upload|resume|parse|attachment|presign|account|login|sign_?-?in|sign_?-?up|register|session|verify|token|captcha|analytics|track|collect|metrics|consent|cookie/i.test(last);
  if (/graphql/i.test(url)) {
    const op = u.searchParams.get('op') || (body.match(/"operationName"\s*:\s*"([^"]+)"/) || [])[1] || (body.match(/mutation\s+(\w+)/) || [])[1] || '';
    return /submit|(create|send|post)\w*(application|candidat)|apply/i.test(op) && !/upload|parse|autofill/i.test(op);
  }
  const strong = /submitApplication|SubmitSingleApplication|applicationSubmit/i.test(body) || /\/submit(\/|$)/i.test(u.pathname) || /submit[-_]?(application|candidat)/i.test(last);
  const weak = (/\/(apply|applications?|candidatures?|postuler)(\/|$)/i.test(u.pathname) && !/\/(apply|applications?)\/[^/]+\/(questions|upload|fields)/i.test(u.pathname))
    || /^(apply|postuler|candidat|recrutement|envoyer|submission|deposer|job-?application-?submit)|contact-forms|^feedback$/i.test(last);
  return strong || (weak && !allowed);
}

async function guard(c, log) {
  await c.route('**/*', async (route) => {
    const req = route.request();
    const get = req.method() === 'GET', own = carries(req);
    if (get && !own) return route.continue();
    let page = null, nav = false;
    try { nav = req.isNavigationRequest(); page = req.frame()?.page() || null; } catch { /* service worker */ }
    if (page && armedPages.has(page)) return route.continue();
    // a tab the student opened from a tab that is theirs is theirs too
    if (page && handedPages.has(page)) { // the student's press may reach us just after the request it caused
      for (let i = 0; i < 8 && !armedPages.has(page); i++) await new Promise((r) => setTimeout(r, 50));
      if (armedPages.has(page)) return route.continue();
    }
    const opener = page && await page.opener().catch(() => null);
    if (opener && armedPages.has(opener)) { armedPages.add(page); return route.continue(); }
    // While the app types, no form page may be posted at all, whatever its address (/recrutement.php, the page itself…).
    let host = ''; try { host = new URL(req.url()).hostname; } catch { /* data: */ }
    if (req.resourceType() === 'ping' || (own && !SAVES_STEPS.test(host)) || (!get && nav) || isFinalSubmit(req.method(), req.url(), (req.postData() || '').slice(0, 4000))) {
      log(`guard blocked ${req.method()} ${req.url().slice(0, 120)}`);
      return route.abort('blockedbyclient');
    }
    return route.continue();
  });
}
