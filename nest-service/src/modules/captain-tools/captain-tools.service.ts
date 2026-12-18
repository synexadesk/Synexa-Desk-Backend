import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { isAllowedOutgoingUrl } from '../../common/public-url';
import { mustBeInStore } from '../../common/same-store';
import { decryptSecrets, encryptSecrets } from '../../common/security';
import { env } from '../../config/env';
import { DatabaseService } from '../../database/database.service';
import { CreateToolDto, TestToolDto, ToolAuthConfigDto, UpdateToolDto } from './captain-tools.dto';

const TOOL_TEST_TIMEOUT_MS = 8_000;
const MAX_PREVIEW_CHARS = 2_000;

@Injectable()
export class CaptainToolsService {
  constructor(private readonly db: DatabaseService) {}

  async list(tenantId: string, assistantId?: string) {
    const rows = await this.db.forTenant(tenantId, (tx) =>
      tx.captain_tools.findMany({
        where: assistantId ? { assistant_id: assistantId } : undefined,
        orderBy: { created_at: 'asc' },
      }),
    );
    return rows.map((row) => this.toPublic(row));
  }

  async get(tenantId: string, id: string) {
    const row = await this.db.forTenant(tenantId, (tx) =>
      tx.captain_tools.findUniqueOrThrow({ where: { id } }),
    );
    return this.toPublic(row);
  }

  async create(tenantId: string, dto: CreateToolDto) {
    await this.assertValidUrl(dto.endpoint_url);
    const authType = dto.auth_type ?? 'none';
    const encrypted = authType === 'none' ? null : this.encryptAuth(dto.auth_config);

    const row = await this.db.forTenant(tenantId, async (tx) => {
      await mustBeInStore('assistant', [dto.assistant_id], (ids) =>
        tx.captain_assistants.count({ where: { id: { in: ids } } }),
      );
      return tx.captain_tools.create({
        data: {
          tenant_id: tenantId,
          assistant_id: dto.assistant_id,
          name: dto.name.trim(),
          description: dto.description ?? '',
          method: dto.method,
          endpoint_url: dto.endpoint_url.trim(),
          auth_type: authType,
          auth_config_encrypted: encrypted,
          headers: (dto.headers ?? []) as unknown as Prisma.InputJsonValue,
          parameters: (dto.parameters ?? []) as unknown as Prisma.InputJsonValue,
          request_template: dto.request_template ?? null,
          response_template: dto.response_template ?? null,
          require_email_verification: dto.require_email_verification ?? false,
          enabled: dto.enabled ?? true,
        },
      });
    });
    return this.toPublic(row);
  }

  async update(tenantId: string, id: string, dto: UpdateToolDto) {
    if (dto.endpoint_url !== undefined) await this.assertValidUrl(dto.endpoint_url);

    const row = await this.db.forTenant(tenantId, async (tx) => {
      const existing = await tx.captain_tools.findUniqueOrThrow({ where: { id } });
      const nextAuthType = dto.auth_type ?? existing.auth_type;
      let nextEncrypted: Uint8Array<ArrayBuffer> | null | undefined;
      if (nextAuthType === 'none') {
        nextEncrypted = null;
      } else if (dto.auth_config && this.hasAuthValues(dto.auth_config)) {
        nextEncrypted = this.encryptAuth(dto.auth_config);
      }

      const { auth_config: _ignored, headers, parameters, name, endpoint_url, ...rest } = dto;
      return tx.captain_tools.update({
        where: { id },
        data: {
          ...rest,
          ...(name !== undefined ? { name: name.trim() } : {}),
          ...(endpoint_url !== undefined ? { endpoint_url: endpoint_url.trim() } : {}),
          ...(headers !== undefined ? { headers: headers as unknown as Prisma.InputJsonValue } : {}),
          ...(parameters !== undefined
            ? { parameters: parameters as unknown as Prisma.InputJsonValue }
            : {}),
          ...(nextEncrypted !== undefined ? { auth_config_encrypted: nextEncrypted } : {}),
          updated_at: new Date(),
        },
      });
    });
    return this.toPublic(row);
  }

  remove(tenantId: string, id: string) {
    return this.db.forTenant(tenantId, async (tx) => {
      await tx.captain_tools.delete({ where: { id } });
      return { ok: true };
    });
  }

