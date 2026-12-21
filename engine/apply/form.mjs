/**
 * form.mjs — platform-independent form scanning + filling. NEVER submits.
 * Copied from auto-apply-template/scripts/lib/apply/engine.mjs (proven on Greenhouse, Lever, Ashby, SmartRecruiters,
 * Workday and company sites); only the answer sources changed: answers.mjs (profile + the student's saved answers)
 * and llm-answers.mjs (the student's chosen model, facts only).
 * scan(): every visible field on the page (incl. iframes of the same flow) → descriptors with a stable handle.
 * fillForm(): rule answers → LLM batch for the rest → fill → read back → report rows.
 */
import { ruleAnswer, pickOption, MANUAL, SKIP } from "./answers.mjs";
import { answerQuestions } from "./llm-answers.mjs";

/* buttons we must never click while filling (final submission) */
export const SUBMIT_TEXT = /^\s*(submit|send|apply|apply now|submit application|send application|complete application|finish|finaliser|terminer|envoyer|soumettre|postuler|valider (ma|la) candidature|envoyer (ma|la) candidature|confirm and submit)\b/i;

/** in-page scanner: tags each field with data-pfe and returns descriptors */
const SCAN = () => {
  const out = [];
  if (!document.body) return out; // page mid-navigation (L'Oreal 2026-10-31: body was null)
  let n = +(document.body.dataset.pfeN || 0);
  const txt = (e) => (e?.innerText || e?.textContent || "").replace(/\s+/g, " ").trim();
  const visible = (e) => {
    if (!e.isConnected) return false;
    const s = getComputedStyle(e);
    if (s.display === "none" || s.visibility === "hidden") return ["file", "checkbox", "radio"].includes(e.type) && !!e.closest("form,div")?.offsetParent;
    const r = e.getBoundingClientRect();
    if (["checkbox", "radio"].includes(e.type)) return true;
    // pushed off the page: a trap for robots, never shown to a person
    if (e.type !== "file" && (r.right + scrollX <= 0 || r.bottom + scrollY <= 0)) return false;
    return r.width > 0 && r.height > 0;
  };
  const byIds = (ids) => (ids || "").split(/\s+/).map((id) => txt(document.getElementById(id))).filter(Boolean).join(" ");
  const FIELD = "input:not([type=hidden]), select, textarea";
  const FURNITURE = /^(attach|upload|browse|choose file|select file|parcourir|t[ée]l[ée]charger|joindre|ajouter|enter manually|dropbox|google drive|accepted file|max(imum)? (file )?size|formats? accept)/i;
  const same = (x, e) => x === e || (!!e.name && x.name === e.name && x.type === e.type);
  /** The text written just before the field, going outwards; stops at another field, whose question it would be. */
  const above = (e) => {
    for (let c = e, i = 0; c && c.parentNode && i < 7; i++) {
      const a = c.parentNode;
      if (a.nodeType === 1 && a.matches("fieldset,[role=radiogroup],[role=group]")) {
        const l = a.getAttribute("aria-label") || byIds(a.getAttribute("aria-labelledby")) || txt(a.querySelector("legend"));
        if (l) return { text: l, head: false };
      }
      for (let p = c.previousSibling; p; p = p.previousSibling) {
        if (p.nodeType === 3) { const t = p.textContent.replace(/\s+/g, " ").trim(); if (t.length > 2 && !FURNITURE.test(t)) return { text: t, head: false }; continue; }
        if (p.nodeType !== 1 || /^(SCRIPT|STYLE|TEMPLATE)$/.test(p.tagName)) continue;
        const inside = [...(p.matches(FIELD) ? [p] : p.querySelectorAll(FIELD)), ...(p.tagName === "LABEL" && p.control ? [p.control] : [])];
        if (inside.length) { if (inside.every((x) => same(x, e))) continue; break; }
        const t = txt(p);
        if (t.length > 2 && !FURNITURE.test(t) && p.getClientRects().length) return { text: t.slice(0, 700), head: /^H[1-6]$/.test(p.tagName) };
      }
      if (a.nodeType === 11) { c = a.host; continue; } // out of a web component
      if (a === document.body || a.tagName === "FORM") break;
      c = a;
    }
    return null;
  };
  const question = (e) => {
    const near = above(e);
    if (near && !near.head) return near.text;
    // nearest text that reads like a question for grouped inputs
    for (let a = e.parentElement, i = 0; a && i < 6; a = a.parentElement, i++) {
      const lg = a.querySelector(":scope > legend, :scope > label, :scope > [class*=label i], :scope > [class*=question i], :scope > p, :scope > h3, :scope > h4");
      if (a.matches("fieldset,[role=radiogroup],[role=group]")) {
        const l = a.getAttribute("aria-label") || byIds(a.getAttribute("aria-labelledby")) || txt(a.querySelector("legend"));
        if (l) return l;
      }
      // an option's own label ("Beginner" next to its checkbox) is not the question (Greenhouse language-level groups, Mirakl 2026-12-06)
      const optionLabel = lg && lg.tagName === "LABEL" && lg.control && /^(checkbox|radio)$/.test(lg.control.type);
      if (lg && !optionLabel && !lg.contains(e) && txt(lg).length > 2 && !FURNITURE.test(txt(lg))
        && [...a.querySelectorAll(FIELD)].every((x) => same(x, e))) return txt(lg); // shared with other questions: not this one's
    }
    return e.placeholder ? "" : near?.text || "";
  };
  const labelOf = (e) => {
    let l = (e.labels && [...e.labels].map(txt).join(" ")) || byIds(e.getAttribute("aria-labelledby")) || e.getAttribute("aria-label") || "";
    // generic button-like labels ("Attach", "Upload", "Parcourir") say nothing: use the section's question/heading
    if (!l || /^\*?$/.test(l) || /^(attach|upload|browse|choose file|select file|parcourir|t[ée]l[ée]charger|joindre|ajouter)\b/i.test(l.trim())) l = question(e) || l || e.placeholder || e.getAttribute("data-automation-id") || e.name || "";
    const CURRENCY = /^[*\s]*(EUR|USD|GBP|CHF|MAD|CAD|AED|PLN|SEK|NOK|DKK|€|\$|£)[*\s]*$/; // a currency adornment of a number field is not a label
    if (!l.replace(/[*\s]/g, "") || /^choose a file or drop it here$/i.test(l.trim()) || CURRENCY.test(l.trim())) {
      const up = (x) => x.parentElement || x.getRootNode().host || null;
      for (let x = up(e), i = 0; x && i < 12; x = up(x), i++) {
        const t = (x.innerText || "").replace(/this field is required\.?|ce champ est (obligatoire|requis)\.?|dieses feld ist erforderlich\.?|pflichtfeld\.?|este campo es obligatorio\.?|campo obbligatorio\.?/gi, "").replace(/\s+/g, " ").replace(/^[*\s]+/, "").trim();
        if (CURRENCY.test(t)) continue; // the currency of a number field: the question is further up
        if (/^choose a file/i.test(t)) continue; // the dropzone's own text: the section title is further up
        if (/^(no matches|no results|no options|aucun r[ée]sultat)\b/i.test(t)) continue; // a dropdown's empty state, not the question
        if (t.length >= 3 && t.length <= 400) { l = t + (e.required || /\*/.test(x.innerText || "") ? " *" : ""); break; }
        if (t.length > 400) { l = t.slice(0, 700) + (e.required ? " *" : ""); break; }
      }
    }
    // Workday questionnaires: the dropdown button is labelled "Select One Required" and date parts "Month/Day/Year";
    // the question is the formField container's own label (Accenture/InterDigital/Pernod 2026-11-01: all left empty)
    const wdF = e.closest && e.closest("[data-automation-id^=formField-]");
    if (wdF && (/^\s*(select one|sélectionner|choisir|auswählen)\b/i.test(l) || /^\s*(month|day|year|mm|dd|yyyy|mois|jour|année)\b/i.test(l))) {
      const lab = wdF.querySelector("label, legend");
      const q = ((lab && lab.innerText) || (wdF.innerText || "").split(/\n\s*select one/i)[0]).replace(/\s+/g, " ").replace(/\*\s*$/, "").trim();
      if (q && !/^select one/i.test(q)) l = (/^\s*(month|day|year|mm|dd|yyyy|mois|jour|année)/i.test(l) ? `${q} — ${l.trim()}` : q) + (/required|\*/i.test(l + ((lab && lab.innerText) || "")) ? " *" : "");
    }
    // follow-up fields ("Please specify:", "Explain", "Details") say nothing alone: prefix the question above them
    if (/^(please )?(specify|explain|describe|give details|details?|other)\b[:.]?\s*\*?$/i.test(l.trim())) {
      for (let a = e.parentElement || e.getRootNode().host, i = 0; a && i < 8; a = a.parentElement || a.getRootNode().host, i++) {
        const prev = a.previousElementSibling;
        const pt = prev && (prev.innerText || "").replace(/\s+/g, " ").trim();
        if (pt && pt.length > 8) { l = pt.slice(0, 200) + " — " + l.trim(); break; }
      }
    }
    return l.trim();
  };
  const STAR = /[*✱]\s*$|\((obligatoire|required|requis)\)\s*$/i;
  const req = (e, label) => e.required || e.getAttribute("aria-required") === "true" || STAR.test(label) ||
    [...(e.labels || [])].some((l) => /required/i.test(l.className)); // Ashby marks required with a class
  // pierce open shadow roots (SmartRecruiters oneclick-ui is all web components)
  const els = [];
  const deep = (root) => { for (const e of root.querySelectorAll("*")) { if (e.matches("input, select, textarea, button[aria-haspopup=listbox]") || (e.getAttribute("role") === "combobox" && !e.querySelector("input, select, button[aria-haspopup=listbox]"))) els.push(e); if (e.shadowRoot) deep(e.shadowRoot); } };
  deep(document);
  const groups = {};
  for (const e of els) {
    const type = (e.getAttribute("type") || e.tagName).toLowerCase();
    if (["hidden", "submit", "button", "image", "reset", "search"].includes(type) && e.tagName !== "BUTTON") continue;
    const custom = !["INPUT", "SELECT", "TEXTAREA", "BUTTON"].includes(e.tagName); // <div role=combobox>
    if (e.name === "g-recaptcha-response" || /recaptcha|captcha/i.test(e.id + e.name)) continue;
    if (e.closest("[aria-hidden=true]") && type !== "file") continue;
    if (!visible(e)) continue;
    if (!e.dataset.pfe) e.dataset.pfe = "f" + (++n);
    const id = e.dataset.pfe;
    if (type === "radio" || (type === "checkbox" && e.name && document.querySelectorAll(`input[type=checkbox][name="${CSS.escape(e.name)}"]`).length > 1)) {
      const g = e.name || id;
      const optLabel = (e.labels && txt(e.labels[0])) || e.getAttribute("aria-label") || (e.nextSibling?.nodeType === 3 && e.nextSibling.textContent.trim()) || e.value;
      if (!groups[g]) { groups[g] = { fid: id, kind: type === "radio" ? "radio" : "checkbox-group", label: question(e) || e.name, required: STAR.test(question(e)) || !!e.closest("[aria-required=true]"), options: [], optionIds: [], checked: [] }; out.push(groups[g]); }
      if (e.required) groups[g].required = true;
      if (e.dataset.pfeUser) groups[g].user = true;
      if (e.dataset.pfeSet) groups[g].set = true;
      groups[g].options.push(optLabel); groups[g].optionIds.push(id); if (e.checked) groups[g].checked.push(optLabel);
      continue;
    }
    // file inputs: the id/name ("resume", "cover_letter") is often the only reliable hint
    const label = labelOf(e) + (type === "file" ? ` [${[e.id, e.name, e.getAttribute("data-automation-id")].filter(Boolean).join(" ")}]` : "");
    const combobox = e.getAttribute("role") === "combobox" || e.getAttribute("aria-autocomplete") === "list" || /select__input/.test(e.className) || e.tagName === "BUTTON";
    const kind = custom ? "listbox" : e.tagName === "SELECT" ? "select" : e.tagName === "TEXTAREA" ? "textarea" : e.tagName === "BUTTON" ? "listbox" : type === "file" ? "file" : type === "checkbox" ? "checkbox" : combobox ? "combobox" : "text";
    out.push({
      fid: id, kind, inputType: type, domId: e.id || undefined, label, required: req(e, label), maxLength: e.maxLength > 0 ? e.maxLength : undefined,
      options: kind === "select" ? [...e.options].map((o) => o.text.trim()).filter(Boolean) : undefined,
      placeholder: e.placeholder || undefined, user: !!e.dataset.pfeUser, set: !!e.dataset.pfeSet,
      // chosen by the site, not by the student or the app: a default ("Afghane", "France"), not an answer
      untouched: kind === "select" && !e.dataset.pfeUser && !e.dataset.pfeSet,
      value: kind === "checkbox" ? e.checked : kind === "listbox" ? txt(e) : e.value || (() => {
        for (let a = e.parentElement || e.getRootNode().host, i = 0; a && i < 6; a = a.parentElement || a.getRootNode().host, i++) {
          const tag = (a.shadowRoot || a).querySelector?.("[class*=tag-label], [class*=tags-list] [class*=tag]");
          if (tag && (tag.textContent || "").trim()) return (tag.textContent || "").trim();
        }
        return "";
      })(),
    });
  }
  // ARIA radio groups built from custom elements (SmartRecruiters <spl-radio role=radio> inside <fieldset role=radiogroup>): no <input>
  const groupsAria = [];
  const deepRg = (root) => { for (const x of root.querySelectorAll("*")) { if (x.getAttribute("role") === "radiogroup") groupsAria.push(x); if (x.shadowRoot) deepRg(x.shadowRoot); } };
  deepRg(document);
  for (const g of groupsAria) {
    const host = g.getRootNode().host;
    // the options are slotted: light-DOM children of the host element, not inside the fieldset
    const radios = [...g.querySelectorAll("[role=radio]"), ...(host ? host.querySelectorAll("[role=radio]") : [])];
    if (!radios.length || radios.some((r) => r.tagName === "INPUT") || g.querySelector("input[type=radio]")) continue;
    const label = (g.getAttribute("aria-label") || byIds(g.getAttribute("aria-labelledby")) || txt(g.querySelector("legend")) || (host?.innerText || "").split("\n").map((t) => t.trim()).filter(Boolean)[0] || "").trim();
    const optOf = (r) => (r.getAttribute("label") || r.innerText || r.textContent || r.getAttribute("aria-label") || r.shadowRoot?.textContent || "").replace(/\s+/g, " ").trim();
    const opts = radios.map(optOf);
    const ids = radios.map((r) => { if (!r.dataset.pfe) r.dataset.pfe = "f" + (++n); return r.dataset.pfe; });
    out.push({ fid: ids[0], kind: "radio", inputType: "radio", label, required: /\*\s*$/.test(label) || g.getAttribute("aria-required") === "true", options: opts, optionIds: ids,
      checked: radios.filter((r) => r.getAttribute("aria-checked") === "true").map(optOf) });
  }
  document.body.dataset.pfeN = n;
  return out;
};

