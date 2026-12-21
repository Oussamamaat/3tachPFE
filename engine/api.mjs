// One API for the UI (IPC) and the Claude helper (local HTTP / MCP).
// Gates live in the engine functions, so both callers hit the same checks.
import { readJson, writeJson } from './store.mjs';
import * as gates from './gates.mjs';
import { audit, readAudit } from './audit.mjs';
import { redact } from './redact.mjs';
import * as profile from './profile.mjs';
import { importCv, quickFields, sentenceCase } from './cv.mjs';
import { detectHardware } from './hardware.mjs';
import { buildTargeting, refineWithLlm } from './targeting.mjs';
import { PROVIDERS, testLlm } from './llm.mjs';
import { testKey } from './keys.mjs';
import { selfTest as mailSelfTest, isEmail } from './mail.mjs';
import * as out from './outreach/campaign.mjs';
import { progress, clearProgress } from './progress.mjs';
import { importFile, decodeText } from './outreach/import.mjs';
import * as leads from './outreach/leads.mjs';
import { isFreeHost } from './outreach/names.mjs';
import * as track from './track.mjs';
import { log } from './audit.mjs';
import fs from 'node:fs';
import { isAllowed } from './net.mjs';
import { harvest as harvestRun, offers as offersList, rerank } from './apply/harvest.mjs';
import { buildPacket, packetDir, compileCv } from './apply/packet.mjs';
import * as apps from './apply/applications.mjs';
import * as run from './apply/run.mjs';
import { saveLearned, learned } from './apply/answers.mjs';

const SECRET_NAMES = ['mail_password', 'serper', 'qev', 'hunter', 'llm'];

/**
 * secrets: { has(name), set(name, value), del(name) } — values never leave the main process through the API.
 * Each method: { fn(args, ctx), uiOnly?: true }. ctx.actor is 'ui' or 'claude'.
 */
const ymdLocal = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Pages the app itself never reads but the student may open in their browser: the job sites behind the public job feeds.
const openable = (o) => { let u; try { u = new URL(o.url); } catch { return false; }
  return u.protocol === 'https:' && (o.source === 'claude' || o.source === 'greenhouse' || /(^|\.)(smartrecruiters\.com|greenhouse\.io|lever\.co|ashbyhq\.com)$/.test(u.hostname)); };

