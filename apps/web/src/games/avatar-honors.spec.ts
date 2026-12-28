// @vitest-environment jsdom
import { act, StrictMode, createElement, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { AvatarMedals, useAvatarHonors } from './AvatarHonors';
import { invalidatePortalSession, pausePersonalReads } from '../portal-requests';
import { setTelemetryContext } from '../telemetry-context';
import { notifySessionLoggedOut } from '../session-fetch';
import { orderedAwards } from './HonorRings';

const request = vi.hoisted(() => vi.fn());
vi.mock('../api-call', () => ({ call: request }));

function account(accountId: string) {
  setTelemetryContext({ kind: 'account', accountId, workspaceId: 'personal' }, true, 'home');
}
function pupil(seatId: string) {
  setTelemetryContext({ kind: 'student', seatId, classId: 'room' }, true, 'home');
}

function Face({ actor }: { actor: string }) {
  const awards = useAvatarHonors(actor);
  return createElement(AvatarMedals, { awards: awards?.self });
}
it('keeps the strongest tier once per game for combined platform and class results', () => {
  expect(
    orderedAwards([
      'schulte-10',
      'chess-10',
      'checkers',
      'chess',
      'schulte-10',
      'memory-10',
      'memory',
    ]),
  ).toEqual(['chess', 'checkers', 'schulte-10', 'memory']);
});
async function events(...names: string[]) {
  await act(async () => {
    for (const name of names) window.dispatchEvent(new Event(name));
  });
}
it('defers scored awards until standings or navigation, shares each refresh and fences a previous login', async () => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement('div');
  const root = createRoot(container);
  const render = (actor: string) =>
    createElement(StrictMode, null, createElement(Face, { actor }), createElement(Face, { actor }));
  let finish!: (result: unknown) => void;
  request.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  try {
    account('former');
    await act(async () => root.render(render('account:former')));
    expect(request).toHaveBeenCalledTimes(1);
    request.mockResolvedValueOnce({ ok: true, data: { self: ['chess-10'] } });
    await act(async () => {
      pupil('current');
      root.render(render('seat:current'));
    });
    await act(async () => finish({ ok: true, data: { self: ['schulte'] } }));
    await events('game-standings-open', 'hashchange');
    expect(request).toHaveBeenCalledTimes(2);
    expect(container.querySelectorAll('.honor-chess.honor-ten')).toHaveLength(2);
    expect(container.querySelectorAll('.honor-schulte')).toHaveLength(0);
    request.mockResolvedValueOnce({ ok: true, data: { self: ['chess', 'checkers', 'schulte'] } });
    await events('network-victory', 'bot-score', 'schulte-score', 'memory-score', 'memory-score');
    expect(request).toHaveBeenCalledTimes(2);
    expect(container.querySelectorAll('.honor-chess.honor-ten')).toHaveLength(2);
    await events('game-standings-open', 'hashchange');
    expect(request).toHaveBeenCalledTimes(3);
    expect(container.querySelectorAll('svg g')).toHaveLength(6);
    expect(container.querySelectorAll('.honor-ten')).toHaveLength(0);
    request.mockRejectedValueOnce(new Error('offline'));
    await events('game-standings-open', 'hashchange');
    expect(request).toHaveBeenCalledTimes(3);
    await events('game-standings-refresh');
    expect(request).toHaveBeenCalledTimes(4);
    expect(container.querySelectorAll('svg g')).toHaveLength(6);
    request.mockResolvedValueOnce({
      ok: true,
      data: { self: ['chess', 'checkers', 'schulte', 'memory-10'] },
    });
    await events('memory-score');
    expect(request).toHaveBeenCalledTimes(4);
    await events('hashchange');
    expect(request).toHaveBeenCalledTimes(5);
    expect(container.querySelectorAll('[data-count="4"] .honor-memory.honor-ten')).toHaveLength(2);
    expect(container.querySelectorAll('.honor-memory path')).toHaveLength(0);
    expect(
      Array.from(container.querySelectorAll('svg:first-child circle')).every(
        (circle) => Number(circle.getAttribute('r')) <= 30,
      ),
    ).toBe(true);
  } finally {
    await act(async () => root.unmount());
    setTelemetryContext(null, false, 'unknown');
  }
});

