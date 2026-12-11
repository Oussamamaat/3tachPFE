import { h, call, toast } from '../dom.js';
import { t, getLang } from '../i18n.js';
import { chipEditor } from '../chips.js';

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];
const W = { step: 0, profile: null, fields: [], cv: null, tested: {}, hw: null, llm: null, mailKind: 'ensmr' };

function rail() {
  return h('aside', { class: 'wiz-rail' },
    h('div', { class: 'drag' }),
    h('div', { class: 'logo' }, h('img', { src: matchMedia('(prefers-color-scheme: dark)').matches ? 'brand/logo-dark.svg' : 'brand/logo.svg', alt: '3tachPFE' })),
    h('p', { class: 'rail-tag' }, t('wz.tagline')),
    h('ol', { class: 'wiz-steps' }, ROMAN.map((n, i) => {
      const parts = [h('span', { class: 'num' }, n), h('span', { class: 'grow' }, t(`wz.s${i}`)), i < W.step ? h('span', { class: 'tick' }, '✓') : null];
      // Once set up, any step can be reopened directly (to add a key later without redoing the others).
      const open = W.onboarded && i < ROMAN.length - 1;
      return h('li', { class: `wiz-step ${i < W.step ? 'done' : ''}`, 'aria-current': i === W.step ? 'step' : undefined },
        open ? h('button', { type: 'button', class: 'wiz-jump', onclick: () => go(i) }, parts) : parts);
    })));
}

function head(i, title, lede) {
  return h('header', { class: 'page-head stacked' },
    h('div', { class: 'eyebrow' }, t('wz.stepOf', { n: ROMAN[i] })), h('h1', {}, title), lede ? h('p', { class: 'muted' }, lede) : null);
}

function foot({ back = true, next, label, enabled = true, skip, skipLabel }) {
  return h('div', { class: 'wiz-foot' },
    back && W.step > 0 ? h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => go(W.step - 1) }, t('wz.back')) : h('span'),
    h('div', { class: 'inline gap16' },
      skip ? h('button', { class: 'btn btn-quiet', type: 'button', onclick: skip }, skipLabel || t('wz.later')) : null,
      h('button', { class: 'btn btn-primary', type: 'button', disabled: !enabled, onclick: next }, label)));
}

let rerender = () => {};
function go(i) { W.step = i; rerender(); }

function status(ok, msg) { return h('span', { class: `test-msg ${ok === true ? 'ok' : ok === false ? 'bad' : ''}`, role: 'status' }, msg); }

// I. Language
function stepLang(ctx) {
  const pick = async (l) => { await call('setLang', { lang: l }); await ctx.refresh(); };
  return [head(0, t('wz.welcome'), t('wz.welcome.lede')),
    h('div', { class: 'choices', role: 'radiogroup', 'aria-label': 'Langue / Language' },
      [['fr', 'Français', 'Interface en français'], ['en', 'English', 'English interface']].map(([l, n, d]) =>
        h('button', { class: 'choice', type: 'button', role: 'radio', 'aria-checked': String(getLang() === l), onclick: () => pick(l) }, h('b', {}, n), h('span', { class: 'muted' }, d)))),
    h('p', { class: 'muted' }, t('wz.privacy')),
    foot({ back: false, next: () => go(1), label: t('wz.start') })];
}

