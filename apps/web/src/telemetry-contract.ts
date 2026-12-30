export type TelemetryActor =
  | { kind: 'account'; accountId: string; workspaceId: string }
  | { kind: 'student'; seatId: string; classId: string };
export const TELEMETRY_MODULES = [
  'electronics',
  'three-d',
  'chess',
  'checkers',
  'blocks',
  'robotics',
  'cad',
] as const;
export type TelemetryModule = (typeof TELEMETRY_MODULES)[number];
export const isTelemetryModule = (value: unknown): value is TelemetryModule =>
  typeof value === 'string' && TELEMETRY_MODULES.some((module) => module === value);
export const COUNTERS = [
  'attempted',
  'enqueued',
  'acknowledged',
  'retried',
  'expired',
  'evicted',
  'permanentRejected',
  'invalidStored',
  'invalidEnvelope',
  'deduplicated',
  'suppressed',
  'coalesced',
  'storageUnavailable',
] as const;
export type Counter = (typeof COUNTERS)[number];
export type Counters = Record<Counter, number>;
export type StoragePort = Pick<Storage, 'getItem' | 'setItem'>;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const ROUTES = [
  'home',
  'projects',
  'editor.electronics',
  'editor.three-d',
  'editor.chess',
  'editor.checkers',
  'editor.blocks',
  'editor.robotics',
  'editor.cad',
  'games',
  'classes',
  'learning',
  'account',
  'admin',
  'public',
  'unknown',
] as const;
export type EntryRoute = (typeof ROUTES)[number];
export const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
export const keys = (value: Record<string, unknown>, allowed: readonly string[]) =>
  Object.keys(value).every((key) => allowed.includes(key));
export const uuid = (value: unknown): value is string =>
  typeof value === 'string' && UUID.test(value);
export const time = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 40 &&
  /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/i.test(value) &&
  Number.isFinite(Date.parse(value));
export function validActor(value: unknown): value is TelemetryActor {
  return (
    record(value) &&
    (value.kind === 'account'
      ? keys(value, ['kind', 'accountId', 'workspaceId']) &&
        uuid(value.accountId) &&
        uuid(value.workspaceId)
      : value.kind === 'student' &&
        keys(value, ['kind', 'seatId', 'classId']) &&
        uuid(value.seatId) &&
        uuid(value.classId))
  );
}
export function actorKey(actor: TelemetryActor | null): string {
  return actor
    ? (actor.kind === 'account'
        ? `account:${actor.accountId}:${actor.workspaceId}`
        : `student:${actor.seatId}:${actor.classId}`
      ).toLowerCase()
    : '';
}
export function safeReferrer(raw: string): string | null {
  try {
    const value = new URL(raw);
    return ['http:', 'https:'].includes(value.protocol) &&
      !value.username &&
      !value.password &&
      value.origin.length <= 512
      ? value.origin
      : null;
  } catch {
    return null;
  }
}
export function isTelemetryPath(path: string): boolean {
  return /^\/api\/(?:analytics|diagnostics)(?:\/|\?|$)/.test(path);
}
export interface AnalyticsEnvelope {
  schemaVersion: 2;
  eventId: string;
  actorExpectation: TelemetryActor;
  visitId: string;
  clientOccurredAt: string;
  operation?: 'start' | 'touch' | 'close';
  sessionId?: string;
  projectId?: string;
  moduleKey?: TelemetryModule;
  eventType?: 'visit.observed';
  entryRoute?: EntryRoute;
  referrerOrigin?: string | null;
}
export function validEnvelope(value: unknown): value is AnalyticsEnvelope {
  if (
    !record(value) ||
    value.schemaVersion !== 2 ||
    !uuid(value.eventId) ||
    !validActor(value.actorExpectation) ||
    !uuid(value.visitId) ||
    !time(value.clientOccurredAt)
  )
    return false;
  const common = ['schemaVersion', 'eventId', 'actorExpectation', 'visitId', 'clientOccurredAt'];
  if (value.eventType === 'visit.observed')
    return (
      keys(value, [...common, 'eventType', 'entryRoute', 'referrerOrigin']) &&
      ROUTES.includes(value.entryRoute as EntryRoute) &&
      (value.referrerOrigin === null ||
        (typeof value.referrerOrigin === 'string' &&
          safeReferrer(value.referrerOrigin) === value.referrerOrigin))
    );
  if (!uuid(value.sessionId) || !['start', 'touch', 'close'].includes(value.operation as string))
    return false;
  if (value.operation !== 'start') return keys(value, [...common, 'operation', 'sessionId']);
  return (
    keys(value, [...common, 'operation', 'sessionId', 'projectId', 'moduleKey']) &&
    uuid(value.projectId) &&
    isTelemetryModule(value.moduleKey)
  );
}
/** PostgreSQL receipts retain up to six fractional digits; Date.parse alone loses microseconds. */
function receiptMicroseconds(value: unknown): bigint | null {
  if (typeof value !== 'string') return null;
  const parts = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?(Z|[+-]\d\d:\d\d)$/i.exec(value);
  if (!parts) return null;
  const whole = parts[1]!.toUpperCase();
  const calendar = Date.parse(`${whole}Z`);
  const epoch = Date.parse(`${whole}${parts[3]}`);
  if (
    !Number.isFinite(calendar) ||
    !Number.isFinite(epoch) ||
    new Date(calendar).toISOString().slice(0, 19) !== whole
  )
    return null;
  return BigInt(epoch) * 1000n + BigInt((parts[2] ?? '').padEnd(6, '0'));
}
export function confirmedAnalytics(value: unknown, envelope: AnalyticsEnvelope): boolean {
  if (
    !record(value) ||
    value.accepted !== true ||
    value.state !== 'persisted' ||
    value.schemaVersion !== 2 ||
    value.eventId !== envelope.eventId ||
    value.receiptId !== envelope.eventId ||
    value.operation !== (envelope.operation ?? envelope.eventType) ||
    !time(value.receivedAt) ||
    !time(value.persistedAt)
  )
    return false;
  if (!envelope.operation)
    return (
      typeof value.recordId === 'number' &&
      Number.isSafeInteger(value.recordId) &&
      value.recordId > 0
    );
  if (value.sessionId !== envelope.sessionId || !record(value.result)) return false;
  const r = value.result;
  if (
    !Number.isInteger(r.creditedSeconds) ||
    (r.creditedSeconds as number) < 0 ||
    (r.creditedSeconds as number) > 90 ||
    !['open', 'closed'].includes(r.sessionState as string)
  )
    return false;
  if (r.creditedSeconds === 0) return r.creditedFrom === null && r.creditedTo === null;
  const from = receiptMicroseconds(r.creditedFrom);
  const to = receiptMicroseconds(r.creditedTo);
  // Heartbeats are coalesced below five seconds. A final editor close
  // can acknowledge the remaining one to four whole seconds (0396).
  return (
    ((r.creditedSeconds as number) >= 5 ||
      (envelope.operation === 'close' && r.sessionState === 'closed')) &&
    from !== null &&
    to !== null &&
    to > from &&
    (to - from) / 1_000_000n === BigInt(r.creditedSeconds as number)
  );
}
export type Delivery =
  | { kind: 'acknowledged'; value: unknown }
  | { kind: 'retry'; retryAfterMs?: number }
  | { kind: 'rejected'; context: boolean; authentication: boolean };
