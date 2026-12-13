import { h } from './dom.js';

// Editable list of short phrases: × removes, Enter (or comma) adds. Calls onChange(newList).
export function chipEditor({ label, items, onChange, placeholder, max = 20 }) {
  const list = h('ul', { class: 'chips', 'aria-label': label });
  const draw = () => list.replaceChildren(...items.map((it, i) => h('li', { class: 'chip' }, it,
    h('button', { type: 'button', class: 'chip-x', 'aria-label': `${label}: ${it} ×`, onclick: () => { items = items.filter((_, j) => j !== i); draw(); onChange(items); } }, '×'))));
  const commit = () => {
    const v = add.value.replace(/,+$/, '').trim().slice(0, 60);
    if (v && !items.some((x) => x.toLowerCase() === v.toLowerCase()) && items.length < max) { items = [...items, v]; draw(); onChange(items); }
    add.value = '';
  };
  const add = h('input', { type: 'text', class: 'chip-add', placeholder, 'aria-label': `${label} +`,
    onkeydown: (e) => { if ((e.key === 'Enter' || e.key === ',') && add.value.trim()) { e.preventDefault(); commit(); } },
    // a word typed then left (click on "Continue", another field) is kept, not silently lost
    onblur: () => { if (add.value.trim()) commit(); } });
  draw();
  return h('div', { class: 'chip-editor' }, h('span', { class: 'eyebrow' }, label), list, add);
}
