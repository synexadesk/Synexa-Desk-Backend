import { Injectable } from '@nestjs/common';
import { message_attachments, messages } from '@prisma/client';
import { fileLink } from '../../common/file-storage';
import { ChatEmailService } from './chat-email.service';
import { EmailSignInService } from './email-sign-in.service';
import { TiktokService } from './tiktok.service';
import { decryptSecrets } from '../../common/security';
import { DatabaseService } from '../../database/database.service';
import { Email } from '../mail/mail.service';
import { RealtimeService } from '../realtime/realtime.service';
import { adapters, WIDGET_CHANNELS } from './adapters';
import { MailLogin, smtpTransport } from './adapters/email.adapter';
import { InboxConnection, OutgoingMessage } from './channel.types';

type SendJob = Awaited<ReturnType<OutboundService['load']>>;

type FileRow = Pick<message_attachments, 'file_name' | 'content_type' | 'storage_key'>;

/** What the website widget may see of a message (never notes or internal details), with links to its files */
export const toVisitorMessage = (m: Pick<messages, 'id' | 'ticket_id' | 'kind' | 'content' | 'sender_name' | 'sender_type' | 'created_at'>, files: FileRow[] = []) => ({
  id: m.id,
  ticket_id: m.ticket_id, // the widget groups messages into chats by ticket
  kind: m.kind,
  content: m.content,
  sender_name: m.sender_name,
  sender_type: m.sender_type,
  created_at: m.created_at,
  attachments: files.map((f) => ({ name: f.file_name, content_type: f.content_type, url: fileLink(f.storage_key) })),
});

/**
 * Everything that goes OUT to customers: an agent reply → the customer's channel.
 * No queue yet: it is sent right away. (Later, BullMQ can call deliver() from a worker instead.)
 */
@Injectable()
export class OutboundService {
  constructor(
    private readonly db: DatabaseService,
    private readonly realtime: RealtimeService,
    private readonly signIn: EmailSignInService,
    private readonly tiktok: TiktokService,
    private readonly chatEmail: ChatEmailService,
  ) {}

  /** Everything needed to send one reply: the message, its ticket + inbox, and the customer's id in that channel */
  load(tenantId: string, messageId: string) {
    return this.db.forTenant(tenantId, async (tx) => {
      const message = await tx.messages.findUniqueOrThrow({ where: { id: messageId } });
      const ticket = await tx.tickets.findUniqueOrThrow({
        where: { id: message.ticket_id },
        include: { inboxes: { include: { inbox_email_settings: true } } },
      });
      const identity = ticket.contact_id
        ? await tx.contact_identities.findFirst({ where: { inbox_id: ticket.inbox_id, contact_id: ticket.contact_id } })
        : null;
      const lastIncoming = await tx.messages.findFirst({ where: { ticket_id: ticket.id, kind: 'incoming' }, orderBy: { created_at: 'desc' } });
      const files = await tx.message_attachments.findMany({ where: { message_id: messageId } });
      return { message, ticket, inbox: ticket.inboxes, identity, lastIncoming, files };
    });
  }

  /** Sends one saved reply and stores the result: "sent" (+ the provider's id) or "failed" (+ the reason) */
  async deliver(tenantId: string, messageId: string) {
    const job = await this.load(tenantId, messageId);

    let status: 'sent' | 'failed' = 'sent';
    let externalId: string | undefined;
    let error: string | undefined;
    try {
      externalId = await this.send(job);
    } catch (e) {
      status = 'failed';
      error = e instanceof Error ? e.message : String(e);
    }

    const { error: _oldError, ...attributes } = job.message.content_attributes as Record<string, unknown>;
    const updated = await this.db.forTenant(tenantId, (tx) =>
      tx.messages.update({
        where: { id: messageId },
        data: { delivery_status: status, external_id: externalId, content_attributes: { ...attributes, ...(error ? { error } : {}) } },
      }),
    );
    this.realtime.toTicket(updated.ticket_id, 'message.updated', updated);
    return updated;
  }

