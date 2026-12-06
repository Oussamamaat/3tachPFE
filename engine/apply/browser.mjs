// The app's own Edge window for applications (separate profile in the data dir, so the student's sign-ins on job sites
// stay there and nowhere else). Started by the app over a pipe: no debugging port is opened, so no other program on the
// laptop can drive it. It closes with the app. Every tab gets the submit guard: a final application request is aborted
// unless submit.mjs armed that tab for one click, after the gates said yes.
import fs from 'node:fs';
import { dir } from '../store.mjs';

let ctx = null;
export const armedPages = new WeakSet();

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
  if (!['POST', 'PUT'].includes(method)) return false;
  let u; try { u = new URL(url); } catch { return false; }
  const allowed = /upload|resume|parse|attachment|presign|s3\.|account|login|signin|sign_in|signup|register|session|verify|token|captcha|analytics|track|collect|metrics|sentry|datadog|segment|hotjar|gtm|consent|cookie/i.test(url);
  const op = u.searchParams.get('op') || (body.match(/"operationName"\s*:\s*"([^"]+)"/) || [])[1] || '';
  const strong = /graphql/i.test(url) ? /submit/i.test(op) : /submitApplication|SubmitSingleApplication|applicationSubmit/i.test(body) || /\/submit(\/|\?|$)/i.test(u.pathname);
  const weak = !/graphql/i.test(url) && /\/(apply|applications?|candidatures?|postuler)(\/|\?|$)/i.test(u.pathname) && !/\/(apply|applications?)\/[^/]+\/(questions|upload|fields)/i.test(url);
  return strong || (weak && !allowed);
}

async function guard(c, log) {
  await c.route('**/*', (route) => {
    const req = route.request();
    let page = null;
    try { page = req.frame()?.page() || null; } catch { /* service worker */ }
    if (page && armedPages.has(page)) return route.continue();
    if (isFinalSubmit(req.method(), req.url(), (req.postData() || '').slice(0, 4000))) {
      log(`guard blocked ${req.method()} ${req.url().slice(0, 120)}`);
      return route.abort('blockedbyclient');
    }
    return route.continue();
  });
}
