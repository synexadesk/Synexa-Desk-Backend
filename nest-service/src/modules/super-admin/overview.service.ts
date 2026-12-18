import { Injectable, NotFoundException } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { env } from '../../config/env';
import { DatabaseService } from '../../database/database.service';
import { RealtimeService } from '../realtime/realtime.service';

const VERSION: string = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')).version;

/** Super Admin → Dashboard and Monitor (instance health, user diagnostics) */
@Injectable()
export class SuperAdminOverviewService {
  constructor(
    private readonly db: DatabaseService,
    private readonly realtime: RealtimeService,
  ) {}

  /** Numbers + new tickets per day for the last 30 days (sa_* functions, migration 005) */
  async dashboard() {
    const [stats] = await this.db.$queryRaw<{ accounts: bigint; users: bigint; inboxes: bigint; tickets: bigint }[]>`SELECT * FROM sa_platform_stats()`;
    const days = await this.db.$queryRaw<{ day: Date; tickets: bigint }[]>`SELECT * FROM sa_tickets_per_day(30)`;
    return {
      accounts: Number(stats.accounts),
      users: Number(stats.users),
      inboxes: Number(stats.inboxes),
      tickets: Number(stats.tickets),
      tickets_per_day: days.map((d) => ({ day: d.day.toISOString().slice(0, 10), tickets: Number(d.tickets) })),
    };
  }

  /** Is everything working? */
  async health() {
    const started = Date.now();
    const [database] = await this.db.$queryRaw<{ version: string }[]>`SELECT version()`;
    const latency = Date.now() - started;
    const migrations = await this.db.schema_migrations.findMany({ orderBy: { name: 'asc' } });
    const webhooks = await this.db.$queryRaw<{ status: string; events: bigint }[]>`SELECT * FROM sa_webhook_health()`;

    return {
      api: { version: VERSION, node: process.version, uptime_seconds: Math.round(process.uptime()), public_url: env.publicUrl },
      database: { ok: true, latency_ms: latency, version: database.version.split(',')[0] },
      migrations: migrations.map((m) => ({ name: m.name, ran_at: m.ran_at })),
      realtime: this.realtime.connections(),
      webhooks_last_24h: Object.fromEntries(webhooks.map((w) => [w.status, Number(w.events)])),
      email_check: env.emailPollSeconds > 0 ? `every ${env.emailPollSeconds} seconds` : 'off',
      background_jobs: null, // no queue yet (BullMQ + Redis comes later)
    };
  }

  /** User diagnostics: can this person log in, which stores, which sessions */
  async diagnostics(email: string) {
    const user = await this.db.users.findUnique({ where: { email } });
    if (!user) throw new NotFoundException('No user with this email');
    const stores = await this.db.$queryRaw`SELECT * FROM sa_user_memberships(${user.id}::uuid)`;
    const sessions = await this.db.user_sessions.findMany({
      where: { user_id: user.id },
      orderBy: { last_active_at: 'desc' },
      take: 20,
      select: { id: true, device: true, ip_address: true, created_at: true, last_active_at: true, expires_at: true, revoked_at: true },
    });
    return {
      user: { id: user.id, name: user.name, email: user.email, is_super_admin: user.is_super_admin, has_password: !!user.password_hash, last_sign_in_at: user.last_sign_in_at },
      stores,
      sessions: sessions.map((s) => ({ ...s, active: !s.revoked_at && s.expires_at > new Date() })),
    };
  }
}
