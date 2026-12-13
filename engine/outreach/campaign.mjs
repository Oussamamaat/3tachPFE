// The email route end to end: discover -> verify -> draft -> approve -> send (gated) -> watch -> follow up.
// State: outreach/contacts.json (one row per contact), outreach/lists.json (exclusions + opt-outs), outreach/sent.jsonl (append-only).
// Ported from pfe_outreach_rh_alumni/campaign/{run,lib}.mjs.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { readJson, writeJson, appendLine, dir } from '../store.mjs';
import { report } from '../progress.mjs';
import { audit, log } from '../audit.mjs';
import * as gates from '../gates.mjs';
import { send as smtpSend, imap, isEmail } from '../mail.mjs';
import { guessEmails, isGeneric, isShared, isFreeHost, patternOf } from './names.mjs';
import { plan, search, parseProfile, publishedEmails, relevant, ASKS_FOR_CV, resolveDomain, crawlInboxes, seed, seedMatch, directory, droppedResults, reread, companyPlan, sameName, learnShape, fold, keepProfileLinks, namesSchool } from './find.mjs';
import { verifyContact, domainState, hasMx } from './verify.mjs';
import { compose, followup, lint } from './compose.mjs';

const FILE = 'outreach/contacts.json';
export const contacts = () => readJson(FILE, []);
const save = (rows) => writeJson(FILE, rows);
// history: addresses from the student's earlier mailing (imported), never written to again.
export const lists = () => ({ excluded: { emails: [], domains: [], companies: [] }, optout: [], history: { sent: [], bounced: [] }, ...readJson('outreach/lists.json', {}) });
const saveLists = (l) => writeJson('outreach/lists.json', l);
const id = () => crypto.randomBytes(6).toString('hex');
const ymd = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const SENT_STATES = ['sent', 'auto_reply', 'followed_up', 'replied', 'bounced', 'optout'];

export function update(cid, patch) {
  const rows = contacts();
  const r = rows.find((x) => x.id === cid);
  if (!r) throw new Error('unknown contact');
  Object.assign(r, typeof patch === 'function' ? patch(r) : patch);
  save(rows);
  return r;
}

export function isExcluded(r, l = lists()) {
  const e = String(r.email || '').toLowerCase();
  // "OCP" also leaves out "OCP Group"
  return l.excluded.emails.includes(e) || l.excluded.domains.includes(r.domain) || l.excluded.companies.some((c) => c === fold(r.company) || sameName(c, r.company));
}
export const isOptedOut = (email, l = lists()) => l.optout.includes(String(email).toLowerCase()) || l.optout.includes('@' + String(email).split('@')[1]);

/** One contact from elsewhere in the app (an offer that publishes an address). Same row shape as discover(). */
export function addContact(c) {
  const rows = contacts();
  const dup = rows.find((r) => r.email && r.email.toLowerCase() === String(c.email).toLowerCase());
  if (dup) return dup;
  const row = { id: id(), status: 'new', created: new Date().toISOString(), ...c };
  rows.push(row); save(rows);
  return row;
}

/** Companies of the offers still open, with their website when already known. */
function hiring() {
  const domains = readJson('outreach/domains.json', {});
  const names = Object.values(readJson('apply/offers.json', {})).filter((o) => ['new', 'ready'].includes(o.status || 'new') && o.region === 'MA' && o.company)
    .sort((a, b) => (b.score || 0) - (a.score || 0)).map((o) => o.company);
  // then companies where alumni work: a spontaneous application has its best chance there
  names.push(...contacts().filter((c) => c.kind === 'alumni' && c.company).map((c) => c.company));
  return [...new Map(names.map((n) => [fold(n), n])).values()].map((name) => ({ name, domain: seedMatch(name)?.domain || domains[fold(name)] || '' }));
}

