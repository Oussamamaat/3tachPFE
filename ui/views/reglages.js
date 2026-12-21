// Réglages: what is set up, what is missing, and one button per line that reopens the setup at that step.
// Anything skipped in the wizard ("Plus tard", "Continuer sans CV", "Terminer sans IA") is finished from here.
import { h, call, toast, friendly } from '../dom.js';
import { t } from '../i18n.js';

let profile = null;
let imported = null; // the last import's result, kept while the screen redraws

export function render(s, ctx) {
  const page = h('div', { class: 'page' });
  const importCard = () => {
    const input = h('input', { type: 'file', id: 'histfile', accept: '.csv,.json', class: 'visually-hidden', onchange: async (e) => {
      const f = e.target.files[0]; if (!f) return;
      try { imported = { ok: true, ...(await call('importData', { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })) }; } catch (err) { imported = { ok: false, msg: friendly(String(err.message || err).replace(/^Error invoking remote method 'api': Error: /, '')) }; }
      draw();
    } });
    return h('section', { class: 'card stack' },
      h('h2', {}, t('rg.import')), h('p', { class: 'muted' }, t('rg.import.why')),
      h('div', { class: 'inline' }, input, h('label', { class: 'btn', for: 'histfile' }, t('rg.import.btn'))),
      imported ? h('p', { class: imported.ok ? 'ok-text' : 'warn-text', role: 'status' }, imported.ok ? t('rg.import.done', imported) : imported.msg) : null);
  };
  // Built once, not in draw(): a redraw must not erase a number being typed.
  const limits = h('form', { class: 'card stack', onsubmit: async (e) => {
    e.preventDefault();
    const { from, to, ...rest } = Object.fromEntries(new FormData(e.target));
    const caps = Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, Number(v)]));
    try { await call('setLimits', { caps, window: { from, to } }); } catch { return; } // call() already showed the reason
    toast(t(caps.emails_per_day > 50 ? 'rg.limits.high' : 'rg.limits.saved')); ctx.refresh();
  } },
    h('h2', {}, t('rg.limits')), h('p', { class: 'muted' }, t('rg.limits.why')),
    h('div', { class: 'limits' }, [['emails_per_day', 500], ['per_company_per_day', 50], ['applications_per_day', 200]].map(([k, max]) =>
      h('label', { class: 'field' }, t(`rg.limits.${k}`), h('input', { type: 'number', name: k, min: 1, max, step: 1, required: true, value: s.caps[k] }))),
      [['from', 'rg.hours.from'], ['to', 'rg.hours.to']].map(([k, label]) => h('label', { class: 'field' }, t(label), h('input', { type: 'time', name: k, required: true, value: s.window[k] })))),
    h('p', { class: 'faint' }, t('rg.limits.note')),
    h('div', { class: 'inline' }, h('button', { class: 'btn', type: 'submit' }, t('rg.limits.save'))));
  const draw = () => {
    const p = profile;
    const items = [
      // [key, wizard step, state: 'ok' | 'missing' | 'optional' | null (loading)]
      ['cv', 1, p ? (p.cv?.file ? 'ok' : 'missing') : null],
      ['profile', 2, p ? (p.personal?.first_name && (p.course || p.targeting?.keywords?.length || p.targeting?.sectors?.length) ? 'ok' : 'missing') : null],
      ['mail', 3, s.mailbox && s.secrets.mail_password ? 'ok' : 'missing'],
      ['serper', 4, s.secrets.serper ? 'ok' : 'missing'],
      ['qev', 4, s.secrets.qev ? 'ok' : 'missing'],
      ['hunter', 4, s.secrets.hunter ? 'ok' : 'optional'],
      ['llm', 5, s.llmReady ? 'ok' : 'missing'],
    ];
    const firstMissing = items.find(([, , st]) => st === 'missing');
    const missing = items.filter(([, , st]) => st === 'missing').length;
    page.replaceChildren(
      h('header', { class: 'page-head' },
        h('div', {}, h('div', { class: 'eyebrow' }, t('rg.eyebrow')), h('h1', {}, t('nav.reglages'))),
        h('p', { class: 'lede-small' }, missing ? t('rg.missingN', { n: missing }) : t('rg.allOk'))),
      h('p', { class: 'muted' }, t('rg.lede')),
      h('ul', { class: 'setup-list' }, items.map(([key, step, st]) => {
        const dot = st === 'ok' ? 'green' : st === 'missing' ? 'saffron' : '';
        return h('li', {},
          h('span', { class: 'what' }, h('b', {}, t(`rg.${key}`)), h('span', { class: 'faint' }, t(`rg.${key}.why`))),
          h('span', { class: 'chip nowrap' }, h('span', { class: `dot ${dot}` }), st ? t(`rg.st.${st}`) : '…'),
          h('button', { class: `btn ${firstMissing && firstMissing[0] === key ? 'btn-primary' : ''}`, type: 'button', 'aria-label': `${t(st === 'ok' ? 'rg.edit' : 'rg.set')}: ${t(`rg.${key}`)}`, onclick: () => ctx.setup(step) },
            t(st === 'ok' ? 'rg.edit' : 'rg.set')));
      })),
      h('div', { class: 'inline' }, h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => ctx.setup(0) }, t('rg.all'))),
      limits, importCard());
  };
  draw();
  call('getProfile').then((p) => { profile = p; draw(); }).catch(() => {});
  return page;
}
