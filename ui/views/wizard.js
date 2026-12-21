import { h, call, toast, friendly } from '../dom.js';
import { t, getLang } from '../i18n.js';
import { chipEditor } from '../chips.js';

// Six steps. Every step can be left: a test that fails or a file that won't read never traps the student, and whatever
// was skipped can be finished later from Réglages (which reopens this wizard at that step).
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI'];
const W = { step: 0, reached: 0, profile: null, fields: [], cv: null, tested: {}, hw: null, llm: null, mailKind: 'ensmr', onboarded: false };

let ctxRef = null;
const saved = () => W.s?.secrets || {};
/** A step counts as done (green tick) only when its work exists, not just because the student walked past it. */
function stepDone(i) {
  if (i === 1) return !!W.cv;
  if (i === 3) return W.tested.mail === true || (W.tested.mail === undefined && !!(W.s?.mailbox && saved().mail_password));
  if (i === 4) return (W.tested.serper ?? saved().serper) === true && (W.tested.qev ?? saved().qev) === true;
  if (i === 5) return W.tested.llm === true || (W.tested.llm === undefined && !!W.s?.llmReady);
  return true;
}
function rail() {
  const canJump = (i) => W.onboarded || i <= W.reached;
  return h('aside', { class: 'wiz-rail' },
    h('div', { class: 'drag' }),
    h('div', { class: 'logo' }, h('img', { src: matchMedia('(prefers-color-scheme: dark)').matches ? 'brand/logo-dark.svg' : 'brand/logo.svg', alt: '3tachPFE' })),
    h('p', { class: 'rail-tag' }, t('wz.tagline')),
    h('ol', { class: 'wiz-steps' }, ROMAN.map((n, i) => h('li', {},
      h('button', {
        type: 'button', class: `wiz-step ${(i < W.reached || W.onboarded) && i !== W.step && stepDone(i) ? 'done' : ''}`, 'aria-current': i === W.step ? 'step' : undefined,
        disabled: !canJump(i), onclick: () => go(i),
      }, h('span', { class: 'num' }, n), h('span', { class: 'grow' }, t(`wz.s${i}`)), i < W.reached && i !== W.step && stepDone(i) ? h('span', { class: 'tick' }, '✓') : null)))),
    W.onboarded ? h('button', { class: 'btn', type: 'button', onclick: async () => { await ctxRef.refresh(); ctxRef.go('reglages'); } }, t('wz.backToApp')) : null);
}

function head(i, title, lede) {
  return h('header', { class: 'page-head stacked' },
    h('div', { class: 'eyebrow' }, t('wz.stepOf', { n: ROMAN[i] })), h('h1', {}, title), lede ? h('p', { class: 'muted' }, lede) : null);
}

/** Footer: Back, optional skip, primary. A disabled primary always says why, and how to move on anyway. */
function foot({ back = true, next, label, enabled = true, skip, skipLabel, why }) {
  return h('div', { class: 'stack tight-gap' },
    h('div', { class: 'wiz-foot' },
      back && W.step > 0 ? h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => go(W.step - 1) }, t('wz.back')) : h('span'),
      h('div', { class: 'inline gap16' },
        skip ? h('button', { class: 'btn', type: 'button', onclick: skip }, skipLabel || t('wz.later')) : null,
        h('button', { class: 'btn btn-primary', type: 'button', disabled: !enabled, onclick: next }, label))),
    !enabled && why ? h('p', { class: 'faint right' }, why) : null);
}

/** Opened from Réglages for one thing: back there once it is saved, not through the remaining steps. */
const after = async (i) => { if (!W.onboarded) return go(i); await ctxRef.refresh(); ctxRef.go('reglages'); };
let rerender = () => {};
function go(i) { W.step = i; W.reached = Math.max(W.reached, i); rerender(); }

function status(ok, msg) { return h('span', { class: `test-msg ${ok === true ? 'ok' : ok === false ? 'bad' : ''}`, role: ok === false ? 'alert' : 'status' }, msg); }
/** External link that a keyboard can reach (a real href) and that opens in the system browser. */
const ext = (url, text, cls = 'link') => h('a', { class: cls, href: url, onclick: (e) => { e.preventDefault(); window.tach.openExternal(url); } }, text);
const errText = (e) => {
  const m = String(e?.message || e || '').replace(/^Error invoking remote method 'api': Error: /, '').slice(0, 160);
  return /fetch failed|aborted|timeout|timed out|ENOTFOUND|ECONNREFUSED|EAI_AGAIN/i.test(m) ? t('wz.offline') : friendly(m);
};

