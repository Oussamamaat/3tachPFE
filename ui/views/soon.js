import { h } from '../dom.js';
import { t } from '../i18n.js';

export function render(_s, { route }) {
  return h('div', { class: 'page' },
    h('header', { class: 'page-head' }, h('h1', {}, t(`nav.${route}`))),
    h('div', { class: 'empty' }, h('img', { src: 'brand/mark-gilt.svg', alt: '' }),
      h('p', { class: 'serif' }, t('soon.title')), h('p', { class: 'muted' }, t('soon.body'))));
}
