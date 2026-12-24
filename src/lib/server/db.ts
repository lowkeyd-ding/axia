import { databaseOptions } from './databaseConfig.mjs';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';

const globalForDb = globalThis as unknown as { axiaPool?: Pool };

function createPool() {
  return new Pool({
    ...databaseOptions(),
    max: Number(process.env.DATABASE_POOL_MAX || 3),
    idleTimeoutMillis: 30_000,
  });
}

export function getPool() {
  if (!globalForDb.axiaPool) globalForDb.axiaPool = createPool();
  return globalForDb.axiaPool;
}

export async function query<T extends QueryResultRow>(text: string, values: unknown[] = []) {
  return getPool().query<T>(text, values);
}

export async function withTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
