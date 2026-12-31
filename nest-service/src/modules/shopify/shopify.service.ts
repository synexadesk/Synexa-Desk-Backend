import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Prisma } from '@prisma/client';
import { StoreContext } from '../../common/decorators';
import { encryptSecrets, hmac, sameSignature } from '../../common/security';
import { env } from '../../config/env';
import { DatabaseService } from '../../database/database.service';
import { callApi } from '../channels/adapters/call-api';
import type { InboxRef } from '../channels/inbound.service';
import { PlatformConfig } from '../../common/platform-config';
import { ShopifyPrivacyService } from './shopify-privacy.service';

const SHOP_PATTERN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;

/**
 * Shopify:
 *   1. Admin clicks "Connect Shopify" → we send them to Shopify to approve the app (OAuth)
 *   2. Shopify sends them back to /shopify/callback → we save the shop's token (encrypted)
 *      and connect the "Shopify chat" inbox (its key = the shop domain)
 *   3. Orders are never copied here: the panel next to a ticket and the order actions ask Shopify live (see shopify-actions.service.ts)
 * The chat itself is the website widget, turned on in the shop's theme (shopify-app/ folder).
 */
@Injectable()
export class ShopifyService {
  private readonly log = new Logger('Shopify');

  constructor(
    private readonly db: DatabaseService,
    private readonly jwt: JwtService,
    private readonly config: PlatformConfig,
    private readonly privacy: ShopifyPrivacyService,
  ) {}

  /** Step 1: the Shopify page where the shop owner approves OmniDesk */
  async installUrl(store: StoreContext, shop: string) {
    const app = await this.config.shopifyApp(); // Super Admin → Settings, or .env
    if (!app.apiKey || !app.apiSecret) {
      throw new BadRequestException('The Shopify app keys are not set (Super Admin → Settings, or SHOPIFY_API_KEY / SHOPIFY_API_SECRET in .env)');
    }
    shop = shop.trim().toLowerCase();
    if (!SHOP_PATTERN.test(shop)) throw new BadRequestException('Use the shop address like abc-fashion.myshopify.com');

    // "state" proves the answer from Shopify belongs to this store and this admin (valid 15 minutes)
    const state = this.jwt.sign({ purpose: 'shopify-install', tenantId: store.tenantId, memberId: store.memberId, shop }, { expiresIn: '15m' });
    const query = new URLSearchParams({
      client_id: app.apiKey,
      scope: env.shopifyScopes,
      redirect_uri: `${env.publicUrl}/shopify/callback`,
      state,
    });
    return { install_url: `https://${shop}/admin/oauth/authorize?${query}` };
  }

  /** Step 2: Shopify sends the admin back here. Returns where to send the browser next. */
  async finishInstall(query: Record<string, string>) {
    const done = (result: string) => `${env.corsOrigin}/settings/inboxes?shopify=${result}`;

    // Shopify signs its redirect: HMAC of all the other query values, sorted
    const { hmac: signature, signature: _old, ...rest } = query;
    const message = Object.keys(rest).sort().map((key) => `${key}=${rest[key]}`).join('&');
    const app = await this.config.shopifyApp();
    if (!app.apiSecret || !sameSignature(signature, hmac('sha256', app.apiSecret, message, 'hex'))) {
      return done('error&reason=signature');
    }

    let state: { purpose: string; tenantId: string; memberId: string; shop: string };
    try {
      state = await this.jwt.verifyAsync(query.state);
    } catch {
      return done('error&reason=expired');
    }
    if (state.purpose !== 'shopify-install' || state.shop !== query.shop) return done('error&reason=state');

    // expiring: 1 = an expiring offline token (Shopify no longer accepts the old non-expiring kind). It comes with a refresh token.
    const token = await callApi<{ access_token: string; scope: string; expires_in?: number; refresh_token?: string; refresh_token_expires_in?: number }>(
      `https://${query.shop}/admin/oauth/access_token`,
      { method: 'POST', json: { client_id: app.apiKey, client_secret: app.apiSecret, code: query.code, expiring: 1 } },
    );
    const { access_token, scope } = token;

    try {
      await this.db.forTenant(state.tenantId, async (tx) => {
        const integration = {
          settings: {
            shop: query.shop,
            scope,
            ...(token.expires_in ? { expires_at: new Date(Date.now() + token.expires_in * 1000).toISOString() } : {}), // when the access token must be renewed
          },
          credentials_encrypted: encryptSecrets({ access_token, ...(token.refresh_token ? { refresh_token: token.refresh_token } : {}) }),
          connected_by: state.memberId,
          connected_at: new Date(),
        };
        await tx.integrations.upsert({
          where: { tenant_id_app_id: { tenant_id: state.tenantId, app_id: 'shopify' } },
          create: { tenant_id: state.tenantId, app_id: 'shopify', ...integration },
          update: integration,
        });

        // The "Shopify chat" inbox: reuse one, or make it
        const inbox =
          (await tx.inboxes.findFirst({ where: { channel_type: 'shopify', OR: [{ channel_key: query.shop }, { channel_key: null }] } })) ??
          (await tx.inboxes.create({ data: { tenant_id: state.tenantId, name: 'Shopify chat', channel_type: 'shopify' } }));
        await tx.inboxes.update({
          where: { id: inbox.id },
          data: { channel_key: query.shop, connection_status: 'connected', last_error: null, config: { ...(inbox.config as object), storeUrl: query.shop } },
        });
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return done('error&reason=already-connected');
      throw e;
    }
    return done('connected');
  }

  /** Step 3: one Shopify webhook (already checked by the webhooks controller) */
  async handleWebhook(ref: InboxRef, topic: string, body: any) {
    switch (topic) {
      case 'orders/create':
      case 'orders/updated':
        return; // nothing to keep: orders are read from Shopify when needed

      case 'app/uninstalled':
        return this.db.forTenant(ref.tenantId, async (tx) => {
          const inbox = await tx.inboxes.update({ where: { id: ref.inboxId }, data: { connection_status: 'disconnected', last_error: 'The Shopify app was uninstalled' }, select: { channel_key: true } });
          await tx.integrations.updateMany({ where: shopConnection(inbox.channel_key), data: { credentials_encrypted: null } });
        });

      // Privacy webhooks every Shopify app must handle
      case 'customers/redact':
        return this.privacy.eraseCustomer(ref.tenantId, body.customer ?? {});
      case 'customers/data_request':
        return this.privacy.exportCustomer(ref.tenantId, body.customer ?? {}, body.shop_domain ?? '');
      case 'shop/redact':
        await this.privacy.eraseShop(ref.tenantId, ref.inboxId);
        return this.db.forTenant(ref.tenantId, async (tx) => {
          const inbox = await tx.inboxes.findUnique({ where: { id: ref.inboxId }, select: { channel_key: true } });
          await tx.integrations.deleteMany({ where: shopConnection(inbox?.channel_key) });
        });

      default:
        this.log.warn(`Shopify topic not handled: ${topic}`);
    }
  }
}

/** The Shopify connection of THIS shop only (a webhook of one shop must never remove the connection of another one) */
const shopConnection = (shop: string | null | undefined) => ({ app_id: 'shopify', settings: { path: ['shop'], equals: shop ?? '' } });
