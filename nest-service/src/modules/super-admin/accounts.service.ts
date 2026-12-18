import { BadRequestException, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { slugFor } from '../../common/slug';
import { DatabaseService } from '../../database/database.service';
import { AddAccountUserDto, CreateAccountDto, UpdateAccountDto } from './super-admin.dto';

const ACCOUNT_VIEW = {
  id: true, account_number: true, name: true, slug: true, status: true, plan: true, features: true,
  support_email: true, language: true, currency: true, timezone: true, created_at: true, deletion_requested_at: true,
} as const;

/**
 * Super Admin → Accounts (one account = one store).
 * The list across all stores comes from sa_accounts() (migration 005). Everything about ONE store
 * runs inside forTenant(thatStore), so the normal store rules still apply.
 */
@Injectable()
export class SuperAdminAccountsService {
  constructor(private readonly db: DatabaseService) {}

  async list(search?: string) {
    const rows = await this.db.$queryRaw<{ members: bigint; inboxes: bigint; tickets: bigint }[]>`
      SELECT * FROM sa_accounts(${search?.trim() || null})`;
    return rows.map((r) => ({ ...r, members: Number(r.members), inboxes: Number(r.inboxes), tickets: Number(r.tickets) }));
  }

  get(id: string) {
    return this.db.forTenant(id, async (tx) => ({
      ...(await tx.tenants.findUniqueOrThrow({ where: { id }, select: ACCOUNT_VIEW })),
      counts: {
        inboxes: await tx.inboxes.count(),
        tickets: await tx.tickets.count(),
        contacts: await tx.contacts.count(),
      },
      status_history: (
        await tx.account_status_history.findMany({
          orderBy: { created_at: 'desc' },
          take: 20,
          include: { users: { select: { name: true } } },
        })
      ).map((h) => ({ id: h.id, from_status: h.from_status, to_status: h.to_status, reason: h.reason, created_at: h.created_at, by: h.users?.name ?? null })),
      members: await tx.tenant_members.findMany({
        select: { id: true, role: true, created_at: true, users: { select: { id: true, name: true, email: true } } },
        orderBy: { created_at: 'asc' },
      }),
    }));
  }

  create(dto: CreateAccountDto) {
    // A new store: its id must be set before saving, so the store rules allow the insert
    const id = randomUUID();
    return this.db.forTenant(id, (tx) =>
      tx.tenants.create({ data: { id, name: dto.name, slug: slugFor(dto.name), plan: dto.plan }, select: ACCOUNT_VIEW }),
    );
  }

  update(id: string, dto: UpdateAccountDto, changedBy?: string) {
    const { reason, ...changes } = dto;
    return this.db.forTenant(id, async (tx) => {
      // Every status change is written down: who, when and why
      if (dto.status) {
        const before = await tx.tenants.findUniqueOrThrow({ where: { id }, select: { status: true } });
        if (before.status !== dto.status) {
          await tx.account_status_history.create({
            data: { tenant_id: id, from_status: before.status, to_status: dto.status, reason, changed_by: changedBy },
          });
        }
      }
      return tx.tenants.update({
        where: { id },
        data: {
          ...changes,
          // "Delete" marks the account; the data stays until it is really removed (like Chatwoot)
          deletion_requested_at: dto.status === 'deletion_requested' ? new Date() : dto.status ? null : undefined,
        },
        select: ACCOUNT_VIEW,
      });
    });
  }

  /** Add a person to the account. Someone new gets a login without a password (they set it from the invite). */
  async addUser(id: string, dto: AddAccountUserDto) {
    let user = await this.db.users.findUnique({ where: { email: dto.email } });
    if (!user) {
      if (!dto.name) throw new BadRequestException('This person has no login yet: add their name too');
      user = await this.db.users.create({ data: { email: dto.email, name: dto.name } });
    }
    const userId = user.id;
    return this.db.forTenant(id, (tx) =>
      tx.tenant_members.create({
        data: { tenant_id: id, user_id: userId, role: dto.role ?? 'agent', invitation_accepted_at: new Date() },
        select: { id: true, role: true, users: { select: { id: true, name: true, email: true } } },
      }),
    );
  }

  async removeUser(id: string, memberId: string) {
    await this.db.forTenant(id, (tx) => tx.tenant_members.delete({ where: { id: memberId } }));
    return { ok: true };
  }
}
