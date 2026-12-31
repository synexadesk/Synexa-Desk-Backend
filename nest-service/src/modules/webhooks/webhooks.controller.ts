import { CommentsService } from '../comments/comments.service';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { Public } from '../../common/decorators';
import { decryptSecrets, hmac, sameSignature } from '../../common/security';
import { env } from '../../config/env';
import { DatabaseService } from '../../database/database.service';
import { instagramAdapter, messengerAdapter } from '../channels/adapters/meta.adapter';
import { telegramAdapter, telegramWebhookSecret } from '../channels/adapters/telegram.adapter';
import { twilioAdapter, twilioSignatureOk } from '../channels/adapters/twilio.adapter';
import { whatsappAdapter } from '../channels/adapters/whatsapp.adapter';
import { InboundService } from '../channels/inbound.service';
import { ShopifyService } from '../shopify/shopify.service';
import { WebhooksService } from './webhooks.service';
import { PlatformConfig } from '../../common/platform-config';
import { tiktokAdapter, tiktokSignatureIsRight } from '../channels/adapters/tiktok.adapter';
import { lineAdapter, lineSignatureIsRight } from '../channels/adapters/line.adapter';
import { apiAdapter } from '../channels/adapters/api.adapter';

/**
 * Public URLs the providers call. No login here: every request is checked with the provider's
 * signature (or secret) instead. Bad signature → 401 and nothing is saved.
 */
@Public()
@Controller('webhooks')
export class WebhooksController {
  constructor(
    private readonly webhooks: WebhooksService,
    private readonly inbound: InboundService,
    private readonly shopify: ShopifyService,
    private readonly db: DatabaseService,
    private readonly comments: CommentsService,
    private readonly config: PlatformConfig,
  ) {}

  // ---------- Meta: WhatsApp, Instagram, Messenger ----------

  /** Meta's one-time setup check: send back hub.challenge when the verify token matches */
  @Get(['whatsapp', 'meta'])
  async verifyMeta(@Query() query: Record<string, string>, @Res() res: Response) {
    const tokens = await this.config.metaVerifyTokens(); // Super Admin → Settings, or META_VERIFY_TOKEN
    const ok = query['hub.mode'] === 'subscribe' && tokens.includes(query['hub.verify_token']);
    if (!ok) return res.status(403).send('Wrong verify token');
    return res.status(200).type('text/plain').send(query['hub.challenge']);
  }

  /** POST /webhooks/whatsapp */
  @Post('whatsapp')
  @HttpCode(200)
  async whatsapp(@Req() req: RawBodyRequest<Request>, @Headers('x-hub-signature-256') signature?: string) {
    await this.checkMetaSignature(req, signature);
    await this.webhooks.handle('whatsapp', ['whatsapp'], await whatsappAdapter.parse(req.body));
    return 'ok';
  }

  /** POST /webhooks/meta — Instagram (object = "instagram") and Messenger (object = "page"): DMs and post comments */
  @Post('meta')
  @HttpCode(200)
  async meta(@Req() req: RawBodyRequest<Request>, @Headers('x-hub-signature-256') signature?: string) {
    await this.checkMetaSignature(req, signature);
    if (req.body?.object === 'instagram') {
      await this.webhooks.handle('meta', ['instagram'], await instagramAdapter.parse(req.body));
    } else {
      await this.webhooks.handle('meta', ['messenger', 'facebook'], await messengerAdapter.parse(req.body));
    }
    await this.comments.receiveFromMeta(req.body); // comments under posts → Comment to review
    return 'ok';
  }

  // Meta signs the raw body with the app secret: X-Hub-Signature-256: sha256=<hex>
  // (WhatsApp and Facebook / Instagram can be different Meta apps: any of the saved secrets may match)
  private async checkMetaSignature(req: RawBodyRequest<Request>, signature?: string) {
    const secrets = await this.config.metaAppSecrets();
    if (!secrets.length) throw new ServiceUnavailableException('The Meta app secret is not set (Super Admin → Settings, or META_APP_SECRET in .env)');
    const body = req.rawBody ?? Buffer.alloc(0);
    if (!secrets.some((secret) => sameSignature(signature, `sha256=${hmac('sha256', secret, body, 'hex')}`))) throw new UnauthorizedException('Wrong signature');
  }

  // ---------- LINE ----------

  /** POST /webhooks/line — LINE puts the bot's id in "destination" and signs with that channel's secret */
  @Post('line')
  @HttpCode(200)
  async line(@Req() req: RawBodyRequest<Request>, @Headers('x-line-signature') signature?: string) {
    const ref = await this.inbound.findInbox(['line'], req.body?.destination);
    if (!ref) return 'ok'; // a LINE account we don't know (LINE also sends an empty test call)
    const inbox = await this.db.forTenant(ref.tenantId, (tx) => tx.inboxes.findUniqueOrThrow({ where: { id: ref.inboxId } }));
    const { channel_secret } = decryptSecrets<{ channel_secret: string }>(inbox.secrets_encrypted);
    if (!lineSignatureIsRight(channel_secret, req.rawBody ?? Buffer.alloc(0), signature)) throw new UnauthorizedException('Wrong signature');
    await this.webhooks.handle('line', ['line'], await lineAdapter.parse(req.body));
    return 'ok';
  }

  // ---------- TikTok ----------

