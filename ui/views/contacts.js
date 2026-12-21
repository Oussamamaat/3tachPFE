// Contacts (email route): find, review, include/exclude, approve. Layout from Contacts.dc.html.
// Two tabs: the drafts to review, and everyone found (with or without an address).
// Every value here may come from the web, so it only ever reaches the page as text (h() never parses HTML).
import { h, call, toast, loadError, problem } from '../dom.js';
import { t, dateFmt } from '../i18n.js';

const ui = { rows: null, tab: 'drafts', seen: new Set(), filter: 'all', q: '', sel: null, busy: '' };
const SRC_DOT = { published: 'blue', verified: 'green', guessed: 'saffron', catchall: 'saffron', unchecked: 'saffron', invalid: 'madder', none: '' };
const ST_DOT = { replied: 'green', sent: 'blue', followed_up: 'blue', auto_reply: 'blue', approved: 'clay', bounced: 'madder', failed: 'madder', optout: 'madder' };
const SENT = ['sent', 'auto_reply', 'followed_up', 'replied', 'bounced', 'optout'];
let root, ctx, st;

const approvable = (r) => r.status === 'ready' && !r.problems?.length && !!r.email;
// Ticked = the student's own choice, kept with the contact. Until they choose: confirmed addresses only (guessed ones are ticked knowingly).
const picked = (r) => approvable(r) && !r.stale && (r.pick ?? !!r.first); // first: the engine's choice, one confirmed person per company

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
  if (!ui.sel && ui.rows.length) ui.sel = (ui.rows.find((r) => r.subject) || ui.rows[0]).id;
  paint();
}

async function run(key, method, args, done) {
  ui.busy = key; paint();
  try { const r = await call(method, args); if (done) toast(t(r?.searchError ? 'ct.searchFailed' : r?.noSerper && !r.added ? 'ct.needSerper' : done, r)); }
  catch { /* toast already shown by call() */ }
  finally { ui.busy = ''; ui.rows = null; await load(); ctx.refresh(); }
}

// The chips and the search box, shared by both tabs.
function matches(r) {
  const q = ui.q.toLowerCase();
  return (ui.filter === 'all' || r.kind === ui.filter)
    && (!q || [r.company, r.name, r.email, r.domain].some((v) => String(v || '').toLowerCase().includes(q)));
}
const visible = () => ui.rows.filter((r) => matches(r) && r.status !== 'invalid' && r.emailStatus !== 'invalid');
// Everyone ever found, addresses first. Rows set aside as junk (duplicates, unreadable company) stay out.
const found = () => ui.rows.filter((r) => !String(r.why || '').startsWith('set aside'));

