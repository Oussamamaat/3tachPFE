import { h, call, toast } from '../dom.js';
import { t, dateFmt } from '../i18n.js';

function nextStep(s) {
  const c = s.counts;
  // Réglages lists what is missing, each with its own button (not the whole wizard again from step I)
  if (!s.onboarded) return ['setup', {}, 'reglages'];
  if (c.replies > 0) return ['replies', { n: c.replies }, 'suivi'];
  if (s.paused) return ['paused', {}, 'suivi'];
  if (c.contacts === 0) return ['contacts', {}, 'contacts']; // works before any key or mailbox is set up
  if (!s.mailbox || !s.secrets.mail_password) return ['mailbox', {}, 'reglages'];
  if (['mailbox', 'no_cv', 'disk'].includes(s.sending?.reason)) return ['blocked', {}, 'reglages'];
  if (s.approvals.done < s.approvals.needed) return ['approve', { n: s.approvals.needed - s.approvals.done }, 'contacts'];
  return [s.autopilot ? 'running' : 'manual', {}, s.autopilot ? 'suivi' : 'contacts'];
}

/** Why emails that are ready to leave are not leaving, in one line. */
function whyNot(s) {
  const x = s.sending;
  if (!x?.reason) return null;
  const at = x.at ? dateFmt(new Date(x.at), { weekday: 'long', hour: '2-digit', minute: '2-digit' }) : '';
  return h('div', { class: 'banner warn', role: 'status' }, h('span', {}, h('b', {}, t('send.waiting', { a: x.approved, f: x.followups })), ' ', t(`send.${x.reason}`, { at })));
}

export function render(s, { go, refresh }) {
  const [key, vars, target] = nextStep(s);
  const locked = s.approvals.done < s.approvals.needed;
  const days = t('days').split(',');
  const w = s.window;

  return h('div', { class: 'page' },
    h('header', { class: 'page-head' },
      h('div', {},
        h('div', { class: 'eyebrow' }, dateFmt(new Date(), { weekday: 'long', day: 'numeric', month: 'long' })),
        h('h1', {}, s.name ? t('home.hello', { name: s.name }) : t('home.helloAnon')))),

    h('section', { class: 'card next', 'aria-labelledby': 'next' },
      h('div', {}, h('div', { id: 'next', class: 'eyebrow clay' }, t('home.next')), h('p', { class: 'lede' }, t(`home.next.${key}`, vars))),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: async () => {
        if (key !== 'paused') return go(target);
        try { await call('setPaused', { on: false }); } catch { return; }
        toast(t('pause.off')); refresh();
      } }, t(`home.cta.${key}`))),

    whyNot(s),

    h('section', { class: 'kpis', 'aria-label': 'KPI' },
      [['contacts', s.counts.contacts], ['sent', s.counts.sent], ['applications', s.counts.applications], ['replies', s.counts.replies]].map(([k, n]) =>
        h('div', { class: 'card kpi' }, h('div', { class: 'n' }, n), h('div', { class: 'l' }, t(`kpi.${k}`)), h('div', { class: 'faint' }, t(`kpi.${k}.hint`))))),

    h('div', { class: 'row' },
      h('section', { class: 'card grow1 stack', 'aria-labelledby': 'pilot' },
        h('h2', { id: 'pilot' }, t('pilot.title')),
        h('button', {
          class: 'switch', type: 'button', 'aria-pressed': String(s.autopilot), disabled: locked && !s.autopilot,
          onclick: async () => { await call('setAutopilot', { on: !s.autopilot }).catch(() => {}); refresh(); },
        }, h('span', { class: 'track' }, h('span', { class: 'knob' })),
          h('span', {}, h('b', {}, t(s.paused ? 'pilot.state.paused' : s.autopilot ? 'pilot.state.on' : 'pilot.state.off')), h('br'),
            h('span', { class: 'faint' }, locked ? t('pilot.locked', { n: s.approvals.needed - s.approvals.done })
              : s.autopilot ? t('pilot.hint.on', { n: s.counts.sentToday ?? 0, cap: s.caps.emails_per_day }) : t('pilot.hint.off')))),
        h('dl', { class: 'facts' },
          h('dt', {}, t('pilot.approvals')), h('dd', {}, `${Math.min(s.approvals.done, s.approvals.needed)} / ${s.approvals.needed}`),
          h('dt', {}, t('pilot.cap')), h('dd', {}, t('pilot.capValue', { e: s.caps.emails_per_day, a: s.caps.applications_per_day })),
          h('dt', {}, t('pilot.window')), h('dd', {}, `${days[w.days[0]]}–${days[w.days[w.days.length - 1]]}, ${w.from}–${w.to}`)),
        h('div', { class: 'inline' }, h('button', { class: `btn ${s.paused ? 'btn-primary' : ''}`, type: 'button', onclick: async () => {
          try { await call('setPaused', { on: !s.paused }); } catch { return; }
          toast(t(s.paused ? 'pause.off' : 'pause.on')); refresh();
        } }, t(s.paused ? 'pause.resume' : 'pause.stop'))),
        h('p', { class: 'faint' }, t('pause.why'))),

      h('section', { class: 'card grow2', 'aria-labelledby': 'week' },
        h('h2', { id: 'week' }, t('week.title')),
        (s.events?.length
          ? h('ul', { class: 'events' }, s.events.map((e) => h('li', {}, h('span', { class: `dot ${e.tone}` }), h('span', {}, t(e.key, e.vars)), h('span', { class: 'mono faint' }, dateFmt(new Date(e.at), { weekday: 'short', day: 'numeric' })))))
          : h('p', { class: 'muted' }, t('week.empty'))))));
}
