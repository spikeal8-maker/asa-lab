import { gameDatabase } from './game-change.js';
import { projectQueueTrace } from './project-queue-trace.js';
import { emitApplicationLog } from './application-log-store.js';
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { observeHttpTerminal, type HttpTerminalOutcome } from './http-observation.js';
import { clientAddressDiagnostics } from './client-address.js';
import { existsSync, readFileSync } from 'node:fs';
import { BlockList, isIP } from 'node:net';
import { join, relative, resolve, sep } from 'node:path';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import type { FastifyInstance } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyCompress from '@fastify/compress';
import fastifyStatic from '@fastify/static';
import pg from 'pg';
import { createRuntimeMetrics } from '@asa-lab/observability';
import type { ActiveContextUseCase } from '@asa-lab/identity';
import { SeatContextUseCase } from './seat-context.js';
import type { BotProviderAuthOptions } from './bot-provider-runtime.js';
import { AppModule } from './app.module.js';
import { ProductAnalyticsService } from './product-analytics.service.js';
import { AnalyticsDeliveryQueue } from './analytics-delivery-queue.js';
import { OwnedPools, SafeNestLogger, boundedClose } from './owned-pool-lifecycle.js';
import {
  runSessionDatabaseScope,
  sessionDatabaseDiagnostics,
} from './session-database-diagnostics.js';
import { noteRequestReceipt } from './request-receipt.js';
import { TOKENS } from './tokens.js';
import { runtimeBuildMetadata } from './build-metadata.js';
import { logSubsystem, safeLogPath } from './log-subsystems.js';
import {
  diagnosticContext,
  requestFailures,
  requestAdmissionDiagnostics,
  requestValidationReasons,
  recordServerFailure,
  ServerDiagnosticsFilter,
} from './server-diagnostics.js';
import {
  isAllowedMutationOrigin,
  resolveAdditionalWebOrigins,
  resolveCanonicalWebOrigin,
  resolveIsolatedTestWebOrigin,
  resolveLocalApiOrigin,
} from './origin-policy.js';
import { createMutationSessionResolver, MutationAbuseProtection } from './abuse-protection.js';
import { requestMutationAdmission } from './mutation-session-proof.js';
import { registerLearningFileTransport } from './learning-file-transport.js';
import { registerKnowledgeMediaTransport } from './knowledge-media.js';
import { registerCadDraftTransport } from './cad-draft-transport.js';
import { registerAiAttachmentTransport } from './ai-attachments/transport.js';
import { assertTrustedProxyConfiguration } from './client-address.js';
import {
  applyBlocksRuntimeCors,
  BlocksRuntimeAddressBudget,
  isBlocksRuntimePath,
  optionalBlocksRuntimeOrigin,
  registerBlocksRuntimeTransport,
} from './blocks-runtime-transport.js';

// Match docker/web/Caddyfile. Only Vite's directly emitted asset paths
// are candidates. Public directories also contain long ordinary names
// such as guest-lab/alikin-business.webp that must always revalidate.
const HASHED_ASSET = /^assets\/[^/]+-[A-Za-z0-9_-]{8}\.[A-Za-z0-9]+$/;

const SECURITY_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "script-src 'self' https://st.max.ru",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    // Lesson attachments use local object URLs for audio, video and the native PDF frame.
    "media-src 'self' blob:",
    // Keep local PDF frames and restrict external video players to their embed paths.
    "frame-src 'self' blob: https://rutube.ru/play/embed/ https://vkvideo.ru/video_ext.php https://www.youtube-nocookie.com/embed/",
    "font-src 'self' data:",
    // Monaco and the browser-side electronics toolchain bootstrap their local
    // module workers from object URLs. These URLs contain bytes created by this
    // page; allowing blob: here does not add an external network destination.
    "connect-src 'self' blob:",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
  ].join('; '),
  'Permissions-Policy': 'camera=(), microphone=(self), geolocation=(), payment=()',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-Permitted-Cross-Domain-Policies': 'none',
} as const;

