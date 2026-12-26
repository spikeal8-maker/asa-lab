// @vitest-environment jsdom
import { act, StrictMode, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { AvatarMedals, useAvatarHonors } from './AvatarHonors';
import { invalidatePortalSession } from '../portal-requests';
import { orderedAwards } from './HonorRings';

const request = vi.hoisted(() => vi.fn());
vi.mock('../api-call', () => ({ call: request }));

function Face({ actor }: { actor: string }) {
  const awards = useAvatarHonors(actor);
  return createElement(AvatarMedals, { awards: awards?.self });
}
it('keeps the strongest tier once per game for combined platform and class results', () => {
  expect(orderedAwards(['schulte-10', 'chess-10', 'checkers', 'chess', 'schulte-10'])).toEqual([
    'chess',
    'checkers',
    'schulte-10',
  ]);
});
it('shares a read across the portal, refreshes after a scored win, and fences a previous login', async () => {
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
    await act(async () => root.render(render('account:former')));
    expect(request).toHaveBeenCalledTimes(1);
    request.mockResolvedValueOnce({ ok: true, data: { self: ['chess-10'] } });
    await act(async () => root.render(render('seat:current')));
    await act(async () => finish({ ok: true, data: { self: ['schulte'] } }));
    expect(container.querySelectorAll('.honor-chess.honor-ten')).toHaveLength(2);
    expect(container.querySelectorAll('.honor-schulte')).toHaveLength(0);
    request.mockResolvedValueOnce({ ok: true, data: { self: ['chess', 'checkers', 'schulte'] } });
    await act(async () => {
      window.dispatchEvent(new Event('network-victory'));
    });
    expect(request).toHaveBeenCalledTimes(3);
    expect(container.querySelectorAll('svg g')).toHaveLength(6);
    expect(container.querySelectorAll('.honor-ten')).toHaveLength(0);
    request.mockRejectedValueOnce(new Error('offline'));
    await act(async () => {
      window.dispatchEvent(new Event('bot-score'));
    });
    expect(container.querySelectorAll('svg g')).toHaveLength(6);
  } finally {
    await act(async () => root.unmount());
  }
});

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
    await act(async () => root.render(room));
    expect(request).toHaveBeenCalledTimes(1);
    expect(container.textContent).toBe('chesschess');
    request.mockResolvedValueOnce({ ok: false, status: 403 });
    await act(async () => invalidatePortalSession());
    expect(container.textContent).toBe('');
    expect(request).toHaveBeenCalledTimes(2);
    request.mockResolvedValueOnce({ ok: false, status: 503 });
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
    vi.useRealTimers();
  }
});