  /** POST /webhooks/tiktok — one address for every TikTok account of our TikTok app, signed with the app secret */
  @Post('tiktok')
  @HttpCode(200)
  async tiktok(@Req() req: RawBodyRequest<Request>, @Headers('tiktok-signature') signature?: string) {
    const app = await this.config.tiktokApp();
    if (!app || !tiktokSignatureIsRight(app.appSecret, req.rawBody ?? Buffer.alloc(0), signature)) throw new UnauthorizedException('Wrong signature');
    await this.webhooks.handle('tiktok', ['tiktok'], await tiktokAdapter.parse(req.body));
    return 'ok';
  }

  // ---------- API channel ----------

  /** POST /webhooks/api/:inboxKey  header x-api-key  { source_id, name?, email?, phone?, text, external_id? } */
  @Post('api/:inboxKey')
  @HttpCode(200)
  async apiChannel(@Param('inboxKey') inboxKey: string, @Body() body: Record<string, unknown>, @Headers('x-api-key') apiKey?: string) {
    const ref = await this.inbound.findInbox(['api'], inboxKey);
    if (!ref) throw new UnauthorizedException('Unknown inbox key');
    const inbox = await this.db.forTenant(ref.tenantId, (tx) => tx.inboxes.findUniqueOrThrow({ where: { id: ref.inboxId } }));
    if (!sameSignature(apiKey, decryptSecrets<{ api_key: string }>(inbox.secrets_encrypted).api_key)) throw new UnauthorizedException('Wrong api key');
    const [parsed] = await apiAdapter.parse({ ...body, inboxKey });
    const result = await this.inbound.receive(ref, parsed.messages[0]);
    if (result.duplicate) return result.blocked ? { blocked: true } : { duplicate: true }; // blocked customer: nothing saved
    return { ticket_id: result.ticket.id, message_id: result.message.id };
  }

  // ---------- Telegram ----------

  /** POST /webhooks/telegram/:botId — Telegram sends our secret back in a header */
  @Post('telegram/:botId')
  @HttpCode(200)
  async telegram(@Param('botId') botId: string, @Body() update: object, @Headers('x-telegram-bot-api-secret-token') secret?: string) {
    if (!sameSignature(secret, telegramWebhookSecret(botId))) throw new UnauthorizedException('Wrong secret');
    await this.webhooks.handle('telegram', ['telegram'], await telegramAdapter.parse({ ...update, botId }));
    return 'ok';
  }

  // ---------- SMS (Twilio) ----------

  /** POST /webhooks/twilio — a new SMS or a delivery status (form fields, signed with the account's auth token) */
  @Post('twilio')
  @HttpCode(200)
  @Header('content-type', 'text/xml')
  async twilio(@Req() req: Request, @Body() form: Record<string, string>, @Headers('x-twilio-signature') signature?: string) {
    const parsed = await twilioAdapter.parse(form);
    const ref = await this.inbound.findInbox(['sms'], parsed[0]?.channelKey);
    if (!ref) return '<Response></Response>'; // not one of our numbers: nothing to do

    const inbox = await this.db.forTenant(ref.tenantId, (tx) => tx.inboxes.findUniqueOrThrow({ where: { id: ref.inboxId } }));
    const { auth_token } = decryptSecrets(inbox.secrets_encrypted);
    // Twilio signs the exact public URL it called
    if (!auth_token || !twilioSignatureOk(auth_token, env.publicUrl + req.originalUrl, form, signature)) {
      throw new UnauthorizedException('Wrong signature');
    }
    await this.webhooks.handle('twilio', ['sms'], parsed);
    return '<Response></Response>'; // empty answer = don't auto-reply
  }

  // ---------- Email (forwarding) ----------

  /**
   * POST /webhooks/email  { "raw": "<the full email>", "to": "<the address it was sent to>" }
   * Your email service (e.g. a Cloudflare Email Worker or SendGrid Inbound Parse) posts forwarded emails here,
   * with the header  x-synexadesk-secret: <EMAIL_INBOUND_SECRET>.
   */
  @Post('email')
  @HttpCode(200)
  async email(@Body() body: { raw?: string; to?: string }, @Headers('x-synexadesk-secret') secret?: string) {
    if (!env.emailInboundSecret || !sameSignature(secret, env.emailInboundSecret)) throw new UnauthorizedException('Wrong secret');
    if (typeof body?.raw !== 'string' || !body.raw.trim()) throw new BadRequestException('Send {"raw": "<the full email>"}');
    return { result: await this.webhooks.receiveEmail(body.raw, undefined, body.to) };
  }

  // ---------- Shopify ----------

  /** POST /webhooks/shopify — orders, app uninstalled, privacy requests (signed with the app secret) */
  @Post('shopify')
  @HttpCode(200)
  async shopifyWebhook(
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-shopify-hmac-sha256') signature?: string,
    @Headers('x-shopify-topic') topic = '',
    @Headers('x-shopify-shop-domain') shop?: string,
    @Headers('x-shopify-webhook-id') webhookId?: string,
  ) {
    const { apiSecret } = await this.config.shopifyApp();
    if (!apiSecret) throw new ServiceUnavailableException('The Shopify app secret is not set (Super Admin → Settings, or SHOPIFY_API_SECRET in .env)');
    const expected = hmac('sha256', apiSecret, req.rawBody ?? Buffer.alloc(0), 'base64');
    if (!sameSignature(signature, expected)) throw new UnauthorizedException('Wrong signature');

    const ref = await this.inbound.findInbox(['shopify'], shop?.toLowerCase());
    if (!ref) return 'ok'; // a shop we don't know (any more)
    await this.webhooks.once('shopify', webhookId ?? randomUUID(), { topic, shop }, ref, () => this.shopify.handleWebhook(ref, topic, req.body));
    return 'ok';
  }
}
