// Contacts (email route): find, review, include/exclude, approve. Layout from Contacts.dc.html.
// Every value here may come from the web, so it only ever reaches the page as text (h() never parses HTML).
import { h, call, toast, loadError } from '../dom.js';
import { t } from '../i18n.js';

const ui = { rows: null, filter: 'all', q: '', sel: null, picked: new Set(), busy: '' };
const SRC_DOT = { published: 'blue', verified: 'green', guessed: 'saffron', catchall: 'saffron', invalid: 'madder', none: '' };
const ST_DOT = { replied: 'green', sent: 'blue', followed_up: 'blue', auto_reply: 'blue', approved: 'clay', bounced: 'madder', failed: 'madder', optout: 'madder' };
const SENT = ['sent', 'auto_reply', 'followed_up', 'replied', 'bounced', 'optout'];
let root, ctx, st;

const approvable = (r) => r.status === 'ready' && !r.problems?.length && !!r.email;

export function render(s, c) {
  ctx = c; st = s;
  root = h('div', { class: 'page contacts' });
  // Show what we have, then fetch again: autopilot, Claude or another screen may have changed the list since.
  if (ui.rows) paint(); else root.append(h('p', { class: 'muted' }, '…'));
  load();
  return root;
}

async function load() {
  try { ui.rows = await call('contacts'); }
  catch { root.replaceChildren(loadError(() => { root.replaceChildren(h('p', { class: 'muted' }, '…')); load(); })); return; }
  // Approvable emails start ticked, so the main button reads "Approuver N emails" right away.
  if (!ui.picked.size) ui.rows.filter((r) => approvable(r) && ['verified', 'published'].includes(r.emailStatus)).forEach((r) => ui.picked.add(r.id)); // guessed ones: the student ticks them knowingly
  if (!ui.sel && ui.rows.length) ui.sel = (ui.rows.find((r) => r.subject) || ui.rows[0]).id;
  paint();
}

async function run(key, method, args, done) {
  ui.busy = key; paint();
  try { const r = await call(method, args); if (done) toast(t(r?.noSerper && !r.added ? 'ct.needSerper' : done, r)); }
  catch { /* toast already shown by call() */ }
  finally { ui.busy = ''; ui.rows = null; await load(); ctx.refresh(); }
}

function visible() {
  const q = ui.q.toLowerCase();
  return ui.rows.filter((r) => (ui.filter === 'all' || r.kind === ui.filter) && r.status !== 'invalid' && r.emailStatus !== 'invalid'
    && (!q || [r.company, r.name, r.email, r.domain].some((v) => String(v || '').toLowerCase().includes(q))));
}

function paint() {
  const rows = visible();
  const ready = ui.rows.filter(approvable);
  const picked = ready.filter((r) => ui.picked.has(r.id));
  const sel = ui.rows.find((r) => r.id === ui.sel);
  const busy = !!ui.busy;
  root.replaceChildren(...[
    h('header', { class: 'page-head' },
      h('div', {}, h('div', { class: 'eyebrow' }, t('ct.eyebrow', { n: ready.length })), h('h1', {}, t('nav.contacts'))),
      ui.rows.length
        ? h('button', { class: 'btn btn-primary', type: 'button', disabled: busy || !picked.length, onclick: approve }, t('ct.approve', { n: picked.length }))
        : null),

    ui.rows.length ? toolbar(busy) : null,
    ui.busy === 'find' ? h('div', { class: 'banner', role: 'status' }, t('ct.finding')) : null,
    // Nothing can leave without a mailbox: say it here, with the way to fix it, before the student approves anything.
    ui.rows.length && !(st.mailbox && st.secrets.mail_password) ? h('div', { class: 'banner warn' }, h('span', { class: 'grow' }, t('ct.noMail')),
      h('button', { class: 'btn', type: 'button', onclick: () => ctx.setup(3) }, t('ct.setMail'))) : null,

    ui.rows.length
      ? h('div', { class: 'ct-split' }, table(rows), preview(sel))
      : !st.secrets.serper
        // The search needs the Serper key: the empty screen leads to it instead of a button that can only fail.
        ? h('div', { class: 'empty' }, h('img', { src: 'brand/mark-gilt.svg', alt: '' }),
          h('p', { class: 'serif' }, t('ct.empty')), h('p', { class: 'muted' }, t('ct.needKey')),
          h('button', { class: 'btn btn-primary', type: 'button', onclick: () => ctx.setup(4) }, t('ct.addKey')))
        : h('div', { class: 'empty' }, h('img', { src: 'brand/mark-gilt.svg', alt: '' }),
          h('p', { class: 'serif' }, t('ct.empty')), h('p', { class: 'muted' }, t('ct.emptyBody')),
          h('button', { class: 'btn btn-primary', type: 'button', disabled: busy, onclick: () => run('find', 'findContacts', {}, 'ct.found') }, t(ui.busy === 'find' ? 'ct.finding' : 'ct.find'))),
  ].filter(Boolean));
}

