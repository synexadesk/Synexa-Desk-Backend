import { BadRequestException, Injectable } from '@nestjs/common';
import { StoreContext } from '../../common/decorators';
import { decryptSecrets } from '../../common/security';
import { env } from '../../config/env';
import { DatabaseService, Tx } from '../../database/database.service';
import { callApi } from '../channels/adapters/call-api';
import { CreateTemplateDto } from './templates.dto';

// Meta says APPROVED / PENDING / REJECTED / PAUSED / DISABLED…; we keep three
const STATUS: Record<string, 'approved' | 'pending' | 'rejected'> = { APPROVED: 'approved', PENDING: 'pending', IN_APPEAL: 'pending' };
const toStatus = (metaStatus: string) => STATUS[metaStatus] ?? 'rejected';

interface MetaTemplate {
  id: string;
  name: string;
  status: string;
  category: string;
  language: string;
  rejected_reason?: string;
  components?: { type: string; text?: string }[];
}

/**
 * Settings → Templates: WhatsApp message templates.
 * After 24 hours without a customer message, WhatsApp only allows approved templates.
 * Templates live in the WhatsApp Business Account (Meta); we keep a copy to show and send them.
 */
@Injectable()
export class TemplatesService {
  constructor(private readonly db: DatabaseService) {}

  list(store: StoreContext, inboxId?: string) {
    return this.db.forTenant(store.tenantId, (tx) => tx.message_templates.findMany({ where: { inbox_id: inboxId }, orderBy: [{ name: 'asc' }, { language: 'asc' }] }));
  }

  /** Sends the template to Meta for review, then saves it */
  async create(store: StoreContext, dto: CreateTemplateDto) {
    const account = await this.db.forTenant(store.tenantId, (tx) => this.whatsappAccount(tx, dto.inbox_id));
    const language = dto.language ?? 'en';
    const variables = dto.body.match(/\{\{\d+\}\}/g) ?? [];
    const answer = await this.meta<{ id: string; status: string }>(account, `${account.businessAccountId}/message_templates`, 'POST', {
      name: dto.name,
      category: dto.category.toUpperCase(),
      language,
      components: [
        {
          type: 'BODY',
          text: dto.body,
          // Meta wants an example value for each {{n}}
          ...(variables.length ? { example: { body_text: [variables.map((_, i) => `example ${i + 1}`)] } } : {}),
        },
      ],
    });

    return this.db.forTenant(store.tenantId, (tx) =>
      tx.message_templates.create({
        data: { ...dto, language, tenant_id: store.tenantId, status: toStatus(answer.status), meta_template_id: answer.id },
      }),
    );
  }

  /** Reads all templates (and their review status) from Meta into OmniDesk */
  async sync(store: StoreContext, inboxId: string) {
    const account = await this.db.forTenant(store.tenantId, (tx) => this.whatsappAccount(tx, inboxId));
    const answer = await this.meta<{ data: MetaTemplate[] }>(
      account,
      `${account.businessAccountId}/message_templates?fields=name,status,category,language,components,rejected_reason&limit=200`,
    );

    return this.db.forTenant(store.tenantId, async (tx) => {
      for (const t of answer.data) {
        const fields = {
          category: ['marketing', 'utility', 'authentication'].includes(t.category.toLowerCase()) ? t.category.toLowerCase() : 'utility',
          body: t.components?.find((c) => c.type === 'BODY')?.text ?? '',
          status: toStatus(t.status),
          rejection_reason: t.rejected_reason && t.rejected_reason !== 'NONE' ? t.rejected_reason : null,
          meta_template_id: t.id,
          updated_at: new Date(),
        };
        await tx.message_templates.upsert({
          where: { inbox_id_name_language: { inbox_id: inboxId, name: t.name, language: t.language } },
          create: { tenant_id: store.tenantId, inbox_id: inboxId, name: t.name, language: t.language, ...fields },
          update: fields,
        });
      }
      return tx.message_templates.findMany({ where: { inbox_id: inboxId }, orderBy: [{ name: 'asc' }, { language: 'asc' }] });
    });
  }

  /** Deletes it at Meta too */
  async remove(store: StoreContext, id: string) {
    const template = await this.db.forTenant(store.tenantId, (tx) => tx.message_templates.findUniqueOrThrow({ where: { id } }));
    const account = await this.db.forTenant(store.tenantId, (tx) => this.whatsappAccount(tx, template.inbox_id));
    await this.meta(account, `${account.businessAccountId}/message_templates?name=${encodeURIComponent(template.name)}`, 'DELETE');
    await this.db.forTenant(store.tenantId, (tx) => tx.message_templates.delete({ where: { id } }));
    return { ok: true };
  }

  // ---------- helpers ----------

  // The WhatsApp Business Account of a connected WhatsApp inbox, and its key
  private async whatsappAccount(tx: Tx, inboxId: string) {
    const inbox = await tx.inboxes.findUniqueOrThrow({ where: { id: inboxId } });
    if (inbox.channel_type !== 'whatsapp') throw new BadRequestException('Templates are for WhatsApp inboxes');
    if (inbox.connection_status !== 'connected') throw new BadRequestException('Connect this WhatsApp inbox first');
    const businessAccountId = (inbox.config as { businessAccountId?: string })?.businessAccountId;
    if (!businessAccountId) throw new BadRequestException('Add the WhatsApp Business Account ID to this inbox (Settings → Inboxes → Connect)');
    const { access_token } = decryptSecrets<{ access_token: string }>(inbox.secrets_encrypted);
    return { businessAccountId, accessToken: access_token };
  }

  // Meta's answer, or a clear 400 with Meta's own reason
  private async meta<T>(account: { accessToken: string }, path: string, method = 'GET', json?: object) {
    try {
      return await callApi<T>(`${env.metaGraphUrl}/${path}`, { method, headers: { authorization: `Bearer ${account.accessToken}` }, json });
    } catch (e) {
      throw new BadRequestException(`WhatsApp: ${e instanceof Error ? e.message : e}`);
    }
  }
}
