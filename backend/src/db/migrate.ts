/**
 * Minimal SQL migration runner.
 *
 * Applies db/migrations/NNN_*.sql in filename order, each in its own
 * transaction, and records it in schema_migrations. Runs on backend start
 * (MIGRATE_ON_START, default true) and via `npm run migrate`.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Client } from 'pg';
import { config } from '../config';

export const MIGRATIONS_DIR = resolve(__dirname, '..', '..', '..', 'db', 'migrations');
const FILE_RE = /^(\d{3,})_[\w-]+\.sql$/;

export function listMigrations(dir = MIGRATIONS_DIR): { version: string; file: string }[] {
  return readdirSync(dir)
    .filter((f) => FILE_RE.test(f))
    .sort()
    .map((file) => ({ version: file.replace(/\.sql$/, ''), file: join(dir, file) }));
}

export async function migrate(databaseUrl = config.databaseUrl, dir = MIGRATIONS_DIR): Promise<string[]> {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  const applied: string[] = [];
  try {
    // Serialise concurrent runners (two backends starting at once).
    await client.query('SELECT pg_advisory_lock(727274)');
    await client.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())',
    );
    const done = new Set((await client.query<{ version: string }>('SELECT version FROM schema_migrations')).rows.map((r) => r.version));
    for (const m of listMigrations(dir)) {
      if (done.has(m.version)) continue;
      const sql = readFileSync(m.file, 'utf8');
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [m.version]);
        await client.query('COMMIT');
        applied.push(m.version);
        console.log(`[migrate] applied ${m.version}`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`migration ${m.version} failed: ${(err as Error).message}`);
      }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock(727274)').catch(() => undefined);
    await client.end();
  }
  return applied;
}

if (require.main === module) {
  migrate()
    .then((v) => console.log(v.length ? `[migrate] done (${v.join(', ')})` : '[migrate] up to date'))
    .catch((err) => {
      console.error('[migrate]', err.message);
      process.exit(1);
    });
}
