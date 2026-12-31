import { BadRequestException, Injectable } from '@nestjs/common';
import { StoreContext } from '../../common/decorators';
import { DatabaseService } from '../../database/database.service';
import { SsoSettingsDto, UpdateAccountDto } from './account.dto';

// The store's settings that the browser may see (no tokens or secrets)
const ACCOUNT_FIELDS = {
  id: true, account_number: true, name: true, slug: true, plan: true, features: true, shopify_domain: true,
  support_email: true, language: true, currency: true, timezone: true, auto_resolve_days: true,
  auto_resolve_message: true, chat_retention_days: true, continuity_via_email: true, audio_transcription: true, urgent_audio_alert: true,
  created_at: true, updated_at: true,
} as const;

// Settings → Account settings
@Injectable()
export class AccountService {
  constructor(private readonly db: DatabaseService) {}

  get(store: StoreContext) {
    return this.db.forTenant(store.tenantId, (tx) => tx.tenants.findUniqueOrThrow({ where: { id: store.tenantId }, select: ACCOUNT_FIELDS }));
  }

  update(store: StoreContext, dto: UpdateAccountDto) {
    return this.db.forTenant(store.tenantId, (tx) => tx.tenants.update({ where: { id: store.tenantId }, data: dto, select: ACCOUNT_FIELDS }));
  }

  // ---------- Settings → Security: SAML single sign-on ----------
  // Saved here; logging in through the identity provider (the SAML handshake) is not built yet.

  async sso(store: StoreContext) {
    const saved = await this.db.forTenant(store.tenantId, (tx) => tx.tenant_sso_settings.findUnique({ where: { tenant_id: store.tenantId } }));
    return saved ?? { enabled: false, idp_sso_url: null, idp_certificate: null };
  }

  saveSso(store: StoreContext, dto: SsoSettingsDto) {
    const certificate = dto.idp_certificate?.trim() || null;
    if (dto.enabled && (!dto.idp_sso_url || !certificate?.includes('BEGIN CERTIFICATE'))) {
      throw new BadRequestException('To turn SSO on, add the SSO URL and the certificate (it starts with -----BEGIN CERTIFICATE-----)');
    }
    const data = { enabled: dto.enabled, idp_sso_url: dto.idp_sso_url || null, idp_certificate: certificate, updated_at: new Date() };
    return this.db.forTenant(store.tenantId, (tx) =>
      tx.tenant_sso_settings.upsert({ where: { tenant_id: store.tenantId }, create: { tenant_id: store.tenantId, ...data }, update: data }),
    );
  }
}
