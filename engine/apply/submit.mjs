// Press the final submit button of ONE application and prove what happened. Only reached after the gates said yes;
// only this tab is armed (browser.armedPages) for the click, every other request stays guarded. CAPTCHAs are never solved
// here: the tab is handed to the student. Ported from auto-apply-template/scripts/lib/apply/submit.mjs (generic forms;
// the e-mailed security code, Workday and stagiaires.ma paths are left to the student for now).
//   submitted   confirmation seen (thank-you text or URL)
//   unverified  a submission request succeeded but no confirmation was seen: may be sent, NEVER retried
//   rejected    the site showed validation errors, nothing went through: safe to fix and retry
//   failed      the request returned an error or the click had no effect: safe to retry
//   needs-you   CAPTCHA or security code: the student finishes in the tab
//   no-button / blocked-button   nothing was clicked;  dry: button found, not clicked
import { armedPages, isFinalSubmit, carries } from './browser.mjs';
import { robustClick, captchaVisible, CLOSED } from './form.mjs';

const SUBMIT_LABEL = /^\s*(submit( (my |your )?application)?|send( (my |your )?application)?|apply( now)?|complete( application)?|finish|envoyer( (ma|la|votre|mon|le))?( candidature| cv| dossier| formulaire)?|soumettre( (ma|la|mon|le))?( candidature| dossier| formulaire)?|(je )?postule(r)?( maintenant| [àa] cette offre)?|d[ée]poser (ma|la) candidature|transmettre( (ma|la) candidature)?|valider( (ma|la))?( candidature)?|valider et (envoyer|postuler)|terminer|finaliser|confirmer( (ma|la) candidature)?|(bewerbung )?absenden|(jetzt )?bewerben|einreichen|senden|enviar( solicitud)?|invia( candidatura)?)\s*$/i;
const NOT_SUBMIT = /linkedin|indeed|google|facebook|autofill|resume|upload|attach|save|draft|back|retour|cancel|annuler|cookie|share|partager|add|ajouter|remove|supprimer/i;
const OK_TEXT = /thank(s| you) for (applying|your (application|message|submission))|your (message|response|form) (has been|was) (successfully )?(sent|recorded|submitted|received)|merci (pour|de) votre message|votre r[ée]ponse a (bien )?[ée]t[ée] enregistr|merci d.avoir postul|nous avons (bien )?re[çc]u votre|votre (demande|dossier|formulaire|message) a (bien )?[ée]t[ée] (envoy|transmis|enregistr|re[çc]u)|(application|candidature)s? (has been |was |is )?(successfully )?(submitted|received|sent|envoy[ée]e?|re[cç]ue?)|successfully (submitted|applied)|we('ve| have) received your application|your application (has been )?(submitted|sent|received)|merci (pour|de) votre (candidature|postulation)|votre candidature (a (bien )?[ée]t[ée]|est (bien )?(enregistr|envoy|re[çc]ue))|candidature (bien )?(envoy|enregistr)|application complete(?! by)/i;
const OK_URL = /^(confirmation|confirmed|thank[-_]?you|thanks|success|submitted|merci|applied)([-_.].*)?$/i; // last part of the address
// "Once your application is submitted you cannot edit it" announces, it does not confirm.
const NOT_YET = /\b(once|when|if|before|after|until|are you sure|cannot|will be|no longer|closed|d[ée]j[àa]|already|une fois|lorsque|quand|avant|apr[èe]s|si votre|sera|n.accepte plus)\b/i;
const ALREADY = /(vous avez|tu as) d[ée]j[àa] (postul|candidat|envoy)|you(.ve| have)? already (applied|submitted)|already applied (to|for)|candidature d[ée]j[àa] (envoy|re[çc]ue|enregistr)/i;
// Statistics and robot checks, told by the server's name or a whole part of the address ("/blog/apply" is not a log).
const NOISE_HOST = /(^|[.-])(analytics?|google-analytics|googletagmanager|doubleclick|segment|hotjar|sentry|datadoghq?|datadog|datadome|captcha|recaptcha|hcaptcha|metrics|telemetry|stats?|rum|logs?|consent|cookiebot|onetrust|clarity|facebook|linkedin|indeed|seek|talentwidgets|google|gstatic)(?=[.-])/i;
const NOISE_PART = /^(analytics|track(ing)?|collect|metrics|sentry|rum|log|logs|logging|beacon|telemetry|consent|cookies?|cdn-cgi|recaptcha|hcaptcha|captcha|envelope)$/i;
export function isNoise(url) {
  let u; try { u = new URL(url); } catch { return true; }
  if (/^(docs|forms)\.google\./.test(u.hostname) && /\/forms?\//.test(u.pathname)) return false;
  return NOISE_HOST.test(u.hostname) || u.pathname.split('/').some((x) => NOISE_PART.test(x));
}
const NEVER_LEFT = /CONNECTION_REFUSED|NAME_NOT_RESOLVED|INTERNET_DISCONNECTED|ADDRESS_UNREACHABLE|BLOCKED_BY_CLIENT/;
// the form came BACK with corrections (Ashby "Your form needs corrections / Missing entry for required field",
// Lever "please correct…", FR/DE equivalents): the application did NOT go through, whatever the API answered with.
// Without this, a 200 on the site's submit API was recorded "unverified" = may have been sent, never retried.
export const REJECT_TEXT = /your form needs corrections|form needs corrections|missing entry for required field|please (correct|fix|complete) the (following|required|highlighted|fields)|please correct the (following|errors)|fill out all required|must fix the following|corrigez les (champs|erreurs)|(champ|champs) .{0,60}(est|sont) (obligatoire|requis|invalide)|champs obligatoires (manquants|suivants)|veuillez (corriger|compl[ée]ter|renseigner|remplir)|champs? contien(nen)?t une erreur|fields? ha(ve|s) an error|bitte (füllen|korrigieren)|pflichtfeld(er)? (fehlt|fehlen)/i;

/** a VISIBLE "your form needs corrections" notice, or null */
export async function rejectionNotice(page) {
  if (page.isClosed()) return null;
  return page.evaluate((src) => {
    const RE = new RegExp(src, "i");
    if (!document.querySelector("input:not([type=hidden]), textarea, select")) return null; // the form is gone: nothing came back
    const found = new Set();
    for (const el of document.querySelectorAll("[role=alert], [class*=error i], [class*=correction i], [class*=invalid i], [aria-live], div, p, section")) {
      const t = (el.innerText || "").replace(/\s+/g, " ").trim();
      if (!t || t.length > 400 || !RE.test(t)) continue;
      if (!el.offsetParent && getComputedStyle(el).position !== "fixed") continue;
      found.add(t.slice(0, 200));
      if (found.size >= 2) break;
    }
    return [...found][0] || null;
  }, REJECT_TEXT.source).catch(() => null);
}

const lastPart = (url) => { try { return new URL(url).pathname.replace(/\/+$/, '').split('/').pop(); } catch { return ''; } };
/** What the page said before sending: "Merci pour votre candidature : remplissez…" already there proves nothing. */
export async function before(page) {
  return { text: (await page.evaluate(() => document.body?.innerText || "").catch(() => "")) || "", url: page.url(), errors: await visibleErrors(page) };
}

export async function confirmation(page, base = null) {
  if (page.isClosed()) return { ok: false };
  const text = ((await page.evaluate(() => document.body?.innerText || "").catch(() => "")) || "").slice(0, 8000);
  if (ALREADY.test(text)) return { ok: false, already: true };
  const sentence = (x) => text.slice(0, x.index).split(/[.!?\n]/).pop() + x[0] + text.slice(x.index + x[0].length).split(/[.!?\n]/)[0];
  const m = [...text.matchAll(new RegExp(OK_TEXT.source, "gi"))].find((x) => (!base || !base.text.toLowerCase().includes(x[0].toLowerCase())) && !NOT_YET.test(sentence(x)));
  if (m) return { ok: true, how: "text", evidence: m[0] };
  if (OK_URL.test(lastPart(page.url())) && page.url() !== base?.url) return { ok: true, how: "url", evidence: page.url() };
  return { ok: false };
}

/** visible validation messages ("This field is required"...), with the field label when known */
export async function visibleErrors(page) {
  if (page.isClosed()) return [];
  return page.evaluate(() => {
    const RE = /required|invalid|obligatoire|veuillez|please (enter|select|fill|provide|accept|choose)|must be|doit|incorrect|erreur|error/i;
    const out = new Set();
    for (const el of document.querySelectorAll("[role=alert], [class*=error i], [class*=invalid i], [id*=error i], [aria-live]")) {
      const t = (el.innerText || "").replace(/\s+/g, " ").trim();
      if (t && t.length < 200 && RE.test(t) && el.offsetParent) out.add(t);
    }
    return [...out].slice(0, 5);
  }).catch(() => []);
}

/** locate the final submit button; tags it with data-pfe-submit */
export async function findSubmitButton(page) {
  return page.evaluate(({ okRe, badRe }) => {
    const ok = new RegExp(okRe, "i"), bad = new RegExp(badRe, "i");

    const all = [];
    const deep = (root) => { for (const e of root.querySelectorAll("*")) { if (e.matches("button, input[type=submit], [role=button]")) all.push(e); if (e.shadowRoot) deep(e.shadowRoot); } };
    deep(document); // SmartRecruiters: buttons inside web components
    all.forEach((e) => e.removeAttribute("data-pfe-submit"));
    const cands = all.filter((e) => {
      const r = e.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0) || getComputedStyle(e).visibility === "hidden") return false;
      const t = [e.value, e.innerText, e.textContent, e.getAttribute("aria-label"), e.getRootNode().host?.innerText].map((x) => String(x || "").replace(/\s+/g, " ").trim()).find(Boolean) || "";
      return t && ok.test(t) && !bad.test(t);
    });
    if (!cands.length) return null;
    // prefer real submit buttons inside a form, then the lowest one on the page
    const score = (e) => (e.type === "submit" ? 2 : 0) + (e.closest("form") ? 1 : 0) + (e.closest("form")?.querySelectorAll("[data-pfe]").length || 0) * 10; // the form we filled, not the newsletter below it
    cands.sort((a, b) => score(b) - score(a) || b.getBoundingClientRect().top - a.getBoundingClientRect().top);
    const e = cands[0];
    e.setAttribute("data-pfe-submit", "1");
    return { label: [e.value, e.innerText, e.textContent, e.getAttribute("aria-label"), e.getRootNode().host?.innerText].map((x) => String(x || "").replace(/\s+/g, " ").trim()).find(Boolean) || "", disabled: !!e.disabled || e.getAttribute("aria-disabled") === "true", count: cands.length };
  }, { okRe: SUBMIT_LABEL.source, badRe: NOT_SUBMIT.source });
}

