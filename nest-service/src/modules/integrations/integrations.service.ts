import { BadRequestException, Injectable } from '@nestjs/common';
import { webhooks } from '@prisma/client';
import { StoreContext } from '../../common/decorators';
import { isAllowedOutgoingUrl } from '../../common/public-url';
import { decryptSecrets, encryptSecrets, randomToken } from '../../common/security';
import { DatabaseService } from '../../database/database.service';
import { CreateDashboardAppDto, CreateWebhookDto, UpdateDashboardAppDto, UpdateWebhookDto } from './integrations.dto';
import { WebhookSender } from './webhook-sender.service';

/** Settings → Integrations: webhooks (events to your server) and dashboard apps (your page next to the ticket) */
@Injectable()
export class IntegrationsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly sender: WebhookSender,
  ) {}

  // ---------- Webhooks ----------

  async listWebhooks(store: StoreContext) {
    const rows = await this.db.forTenant(store.tenantId, (tx) => tx.webhooks.findMany({ orderBy: { created_at: 'asc' } }));
    return rows.map(toView);
  }

  // Each webhook gets its own secret: the store's server uses it to check our signature
  async createWebhook(store: StoreContext, dto: CreateWebhookDto) {
    await mustBeAllowed(dto.url);
    const secret = `whsec_${randomToken().slice(0, 32)}`;
    const row = await this.db.forTenant(store.tenantId, (tx) =>
      tx.webhooks.create({ data: { tenant_id: store.tenantId, url: dto.url, events: [...new Set(dto.events)], signing_secret_encrypted: encryptSecrets({ secret }) } }),
    );
    return toView(row);
  }

  async updateWebhook(store: StoreContext, id: string, dto: UpdateWebhookDto) {
    if (dto.url) await mustBeAllowed(dto.url);
    const row = await this.db.forTenant(store.tenantId, (tx) =>
      tx.webhooks.update({ where: { id }, data: { ...(dto.url ? { url: dto.url } : {}), ...(dto.events ? { events: [...new Set(dto.events)] } : {}) } }),
    );
    return toView(row);
  }

  removeWebhook(store: StoreContext, id: string) {
    return this.db.forTenant(store.tenantId, (tx) => tx.webhooks.delete({ where: { id }, select: { id: true, url: true } }));
  }

  /** "Send test" → { result: "200 OK" } (or the error), so the admin sees if their server answers */
  async testWebhook(store: StoreContext, id: string) {
    const hook = await this.db.forTenant(store.tenantId, (tx) => tx.webhooks.findUniqueOrThrow({ where: { id } }));
    return { result: await this.sender.sendTest(store.tenantId, hook) };
  }

  // ---------- Dashboard apps ----------

  listApps(store: StoreContext) {
    return this.db.forTenant(store.tenantId, (tx) => tx.dashboard_apps.findMany({ orderBy: { created_at: 'asc' } }));
  }

  createApp(store: StoreContext, dto: CreateDashboardAppDto) {
    return this.db.forTenant(store.tenantId, (tx) => tx.dashboard_apps.create({ data: { ...dto, tenant_id: store.tenantId } }));
  }

  updateApp(store: StoreContext, id: string, dto: UpdateDashboardAppDto) {
    return this.db.forTenant(store.tenantId, (tx) => tx.dashboard_apps.update({ where: { id }, data: dto }));
  }

  removeApp(store: StoreContext, id: string) {
    return this.db.forTenant(store.tenantId, (tx) => tx.dashboard_apps.delete({ where: { id } }));
  }
}

// What the Settings page sees of a webhook (administrators only): the secret, so they can check signatures
function toView(row: webhooks) {
  const { signing_secret_encrypted, ...rest } = row;
  return { ...rest, secret: decryptSecrets<{ secret?: string }>(signing_secret_encrypted).secret ?? null };
}

async function mustBeAllowed(url: string) {
  if (!(await isAllowedOutgoingUrl(url))) throw new BadRequestException('Use an https:// address on the public internet');
}