  // Picks the channel and sends. Throws with a clear reason when it can't.
  private async send({ message, ticket, inbox, identity, lastIncoming, files }: SendJob) {
    if (!identity) throw new Error('This ticket has no customer on this channel, so the reply cannot be sent');

    // Our own website / Shopify widget: push it straight to the visitor's browser
    if (WIDGET_CHANNELS.includes(inbox.channel_type)) {
      this.realtime.rememberVisitor(ticket.id, identity.id);
      this.realtime.toVisitor(identity.id, 'message.created', toVisitorMessage(message, files));
      this.chatEmail.replySent(ticket.tenant_id, ticket.id, identity.id, message.created_at); // not in the chat any more → emailed a minute later
      return undefined;
    }

    const adapter = adapters[inbox.channel_type];
    if (!adapter) throw new Error(`Sending to ${inbox.channel_type} is not supported yet`);

    // WhatsApp / Instagram / Messenger only allow replies for 24 hours after the customer's last message
    // (an approved WhatsApp template may be sent any time: that's what templates are for)
    const template = (message.content_attributes as { template?: OutgoingMessage['template'] } | null)?.template;
    if (adapter.replyWindowHours && !template) {
      const hours = lastIncoming ? (Date.now() - lastIncoming.created_at.getTime()) / 3_600_000 : Infinity;
      if (hours > adapter.replyWindowHours) {
        throw new Error(`More than ${adapter.replyWindowHours} hours since the customer's last message. Only an approved template can be sent now.`);
      }
    }

    let connection: InboxConnection;
    if (inbox.channel_type === 'email') {
      const settings = inbox.inbox_email_settings;
      if (!settings) throw new Error('Save the email settings (Settings → Inboxes → Email) first');
      // Gmail / Outlook sign-in → an access token; else the saved SMTP password
      const secrets: Record<string, string> = settings.oauth_token_encrypted
        ? { smtp_access_token: await this.signIn.accessToken(inbox.tenant_id, settings) }
        : { smtp_password: decryptSecrets<{ password: string }>(settings.smtp_password_encrypted).password };
      connection = { inboxId: inbox.id, inboxName: inbox.name, channelKey: inbox.channel_key ?? '', config: { ...settings }, secrets };
    } else {
      if (inbox.connection_status !== 'connected' || !inbox.channel_key) throw new Error('This inbox is not connected');
      connection = {
        inboxId: inbox.id,
        inboxName: inbox.name,
        channelKey: inbox.channel_key,
        config: inbox.config as Record<string, unknown>,
        secrets: decryptSecrets(inbox.secrets_encrypted),
      };
      // TikTok: a token that still works (they last about a day) + the API address with its version
      if (inbox.channel_type === 'tiktok') {
        connection.secrets = await this.tiktok.freshSecrets(inbox.tenant_id, inbox);
        connection.config = { ...connection.config, apiUrl: await this.tiktok.apiUrl() };
      }
    }

    const result = await adapter.send(connection, {
      to: identity.source_id,
      text: message.content,
      html: (message.content_attributes as { html?: string } | null)?.html,
      template,
      attachments: files.map((f) => ({ name: f.file_name, contentType: f.content_type, url: fileLink(f.storage_key), storageKey: f.storage_key })),
      subject: ticket.subject.toLowerCase().startsWith('re:') ? ticket.subject : `Re: ${ticket.subject}`,
      inReplyTo: lastIncoming?.external_id ?? undefined,
      references: [ticket.external_id, lastIncoming?.external_id].filter((id): id is string => !!id),
    });
    return result.externalId;
  }

  /**
   * A system email (an agent invite…) sent through the STORE's own email inbox (its SMTP), under the name `fromName`.
   * Returns false when the store has no email inbox with SMTP, so the caller sends it from the platform instead.
   */
  async sendStoreEmail(tenantId: string, email: Email, fromName: string) {
    const settings = await this.db.forTenant(tenantId, (tx) =>
      tx.inbox_email_settings.findFirst({ where: { smtp_enabled: true, smtp_address: { not: null }, smtp_login: { not: null } }, orderBy: { updated_at: 'asc' } }),
    );
    if (!settings) return false;
    const login: MailLogin = settings.oauth_token_encrypted
      ? { accessToken: await this.signIn.accessToken(tenantId, settings) }
      : { password: decryptSecrets<{ password: string }>(settings.smtp_password_encrypted).password };
    await smtpTransport(settings, login).sendMail({ from: { name: fromName, address: settings.email_address }, ...email });
    return true;
  }
}