// II. CV
function stepCv() {
  const input = h('input', { type: 'file', id: 'cvfile', accept: '.tex,.pdf,.docx', class: 'visually-hidden', onchange: async (e) => {
    const f = e.target.files[0]; if (!f) return;
    msg.replaceChildren(status(null, t(W.tested.llm ? 'wz.cv.readingAi' : 'wz.cv.reading')));
    try {
      const r = await call('importCv', { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
      W.cv = { name: f.name, type: r.type, adaptable: r.adaptable, ai: r.ai, aiError: r.aiError }; W.profile = r.profile; rerender();
    } catch { msg.replaceChildren(status(false, t('wz.cv.failed'))); }
  } });
  const msg = h('div');
  return [head(2, t('wz.cv.title'), t('wz.cv.lede')),
    h('label', { class: 'dropzone', for: 'cvfile' }, input,
      h('b', {}, t('wz.cv.pick')), h('span', { class: 'muted' }, t('wz.cv.types'))),
    msg,
    W.cv ? h('div', { class: `banner ${W.cv.adaptable ? 'ok' : ''}` },
      h('b', { class: 'mono' }, W.cv.name),
      h('span', { class: 'grow' }, t(W.cv.adaptable ? 'wz.cv.tex' : 'wz.cv.asis'))) : null,
    W.cv && !W.cv.adaptable ? h('p', { class: 'faint' }, t('wz.cv.overleaf')) : null,
    W.cv && W.cv.ai !== undefined ? h('p', { class: W.cv.ai ? 'muted' : 'faint' }, W.cv.ai ? t('wz.cv.filledAi') : W.cv.aiError ? t('wz.cv.filledNoAiErr') : t('wz.cv.filledNoAi')) : null,
    foot({ next: () => go(3), label: t('wz.cv.next'), enabled: !!W.cv })];
}

// III. Profile + field
function stepProfile() {
  const p = W.profile;
  const fieldName = (f) => (getLang() === 'fr' ? f.fr : f.en);
  const rows = [
    ['name', t('wz.p.name'), [inp(p.personal.first_name, (v) => (p.personal.first_name = v), t('wz.p.first')), inp(p.personal.last_name, (v) => (p.personal.last_name = v), t('wz.p.last'))]],
    ['email', t('wz.p.email'), [inp(p.personal.email, (v) => (p.personal.email = v), 'email', 'email')]],
    ['phone', t('wz.p.phone'), [inp(p.personal.phone, (v) => (p.personal.phone = v), '+2126…')]],
    ['school', t('wz.p.school'), [inp(`${p.school.name} · ${p.school.year}`, (v) => { const [a, ...b] = v.split('·'); p.school.name = a.trim(); p.school.year = b.join('·').trim(); })]],
    ['course', t('wz.p.course'), [h('input', { type: 'text', list: 'course-list', value: p.course, placeholder: t('wz.p.course.ph'),
      oninput: (e) => { p.course = e.target.value; unconfirmRow(e.target); }, onchange: suggestIfEmpty }),
      h('datalist', { id: 'course-list' }, W.fields.map((f) => h('option', { value: fieldName(f) })))]],
    ['wish', t('wz.p.wish'), [h('textarea', { rows: 2, placeholder: t('wz.p.wish.ph'), oninput: (e) => { p.wish = e.target.value; unconfirmRow(e.target); }, onchange: suggestIfEmpty }, p.wish)]],
    ['targeting', t('wz.p.targeting'), [h('div', { class: 'stack tight-gap grow' },
      h('p', { class: 'faint' }, t('wz.p.targeting.help')),
      ['titles', 'sectors', 'keywords'].map((k) => chipEditor({
        label: t(`wz.p.t.${k}`), items: p.targeting[k], placeholder: t('wz.p.t.add'),
        onChange: (v) => { p.targeting[k] = v; W.targetEdited = true; if (p.confirmed.targeting) { p.confirmed.targeting = false; rerender(); } },
      })),
      h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => suggest() }, t('wz.p.suggest')))]],
    ['pfe', t('wz.p.pfe'), [h('input', { type: 'month', value: p.pfe.from, 'aria-label': t('wz.p.from'), onchange: (e) => { p.pfe.from = e.target.value; unconfirm('pfe'); } }), h('span', {}, '→'),
      h('input', { type: 'month', value: p.pfe.to, 'aria-label': t('wz.p.to'), onchange: (e) => { p.pfe.to = e.target.value; unconfirm('pfe'); } })]],
    ['regions', t('wz.p.regions'), [h('div', { class: 'inline wrap' }, ['MA', 'EU', 'GULF', 'AFRICA'].map((r) => h('label', { class: 'inline' },
      h('input', { type: 'checkbox', checked: p.regions.includes(r), onchange: (e) => { p.regions = e.target.checked ? [...p.regions, r] : p.regions.filter((x) => x !== r); unconfirm('regions'); } }), t(`region.${r}`))))]],
    ['project', t('wz.p.project'), [inp(p.featured_project, (v) => (p.featured_project = v))]],
  ];
  // Lists come from the student's own words; "suggest" replaces them, the first fill happens on its own.
  // Until the student edits a chip, the lists follow their course + wish; after that only the button replaces them.
  async function suggest() {
    p.targeting = await call('suggestTargeting', { course: p.course, wish: p.wish });
    W.targetEdited = false; p.confirmed.targeting = false; rerender();
  }
  function suggestIfEmpty() { if (!W.targetEdited && (p.course || p.wish)) suggest(); }
  function inp(value, set, placeholder = '', type = 'text', key) {
    return h('input', { type, value: value || '', placeholder, oninput: (e) => { set(e.target.value); unconfirmRow(e.target); } });
  }
  function unconfirmRow(el) { const k = el.closest('li').dataset.key; unconfirm(k); }
  function unconfirm(k) { if (p.confirmed[k]) { p.confirmed[k] = false; rerender(); } }
  const done = rows.filter(([k]) => p.confirmed[k]).length;
  return [head(3, t('wz.p.title'), t('wz.p.lede')),
    h('ul', { class: 'confirm-list' }, rows.map(([k, label, controls]) => h('li', { 'data-key': k },
      h('span', { class: 'lbl' }, label), h('span', { class: 'grow inline wrap' }, controls),
      h('button', { type: 'button', class: `btn confirm ${p.confirmed[k] ? 'is-ok' : ''}`, 'aria-pressed': String(!!p.confirmed[k]),
        onclick: () => { p.confirmed[k] = !p.confirmed[k]; rerender(); } }, p.confirmed[k] ? `✓ ${t('wz.p.confirmed')}` : t('wz.p.confirm'))))),
    h('div', { class: 'wiz-foot' }, h('span', { class: 'muted' }, t('wz.p.count', { n: done, total: rows.length })),
      h('div', { class: 'inline gap16' },
        h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => go(2) }, t('wz.back')),
        h('button', { class: 'btn btn-primary', type: 'button', disabled: done !== rows.length, onclick: async () => {
          try { W.profile = await call('saveProfile', { personal: p.personal, school: p.school, course: p.course, wish: p.wish, targeting: p.targeting, pfe: p.pfe, regions: p.regions, featured_project: p.featured_project, confirmed: p.confirmed }); go(4); } catch {}
        } }, t('wz.p.next'))))];
}

