// Build DOM without innerHTML: every string becomes a text node, so scraped data can't inject markup.
export function h(tag, attrs = {}, ...children) {
  const el = tag === 'svg' || tag === 'path' ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.setAttribute('class', v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

// Lucide-style stroke icon from path data (copied from lucide-static, no runtime package).
export function icon(d) {
  return h('svg', { viewBox: '0 0 24 24', fill: 'none', 'stroke-width': '1.6', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
    h('path', { d }));
}

let toastTimer;
export function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg; el.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, 4000);
}

/** A screen whose data did not load: say so and offer a retry, never an endless "…". */
export function loadError(retry, msg) {
  return h('div', { class: 'card load-error', role: 'alert' },
    h('b', {}, msg || (document.documentElement.lang === 'en' ? 'This screen could not load.' : 'Impossible de charger cet écran.')),
    h('button', { class: 'btn', type: 'button', onclick: retry }, document.documentElement.lang === 'en' ? 'Try again' : 'Réessayer'));
}

// Engine messages are English; in the French UI the common ones are shown in French.
const FR = [
  [/mailbox not set up/i, 'Boîte mail non configurée : ajoutez-la dans Réglages.'],
  [/no CV uploaded/i, 'Aucun CV : ajoutez-le dans Réglages.'],
  [/choose an AI model first/i, 'Choisissez d’abord un modèle d’IA dans Réglages.'],
  [/No API key saved for the AI model/i, 'Aucune clé d’IA enregistrée : ajoutez-la dans Réglages.'],
  [/AI service refused this API key/i, 'Le service d’IA refuse cette clé.'],
  [/this offer link cannot be opened/i, 'Ce lien ne peut pas être ouvert depuis l’application.'],
  [/the form is not open/i, 'Le formulaire n’est plus ouvert : remplissez-le à nouveau.'],
  [/fetch failed|aborted|timed? ?out/i, 'Pas de connexion, ou le service ne répond pas.'],
  [/^busy: /i, 'Une autre tâche est en cours, patientez un instant.'],
];
const friendly = (m) => (document.documentElement.lang === 'en' ? m : (FR.find(([re]) => re.test(m)) || [null, m])[1]);

export async function call(method, args) {
  try { return await window.tach.call(method, args); }
  catch (e) { toast(friendly(String(e.message || e).replace(/^Error invoking remote method 'api': Error: /, ''))); throw e; }
}