// I. Language
function stepLang(ctx) {
  const pick = async (l) => { await call('setLang', { lang: l }).catch(() => {}); await ctx.refresh(); };
  return [head(0, t('wz.welcome'), t('wz.welcome.lede')),
    h('div', { class: 'choices', role: 'radiogroup', 'aria-label': 'Langue / Language' },
      [['fr', 'Français', 'Interface en français'], ['en', 'English', 'English interface']].map(([l, n, d]) =>
        h('button', { class: 'choice', type: 'button', role: 'radio', 'aria-checked': String(getLang() === l), onclick: () => pick(l) }, h('b', {}, n), h('span', { class: 'muted' }, d)))),
    h('p', { class: 'muted' }, t('wz.privacy')),
    foot({ back: false, next: () => go(1), label: t('wz.start') })];
}

// II. CV
function stepCv() {
  const msg = h('div');
  const input = h('input', { type: 'file', id: 'cvfile', accept: '.tex,.pdf,.docx', class: 'visually-hidden', onchange: async (e) => {
    const f = e.target.files[0]; if (!f) return;
    msg.replaceChildren(status(null, t('wz.cv.reading')));
    try {
      const r = await call('importCv', { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
      W.cv = { name: f.name, type: r.type }; W.profile = r.profile; rerender();
      if (r.type === 'tex') { const cv = W.cv; call('prepareCv').then((x) => { cv.pdf = x.ok; }, () => { cv.pdf = false; }).then(() => { if (W.step === 1) rerender(); }); }
    } catch (err) { msg.replaceChildren(status(false, `${t('wz.cv.failed')} ${errText(err)}`)); }
    e.target.value = ''; // picking the same file again fires change again
  } });
  return [head(1, t('wz.cv.title'), t('wz.cv.lede')),
    h('label', { class: 'dropzone', for: 'cvfile' }, input,
      h('b', {}, t(W.cv ? 'wz.cv.replace' : 'wz.cv.pick')), h('span', { class: 'muted' }, t('wz.cv.types'))),
    msg,
    W.cv ? h('div', { class: `banner ${W.cv.pdf === false ? 'warn' : ''}`, role: 'status' },
      h('b', { class: 'mono' }, W.cv.name),
      h('span', { class: 'grow' }, t(W.cv.type !== 'tex' ? 'wz.cv.asis' : W.cv.pdf === false ? 'wz.cv.texBad' : W.cv.pdf ? 'wz.cv.texOk' : 'wz.cv.tex'))) : null,
    !W.cv ? h('p', { class: 'faint' }, t('wz.cv.skipNote')) : null,
    foot({ next: () => go(2), label: t('wz.cv.next'), enabled: !!W.cv, skip: W.cv ? null : () => go(2), skipLabel: t('wz.cv.skip'), why: t('wz.cv.need') })];
}

// III. Profile + field. The student checks and corrects; "continue" is their confirmation of every line.
// Typing never redraws the page (it used to, on every key of a confirmed line, and the cursor jumped out of the field).
function stepProfile() {
  const p = W.profile;
  const fieldName = (f) => (getLang() === 'fr' ? f.fr : f.en);
  const err = h('div', { role: 'alert' });
  const inp = (value, set, placeholder = '', type = 'text', name) => h('input', { type, value: value || '', placeholder, name, 'aria-label': placeholder || undefined, oninput: (e) => set(e.target.value) });
  const listsBox = h('div', { class: 'stack tight-gap grow' });
  const drawLists = () => listsBox.replaceChildren(
    h('p', { class: 'faint' }, t('wz.p.targeting.help')),
    ...['titles', 'sectors', 'keywords'].map((k) => chipEditor({
      label: t(`wz.p.t.${k}`), items: p.targeting[k], placeholder: t('wz.p.t.add'),
      onChange: (v) => { p.targeting[k] = v; W.targetEdited = true; },
    })),
    h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => suggest() }, t('wz.p.suggest')));
  // Lists come from the student's own words: filled on their own until the student edits a chip, then only on request.
  async function suggest() {
    try { p.targeting = await call('suggestTargeting', { course: p.course, wish: p.wish }); W.targetEdited = false; drawLists(); } catch {}
  }
  const suggestIfEmpty = () => { if (!W.targetEdited && (p.course || p.wish)) suggest(); };
  drawLists();
  const rows = [
    [t('wz.p.name'), [inp(p.personal.first_name, (v) => (p.personal.first_name = v), t('wz.p.first'), 'text', 'first'), inp(p.personal.last_name, (v) => (p.personal.last_name = v), t('wz.p.last'), 'text', 'last')]],
    [t('wz.p.email'), [inp(p.personal.email, (v) => (p.personal.email = v), 'email', 'email', 'email')]],
    [t('wz.p.phone'), [inp(p.personal.phone, (v) => (p.personal.phone = v), '+2126…')]],
    [t('wz.p.school'), [h('b', {}, 'ENSMR'), inp(p.school.year, (v) => (p.school.year = v), t('wz.p.year'))]],
    [t('wz.p.course'), [h('input', { type: 'text', name: 'course', list: 'course-list', value: p.course, placeholder: t('wz.p.course.ph'),
      oninput: (e) => { p.course = e.target.value; }, onchange: suggestIfEmpty }),
      h('datalist', { id: 'course-list' }, W.fields.map((f) => h('option', { value: fieldName(f) })))]],
    [t('wz.p.wish'), [h('textarea', { rows: 2, placeholder: t('wz.p.wish.ph'), oninput: (e) => { p.wish = e.target.value; }, onchange: suggestIfEmpty }, p.wish)]],
    [t('wz.p.targeting'), [listsBox]],
    [t('wz.p.pfe'), [h('input', { type: 'month', name: 'pfe', value: p.pfe.from, 'aria-label': t('wz.p.from'), onchange: (e) => { p.pfe.from = e.target.value; } }), h('span', {}, '→'),
      h('input', { type: 'month', value: p.pfe.to, 'aria-label': t('wz.p.to'), onchange: (e) => { p.pfe.to = e.target.value; } })]],
    [t('wz.p.regions'), [h('div', { class: 'inline wrap' }, ['MA', 'EU', 'GULF', 'AFRICA'].map((r) => h('label', { class: 'inline' },
      h('input', { type: 'checkbox', name: r === 'MA' ? 'regions' : undefined, checked: p.regions.includes(r), onchange: (e) => { p.regions = e.target.checked ? [...new Set([...p.regions, r])] : p.regions.filter((x) => x !== r); } }), t(`region.${r}`))))]],
    [t('wz.p.project'), [inp(p.featured_project, (v) => (p.featured_project = v))]],
  ];
  const problems = () => {
    const out = [];
    const month = /^20\d\d-(0[1-9]|1[0-2])$/;
    if (!p.personal.first_name.trim()) out.push(['first', t('wz.p.err.first')]);
    if (!p.personal.last_name.trim()) out.push(['last', t('wz.p.err.last')]);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.personal.email.trim())) out.push(['email', t('wz.p.err.email')]);
    if (!p.course.trim() && !p.targeting.keywords.length && !p.targeting.sectors.length) out.push(['course', t('wz.p.err.field')]);
    if (!month.test(p.pfe.from || '') || !month.test(p.pfe.to || '') || p.pfe.from > p.pfe.to) out.push(['pfe', t('wz.p.err.pfe')]);
    if (!p.regions.length) out.push(['regions', t('wz.p.err.regions')]);
    return out;
  };
  const next = async () => {
    const bad = problems();
    if (bad.length) {
      err.replaceChildren(h('div', { class: 'banner warn' }, t('wz.p.missing', { list: bad.map(([, l]) => l).join(', ') })));
      const f = document.querySelector(`.confirm-list [name="${bad[0][0]}"]`);
      f?.setAttribute('aria-invalid', 'true');
      f?.focus({ preventScroll: true });
      err.scrollIntoView({ block: 'center', behavior: 'smooth' }); // the banner sits under the list: bring it into view
      return;
    }
    err.replaceChildren();
    const confirmed = Object.fromEntries(['name', 'email', 'phone', 'school', 'course', 'wish', 'targeting', 'pfe', 'regions', 'project'].map((k) => [k, true]));
    try {
      W.profile = await call('saveProfile', { personal: p.personal, school: p.school, course: p.course, wish: p.wish, targeting: p.targeting, pfe: p.pfe, regions: p.regions, featured_project: p.featured_project, confirmed });
      after(3);
    } catch (e) { err.replaceChildren(h('div', { class: 'banner danger' }, t('wz.p.saveFailed', { e: errText(e) }))); }
  };
  return [head(2, t('wz.p.title'), t('wz.p.lede')),
    h('ul', { class: 'confirm-list' }, rows.map(([label, controls]) => {
      const li = h('li', {}, h('span', { class: 'lbl' }, label), h('span', { class: 'grow inline wrap' }, controls));
      // Name every field by its row label (a placeholder is not a name).
      const cs = li.querySelectorAll('input:not([type=checkbox]),textarea');
      if (cs.length === 1) cs[0].setAttribute('aria-label', label); else cs.forEach((c) => { if (!c.getAttribute('aria-label')) c.setAttribute('aria-label', label); });
      return li;
    })),
    err,
    foot({ next, label: t(W.onboarded ? 'wz.l.done' : 'wz.p.next') })];
}