// IV. Mailbox
function stepMail() {
  const addr = h('input', { type: 'email', id: 'addr', placeholder: W.mailKind === 'ensmr' ? 'prenom.nom@…' : 'vous@gmail.com', value: W.profile?.personal.email || '' });
  const pw = h('input', { type: 'password', id: 'pw', autocomplete: 'off', class: 'mono narrow' });
  const msg = h('span', {}, status(W.tested.mail ?? null, W.tested.mail ? t('wz.m.ok') : t('wz.m.untested')));
  const test = async () => {
    msg.replaceChildren(status(null, t('wz.m.testing')));
    try {
      await call('setMailbox', { kind: W.mailKind, address: addr.value });
      if (pw.value) await call('setSecret', { name: 'mail_password', value: pw.value });
      pw.value = '';
      const r = await call('testMail');
      W.tested.mail = r.ok; msg.replaceChildren(status(r.ok, r.ok ? t('wz.m.ok') : t('wz.m.notfound')));
      rerender();
    } catch { msg.replaceChildren(status(false, t('wz.m.fail'))); }
  };
  return [head(4, t('wz.m.title'), t('wz.m.lede')),
    h('div', { class: 'choices', role: 'radiogroup', 'aria-label': t('wz.m.title') },
      [['ensmr', t('wz.m.ensmr'), t('wz.m.ensmr.why'), t('wz.recommended')], ['gmail', t('wz.m.gmail'), t('wz.m.gmail.why'), '']].map(([id, title, why, tag]) =>
        h('button', { class: 'choice', type: 'button', role: 'radio', 'aria-checked': String(W.mailKind === id), onclick: () => { W.mailKind = id; W.tested.mail = undefined; rerender(); } },
          h('span', { class: 'inline spread' }, h('b', {}, title), tag ? h('span', { class: 'tag' }, tag) : null), h('span', { class: 'muted' }, why)))),
    h('section', { class: 'card stack' },
      h('label', { class: 'field', for: 'addr' }, t('wz.m.address'), addr),
      h('h2', {}, t('wz.m.app')),
      h('ol', { class: 'muted steps' },
        h('li', {}, t('wz.m.app1a'), ' ', h('a', { class: 'link', onclick: () => window.tach.openExternal('https://myaccount.google.com/apppasswords') }, 'myaccount.google.com/apppasswords'), ' ', t('wz.m.app1b')),
        h('li', {}, t('wz.m.app2')), h('li', {}, t('wz.m.app3'))),
      h('label', { class: 'field', for: 'pw' }, t('wz.m.pw'), pw),
      h('div', { class: 'inline wrap gap14' }, h('button', { class: 'btn', type: 'button', onclick: test }, t('wz.m.test')), msg)),
    foot({ next: () => go(5), label: t('wz.m.next'), enabled: !!W.tested.mail, skip: () => go(5) })];
}

