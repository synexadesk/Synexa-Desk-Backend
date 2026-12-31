import { BadRequestException, Injectable } from '@nestjs/common';
import { inbox_email_settings } from '@prisma/client';
import { StoreContext } from '../../common/decorators';
import { PlatformConfig } from '../../common/platform-config';
import { decryptSecrets, encryptSecrets } from '../../common/security';
import { makeSignedState, readSignedState } from '../../common/signed-state';
import { env } from '../../config/env';
import { DatabaseService } from '../../database/database.service';
import { startingKey } from './connect.service';

export type MailProvider = 'google' | 'microsoft';

/**
 * Gmail / Outlook: "Sign in with Google / Microsoft" instead of typing a mailbox password.
 *   1. signInUrl()  → the admin opens the provider's page and allows OmniDesk to read + send this inbox's email
 *   2. finish()     → the provider sends them back with a code; we swap it for a refresh token (kept encrypted)
 *                     and set up IMAP + SMTP for that provider
 *   3. accessToken() → IMAP and SMTP log in with a short-lived access token made from the refresh token (XOAUTH2)
 * The app keys come from Super Admin → Settings → Google / Microsoft.
 */
const PROVIDERS = {
  google: {
    name: 'Google',
    authorizeUrl: () => env.googleAuthUrl,
    tokenUrl: () => env.googleTokenUrl,
    scope: 'openid email https://mail.google.com/', // mail.google.com = IMAP + SMTP; "email" tells us the address
    extra: { access_type: 'offline', prompt: 'consent' }, // so Google gives a refresh token every time
    imap: { imap_address: 'imap.gmail.com', imap_port: 993, imap_ssl: true },
    smtp: { smtp_address: 'smtp.gmail.com', smtp_port: 465, smtp_encryption: 'ssl' },
  },
  microsoft: {
    name: 'Microsoft',
    authorizeUrl: () => `${env.microsoftLoginUrl}/authorize`,
    tokenUrl: () => `${env.microsoftLoginUrl}/token`,
    scope: 'openid email offline_access https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send',
    extra: { prompt: 'select_account' },
    imap: { imap_address: 'outlook.office365.com', imap_port: 993, imap_ssl: true },
    smtp: { smtp_address: 'smtp.office365.com', smtp_port: 587, smtp_encryption: 'starttls' },
  },
} as const;

export const isMailProvider = (value: string): value is MailProvider => value in PROVIDERS;

/** Where the provider sends the admin back (add it as a redirect URI in Google Cloud / Azure) */
export const emailSignInCallbackUrl = () => `${env.publicUrl}/oauth/email/callback`;

interface TokenAnswer {
  access_token: string;
  refresh_token?: string;
  expires_in?: number; // seconds
  id_token?: string;
}

@Injectable()
export class EmailSignInService {
  // inbox id → its current access token (they last about an hour)
  private readonly tokens = new Map<string, { token: string; expiresAt: number }>();

  constructor(
    private readonly db: DatabaseService,
    private readonly config: PlatformConfig,
  ) {}

  /** Step 1: the Google / Microsoft page where the admin allows access to the mailbox */
  async signInUrl(store: StoreContext, inboxId: string, provider: MailProvider) {
    const inbox = await this.db.forTenant(store.tenantId, (tx) => tx.inboxes.findUniqueOrThrow({ where: { id: inboxId } }));
    if (inbox.channel_type !== 'email') throw new BadRequestException('This is not an email inbox');
    const app = await this.appKeys(provider);
    const query = new URLSearchParams({
      client_id: app.clientId,
      redirect_uri: emailSignInCallbackUrl(),
      response_type: 'code',
      scope: PROVIDERS[provider].scope,
      state: makeState({ tenantId: store.tenantId, inboxId, provider }),
      ...PROVIDERS[provider].extra,
    });
    return { url: `${PROVIDERS[provider].authorizeUrl()}?${query}` };
  }

