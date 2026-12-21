import { h, icon, call } from './dom.js';
import { t, setLang, getLang } from './i18n.js';
import * as accueil from './views/accueil.js';
import * as wizard from './views/wizard.js';
import * as contacts from './views/contacts.js';
import * as suivi from './views/suivi.js';
import * as offres from './views/offres.js';
import * as aide from './views/aide.js';
import * as reglages from './views/reglages.js';

const NAV = [
  ['accueil', 'M3 11l9-7 9 7M5 10v10h14V10', accueil],
  ['contacts', 'M4 6h16v12H4zM4 7l8 6 8-6', contacts, 'contacts'],
  ['offres', 'M4 8h16v11H4zM9 8V5h6v3', offres, 'offers'],
  ['suivi', 'M4 19V5M4 19h16M8 15l4-4 3 3 5-6', suivi, 'replies'],
  ['reglages', 'M12 9a3 3 0 100 6 3 3 0 000-6zM12 3v3M12 18v3M3 12h3M18 12h3', reglages],
  ['aide', 'M12 21a9 9 0 100-18 9 9 0 000 18zM9.5 9a2.5 2.5 0 114 2c-1 .7-1.5 1.2-1.5 2.5M12 17h.01', aide],
];

const known = (r) => r === 'setup' || NAV.some(([id]) => id === r);
export const state = { route: known(location.hash.slice(1)) ? location.hash.slice(1) : 'accueil', status: null };

export async function refresh() {
  try {
    state.status = await call('status');
  } catch {
    // The engine did not answer: say so and offer a retry, instead of an empty window.
    if (!state.status) return bootError();
  }
  setLang(state.status.lang);
  render();
}

function bootError() {
  document.getElementById('root').replaceChildren(h('div', { class: 'page' },
    h('div', { class: 'empty load-error' }, h('img', { src: 'brand/mark-gilt.svg', alt: '' }),
      h('p', { class: 'serif' }, t('err.boot')), h('p', { class: 'muted' }, t('err.bootBody')),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: () => refresh() }, t('err.retry')))));
}

export function go(route) {
  state.route = known(route) ? route : 'accueil';
  if (state.route !== 'setup') history.replaceState(null, '', `#${state.route}`);
  const swap = () => render();
  if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) document.startViewTransition(swap);
  else swap();
}

// The "new reply" notification opens the app at #suivi: same page, so only the address changes.
addEventListener('hashchange', () => { const r = location.hash.slice(1); if (known(r) && r !== state.route) go(r); });

/** Reopen the setup at one step (from Réglages, Accueil or an empty screen that needs a key). */
export async function setup(step) {
  try { await wizard.openAt(step); } catch { return; }
  wizardLoaded = true;
  go('setup');
}

// The running job: its name, its step and a bar. One box, kept across page redraws and updated on its own.
const jobName = h('b', { role: 'status' }), jobStep = h('div', { class: 'faint' }), jobBar = h('progress', { max: '1' });
const jobBox = h('div', { class: 'job', hidden: true }, jobName, jobStep, jobBar);
function paintJob(p) {
  jobBox.hidden = !p;
  if (!p) return;
  const name = t(`job.${p.job}`);
  if (jobName.textContent !== name) jobName.textContent = name; // announced once, not every second
  jobStep.textContent = p.step ? `${t(`job.step.${p.step}`)}${p.total ? ` · ${p.done}/${p.total}` : ''}` : '';
  jobBar.setAttribute('aria-label', name);
  // no count for this step: a moving bar, never a made-up percentage
  if (p.total) jobBar.value = p.done / p.total; else jobBar.removeAttribute('value');
}
setInterval(async () => {
  if (state.status?.onboarded) paintJob(await window.tach.call('progress').catch(() => null));
}, 1000);

// The author's credit, at the foot of the side bar.
const GITHUB = 'https://github.com/Oussamamaat';
const credit = () => h('div', { class: 'credit' }, `${t('app.credit')} `,
  h('a', { href: GITHUB, onclick: (e) => { e.preventDefault(); window.tach.openExternal(GITHUB); } }, 'Oussamamaat'));