/**
 * click that survives page furniture: a chatbot widget (Joveo "Chatbot" iframe on Western Digital), a cookie banner or a loader
 * sitting on top of the button swallows the click. Normal click first; if it times out, remove the covering widgets and retry,
 * then fall back to the element's own click(). Same click, same network guard: only the obstruction goes away.
 */
export async function robustClick(page, loc, timeout = 5000) {
  try { return await loc.first().click({ timeout }); } catch (e) {
    await page.evaluate(() => {
      for (const sel of ["#joveo-web-widget-container", "iframe[title=Chatbot]", "[id*=chatbot i]", "[class*=chat-widget i]", "[id*=onetrust-banner]", "#onetrust-consent-sdk", "[class*=cookie-banner i]"])
        document.querySelectorAll(sel).forEach((n) => n.remove());
    }).catch(() => {});
    await page.waitForTimeout(500);
    try { return await loc.first().click({ timeout }); } catch (e2) {
      const ok = await loc.first().evaluate((el) => { el.scrollIntoView({ block: "center" }); el.click(); return true; }).catch(() => false);
      if (!ok) throw e2;
    }
  }
}

export async function scan(page) { return page.evaluate(SCAN); }

/** find a visible button whose text matches re (piercing open shadow roots), tag it data-pfe-btn="<tag>"; returns its label */
export async function deepButton(page, re, tag, bad = /$^/) {
  return page.evaluate(({ src, badSrc, tag }) => {
    const ok = new RegExp(src, "i"), no = new RegExp(badSrc, "i");
    const all = [];
    const deep = (root) => { for (const e of root.querySelectorAll("*")) { if (e.matches("button, input[type=submit], [role=button]")) all.push(e); if (e.shadowRoot) deep(e.shadowRoot); } };
    deep(document);
    for (const e of all) if (e.getAttribute("data-pfe-btn") === tag) e.removeAttribute("data-pfe-btn");
    const hit = all.filter((e) => {
      const r = e.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0) || (e.checkVisibility && !e.checkVisibility({ visibilityProperty: true }))) return false;
      const t = [e.value, e.innerText, e.textContent, e.getAttribute("aria-label"), e.getRootNode().host?.innerText].map((x) => String(x || "").replace(/\s+/g, " ").trim()).find(Boolean) || "";
      return t && ok.test(t) && !no.test(t);
    }).sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top)[0];
    if (!hit) return null;
    hit.setAttribute("data-pfe-btn", tag);
    return { label: [hit.value, hit.innerText, hit.textContent, hit.getAttribute("aria-label"), hit.getRootNode().host?.innerText].map((x) => String(x || "").replace(/\s+/g, " ").trim()).find(Boolean) || "", disabled: !!hit.disabled || hit.getAttribute("aria-disabled") === "true" };
  }, { src: re.source, badSrc: bad.source, tag });
}

