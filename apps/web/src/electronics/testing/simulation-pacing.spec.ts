import { describe, expect, it, vi } from 'vitest';
import { ArduinoHostWake, SimulationPacing } from '../simulation-pacing';

describe('Arduino poll at a paint boundary', () => {
  it('leaves a distant idle poll armed, but services the real deadline, input and late wake once', () => {
    const dispatch = vi.fn();
    const clock = {
      confirmedIdleUntilMicroseconds: 10_000_004 as number | undefined,
      committedHorizonMicroseconds: 1_000,
    };
    let now = 0;
    vi.useFakeTimers();
    vi.stubGlobal('window', { performance: { now: () => now }, setTimeout, clearTimeout });
    try {
      const wake = new ArduinoHostWake();
      wake.arm(0, 26_000, 1_000, dispatch);
      now = 28.6;
      wake.dispatchDue(clock);
      expect(dispatch).not.toHaveBeenCalled();
      vi.advanceTimersByTime(26);
      expect(dispatch).toHaveBeenCalledTimes(1);
      for (const [idle, wall] of [
        [51_000, 51],
        [undefined, 52],
        [10_000_004, 10_020],
      ] as const) {
        now = 30;
        clock.confirmedIdleUntilMicroseconds = idle;
        wake.arm(0, 51_000, 26_000, dispatch);
        now = wall;
        wake.dispatchDue(clock);
        expect(vi.getTimerCount()).toBe(0);
      }
      expect(dispatch).toHaveBeenCalledTimes(4);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});

describe('session host pacing adapter', () => {
  it.each([0.1, 0.5, 1, 2, 10])(
    'scales demand at rate %s and reanchors without old wall catch-up',
    (rate) => {
      const pace = new SimulationPacing();
      pace.request(rate);
      pace.reanchor(5000, 100000);
      expect(pace.horizon(110000, 5000)).toBe(5000 + Math.floor(10000 * rate));
      pace.request(0);
      pace.settlePause();
      expect(pace.horizon(999999999, 5000)).toBeNull();
      expect(pace.read().lastNonZero).toBe(rate);
      pace.request(rate);
      pace.reanchor(7000, 999999999);
      expect(pace.horizon(999999999, 7000)).toBe(7000);
      expect(pace.horizon(1000000999, 7000)).toBe(7000 + 1000 * rate);
    },
  );
  it('preserves untouched default routing and rejects nonfinite or unsupported rates', () => {
    const pace = new SimulationPacing();
    expect(pace.explicit).toBe(false);
    for (const rate of [NaN, Infinity, -1, 0.15, 11]) expect(pace.request(rate)).toBe(false);
    expect(pace.read()).toEqual({ rate: 1, lastNonZero: 1, phase: 'running' });
  });
  it('never backdates demand when an old accepted response is ahead of the new slow anchor', () => {
    const pace = new SimulationPacing();
    pace.request(0.1);
    pace.reanchor(1000, 10000);
    expect(pace.horizon(11000, 25000)).toBe(25000);
    pace.reanchor(25000, 11000);
    pace.request(10);
    expect(pace.horizon(12000, 25000)).toBe(35000);
  });
});