function sidebar(s) {
  return h('nav', { class: 'sidebar', 'aria-label': 'Navigation' },
    h('div', { class: 'drag' }),
    h('div', { class: 'logo' }, h('img', { src: matchMedia('(prefers-color-scheme: dark)').matches ? 'brand/logo-dark.svg' : 'brand/logo.svg', alt: '3tachPFE' })),
    NAV.map(([id, d, , countKey]) => h('button', {
      class: 'nav-item', type: 'button', 'aria-current': state.route === id ? 'page' : undefined, onclick: () => go(id), 'data-route': id,
    }, icon(d), h('span', { class: 'label' }, t(`nav.${id}`)), h('span', { class: 'count' }, countKey && s.counts[countKey] ? s.counts[countKey] : ''))),
    h('div', { class: 'spacer' }),
    jobBox,
    h('div', { class: 'foot' },
      h('div', { class: 'inline' }, h('span', { class: `dot ${s.paused ? 'saffron' : s.autopilot ? 'on' : ''}` }), h('span', {}, t(s.paused ? 'pilot.paused' : s.autopilot ? 'pilot.on' : 'pilot.off'))),
      h('div', { class: 'langs', role: 'group', 'aria-label': 'Langue / Language' },
        ['fr', 'en'].map((l, i) => [i ? h('span', {}, '·') : null,
          h('button', { type: 'button', 'aria-pressed': String(getLang() === l), onclick: async () => { await call('setLang', { lang: l }).catch(() => {}); refresh(); } }, l.toUpperCase())])),
      credit()));
}

let wizardLoaded = false;
// Every action redraws the page; put the keyboard focus back on the same control so Tab does not restart from the top.
const focusKey = (el) => (el && el !== document.body && el.closest?.('#root') ? [el.tagName, el.id, el.dataset?.route, el.getAttribute('name'), el.getAttribute('aria-label'), (el.textContent || '').trim().slice(0, 40)].join('|') : null);
function restoreFocus(key) {
  if (!key) return;
  for (const el of document.querySelectorAll('#root button, #root a[href], #root input, #root select, #root textarea, #root [tabindex="0"]')) {
    if (focusKey(el) === key) { el.focus({ preventScroll: true }); return; }
  }
}
// Screens redraw themselves after each action (and once more when fresh data arrives): the student keeps their place in the
// list and the control they were on, unless they have moved on meanwhile.
let lastKey = null, want = null;
document.addEventListener('focusin', (e) => { lastKey = focusKey(e.target); });
for (const ev of ['wheel', 'pointerdown', 'keydown']) document.addEventListener(ev, () => { want = null; }, { capture: true, passive: true });
new MutationObserver(() => {
  const m = document.getElementById('main');
  if (want && m && want.route === state.route && Date.now() < want.until && m.scrollTop < want.top) m.scrollTop = want.top;
  if (document.activeElement === document.body && lastKey && !document.querySelector('dialog[open]')) restoreFocus(lastKey);
}).observe(document.getElementById('root'), { childList: true, subtree: true });

let drawn = null;
export async function render() {
  const before = document.getElementById('main');
  want = before && drawn === state.route && before.scrollTop ? { route: state.route, top: before.scrollTop, until: Date.now() + 2000 } : null;
  if (drawn !== state.route) lastKey = focusKey(document.activeElement);
  drawn = state.route;
  const s = state.status;
  const root = document.getElementById('root');
  const key = focusKey(document.activeElement);
  if (!s.onboarded || state.route === 'setup') {
    if (!wizardLoaded) {
      try { await wizard.load(); wizardLoaded = true; } catch { return bootError(); }
    }
    root.replaceChildren(wizard.render(s, { go, refresh, rerender: render }));
    restoreFocus(key);
    return;
  }
  const view = NAV.find(([id]) => id === state.route)[2];
  root.replaceChildren(h('div', { class: 'app' },
    sidebar(s),
    h('main', { class: 'main', id: 'main' }, h('div', { class: 'drag' }), view.render(s, { go, refresh, setup, route: state.route }))));
  restoreFocus(key);
}

refresh();
