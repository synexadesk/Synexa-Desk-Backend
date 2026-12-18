import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../../database/database.service';
import { parseEmail } from '../channels/adapters/email.adapter';
import { ParsedWebhook } from '../channels/channel.types';
import { InboundService, InboxRef } from '../channels/inbound.service';

/**
 * The work behind every webhook:
 *   1. find the inbox (and store) from the channel key
 *   2. handle each message / status ONCE (webhook_events remembers what we did)
 * There is no queue yet: the work happens inside the webhook request. If it fails we answer 500,
 * so the provider sends it again later — that is our retry for now.
 */
@Injectable()
export class WebhooksService {
  private readonly log = new Logger('Webhooks');

  constructor(
    private readonly db: DatabaseService,
    private readonly inbound: InboundService,
  ) {}

  /** WhatsApp, Instagram, Messenger, Telegram and SMS all end here */
  async handle(provider: string, channelTypes: string[], parsed: ParsedWebhook[]) {
    for (const group of parsed) {
      const ref = await this.inbound.findInbox(channelTypes, group.channelKey);
      if (!ref) {
        this.log.warn(`${provider}: no inbox is connected to "${group.channelKey}", ignored`);
        continue;
      }
      for (const message of group.messages) {
        await this.once(provider, `message:${message.externalId ?? randomUUID()}`, message, ref, () => this.inbound.receive(ref, message));
      }
      for (const status of group.statuses) {
        await this.once(provider, `status:${status.externalId}:${status.status}`, status, ref, () => this.inbound.applyStatus(ref, status));
      }
      for (const read of group.reads ?? []) {
        await this.once(provider, `read:${read.sourceId}:${read.until.getTime()}`, read, ref, () => this.inbound.markReadUntil(ref, read));
      }
    }
  }

  /** One email (forwarded to /webhooks/email, or read over IMAP) */
  async receiveEmail(raw: string | Buffer, knownInbox?: InboxRef, envelopeTo?: string) {
    const { message, recipients, autoReply } = await parseEmail(raw);
    if (autoReply) return 'skipped: automatic reply';

    let ref = knownInbox ?? null;
    for (const address of [envelopeTo, ...recipients]) {
      if (ref) break;
      ref = await this.inbound.findInbox(['email'], address?.toLowerCase());
    }
    if (!ref) return 'skipped: no inbox for these addresses';
    const inbox = ref;

    // Our own emails coming back (a loop) are ignored
    const settings = await this.db.forTenant(inbox.tenantId, (tx) => tx.inbox_email_settings.findUnique({ where: { inbox_id: inbox.inboxId } }));
    if (settings && message.email === settings.email_address) return 'skipped: sent by this inbox';

    await this.once('email', `message:${message.externalId ?? randomUUID()}`, { from: message.email, subject: message.subject }, inbox, () =>
      this.inbound.receive(inbox, message),
    );
    return 'ok';
  }

  /**
   * Runs `work` once per event. A repeat of an event we already handled is skipped.
   * A failed event may run again when the provider retries.
   */
  async once(provider: string, eventId: string, payload: unknown, ref: InboxRef, work: () => Promise<unknown>) {
    const [row] = await this.db.$queryRaw<{ id: string }[]>`
      INSERT INTO webhook_events (provider, external_id, inbox_id, payload)
      VALUES (${provider}, ${eventId}, ${ref.inboxId}::uuid, ${JSON.stringify(payload)}::jsonb)
      ON CONFLICT (provider, external_id) DO UPDATE SET status = 'received', error = NULL
        WHERE webhook_events.status = 'failed'
      RETURNING id`;
    if (!row) return 'duplicate';

    try {
      await work();
      await this.db.webhook_events.update({ where: { id: row.id }, data: { status: 'processed' } });
      return 'processed';
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      await this.db.webhook_events.update({ where: { id: row.id }, data: { status: 'failed', error } });
      this.log.error(`${provider} ${eventId} failed: ${error}`);
      throw e; // → 500, the provider tries again later
    }
  }
}