  /** Step 2: the provider sent the admin back with a code → keep the refresh token, set up IMAP + SMTP */
  async finish(code: string, state: string) {
    const ref = readState(state);
    if (!ref) throw new BadRequestException('This sign-in is too old or was changed. Please try again.');
    const provider = PROVIDERS[ref.provider];

    const tokens = await this.callTokenUrl(ref.provider, { grant_type: 'authorization_code', code, redirect_uri: emailSignInCallbackUrl() });
    if (!tokens.refresh_token) {
      throw new BadRequestException(`${provider.name} did not give lasting access. Remove Synexa Desk from your account's connected apps and sign in again.`);
    }
    const email = emailFromIdToken(tokens.id_token);
    if (!email) throw new BadRequestException(`${provider.name} did not say which email address this is`);

    // IMAP reads the mailbox, SMTP sends replies: both log in with the token, so no passwords are kept
    const settings = {
      email_address: email,
      provider: ref.provider,
      oauth_token_encrypted: encryptSecrets({ refresh_token: tokens.refresh_token }),
      imap_enabled: true,
      ...provider.imap,
      imap_login: email,
      imap_password_encrypted: null,
      smtp_enabled: true,
      ...provider.smtp,
      smtp_login: email,
      smtp_password_encrypted: null,
    };
    const forwardDomain = await this.config.inboundEmailDomain();
    await this.db.forTenant(ref.tenantId, async (tx) => {
      const inbox = await tx.inboxes.findUniqueOrThrow({ where: { id: ref.inboxId } });
      const existing = await tx.inbox_email_settings.findUnique({ where: { inbox_id: ref.inboxId } });
      const forwardTo = existing?.forward_to_address ?? inbox.channel_key ?? startingKey('email', forwardDomain)!;
      await tx.inbox_email_settings.upsert({
        where: { inbox_id: ref.inboxId },
        create: { ...settings, forward_to_address: forwardTo, inbox_id: ref.inboxId, tenant_id: ref.tenantId },
        update: { ...settings, forward_to_address: forwardTo },
      });
      await tx.inboxes.update({
        where: { id: ref.inboxId },
        data: { channel_key: forwardTo, connection_status: 'connected', last_error: null, config: { ...(inbox.config as object), email, provider: ref.provider } },
      });
    });
    this.remember(ref.inboxId, tokens);
    return { inboxId: ref.inboxId, email };
  }

  /** Step 3: an access token for IMAP / SMTP — the saved one while it is fresh, else a new one from the refresh token */
  async accessToken(tenantId: string, settings: Pick<inbox_email_settings, 'inbox_id' | 'provider' | 'oauth_token_encrypted'>) {
    const saved = this.tokens.get(settings.inbox_id);
    if (saved && saved.expiresAt > Date.now()) return saved.token;
    if (!isMailProvider(settings.provider)) throw new Error('This inbox does not use Google or Microsoft sign-in');

    const { refresh_token } = decryptSecrets<{ refresh_token: string }>(settings.oauth_token_encrypted);
    const tokens = await this.callTokenUrl(settings.provider, { grant_type: 'refresh_token', refresh_token });
    // Microsoft may hand out a new refresh token (the old one then stops working): keep the new one
    if (tokens.refresh_token && tokens.refresh_token !== refresh_token) {
      const newToken = encryptSecrets({ refresh_token: tokens.refresh_token });
      await this.db.forTenant(tenantId, (tx) => tx.inbox_email_settings.update({ where: { inbox_id: settings.inbox_id }, data: { oauth_token_encrypted: newToken } }));
    }
    return this.remember(settings.inbox_id, tokens);
  }

  // ---------- helpers ----------

  private remember(inboxId: string, tokens: TokenAnswer) {
    const seconds = tokens.expires_in ?? 3600;
    this.tokens.set(inboxId, { token: tokens.access_token, expiresAt: Date.now() + (seconds - 60) * 1000 }); // a minute early, to be safe
    return tokens.access_token;
  }

  private async appKeys(provider: MailProvider) {
    const app = await this.config.emailSignInApp(provider);
    if (app) return app;
    throw new BadRequestException(
      provider === 'google'
        ? 'A Super Admin must add the Google OAuth client ID and secret first (Super Admin → Settings → Google)'
        : 'A Super Admin must add the Azure app ID and secret first (Super Admin → Settings → Microsoft)',
    );
  }

  private async callTokenUrl(provider: MailProvider, form: Record<string, string>): Promise<TokenAnswer> {
    const app = await this.appKeys(provider);
    const response = await fetch(PROVIDERS[provider].tokenUrl(), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ...form, client_id: app.clientId, client_secret: app.clientSecret }),
      signal: AbortSignal.timeout(20_000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.access_token) {
      throw new BadRequestException(`${PROVIDERS[provider].name} said: ${data.error_description ?? data.error ?? `error ${response.status}`}`);
    }
    return data;
  }
}

// ---------- The "state" (common/signed-state.ts): which store + inbox + provider ----------

interface SignInRef {
  tenantId: string;
  inboxId: string;
  provider: MailProvider;
}

const makeState = (ref: SignInRef) => makeSignedState('email-sign-in', { ...ref });

export function readState(state: string): SignInRef | null {
  const data = readSignedState('email-sign-in', state);
  if (!data || !isMailProvider(data.provider)) return null;
  return { tenantId: data.tenantId, inboxId: data.inboxId, provider: data.provider };
}

// The id_token came straight from the provider's token URL (over https), so its "email" can be read as it is
function emailFromIdToken(idToken?: string) {
  try {
    const claims = JSON.parse(Buffer.from(idToken!.split('.')[1], 'base64url').toString());
    return String(claims.email ?? claims.preferred_username ?? '').toLowerCase() || null;
  } catch {
    return null;
  }
}
