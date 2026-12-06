// Verify guessed addresses: MX check, catch-all probe once per domain, then QuickEmailVerification (100/day)
// with Hunter (50/month) as backup. Ported from claude_qev.py / claude_hunter.py / campaign/risk.mjs.
import { promises as dns } from 'node:dns';
import crypto from 'node:crypto';
import { json } from '../net.mjs';
import { readJson, writeJson } from '../store.mjs';
import { patternOf } from './names.mjs';

const stateFile = 'outreach/domain-state.json';
export const domainState = () => readJson(stateFile, {});
export function setDomain(domain, patch) { const s = domainState(); s[domain] = { ...s[domain], ...patch }; writeJson(stateFile, s); return s[domain]; }

export async function hasMx(domain) {
  try { return (await dns.resolveMx(domain)).length > 0; } catch (e) { return ['ENOTFOUND', 'ENODATA'].includes(e.code) ? false : null; }
}

class Unavailable extends Error {}

// -> 'valid' | 'invalid' | 'accept_all' | 'risky' | 'unknown' | 'claimed'
export async function qev(email, key) {
  const r = await json(`https://api.quickemailverification.com/v1/verify?email=${encodeURIComponent(email)}&apikey=${encodeURIComponent(key)}`, { timeout: 40000 });
  if (r.status === 401 || r.status === 402 || r.status === 403 || r.status === 429 || r.body?.success === 'false') throw new Unavailable('qev');
  if (r.status !== 200) return 'unknown';
  const b = r.body;
  if (String(b.accept_all) === 'true') return 'accept_all';
  if (b.result === 'valid') return String(b.safe_to_send) === 'true' ? 'valid' : 'risky';
  return b.result === 'invalid' ? 'invalid' : 'unknown';
}

export async function hunter(email, key) {
  for (let i = 0; i < 3; i++) {
    const r = await json(`https://api.hunter.io/v2/email-verifier?email=${encodeURIComponent(email)}`, { headers: { 'X-API-KEY': key }, timeout: 40000 });
    if (r.status === 200) { const s = r.body?.data?.status; return s === 'valid' ? 'valid' : s === 'invalid' ? 'invalid' : s === 'accept_all' ? 'accept_all' : 'unknown'; }
    if (r.status === 202) { await new Promise((res) => setTimeout(res, 6000)); continue; }
    if (r.status === 451) return 'claimed'; // the person asked Hunter not to process their address: never contact
    if (r.status === 400) return 'invalid';
    throw new Unavailable('hunter');
  }
  return 'unknown';
}

/** One check with whichever service still has credits. Returns null when no service can answer. */
export async function check(email, keys) {
  for (const [name, fn] of [['qev', qev], ['hunter', hunter]]) {
    if (!keys[name]) continue;
    try { return await fn(email, keys[name]); } catch (e) { if (!(e instanceof Unavailable)) throw e; }
  }
  return null;
}

/**
 * contact: { name, domain, candidates[] } -> { email, emailStatus, optout? }
 * emailStatus: 'verified' | 'catchall' | 'guessed' | 'invalid'
 */
export async function verifyContact(contact, keys) {
  const d = contact.domain;
  let st = domainState()[d] || {};
  if (st.mx === undefined) st = setDomain(d, { mx: await hasMx(d) });
  if (st.mx === false) return { email: '', emailStatus: 'invalid', why: 'no mail server' };
  const cands = contact.candidates || [];
  if (!cands.length) return { email: '', emailStatus: 'invalid', why: 'no address to try' };

  // A made-up address first on each new domain: if it "exists", the server accepts everything and checks prove nothing.
  if (st.catchall === undefined) {
    const probe = await check(`zq${crypto.randomBytes(4).toString('hex')}x@${d}`, keys);
    if (probe === null) return { email: cands[0], emailStatus: 'guessed', why: 'no verification credits left' };
    st = setDomain(d, { catchall: ['valid', 'accept_all', 'risky'].includes(probe) });
  }
  if (st.catchall) return { email: cands[0], emailStatus: 'catchall', why: 'server accepts any address' };

  for (const email of cands.slice(0, 3)) {
    const s = await check(email, keys);
    if (s === null) return { email: cands[0], emailStatus: 'guessed', why: 'no verification credits left' };
    if (s === 'claimed') return { email, emailStatus: 'invalid', optout: true, why: 'person opted out' };
    if (s === 'valid') { const p = patternOf(contact.name, email); if (p) setDomain(d, { pattern: p }); return { email, emailStatus: 'verified' }; }
    if (s === 'accept_all') { setDomain(d, { catchall: true }); return { email, emailStatus: 'catchall' }; }
    if (s !== 'invalid') return { email, emailStatus: 'guessed', why: s };
  }
  return { email: '', emailStatus: 'invalid', why: 'every guess was refused' };
}