export function createApi({ secrets, hooks = {} }) {
  const llmCfg = () => {
    const l = readJson('prefs.json', {}).llm;
    if (!l) throw new Error('choose an AI model first');
    if (!Object.hasOwn(PROVIDERS, l.provider)) throw new Error('choose an AI model first');
    return { provider: l.provider, model: l.model, key: PROVIDERS[l.provider].local ? null : secrets.get('llm') };
  };
  const mailAccount = () => {
    const mb = readJson('prefs.json', {}).mailbox;
    const pass = secrets.get('mail_password');
    if (!mb || !pass) throw new Error('mailbox not set up');
    return { user: mb.address, pass: pass.replace(/\s+/g, '') };
  };
  const keys = () => ({ serper: secrets.get('serper'), qev: secrets.get('qev'), hunter: secrets.get('hunter') });
  const optLlm = () => { try { return llmCfg(); } catch { return null; } };
  // One long job at a time (search, send, inbox), whoever asks for it.
  let busy = null;
  const job = async (name, fn) => {
    if (busy) throw new Error(`busy: ${busy} is running`);
    busy = name;
    clearProgress();
    try { return await fn(); } finally { busy = null; clearProgress(); }
  };
  // inboxRead: undefined = read it here first when reminders are due (nobody who answered gets one).
  const sendRun = (actor, { inboxRead, ...opts } = {}) => job('send', async () => {
    const account = mailAccount();
    if (inboxRead === undefined) inboxRead = opts.redirectTo || !out.waiting().followups.length ? true : !!(await out.watch(account).catch(() => null));
    await compileCv(profile.getProfile()); // a LaTeX CV leaves as a PDF
    return out.sendDue({ account, profile: profile.getProfile(), actor, inboxRead, ...opts });
  }).then((r) => { if (!opts.redirectTo) writeJson('outreach/last-send.json', { at: new Date().toISOString(), ...r }); return r; });
  const sendState = () => out.sendState({ mailbox: !!readJson('prefs.json', {}).mailbox && !!secrets.has('mail_password'), busy: busy === 'send' });
  const m = {
    status: { fn: () => {
      const prefs = readJson('prefs.json', {});
      const g = gates.settings();
      return {
        onboarded: !!prefs.onboarded,
        mailbox: prefs.mailbox || null,
        llm: prefs.llm || null,
        // the model is only usable with a key (or a local one)
        llmReady: !!prefs.llm && Object.hasOwn(PROVIDERS, prefs.llm.provider) && (!!PROVIDERS[prefs.llm.provider].local || !!secrets.has('llm')),
        lang: prefs.lang || 'fr',
        name: readJson('profile.json', {})?.personal?.first_name || '',
        autopilot: g.autopilot,
        paused: g.paused,
        sending: sendState(),
        approvals: { done: g.approvals_done, needed: g.approvals_needed },
        caps: g.caps,
        window: g.window,
        // replies = answers the student still has to qualify (interview or refusal)
        counts: { sentToday: out.sentToday(ymdLocal()).length, applications: apps.ledger().length, offers: offersList().filter((o) => ['new', 'ready'].includes(o.status)).length, ...out.counts(), replies: track.rows().filter((r) => r.stage === 'reply').length, interviews: track.counts().interview },
        events: track.events(),
        busy,
        secrets: Object.fromEntries(SECRET_NAMES.map((n) => [n, secrets.has(n)])),
      };
    } },

    // What is running right now, for the side bar (asked every second, so it reads no file).
    progress: { fn: () => (busy ? { job: busy, ...progress() } : null) },

    setLang: { fn: ({ lang }) => {
      if (!['fr', 'en'].includes(lang)) throw new Error('lang must be fr or en');
      writeJson('prefs.json', { ...readJson('prefs.json', {}), lang });
      return { lang };
    } },

    setAutopilot: { fn: ({ on }, ctx) => {
      const g = gates.settings();
      if (on && g.approvals_done < g.approvals_needed) throw new Error(`approve ${g.approvals_needed - g.approvals_done} more item(s) first`);
      return gates.saveSettings({ autopilot: !!on }, ctx.actor);
    } },

    // "Pause everything": stops a running batch within seconds. Only the student stops or resumes.
    setPaused: { uiOnly: true, fn: ({ on }, ctx) => gates.saveSettings({ paused: !!on }, ctx.actor) },

    setLimits: { fn: ({ caps, window }, ctx) => {
      const patch = {};
      if (caps) patch.caps = { ...gates.settings().caps, ...pickNumbers(caps, ['emails_per_day', 'applications_per_day', 'per_company_per_day']) };
      if (window) {
        const w = { ...gates.settings().window, ...window }, hm = /^([01]\d|2[0-3]):[0-5]\d$/;
        if (!hm.test(w.from) || !hm.test(w.to) || w.from >= w.to) throw new Error('sending hours must be like 08:30 to 17:30');
        if (!Array.isArray(w.days) || !w.days.length || !w.days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) throw new Error('choose at least one day');
        patch.window = w;
      }
      return gates.saveSettings(patch, ctx.actor);
    } },

    overrideGate: { fn: (args, ctx) => { gates.overrideGate(args, ctx.actor); return { ok: true }; } },

    audit: { fn: ({ limit } = {}) => readAudit(limit) },

    // ---- Onboarding (Phase 1) ----
    fields: { fn: () => profile.fieldPacks().map(({ id, fr, en }) => ({ id, fr, en })) },
    getProfile: { fn: () => profile.getProfile() },
    saveProfile: { fn: (patch, ctx) => {
      const p = profile.saveProfile(patch);
      audit(ctx.actor, 'profile', { keys: Object.keys(patch) });
      // New lists or regions: the offers already read are ranked again at once, no new search needed.
      if (patch && (patch.targeting || patch.regions)) { try { rerank(p); } catch (e) { log('warn', 'rerank failed', { msg: e.message }); } }
      return p;
    } },

    importCv: { uiOnly: true, fn: async ({ name, bytes }) => {
      if (!hooks.runWorker) throw new Error('no worker runner');
      const r = await importCv({ name: String(name || ''), bytes }, hooks.runWorker);
      // Fill the profile from the CV: the AI reading when a model is set up, the no-AI reading as fallback.
      // A new CV replaces what the previous one filled; the student confirms every row on the next screen.
      const q = quickFields(r.text, profile.fieldPacks());
      const cfg = optLlm();
      let ai = null, aiError = null;
      if (cfg) { try { ai = await profile.readCvWithLlm(cfg, r.text); } catch (e) { aiError = e.reason || 'other'; log('warn', 'cv ai reading failed', { e: String(e.message).slice(0, 160) }); } }
      const cur = profile.getProfile();
      const pick = (...v) => v.find((x) => typeof x === 'string' && x.trim()) || '';
      const course = sentenceCase(pick(ai?.course, q.course, cur.course) || '');
      const wish = pick(ai?.wish, q.wish, cur.wish);
      const p = profile.saveProfile({
        personal: {
          first_name: pick(ai?.first_name, q.first_name, cur.personal.first_name), last_name: pick(ai?.last_name, q.last_name, cur.personal.last_name),
          email: pick(ai?.email, q.email, cur.personal.email), phone: pick(ai?.phone, q.phone, cur.personal.phone),
          city: pick(ai?.city, q.city, cur.personal.city), linkedin: pick(ai?.linkedin, q.linkedin, cur.personal.linkedin),
        },
        ...(pick(ai?.school_year) ? { school: { name: 'ENSMR', year: ai.school_year } } : {}),
        course, wish,
        targeting: (course || wish) ? await buildTargeting(course, wish) : cur.targeting,
        featured_project: pick(ai?.featured_project, q.project, cur.featured_project),
        ...(ai ? { experience: ai.experience || [], projects: ai.projects || [], skills: ai.skills || [], languages: ai.languages || [] } : {}),
        cv: { type: r.type, file: r.file, adaptable: r.adaptable, original: r.original },
        confirmed: {},
      });
      compileCv(p).catch((e) => log('warn', 'cv compile failed', { msg: e.message })); // ready before the first email
      return { profile: p, found: q, ai: !!ai, aiError, type: r.type, adaptable: r.adaptable };
    } },

    // Suggest lists from the student's own words; nothing is saved until they confirm.
    suggestTargeting: { fn: ({ course, wish }) => buildTargeting(String(course || ''), String(wish || '')) },
    refineTargeting: { fn: async (_a, ctx) => {
      const p = profile.getProfile();
      const t = await refineWithLlm(llmCfg(), { course: p.course, wish: p.wish, current: p.targeting });
      audit(ctx.actor, 'targeting', { refined: true });
      return t; // returned for review, saved only through saveProfile
    } },

    detectHardware: { fn: () => detectHardware() },
    setLlm: { fn: ({ provider, model }, ctx) => {
      if (typeof provider !== 'string' || !Object.hasOwn(PROVIDERS, provider)) throw new Error('unknown provider');
      // One key slot: a key typed for another service must never be sent to this one.
      const prev = readJson('prefs.json', {}).llm?.provider;
      if (prev && prev !== provider) secrets.del('llm');
      writeJson('prefs.json', { ...readJson('prefs.json', {}), llm: { provider, model: typeof model === 'string' ? model.slice(0, 80) : undefined } });
      audit(ctx.actor, 'llm', { provider });
      return { provider };
    } },
    // "Passer, sans IA": no model; the CV is read without AI and emails use templates.
    clearLlm: { fn: (_a, ctx) => {
      const { llm: _drop, ...prefs } = readJson('prefs.json', {});
      writeJson('prefs.json', prefs);
      audit(ctx.actor, 'llm', { provider: null });
      return { ok: true };
    } },
    testLlm: { fn: async () => {
      const cfg = llmCfg();
      const r = await testLlm(cfg);
      // The default model was gone and another one answered: keep that one.
      if (r.ok && r.model && r.model !== cfg.model) {
        const prefs = readJson('prefs.json', {});
        writeJson('prefs.json', { ...prefs, llm: { ...prefs.llm, model: r.model } });
      }
      // The wizard shows a short reason; the provider's own words go to the log (keys are redacted there).
      if (r.reason === 'key') secrets.del('llm'); // refused: not kept, like the other keys
      if (!r.ok) log('warn', 'llm test failed', { provider: cfg.provider, reason: r.reason, e: String(r.error || '').slice(0, 200) });
      return r;
    } },
    enrichProfile: { fn: () => profile.enrichWithLlm(llmCfg()) },

    // A refused key is not kept: the app would show "ready" and every search would fail.
    testKey: { fn: async ({ name }) => { const r = await testKey(name, secrets.get(name)); if (r.msg === 'refused') secrets.del(name); return r; } },
    // A LaTeX CV is converted during setup, so a missing photo shows there and not at the first application.
    prepareCv: { fn: async () => { try { await compileCv(profile.getProfile()); return { ok: true }; } catch (e) { log('warn', 'cv compile failed', { msg: e.message }); return { ok: false }; } } },

    setMailbox: { uiOnly: true, fn: ({ kind, address }, ctx) => {
      if (!['ensmr', 'gmail'].includes(kind)) throw new Error('kind must be ensmr or gmail');
      if (!isEmail(address)) throw new Error('invalid address');
      writeJson('prefs.json', { ...readJson('prefs.json', {}), mailbox: { kind, address: address.trim().toLowerCase() } });
      audit(ctx.actor, 'mailbox', { kind });
      return { ok: true };
    } },
    testMail: { fn: () => mailSelfTest(mailAccount()) },

    finishOnboarding: { uiOnly: true, fn: (_a, ctx) => {
      writeJson('prefs.json', { ...readJson('prefs.json', {}), onboarded: true });
      audit(ctx.actor, 'onboarded');
      return { ok: true };
    } },

    // ---- Email route (Phase 2) ----
    findContacts: { fn: ({ max } = {}, ctx) => job('find', async () => {
      const p = profile.getProfile();
      if (!p.targeting?.titles?.length && !p.targeting?.sectors?.length) throw new Error('add who to contact or sectors in your profile first');
      const a = await out.discover({ profile: p, keys: keys(), max: intIn(max, 1, 60, 40), llmCfg: optLlm() });
      const b = await out.findEmails({ keys: keys() });
      const c = await out.draftAll({ profile: p, llmCfg: optLlm() });
      audit(ctx.actor, 'find', { ...a, ...b, ...c });
      return { ...a, ...b, ...c, noSerper: !keys().serper };
    }) },
    // The CV or the profile changed: the drafts written before are written again for the student of now.
    rewriteDrafts: { fn: (_a, ctx) => job('rewrite', async () => {
      const r = await out.rewriteStale({ profile: profile.getProfile(), llmCfg: optLlm() });
      audit(ctx.actor, 'rewrite', r);
      return r;
    }) },
    // The student's earlier campaign, alumni list or companies to leave out. The file is read here and stays here.
    importData: { uiOnly: true, fn: ({ name, bytes }, ctx) => {
      if (!bytes || bytes.length > 8_000_000) throw new Error('file too large');
      const r = importFile({ name: String(name || '').slice(0, 200), text: decodeText(bytes) }, profile.getProfile());
      audit(ctx.actor, 'import', r);
      return r;
    } },
    // ---- Leads Claude brings (checked by the app; nothing here sends) ----
    coverage: { fn: () => leads.coverage(profile.getProfile()) },
    droppedResults: { fn: () => leads.dropped() },
    suggestLead: { fn: async (a, ctx) => { const r = await leads.suggestLead(a); audit(ctx.actor, 'lead', { added: r.added }); return r; } },
    setCompanyDomain: { fn: async (a, ctx) => { const r = await leads.setCompanyDomain(a); audit(ctx.actor, 'domain', { domain: r.domain }); return r; } },
    addOfferLink: { fn: async (a, ctx) => { const r = await leads.addOfferLink(a, profile.getProfile()); audit(ctx.actor, 'offer_link', { offer: r.id }); return r; } },
    runSearches: { fn: (a, ctx) => job('find', async () => { const r = await leads.runSearches(a, { profile: profile.getProfile(), keys: keys() }); if (a.confirm) audit(ctx.actor, 'search', r); return r; }) },
    contacts: { fn: ({ status } = {}) => {
      const all = out.contacts(), first = out.firsts(all), p = profile.getProfile();
      // first: the one person ticked by default at this company. stale: written for another CV.
      return all.filter((r) => !status || r.status === status).map((r) => ({ ...r, first: first.has(r.id), stale: out.isStale(r, p) }));
    } },
    approve: { fn: ({ ids }, ctx) => out.approve(idList(ids), ctx.actor, profile.getProfile()) },
    pick: { fn: ({ ids, on }, ctx) => out.pick(idList(ids), on !== false, ctx.actor) },
    // A contact's profile, in the student's browser: the stored link only, and only to LinkedIn (or Google's redirect to it).
    openProfile: { uiOnly: true, fn: ({ id }) => {
      const cid = idList([id])[0];
      let u = null; try { u = new URL(out.contacts().find((r) => r.id === cid)?.url); } catch { /* no link */ }
      const ok = u?.protocol === 'https:' && !u.username && !u.password
        && (/(^|\.)linkedin\.com$/.test(u.hostname) || (u.hostname === 'www.google.com' && u.pathname === '/goto'));
      if (!ok || !hooks.openExternal) throw new Error('this contact has no profile link');
      hooks.openExternal(u.href);
      return { ok: true };
    } },
    exclude: { fn: (a, ctx) => out.exclude(listArgs(a), ctx.actor) },
    include: { fn: (a, ctx) => out.include(listArgs(a), ctx.actor) },
    editDraft: { fn: ({ id, subject, text }, ctx) => { const r = out.editDraft(idList([id])[0], { subject, text }, profile.getProfile()); audit(ctx.actor, 'edit', { contact: r.id }); return r; } },
    // Starts sending in the background (random gaps of minutes between emails); the gates decide what goes.
    sendNow: { fn: async ({ batch } = {}, ctx) => {
      if (busy) throw new Error(`busy: ${busy} is running`);
      mailAccount(); // fail now with a clear message instead of "started" and a silent log line
      await compileCv(profile.getProfile());
      if (busy) throw new Error(`busy: ${busy} is running`);
      out.attachment(profile.getProfile()); // same for a missing CV
      // Say why nothing would leave instead of "started" (a batch carries its own override: the gates decide).
      const st = sendState();
      if (typeof batch !== 'string' && ['paused', 'daily_cap', 'outside_window'].includes(st.reason)) return { started: false, ...st };
      const w = out.waiting();
      if (typeof batch !== 'string' && !w.approved.length && !w.followups.length && !(w.auto && w.ready.length)) return { started: false, reason: 'nothing' };
      sendRun(ctx.actor, typeof batch === 'string' ? { batch: batch.slice(0, 60) } : {}).catch((e) => log('warn', 'send run failed', { msg: e.message }));
      return { started: true };
    } },
    // Test: up to 3 approved emails are sent to the student's own mailbox, nothing reaches companies.
    sendTest: { fn: async (_a, ctx) => {
      const r = await sendRun(ctx.actor, { redirectTo: mailAccount().user, max: 3, gap: [1, 2] });
      if (!r.sent && r.stopped) throw new Error(r.stopped[0] === 'offline' ? 'fetch failed: no connection' : r.stopped[0]);
      return r;
    } },
    watchInbox: { fn: (_a, ctx) => job('watch', async () => { const r = await out.watch(mailAccount()); audit(ctx.actor, 'watch', r); return r; }) },
    // ---- Tracking (Phase 3) ----
    track: { fn: () => ({ rows: track.rows(), counts: track.counts() }) },
    // The email as it was sent, read only when the student opens it.
    sentText: { fn: ({ id }) => { const r = out.contacts().find((x) => x.id === idList([id])[0]); return { subject: r?.subject || '', text: r?.text || '' }; } },
    markOutcome: { fn: ({ id, outcome }, ctx) => track.markOutcome(apps.OFFER_ID.test(String(id)) ? id : idList([id])[0], outcome ?? null, ctx.actor) },

    // ---- Auto-apply (Phase 4a): harvest, packet, then the student applies on the site or by email ----
    harvestOffers: { fn: ({ only } = {}, ctx) => job('harvest', async () => {
      const p = profile.getProfile();
      if (!p.targeting?.keywords?.length && !p.targeting?.sectors?.length) throw new Error('add keywords or sectors in your profile first');
      const r = await harvestRun(p, { only: Array.isArray(only) ? only.filter((x) => typeof x === 'string').slice(0, 10) : null });
      // Addresses the offers publish become contacts (never one already written to, excluded or opted out).
      const l = out.lists(), known = new Set(out.contacts().map((c) => c.email?.toLowerCase()));
      let contacts = 0;
      for (const m of r.mails) {
        const c = { kind: 'inbox', name: '', title: '', company: m.company, email: m.email, domain: isFreeHost(m.email.split('@')[1]) ? '' : m.email.split('@')[1], emailStatus: 'published', region: m.region || 'MA', source: m.url };
        if (!m.company || known.has(m.email) || l.history.sent.includes(m.email) || l.history.bounced.includes(m.email) || out.isExcluded(c, l) || out.isOptedOut(m.email, l)) continue;
        known.add(m.email); out.addContact(c); contacts++;
      }
      audit(ctx.actor, 'harvest', { found: r.found, kept: r.kept, listed: r.listed, errors: r.errors.length, contacts });
      return { found: r.found, kept: r.kept, listed: r.listed, errors: r.errors.length, contacts };
    }) },
    // Re-rank the offers already read for the current profile lists (no network, instant).
    rerankOffers: { fn: () => rerank(profile.getProfile()) },
    // url is kept for display; the app opens it only through openOffer (stored URL, allowlisted host).
    offers: { fn: () => {
      const companies = apps.appliedCompanies(); // ledger + contacts read once, not once per offer
      return offersList().map((o) => {
        const f = packetDir(o.id) + '/lettre.txt';
        return { ...o, email: apps.offerEmail(o), again: apps.alreadyApplied(o, companies), formOpen: run.formOpen(o.id), letter: fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null };
      });
    } },
    buildPacket: { fn: ({ id }, ctx) => job('packet', async () => {
      const r = await buildPacket(profile.getProfile(), apps.getOffer(id), { llmCfg: optLlm() });
      audit(ctx.actor, 'packet', { offer: id, errors: r.errors.length });
      return { letter: r.letter, files: Object.keys(r.files), errors: r.errors };
    }) },
    openOffer: { fn: ({ id }, ctx) => {
      const o = apps.getOffer(id);
      // an offer Claude added was approved link by link by the student
      if (!(isAllowed(o.url) || openable(o)) || !hooks.openExternal) throw new Error('this offer link cannot be opened from the app');
      hooks.openExternal(o.url);
      audit(ctx.actor, 'open_offer', { offer: id });
      return { ok: true };
    } },
    showPacket: { uiOnly: true, fn: ({ id }) => {
      apps.getOffer(id);
      const d = packetDir(id);
      if (!fs.existsSync(d)) throw new Error('prepare the packet first');
      hooks.showFolder?.(d);
      return { ok: true };
    } },
    markApplied: { fn: ({ id }, ctx) => apps.markApplied(id, ctx.actor) },
    unmarkApplied: { fn: ({ id }, ctx) => apps.unmarkApplied(id, ctx.actor) },
    dismissOffer: { fn: ({ id, on }, ctx) => apps.dismiss(id, ctx.actor, on !== false) },
    emailOffer: { fn: ({ id }, ctx) => apps.emailOffer(id, profile.getProfile(), { llmCfg: optLlm(), actor: ctx.actor }) },
    // ---- Auto-apply (Phase 4b): fill the form in the app's Edge, the student completes what is missing, gated submit ----
    fillOffer: { fn: ({ id }, ctx) => job('fill', () => run.fillOffer(apps.getOffer(id).id, { profile: profile.getProfile(), llmCfg: optLlm(), actor: ctx.actor,
      notify: (why) => hooks.notify?.(apps.getOffer(id).company, why) })) },
    // An answer the student gives once (date of birth, nationality…), reused on every later form with the same question.
    answerField: { fn: ({ id, label, value }, ctx) => {
      const o = apps.getOffer(id);
      if (typeof label !== 'string' || label.length > 400 || (value !== null && (typeof value !== 'string' || value.length > 2000))) throw new Error('bad answer');
      const r = saveLearned(label, o.region, value);
      audit(ctx.actor, 'answer', { offer: id });
      return r;
    } },
    savedAnswers: { fn: () => learned() },
    approveApplication: { fn: ({ id }, ctx) => run.approveOffer(apps.getOffer(id).id, ctx.actor) },
    submitApplication: { fn: ({ id, batch }, ctx) => job('submit', () => run.submitOffer(apps.getOffer(id).id, { actor: ctx.actor, batch: typeof batch === 'string' ? batch.slice(0, 60) : null })) },

    // Called by the app's timer: inbox every run, sending when there is something due.
    autoRun: { uiOnly: true, fn: async () => {
      if (busy || !readJson('prefs.json', {}).onboarded) return { skipped: true };
      const w = await job('watch', () => out.watch(mailAccount())).catch(() => null);
      const due = out.waiting();
      // Not awaited: a batch lasts an hour, the notice of a reply must not wait for it.
      if (!gates.settings().paused && (due.approved.length || due.followups.length || (due.auto && due.ready.length))) sendRun('ui', { inboxRead: !!w }).catch((e) => { log('warn', 'auto send failed', { msg: e.message }); if (/CV|LaTeX/.test(e.message)) writeJson('outreach/last-send.json', { at: new Date().toISOString(), stopped: ['no_cv'] }); });
      return { watch: w };
    } },

    // Secrets: write-only from the UI. Claude can see whether a key exists, never its value.
    setSecret: { uiOnly: true, fn: ({ name, value }, ctx) => {
      if (!SECRET_NAMES.includes(name)) throw new Error('unknown secret');
      if (typeof value !== 'string' || value.length > 512) throw new Error('bad value');
      const v = value.trim();
      v ? secrets.set(name, v) : secrets.del(name);
      audit(ctx.actor, 'secret', { name, set: !!v });
      return { ok: true };
    } },
  };
  return m;
}

