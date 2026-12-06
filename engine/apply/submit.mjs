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
import { armedPages } from './browser.mjs';
import { robustClick, captchaVisible } from './form.mjs';

const SUBMIT_LABEL = /^\s*(submit( (my |your )?application)?|send( (my |your )?application)?|apply( now)?|complete( application)?|finish|envoyer( (ma|la|votre))?( candidature)?|soumettre( (ma|la))?( candidature)?|postuler|valider( (ma|la))?( candidature)?|terminer|finaliser|confirmer|(bewerbung )?absenden|(jetzt )?bewerben|einreichen|senden|enviar( solicitud)?|invia( candidatura)?)\s*$/i;
const NOT_SUBMIT = /linkedin|indeed|google|facebook|autofill|resume|upload|attach|save|draft|back|retour|cancel|annuler|cookie|share|partager|add|ajouter|remove|supprimer/i;
const OK_TEXT = /vous avez d[ée]j[àa] postul|thank you for (applying|your (application|interest))|(application|candidature)s? (has been |was |is )?(successfully )?(submitted|received|sent|envoy[ée]e?|re[cç]ue?)|successfully (submitted|applied)|we('ve| have) received your application|your application (has been )?(submitted|sent|received)|merci (pour|de) votre (candidature|postulation)|votre candidature a (bien )?[ée]t[ée]|candidature (bien )?(envoy|enregistr)|application complete/i;
const OK_URL = /\/(confirmation|confirmed|thank-?you|thanks|success|submitted|merci|applied)(\/|\?|$|-)/i;
const NOISE = /analytics|track|collect|metrics|sentry|datadog|segment|hotjar|gtm|doubleclick|google|captcha|recaptcha|hcaptcha|datadome|cdn-cgi|consent|cookie|beacon|telemetry|rum\b|log(ging)?\b|linkedin\.com|indeed\.com|seek\.com|facebook\.com|talentwidgets/i;
// the form came BACK with corrections (Ashby "Your form needs corrections / Missing entry for required field",
// Lever "please correct…", FR/DE equivalents): the application did NOT go through, whatever the API answered with.
// Without this, a 200 on the site's submit API was recorded "unverified" = may have been sent, never retried.
export const REJECT_TEXT = /your form needs corrections|form needs corrections|missing entry for required field|please (correct|fix|complete) the (following|required|highlighted|fields)|please correct the (following|errors)|fill out all required|must fix the following|corrigez les champs|champs obligatoires (manquants|suivants)|veuillez (corriger|completer)|bitte (füllen|korrigieren)|pflichtfeld(er)? (fehlt|fehlen)/i;

/** a VISIBLE "your form needs corrections" notice, or null */
export async function rejectionNotice(page) {
  if (page.isClosed()) return null;
  return page.evaluate((src) => {
    const RE = new RegExp(src, "i");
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

export async function confirmation(page) {
  if (page.isClosed()) return { ok: false };
  const text = ((await page.evaluate(() => document.body?.innerText || "").catch(() => "")) || "").slice(0, 8000);
  const m = text.match(OK_TEXT);
  if (m) return { ok: true, how: "text", evidence: m[0] };
  if (OK_URL.test(page.url())) return { ok: true, how: "url", evidence: page.url() };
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
    const score = (e) => (e.type === "submit" ? 2 : 0) + (e.closest("form") ? 1 : 0);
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
export async function submitApplication(page, { log = () => {}, human, dry = false, timeoutMs = 90000 } = {}) {
  const btnInfo = await findSubmitButton(page);
  if (!btnInfo) return { state: "no-button", reason: "no submit button found on the page" };
  if (btnInfo.disabled) return { state: "blocked-button", reason: `button "${btnInfo.label}" is disabled (something is still missing)`, button: btnInfo.label };
  if (dry) return { state: "dry", button: btnInfo.label, note: `would click "${btnInfo.label}"${btnInfo.count > 1 ? ` (${btnInfo.count} candidates, best one chosen)` : ""}` };

  const resps = [];
  const onResp = (r) => {
    const q = r.request();
    if (!["POST", "PUT"].includes(q.method()) || NOISE.test(q.url())) return;
    resps.push({ url: q.url().slice(0, 140), status: r.status(), method: q.method() });
  };
  page.on("response", onResp);
  armedPages.add(page);
  try {
    let clicks = 0;
    const click = async () => { clicks++; log(`clicking "${btnInfo.label}"`); await robustClick(page, page.locator('[data-pfe-submit="1"]'), 6000); };
    await click();
    let deadline = Date.now() + timeoutMs;
    let lastClick = Date.now();
    while (Date.now() < deadline) {
      await page.waitForTimeout(1500);
      if (page.isClosed()) break;
      const c = await confirmation(page);
      if (c.ok) return { state: "submitted", evidence: `${c.how}: ${c.evidence}`.slice(0, 200), responses: resps.slice(-4) };
      if (await captchaVisible(page)) {
        const solved = human ? await human("on submit") : false;
        if (!solved) return { state: "needs-you", reason: "CAPTCHA at submit not solved in time", responses: resps.slice(-4) };
        deadline = Date.now() + timeoutMs; lastClick = Date.now();
        continue;
      }
      if (await page.locator("text=/security code|code de s[ée]curit[ée]|verification code/i").first().isVisible().catch(() => false))
        return { state: "needs-you", reason: "the site sent a security code by email: type it in the tab", responses: resps.slice(-4) };
      const bad = resps.filter((r) => r.status >= 400);
      if (bad.length) return { state: "failed", reason: `submission request returned ${bad[0].status} (${bad[0].url})`, responses: resps.slice(-4) };
      // a corrections notice beats "a request went out": nothing was accepted, the form is still on screen
      const reject = await rejectionNotice(page);
      if (reject) return { state: "rejected", reason: `the form came back with corrections: ${reject}`.slice(0, 300), responses: resps.slice(-4) };
      const errs = await visibleErrors(page);
      const good = resps.filter((r) => r.status < 400);
      if (errs.length && !good.length) return { state: "rejected", reason: errs.join(" | ").slice(0, 300), responses: resps.slice(-4) };
      // a CAPTCHA solved earlier sometimes needs one more click, but only if NO submission request went out (never duplicate)
      if (clicks < 2 && !good.length && Date.now() - lastClick > 20000) { const b = await findSubmitButton(page); if (b && !b.disabled) { await click(); lastClick = Date.now(); } }
    }
    const good = resps.filter((r) => r.status < 400);
    if (good.length) return { state: "unverified", reason: "a submission request succeeded but no confirmation page/message was recognised", responses: resps.slice(-4) };
    return { state: "failed", reason: "clicked submit but nothing was sent", responses: resps.slice(-4) };
  } finally {
    armedPages.delete(page);
    page.off("response", onResp);
  }
}

