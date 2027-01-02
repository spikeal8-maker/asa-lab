import 'reflect-metadata';
import { afterEach, expect, it, vi } from 'vitest';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import type { ActiveContextUseCase } from '@asa-lab/identity';
import { MutationAbuseProtection } from './abuse-protection.js';
import { ClassroomJoinController } from './classroom-join.controller.js';
import { observeMutationSession, requestMutationAdmission } from './mutation-session-proof.js';
import { STUDENT_SESSION_COOKIE, type SeatContextUseCase } from './seat-context.js';
import { SESSION_COOKIE, TOKENS } from './tokens.js';

const run = '123e4567-e89b-42d3-a456-426614174010';
const lesson = '123e4567-e89b-42d3-a456-426614174011';
const stamp = '2026-08-21T12:30:00.000Z';
const list = '/api/class-join/me/course-runs';
const material = list + '/:runId/lessons/:lessonId';
const study = (seq: number) => ({ session: run, seq, seconds: [0, 11, 31, 51][seq], videos: [] });
const complete = { completed: true };

function request(url: string, token?: string, cookie = STUDENT_SESSION_COOKIE, method = 'POST') {
  return {
    raw: { socket: { remoteAddress: '127.0.0.1' } },
    headers: {},
    cookies: token ? { [cookie]: token } : {},
    method,
    routeOptions: { url },
  } as unknown as FastifyRequest;
}

// Only the session lookup and lesson storage are doubles. No listener or load generator.
function fixture() {
  const active = { value: true };
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('classroom_student_session_context'))
      return { rows: active.value ? [{ seat_id: 'seat' }] : [] };
    if (sql.includes('lesson_study_record')) return { rows: [{ study: { writable: true } }] };
    if (sql.includes('lesson_help_command'))
      return { rows: [{ help: { status: 'none', revision: 0 } }] };
    if (sql.includes('material_progress_set'))
      return { rows: [{ result_code: 'ok', completed_at: stamp }] };
    return { rows: [] };
  });
  const api = new ClassroomJoinController(
    { query } as unknown as pg.Pool,
    {
      resolve: async (token?: string) =>
        token && active.value ? { accountId: 'account', principalId: 'actor' } : null,
    } as unknown as ActiveContextUseCase,
  );
  return { api, active, query };
}

afterEach(() => vi.useRealTimers());

it('uses the same proof across Fastify GET and POST without bypassing a revoked session', async () => {
  const { createApiApp } = await import('./app.factory.js');
  const { query, active } = fixture();
  const origin = 'http://127.0.0.1:4612';
  const headers = { origin, cookie: STUDENT_SESSION_COOKIE + '=seat-session' };
  const app = await createApiApp({
    pool: { query, end: async () => {} } as unknown as pg.Pool,
    webDist: null,
    allowedWebOrigin: origin,
    analyticsPool: null,
    acquisitionPool: null,
    logRequests: false,
  });
  const observe = vi.spyOn(MutationAbuseProtection.prototype, 'observe');
  try {
    const cold = vi
      .spyOn(app.get<SeatContextUseCase>(TOKENS.seatContextUseCase), 'resolve')
      .mockResolvedValue(null);
    const http = app.getHttpAdapter().getInstance() as unknown as FastifyInstance;
    expect((await http.inject({ method: 'GET', url: list, headers })).statusCode).toBe(200);
    const limiter = observe.mock.contexts[0]!;
    // Exhaust only the anonymous counter in memory. No traffic or budget overrides.
    for (let i = 0; i < 900; i++) await limiter.consume(request('/api/other'));
    const url = list + '/' + run + '/lessons/' + lesson;
    const post = (path: string, payload: object, cookie = headers.cookie) =>
      http.inject({ method: 'POST', url: url + path, headers: { origin, cookie }, payload });
    expect((await post('/study', study(0))).statusCode).toBe(200);
    expect((await post('/progress', complete)).json()).toEqual({ completedAt: stamp });
    expect(
      (await post('/progress', complete, headers.cookie + '; ' + SESSION_COOKIE + '=other'))
        .statusCode,
    ).toBe(409);
    active.value = false;
    expect((await post('/progress', complete)).statusCode).toBe(401);
    expect(cold).not.toHaveBeenCalled();
    expect(
      (await post('/progress', complete, STUDENT_SESSION_COOKIE + '=unknown')).statusCode,
    ).toBe(429);
    expect(cold).toHaveBeenCalledWith('unknown');
  } finally {
    vi.restoreAllMocks();
    await app.close();
  }
}, 60000);