const LOCAL_WEB_ADDRESSES = new BlockList();
for (const [address, prefix, type] of [
  ['10.0.0.0', 8, 'ipv4'],
  ['100.64.0.0', 10, 'ipv4'],
  ['127.0.0.0', 8, 'ipv4'],
  ['169.254.0.0', 16, 'ipv4'],
  ['172.16.0.0', 12, 'ipv4'],
  ['192.168.0.0', 16, 'ipv4'],
  ['::1', 128, 'ipv6'],
  ['fc00::', 7, 'ipv6'],
  ['fe80::', 10, 'ipv6'],
] as const)
  LOCAL_WEB_ADDRESSES.addSubnet(address, prefix, type);

/** Direct HTTP LAN installs have no TLS listener on their application port.
 * Keep every source restriction; omit only the forced resource upgrade there.
 * Public hostnames keep upgrade-insecure-requests, including behind a proxy.
 * Forwarded headers never decide this exemption or grant authentication rights.
 */
export function contentSecurityPolicyFor(protocol: string, hostname: string): string {
  const address = hostname.replace(/^\[|\]$/g, '');
  const version = isIP(address);
  const local =
    hostname === 'localhost' ||
    (version !== 0 && LOCAL_WEB_ADDRESSES.check(address, version === 4 ? 'ipv4' : 'ipv6'));
  const policy = SECURITY_HEADERS['Content-Security-Policy'];
  return protocol === 'http' && local ? policy : `${policy}; upgrade-insecure-requests`;
}

export function cacheControlFor(fileName: string): string {
  return HASHED_ASSET.test(fileName) ? 'public, max-age=31536000, immutable' : 'no-cache';
}

export function shouldServeSpaDocument(path: string): boolean {
  return (
    path === '/' ||
    path === '/max-login' ||
    path === '/max-login/' ||
    path === '/telegram-login' ||
    path === '/telegram-login/' ||
    path.startsWith('/projects/')
  );
}

/**
 * An API with no request log and no metrics is indistinguishable from a healthy
 * one while it is failing. Logging stays on by default and quiet under the test
 * runner; the line carries technical fields only — no query string, no body, no
 * headers — because identifiers travel in those.
 */
function shouldLogRequests(explicit: boolean | undefined): boolean {
  if (explicit !== undefined) return explicit;
  if (process.env['VITEST'] !== undefined) return false;
  return process.env['ASA_HTTP_LOG'] !== '0';
}

export interface ApiFactoryOptions {
  readonly authProviderOptions?: Pick<BotProviderAuthOptions, 'ingress' | 'publicWebOrigins'>;
  /** Injected pool (tests); otherwise built from APP_DATABASE_URL only. */
  readonly pool?: pg.Pool | null;
  /** Explicit test/embedding dependency; null disables telemetry with no fallback. */
  readonly analyticsPool?: pg.Pool | null;
  /** Independent optional intake; injected compositions default disabled rather than sharing critical pools. */
  readonly acquisitionPool?: pg.Pool | null;
  /** Directory with the built web SPA; defaults to apps/web/dist. */
  readonly webDist?: string | null;
  /** Canonical browser origin allowed to call mutation endpoints. */
  readonly allowedWebOrigin?: string;
  /** Additional explicit HTTPS origins used by the production deployment. */
  readonly additionalAllowedOrigins?: readonly string[];
  /** Actual local API listener port when supplied by the runtime. */
  readonly localApiPort?: number;
  /** One structured line per response. Defaults on, off under the test runner. */
  readonly logRequests?: boolean;
}

function positiveInteger(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (
    !/^[0-9]+$/.test(raw) ||
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > 2_147_483_647
  ) {
    throw new Error(`${name} must be a positive integer, got: ${raw}`);
  }
  return value;
}

/**
 * Ten connections is measured, not guessed: at fifty the same tenant workload
 * ran slower and with a far worse tail, because the contention moves into
 * PostgreSQL. It is configurable so a different deployment can be measured
 * rather than argued about, and the default stays where the evidence is.
 *
 * The timeouts matter more than the size. Without them a single slow statement
 * holds its connection indefinitely and every caller behind it waits with no
 * upper bound, so a slow query becomes an outage instead of a slow response.
 */