function toolbar(busy) {
  const chip = (k) => h('button', { type: 'button', class: 'pill', 'aria-pressed': String(ui.filter === k), onclick: () => { ui.filter = k; paint(); } }, t(`ct.f.${k}`));
  return h('div', { class: 'ct-tools' },
    h('label', { class: 'sr-only', for: 'ct-q' }, t('ct.search')),
    h('input', { id: 'ct-q', type: 'search', placeholder: t('ct.search'), value: ui.q, oninput: (e) => { ui.q = e.target.value; paintKeepFocus(); } }),
    ['all', 'rh', 'field', 'alumni', 'inbox'].map(chip),
    h('span', { class: 'spacer' }),
    h('button', { class: 'btn', type: 'button', disabled: busy, onclick: () => run('find', 'findContacts', {}, 'ct.found') }, t('ct.findMore')),
    h('button', { class: 'btn', type: 'button', disabled: busy, onclick: () => run('watch', 'watchInbox', {}, 'ct.watched') }, t('ct.watch')),
    h('button', { class: 'btn', type: 'button', disabled: busy, onclick: () => run('test', 'sendTest', {}, 'ct.tested') }, t('ct.test')),
    h('button', { class: 'btn btn-quiet', type: 'button', disabled: busy, onclick: () => run('send', 'sendNow', {}, 'ct.sending') }, t('ct.sendNow')));
}

function paintKeepFocus() {
  const pos = document.activeElement?.selectionStart;
  paint();
  const el = document.getElementById('ct-q');
  el?.focus(); if (pos != null) el?.setSelectionRange(pos, pos);
}

function table(rows) {
  if (!rows.length) return h('div', { class: 'card grow-3 muted' }, t('of.none'));
  return h('div', { class: 'table-wrap grow-3' },
    h('table', { class: 'table' },
      h('thead', {}, h('tr', {}, ['inc', 'co', 'who', 'addr', 'state'].map((k) => h('th', { scope: 'col' }, t(`ct.h.${k}`))))),
      h('tbody', {}, rows.map((r) => {
        const off = r.status === 'excluded';
        return h('tr', { 'aria-selected': String(r.id === ui.sel), tabindex: '0', onclick: () => { ui.sel = r.id; paint(); },
          onkeydown: (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); ui.sel = r.id; paint(); } } },
          h('td', { onclick: (e) => e.stopPropagation() },
            h('input', { type: 'checkbox', 'aria-label': `${t('ct.h.inc')} ${r.company}`, checked: !off && (approvable(r) ? ui.picked.has(r.id) : true),
              disabled: SENT.includes(r.status) || !!ui.busy, onchange: (e) => toggle(r, e.target.checked) })),
          h('td', {}, h('b', {}, r.company), r.region !== 'MA' ? h('div', { class: 'faint' }, r.region) : null),
          h('td', {}, r.name || t('ct.inbox'), r.title ? h('div', { class: 'faint clip' }, r.title) : null),
          h('td', {}, h('div', { class: `mono addr ${off ? 'faint' : ''}` }, r.email || '—'),
            h('span', { class: 'chip' }, h('span', { class: `dot ${SRC_DOT[r.emailStatus] || ''}` }), t(`ct.src.${r.emailStatus}`))),
          h('td', {}, h('span', { class: 'inline nowrap' }, h('span', { class: `dot ${ST_DOT[r.status] || ''}` }), t(`ct.st.${r.status}`))));
      }))));
}

