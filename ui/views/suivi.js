// Suivi: everything sent, in one table (layout from Suivi.dc.html). The student marks interviews and refusals.
// Reply subjects and senders come from outside: they only ever reach the page as text.
import { h, call, loadError } from '../dom.js';
import { t, dateFmt } from '../i18n.js';

const ui = { data: null, tab: 'all', q: '' };
const STAGE = { reply: ['green', 'wash-green'], interview: ['clay', 'wash-clay'], sent: ['blue', ''], follow: ['blue', ''], refused: ['', ''], handled: ['green', ''], bounced: ['madder', ''], optout: ['madder', ''] };
const TABS = { all: () => true, reply: (r) => ['reply', 'interview', 'handled'].includes(r.stage), sent: (r) => ['sent', 'follow'].includes(r.stage),
  interview: (r) => r.stage === 'interview', refused: (r) => r.stage === 'refused', bounced: (r) => ['bounced', 'optout'].includes(r.stage) };
let root, ctx;

const day = (iso) => (iso ? dateFmt(new Date(iso.length === 10 ? iso + 'T12:00:00' : iso), { day: '2-digit', month: '2-digit' }) : '');

export function render(s, c) {
  ctx = c;
  root = h('div', { class: 'page' }, h('p', { class: 'muted' }, '…'));
  load();
  return root;
}

async function load() {
  try { ui.data = await call('track'); } catch { root.replaceChildren(loadError(load)); return; }
  paint();
}

function summary(c) {
  if (c.interview) return t(c.interview > 1 ? 'tr.sum.interviews' : 'tr.sum.interview', { n: c.interview });
  const waiting = ui.data.rows.filter((r) => r.stage === 'reply').length;
  if (waiting) return t('tr.sum.replies', { n: waiting });
  return c.all ? t('tr.sum.waiting', { n: c.all }) : '';
}

function paint() {
  const { rows, counts } = ui.data;
  const q = ui.q.trim().toLowerCase();
  const list = rows.filter(TABS[ui.tab]).filter((r) => !q || [r.company, r.who, r.title, r.email].some((v) => String(v || '').toLowerCase().includes(q)));
  root.replaceChildren(...[
    h('header', { class: 'page-head' },
      h('div', {}, h('div', { class: 'eyebrow' }, t('tr.eyebrow')), h('h1', {}, t('nav.suivi'))),
      h('p', { class: 'lede-small' }, summary(counts))),
    rows.length > 8 ? h('div', { class: 'ct-tools' }, h('input', { id: 'tr-q', type: 'search', placeholder: t('ct.search'), 'aria-label': t('ct.search'), value: ui.q, oninput: (e) => {
      ui.q = e.target.value; const at = e.target.selectionStart; paint();
      const el = document.getElementById('tr-q'); el.focus(); el.setSelectionRange(at, at);
    } })) : null,
    rows.length ? h('div', { class: 'segmented', role: 'group', 'aria-label': t('tr.filter') },
      Object.keys(TABS).map((k) => h('button', { type: 'button', 'aria-pressed': String(ui.tab === k), onclick: () => { ui.tab = k; paint(); } },
        t(`tr.tab.${k}`), ' ', h('span', { class: 'mono' }, String(rows.filter(TABS[k]).length))))) : null,
    rows.length
      ? h('div', { class: 'table-wrap' }, h('table', { class: 'table tr-table' },
        h('thead', {}, h('tr', {}, ['co', 'route', 'sent', 'stage', 'action'].map((k) => h('th', { scope: 'col', class: k === 'action' ? 'right' : k === 'route' ? 'tr-route' : '' }, t(`tr.h.${k}`))))),
        h('tbody', {}, list.map(row))))
      : h('div', { class: 'empty' }, h('img', { src: 'brand/mark-gilt.svg', alt: '' }),
        h('p', { class: 'serif' }, t('tr.empty')), h('p', { class: 'muted' }, t('tr.emptyBody')),
        h('button', { class: 'btn btn-primary', type: 'button', onclick: () => ctx.go('contacts') }, t('home.cta.contacts'))),
    rows.length ? h('p', { class: 'faint' }, t('tr.foot')) : null,
  ].filter(Boolean));
}

function row(r) {
  const [dot, wash] = STAGE[r.stage] || ['', ''];
  // the reply sits on its own full-width line under the company
  const mail = r.route === 'email' ? h('details', { ontoggle: async (e) => {
    const p = e.target.querySelector('p');
    if (e.target.open && !p.textContent) { try { const m = await call('sentText', { id: r.id }); p.textContent = `${m.subject}\n\n${m.text}`; } catch { /* toast shown */ } }
  } }, h('summary', {}, t('tr.readSent')), h('p')) : null;
  const reply = r.reply?.snippet || mail ? h('tr', { class: 'tr-reply' }, h('td', { colspan: '4' }, r.reply?.snippet ? h('details', {}, h('summary', {}, t('tr.read')), h('p', {}, r.reply.snippet), h('p', { class: 'faint' }, t('tr.answerInGmail', { from: r.reply.from }))) : null, mail)) : null;
  return [h('tr', {},
    h('td', {}, h('b', {}, r.company), h('div', { class: 'faint' }, r.who || r.title || t('ct.inbox'))),
    h('td', { class: 'muted nowrap tr-route' }, t(`tr.route.${r.route}`)),
    h('td', { class: 'mono muted' }, day(r.sentAt)),
    h('td', {}, h('span', { class: `chip ${wash}` }, h('span', { class: `dot ${dot}` }), t(`tr.st.${r.stage}`))),
    h('td', { class: 'right' }, action(r))), reply];
}

function action(r) {
  const mark = (outcome) => async () => { try { await call('markOutcome', { id: r.id, outcome }); } catch { return; } await load(); ctx.refresh(); };
  const late = r.note?.key === 'tr.n.followDue' && r.note.vars.d < new Date().toLocaleDateString('sv');
  const note = r.note ? h('div', { class: 'faint tr-note' }, t(late ? 'tr.n.followWait' : r.note.key, { ...r.note.vars, d: r.note.vars?.d ? day(r.note.vars.d) : '' })) : null;
  if (r.stage === 'reply') return h('div', { class: 'tr-actions' }, note,
    h('div', { class: 'inline end' },
      h('button', { class: 'btn', type: 'button', onclick: mark('interview') }, t('tr.markInterview')),
      h('button', { class: 'btn btn-quiet', type: 'button', onclick: mark('refused') }, t('tr.markRefused')),
      h('button', { class: 'btn btn-quiet', type: 'button', onclick: mark('handled') }, t('tr.markHandled'))));
  if (['interview', 'refused', 'handled'].includes(r.stage)) return h('div', { class: 'tr-actions' },
    h('div', { class: 'faint' }, t(r.stage === 'interview' ? 'tr.bravo' : 'tr.next')),
    h('button', { class: 'btn btn-quiet', type: 'button', onclick: mark(null) }, t('tr.undo')));
  // an answer by phone, or on the company's site: the student records it here
  if (['sent', 'follow'].includes(r.stage)) return h('div', { class: 'tr-actions' }, note,
    h('div', { class: 'inline end' },
      h('button', { class: 'btn btn-quiet', type: 'button', onclick: mark('interview') }, t('tr.st.interview')),
      h('button', { class: 'btn btn-quiet', type: 'button', onclick: mark('refused') }, t('tr.markRefused'))));
  return note;
}