// IV. Mailbox
function stepMail() {
  const addr = h('input', { type: 'email', id: 'addr', placeholder: W.mailKind === 'ensmr' ? 'prenom.nom@…' : 'vous@gmail.com', value: W.mailAddr ?? W.profile?.personal.email ?? '', oninput: (e) => { W.mailAddr = e.target.value; } });
  const pw = h('input', { type: 'password', id: 'pw', autocomplete: 'off', class: 'mono narrow' });
  const msg = h('span', {}, status(W.tested.mail ?? null, W.tested.mail ? t('wz.m.ok') : t('wz.m.untested')));
  const test = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    msg.replaceChildren(status(null, t('wz.m.testing')));
    if (!pw.value && !saved().mail_password) { msg.replaceChildren(status(false, t('wz.m.noPw'))); btn.disabled = false; return; }
    try {
      await call('setMailbox', { kind: W.mailKind, address: addr.value });
      if (pw.value) await call('setSecret', { name: 'mail_password', value: pw.value });
      pw.value = '';
      const r = await call('testMail');
      W.tested.mail = r.ok; msg.replaceChildren(status(r.ok, r.ok ? t('wz.m.ok') : t('wz.m.notfound')));
      if (r.ok) rerender();
    } catch (err) { msg.replaceChildren(status(false, `${t('wz.m.fail')} ${errText(err)}`)); }
    finally { btn.disabled = false; }
  };
  return [head(3, t('wz.m.title'), t('wz.m.lede')),
    h('div', { class: 'choices', role: 'radiogroup', 'aria-label': t('wz.m.title') },
      [['ensmr', t('wz.m.ensmr'), t('wz.m.ensmr.why'), t('wz.recommended')], ['gmail', t('wz.m.gmail'), t('wz.m.gmail.why'), '']].map(([id, title, why, tag]) =>
        h('button', { class: 'choice', type: 'button', role: 'radio', 'aria-checked': String(W.mailKind === id), onclick: () => { W.mailKind = id; W.tested.mail = undefined; rerender(); } },
          h('span', { class: 'inline spread' }, h('b', {}, title), tag ? h('span', { class: 'tag' }, tag) : null), h('span', { class: 'muted' }, why)))),
    h('section', { class: 'card stack' },
      h('label', { class: 'field', for: 'addr' }, t('wz.m.address'), addr),
      h('h2', {}, t('wz.m.app')),
      h('ol', { class: 'muted steps' },
        h('li', {}, t('wz.m.app0'), ' ', ext('https://myaccount.google.com/signinoptions/twosv', t('wz.m.app0link'))),
        h('li', {}, t('wz.m.app1a'), ' ', ext('https://myaccount.google.com/apppasswords', 'myaccount.google.com/apppasswords'), ' ', t('wz.m.app1b')),
        h('li', {}, t('wz.m.app2')), h('li', {}, t('wz.m.app3'))),
      h('label', { class: 'field', for: 'pw' }, t('wz.m.pw'), pw),
      h('div', { class: 'inline wrap gap14' }, h('button', { class: 'btn', type: 'button', onclick: test }, t('wz.m.test')), msg)),
    foot({ next: () => after(4), label: t(W.onboarded ? 'wz.l.done' : 'wz.m.next'), enabled: stepDone(3), skip: stepDone(3) ? null : () => after(4), why: t('wz.needTest') })];
}

