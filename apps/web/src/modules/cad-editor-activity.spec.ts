// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { observeCadEditor } from './cad-editor-activity';

const projectId = 'c0d8c733-7856-4b9d-9f4f-4d70ce4a5918';
const path = '/cad/projects/' + projectId;
const receipt = '/api/projects/' + projectId + '/editor-opened';
const start = '/api/analytics/v1/module-session/start';
const touch = '/api/analytics/v1/module-session/touch';
const send = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () =>
  Response.json({ accepted: true }, { status: 202 }),
);
const paths = () => send.mock.calls.map(([url]) => url);
const body = (index: number) => JSON.parse(send.mock.calls[index]![1].body as string);
let stop: (() => void) | undefined;

function workspace(kind: string, mode = 'kompas') {
  document.body.innerHTML = '<div class="asa-editor-root"><main class="cad-app"></main></div>';
  document.querySelector<HTMLElement>('.asa-editor-root')!.dataset.mode = mode;
  document.querySelector<HTMLElement>('.cad-app')!.dataset.documentKind = kind;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  vi.stubGlobal('fetch', send);
  history.replaceState(null, '', path + '?editor=kompas');
});
afterEach(() => {
  stop?.();
  stop = undefined;
  document.body.replaceChildren();
  history.replaceState(null, '', '/');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  send.mockClear();
});

describe('hosted CAD editor measurement', () => {
  it.each([
    '/cad/view/' + projectId,
    '/cad/projects/invalid',
    '/cad/projects/' + projectId + '/preview',
    '/#/projects',
  ])('does not count a viewer or non-editor path %s', async (url) => {
    history.replaceState(null, '', url);
    workspace('part');
    stop = observeCadEditor();
    window.dispatchEvent(new Event('pointerdown'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(paths()).toEqual([]);
  });

  it.each(['part', 'drawing', 'assembly'])(
    'waits for a loaded %s without counting an idle tab or mode changes',
    async (kind) => {
      stop = observeCadEditor();
      document.body.innerHTML =
        '<div class="asa-editor-root" data-mode="fusion"><div class="cad-startup" role="alert"></div></div>';
      window.dispatchEvent(new Event('pointerdown'));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(paths()).toEqual([]);
      workspace(kind);
      await vi.advanceTimersByTimeAsync(0);
      expect(paths()).toEqual([receipt]);
      expect(body(0)).toEqual({ openId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
      workspace(kind, 'fusion');
      window.dispatchEvent(new MouseEvent('pointermove', { buttons: 0 }));
      await vi.advanceTimersByTimeAsync(120_000);
      expect(paths()).toEqual([receipt]);
    },
  );

  it.each([true, false])(
    'tracks a quick return separately only after an accepted start (%s)',
    async (accepted) => {
      workspace('drawing');
      stop = observeCadEditor();
      await vi.advanceTimersByTimeAsync(0);
      send.mockResolvedValueOnce(Response.json({ accepted }, { status: 202 }));
      const visibility = vi.spyOn(document, 'visibilityState', 'get');
      window.dispatchEvent(new Event('pointerdown'));
      await vi.advanceTimersByTimeAsync(7000);
      visibility.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(2000);
      visibility.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      expect(paths().filter((url) => url === start)).toHaveLength(1);
      window.dispatchEvent(new Event('keydown'));
      await vi.advanceTimersByTimeAsync(19_000);
      window.dispatchEvent(new Event('pagehide'));
      if (!accepted) {
        expect(paths()).toEqual([receipt, start]);
        return;
      }
      expect(paths()).toEqual([receipt, start, touch, start, touch]);
      expect(body(3).sessionId).not.toBe(body(1).sessionId);
      expect(body(2)).toEqual({ sessionId: body(1).sessionId, closed: true });
      expect(body(4)).toEqual({ sessionId: body(3).sessionId, closed: true });
    },
  );

  it('does not postpone active time by a full period when start takes a network round trip', async () => {
    workspace('part');
    stop = observeCadEditor();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(7200);
    send.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      return Response.json({ accepted: true }, { status: 202 });
    });
    window.dispatchEvent(new Event('keydown'));
    await vi.advanceTimersByTimeAsync(20_000);
    window.dispatchEvent(new Event('keydown'));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(paths()).toEqual([receipt, start, touch]);
    expect(body(2)).toEqual({ sessionId: body(1).sessionId, closed: false });
  });

  it('ignores background input, closes on idle or pagehide, and resumes without another opening', async () => {
    workspace('part', 'vassalite');
    stop = observeCadEditor();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    window.dispatchEvent(new Event('wheel'));
    await vi.advanceTimersByTimeAsync(0);
    expect(paths()).toEqual([receipt]);
    visibility.mockReturnValue('visible');
    window.dispatchEvent(new MouseEvent('pointermove', { buttons: 1 }));
    await vi.advanceTimersByTimeAsync(20_000);
    window.dispatchEvent(new Event('wheel'));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(paths()).toEqual([receipt, start, touch, touch]);
    expect(body(1)).toEqual({ moduleKey: 'cad', projectId, sessionId: expect.any(String) });
    expect(body(2)).toEqual({ sessionId: body(1).sessionId, closed: false });
    expect(body(3)).toEqual({ sessionId: body(1).sessionId, closed: true });
    window.dispatchEvent(new Event('keydown'));
    await vi.advanceTimersByTimeAsync(6000);
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(paths()).toEqual([receipt, start, touch, touch, start, touch]);
    expect(body(4).sessionId).not.toBe(body(1).sessionId);
    expect(body(5)).toEqual({ sessionId: body(4).sessionId, closed: true });
    expect(send.mock.calls[5]?.[1]).toMatchObject({ keepalive: true });
  });
});
