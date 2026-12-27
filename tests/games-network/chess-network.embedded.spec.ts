import { latencyProbe } from './latency-probe';
import { beforeAll, afterAll, describe } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import type pg from 'pg';
import { embeddedPool } from './embedded-pool';
import { chessNetworkStorageContract, type NetworkSql } from './storage-contract';
describe('Chess network migrated SQL — disposable embedded PostgreSQL', () => {
  let db: PGlite;
  let admin: NetworkSql;
  let pool: pg.Pool;
  beforeAll(async () => {
    db = new PGlite();
    ({ admin, pool } = await embeddedPool(db));
  }, 60_000);
  afterAll(async () => {
    await db?.close();
  });
  const fixture = chessNetworkStorageContract(() => ({ admin, pool }));
  if (process.env['ASA_GAME_PROBE'] === '1') latencyProbe(fixture, () => pool, false);
});
