// Offres (auto-apply route): ranked internships for the student's targeting -> packet (letter + CV) -> apply.
// Layout from Offres.dc.html. Offer text comes from the web: it only reaches the page as text (h() never parses HTML),
// and links open only through the engine (stored URL, allowlisted host), never from a URL the page holds.
import { h, call, toast, loadError, friendly } from '../dom.js';
import { t, dateFmt } from '../i18n.js';

const ui = { rows: null, sel: null, busy: '', show: 'open' };
const REGION_DOT = { MA: 'clay', EU: 'blue', GULF: 'saffron', AFRICA: 'green' };
const ST_DOT = { ready: 'clay', applied: 'green', emailed: 'green', dismissed: '' };
const OPEN = ['new', 'ready'];
let root, ctx;

export function render(s, c) {
  ctx = c;
  root = h('div', { class: 'page offres' });
  if (ui.rows) paint(); else root.append(h('p', { class: 'muted' }, '…'));
  load(); // refresh in the background: the list may have changed since the last visit
  return root;
}

async function load() {
  try {
    const [rows, p] = await Promise.all([call('offers'), call('getProfile')]);
    ui.rows = rows;
    ui.noTargeting = !p.targeting?.keywords?.length && !p.targeting?.sectors?.length;
  } catch { root.replaceChildren(loadError(() => { root.replaceChildren(h('p', { class: 'muted' }, '…')); load(); })); return; }
  if (!ui.rows.some((o) => o.id === ui.sel)) ui.sel = ui.rows.find((o) => OPEN.includes(o.status))?.id || ui.rows[0]?.id || null;
  paint();
}

async function run(key, method, args, done) {
  ui.busy = key; paint();
  let r = null;
  try { r = await call(method, args); if (done) toast(t(done, r) + (key === 'harvest' && r?.errors ? ` ${t('of.someDown', { n: r.errors })}` : '')); }
  catch { /* toast already shown by call() */ }
  finally { ui.busy = ''; await load(); ctx.refresh(); }
  return r;
}

function paint() {
  const rows = ui.rows.filter((o) => (ui.show === 'open' ? OPEN.includes(o.status) : !OPEN.includes(o.status)));
  const sel = ui.rows.find((o) => o.id === ui.sel);
  const busy = !!ui.busy;
  const open = ui.rows.filter((o) => OPEN.includes(o.status)).length;
  root.replaceChildren(...[
    h('header', { class: 'page-head' },
      h('div', {}, h('div', { class: 'eyebrow' }, t('of.eyebrow', { n: open })), h('h1', {}, t('nav.offres'))),
      ui.rows.length ? h('div', { class: 'inline wrap' },
        h('div', { class: 'segmented', role: 'group', 'aria-label': t('of.show') },
          ['open', 'done'].map((k) => h('button', { type: 'button', 'aria-pressed': String(ui.show === k), onclick: () => { ui.show = k; paint(); } }, t(`of.show.${k}`)))),
        h('button', { class: 'btn', type: 'button', disabled: busy, onclick: () => run('harvest', 'harvestOffers', {}, 'of.found') }, t('of.more'))) : null),
    ui.busy === 'harvest' ? h('div', { class: 'banner', role: 'status' }, t('of.searching')) : null,
    ui.rows.length
      ? h('div', { class: 'ct-split' }, list(rows), aside(sel))
      : ui.noTargeting
        // The search ranks by the student's lists: with none, the button could only fail. Lead to the profile instead.
        ? h('div', { class: 'empty' }, h('img', { src: 'brand/mark-gilt.svg', alt: '' }),
          h('p', { class: 'serif' }, t('of.empty')), h('p', { class: 'muted' }, t('of.needProfile')),
          h('button', { class: 'btn btn-primary', type: 'button', onclick: () => ctx.setup(2) }, t('of.editProfile')))
      : h('div', { class: 'empty' }, h('img', { src: 'brand/mark-gilt.svg', alt: '' }),
        h('p', { class: 'serif' }, t('of.empty')), h('p', { class: 'muted' }, t('of.emptyBody')),
        h('button', { class: 'btn btn-primary', type: 'button', disabled: busy, onclick: () => run('harvest', 'harvestOffers', {}, 'of.found') }, t(ui.busy === 'harvest' ? 'of.searching' : 'of.find'))),
  ].filter(Boolean));
}

