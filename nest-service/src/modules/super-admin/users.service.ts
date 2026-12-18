import { BadRequestException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { pageArgs, pageResult } from '../../common/pagination';
import { hashPassword } from '../../common/security';
import { makeSignedState, readSignedState } from '../../common/signed-state';
import { env } from '../../config/env';
import { DatabaseService } from '../../database/database.service';
import { AuthService } from '../auth/auth.service';
import { MailService } from '../mail/mail.service';
import { testEmail } from '../mail/templates';
import { CreateUserDto, UpdateUserDto, UserListQuery } from './super-admin.dto';

// What a super admin sees of a user (never the password hash)
const USER_VIEW = {
  id: true, name: true, display_name: true, email: true, avatar_url: true, is_super_admin: true,
  last_sign_in_at: true, created_at: true, password_hash: true,
} as const;

type UserRow = Prisma.usersGetPayload<{ select: typeof USER_VIEW }>;
const toUser = ({ password_hash, ...user }: UserRow) => ({ ...user, has_password: !!password_hash });

// Links that were already used (kept while the API runs; a link also expires after 15 minutes)
const usedLinks = new Set<string>();

/** Super Admin → Users: everyone who can log in, in any store */
@Injectable()
export class SuperAdminUsersService {
  constructor(
    private readonly db: DatabaseService,
    private readonly auth: AuthService,
    private readonly mail: MailService,
  ) {}

  async list(q: UserListQuery) {
    const where: Prisma.usersWhereInput = q.search
      ? { OR: [{ name: { contains: q.search, mode: 'insensitive' } }, { email: { contains: q.search, mode: 'insensitive' } }] }
      : {};
    const [total, rows] = await Promise.all([
      this.db.users.count({ where }),
      this.db.users.findMany({ where, select: USER_VIEW, orderBy: { created_at: 'desc' }, ...pageArgs(q) }),
    ]);
    return pageResult(rows.map(toUser), total, q);
  }

  /** One user: details, their stores (sa_user_memberships, migration 005) and how many active sessions */
  async get(id: string) {
    const user = await this.db.users.findUniqueOrThrow({ where: { id }, select: USER_VIEW });
    const stores = await this.db.$queryRaw`SELECT * FROM sa_user_memberships(${id}::uuid)`;
    const activeSessions = await this.db.user_sessions.count({ where: { user_id: id, revoked_at: null, expires_at: { gt: new Date() } } });
    return { ...toUser(user), stores, active_sessions: activeSessions };
  }

  async create(dto: CreateUserDto) {
    const user = await this.db.users.create({
      data: {
        name: dto.name,
        email: dto.email,
        is_super_admin: dto.is_super_admin ?? false,
        password_hash: dto.password ? hashPassword(dto.password) : null,
      },
      select: USER_VIEW,
    });
    return toUser(user);
  }

  async update(id: string, dto: UpdateUserDto, me: string) {
    if (id === me && dto.is_super_admin === false) throw new BadRequestException("You can't take away your own super admin access");
    const { password, ...fields } = dto;
    const user = await this.db.users.update({
      where: { id },
      data: { ...fields, ...(password ? { password_hash: hashPassword(password) } : {}) },
      select: USER_VIEW,
    });
    return toUser(user);
  }

  async remove(id: string, me: string) {
    if (id === me) throw new BadRequestException("You can't delete yourself");
    await this.db.users.delete({ where: { id } });
    return { ok: true };
  }

  /** "Log in as": a new session for that user (like Chatwoot's impersonate). The browser keeps the super admin's own session. */
  async impersonate(id: string, device?: string, ip?: string) {
    const user = await this.db.users.findUniqueOrThrow({ where: { id } });
    return this.auth.startSession(user, `Super Admin: ${device ?? ''}`, ip);
  }

  /** Logs the user out everywhere */
  async revokeSessions(id: string) {
    const { count } = await this.db.user_sessions.updateMany({ where: { user_id: id, revoked_at: null }, data: { revoked_at: new Date() } });
    return { revoked: count };
  }

  /** Removes the profile picture */
  async removeAvatar(id: string) {
    const user = await this.db.users.update({ where: { id }, data: { avatar_url: null }, select: USER_VIEW });
    return toUser(user);
  }

  /** Sends a test email to the person, to check the SMTP settings */
  async sendTestEmail(id: string, senderId: string) {
    const user = await this.db.users.findUniqueOrThrow({ where: { id }, select: { email: true } });
    const sender = await this.db.users.findUniqueOrThrow({ where: { id: senderId }, select: { name: true } });
    await this.mail.send(testEmail(user.email, { sentBy: sender.name }));
    return { sent_to: user.email };
  }

  /**
   * A link to open the app as this person, from another browser. It works for 15 minutes and only once.
   * (Chatwoot: "impersonation link")
   */
  async impersonationLink(id: string, superAdminId: string) {
    await this.db.users.findUniqueOrThrow({ where: { id }, select: { id: true } });
    const token = makeSignedState('impersonate', { user_id: id, by: superAdminId, nonce: randomUUID() });
    return { url: `${env.appUrl}/impersonate?token=${token}`, expires_in_minutes: 15 };
  }

  /** The page behind that link: trades the token for a login session */
  async redeemLink(token: string, device?: string, ip?: string) {
    const data = readSignedState('impersonate', token);
    if (!data || usedLinks.has(token)) throw new UnauthorizedException('This link is not valid any more');
    usedLinks.add(token);
    const user = await this.db.users.findUniqueOrThrow({ where: { id: data.user_id } });
    return this.auth.startSession(user, `Super Admin link: ${device ?? ''}`, ip);
  }
}