/**
 * @param page the tab holding the completed form (already verified: no required field missing)
 * @param {{log:Function, human?:(where:string)=>Promise<boolean>, dry?:boolean, timeoutMs?:number}} o
 */
export async function submitApplication(page, { log = () => {}, human, dry = false, timeoutMs = 90000, onClick = () => {} } = {}) {
  const btnInfo = await findSubmitButton(page);
  if (!btnInfo) return { state: "no-button", reason: "no submit button found on the page" };
  if (btnInfo.disabled) return { state: "blocked-button", reason: `button "${btnInfo.label}" is disabled (something is still missing)`, button: btnInfo.label };
  if (dry) return { state: "dry", button: btnInfo.label, note: `would click "${btnInfo.label}"${btnInfo.count > 1 ? ` (${btnInfo.count} candidates, best one chosen)` : ""}` };

  const base = await before(page);
  const seen = await rejectionNotice(page);
  const host = (() => { try { return new URL(page.url()).host; } catch { return ''; } })();
  const resps = [];
  // Counted when it LEAVES: a site that answers late, or never, may still have received it.
  const onReq = (q) => {
    if (["GET", "HEAD", "OPTIONS"].includes(q.method()) ? !(q.isNavigationRequest() && carries(q)) : isNoise(q.url())) return;
    let nav = false; try { nav = q.isNavigationRequest(); } catch { /* worker */ }
    // the form's own request, not a widget's
    const own = nav || carries(q) || isFinalSubmit(q.method(), q.url(), (q.postData() || '').slice(0, 4000));
    const row = { url: q.url().slice(0, 140), status: 0, method: q.method(), own, near: new URL(q.url()).host === host, at: Date.now() };
    rows.set(q, row); resps.push(row);
  };
  const rows = new Map();
  const onResp = async (r) => {
    const row = rows.get(r.request());
    if (!row) return;
    row.status = r.status(); row.at = Date.now();
    if (!/json/i.test(r.headers()['content-type'] || '')) return;
    const d = await r.json().catch(() => null); // "200 OK" around a refusal
    if (d && ((Array.isArray(d.errors) && d.errors.length) || d.success === false || /^(validation_failed|mail_failed|acceptance_missing|spam|error)$/i.test(d.status))) row.refused = true;
  };
  const onFail = (q) => { const row = rows.get(q); if (row && !row.status) { row.lost = true; row.never = NEVER_LEFT.test(q.failure()?.errorText || ''); row.at = Date.now(); } };
  page.on("request", onReq); page.on("response", onResp); page.on("requestfailed", onFail);
  armedPages.add(page);
  try {
    let clicks = 0;
    onClick(); // from here on it may be sent
    const click = async () => { clicks++; log(`clicking "${btnInfo.label}"`); await robustClick(page, page.locator('[data-pfe-submit="1"]'), 6000).catch((e) => { if (!page.isClosed()) throw e; }); };
    const mine = () => { const own = resps.filter((r) => r.own); return own.length ? own : resps.filter((r) => r.near); };
    await click();
    let deadline = Date.now() + timeoutMs;
    let lastClick = Date.now();
    while (Date.now() < deadline) {
      await page.waitForTimeout(1500);
      if (page.isClosed()) break;
      const c = mine().length ? await confirmation(page, base) : { ok: false }; // no request, nothing sent
      if (c.ok) return { state: "submitted", evidence: `${c.how}: ${c.evidence}`.slice(0, 200), responses: resps.slice(-4) };
      if (c.already) return { state: "unverified", reason: "the site says you had already applied", responses: resps.slice(-4) };
      if (mine().length && !CLOSED.test(base.text) && CLOSED.test(await page.evaluate(() => document.body?.innerText?.slice(0, 3000) || "").catch(() => ""))) return { state: "rejected", reason: "the site says the offer is closed", responses: resps.slice(-4) };
      if (await captchaVisible(page)) {
        const solved = human ? await human("on submit") : false;
        if (!solved) return { state: "needs-you", reason: "CAPTCHA at submit not solved in time", responses: resps.slice(-4) };
        deadline = Date.now() + timeoutMs; lastClick = Date.now();
        continue;
      }
      if (await page.locator("text=/security code|code de s[ée]curit[ée]|verification code/i").first().isVisible().catch(() => false))
        return { state: "needs-you", reason: "the site sent a security code by email: type it in the tab", responses: resps.slice(-4) };
      const all = mine();
      if (all.length && all.every((r) => r.never)) return { state: "failed", reason: "the site could not be reached: nothing was sent", responses: resps.slice(-4) };
      if (all.length && all.every((r) => r.lost || [502, 504].includes(r.status)) && Date.now() - all.at(-1).at > 5000) break; // cut before the answer: it may have arrived
      const bad = all.filter((r) => r.status >= 400);
      if (bad.length === all.length && bad.length && Date.now() - bad[0].at > 3000) return { state: "failed", reason: `submission request returned ${bad[0].status} (${bad[0].url})`, responses: resps.slice(-4) };
      // a corrections notice beats "a request went out": nothing was accepted, the form is still on screen
      const reject = await rejectionNotice(page);
      if (reject && reject !== seen) return { state: "rejected", reason: `the form came back with corrections: ${reject}`.slice(0, 300), responses: resps.slice(-4) };
      const errs = (await visibleErrors(page)).filter((x) => !base.errors.includes(x));
      if (all.length && all.every((r) => r.refused)) return { state: "rejected", reason: (errs.join(" | ") || "the site refused the form").slice(0, 300), responses: resps.slice(-4) };
      const good = all.filter((r) => r.status < 400);
      if (errs.length && !good.length) return { state: "rejected", reason: errs.join(" | ").slice(0, 300), responses: resps.slice(-4) };
      // accepted and the form is gone, only the wording is unknown: no need to wait longer
      if (good.length && good.every((r) => r.status) && Date.now() - good.at(-1).at > 30000) break;
      if (good.length && good[0].status && Date.now() - good[0].at > 10000 && !(await page.locator('[data-pfe]:visible').count().catch(() => 0))) break;
      if (clicks >= 2 && !resps.length && Date.now() - lastClick > 15000) break; // clicked twice, the page sent nothing
      // a CAPTCHA solved earlier sometimes needs one more click, but only if NOTHING went out (never duplicate)
      if (clicks < 2 && !resps.length && Date.now() - lastClick > 20000) { const b = await findSubmitButton(page); if (b && !b.disabled) { await click(); lastClick = Date.now(); } }
    }
    if (page.isClosed()) return { state: "unverified", reason: "the tab was closed just after the click", responses: resps.slice(-4) };
    if (mine().some((r) => !r.never)) return { state: "unverified", reason: "something was sent but the site did not confirm it: look at the tab", responses: resps.slice(-4) };
    return { state: "failed", reason: "clicked submit but nothing was sent", responses: resps.slice(-4) };
  } finally {
    armedPages.delete(page);
    page.off("request", onReq); page.off("response", onResp); page.off("requestfailed", onFail);
  }
}