async function toggle(r, on) {
  if (approvable(r) && on) { ui.picked.add(r.id); return paint(); }
  if (approvable(r) && !on) { ui.picked.delete(r.id); return paint(); }
  await call(on ? 'include' : 'exclude', { contact: r.id }).catch(() => {});
  ui.rows = null; await load(); // redraw either way: a refused change puts the box back as it was
}

async function approve() {
  const ids = ui.rows.filter((r) => approvable(r) && ui.picked.has(r.id)).map((r) => r.id);
  if (!ids.length) return toast(t('ct.noSel'));
  let r;
  try { r = await call('approve', { ids }); } catch { return; }
  toast(t('ct.approved', { n: r.approved }));
  ui.picked.clear(); ui.rows = null; await load(); ctx.refresh();
}

function preview(r) {
  if (!r) return h('aside', { class: 'card ct-preview' }, h('p', { class: 'muted' }, t('ct.pick')));
  const words = String(r.text || '').split(/\s+/).filter(Boolean).length;
  return h('aside', { class: 'card ct-preview', 'aria-label': r.company },
    h('div', { class: 'ct-preview-head' }, h('h2', {}, r.company), h('span', { class: 'faint' }, r.title || '')),
    h('dl', { class: 'facts' },
      h('dt', {}, t('ct.to')), h('dd', { class: 'mono' }, r.email || '—'),
      h('dt', {}, t('ct.subject')), h('dd', {}, r.subject || '—'),
      h('dt', {}, t('ct.att')), h('dd', {}, t('ct.attValue'))),
    r.text ? h('div', { class: 'letter' }, r.text) : null,
    r.text ? h('div', { class: `inline ${r.problems?.length ? 'warn-text' : 'ok-text'}` },
      r.problems?.length ? t('ct.lintBad', { p: r.problems.join(', ') }) : t('ct.lintOk', { n: words })) : null,
    r.ai ? h('div', { class: 'faint' }, t('ct.ai')) : null,
    ['guessed', 'catchall'].includes(r.emailStatus) && !SENT.includes(r.status) ? h('div', { class: 'banner warn' }, t('ct.guessNote')) : null,
    r.reply ? h('div', { class: 'banner' }, h('b', {}, `${t('ct.reply')} · ${r.reply.from}`), h('div', {}, r.reply.subject), h('div', { class: 'faint' }, r.reply.snippet)) : null,
    h('div', { class: 'inline wrap' },
      r.text && !SENT.includes(r.status) ? h('button', { class: 'btn', type: 'button', onclick: () => edit(r) }, t('ct.edit')) : null,
      r.domain ? h('button', { class: 'btn btn-quiet', type: 'button', onclick: async () => { try { await call('exclude', { domain: r.domain }); } catch { return; } ui.rows = null; load(); } }, t('ct.exDomain')) : null));
}

function edit(r) {
  const subject = h('input', { type: 'text', value: r.subject, maxlength: '200', 'aria-label': t('ct.subject') });
  const text = h('textarea', { rows: '16', maxlength: '6000', 'aria-label': 'Email' }, r.text);
  const dlg = h('dialog', { class: 'drawer' },
    h('h2', {}, r.company),
    h('div', { class: 'stack' }, h('label', { class: 'field' }, t('ct.subject'), subject), h('label', { class: 'field' }, 'Email', text)),
    h('div', { class: 'actions' },
      h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, t('ct.cancel')),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: async () => {
        // a refused edit (lint, length) keeps the dialog open with the text, so nothing typed is lost
        try { await call('editDraft', { id: r.id, subject: subject.value, text: text.value }); } catch { return; }
        dlg.close(); ui.rows = null; load();
      } }, t('ct.save'))));
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}
