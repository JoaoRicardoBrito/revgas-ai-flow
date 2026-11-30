import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { connectDatabase } from './database.js';

describe('connectDatabase (Postgres)', () => {
  it('conexão ociosa que cai não derruba o processo', async () => {
    // Não conecta de fato: o pool só abre conexão na primeira consulta.
    const connection = await connectDatabase(
      'postgres://ninguem:senha@127.0.0.1:1/nada',
    );
    const pool: unknown = Reflect.get(connection.db, '$client');
    if (!(pool instanceof EventEmitter)) throw new Error('pool não exposto');
    const reset = Object.assign(new Error('read ECONNRESET'), {
      code: 'ECONNRESET',
    });

    // Sem ouvinte, `emit('error')` lança (e no servidor derruba o Node).
    expect(() => pool.emit('error', reset)).not.toThrow();
    await connection.close();
  });
});