const until = (o) => (o.validThrough && !Number.isNaN(Date.parse(o.validThrough)) ? t('of.until', { d: dateFmt(new Date(o.validThrough), { day: 'numeric', month: 'short' }) }) : '');

function list(rows) {
  if (!rows.length) return h('div', { class: 'card grow-3 muted' }, t('of.none'));
  return h('ul', { class: 'card of-list grow-3', 'aria-label': t('of.list') }, rows.map((o) =>
    h('li', { 'aria-current': String(o.id === ui.sel) },
      h('button', { type: 'button', class: 'of-row', onclick: () => { ui.sel = o.id; paint(); } },
        h('span', { class: 'of-score serif', title: t('of.scoreWhy') }, String(o.score)),
        h('span', { class: 'grow' }, h('b', {}, o.title), h('br'), h('span', { class: 'faint' }, [o.company, o.location, until(o)].filter(Boolean).join(' · '))),
        h('span', { class: 'chip nowrap' }, h('span', { class: `dot ${REGION_DOT[o.region] || ''}` }), t(`of.r.${o.region}`)),
        h('span', { class: 'faint of-state nowrap' }, t(`of.st.${o.status}`))))));
}

function aside(o) {
  if (!o) return h('aside', { class: 'card ct-preview' }, h('p', { class: 'muted' }, t('of.pick')));
  const busy = !!ui.busy;
  const posted = o.postedAt && !Number.isNaN(Date.parse(o.postedAt)) ? dateFmt(new Date(o.postedAt), { day: 'numeric', month: 'short' }) : '';
  const p = o.packet;
  const checks = [
    [!!o.letter && !p?.problems?.length, o.letter ? (p?.problems?.length ? t('of.c.letterBad', { p: p.problems.join(', ') }) : t('of.c.letter')) : t('of.c.noLetter')],
    // files row only once a packet exists (before that the letter row already says nothing is written)
    p ? [!!p.files?.includes('letter_pdf') && p.files.includes('cv'), p.errors?.length ? t('of.c.files', { e: friendly(p.errors[0]) })
      : !p.files?.includes('cv') ? t('of.c.noCv') : t('of.c.pdf')] : null,
    [!o.again, o.again ? t('of.c.again') : t('of.c.first')],
  ].filter(Boolean);
  const done = ['applied', 'emailed'].includes(o.status);
  const primary = done ? null
    : !o.letter ? h('button', { class: 'btn btn-primary', type: 'button', disabled: busy, onclick: () => run('packet', 'buildPacket', { id: o.id }, 'of.built') }, t(ui.busy === 'packet' ? 'of.building' : 'of.build'))
    : o.email ? h('button', { class: 'btn btn-primary', type: 'button', disabled: busy, onclick: async () => { if (await run('email', 'emailOffer', { id: o.id }, 'of.emailed')) ctx.go('contacts'); } }, t('of.email'))
    : o.fill?.state === 'ready' && o.formOpen ? h('button', { class: 'btn btn-primary', type: 'button', disabled: busy, onclick: () => send(o) }, t(ui.busy === 'submit' ? 'of.sending' : 'of.send'))
    : h('button', { class: 'btn btn-primary', type: 'button', disabled: busy, onclick: () => run('fill', 'fillOffer', { id: o.id }, 'of.filled') }, t(ui.busy === 'fill' ? 'of.filling' : o.fill ? 'of.refill' : 'of.fill'));
  return h('aside', { class: 'card ct-preview', 'aria-label': t('of.packet') },
    h('div', {}, h('div', { class: 'eyebrow' }, t('of.packetFrom', { s: o.source })), h('h2', {}, o.title),
      h('div', { class: 'muted' }, [o.company, o.location, posted, until(o)].filter(Boolean).join(' · '))),
    o.letter ? h('div', { class: 'letter' }, o.letter) : h('p', { class: 'muted clip-4' }, o.description.slice(0, 600)),
    done ? null : h('div', { class: 'strong' }, t('of.checks')),
    done ? null : h('ul', { class: 'checks' }, checks.map(([ok, text]) => h('li', {}, h('span', { class: ok ? 'ok-text' : 'warn-text' }, ok ? '✓' : '!'), ' ', text))),
    o.email && !done ? h('div', { class: 'banner' }, t('of.hasEmail', { e: o.email })) : null,
    !o.email && !done && o.fill ? fillPanel(o) : null,
    h('div', { class: 'inline wrap' }, primary,
      !done && !o.email ? h('button', { class: `btn ${o.letter ? '' : 'btn-quiet'}`, type: 'button', disabled: busy, onclick: () => run('applied', 'markApplied', { id: o.id }, 'of.marked') }, t('of.markApplied')) : null,
      o.letter ? h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => call('showPacket', { id: o.id }).catch(() => {}) }, t('of.folder')) : null,
      o.status === 'applied' && !['submitted', 'unverified'].includes(o.fill?.state) ? h('button', { class: 'btn btn-quiet', type: 'button', disabled: busy, onclick: () => run('applied', 'unmarkApplied', { id: o.id }) }, t('of.unmark')) : null,
      h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => call('openOffer', { id: o.id }).catch(() => {}) }, t('of.see')),
      !done ? h('button', { class: 'btn btn-quiet', type: 'button', disabled: busy, onclick: () => run('dismiss', 'dismissOffer', { id: o.id, on: o.status !== 'dismissed' }) }, t(o.status === 'dismissed' ? 'of.restore' : 'of.dismiss')) : null),
    done ? null : h('p', { class: 'faint' }, t(o.email ? 'of.footEmail' : 'of.foot')));
}