// ---------- 1. discover ----------
/** Searches people from the student's targeting, plus shared inboxes of seed companies in the student's sectors. */
// `queries`: run exactly these searches (written by Claude, approved by the student) and nothing else.
export async function discover({ profile, keys, max = 24, crawl = 24, llmCfg = null, queries = null }) {
  const rows = contacts();
  const added = [];
  // One person = one row, whatever link form the search returned (Google redirect links change) and however the
  // company was read ("Royal air" one run, "Royal Air Maroc Express" the next): same address, same name or same profile.
  const idKeys = (c) => [c.email && `e:${c.email.toLowerCase()}`, c.name && `n:${fold(c.name)}`,
    c.url && !/google\.com\/goto/.test(c.url) && `u:${c.url.toLowerCase()}`, !c.email && !c.name && `c:${fold(c.company)}`].filter(Boolean);
  const seen = new Set(rows.flatMap(idKeys));
  const l = lists();
  const written = new Set([...l.history.sent, ...l.history.bounced]);
  const add = (c) => {
    if (c.email && written.has(c.email.toLowerCase())) return;
    const k = idKeys(c);
    if (k.some((x) => seen.has(x))) return;
    k.forEach((x) => seen.add(x));
    const row = { id: id(), status: 'new', emailStatus: c.email ? 'published' : 'none', created: new Date().toISOString(), ...c };
    if (isExcluded(row, l)) row.status = 'excluded';
    rows.push(row); added.push(row);
  };

  const t = profile.targeting;
  const sectors = (t?.sectors || []).map(fold);
  const regions = profile.regions?.length ? profile.regions : ['MA'];
  const wanted = (x) => x.sectors.some((y) => sectors.includes(fold(y)));

  // The company directory first: no search, no key. Added before the searches so those only bring back other addresses.
  if (!queries && regions.includes('MA')) for (const c of directory().filter(wanted)) {
    // at most 3 addresses per company, the ones seen on its site today first; dead domains are never listed
    for (const x of c.emails.filter((x) => x.s !== 'dead').sort((a, b) => (b.s === 'published') - (a.s === 'published')).slice(0, 3)) {
      const host = x.e.split('@')[1];
      add({ kind: 'inbox', name: '', title: '', company: c.name, domain: c.domain || (isFreeHost(host) ? '' : host), region: 'MA', email: x.e, emailStatus: x.s,
        phone: c.phones[0] || '', source: 'seed' });
    }
  }

  function person(pr, res, q) {
    const text = `${res.title} ${res.snippet}`.replace(/[‎‏‪-‮⁦-⁩]/g, '');
    let kind = q.kind;
    if (kind === 'alumni' && !namesSchool(text)) kind = 'field'; // only call someone an alumnus when the result says so
    // The person must be in the student's sectors: the text says so, or the company is a seed company of those sectors,
    // or their headline carries the exact job title this search asked for ("Responsable méthodes" at ENGIE, SGTM…).
    // (A loose title word is not enough: "directeur d'exploitation" also means port or logistics manager.)
    const sm = seedMatch(pr.company);
    const asked = q.kind === 'field' ? (q.q.match(/"([^"]+)"/) || [])[1] : '';
    const inSector = relevant(text, t, { titles: false }) || (sm && sm.sectors.some((x) => sectors.includes(fold(x))))
      || (!!asked && fold(pr.title).includes(fold(asked)));
    // a search about one company: anyone it shows at that company is wanted
    if (!inSector && !q.loose && kind !== 'alumni' && !(q.company && sameName(pr.company, q.company))) return;
    add({ kind, name: pr.name, title: pr.title, company: pr.company, domain: '', region: q.region, email: '', url: pr.url, source: res.link });
  }

  const results = keys.serper ? await search(queries || plan(profile, { max }), keys.serper) : [];
  // Companies with an internship offer on the list right now: search each for its mailbox, recruiters and posts.
  // A refused query here must not lose the run.
  if (keys.serper && !queries) results.push(...await search(companyPlan(hiring()), keys.serper).catch(() => []));
  const tally = readJson('outreach/yield.json', {});
  for (const q of results) { const before = added.length; for (const res of q.results) {
    const text = `${res.title} ${res.snippet}`.replace(/[‎‏‪-‮⁦-⁩]/g, '');
    if (q.kind === 'mail') {
      // the company's own shared mailboxes; a personal address here only shows how its addresses are written
      for (const e of publishedEmails(text).filter((e) => e.endsWith('@' + q.domain))) {
        if (isShared(e)) add({ kind: 'inbox', name: '', title: '', company: q.company, domain: q.domain, region: q.region, email: e, source: res.link });
        else learnShape(e);
      }
      continue;
    }
    // Addresses published in a recruiting post, only when the post is about what the student wants.
    if (relevant(text, t) && (q.kind === 'posts' || ASKS_FOR_CV.test(text))) {
      for (const e of publishedEmails(text, { allowFree: ASKS_FOR_CV.test(text) })) {
        const d = e.split('@')[1];
        const s = seed().find((x) => x.domain === d) || seedMatch(d.split('.')[0]);
        const free = /^(gmail|yahoo|hotmail|outlook|live)\./.test(d);
        add({ kind: isGeneric(e) || free ? 'inbox' : 'rh', name: '', title: '', company: s?.name || (free ? res.title.replace(/^(Post de|منشور)\s*/i, '').slice(0, 60) : d), domain: d, region: q.region, email: e, source: res.link });
      }
    }
    if (q.kind === 'posts') continue;
    const pr = parseProfile(res, { fromPeopleSearch: true });
    if (pr) person(pr, res, q);
  }
    const shape = q.shape || q.kind;
    tally[shape] = { searches: (tally[shape]?.searches || 0) + 1, found: (tally[shape]?.found || 0) + added.length - before };
  }
  writeJson('outreach/yield.json', tally);
  // Searches already paid for hold people the rules could not read: the student's AI model reads those again.
  if (llmCfg) for (const { item, pr } of await reread(droppedResults(), llmCfg)) {
    const kind = /ENSMR/.test(item.q) ? 'alumni' : /talent acquisition/.test(item.q) ? 'rh' : 'field';
    const region = /Dubai/.test(item.q) ? 'GULF' : /France/.test(item.q) ? 'EU' : /S[ée]n[ée]gal/.test(item.q) ? 'AFRICA' : 'MA';
    if (regions.includes(region)) person(pr, item, { kind, region, q: item.q });
  }

  // Seed companies in the student's sectors: their published shared inboxes. Sites without one in the list are read
  // once each, a few at a time, `crawl` new ones per run.
  const targets = queries ? [] : seed().filter((x) => regions.includes(x.region) && wanted(x));
  const visited = readJson('outreach/crawled.json', {});
  const todo = targets.filter((x) => !x.inboxes.length && !x.listed && x.domain && !visited[x.domain]).slice(0, crawl);
  for (let i = 0; i < todo.length; i += 6) {
    report('sites', i, todo.length);
    await Promise.all(todo.slice(i, i + 6).map(async (x) => { visited[x.domain] = await crawlInboxes(x.domain).catch(() => []); }));
    writeJson('outreach/crawled.json', visited);
  }
  for (const s of targets) for (const e of s.inboxes.length ? s.inboxes : visited[s.domain] || []) add({ kind: 'inbox', name: '', title: '', company: s.name, domain: s.domain, region: s.region, email: e, source: 'seed' });
  await keepProfileLinks(rows);
  save(rows);
  return { added: added.length, searches: results.length };
}

