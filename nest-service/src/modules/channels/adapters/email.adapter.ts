import { BadRequestException } from '@nestjs/common';
import { ImapFlow } from 'imapflow';
import { AddressObject, simpleParser } from 'mailparser';
import nodemailer from 'nodemailer';
import { ChannelAdapter, IncomingMessage } from '../channel.types';

/**
 * Email. Two ways in, one way out:
 *   in:  forwarding (your email service posts the raw email to /webhooks/email)
 *        or IMAP (we read the mailbox every minute)
 *   out: SMTP
 * Settings are saved with PUT /inboxes/:id/email-settings (passwords encrypted).
 */

export interface EmailSettings {
  email_address: string;
  imap_address: string | null;
  imap_port: number | null;
  imap_login: string | null;
  imap_ssl: boolean;
  smtp_address: string | null;
  smtp_port: number | null;
  smtp_login: string | null;
  smtp_encryption: string;
  updated_at?: Date; // when the settings were saved: older mail is never imported
}

/** How we log in to the mailbox: a password, or (Gmail / Outlook sign-in) a short-lived access token (XOAUTH2) */
export type MailLogin = { password: string } | { accessToken: string };

const imapAuth = (user: string, login: MailLogin) => ('accessToken' in login ? { user, accessToken: login.accessToken } : { user, pass: login.password });
const smtpAuth = (user: string, login: MailLogin) =>
  'accessToken' in login ? { type: 'OAuth2' as const, user, accessToken: login.accessToken } : { user, pass: login.password };

// ---------- Reading an email ----------

const addresses = (field: AddressObject | AddressObject[] | undefined) =>
  (Array.isArray(field) ? field : field ? [field] : []).flatMap((a) => a.value.map((v) => (v.address ?? '').toLowerCase())).filter(Boolean);

/**
 * Keeps only the new part of a reply: cuts "On Mon, … wrote:" and everything after it, and lines that start with ">".
 * Gmail often breaks the "On …" line in two ("…<name@mail.com>" / "wrote:"), so the match may span lines
 * (but never a blank line, so a normal sentence starting with "On" is safe).
 */
const QUOTE_STARTS = /^(On (?:(?!\n\s*\n)[\s\S]){0,300}?wrote:|-{2,}\s*Original Message\s*-{2,}|_{10,}\s*$|From: .+\r?\n(?:Sent|Date): )/im;

export function newPartOnly(text: string) {
  const cut = text.search(QUOTE_STARTS);
  const fresh = cut > 0 ? text.slice(0, cut) : text;
  return fresh
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('>'))
    .join('\n')
    .trim();
}

/** Raw email → our simple format + the addresses it was sent to + whether it is an automatic reply */
export async function parseEmail(raw: string | Buffer) {
  const mail = await simpleParser(raw);
  const from = mail.from?.value?.[0];
  const header = (name: string) => String(mail.headers.get(name) ?? '').toLowerCase();
  const autoReply =
    (header('auto-submitted') !== '' && header('auto-submitted') !== 'no') ||
    ['bulk', 'junk', 'auto_reply', 'list'].includes(header('precedence')) ||
    mail.headers.has('x-autoreply') ||
    mail.headers.has('x-autorespond');

  const references = Array.isArray(mail.references) ? mail.references : mail.references ? [mail.references] : [];
  const message: IncomingMessage = {
    sourceId: (from?.address ?? '').toLowerCase(),
    name: from?.name || undefined,
    email: (from?.address ?? '').toLowerCase(),
    subject: mail.subject ?? '(no subject)',
    text: newPartOnly(mail.text ?? '') || '(empty email)',
    externalId: mail.messageId,
    threadIds: [...references, ...(mail.inReplyTo ? [mail.inReplyTo] : [])],
    attachments: mail.attachments.map((a) => ({ type: a.contentType, name: a.filename, content: a.content })),
  };
  const recipients = [
    ...addresses(mail.to),
    ...addresses(mail.cc),
    header('delivered-to'),
    header('x-original-to'),
  ].filter(Boolean);
  return { message, recipients, autoReply };
}

/**
 * Reads unread emails over IMAP. Each email is handed to `handle`; when that works it is marked as read,
 * so a failed email is tried again on the next round.
 */
