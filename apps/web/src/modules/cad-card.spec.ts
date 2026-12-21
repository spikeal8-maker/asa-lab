// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bindCadCard, type Mount } from './cad-card';

const disposers: (() => void)[] = [];
let intersect: (state: boolean) => void;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', () => Object.assign(new EventTarget(), { matches: false }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(fn: (entries: { isIntersecting: boolean }[]) => void) {
        intersect = (state) => fn([{ isIntersecting: state }]);
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Read = (signal: AbortSignal) => Promise<unknown>;

function card(read: Read) {
  const card = document.createElement('div'),
    parent = document.createElement('div'),
    host = document.createElement('div');
  card.className = 'project-card';
  card.append(parent);
  parent.append(host);
  document.body.append(card);
  parent.getBoundingClientRect = () => new DOMRect(0, 0, 200, 160);
  const release = vi.fn(),
    start = vi.fn(),
    point = vi.fn(),
    close = vi.fn();
  const warm = vi.fn(() => Object.assign(release, { done: Promise.resolve() }));
  const mount: Mount = Object.assign(
    (...args: Parameters<Mount>) => {
      start(args[1]);
      queueMicrotask(args[2].ready);
      return { dispose: close, point };
    },
    { warm },
  );
  disposers.push(bindCadCard(parent, host, async () => mount, read));
  const pointer = (event: string) =>
    card.dispatchEvent(
      Object.assign(new MouseEvent('pointer' + event, { clientX: 91, clientY: 70 }), {
        pointerType: 'mouse',
      }),
    );
  return { host, start, point, close, warm, pointer };
}

it('warms visible cards, shares the read and animates without further cursor motion', async () => {
  const part = { kind: 'part' };
  const read = vi.fn(async () => part);
  const c = card(read);
  await vi.advanceTimersByTimeAsync(180);
  expect(read).not.toHaveBeenCalled();
  intersect(true);
  await vi.advanceTimersByTimeAsync(160);
  expect(c.warm).toHaveBeenCalledWith(part);
  expect(c.start).not.toHaveBeenCalled();
  c.pointer('enter');
  await vi.advanceTimersByTimeAsync(530);
  expect(read).toHaveBeenCalledTimes(1);
  expect(c.start).toHaveBeenCalledWith(part);
  expect(c.host.classList.contains('is-ready')).toBe(true);
  expect(c.point.mock.calls.length).toBeGreaterThan(2);
  c.pointer('leave');
  expect(c.close).toHaveBeenCalledOnce();
  expect(c.host.classList.contains('is-ready')).toBe(false);
});
it('keeps a static sheet in place on hover', async () => {
  const c = card(async () => ({ kind: 'drawing' }));
  intersect(true);
  c.pointer('enter');
  await vi.advanceTimersByTimeAsync(390);
  expect(c.start).not.toHaveBeenCalled();
  expect(c.host.childNodes.length).toBe(0);
});
it('drops an in-flight authorised read when the card leaves view', async () => {
  let signal: AbortSignal | undefined;
  let resolve!: (data: unknown) => void;
  const c = card((s) => {
    signal = s;
    return new Promise((r) => {
      resolve = r;
    });
  });
  intersect(true);
  await vi.advanceTimersByTimeAsync(200);
  intersect(false);
  expect(signal?.aborted).toBe(true);
  resolve({ kind: 'part' });
  await vi.advanceTimersByTimeAsync(20);
  expect(c.warm).not.toHaveBeenCalled();
  expect(c.start).not.toHaveBeenCalled();
});

it('frees both warm slots after 4 s even when reads ignore abort, then accepts a fresh hover', async () => {
  const part = { kind: 'part' };
  const stalled = vi.fn<Read>(() => new Promise<unknown>(() => {}));
  const first = card(stalled);
  intersect(true);
  card(stalled);
  intersect(true);
  const third = card(async () => part);
  intersect(true);
  await vi.advanceTimersByTimeAsync(120 + 3999);
  expect(stalled).toHaveBeenCalledTimes(2);
  expect(stalled.mock.calls.every(([signal]) => !signal.aborted)).toBe(true);
  expect(third.warm).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(stalled.mock.calls.every(([signal]) => signal.aborted)).toBe(true);
  expect(third.warm).toHaveBeenCalledWith(part);
  stalled.mockResolvedValueOnce(part);
  first.pointer('enter');
  await vi.advanceTimersByTimeAsync(100);
  expect(stalled).toHaveBeenCalledTimes(3);
  expect(first.start).toHaveBeenCalledWith(part);
});

it('retries a stalled hover once and ignores its late result on this and the next hover', async () => {
  const fresh = { kind: 'part', revision: 2 };
  let late!: (result: unknown) => void;
  const read = vi.fn<Read>(async () => fresh);
  read.mockImplementationOnce(() => new Promise((resolve) => (late = resolve)));
  const c = card(read);
  intersect(true);
  c.pointer('enter');
  await vi.advanceTimersByTimeAsync(4100);
  expect(read).toHaveBeenCalledTimes(2);
  expect(read.mock.calls[0][0].aborted).toBe(true);
  expect(c.start.mock.calls).toEqual([[fresh]]);
  late({ kind: 'part', revision: 1 });
  await vi.advanceTimersByTimeAsync(50);
  c.pointer('leave');
  c.pointer('enter');
  await vi.advanceTimersByTimeAsync(100);
  expect(read).toHaveBeenCalledTimes(2);
  expect(c.start.mock.calls).toEqual([[fresh], [fresh]]);
});

it('never retries a denial or abandoned hover and limits repeated timeouts to one retry', async () => {
  const denied = vi.fn(async () => undefined);
  const first = card(denied);
  intersect(true);
  first.pointer('enter');
  await vi.advanceTimersByTimeAsync(4500);
  expect(denied).toHaveBeenCalledOnce();
  first.pointer('leave');
  const pending = vi.fn(() => new Promise<unknown>(() => {}));
  const second = card(pending);
  intersect(true);
  second.pointer('enter');
  await vi.advanceTimersByTimeAsync(200);
  second.pointer('leave');
  await vi.advanceTimersByTimeAsync(4500);
  expect(pending).toHaveBeenCalledOnce();
  second.pointer('enter');
  await vi.advanceTimersByTimeAsync(9000);
  expect(pending).toHaveBeenCalledTimes(3);
  expect(second.start).not.toHaveBeenCalled();
});