it.each(['network-victory', 'bot-score', 'schulte-score', 'memory-score'])(
  'defers %s across an avatar remount and ignores a late initial response',
  async (event) => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    const root = createRoot(container);
    let finish!: (result: unknown) => void;
    request.mockReset().mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    account('player');
    const face = createElement(Face, { actor: 'account:player' });
    try {
      await act(async () => root.render(face));
      await events(event);
      await act(async () => root.render(null));
      await act(async () => root.render(face));
      expect(request).toHaveBeenCalledTimes(1);
      request.mockResolvedValueOnce({ ok: true, data: { self: ['memory'] } });
      await events('game-standings-open');
      await act(async () => finish({ ok: true, data: { self: ['chess'] } }));
      expect(request).toHaveBeenCalledTimes(2);
      expect(container.querySelector('.honor-memory')).toBeTruthy();
      expect(container.querySelector('.honor-chess')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      setTelemetryContext(null, false, 'unknown');
    }
  },
);

it('shares only pending roster reads, clears the previous session and retries a failed header after cooldown', async () => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement('div');
  const root = createRoot(container);
  function Room() {
    const data = useAvatarHonors('teacher', 'private');
    return createElement('span', null, data?.seats['member']?.[0]);
  }
  const room = createElement(StrictMode, null, createElement(Room), createElement(Room));
  request.mockReset();
  vi.useFakeTimers();
  try {
    request.mockResolvedValueOnce({ ok: true, data: { seats: { member: ['chess'] } } });
    account('owner');
    await act(async () => root.render(room));
    expect(request).toHaveBeenCalledTimes(1);
    expect(container.textContent).toBe('chesschess');
    await events('schulte-score', 'game-standings-open', 'game-standings-refresh', 'hashchange');
    expect(request).toHaveBeenCalledTimes(1);
    request.mockResolvedValueOnce({ ok: false, status: 403 });
    await act(async () => invalidatePortalSession());
    expect(container.textContent).toBe('');
    expect(request).toHaveBeenCalledTimes(2);
    request.mockResolvedValueOnce({ ok: false, status: 503 });
    await act(async () => root.render(null));
    pupil('sample');
    const face = createElement(Face, { actor: 'seat:sample' });
    await act(async () => root.render(face));
    await act(async () => root.render(null));
    await act(async () => root.render(face));
    expect(request).toHaveBeenCalledTimes(3);
    await act(async () => root.render(null));
    vi.advanceTimersByTime(10001);
    request.mockResolvedValueOnce({ ok: true, data: { self: ['chess'] } });
    await act(async () => root.render(face));
    expect(request).toHaveBeenCalledTimes(4);
  } finally {
    await act(async () => root.unmount());
    setTelemetryContext(null, false, 'unknown');
    vi.useRealTimers();
  }
});

it('does not reissue a header read when logout retires a still-mounted avatar', async () => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement('div');
  const root = createRoot(container);
  request.mockReset().mockResolvedValue({ ok: true, data: { self: ['chess'] } });
  account('leaving');
  try {
    await act(async () => root.render(createElement(Face, { actor: 'account:leaving' })));
    expect(container.querySelector('.honor-chess')).toBeTruthy();
    await events('schulte-score');
    await act(async () => {
      const hold = pausePersonalReads();
      notifySessionLoggedOut();
      hold.resume();
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.honor-chess')).toBeNull();
    await act(async () => setTelemetryContext(null, true, 'home'));
    await act(async () => account('next'));
    await events('game-standings-open', 'hashchange', 'game-standings-refresh');
    expect(request).toHaveBeenCalledTimes(1);
    await act(async () => root.render(createElement(Face, { actor: 'account:next' })));
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    setTelemetryContext(null, false, 'unknown');
  }
});

it('starts exactly one read when the portal binds its session after rendering the header', async () => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement('div');
  const root = createRoot(container);
  request.mockReset().mockResolvedValue({ ok: true, data: { self: ['checkers'] } });
  function Portal() {
    useLayoutEffect(() => account('current'), []);
    return createElement(Face, { actor: 'account:current' });
  }
  try {
    setTelemetryContext(null, false, 'unknown');
    await act(async () => root.render(createElement(Portal)));
    expect(container.querySelector('.honor-checkers')).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    setTelemetryContext(null, false, 'unknown');
  }
});