// A mailbox can hold thousands of old unread mails (a normal Gmail does), and they must never all become tickets.
// So only mail that arrived AFTER the IMAP settings were saved is read, and at most this many per check (oldest first).
const MAX_EMAILS_PER_CHECK = 50;

export async function readUnreadEmails(settings: EmailSettings, login: MailLogin, handle: (raw: Buffer) => Promise<void>) {
  const client = new ImapFlow({
    host: settings.imap_address!,
    port: settings.imap_port!,
    secure: settings.imap_ssl,
    auth: imapAuth(settings.imap_login!, login),
    logger: false,
  });
  client.on('error', () => {}); // a dropped connection (timeout, Wi-Fi) must not stop the API: the running command fails and the caller logs it
  await client.connect();
  const lock = await client.getMailboxLock('INBOX');
  try {
    const since = settings.updated_at ?? new Date(Date.now() - 5 * 60_000);
    // 1. Which unread mails are new? (IMAP can only filter by day, so the exact time is checked below)
    const found = await client.search({ seen: false, since }, { uid: true });
    const candidates = Array.isArray(found) ? found : [];
    const fresh: number[] = [];
    if (candidates.length) {
      for await (const mail of client.fetch(candidates, { uid: true, internalDate: true }, { uid: true })) {
        if (mail.internalDate && new Date(mail.internalDate) >= since) fresh.push(mail.uid);
      }
    }
    // 2. Read them one by one (never the whole mailbox at once)
    for (const uid of fresh.sort((a, b) => a - b).slice(0, MAX_EMAILS_PER_CHECK)) {
      const mail = await client.fetchOne(String(uid), { source: true }, { uid: true });
      if (mail && mail.source) await handle(mail.source);
      await client.messageFlagsAdd([uid], ['\\Seen'], { uid: true });
    }
  } finally {
    lock.release();
    await client.logout().catch(() => client.close()); // the connection may already be gone
  }
}

// ---------- Checking settings ----------

export async function testImap(settings: EmailSettings, login: MailLogin) {
  const client = new ImapFlow({
    host: settings.imap_address!,
    port: settings.imap_port!,
    secure: settings.imap_ssl,
    auth: imapAuth(settings.imap_login!, login),
    logger: false,
  });
  client.on('error', () => {});
  await client.connect();
  await client.logout();
}

function smtpTransport(settings: EmailSettings, login: MailLogin) {
  return nodemailer.createTransport({
    host: settings.smtp_address!,
    port: settings.smtp_port!,
    secure: settings.smtp_encryption === 'ssl', // ssl = port 465; starttls = port 587
    auth: smtpAuth(settings.smtp_login!, login),
    connectionTimeout: 10_000,
  });
}

export async function testSmtp(settings: EmailSettings, login: MailLogin) {
  await smtpTransport(settings, login).verify();
}

// ---------- Sending ----------

export const emailAdapter: ChannelAdapter = {
  async connect() {
    throw new BadRequestException('For email, save the settings with PUT /inboxes/:id/email-settings');
  },

  async parse(body: { raw: string }) {
    const { message } = await parseEmail(body.raw);
    return [{ channelKey: '', messages: [message], statuses: [] }];
  },

  // inbox.config holds the email settings, inbox.secrets the SMTP password or (Gmail / Outlook sign-in) an access token
  async send(inbox, message) {
    const settings = inbox.config as unknown as EmailSettings & { smtp_enabled: boolean };
    if (!settings.smtp_enabled) throw new Error('This email inbox has no SMTP settings, so replies cannot be sent yet');
    const login: MailLogin = inbox.secrets.smtp_access_token ? { accessToken: inbox.secrets.smtp_access_token } : { password: inbox.secrets.smtp_password };
    const info = await smtpTransport(settings, login).sendMail({
      from: { name: inbox.inboxName, address: settings.email_address },
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
      inReplyTo: message.inReplyTo,
      references: message.references,
      attachments: (message.attachments ?? []).map((f) => ({ filename: f.name, path: f.url, contentType: f.contentType })),
    });
    return { externalId: info.messageId };
  },
};