// option labels slotted into a web component (SmartRecruiters spl-dropdown-item): the text is on the shadow host
const texts = (loc) => loc.evaluateAll((els) => els.map((x) => [x.innerText, x.textContent, x.getRootNode().host?.innerText, x.getRootNode().host?.textContent].map((t) => String(t || "").replace(/\s+/g, " ").trim()).find(Boolean) || "")).catch(() => []);

async function comboOptions(page, loc) {
  await loc.click({ timeout: 4000 }).catch(() => {});
  await page.waitForTimeout(500);
  let opts = await texts(page.locator("[role=option]:visible"));
  if (!opts.filter(Boolean).length) { await page.waitForTimeout(1200); opts = await texts(page.locator("[role=option]:visible")); }
  await page.keyboard.press("Escape").catch(() => {});
  return [...new Set(opts.map((s) => s.trim()).filter(Boolean))].slice(0, 120);
}

async function setValue(page, f, value) {
  const loc = page.locator(`[data-pfe="${f.fid}"]`);
  switch (f.kind) {
    case "text": case "textarea": {
      const v = String([].concat(value)[0]);
      try { await loc.fill(v, { timeout: 3000 }); }
      catch { // masked inputs (dates "MM/YYYY") refuse fill(): type it like a person
        await loc.click({ timeout: 3000 }).catch(() => {});
        await loc.press("Control+A").catch(() => {});
        await loc.pressSequentially(v, { delay: 25, timeout: 6000 });
      }
      // location autocompletes (Lever .dropdown-location, others role=option): the typed city counts only once a suggestion is picked (Pigment 2026-12-06)
      if (/location|localisation|city|ville/i.test(f.label || "")) {
        await page.waitForTimeout(1500);
        const sug = page.locator(".dropdown-location:visible, [role=option]:visible");
        // some widgets search on key events only: type it like a person when fill() showed no suggestion
        if (!(await sug.count())) { await loc.fill("").catch(() => {}); await loc.pressSequentially(v, { delay: 40 }).catch(() => {}); await page.waitForTimeout(2000); }
        const st = await texts(sug);
        const pick = st.length ? pickOption(st, v) : null;
        if (pick) { await sug.nth(st.indexOf(pick)).click({ timeout: 3000 }).catch(() => {}); await page.waitForTimeout(400); return /\S/.test(await loc.inputValue({ timeout: 2000 }).catch(() => "")); }
      }
      await loc.blur().catch(() => {});
      // Workday re-renders the input after blur: our data-pfe tag is gone and a bare inputValue() waited 30 s per field
      // (HP 2026-11-01: 5 fields = 2.5 min, then reported as missing although they were filled). The next pass re-checks it.
      let got = await loc.inputValue({ timeout: 2000 }).catch(() => null);
      // re-rendered: our tag is gone but Workday keeps the element id (legalName--firstName…) → read it there (Pernod 2026-11-01: all filled, all reported failed)
      if (got === null && f.domId) got = await page.locator(`[id="${f.domId.replace(/"/g, '\\"')}"]`).first().inputValue({ timeout: 2000 }).catch(() => null);
      if (got === null) return false;
      // searchable dropdown that looks like a text box (Workday "Country/Region Phone Code" on HP): typed text only filters a list
      // Enter inside a <form> submits it: only for widgets outside any form
      if (got !== v && (await page.locator("[role=option]:visible").count()) === 0 && /code|country|pays|region/i.test(f.label || "") && (await loc.evaluate((e) => !e.closest("form")).catch(() => false))) {
        await loc.fill(String(v).split(/[ (]/)[0], { timeout: 2000 }).catch(() => {});
        await loc.press("Enter").catch(() => {});
        await page.waitForTimeout(1200);
      }
      const opts = page.locator("[role=option]:visible");
      if (got !== v && (await opts.count())) {
        const t = await texts(opts), pick = pickOption(t, v) || t.find((x) => x.toLowerCase().includes(String(v).split(/[ (]/)[0].toLowerCase()));
        if (pick) { await opts.nth(t.indexOf(pick)).click({ timeout: 3000 }).catch(() => {}); await page.keyboard.press("Escape").catch(() => {}); return true; }
        await page.keyboard.press("Escape").catch(() => {});
      }
      // phone widgets reformat ("+212 659-679349"): compare digits
      return f.inputType === "tel" ? got.replace(/\D/g, "").endsWith(v.replace(/\D/g, "").slice(-9)) : got.trim().toLowerCase() === v.trim().toLowerCase(); // sites that write in capitals took the value
    }
    case "select": {
      const opt = pickOption(f.options, value) || value;
      await loc.selectOption({ label: opt }, { timeout: 5000 });
      return true;
    }
    case "combobox": case "listbox": {
      // value may be a list of candidates ("Morocco", "Maroc"): type each until the filtered list offers a match
      for (const cand of [].concat(value)) {
        await robustClick(page, loc, 3000); // chat widgets / banners over the field would swallow a plain click
        if (f.kind === "combobox") { await loc.fill("").catch(() => {}); await loc.pressSequentially(String(cand).slice(0, 40), { delay: 25 }); }
        await page.waitForTimeout(900);
        const opts = page.locator("[role=option]:visible");
        const optTexts = await texts(opts);
        const pick = pickOption(optTexts, cand);
        if (pick) { await opts.nth(optTexts.indexOf(pick)).click({ timeout: 4000 }); return true; }
        await page.keyboard.press("Escape").catch(() => {});
      }
      // no matching suggestion: never the first one by default (it made "Mines de Nancy" out of "Mines de Rabat")
      if (f.kind === "combobox") await loc.fill("").catch(() => {});
      return false;
    }
    case "radio": case "checkbox-group": {
      const wants = [].concat(value);
      let ok = false;
      for (const w of wants) {
        const pick = pickOption(f.options, w);
        if (!pick) continue;
        const el = page.locator(`[data-pfe="${f.optionIds[f.options.indexOf(pick)]}"]`);
        // custom-styled radios hide the input: try the input, then its <label for>, then the wrapping label/button
        await el.check({ force: true, timeout: 3000 }).catch(() => {});
        if (!(await el.isChecked().catch(() => false))) await robustClick(page, el, 3000).catch(() => {}); // ARIA radios (spl-radio): the element itself takes the click
        if (!(await el.isChecked().catch(() => false))) {
          const id = await el.getAttribute("id");
          const lab = id ? page.locator(`label[for="${id}"]`) : null;
          if (lab && (await lab.count())) await lab.first().click({ timeout: 3000 }).catch(() => {});
          else await el.locator("xpath=ancestor::label[1] | ancestor::*[@role='radio' or self::button][1]").first().click({ timeout: 3000 }).catch(() => {});
        }
        ok = await el.isChecked().catch(() => false);
      }
      return ok;
    }
    case "checkbox": {
      // single checkbox = yes/no question or consent: "Yes"/"Oui"/true → ticked, "No"/false → unticked
      const want = value === true || /^(yes|oui|true|y|1)$/i.test(String(value).trim());
      // Ashby-style yes/no: [Yes][No] toggle buttons (aria-pressed) drive a hidden checkbox
      const toggles = loc.locator("xpath=..").locator("button[aria-pressed]");
      if ((await toggles.count()) >= 2) {
        const texts = (await toggles.allInnerTexts()).map((t) => t.trim());
        const pick = pickOption(texts, want ? "Yes" : "No");
        if (!pick) return false;
        const btn = toggles.nth(texts.indexOf(pick));
        // aria-pressed buttons are TOGGLES: clicking the one already pressed clears the answer (Ashby + Perplexity 2026-10-31:
        // the second fill pass un-selected "Yes" and the form was submitted with 'Missing entry for required field')
        if ((await btn.getAttribute("aria-pressed")) !== "true") await btn.click({ timeout: 3000 });
        return (await btn.getAttribute("aria-pressed")) === "true";
      }
      if ((await loc.isChecked()) !== want) {
        await loc.setChecked(want, { force: true, timeout: 3000 }).catch(() => {});
        if ((await loc.isChecked()) !== want) {
          const id = await loc.getAttribute("id");
          const lab = id ? page.locator(`label[for="${id}"]`) : null;
          if (lab && (await lab.count())) await lab.first().click({ timeout: 3000 }).catch(() => {});
          else await loc.locator("xpath=ancestor::label[1]").first().click({ timeout: 3000 }).catch(() => {});
        }
      }
      return (await loc.isChecked()) === want;
    }
    case "file":
      await loc.setInputFiles(value, { timeout: 10000 });
      return true;
  }
  return false;
}

const show = (v) => (typeof v === "string" ? (v.length > 90 ? v.slice(0, 87) + "…" : v) : JSON.stringify(v));

/**
 * Fill everything we can on the current page. Returns report rows.
 * ctx: {profile, bank, offer, lang, cvPath, emailBody, password, cacheFile, only?: (f)=>bool}
 */
/** click "Enter manually" in the cover-letter section so its textarea exists */
async function openCoverLetterText(page) {
  const n = await page.evaluate(() => {
    let c = 0;
    for (const b of document.querySelectorAll("button, a, [role=button]")) {
      if (!/^\s*enter manually\s*$/i.test(b.textContent || "") || b.dataset.pfeCl) continue;
      // nearest ancestor that names its section: only a cover-letter one counts (resume has its own "Enter manually")
      for (let el = b.parentElement, i = 0; el && i < 6; i++, el = el.parentElement) {
        const t = (el.textContent || "").slice(0, 160);
        if (/cover letter|lettre de motivation/i.test(t) && !/resume|\bcv\b/i.test(t)) { b.dataset.pfeCl = "1"; c++; break; }
        if (/resume|\bcv\b|curriculum/i.test(t)) break;
      }
    }
    return c;
  }).catch(() => 0);
  if (n) {
    await page.locator("[data-pfe-cl='1']").first().click({ timeout: 4000 }).catch(() => {});
    await page.locator("[data-pfe-cl='1']").evaluateAll((els) => els.forEach((e) => (e.dataset.pfeCl = "2"))).catch(() => {});
    await page.waitForTimeout(600);
  }
}

const PLACEHOLDER = /^\s*(select|choose|please|s[ée]lectionn|choisi|veuillez|--|—|aucun)/i;

/** While the app types: a form cannot be submitted from the page itself (Enter, a site script). Also notes which choices
 * the student makes by hand later, to tell them from the site's defaults. */
export const hold = (page, on) => page.evaluate((on) => {
  if (!window.__pfeHold) {
    window.__pfeHold = { on: false };
    window.addEventListener("submit", (e) => { if (window.__pfeHold.on) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);
    for (const ev of ["input", "change"]) window.addEventListener(ev, (e) => { const t = e.composedPath()[0]; if (e.isTrusted && !window.__pfeHold.on && t.dataset) t.dataset.pfeUser = "1"; }, true);
  }
  window.__pfeHold.on = on;
}, on).catch(() => {});

/** An application asks who you are: a CV, or an email with a name, phone or message. A search box or newsletter does not. */
export function isApplication(fields, min = 3) {
  const has = (re) => fields.some((f) => re.test(f.label || "") || re.test(f.domId || ""));
  if (fields.some((f) => f.kind === "file")) return true;
  const mail = fields.some((f) => f.inputType === "email") || has(/e-?mail|courriel/i);
  return mail && fields.length >= min && has(/\bnom\b|pr[ée]nom|name|phone|t[ée]l[ée]phone|motivation|message/i);
}

export async function fillForm(page, ctx, { passes = 2 } = {}) {
  const rows = [];
  const done = new Set();
  for (let pass = 0; pass < passes; pass++) {
    await openCoverLetterText(page); // Greenhouse: cover letter section offers Attach / Enter manually; we type the letter
    const fields = (await scan(page)).filter((f) => !done.has(f.fid) && (!ctx.only || ctx.only(f)));
    if (!fields.length) break;
    for (const f of fields) if (f.kind === "combobox" || f.kind === "listbox") f.options = await comboOptions(page, page.locator(`[data-pfe="${f.fid}"]`));
    const plan = [], llmQs = [];
    for (const f of fields) {
      // keep what a site pre-filled (e.g. from a profile) unless it's empty
      const box = ["checkbox", "radio", "checkbox-group", "file"].includes(f.kind);
      const full = f.checked ? f.checked.length > 0 : f.kind === "checkbox" ? f.value : !!String(f.value || "").trim();
      const kept = f.user ? full || !f.required // the student's own choice, an emptied field or an unticked box included
        : box ? ctx.inPlace && full && (f.set || f.kind === "file")
        : full && !f.untouched && !(["select", "listbox", "combobox"].includes(f.kind) && PLACEHOLDER.test(f.value)) && !/^\+\d{1,3}$/.test(String(f.value).trim());
      if (kept) {
        // ctx.inPlace: a refill on the same tab, so the value is the earlier fill's or the student's own edit, kept as is
        rows.push({ label: f.label, kind: f.kind, value: show(f.checked ? f.checked.join(", ") : f.kind === "file" ? String(f.value).split(/[\\/]/).pop() : f.value), source: ctx.inPlace ? "already filled (kept)" : "pre-filled by site", ok: true }); done.add(f.fid); continue;
      }
      const a = ruleAnswer(f, ctx);
      if (a) plan.push({ f, ...a });
      else if (f.label) llmQs.push(f);
      else rows.push({ label: "(unlabelled " + f.kind + ")", kind: f.kind, value: null, source: "skipped: no label", ok: !f.required, required: f.required });
    }
    if (llmQs.length) {
      const keyOf = (f) => `${f.kind}:${f.label}`.slice(0, 160);
      try {
        if (!ctx.llmCfg) throw new Error("no AI model chosen");
        const ans = await answerQuestions(llmQs.map((f) => ({ key: keyOf(f), label: f.label, kind: f.kind, required: f.required, options: f.options })), ctx);
        for (const f of llmQs) {
          const a = ans[keyOf(f)];
          plan.push(a?.value == null ? { f, value: f.required ? MANUAL : SKIP, source: `llm: ${a?.reason || "no answer"}` } : { f, value: a.value, source: "ai (from your profile)" });
        }
      } catch (e) {
        for (const f of llmQs) plan.push({ f, value: f.required ? MANUAL : SKIP, source: "llm failed: " + e.message.slice(0, 80) });
      }
    }
    // Files first: uploading the CV makes Lever/Ashby parse it and rewrite fields in the background, which wiped a typed
    // LinkedIn URL (Pigment 2026-12-06). Attach, give the parser time, then type the rest.
    const isFile = (x) => x.f.kind === "file" && typeof x.value === "string";
    plan.sort((a, b) => isFile(b) - isFile(a));
    let uploaded = false;
    for (const { f, value, source } of plan) {
      if (uploaded && f.kind !== "file") { await page.waitForTimeout(3500); uploaded = false; }
      if (f.kind === "file" && typeof value === "string") uploaded = true;
      done.add(f.fid);
      if (value === MANUAL) { rows.push({ fid: f.fid, label: f.label, kind: f.kind, options: f.options, value: null, source: "MANUAL: " + source.replace(/^MANUAL: /, ""), ok: false, required: f.required }); continue; }
      if (value === SKIP || value == null || value === "") { rows.push({ label: f.label, kind: f.kind, value: null, source: "left empty: " + source, ok: !f.required, required: f.required }); continue; }
      let ok = false, err = null;
      try { ok = await setValue(page, f, value); } catch (e) { err = e.message.split("\n")[0].slice(0, 100); }
      if (ok) await page.locator(`[data-pfe="${f.fid}"]`).evaluate((e) => { e.dataset.pfeSet = "1"; }, null, { timeout: 1000 }).catch(() => {});
      rows.push({ fid: f.fid, label: f.label, kind: f.kind, options: f.options, value: f.kind === "file" ? String(value).split(/[\\/]/).pop() : show(value), source, ok, ...(err ? { error: err } : {}), required: f.required });
    }
    await page.waitForTimeout(800); // conditional fields appear after answers → second pass picks them up
  }
  // a field that failed in pass 1 but shows its value in pass 2 (re-rendered input, same label) is filled: drop the stale failure
  for (let i = rows.length - 1; i >= 0; i--) if (!rows[i].ok && rows[i].value != null && rows.some((r, j) => j > i && r.ok && r.label === rows[i].label && r.value != null)) rows.splice(i, 1);
  // the site's own verdict: validation messages still shown next to a field mean it did NOT take the value
  for (const { fid, msg } of await siteErrors(page)) {
    const row = rows.find((r) => r.fid === fid);
    if (row) Object.assign(row, { ok: false, error: `site says: ${msg}` });
  }
  return rows;
}

async function siteErrors(page) {
  return page.evaluate(() => {
    const RE = /this field is required|is required|required field|please (accept|enter|select|fill|provide|choose)|invalid|obligatoire|veuillez|champ requis/i;
    const out = [];
    for (const el of document.querySelectorAll("[class*=error i], [role=alert], [aria-live], .helper-text, [id*=error i]")) {
      const t = (el.innerText || "").trim();
      if (!t || t.length > 140 || !RE.test(t) || !el.offsetParent) continue;
      let field = null;
      for (let a = el.parentElement, i = 0; a && i < 5 && !field; a = a.parentElement, i++) field = a.querySelector("[data-pfe]");
      if (field) out.push({ fid: field.dataset.pfe, msg: t.split("\n")[0] });
    }
    return out;
  }).catch(() => []);
}

/** visible challenge that needs a human (invisible reCAPTCHA v3/enterprise is not a challenge) */
export async function captchaVisible(page) {
  return page.evaluate(() => {
    // reCAPTCHA pre-loads its challenge frame hidden/off-screen: only a frame actually displayed counts
    const vis = (e) => {
      const r = e.getBoundingClientRect();
      return r.width > 30 && r.height > 30 && r.top > -500 && r.left > -500 &&
        (e.checkVisibility ? e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : true);
    };
    // a ticked "I am not a robot" leaves its token in the page: nothing more to do
    const solved = [...document.querySelectorAll("[name=g-recaptcha-response], [name=h-captcha-response], [name=cf-turnstile-response]")].some((e) => e.value);
    if (!solved && [...document.querySelectorAll("iframe")].some((f) => /captcha-delivery|hcaptcha\.com\/captcha|recaptcha\/(api2|enterprise)\/bframe|challenges\.cloudflare|recaptcha\/(api2|enterprise)\/anchor.*size=normal/.test(f.src) && vis(f))) return true;
    // Cloudflare's full-page check (Indeed 2026-10-30): its widget sits in a closed shadow root, so only the page text shows it
    return /additional verification required|verify you are human|v[ée]rifi(ez|cation)[^.]{0,40}(humain|human)|checking your browser|just a moment\.\.\./i.test(document.body?.innerText?.slice(0, 1500) || "");
  }).catch(() => false);
}

export const CLOSED = /page you are looking for doesn.t exist|no longer (accepting|available|open)|job (is )?(closed|expired)|position (has been )?(filled|closed)|couldn.t find anything here|page (not found|introuvable)|^\s*404\b|(error|erreur|page) 404|404 (not found|error|page)|offre (n.est plus|expir[ée]e|cl[ôo]tur[ée]e)|this job (has )?expired|this job ad (has )?expired|job ad has expired|this posting (has )?(expired|been removed)|diese stelle (ist )?(nicht mehr|abgelaufen)|(offre|poste|annonce)[^.\n]{0,40} n.est plus disponible|n.existe plus|offre d.emploi a expir[ée]|n.accepte plus (de )?candidatures|has expired on indeed/i;
export async function postingClosed(page) {
  const t = await page.evaluate(() => document.body?.innerText?.slice(0, 3000) || "").catch(() => "");
  return CLOSED.test(t);
}