// V. Keys
const KEYS = [
  ['serper', 'Serper', 'https://serper.dev', 'serper.dev'],
  ['qev', 'QuickEmailVerification', 'https://quickemailverification.com', 'quickemailverification.com'],
  ['hunter', 'Hunter', 'https://hunter.io', 'hunter.io'],
];
function stepKeys() {
  return [head(4, t('wz.k.title'), t('wz.k.lede')),
    KEYS.map(([id, name, url, host], i) => {
      const input = h('input', { type: 'password', autocomplete: 'off', class: 'mono grow', placeholder: t('wz.k.paste'), 'aria-label': `${t('wz.k.key')} ${name}` });
      const msg = h('span', {}, status(W.tested[id] ?? null, W.tested[id] ? t('wz.k.valid') : id === 'hunter' ? t('wz.k.optional') : t('wz.k.untested')));
      return h('section', { class: 'card stack tight' },
        h('div', { class: 'inline spread wrap' }, h('h2', {}, h('span', { class: 'clay' }, `${i + 1}. `), name), h('span', { class: 'faint' }, t(`wz.k.${id}.quota`))),
        h('p', { class: 'muted small' }, t(`wz.k.${id}.why`), ' ', ext(url, host)),
        h('ol', { class: 'muted steps small' }, t(`wz.k.${id}.how`).split('|').map((x) => h('li', {}, x))),
        h('div', { class: 'inline wrap gap10' }, input,
          h('button', { class: 'btn', type: 'button', onclick: async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true;
            msg.replaceChildren(status(null, '…'));
            try {
              if (input.value) await call('setSecret', { name: id, value: input.value });
              input.value = '';
              const r = await call('testKey', { name: id });
              W.tested[id] = r.ok;
              msg.replaceChildren(status(r.ok, r.ok ? (r.credits != null ? t('wz.k.credits', { n: r.credits }) : t('wz.k.valid')) : t(r.msg === 'unavailable' ? 'wz.k.unavailable' : 'wz.k.refused')));
              if (r.ok) rerender();
            } catch (err) { msg.replaceChildren(status(false, `${t('wz.k.refused')} ${errText(err)}`)); }
            finally { btn.disabled = false; }
          } }, t('wz.test')), msg));
    }),
    h('p', { class: 'faint' }, t('wz.k.note')),
    foot({ next: () => after(5), label: t(W.onboarded ? 'wz.l.done' : 'wz.k.next'), enabled: stepDone(4), skip: stepDone(4) ? null : () => after(5), why: t('wz.needTest') })];
}

