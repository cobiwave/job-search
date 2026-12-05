import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createClient } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { env } from '../config/env.js';
import * as schema from './schema.js';

export function createDb(url = env.DATABASE_URL, authToken = env.DATABASE_AUTH_TOKEN) {
  if (url.startsWith('file:')) {
    mkdirSync(dirname(resolve(url.slice('file:'.length))), { recursive: true });
  }
  const client = createClient({ url, authToken });
  return drizzle(client, { schema });
}

export type Db = ReturnType<typeof createDb>;

/** Aplica las migraciones pendientes de ./drizzle (idempotente). */
export async function migrateDb(db: Db): Promise<void> {
  await migrate(db, { migrationsFolder: resolve(process.cwd(), 'drizzle') });
}