// ---------- 2. emails: guess + verify ----------
// Who is looked up first when credits or time run short: alumni answer most, then directors.
const worth = (r) => (r.kind === 'alumni' ? 0 : /directeur|directrice|director|drh|chef|head/i.test(r.title || '') ? 1 : r.kind === 'rh' ? 2 : 3);

export async function findEmails({ keys, limit = 30, listed = 20 }) {
  const rows = contacts();
  const l = lists();
  let done = 0;
  const bounced = new Set(l.history.bounced);
  const waiting = rows.filter((x) => x.status === 'new' && x.emailStatus === 'none' && x.name).sort((a, b) => worth(a) - worth(b));
  for (const r of waiting) {
    if (done >= limit) break;
    report('emails', done, Math.min(waiting.length, limit));
    done++;
    if (!r.domain) r.domain = await resolveDomain(r.company, keys.serper).catch(() => '');
    if (!r.domain) { r.emailStatus = 'invalid'; r.why = 'company website not found'; continue; }
    // Moroccan sites often have no mail server of their own: the group mails from its .com (vinci-energies.ma -> .com)
    if (await hasMx(r.domain) === false) {
      const com = r.domain.replace(/\.(co\.ma|ma|fr|net|org|co)$/, '.com');
      if (com !== r.domain && await hasMx(com)) r.domain = com;
    }
    const bad = domainState()[r.domain]?.badShapes || [];
    const pattern = domainState()[r.domain]?.pattern || seed().find((s) => s.domain === r.domain)?.pattern || (bad.includes('first.last') ? 'flast' : 'first.last');
    // never an address that already bounced; shapes that bounced at this company are tried last
    const shapeBad = (e) => bad.includes(patternOf(r.name, e));
    r.candidates = guessEmails(r.name, r.domain, pattern).filter((e) => !bounced.has(e)).sort((a, b) => shapeBad(a) - shapeBad(b));
    const v = await verifyContact(r, keys).catch((e) => ({ email: r.candidates[0] || '', emailStatus: 'guessed', why: e.message }));
    Object.assign(r, { email: v.email, emailStatus: v.emailStatus, why: v.why || '' });
    r.risk = !!v.email && v.emailStatus !== 'verified' && shapeBad(v.email);
    if (v.optout && v.email) { l.optout.push(v.email.toLowerCase()); r.status = 'optout'; }
    save(rows); // progress survives a crash
  }
  // Addresses held but never checked: confirm a few per run with what is left of the free daily credits.
  const unchecked = keys.qev || keys.hunter ? rows.filter((x) => x.status === 'new' && x.emailStatus === 'unchecked').slice(0, listed) : [];
  for (const [i, r] of unchecked.entries()) {
    report('emails', i, unchecked.length);
    const v = await verifyContact({ name: '', domain: r.email.split('@')[1], candidates: [r.email] }, keys).catch(() => null);
    if (!v || v.emailStatus === 'guessed') break; // no credits left, or the service is down
    Object.assign(r, { emailStatus: v.emailStatus, why: v.why || '' });
    if (v.optout) { l.optout.push(r.email.toLowerCase()); r.status = 'optout'; }
    save(rows);
  }
  saveLists(l);
  return { checked: done };
}