export async function dispatch(api, method, args, actor) {
  const entry = Object.hasOwn(api, method) ? api[method] : null;
  if (!entry) throw new Error(`unknown method ${String(method).slice(0, 40)}`);
  if (entry.uiOnly && actor !== 'ui') throw new Error('this action is only available in the app window');
  try {
    return await entry.fn(args ?? {}, { actor });
  } catch (e) {
    throw new Error(redact(e.message));
  }
}

const intIn = (v, lo, hi, d) => (Number.isInteger(v) && v >= lo && v <= hi ? v : d);
function idList(ids) {
  if (!Array.isArray(ids) || ids.length > 500 || !ids.every((x) => typeof x === 'string' && /^[a-z0-9]{1,24}$/.test(x))) throw new Error('bad ids');
  return ids;
}
function listArgs({ contact, email, domain, company } = {}) {
  const str = (v, re, n) => (v === undefined ? undefined : typeof v === 'string' && v.length <= n && re.test(v) ? v : (() => { throw new Error('bad value'); })());
  return { contact: contact && idList([contact])[0], email: str(email, /^[^\s@]+@[^\s@]+$/, 254), domain: str(domain, /^[a-z0-9.-]+\.[a-z]{2,}$/i, 253), company: str(company, /./, 120) };
}

function pickNumbers(obj, keys) {
  const out = {};
  for (const k of keys) if (obj[k] !== undefined) {
    const n = Number(obj[k]);
    if (!Number.isInteger(n) || n < 0 || n > 2000) throw new Error(`${k} must be 0–2000`);
    out[k] = n;
  }
  return out;
}
