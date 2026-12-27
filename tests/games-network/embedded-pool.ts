import type { PGlite } from '@electric-sql/pglite';
import type pg from 'pg';
import { applyPlan, planMigrations } from '../../tools/migrate.mjs';
import type { NetworkSql } from './storage-contract';

export async function embeddedPool(db: PGlite) {
  const admin: NetworkSql = {
    query: async (sql, values) =>
      values?.length
        ? db.query(sql, values)
        : { rows: ((await db.exec(sql)).at(-1)?.rows as Record<string, unknown>[]) ?? [] },
  };
  await applyPlan(admin, planMigrations());
  const pool = {
    connect: async () => {
      await admin.query('SET ROLE asalab_app');
      return {
        // PGlite returns the rows of each statement without pg's command
        // tags. Keep all results for the fixed, parameter-free inbox batch.
        query: async (sql: string, values?: unknown[]) => {
          if (values?.length || !sql.endsWith('; COMMIT')) return admin.query(sql, values);
          const statements = sql.split(';');
          return (await db.exec(sql)).map((result, index) => ({
            ...result,
            command: statements[index]?.trim().split(/\s+/)[0],
          }));
        },
        release: () => {
          void admin.query('RESET ROLE');
        },
      };
    },
  } as unknown as pg.Pool;
  return { admin, pool };
}