// V. Keys
const KEYS = [
  ['serper', 'Serper', 'https://serper.dev', 'serper.dev'],
  ['qev', 'QuickEmailVerification', 'https://quickemailverification.com', 'quickemailverification.com'],
  ['hunter', 'Hunter', 'https://hunter.io', 'hunter.io'],
];
function stepKeys(ctx) {
  return [head(5, t('wz.k.title'), t('wz.k.lede')),
    KEYS.map(([id, name, url, host], i) => {
      const input = h('input', { type: 'password', autocomplete: 'off', class: 'mono grow', placeholder: t('wz.k.paste'), 'aria-label': `${t('wz.k.key')} ${name}` });
      const msg = h('span', {}, status(W.tested[id] ?? null, W.tested[id] ? t('wz.k.valid') : id === 'hunter' ? t('wz.k.optional') : t('wz.k.untested')));
      return h('section', { class: 'card stack tight' },
        h('div', { class: 'inline spread wrap' }, h('h2', {}, h('span', { class: 'clay' }, `${i + 1}. `), name), h('span', { class: 'faint' }, t(`wz.k.${id}.quota`))),
        h('p', { class: 'muted small' }, t(`wz.k.${id}.why`), ' ', h('a', { class: 'link', onclick: () => window.tach.openExternal(url) }, host)),
        h('div', { class: 'inline wrap gap10' }, input,
          h('button', { class: 'btn', type: 'button', onclick: async () => {
            msg.replaceChildren(status(null, '…'));
            try {
              if (input.value) await call('setSecret', { name: id, value: input.value });
              input.value = '';
              const r = await call('testKey', { name: id });
              W.tested[id] = r.ok;
              msg.replaceChildren(status(r.ok, r.ok ? (r.credits != null ? t('wz.k.credits', { n: r.credits }) : t('wz.k.valid')) : t('wz.k.refused')));
              if (r.ok) rerender();
            } catch { msg.replaceChildren(status(false, t('wz.k.refused'))); }
          } }, t('wz.test')), msg));
    }),
    h('p', { class: 'faint' }, t('wz.k.note')),
    foot({ next: () => finish(ctx), label: t('wz.l.finish'), enabled: !!(W.tested.serper && W.tested.qev), skip: () => finish(ctx) })];
}