// What the form fill left: the fields the student answers here (saved and reused on every later form), or what to do in Edge.
function fillPanel(o) {
  const f = o.fill;
  if (f.state === 'ready' && !o.formOpen) return h('div', { class: 'banner warn' }, t('of.reopen'));
  if (f.state === 'ready') return h('div', { class: 'banner' }, h('b', {}, t('of.readyTitle', { n: f.fields || 0 })), h('div', {}, t('of.readyBody')),
    o.approved ? h('div', { class: 'faint' }, t('of.approvedNote')) : null);
  if (f.state === 'closed') return h('div', { class: 'banner warn' }, t('of.closed'));
  if (f.reason !== 'missing') return h('div', { class: 'banner warn' }, t(`of.why.${f.reason}`) === `of.why.${f.reason}` ? String(f.reason || '') : t(`of.why.${f.reason}`));
  // A choice field gets the site's own options: a typed answer that matches none of them sent the student round the
  // "missing" loop again on the next fill.
  const inputs = f.missing.filter((m) => m.kind !== 'file').map((m) => ({ m, el: m.options?.length
    ? h('select', { 'aria-label': m.label }, h('option', { value: '' }, '—'), m.options.map((x) => h('option', { value: x }, x)))
    : h('input', { type: 'text', maxlength: '2000', 'aria-label': m.label }) }));
  return h('div', { class: 'banner warn stack' }, h('b', {}, t('of.missing', { n: f.missing.length })),
    f.missing.filter((m) => m.kind === 'file').map((m) => h('div', {}, t('of.attach', { f: m.label.replace(/\s*\[[^\]]*\]\s*/g, ' ').trim() }))),
    inputs.map(({ m, el }) => h('label', { class: 'field' }, h('span', {}, m.label), el)),
    h('div', { class: 'inline wrap' },
      h('button', { class: 'btn', type: 'button', disabled: !!ui.busy, onclick: async () => {
        for (const { m, el } of inputs) if (el.value.trim()) await call('answerField', { id: o.id, label: m.label, value: el.value.trim() });
        await run('fill', 'fillOffer', { id: o.id }, 'of.filled');
      } }, t('of.saveRefill'))),
    h('div', { class: 'faint' }, t('of.missingNote')));
}

async function send(o) {
  if (!o.approved) { try { await call('approveApplication', { id: o.id }); } catch { return; } }
  const r = await run('submit', 'submitApplication', { id: o.id });
  if (r) toast(t(`of.res.${r.state}`, { r: (r.reasons || []).map((x) => t(`of.gate.${x}`)).join(', ') || r.reason || '' }));
}
