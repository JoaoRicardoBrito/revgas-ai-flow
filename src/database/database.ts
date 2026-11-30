import { PGlite } from '@electric-sql/pglite';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator';
import { resolve } from 'node:path';
import { Logger } from '@nestjs/common';
import pg from 'pg';
import * as schema from './schema.js';

const logger = new Logger('Database');

export type Schema = typeof schema;
/** Drizzle sobre Postgres, seja `pg` (Supabase) ou PGlite (testes e dev). */
export type Database = PgDatabase<PgQueryResultHKT, Schema>;

export interface DatabaseConnection {
  db: Database;
  kind: 'postgres' | 'pglite';
  close(): Promise<void>;
}

/** Pasta das migrations geradas pelo drizzle-kit. */
export const MIGRATIONS_FOLDER = resolve(process.cwd(), 'drizzle');

/**
 * Com `url`, conecta no Postgres (Supabase). As migrations rodam à parte, com
 * `npm run db:migrate`, para a subida nunca alterar o banco real sozinha.
 *
 * Sem `url`, cria um PGlite em memória já migrado: dados somem ao reiniciar.
 *
 * O logger do Drizzle fica desligado: os parâmetros das queries têm
 * telefone, endereço e texto das mensagens.
 */
export async function connectDatabase(
  url?: string,
): Promise<DatabaseConnection> {
  if (url) {
    const pool = new pg.Pool({
      connectionString: url,
      max: 5,
      // O Supabase derruba conexões paradas; fechamos antes e mantemos vivas.
      idleTimeoutMillis: 30_000,
      keepAlive: true,
    });
    // Conexão ociosa que cai (ECONNRESET) emite 'error' no pool. Sem este
    // ouvinte, o Node derruba o processo inteiro. O pool descarta a conexão
    // morta e a próxima consulta abre outra.
    pool.on('error', (error: Error & { code?: string }) => {
      logger.warn(
        `Conexão ociosa com o Postgres caiu (${error.code ?? error.name}); o pool abre outra`,
      );
    });
    return {
      db: drizzlePg(pool, { schema, logger: false }),
      kind: 'postgres',
      close: () => pool.end(),
    };
  }

  const client = new PGlite();
  const db = drizzlePglite(client, { schema, logger: false });
  await migratePglite(db, { migrationsFolder: MIGRATIONS_FOLDER });
  return { db, kind: 'pglite', close: () => client.close() };
}
