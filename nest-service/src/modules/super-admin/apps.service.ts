import { Injectable } from '@nestjs/common';
import { randomToken, sha256 } from '../../common/security';
import { DatabaseService } from '../../database/database.service';
import { AgentBotDto, PlatformAppDto, UpdateAgentBotDto, UpdatePlatformAppDto } from './super-admin.dto';

// A new API token: shown ONCE (when made), saved only as a hash, recognised later by its first characters
function newToken(kind: 'bot' | 'app') {
  const token = `omd_${kind}_${randomToken().slice(0, 40)}`;
  return { token, token_hash: sha256(token), token_prefix: token.slice(0, 12) };
}

const BOT_VIEW = { id: true, name: true, description: true, outgoing_url: true, token_prefix: true, created_at: true, updated_at: true } as const;
const APP_VIEW = {
  id: true, name: true, webhook_url: true, created_at: true,
  access_tokens: { where: { revoked_at: null }, select: { token_prefix: true, last_used_at: true, created_at: true } },
} as const;

/**
 * Super Admin → Agent Bots and Platform Apps (like Chatwoot).
 *   Agent bot:    a bot for the whole installation; gets inbox messages by webhook, answers with its token.
 *   Platform app: an outside system that manages OmniDesk (accounts, users) with its token.
 */
@Injectable()
export class SuperAdminAppsService {
  constructor(private readonly db: DatabaseService) {}

  // ---------- Agent bots ----------

  listBots() {
    return this.db.agent_bots.findMany({ select: BOT_VIEW, orderBy: { created_at: 'asc' } });
  }

  async createBot(dto: AgentBotDto) {
    const { token, ...hashed } = newToken('bot');
    const bot = await this.db.agent_bots.create({ data: { ...dto, ...hashed }, select: BOT_VIEW });
    return { ...bot, token };
  }

  updateBot(id: string, dto: UpdateAgentBotDto) {
    return this.db.agent_bots.update({ where: { id }, data: { ...dto, updated_at: new Date() }, select: BOT_VIEW });
  }

  /** A new token; the old one stops working */
  async newBotToken(id: string) {
    const { token, ...hashed } = newToken('bot');
    const bot = await this.db.agent_bots.update({ where: { id }, data: { ...hashed, updated_at: new Date() }, select: BOT_VIEW });
    return { ...bot, token };
  }

  async removeBot(id: string) {
    await this.db.agent_bots.delete({ where: { id } });
    return { ok: true };
  }

  // ---------- Platform apps ----------

  listApps() {
    return this.db.platform_apps.findMany({ select: APP_VIEW, orderBy: { created_at: 'asc' } });
  }

  async createApp(dto: PlatformAppDto) {
    const { token, ...hashed } = newToken('app');
    const app = await this.db.platform_apps.create({
      data: { ...dto, access_tokens: { create: hashed } },
      select: APP_VIEW,
    });
    return { ...app, token };
  }

  updateApp(id: string, dto: UpdatePlatformAppDto) {
    return this.db.platform_apps.update({ where: { id }, data: dto, select: APP_VIEW });
  }

  /** A new token; the old ones stop working */
  async newAppToken(id: string) {
    const { token, ...hashed } = newToken('app');
    await this.db.access_tokens.updateMany({ where: { platform_app_id: id, revoked_at: null }, data: { revoked_at: new Date() } });
    await this.db.access_tokens.create({ data: { platform_app_id: id, ...hashed } });
    const app = await this.db.platform_apps.findUniqueOrThrow({ where: { id }, select: APP_VIEW });
    return { ...app, token };
  }

  async removeApp(id: string) {
    await this.db.platform_apps.delete({ where: { id } }); // its tokens go with it
    return { ok: true };
  }
}
