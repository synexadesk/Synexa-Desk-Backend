import { Global, Injectable, Module } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { DatabaseService } from '../database/database.service';
import { sha256 } from './security';
import { StoreContext } from './decorators';
import { UUID_PATTERN } from './values';

/**
 * The two login checks, used by AuthGuard (HTTP) and by the Socket.io gateway:
 *   1. checkToken(token)          → who is this? (valid token + session still open)
 *   2. findStore(user, storeId)   → does this person work in that store, and with which role?
 */
@Injectable()
export class AccessService {
  constructor(
    private readonly jwt: JwtService,
    private readonly db: DatabaseService,
  ) {}

  /** Returns the user, or null when the token is wrong, expired or the session was closed */
  async checkToken(token: string | undefined) {
    if (!token) return null;
    if (token.startsWith('omd_usr_')) return this.checkPersonalToken(token);
    let payload: { sub: string; sid: string };
    try {
      payload = await this.jwt.verifyAsync(token);
    } catch {
      return null;
    }
    const session = await this.db.user_sessions.findUnique({
      where: { id: payload.sid },
      include: { users: { select: { name: true, is_super_admin: true } } },
    });
    if (!session || session.revoked_at || session.expires_at < new Date()) return null;

    // Remember activity for "Active sessions" (at most once a minute)
    if (Date.now() - session.last_active_at.getTime() > 60_000) {
      await this.db.user_sessions.update({ where: { id: session.id }, data: { last_active_at: new Date() } });
    }
    return { userId: payload.sub, sessionId: payload.sid, name: session.users.name, isSuperAdmin: session.users.is_super_admin };
  }

  // A personal API token (Profile settings → Access token), for scripts: "Authorization: Bearer omd_usr_…"
  private async checkPersonalToken(token: string) {
    const found = await this.db.access_tokens.findUnique({
      where: { token_hash: sha256(token) },
      include: { users: { select: { name: true, is_super_admin: true } } },
    });
    if (!found?.users || found.revoked_at) return null;
    if (!found.last_used_at || Date.now() - found.last_used_at.getTime() > 60_000) {
      await this.db.access_tokens.update({ where: { id: found.id }, data: { last_used_at: new Date() } });
    }
    // No session behind a token; Super Admin pages stay for logged-in people only
    return { userId: found.user_id!, sessionId: '', name: found.users.name, isSuperAdmin: false };
  }

  /** Returns the person's place in the store, or null when they don't work there */
  async findStore(user: { userId: string; name: string }, tenantId: unknown): Promise<StoreContext | null> {
    if (typeof tenantId !== 'string' || !UUID_PATTERN.test(tenantId)) return null;
    // my_tenants() (migration 002) = the active stores this person works in, in one quick query
    // (+ the custom role's permissions, migration 009)
    const [member] = await this.db.$queryRaw<{ member_id: string; role: StoreContext['role']; permissions: string[] | null }[]>`
      SELECT member_id, role, permissions FROM my_tenants(${user.userId}::uuid) WHERE tenant_id = ${tenantId}::uuid`;
    if (!member) return null;
    return { tenantId, memberId: member.member_id, role: member.role, name: user.name, permissions: member.permissions };
  }
}

@Global()
@Module({ providers: [AccessService], exports: [AccessService] })
export class AccessModule {}
