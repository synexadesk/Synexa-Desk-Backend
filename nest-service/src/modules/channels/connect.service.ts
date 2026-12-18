import { BadRequestException, ConflictException, HttpException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { StoreContext } from '../../common/decorators';
import { decryptSecrets, encryptSecrets } from '../../common/security';
import { env } from '../../config/env';
import { DatabaseService } from '../../database/database.service';
import { Connected } from './channel.types';
import { adapters } from './adapters';
import { EmailSettings, testImap, testSmtp } from './adapters/email.adapter';
import { PlatformConfig } from '../../common/platform-config';

// Secrets are never sent back to the browser
export const HIDE_SECRETS = { secrets_encrypted: true } as const;
const HIDE_PASSWORDS = { imap_password_encrypted: true, smtp_password_encrypted: true, oauth_token_encrypted: true } as const;

/** The key a new inbox gets right away: the widget token, or the forwarding address for email (at the inbound email domain) */
export function startingKey(channelType: string, emailDomain: string) {
  if (channelType === 'web') return `web_${randomBytes(12).toString('base64url')}`;
  if (channelType === 'email') return `support-${randomBytes(5).toString('hex')}@${emailDomain}`;
  return null;
}

export interface EmailSettingsInput {
  email_address: string;
  imap_enabled?: boolean;
  imap_address?: string;
  imap_port?: number;
  imap_login?: string;
  imap_password?: string;
  imap_ssl?: boolean;
  smtp_enabled?: boolean;
  smtp_address?: string;
  smtp_port?: number;
  smtp_login?: string;
  smtp_password?: string;
  smtp_encryption?: 'ssl' | 'starttls';
  smtp_domain?: string;
}

/** Settings → Inboxes → Connect / Disconnect / Email settings */
@Injectable()
export class ConnectService {
  constructor(
    private readonly db: DatabaseService,
    private readonly config: PlatformConfig,
  ) {}

  /** Checks the keys with the provider, then saves them encrypted */
  async connect(store: StoreContext, inboxId: string, credentials: Record<string, string>) {
    const inbox = await this.db.forTenant(store.tenantId, (tx) => tx.inboxes.findUniqueOrThrow({ where: { id: inboxId } }));
    const adapter = adapters[inbox.channel_type];
    if (!adapter || inbox.channel_type === 'email') {
      throw new BadRequestException(
        inbox.channel_type === 'email'
          ? 'For email, use PUT /inboxes/:id/email-settings'
          : `${inbox.channel_type} inboxes don't need keys (the website widget works with its token, Shopify connects through the Shopify app)`,
      );
    }

    let connected;
    try {
      connected = await adapter.connect(credentials, inbox.id);
    } catch (e) {
      if (e instanceof HttpException) throw e; // e.g. a missing field
      const reason = e instanceof Error ? e.message : String(e);
      await this.setStatus(store, inboxId, 'error', reason);
      throw new BadRequestException(`The provider did not accept these details: ${reason}`);
    }

    const saved = await this.saveConnection(store.tenantId, inboxId, connected);
    return { inbox: saved, webhook_url: connected.webhookUrl ?? null, warning: connected.warning ?? null, shown_once: connected.shownOnce ?? null };
  }

  /** Saves a connected inbox: the account's id, its keys (encrypted) and public details. Also used by "Sign in with TikTok". */
  async saveConnection(tenantId: string, inboxId: string, connected: Connected) {
    try {
      return await this.db.forTenant(tenantId, async (tx) => {
        const inbox = await tx.inboxes.findUniqueOrThrow({ where: { id: inboxId } });
        return tx.inboxes.update({
          where: { id: inboxId },
          data: {
            channel_key: connected.channelKey,
            secrets_encrypted: encryptSecrets(connected.secrets),
            config: { ...(inbox.config as object), ...connected.config } as Prisma.InputJsonObject,
            connection_status: 'connected',
            last_error: connected.warning ?? null,
          },
          omit: HIDE_SECRETS,
        });
      });
    } catch (e) {
      // One provider account can be connected to only one inbox in all of OmniDesk
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException('This account is already connected to another inbox');
      }
      throw e;
    }
  }

  /** Forgets the keys. Messages for this account are ignored from now on. */
  async disconnect(store: StoreContext, inboxId: string) {
    return this.db.forTenant(store.tenantId, (tx) =>
      tx.inboxes.update({
        where: { id: inboxId },
        data: { channel_key: null, secrets_encrypted: null, connection_status: 'disconnected', last_error: null },
        omit: HIDE_SECRETS,
      }),
    );
  }

  /** Email: IMAP (read the mailbox) + SMTP (send replies). Both are tested before saving. */
  async saveEmailSettings(store: StoreContext, inboxId: string, input: EmailSettingsInput) {
    const { inbox, existing } = await this.db.forTenant(store.tenantId, async (tx) => ({
      inbox: await tx.inboxes.findUniqueOrThrow({ where: { id: inboxId } }),
      existing: await tx.inbox_email_settings.findUnique({ where: { inbox_id: inboxId } }),
    }));
    if (inbox.channel_type !== 'email') throw new BadRequestException('This is not an email inbox');

    const settings: EmailSettings & { imap_enabled: boolean; smtp_enabled: boolean; smtp_domain: string | null } = {
      email_address: input.email_address.toLowerCase(),
      imap_enabled: input.imap_enabled ?? false,
      imap_address: input.imap_address ?? null,
      imap_port: input.imap_port ?? null,
      imap_login: input.imap_login ?? null,
      imap_ssl: input.imap_ssl ?? true,
      smtp_enabled: input.smtp_enabled ?? false,
      smtp_address: input.smtp_address ?? null,
      smtp_port: input.smtp_port ?? null,
      smtp_login: input.smtp_login ?? null,
      smtp_encryption: input.smtp_encryption ?? 'starttls',
      smtp_domain: input.smtp_domain ?? null,
    };

    // A new password replaces the old one; leaving it out keeps the saved one
    const imapPassword = input.imap_password ?? decryptSecrets<{ password?: string }>(existing?.imap_password_encrypted ?? null).password;
    const smtpPassword = input.smtp_password ?? decryptSecrets<{ password?: string }>(existing?.smtp_password_encrypted ?? null).password;

    if (settings.imap_enabled) {
      if (!settings.imap_address || !settings.imap_port || !settings.imap_login || !imapPassword) {
        throw new BadRequestException('IMAP needs: imap_address, imap_port, imap_login, imap_password');
      }
      await this.tryOrExplain(store, inboxId, 'IMAP', () => testImap(settings, { password: imapPassword }));
    }
    if (settings.smtp_enabled) {
      if (!settings.smtp_address || !settings.smtp_port || !settings.smtp_login || !smtpPassword) {
        throw new BadRequestException('SMTP needs: smtp_address, smtp_port, smtp_login, smtp_password');
      }
      await this.tryOrExplain(store, inboxId, 'SMTP', () => testSmtp(settings, { password: smtpPassword }));
    }

    const forwardTo = existing?.forward_to_address ?? inbox.channel_key ?? startingKey('email', await this.config.inboundEmailDomain())!;
    const data = {
      ...settings,
      forward_to_address: forwardTo,
      provider: 'other', // passwords now (no longer "Sign in with Google / Microsoft")
      oauth_token_encrypted: null,
      imap_password_encrypted: imapPassword ? encryptSecrets({ password: imapPassword }) : null,
      smtp_password_encrypted: smtpPassword ? encryptSecrets({ password: smtpPassword }) : null,
    };
    return this.db.forTenant(store.tenantId, async (tx) => {
      const saved = await tx.inbox_email_settings.upsert({
        where: { inbox_id: inboxId },
        create: { ...data, inbox_id: inboxId, tenant_id: store.tenantId },
        update: data,
        omit: HIDE_PASSWORDS,
      });
      await tx.inboxes.update({
        where: { id: inboxId },
        data: {
          channel_key: forwardTo,
          connection_status: 'connected',
          last_error: null,
          config: { ...(inbox.config as object), email: settings.email_address, provider: 'other' }, // the screen shows the password form
        },
      });
      return saved;
    });
  }

  /** The email settings without passwords */
  emailSettings(store: StoreContext, inboxId: string) {
    return this.db.forTenant(store.tenantId, (tx) =>
      tx.inbox_email_settings.findUnique({ where: { inbox_id: inboxId }, omit: HIDE_PASSWORDS }),
    );
  }

  // ---------- helpers ----------

  private setStatus(store: StoreContext, inboxId: string, status: string, error: string | null) {
    return this.db.forTenant(store.tenantId, (tx) =>
      tx.inboxes.update({ where: { id: inboxId }, data: { connection_status: status, last_error: error } }),
    );
  }

  private async tryOrExplain(store: StoreContext, inboxId: string, what: string, test: () => Promise<void>) {
    try {
      await test();
    } catch (e) {
      const reason = `${what} login failed: ${e instanceof Error ? e.message : String(e)}`;
      await this.setStatus(store, inboxId, 'error', reason);
      throw new BadRequestException(reason);
    }
  }
}
