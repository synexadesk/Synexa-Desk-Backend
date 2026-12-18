import { ConflictException, ForbiddenException, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import { env } from '../../config/env';
import { DatabaseService } from '../../database/database.service';
import { checkPassword, decryptSecrets, hashPassword, randomToken, sha256 } from '../../common/security';
import { checkTotp } from '../../common/totp';
import { slugFor } from '../../common/slug';
import { MailService } from '../mail/mail.service';
import { welcomeEmail } from '../mail/templates';
import { LoginDto, SignupDto } from './auth.dto';

/**
 * Login works with two tokens:
 *   access_token  — short (15 min), sent with every request:  Authorization: Bearer <access_token>
 *   refresh_token — long (30 days), only used to get a new access_token when it runs out
 * Each login is one row in user_sessions (that is what "Active sessions" and logout use).
 */
@Injectable()
export class AuthService {
  private readonly log = new Logger('Auth');

  constructor(
    private readonly db: DatabaseService,
    private readonly jwt: JwtService,
    private readonly mail: MailService,
  ) {}

  /**
   * Sign-up: a new store with this person as its administrator.
   * Super Admin → Settings → General → "Allow new accounts to sign up" can turn it off.
   */
  async signup(dto: SignupDto, device?: string, ip?: string) {
    const setting = await this.db.platform_settings.findUnique({ where: { key: 'ENABLE_ACCOUNT_SIGNUP' } });
    if (setting?.value === false) throw new ForbiddenException('Sign-up is turned off. Ask an administrator for an invite.');
    if (await this.db.users.findUnique({ where: { email: dto.email } })) {
      throw new ConflictException('This email already has an account. Log in instead.');
    }

    const user = await this.db.users.create({ data: { name: dto.name, email: dto.email, password_hash: hashPassword(dto.password) } });
    const tenantId = randomUUID(); // the new store's id is set first, so the store rules allow saving it
    await this.db.forTenant(tenantId, async (tx) => {
      await tx.tenants.create({ data: { id: tenantId, name: dto.store_name, slug: slugFor(dto.store_name), support_email: dto.email } });
      await tx.tenant_members.create({ data: { tenant_id: tenantId, user_id: user.id, role: 'administrator', invitation_accepted_at: new Date() } });
    });

    // A failed welcome email must not stop the sign-up
    await this.mail.send(welcomeEmail(user.email, { name: user.name, storeName: dto.store_name, link: `${env.appUrl}/tickets` })).catch((e) => this.log.warn(`Welcome email: ${e}`));
    return this.startSession(user, device, ip);
  }

  async login(dto: LoginDto, device?: string, ip?: string) {
    const user = await this.db.users.findUnique({ where: { email: dto.email } });
    if (!user || !checkPassword(dto.password, user.password_hash)) {
      throw new UnauthorizedException('Wrong email or password');
    }

    // Two-factor on: the password was right, now the app's code is needed too
    if (user.mfa_enabled) {
      if (!dto.code) return { mfa_required: true as const };
      const { secret } = decryptSecrets<{ secret?: string }>(user.mfa_secret_encrypted);
      if (!secret || !checkTotp(secret, dto.code)) throw new UnauthorizedException('That code is not right');
    }
    return this.startSession(user, device, ip);
  }

  /** A new session for this user (login, and Super Admin → "Log in as") */
  async startSession(
    user: { id: string; email: string; name: string; display_name: string | null; avatar_url: string | null; is_super_admin: boolean },
    device?: string,
    ip?: string,
  ) {
    const sessionId = randomUUID();
    const tokens = await this.makeTokens(user.id, sessionId);
    await this.db.user_sessions.create({
      data: {
        id: sessionId,
        user_id: user.id,
        access_token_hash: sha256(tokens.access_token),
        refresh_token_hash: sha256(tokens.refresh_token),
        device: device?.slice(0, 200),
        ip_address: ip,
        expires_at: new Date(Date.now() + env.refreshTokenDays * 86_400_000),
      },
    });
    await this.db.users.update({ where: { id: user.id }, data: { last_sign_in_at: new Date() } });

    return { ...tokens, user: this.publicUser(user), stores: await this.stores(user.id) };
  }

  // A new access token (and a new refresh token — the old one stops working)
  async refresh(refreshToken: string) {
    const session = await this.db.user_sessions.findUnique({ where: { refresh_token_hash: sha256(refreshToken) } });
    if (!session || session.revoked_at || session.expires_at < new Date()) {
      throw new UnauthorizedException('Please log in again');
    }
    const tokens = await this.makeTokens(session.user_id, session.id);
    await this.db.user_sessions.update({
      where: { id: session.id },
      data: { access_token_hash: sha256(tokens.access_token), refresh_token_hash: sha256(tokens.refresh_token), last_active_at: new Date() },
    });
    return tokens;
  }

  async logout(sessionId: string) {
    await this.db.user_sessions.update({ where: { id: sessionId }, data: { revoked_at: new Date() } });
    return { ok: true };
  }

  async me(userId: string) {
    const user = await this.db.users.findUniqueOrThrow({ where: { id: userId } });
    return { user: this.publicUser(user), stores: await this.stores(userId) };
  }

  // Stores this person can open (my_tenants is defined in migration 002)
  private stores(userId: string) {
    return this.db.$queryRaw<{ tenant_id: string; tenant_name: string; member_id: string; role: string }[]>`
      SELECT * FROM my_tenants(${userId}::uuid)`;
  }

  private async makeTokens(userId: string, sessionId: string) {
    const access_token = await this.jwt.signAsync({ sub: userId, sid: sessionId, jti: randomUUID() });
    return { access_token, refresh_token: randomToken(), expires_in: env.accessTokenMinutes * 60 };
  }

  // Never send password hashes or secrets to the browser
  private publicUser(user: { id: string; email: string; name: string; display_name: string | null; avatar_url: string | null; is_super_admin: boolean }) {
    const { id, email, name, display_name, avatar_url, is_super_admin } = user;
    return { id, email, name, display_name, avatar_url, is_super_admin };
  }
}
