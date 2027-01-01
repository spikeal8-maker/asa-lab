/* @vitest-environment jsdom */
import { expect, it, vi } from 'vitest';
import type { ElectronicsLedTemporalObservation } from '@asa-lab/electronics/engine';
import { LedTemporalPresentation } from '../led-temporal-presentation';
import { SimulationPacing } from '../simulation-pacing';
import { createLiveHostClock, WorkbenchClock } from '../worker-clock';

it('keeps scan time independent of paint and restores the optical ceiling for a mixed LED and explicit playback', () => {
  const now = vi.spyOn(window.performance, 'now').mockReturnValue(500);
  try {
    const pace = new SimulationPacing();
    const clock = new WorkbenchClock(pace, new LedTemporalPresentation(), { current: null });
    const live = clock.session(() => true);
    const history = (withLed: boolean) =>
      ({
        sevenSegments: [{}],
        components: withLed ? [{}] : [],
      }) as unknown as ElectronicsLedTemporalObservation;
    expect(clock.read()).toBeNull();
    clock.startedAt = 100;
    clock.offset = 2000;
    clock.observe('electrothermal-v1', history(false));
    expect(live.enabled()).toBe(true);
    expect(clock.read()).toBe(402000);
    clock.overrides = { pot: clock.gesture('pot', 0.5, 403) };
    expect(live.wiperTime('pot')).toBe(303000);
    clock.observe('electrothermal-v1', history(true));
    expect(live.enabled()).toBe(false);
    expect(live.wiperTime('pot')).toBeUndefined();
    expect(clock.read()).toBe(52000);
    clock.observe('electrothermal-v1', history(false));
    pace.request(1);
    expect(live.enabled()).toBe(false);
    expect(clock.read()).toBe(52000);
    pace.request(0);
    expect(clock.read()).toBeNull();
    clock.reset();
    expect(clock.read(true)).toBeNull();
  } finally {
    now.mockRestore();
  }
});

it.each([
  [false, 101999, undefined, undefined],
  [false, 102000, 75000, 100000],
  [true, 102000, 75000, undefined],
  [true, 126999, 75000, undefined],
  [true, 127000, 75000, 125000],
  [false, 127000, 75000, 125000],
  [true, 176999, 75000, 125000],
  [false, 177000, 75000, 175000],
  [true, 3000000, 75000, 175000],
  [true, 62100, 60100, undefined],
  [true, 51000, undefined, undefined],
] as const)(
  'uses only elapsed time for scan=%s at %i including an offset',
  (scan, elapsed, clockEnd, warmThrough) => {
    const clock = createLiveHostClock({
      enabled: () => true,
      elapsed: () => elapsed,
      wiperTime: () => undefined,
      wiperOrder: () => undefined,
    });
    expect(clock.window(scan, 2000, 50000, 25000)).toEqual({ clockEnd, warmThrough });
  },
);
