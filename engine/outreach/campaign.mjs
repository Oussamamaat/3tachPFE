// The email route end to end: discover -> verify -> draft -> approve -> send (gated) -> watch -> follow up.
// State: outreach/contacts.json (one row per contact), outreach/lists.json (exclusions + opt-outs), outreach/sent.jsonl (append-only).
// Ported from pfe_outreach_rh_alumni/campaign/{run,lib}.mjs.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { readJson, writeJson, appendLine, dir } from '../store.mjs';
import { report } from '../progress.mjs';
import { audit, log } from '../audit.mjs';
import * as gates from '../gates.mjs';
import { send as smtpSend, sendFault, imap, isEmail, readText } from '../mail.mjs';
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

// Jobs run for minutes while the student keeps working: they re-read the file before each write and never save an old copy.
const fresh = (cid) => contacts().find((x) => x.id === cid);
const optOut = (...emails) => { const l = lists(); l.optout = [...new Set([...l.optout, ...emails.map((e) => String(e).toLowerCase())])]; saveLists(l); };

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

  // A refused key, no credits or no internet: the companies the app already knows are still added below.
  let searchError = '';
  const results = keys.serper ? await search(queries || plan(profile, { max }), keys.serper).catch((e) => { if (queries) throw e; searchError = String(e.message || e).slice(0, 120); return []; }) : [];
  // Companies with an internship offer on the list right now: search each for its mailbox, recruiters and posts.
  // A refused query here must not lose the run.
  if (keys.serper && !queries && !searchError) results.push(...await search(companyPlan(hiring()), keys.serper).catch(() => []));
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
  // Only the new people and the clearer links are written; what the student changed meanwhile stays.
  const now = contacts(), links = new Map(rows.map((r) => [r.id, r.url])), have = new Set(now.map((r) => r.id)), lNow = lists();
  for (const r of now) if (links.get(r.id)) r.url = links.get(r.id);
  for (const r of added) if (!have.has(r.id)) now.push(isExcluded(r, lNow) ? { ...r, status: 'excluded' } : r);
  save(now);
  return { added: added.length, searches: results.length, ...(searchError ? { searchError } : {}) };
}

// ---------- 2. emails: guess + verify ----------
// Who is looked up first when credits or time run short: alumni answer most, then directors.
const HIRING = /^[^@]*(recrut|candidat|stage|intern|career|carriere|emploi|jobs?\b|talent|\brh\b|\bdrh\b|\bhr\b)/i;
const worth = (r) => (r.kind === 'alumni' ? 0 : /directeur|directrice|director|drh|chef|head/i.test(r.title || '') ? 1 : r.kind === 'rh' ? 2 : 3);

export async function findEmails({ keys, limit = 30, listed = 20 }) {
  const rows = contacts();
  const l = lists();
  let done = 0;
  const keep = (r, patch) => { if (fresh(r.id)?.status === 'new') update(r.id, patch); };
  const bounced = new Set(l.history.bounced);
  const waiting = rows.filter((x) => x.status === 'new' && x.emailStatus === 'none' && x.name).sort((a, b) => worth(a) - worth(b));
  for (const { id: cid } of waiting) {
    if (done >= limit) break;
    const r = fresh(cid);
    if (r?.status !== 'new') continue;
    report('emails', done, Math.min(waiting.length, limit));
    done++;
    if (!r.domain) r.domain = await resolveDomain(r.company, keys.serper).catch(() => '');
    if (!r.domain) { keep(r, { emailStatus: 'invalid', why: 'company website not found' }); continue; }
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
    if (v.optout && v.email) optOut(v.email);
    keep(r, { domain: r.domain, candidates: r.candidates, email: r.email, emailStatus: r.emailStatus, why: r.why, risk: r.risk, ...(v.optout && v.email ? { status: 'optout' } : {}) }); // saved one by one: progress survives a crash
  }
  // Addresses held but never checked: confirm a few per run with what is left of the free daily credits.
  const unchecked = keys.qev || keys.hunter ? contacts().filter((x) => x.status === 'new' && x.emailStatus === 'unchecked').slice(0, listed) : [];
  for (const [i, r] of unchecked.entries()) {
    report('emails', i, unchecked.length);
    const v = await verifyContact({ name: '', domain: r.email.split('@')[1], candidates: [r.email] }, keys).catch(() => null);
    if (!v || v.emailStatus === 'guessed') break; // no credits left, or the service is down
    if (v.optout) optOut(r.email);
    keep(r, { emailStatus: v.emailStatus, why: v.why || '', ...(v.optout ? { status: 'optout' } : {}) });
  }
  return { checked: done };
}