// ---------- 3. drafts ----------
export async function draftAll({ profile, llmCfg = null, limit = 40 }) {
  const rows = contacts();
  let n = 0;
  // best first: a checked address, then one the company publishes, then the uncertain ones
  const order = ['verified', 'published', 'catchall', 'guessed', 'unchecked'];
  const todo = rows.filter((x) => x.status === 'new' && x.email && !x.risk && order.includes(x.emailStatus)).sort((a, b) => order.indexOf(a.emailStatus) - order.indexOf(b.emailStatus));
  for (const r of todo) {
    if (n >= limit) break;
    report('drafts', n, Math.min(todo.length, limit));
    const m = await compose(profile, r, { llmCfg });
    Object.assign(r, { subject: m.subject, text: m.text, lang: m.lang, ai: m.ai, problems: m.problems, status: 'ready' });
    n++;
  }
  save(rows);
  return { drafted: n };
}

export function editDraft(cid, { subject, text }, profile) {
  const r = contacts().find((x) => x.id === cid);
  if (!r || SENT_STATES.includes(r.status)) throw new Error('cannot edit this email');
  if (typeof subject !== 'string' || typeof text !== 'string' || subject.length > 200 || text.length > 6000) throw new Error('bad draft');
  return update(cid, (x) => ({ subject, text, problems: lint({ subject, text }, profile, x) }));
}

// ---------- 4. include / exclude / approve ----------
export function exclude({ contact, email, domain, company }, actor) {
  const l = lists();
  if (email) l.excluded.emails.push(String(email).toLowerCase());
  if (domain) l.excluded.domains.push(String(domain).toLowerCase());
  if (company) l.excluded.companies.push(fold(company));
  saveLists(l);
  const rows = contacts();
  for (const r of rows) if ((contact && r.id === contact) || isExcluded(r, l)) if (!SENT_STATES.includes(r.status)) r.status = 'excluded';
  save(rows);
  audit(actor, 'exclude', { contact, domain, company, email: email ? 'set' : undefined });
  return { ok: true };
}

