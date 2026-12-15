import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { attachSchulteQueue, submitSchulte } from './schulte-score';
const send = vi.hoisted(() => vi.fn());
vi.mock('../api-call', () => ({ call: send }));
let stop: ReturnType<typeof attachSchulteQueue>;
const store = new Map<string, string>();
const net = { onLine: true };
const ok = { ok: true, data: { ranked: true, elapsed: 2045, best: 2045 } };
const play = (token = 'round1') =>
  submitSchulte({
    scope: 'platform',
    token,
    size: 3,
    steps: [0, 1, 2, 3, 4, 5, 6, 7, 8],
    localMs: 2000,
  });
beforeEach(() => {
  vi.useFakeTimers();
  send.mockReset();
  store.clear();
  net.onLine = true;
  vi.stubGlobal('navigator', net);
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', new EventTarget());
  vi.stubGlobal('localStorage', {
    get length() {
      return store.size;
    },
    key: (i: number) => [...store.keys()][i],
    getItem: (k: string) => store.get(k),
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  });
  stop = attachSchulteQueue('account:1');
});
afterEach(() => {
  stop?.();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('keeps offline rounds separate and flushes once only for their owner', async () => {
  net.onLine = false;
  play();
  play('round2');
  expect(store.size).toBe(2);
  stop?.();
  net.onLine = true;
  stop = attachSchulteQueue('student_seat:1');
  expect(send).not.toHaveBeenCalled();
  stop?.();
  const refresh = vi.fn();
  window.addEventListener('schulte-score', refresh);
  send.mockResolvedValue(ok);
  stop = attachSchulteQueue('account:1');
  for (let i = 0; i < 20; i++) window.dispatchEvent(new Event('online'));
  await vi.advanceTimersByTimeAsync(1);
  expect(send).toHaveBeenCalledTimes(2);
  expect(JSON.parse(send.mock.calls[0][1].body).owner).toBe('account:1');
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(store.size).toBe(0);
});
it('persists before sending, retries identical payloads on backoff and stops after acknowledgement', async () => {
  send
    .mockResolvedValueOnce({ ok: false, status: 503 })
    .mockResolvedValueOnce({ ok: true, data: null })
    .mockResolvedValue(ok);
  play();
  expect(store.size).toBe(1);
  await vi.advanceTimersByTimeAsync(14999);
  expect(send).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(30000);
  expect(store.size).toBe(1);
  await vi.advanceTimersByTimeAsync(300001);
  expect(send).toHaveBeenCalledTimes(3);
  expect(new Set(send.mock.calls.map((c) => c[1].body)).size).toBe(1);
  expect(store.size).toBe(0);
});
it('retains the original pending result on logout even if a stale request completes', async () => {
  send.mockResolvedValue(ok);
  play();
  stop?.();
  stop = attachSchulteQueue('account:2');
  await vi.advanceTimersByTimeAsync(1);
  expect(store.size).toBe(1);
  expect(send).toHaveBeenCalledTimes(1);
});
it('stops on definitive rejection and keeps storage failures in memory while offline', async () => {
  net.onLine = false;
  vi.stubGlobal('localStorage', {
    setItem() {
      throw Error('quota');
    },
  });
  play();
  send.mockResolvedValue({ ok: true, data: { ranked: false } });
  net.onLine = true;
  window.dispatchEvent(new Event('online'));
  await vi.advanceTimersByTimeAsync(600000);
  window.dispatchEvent(new Event('online'));
  expect(send).toHaveBeenCalledTimes(1);
});

it('retains a stale session response, then drains a denied scope without blocking another game', async () => {
  net.onLine = false;
  play();
  play('round2');
  send
    .mockResolvedValueOnce({ ok: false, status: 401 })
    .mockResolvedValueOnce({ ok: false, status: 403, error: { code: 'FORBIDDEN' } })
    .mockResolvedValue(ok);
  net.onLine = true;
  window.dispatchEvent(new Event('online'));
  await vi.advanceTimersByTimeAsync(1);
  expect(store.size).toBe(2);
  await vi.advanceTimersByTimeAsync(15000);
  expect(store.size).toBe(0);
  expect(send).toHaveBeenCalledTimes(3);
});