// Replay just admission, sequentially, with the C3000 fresh/sync schedule.
// Models already-dispatched requests in the failing wave, never retries a write.
for (const setup of ['same-window', 'prior-window']) {
  it.each([30, 60, 100, 150, 175, 200])(
    `course writes after ${setup} setup, %i seats`,
    async (n) => {
      vi.useFakeTimers();
      vi.setSystemTime(0);
      const { api } = fixture();
      const resolve = vi.fn(async () => true);
      const limiter = new MutationAbuseProtection(resolve);
      const blocked: Record<string, number> = {};
      let acceptedStudy = 0;
      let acceptedProgress = 0;
      let phase = 'setup';
      async function allowed(req: FastifyRequest) {
        limiter.observe(req);
        if ((await limiter.consume(req)).allowed) return true;
        const key = [
          phase,
          req.routeOptions.url,
          requestMutationAdmission.get(req)?.blockedBudget,
        ].join(' ');
        blocked[key] = (blocked[key] ?? 0) + 1;
        return false;
      }
      await allowed(request('/api/auth/register'));
      await allowed(request('/api/capabilities/educator/self-attest', 'teacher', SESSION_COOKIE));
      for (let i = 0; i < n; i += 30) {
        const teacher = (path: string) =>
          allowed(request('/api/classrooms' + path, 'teacher', SESSION_COOKIE));
        await teacher('');
        for (let j = i; j < Math.min(n, i + 30); j++) await teacher('/:classroomId/seats');
        await teacher('/:classroomId/study-material');
      }
      const start = setup === 'prior-window' ? 302500 : 2500;
      const tokens = Array.from({ length: n }, (_, i) => 'seat-' + i);
      for (const [seq, offset] of [0, 11000, 31000, 51000].entries()) {
        phase = 'study-' + seq;
        for (const [i, token] of tokens.entries()) {
          vi.setSystemTime(start + offset + (seq === 0 ? Math.floor((1000 * i) / n) : 0));
          if (seq === 0) {
            await allowed(request('/api/class-join/studentseat'));
            const read = request(list, token, STUDENT_SESSION_COOKIE, 'GET');
            limiter.observe(read);
            await api.courseRuns(read);
          }
          const req = request(material + '/study', token);
          if (await allowed(req)) {
            const receipt = await api.seatStudy(req, run, lesson, study(seq));
            if (receipt.writable) acceptedStudy++;
          }
          if (seq === 0) {
            const help = request(material + '/help', token, STUDENT_SESSION_COOKIE, 'GET');
            limiter.observe(help);
            await api.getLessonHelp(help, 'me', run, lesson);
          }
        }
      }
      phase = 'finish';
      vi.setSystemTime(start + 71000);
      if (acceptedStudy === 4 * n) {
        for (const token of tokens) {
          const req = request(material + '/progress', token);
          if (await allowed(req)) {
            const receipt = await api.setCourseLessonProgress(req, run, lesson, complete);
            if (receipt.completedAt === stamp) acceptedProgress++;
          }
        }
      }
      expect({
        blocked,
        acceptedStudy,
        acceptedProgress,
        extraLookups: resolve.mock.calls.length,
      }).toEqual({
        blocked: {},
        acceptedStudy: 4 * n,
        acceptedProgress: n,
        extraLookups: 0,
      });
    },
  );
}

it.each(['account', 'me'] as const)(
  'only a successful %s session lookup can prime writes, never authorize them',
  async (scope) => {
    const { api, active, query } = fixture();
    const account = scope === 'account';
    const cookie = account ? SESSION_COOKIE : STUDENT_SESSION_COOKIE;
    const policy = account ? 'account' : 'seat-legacy';
    const routes = [
      (r: FastifyRequest) => (account ? api.accountCourseRuns(r) : api.courseRuns(r)),
      (r: FastifyRequest) => api.getLessonHelp(r, scope, run, lesson),
      (r: FastifyRequest) =>
        account
          ? api.accountStudy(r, run, lesson, study(0))
          : api.seatStudy(r, run, lesson, study(0)),
      (r: FastifyRequest) =>
        account
          ? api.setAccountCourseLessonProgress(r, run, lesson, complete)
          : api.setCourseLessonProgress(r, run, lesson, complete),
    ];
    for (const route of routes) {
      const req = request(list, 'valid', cookie);
      const note = vi.fn();
      observeMutationSession(req, note);
      await route(req);
      expect(note.mock.calls).toEqual([[policy, 'valid']]);
    }
    const limiter = new MutationAbuseProtection(async () => false);
    for (let i = 0; i < 900; i++) await limiter.consume(request('/api/other'));
    const read = request(list, 'valid', cookie, 'GET');
    limiter.observe(read);
    await routes[0](read);
    active.value = false;
    query.mockClear();
    for (const route of routes) {
      const req = request(material + '/progress', 'valid', cookie);
      expect((await limiter.consume(req)).allowed).toBe(true);
      const note = vi.fn();
      observeMutationSession(req, note);
      await expect(route(req)).rejects.toMatchObject({ status: 401 });
      expect(note).not.toHaveBeenCalled();
    }
    expect(
      query.mock.calls.every(([sql]) => sql.includes('classroom_student_session_context')),
    ).toBe(true);
    const mismatch = request(
      material + '/progress',
      'valid',
      account ? STUDENT_SESSION_COOKIE : SESSION_COOKIE,
    );
    expect((await limiter.consume(mismatch)).allowed).toBe(false);
    expect(requestMutationAdmission.get(mismatch)?.blockedBudget).toBe('invalid_proof');
  },
);
