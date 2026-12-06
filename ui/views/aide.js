import { h, call, toast } from '../dom.js';
import { t, getLang } from '../i18n.js';
import { GUIDES } from '../guides.js';

// The helper switch reads its real state from the main process (it is not part of status).
let helperOn = null, missing = false;

export function render() {
  const page = h('div', { class: 'page' });
  const draw = () => page.replaceChildren(...[
    h('header', { class: 'page-head' }, h('div', {}, h('div', { class: 'eyebrow' }, t('aide.eyebrow')), h('h1', {}, t('nav.aide')))),

    h('section', { class: 'card next', 'aria-labelledby': 'ask' },
      h('div', {}, h('div', { id: 'ask', class: 'eyebrow clay' }, t('aide.claude')), h('p', { class: 'lede' }, t('aide.claude.lede'))),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: async () => {
        const r = await call('askClaude').catch(() => null);
        missing = !!r?.missing; if (r?.ok) helperOn = true; draw();
      } }, t('aide.ask'))),

    missing ? h('section', { class: 'card stack', role: 'status' },
      h('h2', {}, t('aide.missing')), h('p', { class: 'muted' }, t('aide.missing.body')),
      h('div', {}, h('button', { class: 'btn', type: 'button', onclick: () => window.tach.openExternal('https://claude.com/product/claude-code') }, t('aide.install')))) : null,

    h('div', { class: 'row' },
      h('section', { class: 'card grow1 stack', 'aria-labelledby': 'helper' },
        h('h2', { id: 'helper' }, t('aide.helper')),
        h('button', { class: 'switch', type: 'button', 'aria-pressed': String(!!helperOn), disabled: helperOn === null, onclick: async () => {
          helperOn = (await call('helper', { on: !helperOn })).on; draw();
        } }, h('span', { class: 'track' }, h('span', { class: 'knob' })),
          h('span', {}, h('b', {}, t(helperOn ? 'aide.helper.on' : 'aide.helper.off')), h('br'), h('span', { class: 'faint' }, t('aide.helper.hint')))),
        h('p', { class: 'muted' }, t('aide.rules'))),

      h('section', { class: 'card grow2 stack', 'aria-labelledby': 'examples' },
        h('h2', { id: 'examples' }, t('aide.examples')),
        h('ul', { class: 'events' }, ['aide.ex1', 'aide.ex2', 'aide.ex3', 'aide.ex4'].map((k) => h('li', {}, h('span', { class: 'dot' }), h('span', { class: 'serif' }, t(k))))))),

    h('section', { class: 'card stack', 'aria-labelledby': 'guides' },
      h('h2', { id: 'guides' }, t('aide.guides')),
      h('ul', { class: 'events' }, GUIDES.map((g) => h('li', {}, h('span', { class: 'dot' }),
        h('button', { class: 'btn-quiet', type: 'button', onclick: () => openGuide(g) }, g[getLang()].title))))),
    h('section', { class: 'card stack', 'aria-labelledby': 'mydata' },
      h('h2', { id: 'mydata' }, t('data.title')), h('p', { class: 'muted' }, t('data.body')),
      h('div', { class: 'inline' },
        h('button', { class: 'btn', type: 'button', onclick: () => call('exportData').then(() => toast(t('data.exported'))).catch(() => {}) }, t('data.export')),
        h('button', { class: 'btn btn-danger', type: 'button', onclick: confirmDelete }, t('data.delete')))),
    ].filter(Boolean));
  if (helperOn === null) call('helper', {}).then((r) => { helperOn = r.on; draw(); }).catch(() => {});
  draw();
  return page;
}

// Erasing is final: a dialog says what goes, the student confirms, the app restarts on the welcome screen.
function confirmDelete() {
  const dlg = h('dialog', {},
    h('h2', {}, t('data.confirm.title')), h('p', {}, t('data.confirm.body')),
    h('div', { class: 'actions' },
      h('button', { class: 'btn', type: 'button', autofocus: true, onclick: () => dlg.close() }, t('ct.cancel')),
      h('button', { class: 'btn btn-danger', type: 'button', onclick: () => call('deleteData').catch(() => {}) }, t('data.confirm.go'))));
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}

function openGuide(g) {
  const { title, steps } = g[getLang()];
  const dlg = h('dialog', { class: 'drawer' },
    h('h2', {}, title),
    h('ol', { class: 'steps' }, steps.map((x) => h('li', {}, x))),
    g.links.length ? h('div', { class: 'inline' }, g.links.map(([label, url]) => h('button', { class: 'btn', type: 'button', onclick: () => window.tach.openExternal(url) }, label))) : null,
    h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', autofocus: true, onclick: () => dlg.close() }, t('aide.close'))));
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}