function paint() {
  const all = ui.tab === 'all';
  const rows = all ? found().filter(matches).sort((a, b) => !a.email - !b.email) : visible();
  const ready = ui.rows.filter(approvable);
  const sel = ui.rows.find((r) => r.id === ui.sel);
  const busy = !!ui.busy;
  // "Include all" ticks the drafts on screen (chips and search apply); rows the student excluded stay out.
  const shown = all ? [] : rows.filter((r) => approvable(r) && !r.stale);
  const stale = ui.rows.filter((r) => r.stale).length;
  const every = shown.length > 0 && shown.every(picked);
  const chosen = shown.filter(picked); // only what is on screen is ever approved: a search never hides an approval
  const pickAll = () => setPick(shown, !every);
  root.replaceChildren(...[
    h('header', { class: 'page-head' },
      h('div', {}, h('div', { class: 'eyebrow' }, t('ct.eyebrow', { n: ready.length })), h('h1', {}, t('nav.contacts'))),
      ui.rows.length && !all
        ? h('div', { class: 'inline' },
          h('button', { class: 'btn', type: 'button', disabled: busy || !shown.length, onclick: pickAll }, t(every ? 'ct.pickNone' : 'ct.pickAll')),
          h('button', { class: 'btn btn-primary', type: 'button', disabled: busy || !chosen.length, onclick: () => approve(chosen) }, t('ct.approve', { n: chosen.length })))
        : null),

    ui.rows.length ? tabs() : null,
    ui.rows.length ? toolbar(busy) : null,
    ui.busy === 'find' ? h('div', { class: 'banner', role: 'status' }, t('ct.finding')) : null,
    ui.busy === 'rewrite' ? h('div', { class: 'banner', role: 'status' }, t('ct.rewriting'))
      : stale ? h('div', { class: 'banner warn' }, h('span', { class: 'grow' }, t('ct.stale', { n: stale })),
        h('button', { class: 'btn btn-primary', type: 'button', disabled: busy, onclick: () => run('rewrite', 'rewriteDrafts', {}, 'ct.rewritten') }, t('ct.rewrite'))) : null,
    // Nothing can leave without a mailbox: say it here, with the way to fix it, before the student approves anything.
    ui.rows.length && !(st.mailbox && st.secrets.mail_password) ? h('div', { class: 'banner warn' }, h('span', { class: 'grow' }, t('ct.noMail')),
      h('button', { class: 'btn', type: 'button', onclick: () => ctx.setup(3) }, t('ct.setMail'))) : null,

    ui.rows.length
      ? (all ? everyone(rows) : [ready.length ? h('p', { class: 'faint' }, t('ct.firstNote')) : null, h('div', { class: 'ct-split' }, table(rows), preview(sel))])
      : !st.secrets.serper
        // Without the Serper key the app still has the addresses companies publish: start with those, add the key for people.
        ? h('div', { class: 'empty' }, h('img', { src: 'brand/mark-gilt.svg', alt: '' }),
          h('p', { class: 'serif' }, t('ct.empty')), h('p', { class: 'muted' }, t('ct.needKey')),
          h('div', { class: 'inline wrap' },
            h('button', { class: 'btn btn-primary', type: 'button', disabled: busy, onclick: () => run('find', 'findContacts', {}, 'ct.found') }, t(ui.busy === 'find' ? 'ct.finding' : 'ct.findFree')),
            h('button', { class: 'btn', type: 'button', onclick: () => ctx.setup(4) }, t('ct.addKey'))))
        : h('div', { class: 'empty' }, h('img', { src: 'brand/mark-gilt.svg', alt: '' }),
          h('p', { class: 'serif' }, t('ct.empty')), h('p', { class: 'muted' }, t('ct.emptyBody')),
          h('button', { class: 'btn btn-primary', type: 'button', disabled: busy, onclick: () => run('find', 'findContacts', {}, 'ct.found') }, t(ui.busy === 'find' ? 'ct.finding' : 'ct.find'))),
  ].flat().filter(Boolean));
}

function tabs() {
  const tab = (k, label) => h('button', { type: 'button', class: 'ct-tab', role: 'tab', 'aria-selected': String(ui.tab === k), onclick: () => { ui.tab = k; paint(); } }, label);
  return h('div', { class: 'ct-tabs', role: 'tablist' }, tab('drafts', t('ct.tab.drafts')), tab('all', t('ct.tab.all', { n: found().length })));
}

const WHY = { 'company website not found': 'ct.why.site', 'no mail server': 'ct.why.mx', 'every guess was refused': 'ct.why.refused', 'no address to try': 'ct.why.refused', 'person opted out': 'ct.st.optout' };
// The profile the search saw: a LinkedIn address, or Google's redirect to it.
const PROFILE = /^https:\/\/(([a-z0-9-]+\.)?linkedin\.com\/|www\.google\.com\/goto\?)/i;