// II. LLM: before the CV, so the AI can fill the profile from it. Skippable: the app then reads the CV
// without AI and writes emails from templates.
function stepLlm() {
  if (!W.hw) { call('detectHardware').then((hw) => { W.hw = hw; rerender(); }).catch(() => { W.hw = { suggest: 'gemini' }; rerender(); }); }
  const hw = W.hw;
  const gpuOk = hw?.suggest === 'ollama';
  // A free online model is recommended to everyone: a local model keeps the graphics card busy for minutes.
  const opts = ['gemini', 'groq', 'openrouter', 'ollama'];
  const cur = W.llm || 'gemini';
  const key = h('input', { type: 'password', autocomplete: 'off', class: 'mono grow', 'aria-label': t(`wz.l.${cur}.key`), placeholder: t('wz.k.paste') });
  const msg = h('span', {}, status(W.tested.llm ?? null, W.tested.llm ? t('wz.l.ok') : W.llmError ? t(`wz.l.err.${W.llmError}`, { model: hw?.model || 'qwen2.5:7b' }) : ''));
  const keyUrls = { gemini: 'https://aistudio.google.com/apikey', groq: 'https://console.groq.com/keys', openrouter: 'https://openrouter.ai/keys', ollama: 'https://ollama.com/download' };
  return [head(1, t('wz.l.title'), t('wz.l.lede')),
    h('div', { class: 'banner' }, h('b', {}, t('wz.l.pc')), h('span', { class: 'grow' }, !hw ? '…' : gpuOk ? t('wz.l.gpu', { gpu: hw.gpu }) : t('wz.l.nogpu'))),
    h('div', { class: 'choices', role: 'radiogroup', 'aria-label': t('wz.l.title') }, opts.map((o) => {
      const off = o === 'ollama' && !gpuOk;
      return h('button', { class: 'choice', type: 'button', role: 'radio', 'aria-checked': String(cur === o), 'aria-disabled': String(off),
        onclick: () => { if (!off) { W.llm = o; W.tested.llm = undefined; rerender(); } } },
        h('span', { class: 'inline spread' }, h('b', {}, t(`wz.l.${o}`)), o === 'gemini' ? h('span', { class: 'tag' }, t('wz.recommended')) : null),
        h('span', { class: 'muted' }, t(`wz.l.${o}.note`)));
    })),
    cur === 'gemini' ? h('p', { class: 'warn-text' }, t('wz.l.geminiWarn')) : null,
    h('div', { class: 'inline wrap gap10' },
      cur === 'ollama' ? h('span', { class: 'muted grow' }, t('wz.l.ollamaHelp')) : key,
      h('a', { class: 'link small', onclick: () => window.tach.openExternal(keyUrls[cur]) }, t(cur === 'ollama' ? 'wz.l.install' : 'wz.l.getkey')),
      h('button', { class: 'btn', type: 'button', onclick: async () => {
        msg.replaceChildren(status(null, '…'));
        try {
          await call('setLlm', { provider: cur, model: cur === 'ollama' ? hw?.model : undefined });
          if (key.value) await call('setSecret', { name: 'llm', value: key.value });
          key.value = '';
          const r = await call('testLlm');
          W.tested.llm = r.ok;
          W.llmError = r.ok ? null : r.reason;
          rerender();
        } catch { W.tested.llm = false; W.llmError = 'other'; rerender(); }
      } }, t('wz.test')), msg),
    h('p', { class: 'faint' }, t('wz.l.skipNote')),
    foot({ next: () => go(2), label: t('wz.l.next'), enabled: !!W.tested.llm,
      skip: async () => { await call('clearLlm').catch(() => {}); W.tested.llm = false; W.llmError = null; go(2); }, skipLabel: t('wz.l.skip') })];
}

// Last step: the app is ready.
async function finish(ctx) {
  await call('finishOnboarding');
  toast(t('wz.done'));
  await ctx.refresh(); ctx.go('accueil');
}

export async function load() {
  [W.profile, W.fields] = await Promise.all([call('getProfile'), call('fields')]);
  if (W.profile.cv?.file) W.cv = { name: W.profile.cv.original || W.profile.cv.file, type: W.profile.cv.type, adaptable: W.profile.cv.adaptable };
}

export function render(s, ctx) {
  rerender = ctx.rerender;
  if (s.mailbox) W.mailKind = s.mailbox.kind;
  W.onboarded = !!s.onboarded;
  const steps = [stepLang, stepLlm, stepCv, stepProfile, stepMail, stepKeys];
  return h('div', { class: 'wizard' }, rail(),
    h('main', { class: 'wiz-body' }, h('div', { class: 'drag' }), h('div', { class: 'wiz-page' }, steps[Math.min(W.step, steps.length - 1)](ctx))));
}

export const _state = W;
