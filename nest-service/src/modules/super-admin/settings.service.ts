import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { encryptSecrets } from '../../common/security';
import { DatabaseService } from '../../database/database.service';
import { SETTINGS_PAGES } from './settings-pages';
import { PlatformConfig } from '../../common/platform-config';

/**
 * Super Admin → Settings (installation settings, saved in platform_settings).
 *   normal values → value (shown again)
 *   secrets       → secret_encrypted (never shown again; the page only says "saved")
 */
@Injectable()
export class SuperAdminSettingsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly config: PlatformConfig,
  ) {}

  /** Every settings page with its fields and the saved values */
  async all() {
    const rows = await this.db.platform_settings.findMany();
    const saved = new Map(rows.map((r) => [r.key, r]));
    return SETTINGS_PAGES.map((page) => ({
      ...page,
      fields: page.fields.map((field) => {
        const row = saved.get(field.key);
        return field.type === 'secret'
          ? { ...field, value: null, has_value: !!row?.secret_encrypted }
          : { ...field, value: row?.value ?? null, has_value: row?.value != null };
      }),
    }));
  }

  /**
   * Saves one page. Only the page's own keys are accepted.
   * Secrets: empty = keep the saved one, null = remove it.
   */
  async save(pageId: string, values: Record<string, string | number | boolean | null>, userId: string) {
    const page = SETTINGS_PAGES.find((p) => p.id === pageId);
    if (!page) throw new NotFoundException('Unknown settings page');

    for (const [key, value] of Object.entries(values)) {
      const field = page.fields.find((f) => f.key === key);
      if (!field) throw new BadRequestException(`${key} is not a setting of ${page.name}`);

      if (field.type === 'secret') {
        if (value === '' || value === undefined) continue; // keep the saved secret
        if (value === null) {
          await this.db.platform_settings.deleteMany({ where: { key } });
          continue;
        }
        await this.upsert(key, { value: Prisma.DbNull, secret_encrypted: encryptSecrets({ value: String(value) }), updated_by: userId });
        continue;
      }

      const clean =
        value === null || value === ''
          ? null
          : field.type === 'boolean'
            ? Boolean(value)
            : field.type === 'number'
              ? Number(value)
              : String(value);
      if (field.type === 'number' && clean !== null && Number.isNaN(clean)) throw new BadRequestException(`${field.label} must be a number`);
      await this.upsert(key, { value: clean === null ? Prisma.DbNull : clean, secret_encrypted: null, updated_by: userId });
    }
    this.config.clear(); // the channels use the new keys right away
    return this.all();
  }

  private upsert(key: string, data: { value: Prisma.InputJsonValue | typeof Prisma.DbNull; secret_encrypted: Uint8Array<ArrayBuffer> | null; updated_by: string }) {
    return this.db.platform_settings.upsert({
      where: { key },
      create: { key, ...data },
      update: { ...data, updated_at: new Date() },
    });
  }
}