// ---------- 3. drafts ----------
export async function draftAll({ profile, llmCfg = null, limit = 40 }) {
  const rows = contacts();
  let n = 0;
  // best first: a checked address, then one the company publishes, then the uncertain ones
  const order = ['verified', 'published', 'catchall', 'guessed', 'unchecked'];
  const todo = rows.filter((x) => x.status === 'new' && x.email && !x.risk && order.includes(x.emailStatus)).sort((a, b) => order.indexOf(a.emailStatus) - order.indexOf(b.emailStatus));
  for (const { id: cid } of todo) {
    if (n >= limit) break;
    const r = fresh(cid);
    if (r?.status !== 'new') continue;
    report('drafts', n, Math.min(todo.length, limit));
    const m = await compose(profile, r, { llmCfg });
    if (fresh(cid)?.status !== 'new') continue; // excluded while it was being written
    update(cid, { subject: m.subject, text: m.text, lang: m.lang, ai: m.ai, problems: m.problems, status: 'ready', by: writer(profile) });
    n++;
  }
  return { drafted: n };
}

// Who a draft was written for: when the CV or the profile changes, the drafts of before no longer match.
const writer = (p) => hashOf([p.personal?.first_name, p.personal?.last_name, p.personal?.email, p.personal?.phone, p.course, p.featured_project].map((x) => fold(x || '')).join('|'));
const hashOf = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 12);
const signedBy = (r, p) => !r.text || fold(r.text).includes(fold(`${p.personal.first_name} ${p.personal.last_name || ''}`.trim()));
export function isStale(r, p) {
  if (!['ready', 'approved'].includes(r.status) || !r.text || !p?.personal?.first_name) return false;
  if (!signedBy(r, p)) return true;
  return !!r.by && !r.edited && r.by !== writer(p); // a text the student wrote is only replaced when it names someone else
}
/** Drafts written for another CV are written again; they go back to review, nothing is approved here. */
export async function rewriteStale({ profile, llmCfg = null }) {
  const todo = contacts().filter((r) => isStale(r, profile));
  let n = 0, done = new Map(); // written in groups: one save per email takes minutes on a long list
  const flush = () => {
    const rows = contacts();
    for (const r of rows) {
      const d = done.get(r.id);
      if (!d || !isStale(r, profile) || r.text !== d.old) continue; // changed meanwhile: the student's version stays
      Object.assign(r, d.patch); n++;
    }
    save(rows); done = new Map();
  };
  for (const [i, r] of todo.entries()) {
    report('drafts', i, todo.length);
    const m = await compose(profile, r, { llmCfg });
    done.set(r.id, { old: r.text, patch: { subject: m.subject, text: m.text, lang: m.lang, ai: m.ai, problems: m.problems, status: 'ready', by: writer(profile), edited: false } });
    if (done.size >= (llmCfg ? 5 : 200)) flush();
  }
  if (done.size) flush();
  return { rewritten: n };
}

export function editDraft(cid, { subject, text }, profile) {
  const r = contacts().find((x) => x.id === cid);
  if (!r || SENT_STATES.includes(r.status)) throw new Error('cannot edit this email');
  if (typeof subject !== 'string' || typeof text !== 'string' || subject.length > 200 || text.length > 6000) throw new Error('bad draft');
  // an approved email that now has a problem goes back to review, instead of staying "approved" and never leaving
  return update(cid, (x) => { const problems = lint({ subject, text }, profile, x); return { subject, text, problems, edited: true, ...(problems.length && x.status === 'approved' ? { status: 'ready' } : {}) }; });
}

// ---------- 4. include / exclude / approve ----------
export function exclude({ contact, email, domain, company }, actor) {
  const l = lists();
  if (email) l.excluded.emails.push(String(email).toLowerCase());
  if (domain) l.excluded.domains.push(String(domain).toLowerCase());
  if (company) l.excluded.companies.push(fold(company));
  saveLists(l);
  const rows = contacts();
  for (const r of rows) if ((contact && r.id === contact) || isExcluded(r, l)) { if (!SENT_STATES.includes(r.status)) r.status = 'excluded'; else if (r.followupDue) r.followupDue = null; } // already written to: no reminder
  save(rows);
  audit(actor, 'exclude', { contact, domain, company, email: email ? 'set' : undefined });
  return { ok: true };
}

