import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { inboxes } from '@prisma/client';
import { StoreContext } from '../../common/decorators';
import { PlatformConfig } from '../../common/platform-config';
import { decryptSecrets, encryptSecrets } from '../../common/security';
import { makeSignedState, readSignedState } from '../../common/signed-state';
import { env } from '../../config/env';
import { DatabaseService } from '../../database/database.service';
import {
  downloadTiktokMedia,
  exchangeTiktokCode,
  refreshTiktokTokens,
  setTiktokWebhook,
  TIKTOK_SCOPES,
  tiktokAccount,
} from './adapters/tiktok.adapter';
import { ConnectService } from './connect.service';

/** Where TikTok sends the admin back (add it as a redirect URI in the TikTok developer portal) */
export const tiktokCallbackUrl = () => `${env.publicUrl}/oauth/tiktok/callback`;

type TiktokSecrets = { access_token: string; refresh_token: string; expires_at: string; refresh_expires_at: string };

/**
 * TikTok inboxes: "Sign in with TikTok" + keeping the access token fresh.
 *   1. signInUrl() → TikTok's page, where the business allows OmniDesk to read and send its messages
 *   2. finish()    → TikTok sends them back with a code; we save the account + tokens (encrypted)
 *   3. freshSecrets() → before each send / download: a token that still works (TikTok's last about 1 day)
 * The app keys come from Super Admin → Settings → TikTok.
 */
@Injectable()
export class TiktokService {
  private readonly log = new Logger('TikTok');
  private readonly refreshing = new Map<string, Promise<TiktokSecrets>>(); // one refresh per inbox at a time

  constructor(
    private readonly db: DatabaseService,
    private readonly config: PlatformConfig,
    private readonly connect: ConnectService,
  ) {}

  /** Step 1: TikTok's sign-in page for this inbox */
  async signInUrl(store: StoreContext, inboxId: string) {
    const inbox = await this.db.forTenant(store.tenantId, (tx) => tx.inboxes.findUniqueOrThrow({ where: { id: inboxId } }));
    if (inbox.channel_type !== 'tiktok') throw new BadRequestException('This is not a TikTok inbox');
    const app = await this.app();
    const query = new URLSearchParams({
      client_key: app.appId,
      response_type: 'code',
      scope: TIKTOK_SCOPES.join(','),
      redirect_uri: tiktokCallbackUrl(),
      state: makeSignedState('tiktok-sign-in', { tenantId: store.tenantId, inboxId }),
    });
    return { url: `${env.tiktokAuthUrl}?${query}` };
  }

  /** Step 2: TikTok sent the admin back with a code → save the account and its tokens */
  async finish(code: string, state: string) {
    const ref = readTiktokState(state);
    if (!ref) throw new BadRequestException('This sign-in is too old or was changed. Please try again.');
    const app = await this.app();

    const { businessId, scopes, secrets } = await exchangeTiktokCode(app, code, tiktokCallbackUrl());
    const missing = TIKTOK_SCOPES.filter((scope) => !scopes.includes(scope));
    if (missing.length) throw new BadRequestException(`Please allow everything Synexa Desk asks for on TikTok (missing: ${missing.join(', ')})`);
    const account = await tiktokAccount(app, businessId, secrets.access_token);

    // TikTok sends all accounts' messages to one address per app: make sure it is this server
    let warning: string | undefined;
    try {
      await setTiktokWebhook(app, `${env.publicUrl}/webhooks/tiktok`);
    } catch (e) {
      warning = `Connected, but the webhook could not be set (${e instanceof Error ? e.message : e}). Set ${env.publicUrl}/webhooks/tiktok in the TikTok developer portal.`;
    }

    await this.connect.saveConnection(ref.tenantId, ref.inboxId, {
      channelKey: businessId,
      secrets,
      config: { username: account.username, display_name: account.display_name ?? account.username },
      warning,
    });
    return { inboxId: ref.inboxId, username: `@${account.username}` };
  }

  /** The inbox's keys, with an access token that works for at least 5 more minutes */
  freshSecrets(tenantId: string, inbox: Pick<inboxes, 'id' | 'secrets_encrypted'>): Promise<TiktokSecrets> {
    const secrets = decryptSecrets<TiktokSecrets>(inbox.secrets_encrypted);
    if (Number(secrets.expires_at) - 5 * 60_000 > Date.now()) return Promise.resolve(secrets);

    // Several replies at once share one refresh (TikTok gives a new refresh token each time)
    let refresh = this.refreshing.get(inbox.id);
    if (!refresh) {
      refresh = this.refresh(tenantId, inbox.id, secrets).finally(() => this.refreshing.delete(inbox.id));
      this.refreshing.set(inbox.id, refresh);
    }
    return refresh;
  }

  /** The TikTok API address (with the version from Super Admin → Settings) for the adapter */
  async apiUrl() {
    return (await this.app()).apiUrl;
  }

  /** A picture a customer sent ("tiktok-media:<conversation>:<message>:<media>") → its bytes */
  async downloadMedia(tenantId: string, inbox: inboxes, url: string) {
    const [, conversationId, messageId, mediaId] = url.split(':');
    const secrets = await this.freshSecrets(tenantId, inbox);
    return downloadTiktokMedia(await this.app(), inbox.channel_key ?? '', secrets.access_token, { conversationId, messageId, mediaId });
  }

  // ---------- helpers ----------

  private async refresh(tenantId: string, inboxId: string, secrets: TiktokSecrets) {
    if (Number(secrets.refresh_expires_at) < Date.now()) {
      throw new Error('TikTok access has ended. Sign in with TikTok again (Settings → Inboxes → Configuration).');
    }
    const fresh = await refreshTiktokTokens(await this.app(), secrets.refresh_token);
    await this.db.forTenant(tenantId, (tx) => tx.inboxes.update({ where: { id: inboxId }, data: { secrets_encrypted: encryptSecrets(fresh) } }));
    this.log.log(`New access token for inbox ${inboxId}`);
    return fresh;
  }

  private async app() {
    const app = await this.config.tiktokApp();
    if (!app) throw new BadRequestException('A Super Admin must add the TikTok app ID and secret first (Super Admin → Settings → TikTok)');
    return app;
  }
}

export function readTiktokState(state: string) {
  const data = readSignedState('tiktok-sign-in', state);
  return data ? { tenantId: data.tenantId, inboxId: data.inboxId } : null;
}
