import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { decryptSecrets } from '../../common/security';
import { env } from '../../config/env';
import { DatabaseService } from '../../database/database.service';
import { MailboxPlace, MailLogin, readNewEmails } from '../channels/adapters/email.adapter';
import { EmailSignInService } from '../channels/email-sign-in.service';
import { WebhooksService } from './webhooks.service';

/**
 * Every EMAIL_POLL_SECONDS (default 60), reads new emails from the email inboxes that use IMAP (new = a bigger UID than the last one we handled).
 * A simple timer for now; with BullMQ this becomes a repeating job.
 */
@Injectable()
export class EmailPollerService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('EmailPoller');
  private timer?: NodeJS.Timeout;
  private running = false;
  private readonly healthy = new Set<string>(); // inboxes whose last check worked (their "error" mark, if any, was already cleared)

  constructor(
    private readonly db: DatabaseService,
    private readonly webhooks: WebhooksService,
    private readonly signIn: EmailSignInService,
  ) {}

  onModuleInit() {
    if (env.emailPollSeconds > 0) this.timer = setInterval(() => this.pollAll(), env.emailPollSeconds * 1000);
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async pollAll() {
    if (this.running) return; // the last round is still busy
    this.running = true;
    try {
      // email_inboxes_to_poll() (migration 004) lists IMAP inboxes of all stores
      const inboxes = await this.db.$queryRaw<{ inbox_id: string; tenant_id: string }[]>`SELECT * FROM email_inboxes_to_poll()`;
      for (const row of inboxes) {
        await this.pollOne({ inboxId: row.inbox_id, tenantId: row.tenant_id }).catch((e) => this.log.warn(String(e)));
      }
    } catch (e) {
      // e.g. the database can't be reached for a moment: try again next round (never crash the server)
      this.log.warn(`Email check skipped: ${e instanceof Error ? e.message.split('\n').filter(Boolean).pop() : String(e)}`);
    } finally {
      this.running = false;
    }
  }

  private async pollOne(ref: { inboxId: string; tenantId: string }) {
    const settings = await this.db.forTenant(ref.tenantId, (tx) => tx.inbox_email_settings.findUniqueOrThrow({ where: { inbox_id: ref.inboxId } }));
    // Where we stopped last time (see migration 020): mails with a bigger UID are new
    const place: MailboxPlace = {
      lastUid: settings.imap_last_uid === null ? null : Number(settings.imap_last_uid),
      uidValidity: settings.imap_uid_validity === null ? null : Number(settings.imap_uid_validity),
    };
    const before = { ...place };
    try {
      // Gmail / Outlook sign-in → an access token; else the saved IMAP password
      const login: MailLogin = settings.oauth_token_encrypted
        ? { accessToken: await this.signIn.accessToken(ref.tenantId, settings) }
        : { password: decryptSecrets<{ password: string }>(settings.imap_password_encrypted).password };
      await readNewEmails(settings, login, place, async (raw) => {
        await this.webhooks.receiveEmail(raw, ref);
      });
      // It works again: an old "error" on the inbox is cleared once (not on every check)
      if (!this.healthy.has(ref.inboxId)) {
        await this.db.forTenant(ref.tenantId, (tx) => tx.inboxes.updateMany({ where: { id: ref.inboxId, connection_status: 'error' }, data: { connection_status: 'connected', last_error: null } }));
        this.healthy.add(ref.inboxId);
      }
    } catch (e) {
      this.healthy.delete(ref.inboxId);
      const reason = `IMAP: ${e instanceof Error ? e.message : String(e)}`;
      this.log.warn(`${settings.email_address}: ${reason}`);
      await this.db.forTenant(ref.tenantId, (tx) => tx.inboxes.update({ where: { id: ref.inboxId }, data: { connection_status: 'error', last_error: reason } }));
    } finally {
      // Save the place even when a mail failed: the mails before it are done and must not be read again
      if (place.lastUid !== null && place.uidValidity !== null && (place.lastUid !== before.lastUid || place.uidValidity !== before.uidValidity)) {
        await this.db
          .forTenant(ref.tenantId, (tx) => tx.inbox_email_settings.update({ where: { inbox_id: ref.inboxId }, data: { imap_last_uid: BigInt(place.lastUid!), imap_uid_validity: BigInt(place.uidValidity!) } }))
          .catch((e) => this.log.warn(`${settings.email_address}: could not save the place in the mailbox: ${e}`));
      }
    }
  }
}
