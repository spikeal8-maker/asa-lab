import type pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { writeFileSync } from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';

type FilePhase = 'capture' | 'head' | 'put' | 'get' | 'commit' | 'resolve';
interface RequestTrace {
  record(metric: string, durationMs: number, at?: number): void;
}
const current = new AsyncLocalStorage<RequestTrace>();

export function measureFile<T>(phase: FilePhase, perform: () => Promise<T>): Promise<T> {
  const request = current.getStore();
  if (!request) return perform();
  const start = performance.now();
  return perform().finally(() => request.record('file.' + phase, performance.now() - start));
}

export function measureData<T>(
  phase: 'validate' | 'replace' | 'preview' | 'analyse',
  perform: () => T,
): T {
  const request = current.getStore();
  if (!request) return perform();
  const start = performance.now();
  try {
    return perform();
  } finally {
    request.record('data.' + phase, performance.now() - start);
  }
}

// Numeric wire format. No URL, SQL, query parameters, identifiers, exceptions or work products.
const paths = [
  ['POST', /^\/api\/class-join\/studentseat$/],
  ['GET', /^\/api\/class-join\/me$/],
  ['POST', /^\/api\/projects$/],
  ['GET', /^\/api\/projects\/[\da-f-]+$/],
  ['POST', /^\/api\/projects\/[\da-f-]+\/blocks\/runtime-session$/],
  ['PUT', /^\/api\/blocks\/runtime\/projects\/[\da-f-]+\/assets\/[\da-f]+\.png$/],
  ['GET', /^\/api\/blocks\/runtime\/projects\/[\da-f-]+\/assets\/[\da-f]+\.png$/],
  ['PUT', /^\/api\/blocks\/runtime\/projects\/[\da-f-]+\/draft$/],
  ['PUT', /^\/api\/projects\/[\da-f-]+\/draft$/],
] as const;
const metrics = [
  'http',
  'main.wait',
  'main.hold',
  'main.sql',
  'analytics.wait',
  'analytics.hold',
  'analytics.sql',
  'file.capture',
  'file.head',
  'file.put',
  'file.get',
  'file.commit',
  'file.resolve',
  'data.validate',
  'data.replace',
  'data.preview',
  'data.analyse',
  'data.serialize',
  'access.sql',
  'lock.observed',
  'loop.delay',
  'probe.sql',
  'probe.error',
  'main.acquireError',
  'analytics.acquireError',
];
type Sample = [number, number, number, number];
type Lease = { request: RequestTrace; lockMs: number };
type ConnectCallback = Parameters<pg.Pool['connect']>[0];

