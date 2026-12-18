import { Global, Injectable, Module } from '@nestjs/common';
import { env } from '../config/env';
import { DatabaseService } from '../database/database.service';
import { decryptSecrets } from './security';

/**
 * The installation's app keys: Super Admin → Settings first, then .env.
 * So a Super Admin can paste Meta / Shopify / Google keys in the browser instead of editing .env and restarting.
 * Read from the database at most every 30 seconds (and right away after a Super Admin saves).
 */
@Injectable()
export class PlatformConfig {
  private cache?: { at: number; values: Map<string, string> };

  constructor(private readonly db: DatabaseService) {}

  /** One setting (secrets come back decrypted), or null when it is not set */
  async get(key: string): Promise<string | null> {
    if (!this.cache || Date.now() - this.cache.at > 30_000) {
      const rows = await this.db.platform_settings.findMany();
      const values = new Map<string, string>();
      for (const row of rows) {
        const value = row.secret_encrypted ? decryptSecrets<{ value?: string }>(row.secret_encrypted).value : row.value;
        if (value !== null && value !== undefined && value !== '') values.set(row.key, String(value));
      }
      this.cache = { at: Date.now(), values };
    }
    return this.cache.values.get(key) ?? null;
  }

  /** Super Admin saved settings: read them again on the next request */
  clear() {
    this.cache = undefined;
  }

  // ---------- What the channels use ----------

  /** Meta signs webhooks with the app's secret (WhatsApp and Facebook / Instagram can be different apps) */
  async metaAppSecrets() {
    const saved = await Promise.all(['WHATSAPP_APP_SECRET', 'FB_APP_SECRET', 'INSTAGRAM_APP_SECRET'].map((key) => this.get(key)));
    return [...saved, env.metaAppSecret].filter((s): s is string => !!s);
  }

  /** The words Meta sends back when you add the webhook in the Meta dashboard */
  async metaVerifyTokens() {
    const saved = await Promise.all(['FB_VERIFY_TOKEN', 'IG_VERIFY_TOKEN', 'INSTAGRAM_VERIFY_TOKEN'].map((key) => this.get(key)));
    return [...saved, env.metaVerifyToken].filter((s): s is string => !!s);
  }

  async shopifyApp() {
    return {
      apiKey: (await this.get('SHOPIFY_CLIENT_ID')) ?? env.shopifyApiKey,
      apiSecret: (await this.get('SHOPIFY_CLIENT_SECRET')) ?? env.shopifyApiSecret,
    };
  }

  /** Gmail / Outlook sign-in for email inboxes (Super Admin → Settings → Google / Microsoft), or null when not set */
  async emailSignInApp(provider: 'google' | 'microsoft') {
    const keys = provider === 'google' ? ['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET'] : ['AZURE_APP_ID', 'AZURE_APP_SECRET'];
    const [clientId, clientSecret] = await Promise.all(keys.map((key) => this.get(key)));
    return clientId && clientSecret ? { clientId, clientSecret } : null;
  }

  /** TikTok app (Super Admin → Settings → TikTok), or null when not set. apiUrl includes the API version. */
  async tiktokApp() {
    const [appId, appSecret, version] = await Promise.all(['TIKTOK_APP_ID', 'TIKTOK_APP_SECRET', 'TIKTOK_API_VERSION'].map((key) => this.get(key)));
    return appId && appSecret ? { appId, appSecret, apiUrl: `${env.tiktokApiUrl}/${version || 'v1.3'}` } : null;
  }

  /** The biggest file an agent may send, in MB (Super Admin → Settings, default 25) */
  async maxUploadMb() {
    return Number(await this.get('MAXIMUM_FILE_UPLOAD_SIZE')) || 25;
  }

  /** support-xxxx@<this domain> is the forwarding address of email inboxes */
  async inboundEmailDomain() {
    return (await this.get('MAILER_INBOUND_EMAIL_DOMAIN')) ?? env.emailInboundDomain;
  }

  /** Monthly token limit per store for Captain (Super Admin → Settings first, then .env; 0 = unlimited) */
  async captainMonthlyTokenBudget() {
    const saved = await this.get('CAPTAIN_MONTHLY_TOKEN_BUDGET');
    return saved !== null ? Number(saved) : env.captainMonthlyTokenBudget;
  }
}

@Global()
@Module({ providers: [PlatformConfig], exports: [PlatformConfig] })
export class PlatformConfigModule {}
