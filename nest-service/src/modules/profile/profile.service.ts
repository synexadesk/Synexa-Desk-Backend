import { BadRequestException, Injectable } from '@nestjs/common';
import { LoggedInUser, StoreContext } from '../../common/decorators';
import { checkPassword, decryptSecrets, encryptSecrets, hashPassword, randomToken, sha256 } from '../../common/security';
import { checkTotp, newTotpSecret, totpUrl } from '../../common/totp';
import { DatabaseService } from '../../database/database.service';
import { DEFAULT_SETTINGS } from '../notifications/notifications.service';
import { UpdateProfileDto } from './profile.dto';

// What the person sees of themselves (never the password hash or the 2FA secret)
const PROFILE_VIEW = {
  id: true, name: true, display_name: true, email: true, avatar_url: true,
  ui_language: true, font_size: true, send_hotkey: true, signature: true, signature_enabled: true,
  audio_tone: true, audio_events: true, audio_only_when_hidden: true, mfa_enabled: true,
} as const;

/** Profile settings: me, my preferences, my password, my sessions, my notifications, 2FA, my API token */
@Injectable()
export class ProfileService {
  constructor(private readonly db: DatabaseService) {}

  async get(me: LoggedInUser) {
    const profile = await this.db.users.findUniqueOrThrow({ where: { id: me.userId }, select: PROFILE_VIEW });
    const token = await this.db.access_tokens.findFirst({ where: { user_id: me.userId, revoked_at: null }, select: { token_prefix: true, created_at: true } });
    return { ...profile, access_token: token };
  }

  async update(me: LoggedInUser, dto: UpdateProfileDto) {
    const { current_password, ...changes } = dto;
    if (changes.email) {
      const user = await this.db.users.findUniqueOrThrow({ where: { id: me.userId } });
      if (changes.email.toLowerCase() !== user.email.toLowerCase() && !checkPassword(current_password ?? '', user.password_hash)) {
        throw new BadRequestException('Type your current password to change your email');
      }
    }
    const avatar_url = changes.avatar_url === '' ? null : changes.avatar_url; // empty = "Remove photo"
    return this.db.users.update({ where: { id: me.userId }, data: { ...changes, avatar_url }, select: PROFILE_VIEW });
  }

  /** New password; every other session is logged out (this one stays) */
  async changePassword(me: LoggedInUser, current: string, next: string) {
    const user = await this.db.users.findUniqueOrThrow({ where: { id: me.userId } });
    if (!checkPassword(current, user.password_hash)) throw new BadRequestException('Your current password is not right');
    await this.db.users.update({ where: { id: me.userId }, data: { password_hash: hashPassword(next) } });
    await this.endOtherSessions(me);
    return { ok: true };
  }

  // ---------- Sessions ("Active sessions") ----------

  async sessions(me: LoggedInUser) {
    const rows = await this.db.user_sessions.findMany({
      where: { user_id: me.userId, revoked_at: null, expires_at: { gt: new Date() } },
      orderBy: { last_active_at: 'desc' },
      select: { id: true, device: true, ip_address: true, location: true, created_at: true, last_active_at: true },
    });
    return rows.map((s) => ({ ...s, current: s.id === me.sessionId }));
  }

  async endSession(me: LoggedInUser, id: string) {
    await this.db.user_sessions.updateMany({ where: { id, user_id: me.userId, revoked_at: null }, data: { revoked_at: new Date() } });
    return { ok: true };
  }

  async endOtherSessions(me: LoggedInUser) {
    const { count } = await this.db.user_sessions.updateMany({
      where: { user_id: me.userId, revoked_at: null, NOT: { id: me.sessionId || undefined } },
      data: { revoked_at: new Date() },
    });
    return { ended: count };
  }

  // ---------- Notification settings (per store) ----------

  async notificationSettings(store: StoreContext) {
    const saved = await this.db.forTenant(store.tenantId, (tx) => tx.member_notification_settings.findMany({ where: { member_id: store.memberId } }));
    return Object.fromEntries(
      Object.entries(DEFAULT_SETTINGS).map(([event, fallback]) => {
        const row = saved.find((s) => s.event === event);
        return [event, row ? { email: row.email, push: row.push } : fallback];
      }),
    );
  }

  async saveNotificationSettings(store: StoreContext, settings: Record<string, { email: boolean; push: boolean }>) {
    await this.db.forTenant(store.tenantId, async (tx) => {
      for (const [event, value] of Object.entries(settings)) {
        if (!DEFAULT_SETTINGS[event]) throw new BadRequestException(`Unknown notification: ${event}`);
        const data = { email: !!value.email, push: !!value.push };
        await tx.member_notification_settings.upsert({
          where: { member_id_event: { member_id: store.memberId, event } },
          create: { tenant_id: store.tenantId, member_id: store.memberId, event, ...data },
          update: data,
        });
      }
    });
    return this.notificationSettings(store);
  }

  // ---------- Two-factor (authenticator app) ----------

  /** Step 1: a new secret to type into the app. 2FA is NOT on yet (step 2 checks one code first). */
  async startMfa(me: LoggedInUser) {
    const user = await this.db.users.findUniqueOrThrow({ where: { id: me.userId } });
    if (user.mfa_enabled) throw new BadRequestException('Two-factor is already on');
    const secret = newTotpSecret();
    await this.db.users.update({ where: { id: me.userId }, data: { mfa_secret_encrypted: encryptSecrets({ secret }) } });
    return { secret, otpauth_url: totpUrl(secret, user.email) };
  }

  /** Step 2: a code from the app proves it works → 2FA is on */
  async enableMfa(me: LoggedInUser, code: string) {
    const user = await this.db.users.findUniqueOrThrow({ where: { id: me.userId } });
    const { secret } = decryptSecrets<{ secret?: string }>(user.mfa_secret_encrypted);
    if (!secret) throw new BadRequestException('Start the setup first');
    if (!checkTotp(secret, code)) throw new BadRequestException('That code is not right. Check the time on your phone and try again.');
    await this.db.users.update({ where: { id: me.userId }, data: { mfa_enabled: true } });
    return { mfa_enabled: true };
  }

  async disableMfa(me: LoggedInUser, password: string) {
    const user = await this.db.users.findUniqueOrThrow({ where: { id: me.userId } });
    if (!checkPassword(password, user.password_hash)) throw new BadRequestException('Your password is not right');
    await this.db.users.update({ where: { id: me.userId }, data: { mfa_enabled: false, mfa_secret_encrypted: null } });
    return { mfa_enabled: false };
  }

  // ---------- Personal API token ----------

  /** A new token for the API (header: Authorization: Bearer omd_usr_…). Shown once; the old one stops working. */
  async newAccessToken(me: LoggedInUser) {
    const token = `omd_usr_${randomToken().slice(0, 40)}`;
    await this.db.access_tokens.updateMany({ where: { user_id: me.userId, revoked_at: null }, data: { revoked_at: new Date() } });
    await this.db.access_tokens.create({ data: { user_id: me.userId, token_hash: sha256(token), token_prefix: token.slice(0, 12) } });
    return { token, token_prefix: token.slice(0, 12) };
  }
}
