import { h, icon, call } from './dom.js';
import { t, setLang, getLang } from './i18n.js';
import * as accueil from './views/accueil.js';
import * as soon from './views/soon.js';
import * as wizard from './views/wizard.js';
import * as contacts from './views/contacts.js';
import * as suivi from './views/suivi.js';
import * as offres from './views/offres.js';
import * as aide from './views/aide.js';

const NAV = [
  ['accueil', 'M3 11l9-7 9 7M5 10v10h14V10', accueil],
  ['contacts', 'M4 6h16v12H4zM4 7l8 6 8-6', contacts, 'contacts'],
  ['offres', 'M4 8h16v11H4zM9 8V5h6v3', offres, 'offers'],
  ['suivi', 'M4 19V5M4 19h16M8 15l4-4 3 3 5-6', suivi, 'replies'],
  ['reglages', 'M12 9a3 3 0 100 6 3 3 0 000-6zM12 3v3M12 18v3M3 12h3M18 12h3', soon],
  ['aide', 'M12 21a9 9 0 100-18 9 9 0 000 18zM9.5 9a2.5 2.5 0 114 2c-1 .7-1.5 1.2-1.5 2.5M12 17h.01', aide],
];

export const state = { route: location.hash.slice(1) || 'accueil', status: null };

export async function refresh() {
  state.status = await call('status');
  setLang(state.status.lang);
  render();
}

export function go(route) {
  state.route = route === 'setup' || NAV.some(([id]) => id === route) ? route : 'accueil';
  const swap = () => render();
  if (document.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) document.startViewTransition(swap);
  else swap();
}

function sidebar(s) {
  return h('nav', { class: 'sidebar', 'aria-label': 'Navigation' },
    h('div', { class: 'drag' }),
    h('div', { class: 'logo' }, h('img', { src: matchMedia('(prefers-color-scheme: dark)').matches ? 'brand/logo-dark.svg' : 'brand/logo.svg', alt: '3tachPFE' })),
    NAV.map(([id, d, , countKey]) => h('button', {
      class: 'nav-item', type: 'button', 'aria-current': state.route === id ? 'page' : undefined, onclick: () => go(id), 'data-route': id,
    }, icon(d), h('span', { class: 'label' }, t(`nav.${id}`)), h('span', { class: 'count' }, countKey && s.counts[countKey] ? s.counts[countKey] : ''))),
    h('div', { class: 'spacer' }),
    h('div', { class: 'foot' },
      h('div', { class: 'inline' }, h('span', { class: `dot ${s.autopilot ? 'on' : ''}` }), h('span', {}, t(s.autopilot ? 'pilot.on' : 'pilot.off'))),
      h('div', { class: 'langs', role: 'group', 'aria-label': 'Langue / Language' },
        ['fr', 'en'].map((l, i) => [i ? h('span', {}, '·') : null,
          h('button', { type: 'button', 'aria-pressed': String(getLang() === l), onclick: async () => { await call('setLang', { lang: l }); refresh(); } }, l.toUpperCase())]))));
}

let wizardLoaded = false;
export async function render() {
  const s = state.status;
  const root = document.getElementById('root');
  if (!s.onboarded || state.route === 'setup') {
    if (!wizardLoaded) { await wizard.load(); wizardLoaded = true; }
    root.replaceChildren(wizard.render(s, { go, refresh, rerender: render }));
    return;
  }
  const view = NAV.find(([id]) => id === state.route)[2];
  root.replaceChildren(h('div', { class: 'app' },
    sidebar(s),
    h('main', { class: 'main', id: 'main' }, h('div', { class: 'drag' }), view.render(s, { go, refresh, route: state.route }))));
}

refresh();