function leasedClient(
  client: pg.PoolClient,
  request: RequestTrace,
  label: string,
  leases: Map<number, Lease>,
) {
  const acquired = performance.now();
  const pid = (client as pg.PoolClient & { processID?: number }).processID;
  let released = false;
  const release = client.release.bind(client);
  return new Proxy(client, {
    get(target, key) {
      if (key === 'release')
        return (err?: Error | boolean) => {
          if (!released) {
            request.record(label + '.hold', performance.now() - acquired);
            released = true;
          }
          release(err);
        };
      if (key === 'query')
        return (...args: unknown[]) => {
          const started = performance.now();
          const lease = { request, lockMs: 0 };
          if (pid && label === 'main') leases.set(pid, lease);
          const access =
            typeof args[0] === 'string' &&
            /(?:\bproject_context_for_principal\(|SELECT p\.id,p\.module_key,p\.status\s+FROM projects p\s+WHERE)/i.test(
              args[0],
            );
          let finished = false;
          const finish = () => {
            if (finished) return;
            finished = true;
            const time = performance.now() - started;
            request.record(label + '.sql', time);
            if (access) request.record('access.sql', time);
            if (lease.lockMs) request.record('lock.observed', Math.min(time, lease.lockMs));
            if (pid && leases.get(pid) === lease) leases.delete(pid);
          };
          const cb = args.at(-1);
          if (typeof cb === 'function')
            args[args.length - 1] = function (this: unknown, ...result: unknown[]) {
              finish();
              return Reflect.apply(cb, this, result);
            };
          try {
            const result: unknown = Reflect.apply(target.query, target, args);
            if (result instanceof Promise) return result.finally(finish);
            return result;
          } catch (error) {
            finish();
            throw error;
          }
        };
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

// Keep real pg-pool scheduling and error listeners. Never patch a shared client
// or a prototype. pool.query itself calls this.connect(callback).
function observed(pool: pg.Pool, label: 'main' | 'analytics', leases: Map<number, Lease>): pg.Pool {
  return new Proxy(pool, {
    get(target, key, receiver) {
      if (key === 'connect')
        return (cb?: ConnectCallback) => {
          const scope = current.getStore();
          if (!scope) return cb ? target.connect(cb) : target.connect();
          // All measures for one checkout belong to its request for a slot.
          const at = Date.now();
          const request: RequestTrace = { record: (name, ms) => scope.record(name, ms, at) };
          const start = performance.now();
          const acquire = (client: pg.PoolClient) => {
            request.record(label + '.wait', performance.now() - start);
            return leasedClient(client, request, label, leases);
          };
          const failure = () => request.record(label + '.acquireError', performance.now() - start);
          if (!cb)
            return target.connect().then(acquire, (error: unknown) => {
              failure();
              throw error;
            });
          return target.connect((error, client, done) =>
            current.run(scope, () => {
              if (error || !client) {
                failure();
                return cb(error, client, done);
              }
              const lease = acquire(client);
              cb(error, lease, lease.release);
            }),
          );
        };
      if (key === 'query') return target.query.bind(receiver);
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export function projectQueueTrace(
  main: pg.Pool | null | undefined,
  analytics: pg.Pool | null | undefined,
  port: number | undefined,
  env: NodeJS.ProcessEnv = process.env,
  publish: (samples: Sample[], dropped: number) => void = (samples, dropped) =>
    writeFileSync('/io/project-phases.json', JSON.stringify({ version: 1, dropped, samples }), {
      flag: 'wx',
      mode: 0o600,
    }),
) {
  if (
    !main ||
    !analytics ||
    analytics === main ||
    port !== 4612 ||
    env['NODE_ENV'] !== 'test' ||
    env['ASA_C3000'] !== 'disposable' ||
    env['ASA_C3000_PROJECT_PHASES'] !== '1' ||
    env['ASA_BLOCKS_RUNTIME_ORIGIN'] !== 'http://127.0.0.1:4612' ||
    !/^postgresql:\/\/asalab_app:[a-f0-9]{32}@127\.0\.0\.1:5432\/asa_c3000_test$/.test(
      env['APP_DATABASE_URL'] ?? '',
    )
  )
    return null;
  const samples: Sample[] = [];
  let dropped = 0;
  const leases = new Map<number, Lease>();
  function record(start: number, route: number, name: string, ms: number) {
    const metric = metrics.indexOf(name);
    if (metric < 0 || !Number.isFinite(ms) || samples.length >= 400000) {
      dropped++;
      return;
    }
    samples.push([start, route, metric, Math.max(0, Math.round(ms * 1000))]);
  }
  // Sample only the disposable database when the analytics connection is free.
  // An observed lock interval is a lower bound. Missed intervals are unknown.
  let probe: Promise<void> | undefined;
  async function locks() {
    const snapshot = new Map(leases);
    const start = performance.now();
    try {
      const result = await analytics!.query<{ pid: number; ms: number }>(
        'SELECT pid, extract(epoch FROM clock_timestamp()-waitstart)::float8*1000 AS ms FROM pg_locks WHERE NOT granted AND waitstart IS NOT NULL AND pid=ANY($1::int[])',
        [[...snapshot.keys()]],
      );
      for (const row of result.rows) {
        const lease = snapshot.get(row.pid);
        if (lease && lease === leases.get(row.pid)) lease.lockMs = Math.max(lease.lockMs, row.ms);
      }
      record(Date.now(), 0, 'probe.sql', performance.now() - start);
    } catch {
      record(Date.now(), 0, 'probe.error', performance.now() - start);
    }
  }
  return {
    main: observed(main, 'main', leases),
    analytics: observed(analytics, 'analytics', leases),
    install(server: FastifyInstance) {
      const requests = new WeakMap<
        object,
        { trace: RequestTrace; started: number; serialize?: number }
      >();
      server.addHook('onRequest', (req, _res, done) => {
        const path = req.url.split('?', 1)[0]!;
        const route = paths.findIndex(([method, re]) => req.method === method && re.test(path)) + 1;
        if (!route) return done();
        const epoch = Date.now();
        const trace: RequestTrace = {
          record: (name, ms, at = epoch) => record(at, route, name, ms),
        };
        requests.set(req, { trace, started: performance.now() });
        current.run(trace, done);
      });
      server.addHook('preSerialization', (req, _res, payload, done) => {
        const state = requests.get(req);
        if (state) state.serialize = performance.now();
        done(null, payload);
      });
      server.addHook('onSend', (req, _res, payload, done) => {
        const state = requests.get(req);
        if (state?.serialize !== undefined)
          state.trace.record('data.serialize', performance.now() - state.serialize);
        done(null, payload);
      });
      server.addHook('onResponse', (req, _res, done) => {
        const state = requests.get(req);
        if (state) state.trace.record('http', performance.now() - state.started);
        done();
      });
      let previous = performance.now();
      const timer = setInterval(() => {
        const now = performance.now();
        record(Date.now(), 0, 'loop.delay', now - previous - 20);
        previous = now;
        if (
          !probe &&
          leases.size &&
          !analytics.waitingCount &&
          (!analytics.totalCount || analytics.idleCount)
        ) {
          probe = locks().finally(() => {
            probe = undefined;
          });
        }
      }, 20).unref();
      server.addHook('onClose', async () => {
        clearInterval(timer);
        await probe;
        publish(samples, dropped);
      });
    },
  };
}
