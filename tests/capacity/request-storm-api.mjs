// The browser driver and relay must keep accepting connections while Nest and
// the PostgreSQL driver handle a whole class signing in. Both revisions use
// this process, the same loopback HTTP path and their own compiled API.
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import process from 'node:process';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import {
  assertStormEnvironment,
  STORM_ORIGIN,
} from '../../tools/capacity/request-storm-contracts.mjs';

if (!process.send) throw Error('Disposable request-storm child process only');
const fixture = assertStormEnvironment(process.env);
const root = resolve(process.env.ASA_STORM_SOURCE_ROOT || '.');
// The factory and request-scoped WeakMaps must share a CommonJS module cache.
const api = createRequire(resolve(root, 'apps/api/dist/app.factory.js'));
const factory = api('./app.factory.js');
const { Pool } = api('pg');
const connectionString = process.env.APP_TEST_DATABASE_URL;
const runtime = new Pool({ connectionString, ...factory.poolSettings() });
const analytics = new Pool({ connectionString, ...factory.analyticsPoolSettings() });
const app = await factory.createApiApp({
  pool: runtime,
  analyticsPool: analytics,
  webDist: null,
  allowedWebOrigin: STORM_ORIGIN,
  localApiPort: 4611,
  logRequests: false,
});

// The monotonic OS clock is shared with the relay on the same host.
const now = () => Number(process.hrtime.bigint()) / 1e6;
const probes = [];
if (fixture.variant === 'candidate') {
  const { gameDatabase } = api('./game-change.js');
  const starts = new WeakMap();
  app
    .getHttpAdapter()
    .getInstance()
    .addHook('onRequest', async (req) => {
      if (req.headers['x-storm-probe']) starts.set(req, now());
    })
    .addHook('onResponse', async (req, reply) => {
      const tag = req.headers['x-storm-probe'];
      const start = starts.get(req);
      if (start === undefined || typeof tag !== 'string' || !/^[1-9]\d{0,8}$/.test(tag)) return;
      probes.push({
        tag,
        start,
        end: now(),
        inbox: {
          apiMs: Math.round(reply.elapsedTime),
          reads: gameDatabase
            .get(req)
            ?.map(({ times, shared, reusedCheckout, queries, reason, elapsedMs }) => ({
              times,
              shared,
              reusedCheckout,
              queries,
              reason,
              elapsedMs,
            })),
        },
      });
    });
}

await app.listen(4611, '127.0.0.1');
const loop = monitorEventLoopDelay({ resolution: 20 });
let cpu = process.cpuUsage();
process.on('message', (type) => {
  if (type === 'begin') {
    cpu = process.cpuUsage();
    loop.enable();
  } else if (type === 'sample') {
    // Batch measurements off the critical path. No cookies, URLs or seat IDs.
    process.send({
      type,
      sample: {
        probes: probes.splice(0),
        apiPoolWaiting: runtime.waitingCount,
        analyticsPoolWaiting: analytics.waitingCount,
        apiEventLoopP95Ms: loop.percentile(95) / 1e6,
        apiCpu: process.cpuUsage(cpu),
        apiRssBytes: process.memoryUsage().rss,
      },
    });
    loop.reset();
  }
});
async function close() {
  loop.disable();
  await app.close(); // createApiApp owns both pools.
}
if (process.connected) {
  process.once('disconnect', close);
  process.send({ type: 'ready' });
} else await close();
