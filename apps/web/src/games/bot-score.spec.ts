import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { attachWinQueue, submitBotWin } from './bot-score';
const send = vi.hoisted(() => vi.fn());
vi.mock('../api-call', () => ({ call: send }));
let stop: ReturnType<typeof attachWinQueue>;
const store = new Map<string, string>();
const net = { onLine: true };
const ok = { ok: true, data: { points: 3, added: true } };
const win = () => submitBotWin('chess', 'bot', true, ['e2e4']);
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
  stop = attachWinQueue('account:1');
});
afterEach(() => {
  stop?.();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
it('restores offline wins only for the original account', async () => {
  net.onLine = false;
  expect(await win()).toContain('сохранена');
  stop?.();
  stop = attachWinQueue('account:2');
  net.onLine = true;
  window.dispatchEvent(new Event('online'));
  expect(send).not.toHaveBeenCalled();
  stop?.();
  send.mockResolvedValue(ok);
  stop = attachWinQueue('account:1');
  await vi.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenCalledTimes(1);
  expect(JSON.parse(send.mock.calls[0][1].body)).toMatchObject({
    owner: 'account:1',
    moves: ['e2e4'],
  });
  expect(store.size).toBe(0);
});
it('keeps the replay after a lost reply and clears the duplicate on acknowledgement', async () => {
  send
    .mockResolvedValueOnce({ ok: false, status: 0 })
    .mockResolvedValueOnce({ ...ok, data: { points: 3, added: false } });
  await win();
  expect(store.size).toBe(1);
  window.dispatchEvent(new Event('online'));
  await vi.advanceTimersByTimeAsync(60000);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0][1].body).toBe(send.mock.calls[1][1].body);
  expect(store.size).toBe(0);
});
it('backs off through repeated outages without abandoning a win', async () => {
  send.mockResolvedValue({ ok: false, status: 503 });
  await win();
  await vi.advanceTimersByTimeAsync(35000);
  expect(send).toHaveBeenCalledTimes(4);
  expect(store.size).toBe(1);
  send.mockResolvedValue(ok);
  await vi.advanceTimersByTimeAsync(40000);
  expect(store.size).toBe(0);
});
it('stops retrying a rejected replay', async () => {
  send.mockResolvedValue({ ok: true, data: { points: 0, added: false } });
  expect(await win()).toContain('не подтвердил');
  expect(store.size).toBe(0);
});

it('retains the local copy if a proxy returned an empty success', async () => {
  send.mockResolvedValueOnce({ ok: true, data: null }).mockResolvedValueOnce(ok);
  await win();
  expect(store.size).toBe(1);
  await vi.advanceTimersByTimeAsync(5000);
  expect(store.size).toBe(0);
});
it('warns when private storage fails and still retries in the tab', async () => {
  net.onLine = false;
  vi.stubGlobal('localStorage', {
    setItem() {
      throw Error('quota');
    },
  });
  expect(await win()).toContain('Оставьте вкладку');
  send.mockResolvedValue(ok);
  net.onLine = true;
  window.dispatchEvent(new Event('online'));
  await vi.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenCalledTimes(1);
});

it('coalesces restored results into a single leaderboard refresh per changed game', async () => {
  net.onLine = false;
  await win();
  await win();
  await submitBotWin('checkers', 'iskra', true, ['a3-b4']);
  const refresh: string[] = [];
  window.addEventListener('bot-score', (e) => refresh.push((e as CustomEvent<string>).detail));
  send.mockResolvedValue(ok);
  net.onLine = true;
  window.dispatchEvent(new Event('online'));
  await vi.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenCalledTimes(3);
  expect(refresh.sort()).toEqual(['checkers', 'chess']);
  send.mockResolvedValue({ ...ok, data: { points: 3, added: false } });
  await win();
  expect(refresh).toHaveLength(2);
});
