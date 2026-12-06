import { h } from './dom.js';

// Editable list of short phrases: × removes, Enter (or comma) adds. Calls onChange(newList).
export function chipEditor({ label, items, onChange, placeholder, max = 20 }) {
  const list = h('ul', { class: 'chips', 'aria-label': label });
  const draw = () => list.replaceChildren(...items.map((it, i) => h('li', { class: 'chip' }, it,
    h('button', { type: 'button', class: 'chip-x', 'aria-label': `${label}: ${it} ×`, onclick: () => { items = items.filter((_, j) => j !== i); draw(); onChange(items); } }, '×'))));
  const add = h('input', { type: 'text', class: 'chip-add', placeholder, 'aria-label': `${label} +`, onkeydown: (e) => {
    if ((e.key === 'Enter' || e.key === ',') && add.value.trim()) {
      e.preventDefault();
      const v = add.value.trim().slice(0, 60);
      if (!items.some((x) => x.toLowerCase() === v.toLowerCase()) && items.length < max) { items = [...items, v]; draw(); onChange(items); }
      add.value = '';
    }
  } });
  draw();
  return h('div', { class: 'chip-editor' }, h('span', { class: 'eyebrow' }, label), list, add);
}