export function include({ contact, email, domain, company }, actor) {
  const l = lists();
  if (email) l.excluded.emails = l.excluded.emails.filter((x) => x !== String(email).toLowerCase());
  if (domain) l.excluded.domains = l.excluded.domains.filter((x) => x !== String(domain).toLowerCase());
  if (company) l.excluded.companies = l.excluded.companies.filter((x) => x !== fold(company));
  saveLists(l);
  const rows = contacts();
  for (const r of rows) if (r.status === 'excluded' && ((contact && r.id === contact) || !isExcluded(r, l))) r.status = r.subject ? 'ready' : 'new';
  save(rows);
  audit(actor, 'include', { contact, domain, company });
  return { ok: true };
}

/** The student (or Claude, when asked) approves specific emails. The first approvals unlock autopilot. */
export function approve(ids, actor) {
  const rows = contacts();
  let n = 0;
  for (const r of rows) if (ids.includes(r.id) && r.status === 'ready' && !r.problems?.length) { r.status = 'approved'; r.approvedBy = actor; n++; }
  save(rows);
  const g = gates.settings();
  gates.saveSettings({ approvals_done: g.approvals_done + n }, actor);
  audit(actor, 'approve', { count: n });
  return { approved: n };
}

// ---------- 5. send ----------
export function attachment(profile) {
  const cv = profile.cv || {};
  const nice = `CV_${profile.personal.first_name}_${profile.personal.last_name}`.replace(/[^\p{L}\p{N}_-]/gu, '');
  const file = cv.type === 'tex' ? 'cv/compiled.pdf' : cv.file;
  if (!file || !fs.existsSync(dir(file))) throw new Error(cv.type === 'tex' ? 'your LaTeX CV is not compiled yet' : 'no CV uploaded');
  return [{ filename: `${nice}.${file.split('.').pop()}`, path: dir(file) }];
}

// Line by line: a half-written last line (crash, power cut) must not make the daily cap and the duplicate guard forget everything.
const sentLog = () => {
  let raw; try { raw = fs.readFileSync(dir('outreach/sent.jsonl'), 'utf8'); } catch { return []; }
  const out = [];
  for (const l of raw.split('\n')) { if (!l.trim()) continue; try { const x = JSON.parse(l); if (x && typeof x.at === 'string') out.push(x); } catch { /* skip */ } }
  return out;
};
export const sentToday = (today) => sentLog().filter((x) => x.at.slice(0, 10) === today);
export function followupDay(fromDay, days = 4) {
  const d = new Date(fromDay + 'T12:00:00'); d.setDate(d.getDate() + days);
  while ([0, 6].includes(d.getDay())) d.setDate(d.getDate() + 1);
  return ymd(d);
}

/**
 * Sends what is due, one email at a time, through the gates.
 * opts: { account, profile, actor, batch, now, sleep, gap:[min,max] seconds, redirectTo (dry run: every email goes to this address), max }
 */