export function poolSettings(): pg.PoolConfig {
  return {
    max: positiveInteger('ASA_DB_POOL_MAX', 10),
    connectionTimeoutMillis: positiveInteger('ASA_DB_CONNECTION_TIMEOUT_MS', 5_000),
    idleTimeoutMillis: positiveInteger('ASA_DB_IDLE_TIMEOUT_MS', 30_000),
    statement_timeout: positiveInteger('ASA_DB_STATEMENT_TIMEOUT_MS', 15_000),
    query_timeout: positiveInteger('ASA_DB_QUERY_TIMEOUT_MS', 15_000),
  };
}

export function analyticsPoolSettings(): pg.PoolConfig {
  return {
    max: 1,
    connectionTimeoutMillis: 1000,
    statement_timeout: 2000,
    query_timeout: 3000,
    idleTimeoutMillis: 30000,
    options: '-c lock_timeout=1000',
  };
}

function defaultPool(): pg.Pool | null {
  const url = process.env['APP_DATABASE_URL'];
  return url ? new pg.Pool({ connectionString: url, ...poolSettings() }) : null;
}

function defaultWebOrigin(): string {
  return resolveCanonicalWebOrigin(process.env['ASA_WEB_PORT'], process.env['ASA_WEB_ORIGIN']);
}

/**
 * Build the NestJS (Fastify adapter) application: API + health + built SPA.
 * Mutating browser requests pass an explicit canonical-origin check in
 * addition to the HttpOnly SameSite session cookie.
 */
