// SMTP (587 STARTTLS) + IMAP (993) for Gmail / Google Workspace with an app password.
// Second network door besides net.mjs; it only ever talks to Google's mail servers.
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

const isEmail = (s) => typeof s === 'string' && /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i.test(s) && s.length <= 254;

// Exactly one recipient, never CC/BCC; headers can't be injected through names or subjects.
export async function send(account, { to, subject, text, attachments = [], inReplyTo, references, fromName }) {
  if (!isEmail(to)) throw new Error('invalid recipient');
  if (/[\r\n]/.test(subject) || /[\r\n]/.test(fromName || '')) throw new Error('invalid header');
  const info = await transport(account).sendMail({
    from: fromName ? { name: fromName, address: account.user } : account.user,
    to, subject, text, attachments,
    ...(inReplyTo ? { inReplyTo, references: references || inReplyTo } : {}),
  });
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