function everyone(rows) {
  if (!rows.length) return h('div', { class: 'card muted' }, t('of.none'));
  return h('div', { class: 'table-wrap ct-all' },
    h('table', { class: 'table' },
      h('thead', {}, h('tr', {}, ['who', 'co', 'email', 'status', 'li'].map((k) => h('th', { scope: 'col' }, t(`ct.h.${k}`))))),
      h('tbody', {}, rows.map((r) => {
        const bad = r.emailStatus === 'invalid';
        const label = r.risk ? 'ct.src.risky' : (bad && WHY[r.why]) || `ct.src.${r.emailStatus}`;
        return h('tr', {},
          h('td', {}, r.name || t('ct.inbox'), r.title ? h('div', { class: 'faint' }, r.title) : null),
          h('td', {}, h('b', {}, r.company), r.region !== 'MA' ? h('div', { class: 'faint' }, r.region) : null),
          h('td', {}, h('div', { class: 'mono addr' }, r.email || '—')),
          h('td', {}, h('span', { class: 'chip' }, h('span', { class: `dot ${r.risk || bad ? 'madder' : SRC_DOT[r.emailStatus] || ''}` }), t(label)),
            ['new', 'ready'].includes(r.status) ? null : h('div', { class: 'faint' }, t(`ct.st.${r.status}`))),
          h('td', {}, PROFILE.test(r.url || '')
            ? h('button', { class: 'btn btn-quiet', type: 'button', 'aria-label': `LinkedIn ${r.name}`, onclick: () => call('openProfile', { id: r.id }).catch(() => {}) }, t('ct.open'))
            : '—'));
      }))));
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
    h('button', { class: 'btn btn-quiet', type: 'button', disabled: busy, onclick: sendNow }, t('ct.sendNow')));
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
      h('thead', {}, h('tr', {}, ['inc', 'co', 'addr'].map((k) => h('th', { scope: 'col' }, t(`ct.h.${k}`))))),
      h('tbody', {}, rows.map((r) => {
        const off = r.status === 'excluded';
        return h('tr', { 'aria-selected': String(r.id === ui.sel), tabindex: '0', onclick: () => { ui.sel = r.id; paint(); },
          onkeydown: (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); ui.sel = r.id; paint(); } } },
          h('td', { onclick: (e) => e.stopPropagation() },
            h('input', { type: 'checkbox', 'aria-label': `${t('ct.h.inc')} ${r.company} ${r.name || r.email}`, checked: !off && (approvable(r) ? picked(r) : r.status === 'approved' || SENT.includes(r.status)),
              disabled: SENT.includes(r.status) || !!ui.busy, onchange: (e) => toggle(r, e.target.checked) })),
          h('td', {}, h('b', {}, r.company), r.region !== 'MA' ? h('span', { class: 'faint' }, ` ${r.region}`) : null,
            h('div', {}, r.name || t('ct.inbox')), r.title ? h('div', { class: 'faint' }, r.title) : null),
          h('td', {}, h('div', { class: `mono addr ${off ? 'faint' : ''}` }, r.email || '—'),
            h('span', { class: 'chip' }, h('span', { class: `dot ${r.risk ? 'madder' : SRC_DOT[r.emailStatus] || ''}` }), t(r.risk ? 'ct.src.risky' : `ct.src.${r.emailStatus}`)), ' ',
            h('span', { class: 'chip' }, h('span', { class: `dot ${ST_DOT[r.status] || ''}` }), t(r.stale ? 'ct.st.stale' : `ct.st.${r.status}`))));
      }))));
}

async function setPick(rows, on) {
  for (let i = 0; i < rows.length; i += 500) { try { await call('pick', { ids: rows.slice(i, i + 500).map((r) => r.id), on }); } catch { break; } }
  await load();
}

/** Starts sending, or says why nothing can leave now. */
async function sendNow() {
  ui.busy = 'send'; paint();
  try {
    const r = await call('sendNow', {});
    toast(r.started ? t('ct.sending') : r.reason === 'nothing' ? t('ct.nothingDue') : t(`send.${r.reason}`, { at: r.at ? dateFmt(new Date(r.at), { weekday: 'long', hour: '2-digit', minute: '2-digit' }) : '' }));
  } catch { /* toast already shown by call() */ }
  ui.busy = ''; await load(); ctx.refresh();
}

async function toggle(r, on) {
  if (approvable(r) || (r.status === 'approved' && !on)) return setPick([r], on);
  if (on && r.status !== 'excluded') { ui.sel = r.id; toast(t(r.problems?.length ? 'ct.fixFirst' : 'ct.noDraftYet')); return paint(); }
  await call(on ? 'include' : 'exclude', { contact: r.id }).catch(() => {});
  ui.rows = null; await load(); // redraw either way: a refused change puts the box back as it was
}

async function approve(rows) {
  const ids = rows.map((r) => r.id);
  if (!ids.length) return toast(t('ct.noSel'));
  // the first approvals unlock autopilot: they count only for emails the student has opened
  const left = Math.min((st?.approvals.needed || 0) - (st?.approvals.done || 0), ids.length) - ids.filter((i) => ui.seen.has(i)).length;
  if (left > 0) { ui.sel = ids.find((i) => !ui.seen.has(i)); toast(t('ct.readFirst', { n: left })); return paint(); } // opens the next one
  const r = { approved: 0, held: 0 };
  try { for (let i = 0; i < ids.length; i += 500) { const x = await call('approve', { ids: ids.slice(i, i + 500) }); r.approved += x.approved; r.held += x.held; } } catch { if (!r.approved) return; }
  toast(t('ct.approved', { n: r.approved }) + (r.held ? ` ${t('ct.held', { n: r.held })}` : ''));
  ui.rows = null; await load(); ctx.refresh();
}