/** The student ticks or unticks drafts. Kept with the row: an unticked email never leaves on its own, autopilot included. */
export function pick(ids, on, actor) {
  const rows = contacts();
  let n = 0;
  for (const r of rows) if (ids.includes(r.id) && (r.status === 'ready' || (!on && r.status === 'approved'))) { r.pick = !!on; r.status = 'ready'; n++; } // unticking takes the approval back
  save(rows);
  audit(actor, 'pick', { count: n, on: !!on });
  return { picked: n };
}

export function include({ contact, email, domain, company }, actor) {
  const l = lists();
  const row = contact && fresh(contact);
  // Ticking one person back also lifts the rule that covers them (their domain or company); the others stay out.
  if (row && isExcluded(row, l)) {
    l.excluded.emails = l.excluded.emails.filter((x) => x !== String(row.email).toLowerCase());
    l.excluded.domains = l.excluded.domains.filter((x) => x !== row.domain);
    l.excluded.companies = l.excluded.companies.filter((x) => x !== fold(row.company) && !sameName(x, row.company));
  }
  if (email) l.excluded.emails = l.excluded.emails.filter((x) => x !== String(email).toLowerCase());
  if (domain) l.excluded.domains = l.excluded.domains.filter((x) => x !== String(domain).toLowerCase());
  if (company) l.excluded.companies = l.excluded.companies.filter((x) => x !== fold(company));
  saveLists(l);
  const rows = contacts();
  const wanted = (r) => (contact && r.id === contact)
    || (!isExcluded(r, l) && ((email && r.email?.toLowerCase() === String(email).toLowerCase()) || (domain && r.domain === String(domain).toLowerCase()) || (company && (fold(r.company) === fold(company) || sameName(fold(company), r.company)))));
  for (const r of rows) if (r.status === 'excluded' && wanted(r)) r.status = r.subject ? 'ready' : 'new';
  save(rows);
  audit(actor, 'include', { contact, domain, company });
  return { ok: true };
}

/** The student (or Claude, when asked) approves specific emails. The first approvals unlock autopilot. */
export function approve(ids, actor, profile = null) {
  const rows = contacts();
  let n = 0;
  // Checked again as the profile is now: a draft from before a change of CV or of the rules is caught here.
  if (profile) for (const r of rows) if (ids.includes(r.id) && r.status === 'ready') r.problems = lint({ subject: r.subject, text: r.text }, profile, r);
  for (const r of rows) if (ids.includes(r.id) && r.status === 'ready' && !r.problems?.length) { r.status = 'approved'; r.approvedBy = actor; r.approvedAt = new Date().toISOString(); n++; }
  save(rows);
  const g = gates.settings();
  gates.saveSettings({ approvals_done: g.approvals_done + n }, actor);
  audit(actor, 'approve', { count: n });
  return { approved: n, held: rows.filter((r) => ids.includes(r.id) && r.status === 'ready' && r.problems?.length).length };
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
  const d = new Date(fromDay + 'T12:00:00'); // working days
  for (let left = days; left > 0;) { d.setDate(d.getDate() + 1); if (![0, 6].includes(d.getDay())) left--; }
  return ymd(d);
}

/** Someone at this company already answered (reply, interview or refusal): its other contacts get no reminder. */
export const siteOf = (r) => (r.domain && !isFreeHost(r.domain) ? r.domain : fold(r.company));
// site -> when. "Stop" counts too: a company that asked for silence is not written to through a colleague.
export function answered(all = contacts()) {
  const m = new Map();
  for (const r of all) if (['replied', 'optout'].includes(r.status) || r.outcome) { const s = siteOf(r), at = r.outcomeAt || r.repliedAt || r.sentAt || '9'; if (at > (m.get(s) || '')) m.set(s, at); }
  return m;
}
/** Held because the company already answered, unless the student approved this very email after that answer. */
const heldBack = (r, done) => done.has(siteOf(r)) && !(r.status === 'approved' && r.approvedAt > done.get(siteOf(r)));

