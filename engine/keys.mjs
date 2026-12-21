// Free "is this key valid?" checks. None of them spends a search or verification credit.
import { json } from './net.mjs';

// a busy or broken service says nothing about the key
const no = (status) => ([400, 401, 403].includes(status) ? 'refused' : 'unavailable');
export async function testKey(name, key) {
  if (!key) return { ok: false, msg: 'missing' };
  if (name === 'serper') {
    const r = await json('https://google.serper.dev/account', { headers: { 'X-API-KEY': key } });
    if (r.status !== 200) return { ok: false, msg: no(r.status) };
    return { ok: true, credits: r.body.balance ?? r.body.credits ?? null };
  }
  if (name === 'qev') {
    const r = await json(`https://api.quickemailverification.com/v1/verify/sandbox?email=valid@example.com&apikey=${encodeURIComponent(key)}`);
    if (r.status !== 200 || r.body.success === 'false') return { ok: false, msg: r.status === 200 ? 'refused' : no(r.status) };
    return { ok: true, perDay: 100 };
  }
  if (name === 'hunter') {
    const r = await json(`https://api.hunter.io/v2/account?api_key=${encodeURIComponent(key)}`);
    if (r.status !== 200) return { ok: false, msg: no(r.status) };
    const v = r.body?.data?.requests?.verifications;
    return { ok: true, left: v ? v.available - v.used : null };
  }
  throw new Error('unknown key');
}