// VI. LLM
async function finish(ctx) {
  try {
    if (!W.onboarded) await call('finishOnboarding');
  } catch { return; }
  if (W.tested.llm) call('enrichProfile').catch(() => {}); // fills experience/projects in the background
  toast(t('wz.done'));
  await ctx.refresh(); ctx.go('accueil');
}
function stepLlm(ctx) {
  if (!W.hw) { call('detectHardware').then((hw) => { W.hw = hw; W.llm ??= hw.suggest; rerender(); }).catch(() => { W.hw = { suggest: 'gemini' }; W.llm ??= 'gemini'; rerender(); }); }
  const hw = W.hw;
  const gpuOk = hw?.suggest === 'ollama';
  const opts = ['gemini', 'groq', 'openrouter', 'ollama'];
  const cur = W.llm || 'gemini';
  const key = h('input', { type: 'password', autocomplete: 'off', class: 'mono grow', 'aria-label': t(`wz.l.${cur}.key`), placeholder: t('wz.k.paste') });
  const msg = h('span', {}, status(W.tested.llm ?? null, W.tested.llm ? t('wz.l.ok') : ''));
  const keyUrls = { gemini: 'https://aistudio.google.com/apikey', groq: 'https://console.groq.com/keys', openrouter: 'https://openrouter.ai/keys', ollama: 'https://ollama.com/download' };
  return [head(5, t('wz.l.title'), t('wz.l.lede')),
    h('div', { class: 'banner' }, h('b', {}, t('wz.l.pc')), h('span', { class: 'grow' }, !hw ? '…' : gpuOk ? t('wz.l.gpu', { gpu: hw.gpu }) : t('wz.l.nogpu'))),
    h('div', { class: 'choices', role: 'radiogroup', 'aria-label': t('wz.l.title') }, opts.map((o) => {
      const off = o === 'ollama' && !gpuOk;
      return h('button', { class: 'choice', type: 'button', role: 'radio', 'aria-checked': String(cur === o), 'aria-disabled': String(off), title: off ? t('wz.l.ollamaOff') : undefined,
        onclick: () => { if (off) toast(t('wz.l.ollamaOff')); else { W.llm = o; W.tested.llm = undefined; rerender(); } } },
        h('span', { class: 'inline spread' }, h('b', {}, t(`wz.l.${o}`)), (hw?.suggest === o) ? h('span', { class: 'tag' }, t('wz.recommended')) : null),
        h('span', { class: 'muted' }, t(`wz.l.${o}.note`)));
    })),
    cur === 'gemini' ? h('p', { class: 'warn-text' }, t('wz.l.geminiWarn')) : null,
    h('div', { class: 'inline wrap gap10' },
      cur === 'ollama' ? h('span', { class: 'muted grow' }, t('wz.l.ollamaHelp')) : key,
      ext(keyUrls[cur], t(cur === 'ollama' ? 'wz.l.install' : 'wz.l.getkey'), 'link small'),
      h('button', { class: 'btn', type: 'button', onclick: async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        msg.replaceChildren(status(null, '…'));
        try {
          await call('setLlm', { provider: cur, model: cur === 'ollama' ? hw?.model : undefined });
          if (key.value) await call('setSecret', { name: 'llm', value: key.value });
          key.value = '';
          const r = await call('testLlm');
          W.tested.llm = r.ok; msg.replaceChildren(status(r.ok, r.ok ? t('wz.l.answered', { s: (r.ms / 1000).toFixed(1) }) : t(r.reason ? `wz.l.err.${r.reason}` : 'wz.k.refused', { model: 'qwen2.5:7b' })));
          if (r.ok) rerender();
        } catch (err) { msg.replaceChildren(status(false, `${t('wz.k.refused')} ${errText(err)}`)); }
        finally { btn.disabled = false; }
      } }, t('wz.test')), msg),
    cur !== 'ollama' ? h('p', { class: 'faint' }, t('wz.l.how')) : null,
    !stepDone(5) ? h('p', { class: 'faint' }, t('wz.l.skipNote')) : null,
    foot({ next: () => finish(ctx), label: t(W.onboarded ? 'wz.l.done' : 'wz.l.finish'), enabled: stepDone(5),
      skip: stepDone(5) ? null : () => finish(ctx), skipLabel: t('wz.l.skip'), why: t('wz.needTest') })];
}