/**
 * One person per company first: the best contact of each company still without news. Its colleagues wait ten days,
 * so a company never gets several near-identical emails at once (the student can still tick them by hand).
 */
export function firsts(all = contacts(), now = new Date()) {
  const since = new Date(now.getTime() - 10 * 864e5).toISOString();
  const taken = new Set(answered(all).keys());
  for (const r of all) if (r.status === 'approved' || (r.sentAt && r.sentAt > since)) taken.add(siteOf(r));
  // unticking someone is a choice about the company: a colleague is not ticked in their place
  for (const r of all) if (r.status === 'ready' && r.pick === false) taken.add(siteOf(r));
  const best = new Map();
  const rank = (r) => (r.emailStatus === 'verified' ? 0 : 1) * 10 + worth(r) + (r.kind !== 'inbox' ? 0 : HIRING.test(r.email) ? 1 : 4); // recrutement@ before contact@
  for (const r of all) {
    if (r.status !== 'ready' || r.pick === false || r.problems?.length || !['verified', 'published'].includes(r.emailStatus)) continue;
    const s = siteOf(r);
    if (!taken.has(s) && (!best.has(s) || rank(r) < rank(best.get(s)))) best.set(s, r);
  }
  return new Set([...best.values()].map((r) => r.id));
}

/** What could leave now. The timer, the home screen and the send loop all use this one list. */
export function waiting(now = new Date()) {
  const all = contacts(), l = lists(), today = ymd(now), done = answered(all), auto = gates.settings().autopilot, first = firsts(all, now);
  return {
    approved: all.filter((r) => r.status === 'approved' && !heldBack(r, done)),
    followups: all.filter((r) => ['sent', 'auto_reply'].includes(r.status) && r.followupDue && r.followupDue <= today && !r.followupAt && !r.outcome
      && !done.has(siteOf(r)) && !isOptedOut(r.email, l) && !isExcluded(r, l)),
    ready: all.filter((r) => r.status === 'ready' && !done.has(siteOf(r)) && (r.pick === true || (r.pick !== false && first.has(r.id))) && ['verified', 'published'].includes(r.emailStatus)),
    auto,
  };
}

/** Why nothing leaves right now, for the home screen: { reason, approved, followups, at }. reason is null when all is well. */
export function sendState({ mailbox = true, busy = false, now = new Date() } = {}) {
  const g = gates.settings(), w = waiting(now);
  const base = { approved: w.approved.length + (w.auto ? w.ready.length : 0), followups: w.followups.length, reason: null, at: null };
  const n = w.approved.length + w.followups.length + (w.auto ? w.ready.length : 0);
  if (g.paused) return { ...base, reason: 'paused' };
  if (!n) return base;
  if (!mailbox) return { ...base, reason: 'no_mailbox' };
  if (sentToday(ymd(now)).length >= g.caps.emails_per_day) return { ...base, reason: 'daily_cap', at: gates.nextOpen(g.window, now, true)?.toISOString() || null };
  if (!gates.inWindow(g.window, now)) return { ...base, reason: 'outside_window', at: gates.nextOpen(g.window, now)?.toISOString() || null };
  const last = busy ? null : readJson('outreach/last-send.json', {}).stopped?.[0];
  if (/^mailbox/.test(last || '')) return { ...base, reason: 'mailbox' };
  if (['offline', 'inbox_unread', 'no_cv', 'disk'].includes(last)) return { ...base, reason: last };
  return base;
}

/**
 * Sends what is due, one email at a time, through the gates.
 * opts: { account, profile, actor, batch, now, sleep, gap:[min,max] seconds, redirectTo (dry run: every email goes to this address), max }
 */
