import { EventEmitter } from 'node:events';
import Fastify from 'fastify';
import pg from 'pg';
import { expect, it } from 'vitest';
import { measureData, measureFile, projectQueueTrace } from './project-queue-trace.js';

const env = {
  NODE_ENV: 'test',
  ASA_C3000: 'disposable',
  ASA_C3000_PROJECT_PHASES: '1',
  ASA_BLOCKS_RUNTIME_ORIGIN: 'http://127.0.0.1:4612',
  APP_DATABASE_URL: 'postgresql://asalab_app:' + '0'.repeat(32) + '@127.0.0.1:5432/asa_c3000_test',
};

// Actual pg-pool queue and callback handoff with an in-memory wire substitute.
class MemoryClient extends EventEmitter {
  _queryable = true;
  processID = 10;
  connect(cb: () => void) {
    queueMicrotask(cb);
  }
  end(cb: () => void) {
    queueMicrotask(cb);
  }
  query(sql: string, _values?: unknown, cb?: (err: Error | null, result: unknown) => void) {
    const result = { rows: [{ ok: true }] };
    const err = sql === 'failure' ? new Error('expected failure') : null;
    if (cb) return setImmediate(() => cb(err, result));
    if (err) return Promise.reject(err);
    return Promise.resolve(result);
  }
}
function pool() {
  return new pg.Pool({ max: 1, Client: MemoryClient } as unknown as pg.PoolConfig);
}

it('requires explicit tracing, a disposable fixture, and two independent injected pools', async () => {
  const main = pool(),
    analytics = pool();
  for (const off of [
    { NODE_ENV: 'production' },
    { ASA_C3000: '' },
    { ASA_C3000_PROJECT_PHASES: '' },
    { APP_DATABASE_URL: '' },
  ]) {
    expect(projectQueueTrace(main, analytics, 4612, { ...env, ...off })).toBeNull();
  }
  expect(projectQueueTrace(main, main, 4612, env)).toBeNull();
  expect(projectQueueTrace(main, analytics, 4611, env)).toBeNull();
  await Promise.all([main.end(), analytics.end()]);
});

it('separates same-size pools and concurrent routes without consuming or leaking a checkout', async () => {
  const server = Fastify();
  const main = pool(),
    analytics = pool();
  const out: number[][] = [];
  const trace = projectQueueTrace(main, analytics, 4612, env, (rows, dropped) => {
    expect(dropped).toBe(0);
    out.push(...rows);
  })!;
  trace.install(server);
  const connect = main.connect;
  server.get('/api/projects/:id', async () => {
    const lease = await trace.main.connect();
    try {
      await lease.query('SELECT project_context_for_principal($1,$2)', ['sensitive', 'value']);
      await expect(lease.query('failure')).rejects.toThrow('expected failure');
      return measureData('validate', () => ({ document: 'private' }));
    } finally {
      lease.release();
    }
  });
  server.post('/api/projects', async () => {
    await Promise.all([trace.main.query('INSERT mock'), trace.analytics.query('analytics')]);
    await measureFile('capture', async () => Buffer.from('private'));
    return { ok: true };
  });
  server.get('/other', async () => (await trace.main.query('other module')).rows);
  server.post('/other', async () => (await trace.main.query('write other module')).rows);
  try {
    await server.ready();
    const held = await main.connect();
    const concurrent = Promise.all([
      server.inject('/api/projects/abc-123?token=hidden'),
      server.inject({ method: 'POST', url: '/api/projects' }),
      server.inject('/other'),
      server.inject({ method: 'POST', url: '/other' }),
    ]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    const waiting = main.waitingCount;
    held.release();
    expect((await concurrent).map((res) => res.statusCode)).toEqual([200, 200, 200, 200]);
    expect(waiting).toBe(4);
    expect(main.connect).toBe(connect);
    expect(main.waitingCount).toBe(0);
    expect(main.idleCount).toBe(1);
    expect(analytics.idleCount).toBe(1);
  } finally {
    await server.close();
    await Promise.all([main.end(), analytics.end()]);
  }
  const metrics = (route: number) =>
    out
      .filter((r) => r[1] === route)
      .map((r) => r[2])
      .sort((a, b) => a - b);
  expect(metrics(4)).toEqual([0, 1, 2, 3, 3, 13, 17, 18]);
  expect(metrics(3)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 17]);
  expect(out.every((row) => row.length === 4 && row.every(Number.isSafeInteger))).toBe(true);
});