/** Keep the existing exponential floor, spreading a classroom's retries over 1–60 seconds. */
export function telemetryRetryDelay(failures: number, retryAfterMs = 0): number {
  const base = Math.min(30_000, 1000 * 2 ** Math.min(5, Math.max(0, failures - 1)));
  // Jitter is added after the server floor so an identical Retry-After cannot synchronize tabs.
  return Math.max(base, retryAfterMs) + Math.floor(Math.random() * base);
}
function retryAfter(response: Response): { kind: 'retry'; retryAfterMs?: number } {
  const raw = response.headers.get('retry-after')?.trim();
  if (!raw) return { kind: 'retry' };
  const delay = /^\d+$/.test(raw) ? Number(raw) * 1000 : Date.parse(raw) - Date.now();
  return Number.isFinite(delay) && delay > 0
    ? { kind: 'retry', retryAfterMs: Math.min(5 * 60_000, delay) }
    : { kind: 'retry' };
}
export interface TelemetryAcknowledgement {
  status: 200 | 202;
  confirmed: (value: unknown) => boolean;
}
/** Only the endpoint's exact HTTP status and validated body acknowledge delivery. */
export async function sendTelemetry(
  path: string,
  body: unknown,
  acknowledgement: TelemetryAcknowledgement,
  transport: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<Delivery> {
  if (signal?.aborted) return { kind: 'retry' };
  const controller = new AbortController();
  const abort = () => controller.abort();
  const cancelled = new Promise<null>((resolve) =>
    controller.signal.addEventListener('abort', () => resolve(null), { once: true }),
  );
  signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    // A deadline also bounds injected transports which ignore AbortSignal. Cancellation is not rollback.
    const response = await Promise.race([
      transport(path, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        priority: 'low',
        keepalive: true,
        signal: controller.signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      cancelled,
    ]);
    if (!response) return { kind: 'retry' };
    if ([408, 429].includes(response.status) || response.status >= 500) return retryAfter(response);
    let value: unknown;
    try {
      const decoded = await Promise.race([
        response.json().then((value: unknown) => ({ value })),
        cancelled,
      ]);
      if (!decoded || controller.signal.aborted) return { kind: 'retry' };
      value = decoded.value;
    } catch {
      if (controller.signal.aborted) return { kind: 'retry' };
      return response.ok
        ? { kind: 'retry' }
        : {
            kind: 'rejected',
            context: response.status === 401,
            authentication: response.status === 401,
          };
    }
    if (response.ok)
      return response.status === acknowledgement.status && acknowledgement.confirmed(value)
        ? { kind: 'acknowledged', value }
        : { kind: 'retry' };
    const code = record(value) && record(value.error) ? value.error.code : '';
    return {
      kind: 'rejected',
      authentication: response.status === 401,
      context:
        response.status === 401 ||
        (response.status === 409 &&
          ['context_mismatch', 'session_conflict'].includes(code as string)),
    };
  } catch {
    return { kind: 'retry' };
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}
export function sessionStoragePort(): StoragePort | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.sessionStorage;
  } catch {
    return undefined;
  }
}