export async function sendDue({ account, profile, actor = 'ui', batch = id(), now = () => new Date(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), gap = [25, 240], redirectTo = null, max = 1000, sendFn = smtpSend }) {
  const files = attachment(profile);
  const fromName = `${profile.personal.first_name} ${profile.personal.last_name}`.trim();
  const out = { sent: 0, followups: 0, skipped: [], stopped: null };
  const l = lists();
  const g = gates.settings();
  const prior = new Set(sentLog().filter((x) => !x.followup).map((x) => x.to));
  const today = ymd(now());
  // Approved first, then follow-ups, then (autopilot or a one-batch override) verified drafts nobody approved yet.
  const all = contacts();
  const due = [
    ...all.filter((r) => r.status === 'approved'),
    ...all.filter((r) => ['sent', 'auto_reply'].includes(r.status) && r.followupDue && r.followupDue <= today && !r.followupAt),
    ...all.filter((r) => r.status === 'ready' && ['verified', 'published'].includes(r.emailStatus)),
  ];
  try {
    for (const r of due) {
      if (out.sent + out.followups >= max) break;
      report('send', out.sent + out.followups, Math.min(due.length, max));
      const isFollow = r.status !== 'approved' && r.status !== 'ready';
      const log0 = sentToday(ymd(now()));
      const ctx = {
        sentToday: log0.length, sentTodayCompany: log0.filter((x) => (x.domain || x.to) === (r.domain || String(r.email).toLowerCase())).length,
        approved: r.status === 'approved' || isFollow, optedOut: isOptedOut(r.email, l) || isExcluded(r, l),
        duplicate: !isFollow && (prior.has(r.email.toLowerCase()) || l.history.sent.includes(r.email.toLowerCase())), lintOk: !(r.problems?.length), batch, now: now(),
      };
      // A test run only writes to the student's own mailbox: no window or cap applies, the content checks still do.
      const verdict = redirectTo ? { ok: !r.problems?.length && !isFollow, reasons: ['test'] } : gates.check('email', ctx);
      if (!verdict.ok) {
        if (redirectTo) continue;
        if (verdict.reasons.some((x) => ['daily_cap', 'outside_window'].includes(x)) && !ctx.optedOut && !ctx.duplicate) { out.stopped = verdict.reasons; break; }
        out.skipped.push({ id: r.id, reasons: verdict.reasons });
        if (ctx.optedOut || ctx.duplicate) update(r.id, { status: ctx.optedOut ? 'excluded' : 'duplicate' });
        continue;
      }
      if (!isEmail(r.email)) { update(r.id, { status: 'failed', why: 'invalid address' }); continue; }
      const m = isFollow ? followup(profile, r) : { subject: r.subject, text: r.text };
      try {
        const info = await sendFn(account, { to: redirectTo || r.email, subject: m.subject, text: m.text, attachments: files, fromName,
          ...(isFollow && r.messageId ? { inReplyTo: r.messageId, references: r.messageId } : {}) });
        const at = now().toISOString();
        if (redirectTo) { out.sent++; audit(actor, 'send_test', { contact: r.id }); await sleep(1000 * gap[0]); continue; } // nothing is marked sent
        appendLine('outreach/sent.jsonl', JSON.stringify({ at, to: r.email.toLowerCase(), domain: r.domain, followup: isFollow, dry: !!redirectTo }));
        if (isFollow) { update(r.id, { status: 'followed_up', followupAt: at, followupMessageId: info.messageId }); out.followups++; }
        else { update(r.id, { status: 'sent', sentAt: at, messageId: info.messageId, followupDue: followupDay(at.slice(0, 10)) }); out.sent++; prior.add(r.email.toLowerCase()); }
        audit(actor, isFollow ? 'followup' : 'send', { contact: r.id, domain: r.domain, dry: !!redirectTo });
      } catch (e) {
        const msg = String(e.message || e);
        if (/quota|limit|rate|421|454|550 5\.4\.5|auth|535|534/i.test(msg)) { out.stopped = ['mailbox: ' + msg.slice(0, 120)]; break; } // Gmail daily limit or wrong password: stop the run
        update(r.id, (x) => ({ tries: (x.tries || 0) + 1, ...(x.tries >= 1 ? { status: 'failed', why: msg.slice(0, 200) } : {}) }));
        log('warn', 'send failed', { contact: r.id });
      }
      await sleep(1000 * (gap[0] + Math.random() * (gap[1] - gap[0])));
    }
  } finally { gates.endBatch(batch); }
  return out;
}

// ---------- 6. watch the inbox: replies, auto-replies, bounces, "stop" (ported from campaign/run.mjs watch) ----------
const AUTO_SUBJ = /absen|out of office|automatic reply|r[ée]ponse automatique|auto.?reply|autoreply|cong[ée]|indisponible|accusé de réception|accuse de reception|we received your|bien reçu votre/i;
const BOUNCE_FROM = /mailer-daemon|postmaster|mail delivery/i;
const STOP_WORDS = /^\s*(stop|unsubscribe|d[ée]sinscri|ne plus (me )?(contacter|recevoir)|remove me|retirez[- ]moi)/im;