function preview(r) {
  if (!r) return h('aside', { class: 'card ct-preview' }, h('p', { class: 'muted' }, t('ct.pick')));
  if (r.text) ui.seen.add(r.id);
  const words = String(r.text || '').split(/\s+/).filter(Boolean).length;
  return h('aside', { class: 'card ct-preview', 'aria-label': r.company },
    h('div', { class: 'ct-preview-head' }, h('h2', {}, r.company), h('span', { class: 'faint' }, r.title || '')),
    h('dl', { class: 'facts' },
      h('dt', {}, t('ct.to')), h('dd', { class: 'mono' }, r.email || '—'),
      r.phone ? [h('dt', {}, t('ct.phone')), h('dd', { class: 'mono' }, r.phone)] : null,
      h('dt', {}, t('ct.subject')), h('dd', {}, r.subject || '—'),
      h('dt', {}, t('ct.att')), h('dd', {}, t('ct.attValue'))),
    r.text ? h('div', { class: 'letter' }, r.text) : null,
    r.text || r.problems?.length ? h('div', { class: `inline ${r.problems?.length ? 'warn-text' : 'ok-text'}` },
      r.problems?.length ? t('ct.lintBad', { p: r.problems.map(problem).join(', ') }) : t('ct.lintOk', { n: words })) : null,
    r.ai ? h('div', { class: 'faint' }, t('ct.ai')) : null,
    ['guessed', 'catchall'].includes(r.emailStatus) && !SENT.includes(r.status) ? h('div', { class: 'banner warn' }, t('ct.guessNote')) : null,
    r.risk ? h('div', { class: 'banner warn' }, t('ct.riskNote')) : null,
    r.emailStatus === 'unchecked' && !SENT.includes(r.status) ? h('div', { class: 'banner warn' }, t('ct.uncheckedNote')) : null,
    r.reply ? h('div', { class: 'banner' }, h('b', {}, `${t('ct.reply')} · ${r.reply.from}`), h('div', {}, r.reply.subject), h('div', { class: 'faint' }, r.reply.snippet)) : null,
    h('div', { class: 'inline wrap' },
      r.subject != null && !SENT.includes(r.status) ? h('button', { class: 'btn', type: 'button', onclick: () => edit(r) }, t('ct.edit')) : null,
      exclusion(r)));
}

/** Leave a whole company out: says how many people that is, and the same place brings them back. */
function exclusion(r) {
  if (SENT.includes(r.status)) return null;
  const arg = r.domain ? { domain: r.domain } : { company: r.company };
  const act = async (method, done) => { try { await call(method, arg); } catch { return; } toast(t(done, { co: r.company })); ui.rows = null; await load(); ctx.refresh(); };
  if (r.status === 'excluded') return h('button', { class: 'btn', type: 'button', onclick: () => act('include', 'ct.exUndone') }, t('ct.exUndo'));
  const same = ui.rows.filter((x) => (r.domain ? x.domain === r.domain : x.company === r.company) && !SENT.includes(x.status) && x.status !== 'excluded').length;
  return h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => {
    const dlg = h('dialog', {}, h('h2', {}, t('ct.ex.title', { co: r.company })), h('p', {}, t('ct.ex.body', { n: same })),
      h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', autofocus: true, onclick: () => dlg.close() }, t('ct.cancel')),
        h('button', { class: 'btn btn-danger', type: 'button', onclick: () => { dlg.close(); act('exclude', 'ct.exDone'); } }, t('ct.exDomain'))));
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg); dlg.showModal();
  } }, t('ct.exDomain'));
}

function edit(r) {
  const subject = h('input', { type: 'text', value: r.subject || '', maxlength: '200', 'aria-label': t('ct.subject') });
  const text = h('textarea', { rows: '16', maxlength: '6000', 'aria-label': 'Email' }, r.text || '');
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
