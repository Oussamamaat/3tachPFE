// SMTP (587 STARTTLS) + IMAP (993) for Gmail / Google Workspace with an app password.
// Second network door besides net.mjs; it only ever talks to Google's mail servers.
import { randomUUID } from 'node:crypto';
import { Transform } from 'node:stream';
import nodemailer from 'nodemailer';
import { ImapFlow } from 'imapflow';

export const SMTP_HOST = 'smtp.gmail.com';
export const IMAP_HOST = 'imap.gmail.com';

export function transport({ user, pass }) {
  return nodemailer.createTransport({
    host: SMTP_HOST, port: 587, secure: false, requireTLS: true,
    auth: { user, pass },
    tls: { minVersion: 'TLSv1.2', servername: SMTP_HOST },
    connectionTimeout: 20000, greetingTimeout: 20000, socketTimeout: 60000,
    logger: false, debug: false,
  });
}

export function imap({ user, pass }) {
  return new ImapFlow({ host: IMAP_HOST, port: 993, secure: true, auth: { user, pass }, logger: false, tls: { minVersion: 'TLSv1.2' } });
}

const NETWORK = /^(EDNS|ECONNECTION|ETIMEDOUT|ESOCKET|ETLS|EPROTOCOL|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ECONNREFUSED|ECONNRESET|EPIPE)$/;
/** Whose fault a failed send is: 'uncertain' (may have left), 'offline', 'mailbox' (password, Gmail limit) or 'contact' (this address). */
export function sendFault(e) {
  if (e.maybeSent) return 'uncertain';
  const said = String(e.response || '');
  if (e.code === 'EAUTH' || [421, 454, 530, 534, 535].includes(e.responseCode) || /\b[45]\.4\.5\b|quota|sending limit|rate limit/i.test(said)) return 'mailbox';
  if (!e.responseCode && NETWORK.test(e.code)) return 'offline';
  return 'contact';
}

/** The words of a message, decoded (base64, quoted-printable, charsets), without HTML or the quoted earlier emails. */
export async function readText(client, uid) {
  const m = await client.fetchOne(uid, { bodyStructure: true }, { uid: true });
  const leaves = (n) => (!n ? [] : n.childNodes ? n.childNodes.flatMap(leaves) : [n]);
  const parts = leaves(m?.bodyStructure).filter((n) => n.disposition !== 'attachment');
  const leaf = parts.find((n) => n.type === 'text/plain') || parts.find((n) => n.type === 'text/html');
  if (!leaf) return '';
  const { content } = await client.download(uid, leaf.part || '1', { uid: true, maxBytes: 200_000 });
  if (!content) return '';
  const chunks = []; for await (const c of content) chunks.push(c);
  return ownWords(Buffer.concat(chunks).toString('utf8'), leaf.type === 'text/html');
}
export function ownWords(raw, html = false) {
  let s = raw;
  if (html) s = s.replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, ' ').replace(/<blockquote[\s\S]*/i, ' ').replace(/<div[^>]*gmail_quote[\s\S]*/i, ' ')
    .replace(/<(br|\/p|\/div|\/tr|\/li)[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Math.min(+n, 0x10ffff))).replace(/&(eacute|egrave|agrave);/g, (_, n) => ({ eacute: 'é', egrave: 'è', agrave: 'à' })[n]).replace(/&amp;/g, '&');
  // The quoted email holds our own "reply stop" line: it must never be read as the recruiter's words.
  s = s.split(/^\s*(?:-{2,}\s*(?:original message|message d.origine)|\*?(?:de|from|exp[ée]diteur)\s*:\*?.*(?:@|\n\s*\*?(?:envoy|sent|date|[àa]|to))|\*?date\s*:.*\n\s*\*?(?:de|from|[àa]|to|objet|subject)\s*:|le [^\n]{5,120}(?:\n[^\n]{0,80})?a [ée]crit\s*:|on [^\n]{5,120}(?:\n[^\n]{0,80})?wrote\s*:)/im)[0];
  return s.split('\n').filter((l) => !/^\s*>/.test(l)).join('\n').trim();
}

const isEmail = (s) => typeof s === 'string' && /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i.test(s) && s.length <= 254;

// Exactly one recipient, never CC/BCC; headers can't be injected through names or subjects.
export async function send(account, { to, subject, text, attachments = [], inReplyTo, references, fromName }, t = transport(account)) {
  if (!isEmail(to)) throw new Error('invalid recipient');
  if (/[\r\n]/.test(subject) || /[\r\n]/.test(fromName || '')) throw new Error('invalid header');
  // The body is read only once connected and signed in. A connection lost after that point may have delivered the email:
  // err.maybeSent tells the caller never to send it again by itself.
  // The id is chosen here, so an email cut off while leaving still has one for its follow-up and its reply.
  const messageId = `<${randomUUID()}@${account.user.split('@')[1]}>`;
  let started = false;
  t.use('stream', (mail, cb) => { mail.message.transform(() => { started = true; return new Transform({ transform: (c, _e, next) => next(null, c) }); }); cb(); });
  const info = await t.sendMail({
    from: fromName ? { name: fromName, address: account.user } : account.user,
    to, subject, text, attachments, messageId,
    ...(inReplyTo ? { inReplyTo, references: references || inReplyTo } : {}),
  }).catch((e) => { e.maybeSent = started && !e.responseCode && NETWORK.test(e.code); e.messageId = messageId; throw e; });
  return { messageId: info.messageId, accepted: info.accepted, rejected: info.rejected };
}

// Wizard test: send a message to yourself, then find it over IMAP (proves send + read both work).
export async function selfTest(account) {
  const tag = `3tachPFE-test-${Date.now().toString(36)}`;
  await send(account, { to: account.user, subject: `3tachPFE : email de test ${tag}`, text: 'Envoi et lecture fonctionnent. Vous pouvez supprimer cet email.' });
  const client = imap(account);
  await client.connect();
  try {
    for (let i = 0; i < 6; i++) {
      const lock = await client.getMailboxLock('INBOX');
      try {
        const hits = await client.search({ subject: tag });
        if (hits?.length) return { ok: true };
      } finally { lock.release(); }
      await new Promise((r) => setTimeout(r, 2500));
    }
    return { ok: false, msg: 'sent but not found in inbox yet' };
  } finally { await client.logout().catch(() => {}); }
}

export { isEmail };