  async test(tenantId: string, id: string, dto: TestToolDto) {
    const tool = await this.db.forTenant(tenantId, (tx) =>
      tx.captain_tools.findUniqueOrThrow({ where: { id } }),
    );
    const resolvedUrl = this.interpolate(tool.endpoint_url, dto.params);
    if (resolvedUrl.includes('{{')) {
      throw new BadRequestException('Endpoint URL still contains unresolved placeholders');
    }
    await this.assertValidUrl(resolvedUrl);

    const headers = this.buildTestHeaders(tool.headers, tool.auth_type, tool.auth_config_encrypted);
    const bodyText =
      tool.method === 'POST' && tool.request_template
        ? this.interpolate(tool.request_template, dto.params)
        : undefined;
    if (tool.method === 'POST' && bodyText) headers['content-type'] ??= 'application/json';

    try {
      const response = await fetch(resolvedUrl, {
        method: tool.method,
        headers,
        body: bodyText,
        signal: AbortSignal.timeout(TOOL_TEST_TIMEOUT_MS),
      });
      const text = await response.text();
      return {
        ok: response.ok,
        status: response.status,
        status_text: response.statusText,
        preview: text.slice(0, MAX_PREVIEW_CHARS),
      };
    } catch (error) {
      return {
        ok: false,
        status: null,
        preview: '',
        error: error instanceof Error ? error.message : 'Request failed',
      };
    }
  }

  private async assertValidUrl(rawUrl: string) {
    const trimmed = rawUrl.trim();
    if (!trimmed.startsWith('https://')) {
      throw new BadRequestException('Endpoint URL must start with https://');
    }
    if (!env.allowPrivateWebhookUrls && !(await isAllowedOutgoingUrl(trimmed))) {
      throw new BadRequestException('Endpoint URL must be a public https:// address');
    }
  }

  private hasAuthValues(auth: ToolAuthConfigDto): boolean {
    return Object.values(auth).some((value) => typeof value === 'string' && value.trim().length > 0);
  }

  private encryptAuth(auth?: ToolAuthConfigDto): Uint8Array<ArrayBuffer> | null {
    if (!auth || !this.hasAuthValues(auth)) return null;
    const clean = Object.fromEntries(
      Object.entries(auth).filter(([, v]) => typeof v === 'string' && v.length > 0),
    );
    return encryptSecrets(clean);
  }

  private buildTestHeaders(
    rawHeaders: unknown,
    authType: string,
    encrypted: Uint8Array | null,
  ): Record<string, string> {
    const headers: Record<string, string> = {};
    if (Array.isArray(rawHeaders)) {
      for (const entry of rawHeaders) {
        if (entry && typeof entry.name === 'string' && typeof entry.value === 'string') {
          headers[entry.name] = entry.value;
        }
      }
    }
    const auth = encrypted ? decryptSecrets<ToolAuthConfigDto>(encrypted) : {};
    if (authType === 'bearer' && auth.token) {
      headers.authorization = `Bearer ${auth.token}`;
    } else if (authType === 'basic' && (auth.username || auth.password)) {
      const encoded = Buffer.from(`${auth.username ?? ''}:${auth.password ?? ''}`).toString('base64');
      headers.authorization = `Basic ${encoded}`;
    } else if (authType === 'api_key' && auth.headerName && auth.headerValue) {
      headers[auth.headerName] = auth.headerValue;
    }
    return headers;
  }

  private interpolate(template: string, params?: Record<string, string | number | boolean>): string {
    if (!params) return template;
    return template.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (match, key) =>
      params[key] !== undefined ? String(params[key]) : match,
    );
  }

  private toPublic(row: {
    id: string;
    tenant_id: string;
    assistant_id: string;
    name: string;
    description: string;
    method: string;
    endpoint_url: string;
    auth_type: string;
    auth_config_encrypted: Uint8Array | null;
    headers: unknown;
    parameters: unknown;
    request_template: string | null;
    response_template: string | null;
    require_email_verification: boolean;
    enabled: boolean;
    created_at: Date;
    updated_at: Date;
  }) {
    const { auth_config_encrypted, ...rest } = row;
    let authMeta: { username?: string; headerName?: string } | undefined;
    if (auth_config_encrypted && auth_config_encrypted.length > 0) {
      const decrypted = decryptSecrets<ToolAuthConfigDto>(auth_config_encrypted);
      if (decrypted.username || decrypted.headerName) {
        authMeta = {
          ...(decrypted.username ? { username: decrypted.username } : {}),
          ...(decrypted.headerName ? { headerName: decrypted.headerName } : {}),
        };
      }
    }
    return {
      ...rest,
      has_key: Boolean(auth_config_encrypted && auth_config_encrypted.length > 0),
      ...(authMeta ? { auth_meta: authMeta } : {}),
    };
  }
}
