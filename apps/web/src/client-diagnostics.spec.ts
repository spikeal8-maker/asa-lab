import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
beforeEach(() => {
  vi.spyOn(Math, 'random').mockReturnValue(0);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
describe('client diagnostics isolation', () => {
  it('keeps robotics and 3D window errors separate and restores the underlying context', async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const transport = vi.fn<typeof fetch>(async () =>
      Response.json({ accepted: true }, { status: 202 }),
    );
    const browser = {
      fetch: transport,
      sessionStorage: { getItem: () => null, setItem() {} },
      location: { href: 'https://asa.invalid/', origin: 'https://asa.invalid' },
      addEventListener: vi.fn(),
    };
    vi.stubGlobal('window', browser);
    vi.stubGlobal('fetch', transport);
    const { beginDiagnosticContext, installClientDiagnostics } =
      await import('./client-diagnostics');
    installClientDiagnostics();
    const onError = browser.addEventListener.mock.calls.find(([type]) => type === 'error')![1];
    const report = (name: string) =>
      onError({
        filename: `https://asa.invalid/assets/${name}-abcdef01.js`,
        lineno: 1,
        colno: 7,
      });
    const closeScratch = beginDiagnosticContext('scratch');
    const closeRobotics = beginDiagnosticContext('robotics');
    report('RobotField');
    const close3D = beginDiagnosticContext('three-d');
    closeScratch();
    report('SceneRuntime');
    close3D();
    report('RobotFieldAgain');
    closeRobotics();
    report('Portal');
    await vi.advanceTimersByTimeAsync(0);
    const reports = transport.mock.calls
      .filter(([path]) => path === '/api/diagnostics/client')
      .map(([, init]) => JSON.parse(init!.body as string));
    expect(reports.map(({ code, module, script }) => ({ code, module, script }))).toEqual([
      { code: 'window_error', module: 'robotics', script: '/assets/RobotField-abcdef01.js' },
      { code: 'window_error', module: 'three-d', script: '/assets/SceneRuntime-abcdef01.js' },
      { code: 'window_error', module: 'robotics', script: '/assets/RobotFieldAgain-abcdef01.js' },
      { code: 'window_error', module: 'portal', script: '/assets/Portal-abcdef01.js' },
    ]);
    expect(reports[0].instanceId).toBe(reports[2].instanceId);
  });

  it('attributes game notification failures to the game while preserving draft diagnostics', async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const paths = [
      '/api/games/chess/notifications',
      '/api/games/checkers/notifications',
      '/api/projects/PRIVATE/draft',
    ];
    const transport = vi.fn<typeof fetch>(async (path) => {
      if (paths.includes(String(path))) throw new TypeError('Fixture offline');
      return Response.json({ accepted: true }, { status: 202 });
    });
    const browser = {
      fetch: transport,
      sessionStorage: { getItem: () => null, setItem() {} },
      location: { href: 'https://asa.invalid/', origin: 'https://asa.invalid' },
      addEventListener: vi.fn(),
    };
    vi.stubGlobal('window', browser);
    vi.stubGlobal('fetch', transport);
    const { beginDiagnosticContext, installClientDiagnostics } =
      await import('./client-diagnostics');
    installClientDiagnostics();
    beginDiagnosticContext('electronics');
    await Promise.allSettled(paths.map((path) => browser.fetch(path)));
    await vi.advanceTimersByTimeAsync(0);
    const reports = transport.mock.calls
      .filter(([path]) => path === '/api/diagnostics/client')
      .map(([, init]) => JSON.parse(init!.body as string));
    expect(reports).toHaveLength(3);
    for (const [index, module] of ['chess', 'checkers', 'electronics'].entries()) {
      const call = transport.mock.calls.find(([path]) => path === paths[index]);
      const headers = new Headers(call?.[1]?.headers);
      expect(headers.get('x-asa-diagnostic-module')).toBe(module);
      expect(reports).toContainEqual(
        expect.objectContaining({
          module,
          code: 'request_failed',
          failureKind: 'network',
          clientAttemptId: headers.get('x-asa-client-attempt-id'),
          operation: module === 'electronics' ? 'electronics_draft_read' : 'game_invitations',
        }),
      );
    }
    expect(JSON.stringify(reports)).not.toContain('PRIVATE');
  });

  it.each([
    ['scope', '/api/modules', 'GET', null, null],
    ['lifecycle', '/api/classrooms/awaiting-review', 'GET', null, null],
    ['lifecycle', '/api/auth/me', 'GET', null, null],
    ['manual', '/api/modules', 'GET', 'request_cancelled', 'cancelled'],
    ['manual', '/api/auth/me', 'GET', 'request_cancelled', 'cancelled'],
    ['timeout', '/api/auth/me', 'GET', 'request_failed', 'timeout'],
    ['timeout', '/api/modules', 'GET', 'request_failed', 'timeout'],
    ['network', '/api/modules', 'GET', 'request_failed', 'network'],
    ['http', '/api/modules', 'GET', 'request_failed', 'http'],
    ['lifecycle', '/api/projects/project/draft', 'PUT', 'request_failed', 'cancelled'],
  ] as const)(
    'keeps %s %s %s lifecycle handling separate from request failures',
    async (kind, path, method, code, failureKind) => {
      vi.resetModules();
      vi.useFakeTimers();
      vi.setSystemTime(1_000_000);
      let productSignal: AbortSignal | null | undefined;
      const transport = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        if (input !== path) return Response.json({ accepted: true }, { status: 202 });
        productSignal = init?.signal;
        if (kind === 'network') throw new TypeError('Fixture offline');
        if (kind === 'http')
          return Response.json(
            { error: { code: 'unavailable', message: 'Later' } },
            { status: 503 },
          );
        return new Promise<Response>((_resolve, reject) => {
          init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), {
            once: true,
          });
        });
      });
      const browser = {
        fetch: transport,
        sessionStorage: { getItem: () => null, setItem() {} },
        location: { href: 'https://asa.invalid/', origin: 'https://asa.invalid' },
        addEventListener: vi.fn(),
      };
      vi.stubGlobal('window', browser);
      vi.stubGlobal('fetch', transport);
      const { installClientDiagnostics } = await import('./client-diagnostics');
      installClientDiagnostics();
      // Product calls must pass through the actual browser diagnostics wrapper.
      vi.stubGlobal('fetch', browser.fetch);
      const { call } = await import('./api-call');
      const { lifecycleCancellation, AUTH_REQUEST_TIMEOUT_MS } = await import('./auth-request');
      const { invalidatePortalSession } = await import('./portal-requests');
      const controller = new AbortController();
      const result = call(path, { method, signal: controller.signal });
      expect(productSignal).toBeDefined();
      if (kind === 'scope') invalidatePortalSession();
      else if (kind === 'lifecycle') {
        const reason = lifecycleCancellation();
        controller.abort(reason);
        await result;
        expect(productSignal!.reason).toBe(reason);
      } else if (kind === 'manual') controller.abort();
      else if (kind === 'timeout')
        await vi.advanceTimersByTimeAsync(
          path === '/api/auth/me' ? AUTH_REQUEST_TIMEOUT_MS : 30_000,
        );
      const outcome = await result;
      expect(outcome.ok).toBe(false);
      if (kind === 'timeout' && path === '/api/auth/me')
        expect(outcome).toMatchObject({ error: { code: 'auth_timeout' } });
      await vi.advanceTimersByTimeAsync(0);
      const reports = transport.mock.calls.filter(([url]) => url === '/api/diagnostics/client');
      if (code === null) expect(reports).toHaveLength(0);
      else {
        expect(reports).toHaveLength(1);
        expect(JSON.parse(reports[0]![1]!.body as string)).toMatchObject({
          code,
          failureKind,
          method,
        });
      }
      invalidatePortalSession();
    },
  );

  it('aggregates a burst of distinct failing request attempts without retrying or consuming product responses', async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const path = '/api/projects/PRIVATE?token=PRIVATE';
    const transport = vi.fn<typeof fetch>(
      async (input) =>
        new Response(input === path ? 'PRIVATE product response' : '{"accepted":true}', {
          status: input === path ? 503 : 202,
        }),
    );
    const browser = {
      fetch: transport,
      sessionStorage: { getItem: () => null, setItem() {} },
      location: { href: 'https://asa.invalid/', origin: 'https://asa.invalid' },
      addEventListener: vi.fn(),
    };
    vi.stubGlobal('window', browser);
    vi.stubGlobal('fetch', transport);
    const { installClientDiagnostics } = await import('./client-diagnostics');
    installClientDiagnostics();
    const results = await Promise.all(Array.from({ length: 100 }, () => browser.fetch(path)));
    await vi.advanceTimersByTimeAsync(0);
    expect(results.every((response) => response.status === 503 && !response.bodyUsed)).toBe(true);
    const productCalls = transport.mock.calls.filter(([url]) => url === path);
    expect(productCalls).toHaveLength(100);
    expect(
      new Set(
        productCalls.map(([, init]) => new Headers(init?.headers).get('x-asa-client-attempt-id')),
      ).size,
    ).toBe(100);
    const reports = transport.mock.calls.filter(([url]) => url === '/api/diagnostics/client');
    expect(reports).toHaveLength(1);
    expect(JSON.parse(reports[0]![1]!.body as string)).toMatchObject({
      code: 'request_failed',
      operation: 'project_read',
      httpStatus: 503,
      repetitionCount: 100,
      firstOccurredAt: 1_000_000,
      lastOccurredAt: 1_000_000,
    });
    expect(reports[0]![1]!.body).not.toMatch(/PRIVATE|token|response/);
  });
  it('reserves admission for render/autosave after distinct network failures exhaust their budget', async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const transport = vi.fn<typeof fetch>(
      async () => new Response('{"accepted":true}', { status: 202 }),
    );
    vi.stubGlobal('window', { sessionStorage: { getItem: () => null, setItem() {} } });
    vi.stubGlobal('fetch', transport);
    const { reportClientDiagnostic } = await import('./client-diagnostics');
    for (let n = 0; n < 20; n++)
      reportClientDiagnostic('request_failed', 'portal', {
        operation: 'other_api',
        method: 'GET',
        httpStatus: 500 + n,
        phase: 'request',
      });
    for (let n = 0; n < 100; n++)
      reportClientDiagnostic('request_failed', 'portal', {
        operation: 'other_api',
        method: 'GET',
        httpStatus: 500,
        phase: 'request',
      });
    reportClientDiagnostic('render_failed', 'portal', { phase: 'runtime' });
    reportClientDiagnostic('autosave_failed', 'electronics', { phase: 'save' });
    await vi.advanceTimersByTimeAsync(0);
    const reports = transport.mock.calls.map(([, init]) => JSON.parse(init!.body as string));
    expect(reports).toHaveLength(10);
    expect(reports.slice(0, 2).map((body) => body.code)).toEqual([
      'render_failed',
      'autosave_failed',
    ]);
    expect(reports.find((body) => body.httpStatus === 500)).toMatchObject({ repetitionCount: 101 });
    const { diagnosticQuality } = await import('./telemetry-quality');
    expect(diagnosticQuality().read().counters).toMatchObject({
      attempted: 122,
      enqueued: 10,
      coalesced: 100,
      acknowledged: 110,
      suppressed: 12,
    });
  });
  it.each([
    [429, 5, 'request_failed', 'http'],
    [500, 5, 'request_failed', 'http'],
    [404, 5, null, null],
    [404, 10_000, 'request_slow', null],
    [200, 10_000, 'request_slow', null],
    [429, 10_000, 'request_failed', 'http'],
  ] as const)(
    'classifies HTTP %s after %sms without consuming or retrying the response',
    async (status, elapsed, code, failureKind) => {
      vi.resetModules();
      vi.useFakeTimers();
      const id = '10000000-0000-4000-8000-000000000001';
      const response = new Response('PRIVATE response body', {
        status,
        headers: { 'x-request-id': id },
      });
      let time = 0;
      vi.stubGlobal('performance', { now: () => time });
      const path = '/api/projects/PRIVATE-PROJECT/draft?token=PRIVATE';
      const transport = vi.fn<typeof fetch>(async (input) => {
        if (input === path) {
          time = elapsed;
          return response;
        }
        return new Response('{"accepted":true}', { status: 202 });
      });
      const browser = {
        fetch: transport,
        sessionStorage: { getItem: () => null, setItem() {} },
        location: { href: 'https://asa.invalid/', origin: 'https://asa.invalid' },
        addEventListener: vi.fn(),
      };
      vi.stubGlobal('window', browser);
      vi.stubGlobal('fetch', transport);
      const { installClientDiagnostics, beginDiagnosticContext } =
        await import('./client-diagnostics');
      beginDiagnosticContext('electronics', id);
      installClientDiagnostics();
      expect(
        await browser.fetch(path, {
          method: 'PUT',
          credentials: 'include',
          body: 'PRIVATE payload',
        }),
      ).toBe(response);
      expect(response.bodyUsed).toBe(false);
      await vi.advanceTimersByTimeAsync(0);
      expect(transport.mock.calls.filter(([url]) => url === path)).toHaveLength(1);
      const headers = new Headers(transport.mock.calls[0]![1]!.headers);
      const reports = transport.mock.calls.filter(([url]) => url === '/api/diagnostics/client');
      expect(reports).toHaveLength(code ? 1 : 0);
      if (code) {
        const body = JSON.parse(reports[0]![1]!.body as string);
        expect(body).toMatchObject({
          code,
          httpStatus: status,
          durationMs: elapsed,
          relatedRequestId: id,
          operation: 'electronics_draft_write',
          method: 'PUT',
          clientAttemptId: headers.get('x-asa-client-attempt-id'),
        });
        if (failureKind) expect(body.failureKind).toBe(failureKind);
        else expect(body).not.toHaveProperty('failureKind');
        expect(JSON.stringify(body)).not.toMatch(/PRIVATE|token|payload|https?:/);
      }
      expect(transport.mock.calls[0]![1]).toMatchObject({
        credentials: 'include',
        body: 'PRIVATE payload',
      });
      expect(await response.text()).toBe('PRIVATE response body');
    },
  );

  it('does not attribute a late 429 to the replacement editor context', async () => {
    vi.resetModules();
    vi.useFakeTimers();
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const transport = vi.fn<typeof fetch>(async () => pending);
    const browser = {
      fetch: transport,
      sessionStorage: { getItem: () => null, setItem() {} },
      location: { href: 'https://asa.invalid/', origin: 'https://asa.invalid' },
      addEventListener: vi.fn(),
    };
    vi.stubGlobal('window', browser);
    vi.stubGlobal('fetch', transport);
    const { installClientDiagnostics, beginDiagnosticContext } =
      await import('./client-diagnostics');
    beginDiagnosticContext('scratch', '10000000-0000-4000-8000-000000000001');
    installClientDiagnostics();
    const request = browser.fetch('/api/projects/PRIVATE');
    beginDiagnosticContext('electronics', '20000000-0000-4000-8000-000000000002');
    const response = new Response('PRIVATE', { status: 429 });
    finish(response);
    expect(await request).toBe(response);
    await vi.advanceTimersByTimeAsync(0);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('keeps a 429 from diagnostics intake outside recursive request reporting', async () => {
    vi.resetModules();
    vi.useFakeTimers();
    const transport = vi.fn<typeof fetch>(async () => new Response('{}', { status: 429 }));
    const browser = {
      fetch: transport,
      location: { href: 'https://asa.invalid/', origin: 'https://asa.invalid' },
      addEventListener: vi.fn(),
    };
    vi.stubGlobal('window', browser);
    vi.stubGlobal('fetch', transport);
    const { installClientDiagnostics } = await import('./client-diagnostics');
    installClientDiagnostics();
    expect((await browser.fetch('/api/diagnostics/client')).status).toBe(429);
    await vi.advanceTimersByTimeAsync(0);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(new Headers(transport.mock.calls[0]![1]?.headers).has('x-asa-client-attempt-id')).toBe(
      false,
    );
  });

  it.each([
    ['GET', 'auth_cancelled', 'request_cancelled', 'cancelled'],
    ['POST', 'auth_cancelled', 'request_failed', 'cancelled'],
    ['GET', 'auth_timeout', 'request_failed', 'timeout'],
  ] as const)(
    'attributes aborted auth %s %s safely and preserves rejection',
    async (method, reason, code, failureKind) => {
      vi.resetModules();
      vi.useFakeTimers();
      const { AuthRequestError } = await import('./auth-request');
      const controller = new AbortController();
      const failure = new AuthRequestError(reason);
      controller.abort(failure);
      const transport = vi.fn<typeof fetch>(async (input) => {
        if (String(input).startsWith('/api/auth/')) throw failure;
        return new Response('{"accepted":true}', { status: 202 });
      });
      const browser = {
        fetch: transport,
        sessionStorage: { getItem: () => null, setItem() {} },
        location: { href: 'https://asa.invalid/', origin: 'https://asa.invalid' },
        addEventListener: vi.fn(),
      };
      vi.stubGlobal('window', browser);
      vi.stubGlobal('fetch', transport);
      const { installClientDiagnostics, beginDiagnosticContext } =
        await import('./client-diagnostics');
      beginDiagnosticContext('electronics');
      installClientDiagnostics();
      await expect(
        browser.fetch('/api/auth/me?token=PRIVATE', { method, signal: controller.signal }),
      ).rejects.toBe(failure);
      await vi.advanceTimersByTimeAsync(0);
      const headers = new Headers(transport.mock.calls[0]![1]!.headers);
      expect(headers.get('x-asa-diagnostic-module')).toBe('auth');
      const report = transport.mock.calls.find(([path]) => path === '/api/diagnostics/client')!;
      const body = JSON.parse(report[1]!.body as string);
      expect(body).toMatchObject({
        code,
        failureKind,
        method,
        operation: 'auth_me',
        module: 'auth',
        clientAttemptId: headers.get('x-asa-client-attempt-id'),
      });
      expect(body.clientAttemptId).toMatch(/^[a-f0-9-]{36}$/);
      expect(JSON.stringify(body)).not.toMatch(/PRIVATE|token|\/api\/auth/);
    },
  );
  it('retains distinct Scratch save stages while coalescing duplicate stage and generic exit failures', async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const transport = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ accepted: true }), { status: 202 }),
    );
    vi.stubGlobal('window', {
      fetch: transport,
      sessionStorage: { getItem: () => null, setItem() {} },
    });
    vi.stubGlobal('fetch', transport);
    const { reportClientDiagnostic } = await import('./client-diagnostics');
    reportClientDiagnostic('autosave_failed', 'scratch', {
      phase: 'save',
      failureCode: 'scratch-save-asset',
    });
    reportClientDiagnostic('autosave_failed', 'scratch', {
      phase: 'save',
      failureCode: 'scratch-save-asset',
    });
    reportClientDiagnostic('autosave_failed', 'scratch', {
      phase: 'save',
      failureCode: 'scratch-save-draft',
    });
    reportClientDiagnostic('autosave_failed', 'scratch');
    await vi.advanceTimersByTimeAsync(0);
    const bodies = transport.mock.calls
      .filter(([path]) => path === '/api/diagnostics/client')
      .map(([, init]) => JSON.parse(init!.body as string));
    expect(bodies.map((body) => body.failureCode)).toEqual([
      'scratch-save-asset',
      'scratch-save-draft',
    ]);
    const { diagnosticQuality } = await import('./telemetry-quality');
    expect(bodies[0]).toMatchObject({ repetitionCount: 2 });
    expect(diagnosticQuality().read().counters).toMatchObject({ deduplicated: 1, coalesced: 1 });
  });
  it('OBS007 resumes anonymous quality and retries original diagnostics only once per cached return', async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const data = new Map<string, string>();
    const listeners = new Map<string, (event: { persisted?: boolean }) => void>();
    const transport = vi.fn<typeof fetch>(async (_path, init) => {
      const body = JSON.parse(init!.body as string);
      return new Response(
        JSON.stringify(
          body.pipeline
            ? {
                accepted: true,
                state: 'intake_acknowledged',
                schemaVersion: 2,
                eventId: body.eventId,
                streamId: body.streamId,
                sequence: body.sequence,
                pipeline: body.pipeline,
                acknowledgementStage: body.acknowledgementStage,
              }
            : { accepted: true },
        ),
        { status: 202 },
      );
    });
    transport.mockResolvedValueOnce(new Response('{}', { status: 503 }));
    const browser = {
      fetch: transport,
      sessionStorage: {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => data.set(key, value),
      },
      location: { href: 'https://asa.invalid/', origin: 'https://asa.invalid' },
      addEventListener: vi.fn((type: string, listener: (event: { persisted?: boolean }) => void) =>
        listeners.set(type, listener),
      ),
    };
    vi.stubGlobal('window', browser);
    vi.stubGlobal('fetch', transport);
    const { installClientDiagnostics, reportClientDiagnostic } =
      await import('./client-diagnostics');
    const { diagnosticQuality } = await import('./telemetry-quality');
    installClientDiagnostics();
    reportClientDiagnostic('autosave_failed', 'electronics');
    await Promise.resolve();
    await Promise.resolve();
    const diagnostic = transport.mock.calls[0]![1]!.body;
    listeners.get('pagehide')!({ persisted: true });
    await diagnosticQuality().flush();
    const streamId = diagnosticQuality().read().streamId;
    expect(diagnosticQuality().read().coverage.final).toBe(true);
    listeners.get('pageshow')?.({ persisted: false });
    expect(diagnosticQuality().read().coverage.final).toBe(true);
    listeners.get('pageshow')?.({ persisted: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(diagnosticQuality().read()).toMatchObject({ streamId, coverage: { final: false } });
    expect(
      transport.mock.calls.filter(([path]) => path === '/api/diagnostics/client'),
    ).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000); // A cached return preserves the existing retry deadline.
    const diagnosticCalls = transport.mock.calls.filter(
      ([path]) => path === '/api/diagnostics/client',
    );
    expect(diagnosticCalls).toHaveLength(2);
    expect(diagnosticCalls[1]![1]!.body).toBe(diagnostic);
    const calls = transport.mock.calls.length;
    listeners.get('pageshow')?.({ persisted: true });
    listeners.get('pageshow')?.({ persisted: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(transport).toHaveBeenCalledTimes(calls);
  });

  it.each([
    '/api/analytics/v2/events',
    '/api/analytics/v2/module-session',
    '/api/analytics/v2/quality',
    '/api/diagnostics/quality?retry=1',
  ])('excludes the whole telemetry family from recursive diagnostics: %s', async (path) => {
    vi.resetModules();
    vi.useFakeTimers();
    const transport = vi.fn<typeof fetch>(async () => new Response('{}', { status: 503 }));
    const browser = {
      fetch: transport,
      location: { href: 'https://asa.invalid/', origin: 'https://asa.invalid' },
      addEventListener: vi.fn(),
    };
    vi.stubGlobal('window', browser);
    vi.stubGlobal('fetch', transport);
    const { installClientDiagnostics } = await import('./client-diagnostics');
    installClientDiagnostics();
    const response = await browser.fetch(path);
    expect(response.status).toBe(503);
    expect(transport).toHaveBeenCalledOnce();
    expect(new Headers(transport.mock.calls[0]?.[1]?.headers).has('x-asa-diagnostic-module')).toBe(
      false,
    );
  });
  it('reports approved codes without project or session data and caps repeats', async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(1000000);
    const fetch = vi
      .fn()
      .mockImplementation(
        async () => new Response(JSON.stringify({ accepted: true }), { status: 202 }),
      );
    vi.stubGlobal('fetch', fetch);
    const { reportClientDiagnostic } = await import('./client-diagnostics');
    for (let i = 0; i < 100; i++) reportClientDiagnostic('editor_start_failed', 'scratch');
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    const options = fetch.mock.calls[0]![1] as RequestInit;
    expect(Object.keys(JSON.parse(options.body as string)).sort()).toEqual([
      'code',
      'eventId',
      'firstOccurredAt',
      'instanceId',
      'lastOccurredAt',
      'module',
      'occurredAt',
      'repetitionCount',
      'revision',
    ]);
    expect(JSON.parse(options.body as string).repetitionCount).toBe(100);
    for (let i = 0; i < 6; i++) {
      await vi.advanceTimersByTimeAsync(10000);
      reportClientDiagnostic('autosave_failed', 'electronics');
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(fetch.mock.calls.length).toBe(6);
    await vi.advanceTimersByTimeAsync(60_001);
    const before = fetch.mock.calls.length;
    const { beginDiagnosticContext } = await import('./client-diagnostics');
    for (let i = 0; i < 100; i++) {
      beginDiagnosticContext('scratch');
      reportClientDiagnostic('editor_start_failed', 'scratch');
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(fetch.mock.calls.length - before).toBe(8);
  });
  it('correlates a failed API request while preserving response, credentials and unrelated fetches', async () => {
    vi.resetModules();
    vi.useFakeTimers();
    const id = '10000000-0000-4000-8000-000000000001';
    const response = new Response('private project content', {
      status: 500,
      headers: { 'x-request-id': id },
    });
    const transport = vi.fn().mockResolvedValue(response);
    const browser = {
      fetch: transport,
      location: { href: 'https://asa.invalid/', origin: 'https://asa.invalid' },
      addEventListener: vi.fn(),
    };
    vi.stubGlobal('window', browser);
    vi.stubGlobal('fetch', transport);
    const { installClientDiagnostics, beginDiagnosticContext } =
      await import('./client-diagnostics');
    const end = beginDiagnosticContext('electronics', id);
    installClientDiagnostics();
    installClientDiagnostics();
    const result = await browser.fetch('/api/projects/fixture/draft', {
      method: 'PATCH',
      credentials: 'include',
      body: 'private payload',
    });
    expect(result).toBe(response);
    const init = transport.mock.calls[0]![1] as RequestInit;
    expect(init.credentials).toBe('include');
    expect(init.body).toBe('private payload');
    expect(new Headers(init.headers).get('x-asa-diagnostic-instance')).toBe(id);
    const attempt = new Headers(init.headers).get('x-asa-client-attempt-id');
    const diagnostic = JSON.parse((transport.mock.calls[1]![1] as RequestInit).body as string);
    expect(diagnostic).toMatchObject({
      code: 'request_failed',
      module: 'electronics',
      relatedRequestId: id,
      instanceId: id,
      httpStatus: 500,
      phase: 'request',
      clientAttemptId: attempt,
      operation: 'other_api',
      method: 'PATCH',
      failureKind: 'http',
    });
    expect(JSON.stringify(diagnostic)).not.toContain('private');
    await browser.fetch('https://external.invalid/api/test', { headers: { test: 'unchanged' } });
    expect(transport.mock.calls.at(-1)![1]).toEqual({ headers: { test: 'unchanged' } });
    end();
  });
  it('prunes unsafe request details before transport and persistence', async () => {
    vi.resetModules();
    vi.useFakeTimers();
    const disk: string[] = [];
    const transport = vi.fn<typeof fetch>(
      async () => new Response('{"accepted":true}', { status: 202 }),
    );
    vi.stubGlobal('window', {
      sessionStorage: {
        getItem: () => null,
        setItem: (_key: string, value: string) => disk.push(value),
      },
    });
    vi.stubGlobal('fetch', transport);
    const { reportClientDiagnostic } = await import('./client-diagnostics');
    reportClientDiagnostic('request_failed', 'electronics', {
      operation: '/api/projects/PRIVATE?token=secret',
      method: 'PRIVATE',
      failureKind: 'PRIVATE',
      clientAttemptId: 'PRIVATE',
      ...{ url: 'PRIVATE', body: 'PRIVATE', token: 'PRIVATE', userId: 'PRIVATE' },
    });
    await vi.advanceTimersByTimeAsync(0);
    const body = transport.mock.calls.find(([path]) => path === '/api/diagnostics/client')![1]!
      .body as string;
    expect(body).not.toMatch(
      /PRIVATE|secret|operation|method|failureKind|clientAttemptId|url|token|userId/,
    );
    expect(disk.join('')).not.toMatch(/PRIVATE|secret/);
  });
  it('does not throw when logging transport fails', async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    const { reportClientDiagnostic } = await import('./client-diagnostics');
    expect(() => reportClientDiagnostic('session_refresh_failed', 'auth')).not.toThrow();
    await Promise.resolve();
  });
});
