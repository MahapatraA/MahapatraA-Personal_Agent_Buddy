import { resolve } from 'node:path';
import { Client } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { parseDatabaseUrl, validateProductionDatabaseUrl } from '../config/database-url';

async function main() {
  const url = parseDatabaseUrl(process.env.DATABASE_URL);
  if (!url) throw new Error('DATABASE_URL required.');
  const mode = process.env.NODE_ENV ?? 'production';
  if (!['development', 'test', 'production'].includes(mode)) throw new Error('Invalid NODE_ENV.');
  if (mode === 'production') validateProductionDatabaseUrl(url, process.env);
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 5000, statement_timeout: 120000, lock_timeout: 30000 });
  // Dedicated connection; the session lock covers journal inspection and migration.
  client.on('error', () => { process.exitCode = 1; });
  await client.connect();
  try {
    await client.query('select pg_advisory_lock($1)', [487022]);
    await migrate(drizzle(client), { migrationsFolder: resolve(__dirname, '../../drizzle') });
    console.log('Database migrations applied.');
  } finally {
    await client.end(); // releases advisory lock even on failure
  }
}
void main().catch(() => { console.error('Database migration failed.'); process.exitCode = 1; });
