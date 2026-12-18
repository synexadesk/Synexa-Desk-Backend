import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';

// A database connection inside one transaction (what `forTenant` hands to your code)
export type Tx = Prisma.TransactionClient;

@Injectable()
export class DatabaseService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  async onModuleInit() {
    await this.$connect();

    // Safety check: the API must connect as a normal user (omnidesk_app). An admin user skips
    // Row Level Security, and then one store could see another store's data.
    const [me] = await this.$queryRaw<{ name: string; skips_rls: boolean }[]>`
      SELECT rolname AS name, (rolbypassrls OR rolsuper) AS skips_rls FROM pg_roles WHERE rolname = current_user`;
    if (me.skips_rls) {
      throw new Error(`DATABASE_URL connects as "${me.name}", which skips store isolation. Use omnidesk_app (see .env.example).`);
    }
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }

  /**
   * Runs `work` for ONE store.
   * It opens a transaction and tells Postgres which store this is (app.tenant_id).
   * Row Level Security then only shows and accepts rows of that store,
   * so a query can never see another store's data, even by mistake.
   *
   *   return this.db.forTenant(tenantId, (tx) => tx.labels.findMany());
   */
  forTenant<T>(tenantId: string, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
        return work(tx);
      },
      // Prisma's default is 5 seconds. Saving an incoming message takes ~15 small queries, which is slow
      // when the database is far away (e.g. a laptop in Pakistan → Supabase in Tokyo). Near the database it's milliseconds.
      { maxWait: 10_000, timeout: 30_000 },
    );
  }
}
