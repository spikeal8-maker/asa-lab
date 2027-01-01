import { randomUUID } from 'node:crypto';
import { FixtureCookieJar, sessionIdentity } from '../contracts.mjs';
import { record } from './stats.mjs';

export const origin = 'http://127.0.0.1:4612';
export async function assertTarget(runId) {
  if (!/^[a-f0-9-]{36}$/.test(runId)) throw Error('invalid-run');
  const start = Date.now();
  const response = await fetch(origin + '/health/live', {
    redirect: 'error',
    signal: AbortSignal.timeout(3500),
  });
  await response.arrayBuffer();
  if (!response.ok || response.headers.get('x-c3000-run') !== runId)
    throw Error('missing-lab-marker');
  const end = Date.now();
  const clock = Number(response.headers.get('x-c3000-clock'));
  if (
    !Number.isSafeInteger(clock) ||
    clock < start - 150 ||
    clock > end + 150 ||
    end - start > 1000
  )
    throw Error('synchronise-lab-clocks');
  return { rtt: end - start, offset: Math.round(clock - (start + end) / 2) };
}
export function client(runtime, label) {
  const jar = new FixtureCookieJar();
  return async function request(op, path, options = {}) {
    if (
      !/^\/api\/[a-z0-9]/i.test(path) ||
      path.includes('\\') ||
      !new URL(path, origin).pathname.startsWith('/api/')
    )
      throw Error('invalid-api-path');
    if (runtime.stop) throw Error('generator-stopped');
    const { method = 'GET', headers = {}, body, binary = false, status } = options;
    const data =
      body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body);
    const payload = {
      ...(data !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(method === 'POST' ? { 'idempotency-key': randomUUID() } : {}),
      ...headers,
    };
    const started = performance.now();
    let code = 0,
      ok = false,
      bytes = 0;
    runtime.inFlight++;
    runtime.peakInFlight = Math.max(runtime.inFlight, runtime.peakInFlight);
    try {
      const response = await fetch(origin + path, {
        method,
        headers: { ...payload, origin, cookie: jar.header(path) },
        body: data,
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      });
      code = response.status;
      const raw = Buffer.from(await response.arrayBuffer());
      bytes = raw.length;
      if (response.headers.get('x-c3000-run') !== runtime.runId) {
        runtime.stop = true;
        throw Error('lost-lab-marker');
      }
      jar.receive(response.headers.getSetCookie(), path);
      if (!(status === undefined ? response.ok : [status].flat().includes(code)))
        throw Error('http-' + code);
      const result = binary ? raw : raw.length ? JSON.parse(raw.toString('utf8')) : null;
      ok = true;
      return result;
    } catch (error) {
      if (runtime.stop) throw Error('generator-stopped');
      throw Error(
        op +
          '-' +
          (error.name === 'TimeoutError' ? 'timeout' : code ? 'http-' + code : 'transport'),
      );
    } finally {
      runtime.inFlight--;
      if (ok) runtime.streak = 0;
      else if (++runtime.streak >= 25) runtime.stop = true;
      record(
        runtime.book,
        label() + '.' + op,
        performance.now() - started,
        code,
        ok,
        data ? Buffer.byteLength(data) : 0,
        bytes,
      );
    }
  };
}
export function runtime(runId) {
  return { runId, inFlight: 0, peakInFlight: 0, streak: 0, stop: false, book: Object.create(null) };
}
export async function identity(request, expected) {
  const body = await request('read.identity', '/api/class-join/me');
  return sessionIdentity('seat', body, expected);
}
export async function login(request, fixture) {
  await request('login.seat', '/api/class-join/studentseat', {
    method: 'POST',
    body: fixture.credentials,
  });
  return identity(request, fixture.seatId ? 'seat:' + fixture.seatId : undefined);
}