export async function watch(account, { since = null } = {}) {
  const rows = contacts();
  const sent = rows.filter((r) => r.sentAt);
  if (!sent.length) return { checked: 0 };
  const from0 = since || new Date(Math.min(...sent.map((r) => new Date(r.sentAt).getTime())) - 864e5);
  const byMsg = new Map(); const byEmail = new Map();
  for (const r of sent) { byMsg.set(r.messageId, r); if (r.followupMessageId) byMsg.set(r.followupMessageId, r); byEmail.set(r.email.toLowerCase(), r); }
  const found = { replied: 0, auto: 0, bounced: 0, optout: 0, repliedFrom: [] };
  const l = lists();
  const c = imap(account);
  c.on('error', () => {});
  await c.connect();
  let n = 0;
  try {
    const boxes = (await c.list()).filter((b) => b.specialUse === '\\Inbox' || b.specialUse === '\\Junk' || b.path === 'INBOX');
    for (const box of boxes) {
      const lock = await c.getMailboxLock(box.path, { readOnly: true });
      try {
        const uids = await c.search({ since: from0 }, { uid: true });
        if (!uids?.length) continue;
        const msgs = [];
        for await (const m of c.fetch(uids, { envelope: true, headers: ['in-reply-to', 'references', 'auto-submitted', 'x-failed-recipients', 'x-autoreply', 'precedence'] }, { uid: true })) msgs.push(m);
        for (const m of msgs) {
          n++;
          const from = (m.envelope.from?.[0]?.address || '').toLowerCase();
          const subj = m.envelope.subject || '';
          const hdr = m.headers?.toString() || '';
          const when = (m.envelope.date || new Date()).toISOString();
          if (BOUNCE_FROM.test(from) || /delivery status notification|undeliver|non remis|mail delivery failed|address not found|adresse introuvable/i.test(subj)) {
            let failed = (hdr.match(/x-failed-recipients:\s*([^\r\n]+)/i) || [, ''])[1].split(/[,\s]+/).filter(Boolean);
            if (!failed.length) {
              const src = (await c.fetchOne(m.uid, { source: true }, { uid: true })).source.toString('latin1').slice(0, 200000);
              failed = [...new Set((src.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || []).map((e) => e.toLowerCase()))].filter((e) => byEmail.has(e));
            }
            for (const e of failed) { const r = byEmail.get(e.toLowerCase()); if (r && !['replied', 'bounced'].includes(r.status)) { r.status = 'bounced'; r.why = subj.slice(0, 200); found.bounced++; } }
            continue;
          }
          const refs = [...hdr.matchAll(/<[^>\s]+>/g)].map((x) => x[0]);
          const r = refs.map((x) => byMsg.get(x)).find(Boolean) || byEmail.get(from);
          if (!r || ['bounced', 'optout'].includes(r.status) || new Date(when) < new Date(r.sentAt)) continue;
          if (/auto-(replied|generated)/i.test(hdr) || /x-autoreply/i.test(hdr) || /precedence:\s*(auto_reply|bulk|junk)/i.test(hdr) || AUTO_SUBJ.test(subj)) {
            if (r.status === 'sent') { r.status = 'auto_reply'; found.auto++; }
            continue;
          }
          if (r.status === 'replied') continue;
          const body = (await c.fetchOne(m.uid, { bodyParts: ['1'] }, { uid: true }).catch(() => null))?.bodyParts?.get('1')?.toString('utf8').slice(0, 4000) || '';
          if (STOP_WORDS.test(body) || STOP_WORDS.test(subj)) {
            r.status = 'optout'; l.optout.push(r.email.toLowerCase(), from); found.optout++;
          } else {
            Object.assign(r, { status: 'replied', repliedAt: when, reply: { from, subject: subj.slice(0, 200), snippet: body.replace(/\s+/g, ' ').slice(0, 300) } });
            found.replied++; found.repliedFrom.push(r.company);
          }
        }
      } finally { lock.release(); }
    }
  } finally { await c.logout().catch(() => {}); }
  save(rows);
  l.optout = [...new Set(l.optout)];
  saveLists(l);
  writeJson('outreach/watch.json', { at: new Date().toISOString(), ...found });
  return { checked: n, ...found };
}

export function counts() {
  const rows = contacts();
  const c = (f) => rows.filter(f).length;
  return { contacts: c((r) => r.email && !['excluded', 'invalid'].includes(r.status)), ready: c((r) => r.status === 'ready'), approved: c((r) => r.status === 'approved'),
    sent: c((r) => !!r.sentAt), replies: c((r) => r.status === 'replied'), bounced: c((r) => r.status === 'bounced') };
}
