import type { PointerEvent } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PotentiometerGesture,
  PotentiometerMotion,
  trackStageBounds,
} from '../potentiometer-motion';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function setup() {
  let clock: number | undefined = 0;
  let frame = 0;
  let time = 0;
  const callbacks = new Map<number, FrameRequestCallback>();
  vi.spyOn(performance, 'now').mockImplementation(() => time);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    callbacks.set(++frame, cb);
    return frame;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => callbacks.delete(id));
  const seen: number[] = [];
  const motion = new PotentiometerMotion(
    (v) => seen.push(v),
    () => clock,
  );
  return {
    motion,
    seen,
    callbacks,
    tick(ms: number, committed?: number) {
      time += ms;
      clock = committed;
      const next = [...callbacks.values()];
      callbacks.clear();
      next.forEach((cb) => cb(time));
    },
  };
}

describe('physical potentiometer stops', () => {
  it.each([0, 1])('keeps the %i stop when the browser coalesces the return', (stop) => {
    const { seen, motion, tick, callbacks } = setup();
    motion.sample(0.5);
    motion.sample(0.8, [0.55, stop, 0.8]);
    tick(35, 25000);
    motion.sample(0.7);
    motion.sample(0.6);
    tick(20, 25000);
    expect(seen).toEqual([0.5, stop]);
    tick(15, 50000);
    expect(seen).toEqual([0.5, stop, 0.6]);
    expect(callbacks.size).toBe(0);
  });
  it('normalizes subpixel roundoff only and preserves the release sample', () => {
    const { seen, motion, tick } = setup();
    motion.sample(0.999);
    motion.sample(0.9999998);
    motion.sample(0.83);
    motion.finish(0.73);
    tick(20, 5000);
    expect(seen).toEqual([0.999, 1]);
    tick(30, 25000);
    expect(seen).toEqual([0.999, 1, 0.73]);
  });
  it('lets an opposite physical stop preempt a pending return and cancels stale frames', () => {
    const { seen, motion, tick, callbacks } = setup();
    motion.sample(1);
    motion.sample(0.91);
    motion.sample(0);
    motion.sample(0.04);
    motion.cancel();
    tick(120, 50000);
    expect(seen).toEqual([1, 0]);
    expect(callbacks.size).toBe(0);
  });
  it('bounds the wait for a stalled frame and skips holding explicitly paced motion', () => {
    const { seen, motion, tick } = setup();
    motion.sample(0);
    motion.sample(0.1);
    tick(105, 0);
    tick(1, undefined);
    motion.sample(0.94, [1, 0.94]);
    motion.sample(1);
    motion.finish(0.55);
    expect(seen).toEqual([0, 0.1, 0.94, 1, 0.55]);
  });
  it('reuses layout during drag, invalidates on resize or scroll, releases listeners', () => {
    const target = new EventTarget();
    vi.stubGlobal('window', target);
    const stage = { getBoundingClientRect: vi.fn(() => ({ left: 31 })) };
    const bounds = trackStageBounds(stage as unknown as SVGSVGElement);
    bounds.read();
    bounds.read();
    expect(stage.getBoundingClientRect).toHaveBeenCalledTimes(1);
    for (const event of ['scroll', 'resize']) {
      target.dispatchEvent(new Event(event));
      bounds.read();
    }
    expect(stage.getBoundingClientRect).toHaveBeenCalledTimes(3);
    bounds.release();
    target.dispatchEvent(new Event('resize'));
    bounds.read();
    expect(stage.getBoundingClientRect).toHaveBeenCalledTimes(3);
  });
});

// Fixed physical centre, independent of the production artwork dimensions.
vi.mock('../component-catalog', () => ({
  catalogEntry: () => ({ physicalSizeMm: { width: 1, height: 1 } }),
  componentPointPosition: () => ({ x: 0, y: 0 }),
}));

function releasedKnob() {
  const { callbacks, seen, tick } = setup();
  vi.stubGlobal('window', new EventTarget());
  const gesture = new PotentiometerGesture();
  const stage = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1600, height: 980 }),
    setPointerCapture: vi.fn(),
  } as unknown as SVGSVGElement;
  const start = (id: string, output: number[]) =>
    gesture.start(
      stage,
      { pointerId: 1 } as PointerEvent<SVGCircleElement>,
      { id, kind: 'potentiometer', position: { x: 0, y: 0 }, value: 10000 },
      { x: 10, y: 10 },
      (v) => output.push(v),
      () => 0,
    );
  start('one', seen);
  gesture.finish(
    { type: 'pointerup', pointerId: 1, clientX: 0, clientY: -10 } as PointerEvent<SVGSVGElement>,
    { x: 0, y: 0, zoom: 1 },
  );
  expect(seen).toEqual([1]);
  return { gesture, seen, callbacks, tick, start };
}

it('retains the released position of the first control when another knob starts', () => {
  const { gesture, seen, start, tick } = releasedKnob();
  const second: number[] = [];
  start('two', second);
  tick(110, 25000);
  expect(seen).toEqual([1, 0.5]);
  expect(second).toEqual([1]);
  gesture.cancel();
});
it('settles a deferred release before a more recent slider edit', () => {
  const { gesture, seen, tick, callbacks } = releasedKnob();
  gesture.settle();
  seen.push(0.3);
  tick(110, 25000);
  expect(seen).toEqual([1, 0.5, 0.3]);
  expect(callbacks.size).toBe(0);
});
it('discards a deferred release on a simulation reset', () => {
  const { gesture, seen, tick, callbacks } = releasedKnob();
  gesture.cancel();
  tick(110, 25000);
  expect(seen).toEqual([1]);
  expect(callbacks.size).toBe(0);
});