export async function sendDue({ account, profile, actor = 'ui', batch = id(), now = () => new Date(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), gap = [25, 240], redirectTo = null, max = 1000, sendFn = smtpSend, inboxRead = true }) {
  const files = attachment(profile);
  const fromName = `${profile.personal.first_name} ${profile.personal.last_name}`.trim();
  const out = { sent: 0, followups: 0, skipped: [], stopped: null };
  const prior = new Set(sentLog().filter((x) => !x.followup).map((x) => x.to));
  // Approved first, then follow-ups, then (autopilot or a one-batch override) verified drafts nobody approved yet.
  // No reminder without having read the inbox first: the person may have answered already.
  const w = waiting(now());
  const due = [...w.approved, ...(inboxRead ? w.followups : []), ...w.ready];
  if (!inboxRead && w.followups.length) out.stopped = ['inbox_unread'];
  try {
    for (const planned of due) {
      if (out.sent + out.followups >= max) break;
      // A run lasts an hour or more: this contact and the lists are read again, so an exclusion, an edit or a reply counts at once.
      const r = fresh(planned.id), l = lists();
      if (!r || r.status !== planned.status || r.followupAt !== planned.followupAt || (r.status === 'ready' && r.pick === false)) continue;
      if (r.outcome || heldBack(r, answered())) continue;
      // The CV changed since: the text names or describes another student. Never leaves; "Rewrite" fixes it.
      if (r.sentAt ? !signedBy(r, profile) : isStale(r, profile)) { out.skipped.push({ id: r.id, reasons: ['other_cv'] }); continue; }
      if (r.status === 'ready' && !r.problems?.length) r.problems = lint({ subject: r.subject, text: r.text }, profile, r); // nobody reviewed it: checked once more
      report('send', out.sent + out.followups, Math.min(due.length, max));
      const isFollow = r.status !== 'approved' && r.status !== 'ready';
      const log0 = sentToday(ymd(now()));
      const ctx = {
        sentToday: log0.length, sentTodayCompany: log0.filter((x) => (x.site || x.domain || x.to) === siteOf(r)).length,
        approved: r.status === 'approved' || isFollow, optedOut: isOptedOut(r.email, l) || isExcluded(r, l),
        duplicate: !isFollow && (prior.has(String(r.email).toLowerCase()) || l.history.sent.includes(r.email.toLowerCase())), lintOk: !(r.problems?.length), batch, now: now(),
      };
      // A test run only writes to the student's own mailbox: no window or cap applies, the content checks still do.
      const verdict = redirectTo ? { ok: !r.problems?.length && !isFollow, reasons: ['test'] } : gates.check('email', ctx);
      if (!verdict.ok) {
        if (redirectTo) continue;
        if (verdict.reasons.some((x) => ['paused', 'daily_cap', 'outside_window'].includes(x)) && !ctx.optedOut && !ctx.duplicate) { out.stopped = verdict.reasons; break; }
        out.skipped.push({ id: r.id, reasons: verdict.reasons });
        if (isFollow) { if (ctx.optedOut) update(r.id, { followupDue: null }); }
        else if (ctx.optedOut || ctx.duplicate) update(r.id, { status: ctx.optedOut ? 'excluded' : 'duplicate' });
        continue;
      }
      if (!isEmail(r.email)) { update(r.id, { status: 'failed', why: 'invalid address' }); continue; }
      // The list of sent emails must be writable first: without it, the same person could be written to twice.
      try { appendLine('outreach/sent.jsonl', ''); } catch { out.stopped = ['disk']; break; }
      const m = isFollow ? followup(profile, r) : { subject: r.subject, text: r.text };
      try {
        const info = await sendFn(account, { to: redirectTo || r.email, subject: m.subject, text: m.text, attachments: files, fromName,
          ...(isFollow && r.messageId ? { inReplyTo: r.messageId, references: r.messageId } : {}) });
        const at = now().toISOString();
        if (redirectTo) { out.sent++; audit(actor, 'send_test', { contact: r.id }); await sleep(1000 * gap[0]); continue; } // nothing is marked sent
        appendLine('outreach/sent.jsonl', JSON.stringify({ at, to: r.email.toLowerCase(), domain: r.domain, site: siteOf(r), followup: isFollow, dry: !!redirectTo }));
        if (isFollow) { update(r.id, { status: 'followed_up', followupAt: at, followupMessageId: info.messageId }); out.followups++; }
        else { update(r.id, { status: 'sent', sentAt: at, messageId: info.messageId, followupDue: followupDay(at.slice(0, 10)) }); out.sent++; prior.add(r.email.toLowerCase()); }
        audit(actor, isFollow ? 'followup' : 'send', { contact: r.id, domain: r.domain, dry: !!redirectTo });
      } catch (e) {
        const msg = String(e.message || e), fault = sendFault(e);
        // Not this contact's fault (no internet, password, Gmail limit): stop, and leave everyone as they were.
        if (fault === 'offline') { out.stopped = ['offline']; break; }
        if (fault === 'mailbox') { out.stopped = ['mailbox: ' + msg.slice(0, 120)]; break; }
        if (redirectTo) { out.stopped = ['test: ' + msg.slice(0, 120)]; break; } // a test never changes a contact
        if (fault === 'uncertain') {
          // The line dropped while the email was leaving: it may have arrived, so it counts as sent and is never sent again.
          const at = now().toISOString();
          appendLine('outreach/sent.jsonl', JSON.stringify({ at, to: r.email.toLowerCase(), domain: r.domain, site: siteOf(r), followup: isFollow, uncertain: true }));
          update(r.id, isFollow ? { status: 'followed_up', followupAt: at, followupMessageId: e.messageId } : { status: 'sent', sentAt: at, uncertain: true, messageId: e.messageId, followupDue: followupDay(at.slice(0, 10)) });
          audit(actor, 'send_uncertain', { contact: r.id });
          out.stopped = ['offline']; break;
        }
        update(r.id, (x) => ({ tries: (x.tries || 0) + 1, ...(x.tries >= 1 ? { status: 'failed', why: msg.slice(0, 200) } : {}) }));
        log('warn', 'send failed', { contact: r.id });
      }
      // in short steps, so "Pause" ends the run within seconds
      for (let left = 1000 * (gap[0] + Math.random() * (gap[1] - gap[0])); left > 0 && !gates.settings().paused; left -= 5000) await sleep(Math.min(5000, left));
    }
  } finally { gates.endBatch(batch); }
  return out;
}