export async function createApiApp(
  options: ApiFactoryOptions = {},
): Promise<NestFastifyApplication> {
  const owned = new OwnedPools();
  let createdApp: NestFastifyApplication | undefined;
  let metrics: ReturnType<typeof createRuntimeMetrics> | undefined;
  let analytics: ProductAnalyticsService | undefined;
  let acquisition: ProductAnalyticsService | undefined;
  let cleanupPromise: Promise<void> | undefined;
  const cleanup = (): Promise<void> =>
    (cleanupPromise ??= (async () => {
      const errors: unknown[] = [];
      try {
        if (analytics) await boundedClose(() => analytics!.shutdown(), 6000);
      } catch (error) {
        errors.push(error);
      }
      try {
        if (acquisition) await boundedClose(() => acquisition!.shutdown(), 6000);
      } catch (error) {
        errors.push(error);
      }
      try {
        metrics?.stop();
      } catch (error) {
        errors.push(error);
      }
      try {
        await owned.close();
      } catch (error) {
        errors.push(error);
      }
      if (errors.length) throw new AggregateError(errors, 'API resource cleanup failed');
    })());
  try {
    const pool = options.pool !== undefined ? options.pool : defaultPool();
    owned.track(pool, 'main');
    const analyticsPool =
      options.analyticsPool !== undefined
        ? options.analyticsPool
        : options.pool !== undefined
          ? pool
          : process.env['APP_DATABASE_URL']
            ? new pg.Pool({
                connectionString: process.env['APP_DATABASE_URL'],
                ...analyticsPoolSettings(),
              })
            : null;
    owned.track(analyticsPool, 'analytics');
    const acquisitionPool =
      options.acquisitionPool !== undefined
        ? options.acquisitionPool
        : options.pool !== undefined || options.analyticsPool === null
          ? null
          : process.env['APP_DATABASE_URL']
            ? new pg.Pool({
                connectionString: process.env['APP_DATABASE_URL'],
                ...analyticsPoolSettings(),
              })
            : null;
    owned.track(acquisitionPool, 'acquisition');
    if (!pool && acquisitionPool) throw new Error('acquisition_requires_main_database');
    assertTrustedProxyConfiguration();
    if (!pool && analyticsPool) throw new Error('analytics_requires_main_database');
    const logRevision = runtimeBuildMetadata().revision;
    const alertRevision =
      /^[a-f0-9]{7,40}$/i.test(logRevision) || logRevision === 'development'
        ? logRevision
        : 'unknown';
    metrics = createRuntimeMetrics((event) => {
      emitApplicationLog(
        `${JSON.stringify({ time: new Date().toISOString(), revision: alertRevision, ...event })}\n`,
      );
    });
    const trace = projectQueueTrace(options.pool, options.analyticsPool, options.localApiPort);
    analytics = new ProductAnalyticsService(trace?.analytics ?? analyticsPool);
    acquisition = new ProductAnalyticsService(
      acquisitionPool,
      new AnalyticsDeliveryQueue(acquisitionPool !== null, Date.now, (value) => {
        emitApplicationLog(
          `${JSON.stringify({ ...value, pipeline: 'acquisition-observations' })}\n`,
        );
      }),
    );
    const allowedWebOrigin = options.allowedWebOrigin ?? defaultWebOrigin();
    const allowedLocalApiOrigin = resolveLocalApiOrigin(
      options.localApiPort === undefined ? process.env['API_PORT'] : String(options.localApiPort),
    );
    const isolatedTestWebOrigin = resolveIsolatedTestWebOrigin(
      process.env['ASA_ISOLATED_TEST_WEB_ORIGIN'],
      process.env['NODE_ENV'],
      process.env['APP_DATABASE_URL'],
    );
    const additionalAllowedOrigins = [
      ...(options.additionalAllowedOrigins ??
        resolveAdditionalWebOrigins(process.env['ASA_PUBLIC_WEB_ORIGINS'])),
      ...(isolatedTestWebOrigin === null ? [] : [isolatedTestWebOrigin]),
    ];
    const adapter = new FastifyAdapter({ genReqId: () => randomUUID(), logger: false });
    const app = await NestFactory.create<NestFastifyApplication>(
      AppModule.forPool(trace?.main ?? pool, {
        productAnalytics: analytics,
        acquisitionAnalytics: acquisition,
        runtimeMetrics: metrics,
        ...(options.authProviderOptions
          ? { authProviderOptions: options.authProviderOptions }
          : {}),
      }),
      adapter,
      {
        logger: new SafeNestLogger(),
        abortOnError: false,
      },
    );

    createdApp = app;
    const originalClose = app.close.bind(app);
    let appClosePromise: Promise<void> | undefined;
    app.close = () =>
      (appClosePromise ??= (async () => {
        const errors: unknown[] = [];
        try {
          await boundedClose(() => originalClose(), 9000);
        } catch (error) {
          errors.push(error);
        }
        try {
          await cleanup();
        } catch (error) {
          errors.push(error);
        }
        if (errors.length) throw new AggregateError(errors, 'API close failed');
      })());

    // Nest's adapter exposes a differently-parameterised FastifyInstance; one
    // deliberate boundary cast lets the canonical plugin types apply.
    const fastify = app.getHttpAdapter().getInstance() as unknown as FastifyInstance;
    fastify.addHook('onClose', cleanup);
    trace?.install(fastify);
    const blocksRuntimeOrigin = optionalBlocksRuntimeOrigin();
    registerBlocksRuntimeTransport(fastify, blocksRuntimeOrigin);
    registerCadDraftTransport(fastify);
    registerAiAttachmentTransport(fastify);
    registerLearningFileTransport(fastify);
    registerKnowledgeMediaTransport(fastify);
    await fastify.register(fastifyCookie);

    fastify.addHook('onSend', async (request, reply, payload) => {
      for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
        if (!reply.hasHeader(name)) {
          void reply.header(
            name,
            name === 'Content-Security-Policy'
              ? contentSecurityPolicyFor(request.protocol, request.hostname)
              : value,
          );
        }
      }
      return payload;
    });

    // Caddy compresses in front of the API in production, but dev, the browser
    // E2E stack and every local measurement talk to the API directly. Without
    // this they were measuring an uncompressed site that no user would receive,
    // which makes the numbers meaningless in both directions.
    await fastify.register(fastifyCompress, {
      global: true,
      threshold: 1024,
      encodings: ['br', 'gzip', 'deflate'],
    });

    const runtimeMetrics = metrics;
    const logRequests = shouldLogRequests(options.logRequests);
    app.useGlobalFilters(new ServerDiagnosticsFilter(app.getHttpAdapter(), logRevision, pool));
    fastify.addHook('onError', async (request, _reply, error) => {
      if (!requestFailures.has(request))
        recordServerFailure(error, request, error.statusCode ?? 500, logRevision, pool);
    });
    const mutationAbuseProtection = new MutationAbuseProtection(
      createMutationSessionResolver(
        {
          resolve: (token) =>
            app.get<ActiveContextUseCase>(TOKENS.activeContextUseCase).resolve(token),
        },
        {
          resolve: (token) => app.get<SeatContextUseCase>(TOKENS.seatContextUseCase).resolve(token),
          resolveExisting: (token) =>
            app.get<SeatContextUseCase>(TOKENS.seatContextUseCase).resolveExisting(token),
        },
      ),
    );
    const blocksRuntimeAddressBudget = new BlocksRuntimeAddressBudget();

    fastify.addHook('onRequest', (request, _reply, done) => runSessionDatabaseScope(request, done));
    const terminals = new WeakMap<object, (outcome: HttpTerminalOutcome) => boolean>();
    fastify.addHook('onRequest', async (request, reply) => {
      runtimeMetrics.requestStarted();
      const path = (request.raw.url ?? '/').split('?')[0]!;
      const addressResolution = clientAddressDiagnostics(request);
      if (logRequests && path.startsWith('/api/') && path !== '/api/diagnostics/client') {
        try {
          emitApplicationLog(
            `${JSON.stringify({ time: new Date().toISOString(), kind: 'http_request_started', level: 'info', requestId: request.id, revision: logRevision, method: request.method, path: safeLogPath(path), subsystem: logSubsystem('api', path), addressResolution, ...diagnosticContext(request) })}\n`,
          );
        } catch {
          /* Logging failure must not turn a product request into an error. */
        }
      }
      terminals.set(
        request,
        observeHttpTerminal(request, reply, (outcome) => {
          const durationMs = Math.round(reply.elapsedTime);
          runtimeMetrics.requestFinished(
            outcome === 'response' ? reply.statusCode : undefined,
            durationMs,
          );
          if (logRequests) {
            const path = (request.raw.url ?? '/').split('?')[0];
            const sessionDatabase = sessionDatabaseDiagnostics(request);
            const databaseTrouble =
              sessionDatabase &&
              (sessionDatabase.failures > 0 ||
                sessionDatabase.poolAcquireMs >= 250 ||
                sessionDatabase.queryRoundTripMs >= 250);
            emitApplicationLog(
              `${JSON.stringify({
                time: new Date().toISOString(),
                kind: outcome === 'response' ? 'http_response' : 'http_request_ended',
                ...(outcome === 'response'
                  ? {}
                  : {
                      level: 'warn',
                      outcome,
                      delivery: 'disconnected',
                      mutationOutcome: 'unknown',
                    }),
                requestId: request.id,
                revision: logRevision,
                method: request.method,
                path: safeLogPath(path),
                subsystem: logSubsystem('api', path),
                ...(outcome === 'response' ? { status: reply.statusCode } : {}),
                durationMs,
                errorCode: requestFailures.get(request),
                reasonCode: requestValidationReasons.get(request),
                sessionDatabase,
                gameDatabase: gameDatabase.get(request),
                addressResolution,
                admission: requestAdmissionDiagnostics.get(request),
                mutationAdmission: requestMutationAdmission.get(request),
                ...(databaseTrouble
                  ? { eventLoopDelaySinceStartMs: runtimeMetrics.snapshot(null).eventLoopDelayMs }
                  : {}),
                ...diagnosticContext(request),
              })}\n`,
            );
          }
        }),
      );
    });
    fastify.addHook('onResponse', async (request) => {
      terminals.get(request)?.('response');
    });

    fastify.addHook('onRequest', async (request, reply) => {
      mutationAbuseProtection.observe(request);
      noteRequestReceipt(request);
      void reply.header('x-request-id', request.id);
      const path = (request.raw.url ?? '/').split('?')[0];
      if (
        path.startsWith('/api/') &&
        request.cookies['asa_session'] &&
        request.cookies['asa_student_session'] &&
        path !== '/api/auth/logout' &&
        path !== '/api/class-join/logout'
      ) {
        return reply.code(409).send({
          error: {
            code: 'session_conflict',
            message: 'Обнаружены два разных входа. Выйдите и войдите заново.',
          },
        });
      }
      if (
        process.env['NODE_ENV'] === 'production' &&
        process.env['ASA_PUBLIC_METRICS'] !== '1' &&
        path === '/health/metrics'
      ) {
        return reply.code(404).send({ error: { code: 'not_found', message: 'not found' } });
      }
      const runtimePath = isBlocksRuntimePath(path);
      if (runtimePath && !applyBlocksRuntimeCors(request, reply, blocksRuntimeOrigin)) {
        return reply
          .code(403)
          .send({ error: { code: 'forbidden_origin', message: 'runtime origin is not allowed' } });
      }
      if (runtimePath) {
        const runtimeAbuse = blocksRuntimeAddressBudget.consume(request);
        if (!runtimeAbuse.allowed) {
          void reply.header('retry-after', runtimeAbuse.retryAfterSeconds);
          return reply.code(429).send({
            error: { code: 'too_many_requests', message: 'runtime request budget exceeded' },
          });
        }
      }

      const method = request.method;
      if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
        return;
      }

      // Runtime mutations use short-lived bearer authority and their own bounded
      // capability/upload budgets. Do not collapse a whole classroom behind one
      // school-NAT IP into the generic browser mutation limiter.
      if (
        !runtimePath &&
        path !== '/api/auth/max/webhook' &&
        path !== '/api/auth/telegram/webhook'
      ) {
        const allowed = isAllowedMutationOrigin({
          origin: request.headers.origin,
          allowedWebOrigin,
          allowedLocalApiOrigin,
          additionalAllowedOrigins,
          secFetchSite:
            typeof request.headers['sec-fetch-site'] === 'string'
              ? request.headers['sec-fetch-site']
              : undefined,
        });
        if (!allowed) {
          return reply.code(403).send({
            error: { code: 'origin_forbidden', message: 'request origin is not allowed' },
          });
        }
      }

      if (!runtimePath) {
        const abuse = await mutationAbuseProtection.consume(request);
        if (!abuse.allowed) {
          void reply.header('retry-after', abuse.retryAfterSeconds);
          return reply.code(429).send({
            error: {
              code: 'too_many_requests',
              message: 'Слишком много запросов. Подождите и попробуйте снова.',
              retryAfterSeconds: abuse.retryAfterSeconds,
            },
          });
        }
      }
    });

    const webDist =
      options.webDist !== undefined
        ? options.webDist
        : resolve(__dirname, '..', '..', 'web', 'dist');
    if (webDist && existsSync(join(webDist, 'index.html'))) {
      await fastify.register(fastifyStatic, {
        root: webDist,
        wildcard: false,
        cacheControl: false,
        setHeaders(reply, filePath) {
          const asset = relative(webDist, filePath).split(sep).join('/');
          void reply.header('Cache-Control', cacheControlFor(asset));
        },
      });
      const indexHtml = readFileSync(join(webDist, 'index.html'), 'utf8');
      // SPA fallback as a lowest-priority wildcard route. Only real browser
      // routes receive the entry document; unknown public paths must remain
      // genuine 404 responses so crawlers do not classify them as soft-404s.
      fastify.get('/*', async (request, reply) => {
        const path = (request.raw.url ?? '/').split('?')[0] ?? '/';
        if (!shouldServeSpaDocument(path)) {
          await reply.code(404).send({ error: { code: 'not_found', message: 'not found' } });
          return;
        }
        if (path !== '/') {
          void reply.header('X-Robots-Tag', 'noindex, nofollow');
        }
        // The entry document names the hashed chunks, so it must never be held:
        // a cached index.html would point at files a deploy has already replaced.
        await reply
          .header('Cache-Control', 'no-cache')
          .type('text/html; charset=utf-8')
          .send(indexHtml);
      });
    }

    await app.init();
    return app;
  } catch (error) {
    const errors: unknown[] = [error];
    try {
      if (createdApp) await boundedClose(() => createdApp!.close(), 9000);
    } catch (closeError) {
      errors.push(closeError);
    }
    try {
      await cleanup();
    } catch (cleanupError) {
      errors.push(cleanupError);
    }
    if (errors.length > 1)
      throw new AggregateError(errors, 'API construction and cleanup failed', { cause: error });
    throw error;
  }
}