export async function load() {
  [W.profile, W.fields] = await Promise.all([call('getProfile'), call('fields')]);
  W.cv = W.profile.cv?.file ? { name: W.profile.cv.original || W.profile.cv.file, type: W.profile.cv.type, adaptable: W.profile.cv.adaptable } : null;
}

/** Réglages: reopen the wizard at one step (profile, mailbox…), with fresh data. */
export async function openAt(step) {
  await load();
  W.step = step; W.reached = Math.max(W.reached, step);
}

export function render(s, ctx) {
  rerender = ctx.rerender;
  ctxRef = ctx;
  W.onboarded = !!s.onboarded;
  W.s = s;
  if (W.llm == null && s.llm?.provider) W.llm = s.llm.provider; // reopened from Réglages: show what is saved, not the suggestion
  // Saved mailbox: read once. (It used to be re-applied on every redraw, so clicking "Gmail" snapped back to "ENSMR".)
  if (s.mailbox && !W.mailInit) { W.mailKind = s.mailbox.kind; W.mailAddr ??= s.mailbox.address; }
  W.mailInit = true;
  const steps = [stepLang, stepCv, stepProfile, stepMail, stepKeys, stepLlm];
  return h('div', { class: 'wizard' }, rail(),
    h('main', { class: 'wiz-body' }, h('div', { class: 'drag' }), h('div', { class: 'wiz-page' }, steps[Math.min(W.step, steps.length - 1)](ctx))));
}

export const _state = W;