// ---------- 6. watch the inbox: replies, auto-replies, bounces, "stop" (ported from campaign/run.mjs watch) ----------
const AUTO_SUBJ = /absen|out of office|automatic reply|r[ée]ponse automatique|auto.?reply|autoreply|cong[ée]|indisponible|accusé de réception|accuse de reception|we received your|bien reçu votre/i;
const BOUNCE_FROM = /mailer-daemon|postmaster|mail delivery/i;
// Our own last line, quoted under an answer, is not the recruiter's word.
const OUR_LINE = /si vous preferez ne plus recevoir[\s\S]{0,90}?stop\W{0,3}|if you would rather not hear[\s\S]{0,60}?stop\W{0,3}/g;
const STOPS = [
  /^\W*((bonjour|bonsoir|hello|hi|dear|madame|monsieur|merci|svp|please|sir|madam)\W+)*(stop|unsubscribe|desinscription|desinscrire|desabonnement|remove me)\b(?!\s+(by|in|chez)\b)/,
  /\bn(e |')(plus|pas) (me |m'|nous |en )?(re)?(contacter|solliciter|ecrire|relancer|envoyer)(?![^.!?\n]{0,40}(a|sur|via) (cette|l'|la presente)[^.!?\n]{0,60}(\bcv\b|candidature|plutot|mais|adress\w+ (a|votre)))/,
  /\bne (me |m'|nous )(re)?(contactez|sollicitez|ecrivez|envoyez|relancez) plus/, /\b(arretez|cessez|arreter|cesser) (de |d')(me |m'|nous )/,
  /\bne (souhait|veu|desir)\w* (plus|pas) (etre (re)?(contact|sollicit)|recevoir|avoir de (vos )?(mail|message))/, /\bn(e |')(plus|en (plus|souhaite plus)) (en |rien )?recevoir/,
  /\b(desabonne|desinscri|retire|supprime|enleve|radie)(z|r|vez|re)[- ](moi|nous|mon |notre |mes |cette adresse|mon adresse)/, /\b(me|nous) (retirer|desinscrire|desabonner|supprimer|enlever)\b/,
  /\b(unsubscribe|remove|delete|take) (me|us|my (email|address)|our (email|address))\b/, /\bstop (contact|email|e-mail|writ|send|messag|spam)/,
  /\b(don.t|do not|no longer|not) (contact|email|write|message|send|wish to (receive|be)|want to (receive|be contacted))/,
];
export function saysStop(text) {
  const t = fold(text).replace(/[’`]/g, "'").replace(/[ \t]+/g, ' ').replace(OUR_LINE, ' ').slice(0, 2500);
  return STOPS.some((re) => re.test(t));
}

export async function watch(account, { since = null, imapFn = imap } = {}) {
  const rows = contacts();
  const sent = rows.filter((r) => r.sentAt);
  if (!sent.length) return { checked: 0 };
  const from0 = since || new Date(Math.min(...sent.map((r) => new Date(r.sentAt).getTime())) - 864e5);
  const byMsg = new Map(); const byEmail = new Map();
  for (const r of sent) { byMsg.set(r.messageId, r); if (r.followupMessageId) byMsg.set(r.followupMessageId, r); byEmail.set(r.email.toLowerCase(), r); }
  const patches = new Map(); // written at the end on a fresh copy: approvals made while the mailbox is read stay
  const set = (r, p) => { Object.assign(r, p); patches.set(r.id, { ...patches.get(r.id), ...p }); };
  const found = { replied: 0, auto: 0, bounced: 0, optout: 0, repliedFrom: [] };
  const stops = [];
  const c = imapFn(account);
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
          const sentOn = new Date(m.envelope.date || Date.now()); // a broken Date header must not stop the reading
          const when = (Number.isNaN(+sentOn) ? new Date() : sentOn).toISOString();
          if (BOUNCE_FROM.test(from) && /\((delay|retard)\)|delayed|retard[ée]|diff[ée]r[ée]/i.test(subj)) continue; // Gmail is still trying: not a refusal
          if (BOUNCE_FROM.test(from) || /delivery status notification|undeliver|non remis|mail delivery failed|address not found|adresse introuvable/i.test(subj)) {
            let failed = (hdr.match(/x-failed-recipients:\s*([^\r\n]+)/i) || [, ''])[1].split(/[,\s]+/).filter(Boolean);
            if (!failed.length) {
              const src = (await c.fetchOne(m.uid, { source: true }, { uid: true })).source.toString('latin1').slice(0, 200000);
              failed = [...new Set((src.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || []).map((e) => e.toLowerCase()))].filter((e) => byEmail.has(e));
            }
            for (const e of failed) { const r = byEmail.get(e.toLowerCase()); if (r && !['replied', 'bounced'].includes(r.status)) { set(r, { status: 'bounced', why: subj.slice(0, 200) }); found.bounced++; } }
            continue;
          }
          const refs = [...hdr.matchAll(/<[^>\s]+>/g)].map((x) => x[0]);
          const threaded = refs.map((x) => byMsg.get(x)).find(Boolean), r = threaded || byEmail.get(from);
          // an answer in the thread always counts, even from a computer whose clock is late
          if (!r || r.status === 'optout' || (!threaded && new Date(when) < new Date(+new Date(r.sentAt) - 6e5))) continue;
          if (/auto-(replied|generated)/i.test(hdr) || /x-autoreply/i.test(hdr) || /precedence:\s*(auto_reply|bulk|junk)/i.test(hdr) || AUTO_SUBJ.test(subj)) {
            if (r.status === 'sent') { set(r, { status: 'auto_reply' }); found.auto++; }
            continue;
          }
          if (r.status === 'replied' && !(when > (r.repliedAt || ''))) continue;
          const body = (await readText(c, m.uid).catch(() => '')).slice(0, 4000);
          const reply = { from, subject: subj.slice(0, 200), snippet: body.replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim().slice(0, 1500) };
          if (saysStop(body) || saysStop(subj)) {
            set(r, { status: 'optout', repliedAt: when, followupDue: null, reply }); stops.push(r.email, from); found.optout++;
          } else if (r.status !== 'replied') {
            set(r, { status: 'replied', repliedAt: when, reply });
            found.replied++; found.repliedFrom.push(r.company);
          }
        }
      } finally { lock.release(); }
    }
  } finally { await c.logout().catch(() => {}); }
  const latest = contacts();
  for (const r of latest) if (patches.has(r.id)) Object.assign(r, patches.get(r.id));
  save(latest);
  if (stops.length) optOut(...stops);
  writeJson('outreach/watch.json', { at: new Date().toISOString(), ...found });
  return { checked: n, ...found };
}

export function counts() {
  const rows = contacts();
  const c = (f) => rows.filter(f).length;
  return { contacts: c((r) => r.email && !['excluded', 'invalid'].includes(r.status)), ready: c((r) => r.status === 'ready'), approved: c((r) => r.status === 'approved'),
    sent: c((r) => !!r.sentAt), replies: c((r) => r.status === 'replied'), bounced: c((r) => r.status === 'bounced') };
}
