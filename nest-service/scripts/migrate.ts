/**
 * Runs the SQL files in ../database, in name order, each one only once.
 *
 *   npm run db:migrate   → database/migrations/*.sql   (tables, roles, rules)
 *   npm run db:seed      → database/seeds/*.sql        (demo data, development only)
 *
 * Which files already ran is saved in the table schema_migrations.
 * Uses DIRECT_URL (the admin connection) from .env.
 */
import 'dotenv/config';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

const folder = process.argv[2] === 'seed' ? 'seeds' : 'migrations';
const dir = join(__dirname, '..', '..', 'database', folder);

// 002 creates the API's database user; its password comes from .env (never written in the SQL file)
const fillIn = (sql: string) => sql.replaceAll(":'app_password'", `'${(process.env.APP_DB_PASSWORD ?? '').replaceAll("'", "''")}'`);

async function main() {
  const db = new Client({ connectionString: process.env.DIRECT_URL, ssl: { rejectUnauthorized: false } });
  await db.connect();
  await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, ran_at timestamptz NOT NULL DEFAULT now())`);
  const done = new Set((await db.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));

  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    const name = `${folder}/${file}`;
    if (done.has(name)) {
      console.log(`  skip  ${name} (already ran)`);
      continue;
    }
    if (name.includes('002') && !process.env.APP_DB_PASSWORD) throw new Error('Set APP_DB_PASSWORD in .env first');
    console.log(`  run   ${name}`);
    try {
      await db.query('BEGIN');
      await db.query(fillIn(readFileSync(join(dir, file), 'utf8')));
      await db.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
      await db.query('COMMIT');
    } catch (error) {
      await db.query('ROLLBACK');
      throw new Error(`${name} failed, nothing from it was saved: ${(error as Error).message}`);
    }
  }
  await db.end();
  console.log('Done.');
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
