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

/** Raw email → our simple format + the addresses it was sent to */
export async function parseEmail(raw: string | Buffer) {
  const mail = await simpleParser(raw);
  const from = mail.from?.value?.[0];
  const header = (name: string) => String(mail.headers.get(name) ?? '').toLowerCase();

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
  return { message, recipients };
}

/**
 * Reads unread emails over IMAP. Each email is handed to `handle`; when that works it is marked as read,
 * so a failed email is tried again on the next round.
 */
// A mailbox can hold thousands of old unread mails (a normal Gmail does), and they must never all become tickets.
// Every mail in a mailbox has a number (UID) that only goes up. We remember the biggest one we handled and ask for the bigger ones,
// so a mail someone opened first in Gmail is still read, and the mailbox's read / unread marks are never touched.
// The very first time (or when the server renumbers the mailbox) we only take mail from the last few minutes, then follow from there.
// At most this many mails per check (oldest first).
const MAX_EMAILS_PER_CHECK = 50;
const FIRST_LOOK_MINUTES = 5;

/** Where we stopped in a mailbox. Filled in by readNewEmails while it works, so the caller can save it even when a mail fails. */
export interface MailboxPlace {
  lastUid: number | null;
  uidValidity: number | null;
}

export async function readNewEmails(settings: EmailSettings, login: MailLogin, place: MailboxPlace, handle: (raw: Buffer) => Promise<void>) {
  const client = new ImapFlow({
    host: settings.imap_address!,
    port: settings.imap_port!,
    secure: settings.imap_ssl,
    auth: imapAuth(settings.imap_login!, login),
    logger: false,
  });
  client.on('error', () => {}); // a dropped connection (timeout, Wi-Fi) must not stop the API: the running command fails and the caller logs it
  await client.connect();
  const lock = await client.getMailboxLock('INBOX', { readOnly: true }); // we only look: nothing in the mailbox changes
  try {
    const box = client.mailbox;
    if (!box) throw new Error('Could not open the INBOX');
    const uidNext = Number(box.uidNext);
    const uidValidity = Number(box.uidValidity);

    const known = place.lastUid !== null && place.uidValidity === uidValidity;
    let uids: number[] = [];
    if (known) {
      // "N:*" always returns the newest mail, even when it is older than N, so the number is checked again here
      for await (const mail of client.fetch(`${place.lastUid! + 1}:*`, { uid: true }, { uid: true })) if (mail.uid > place.lastUid!) uids.push(mail.uid);
    } else {
      const since = new Date(Math.max(settings.updated_at?.getTime() ?? 0, Date.now() - FIRST_LOOK_MINUTES * 60_000));
      const found = await client.search({ since }, { uid: true }); // IMAP can only filter by day, so the exact time is checked below
      const candidates = Array.isArray(found) ? found : [];
      if (candidates.length) {
        for await (const mail of client.fetch(candidates, { uid: true, internalDate: true }, { uid: true })) {
          if (mail.internalDate && new Date(mail.internalDate) >= since) uids.push(mail.uid);
        }
      }
    }
    uids = uids.sort((a, b) => a - b);
    const todo = uids.slice(0, MAX_EMAILS_PER_CHECK);

    place.uidValidity = uidValidity;
    for (const uid of todo) {
      const mail = await client.fetchOne(String(uid), { source: true }, { uid: true });
      if (mail && mail.source) await handle(mail.source);
      place.lastUid = uid; // saved by the caller, even if the next mail fails
    }
    // First look and everything was handled: from now on only mail that arrives later
    if (!known && todo.length === uids.length) place.lastUid = Math.max(place.lastUid ?? 0, uidNext - 1);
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

export function smtpTransport(settings: EmailSettings, login: MailLogin) {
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
