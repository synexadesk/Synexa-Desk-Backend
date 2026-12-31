import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { tooMany } from '../../common/rate-limit';
import { hashPassword, randomToken, sha256 } from '../../common/security';
import { env } from '../../config/env';
import { DatabaseService } from '../../database/database.service';
import { OutboundService } from '../channels/outbound.service';
import { Email, MailService } from '../mail/mail.service';
import { addedToStoreEmail, inviteEmail, resetPasswordEmail } from '../mail/templates';
import { AuthService } from './auth.service';

const INVITE_DAYS = 7;
const RESET_MINUTES = 60;

/**
 * The emails with a one-time link:
 *   invite          → /auth/accept-invite?token=…   (set a password, join the store)
 *   password_reset  → /auth/reset-password?token=…  (choose a new password)
 * Only the token's hash is saved (user_tokens, migration 006). A link works once, and only until it expires.
 */
@Injectable()
export class EmailLinksService {
  private readonly log = new Logger('EmailLinks');

  constructor(
    private readonly db: DatabaseService,
    private readonly mail: MailService,
    private readonly auth: AuthService,
    private readonly outbound: OutboundService,
  ) {}

  // ---------- Invite ----------

  /** Called after an administrator adds someone to a store (Settings → Agents → Invite) */
  async sendInvite(d: { userId: string; tenantId: string; inviterName: string }) {
    const user = await this.db.users.findUniqueOrThrow({ where: { id: d.userId } });
    const store = await this.db.forTenant(d.tenantId, (tx) => tx.tenants.findUniqueOrThrow({ where: { id: d.tenantId }, select: { name: true } }));

    // They already have a password: a short "you were added" email is enough
    if (user.password_hash) {
      await this.deliver(d.tenantId, addedToStoreEmail(user.email, { storeName: store.name, inviterName: d.inviterName, link: `${env.appUrl}/auth` }));
      return;
    }
    const token = await this.createLink(user.id, 'invite', INVITE_DAYS * 24 * 60, d.tenantId);
    const link = `${env.appUrl}/auth/accept-invite?token=${token}`;
    await this.deliver(d.tenantId, inviteEmail(user.email, { storeName: store.name, inviterName: d.inviterName, link }));
  }

  /** What the "accept invite" page shows before the person sets a password */
  async inviteInfo(token: string) {
    const link = await this.findLink(token, 'invite');
    const user = await this.db.users.findUniqueOrThrow({ where: { id: link.user_id } });
    const store = await this.db.forTenant(link.tenant_id!, (tx) => tx.tenants.findUniqueOrThrow({ where: { id: link.tenant_id! }, select: { name: true } }));
    return { email: user.email, name: user.name, store_name: store.name, has_password: !!user.password_hash };
  }

  /** Sets the password (if needed), marks the invite accepted, and logs them in */
  async acceptInvite(token: string, password?: string, name?: string, device?: string, ip?: string) {
    const link = await this.findLink(token, 'invite');
    const user = await this.db.users.findUniqueOrThrow({ where: { id: link.user_id } });
    if (!user.password_hash && !password) throw new BadRequestException('Choose a password');

    const updated = await this.db.users.update({
      where: { id: user.id },
      data: { ...(password ? { password_hash: hashPassword(password) } : {}), ...(name ? { name } : {}) },
    });
    await this.db.forTenant(link.tenant_id!, (tx) =>
      tx.tenant_members.updateMany({ where: { user_id: user.id, invitation_accepted_at: null }, data: { invitation_accepted_at: new Date() } }),
    );
    await this.markUsed(link.id);
    return this.auth.startSession(updated, device, ip);
  }

  // ---------- Password reset ----------

  /** Always answers the same way, so nobody can find out which emails have an account */
  async forgotPassword(email: string, ip?: string) {
    if (tooMany(`forgot:${email}`, 3, 3600) || tooMany(`forgot-ip:${ip}`, 10, 3600)) return { ok: true };
    const user = await this.db.users.findUnique({ where: { email } });
    if (user) {
      const token = await this.createLink(user.id, 'password_reset', RESET_MINUTES);
      await this.mail.send(resetPasswordEmail(user.email, { link: `${env.appUrl}/auth/reset-password?token=${token}` }));
    }
    return { ok: true };
  }

  /** New password; every open session is closed (whoever knew the old password is logged out) */
  async resetPassword(token: string, password: string) {
    const link = await this.findLink(token, 'password_reset');
    await this.db.users.update({ where: { id: link.user_id }, data: { password_hash: hashPassword(password) } });
    await this.db.user_sessions.updateMany({ where: { user_id: link.user_id, revoked_at: null }, data: { revoked_at: new Date() } });
    await this.markUsed(link.id);
    return { ok: true };
  }

  // ---------- helpers ----------

  /** The store's own email inbox (its SMTP) sends it, under the name "Synexa Desk"; no inbox with SMTP, or it fails: the platform sends it */
  private async deliver(tenantId: string, email: Email) {
    if (env.inviteViaStoreSmtp) {
      try {
        if (await this.outbound.sendStoreEmail(tenantId, email, 'Synexa Desk')) return;
      } catch (e) {
        this.log.warn(`The store's SMTP could not send to ${email.to}, sending from the platform instead: ${e instanceof Error ? e.message : e}`);
      }
    }
    await this.mail.send(email);
  }

  private async createLink(userId: string, purpose: 'invite' | 'password_reset', minutes: number, tenantId?: string) {
    // Older links of the same kind stop working
    await this.db.user_tokens.updateMany({ where: { user_id: userId, purpose, used_at: null }, data: { used_at: new Date() } });
    const token = randomToken();
    await this.db.user_tokens.create({
      data: { user_id: userId, purpose, tenant_id: tenantId, token_hash: sha256(token), expires_at: new Date(Date.now() + minutes * 60_000) },
    });
    return token;
  }

  private async findLink(token: string, purpose: 'invite' | 'password_reset') {
    const link = await this.db.user_tokens.findUnique({ where: { token_hash: sha256(token) } });
    if (!link || link.purpose !== purpose || link.used_at || link.expires_at < new Date()) {
      throw new BadRequestException('This link is not valid any more. Ask for a new one.');
    }
    return link;
  }

  private markUsed(id: string) {
    return this.db.user_tokens.update({ where: { id }, data: { used_at: new Date() } });
  }
}
