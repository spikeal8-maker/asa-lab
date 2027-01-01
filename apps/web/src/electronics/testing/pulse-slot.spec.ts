import {
  createElectronicsAdvanceSession,
  parseElectronicsEngineDocument,
  type ElectronicsTimedState,
} from '@asa-lab/electronics/engine';
import { expect, it } from 'vitest';
import type { SolveResult } from '../../api';
import { needsExposureSlot, shouldHoldPulse } from '../led-pulse-balance';
import { LedTemporalPresentation } from '../led-temporal-presentation';

function blink(delay: number) {
  const hardware = parseElectronicsEngineDocument({
    schemaVersion: 4,
    components: [
      {
        id: 'uno',
        kind: 'visual',
        componentTypeId: 'arduino-uno',
        pinIds: ['d13', 'power-5v', 'power-3v3', 'power-gnd-1'],
        position: { x: 0, y: 0 },
        value: 5,
        stateProperties: {
          arduinoSource: `void setup(){pinMode(13,OUTPUT);}
            void loop(){digitalWrite(13,HIGH);delay(${delay});digitalWrite(13,LOW);delay(${delay});}`,
        },
      },
      {
        id: 'r',
        kind: 'resistor',
        componentTypeId: 'resistor-axial',
        pinIds: ['lead-1', 'lead-2'],
        position: { x: 60, y: 0 },
        value: 330,
      },
      {
        id: 'led',
        kind: 'led',
        componentTypeId: 'led-5mm',
        pinIds: ['anode', 'cathode'],
        position: { x: 120, y: 0 },
        value: 2,
      },
    ],
    connections: [
      ['uno', 'd13', 'r', 'lead-1'],
      ['r', 'lead-2', 'led', 'anode'],
      ['led', 'cathode', 'uno', 'power-gnd-1'],
    ].map(([a, terminal, b, pin], index) => ({
      id: 'wire' + index,
      from: { componentId: a, terminal },
      to: { componentId: b, terminal: pin },
    })),
  });
  if (!hardware.ok) throw Error(hardware.message);
  const document = hardware.document;
  const presenter = new LedTemporalPresentation();
  let state: ElectronicsTimedState | undefined;
  function accept(requestedHorizonMicroseconds: number, arrival: number) {
    const session = createElectronicsAdvanceSession(
      document,
      { requestedHorizonMicroseconds, ...(state ? { state } : {}) },
      { observeLedTemporal: true },
    );
    try {
      let result = session.step();
      for (let i = 0; !result && i < 1000; i++) result = session.step();
      if (result?.executionStatus !== 'ready') throw Error('Missing electrical result');
      state = result.state;
      const observation = result.observation!;
      presenter.accept(
        { ...observation, status: 'solved' } as SolveResult,
        observation.ledTemporal,
        arrival,
      );
    } finally {
      session.dispose();
    }
  }
  function frame(start: number, end: number, idleUntil?: number, visible = end) {
    const next = presenter.prepareFrame(start, idleUntil, true);
    if (next) expect(presenter.acknowledgeFrame(next, start)).toBe(true);
    presenter.finishOpticalFrame(end);
    presenter.confirmVisiblePulse(presenter.displayedFrame!, visible);
    const lit = presenter.sample().get('led')! > 0;
    expect(presenter.arduinoLStates().get('uno')).toBe(lit);
    return lit;
  }
  function reserve(edge: number, arrival: number) {
    accept(edge, arrival);
    const next = presenter.prepareElapsedFrame(arrival);
    expect(next?.atMicroseconds).toBe(edge);
    expect(presenter.acknowledgeFrame(next!, arrival + 500, true)).toBe(true);
  }
  accept(0, 0);
  expect(frame(0, 0)).toBe(false);
  return { presenter, accept, reserve, frame };
}

it.each([true, false])(
  'recovers a delayed first paint only with proven idle coverage (%s)',
  (idle) => {
    const { accept, reserve, frame, presenter } = blink(100);
    reserve(2, 14_300);
    expect(frame(33_000, 33_500)).toBe(true);
    for (const t of [44_400, 61_000, 78_000, 95_300]) {
      accept(t - 1500, t - 500);
      expect(frame(t, t + 200)).toBe(true);
    }
    accept(100_004, 103_700);
    expect(presenter.prepareElapsedFrame(103_700)).toBeNull();
    expect(frame(111_400, 112_900, idle ? 200_007 : undefined)).toBe(idle);
    expect(frame(128_500, 129_100)).toBe(false);
    for (const t of [145_000, 162_300, 178_000, 195_100]) {
      accept(t - 1500, t - 500);
      expect(frame(t, t + 400)).toBe(false);
    }
    accept(200_007, 205_900);
    if (idle) expect(presenter.prepareElapsedFrame(205_900)).toBeNull();
    expect(frame(211_400, 212_500, idle ? 300_009 : undefined)).toBe(!idle);
    expect(frame(227_100, 227_700)).toBe(true);
    expect(presenter.presentedMicroseconds).toBe(200_007);
    for (const t of [245_000, 262_300, 278_000, 295_100]) {
      accept(t - 1500, t - 500);
      expect(frame(t, t + 400)).toBe(true);
    }
    accept(300_009, 305_900);
    // A corrected period cannot create a fresh delay on each subsequent edge.
    expect(frame(310_000, 310_500, 400_012)).toBe(false);
    expect(presenter.reanchorCount).toBe(0);
  },
);

it('does not delay an independent LED or treat its mount as a new D13 edge', () => {
  const high = {
    edge: 2,
    wall: 33_500,
    high: true,
    visible: 0,
    duration: 0,
    skew: 0,
    paintTail: 500,
  };
  const at = (voltage: number) => ({
    completeSince: 0,
    samples: [{ atMicroseconds: 100_004, voltage }],
  });
  // Only D12 changed, D13 is still HIGH even with a small voltage drop.
  expect(needsExposureSlot(high, high, at(4.8), 100_004, 112_900)).toBe(false);
  expect(needsExposureSlot(high, high, at(0), 100_004, 112_900)).toBe(true);
  // Recommitting the same HIGH while D12 changes must not restart its period.
  const repeated = { ...high, wall: 61_200 };
  expect(needsExposureSlot(high, repeated, at(0), 100_004, 112_900)).toBe(false);
  expect(needsExposureSlot(null, repeated, at(0), 100_004, 112_900)).toBe(false);
});

it.each([28, 30])(
  'preserves a %i ms level after a missed refresh without changing the solved clock',
  (delay) => {
    const phase = delay * 1000;
    const { presenter, accept, reserve, frame } = blink(delay);
    reserve(2, 10_000);
    expect(frame(26_000, 27_300)).toBe(true);
    // One refresh completed after LOW was due but before the corresponding
    // Worker response. The display must keep HIGH until that response.
    expect(frame(phase - 200, phase + 1_400)).toBe(true);
    reserve(phase + 4, phase + 2_700);
    expect(frame(phase + 27_600, phase + 30_100)).toBe(false);
    const next = 2 * phase;
    accept(next + 7, next + 2_800);
    expect(presenter.prepareElapsedFrame(next + 2_800)).toBeNull();
    // Updating at this first compressed refresh would cut LOW by almost 20 ms.
    expect(frame(next + 10_500, next + 10_900)).toBe(false);
    expect(presenter.presentedMicroseconds).toBe(phase + 4);
    expect(frame(next + 19_900, next + 21_000)).toBe(true);
    expect(presenter.presentedMicroseconds).toBe(next + 7);
    expect(presenter.reanchorCount).toBe(0);
  },
);

it.each(['retry', 'next-frame', 'cancel', 'no-idle'] as const)(
  'uses the witnessed start of a long phase for the post-paint retry (%s)',
  (mode) => {
    const idle = mode !== 'no-idle';
    const { presenter, accept, frame } = blink(150);
    accept(2, 2500);
    expect(frame(14_200, 15_400)).toBe(true);
    function hold(from: number, until: number) {
      for (let t = from; t < until; t += 20_000) {
        accept(t - 1200, t - 500);
        frame(t, t + 300);
      }
    }
    hold(30_000, 150_000);
    accept(150_004, 152_500);
    expect(frame(174_000, 179_600)).toBe(false);
    // The following refresh is later than the confirmed paint of LOW.
    hold(187_900, 300_000);
    const edge = 300_007;
    accept(edge, edge + 2500);
    let attempts = 0;
    const early = presenter.prepareFrame(edge + 3600, idle ? 450_009 : undefined, true, () => {
      attempts++;
    });
    if (!idle) {
      expect(attempts).toBe(0);
      if (early) expect(presenter.acknowledgeFrame(early, edge + 4000)).toBe(true);
      presenter.finishOpticalFrame(edge + 6100);
      expect(presenter.prepareElapsedFrame(edge + 13_100)).toBeNull();
      expect(frame(edge + 20_100, edge + 24_000)).toBe(true);
      return;
    }
    expect(early).toBeNull();
    presenter.finishOpticalFrame(edge + 6100);
    expect(attempts).toBe(1);
    let retry = 0;
    expect(presenter.prepareElapsedFrame(edge + 6200, (delay) => (retry = delay))).toBeNull();
    expect(retry).toBe(179_600 + (edge - 150_004) - 16_667 - (edge + 6200));
    if (mode === 'next-frame') {
      expect(frame(edge + 20_100, edge + 24_000)).toBe(true);
      expect(presenter.prepareElapsedFrame(edge + 25_000)).toBeNull();
      return;
    }
    const ready = presenter.prepareElapsedFrame(edge + 13_100);
    expect(ready?.atMicroseconds).toBe(edge);
    if (mode === 'cancel') {
      presenter.cancelElapsedFrame(ready!);
      expect(presenter.acknowledgeFrame(ready!, edge + 13_500, true)).toBe(false);
      expect(frame(edge + 20_100, edge + 24_000)).toBe(true);
      return;
    }
    expect(presenter.acknowledgeFrame(ready!, edge + 13_500, true)).toBe(true);
    expect(presenter.prepareElapsedFrame(edge + 15_000)).toBeNull();
    expect(frame(edge + 20_100, edge + 24_000)).toBe(true);
    expect(presenter.reanchorCount).toBe(0);
  },
);

it('recovers the exposure lost to a late 30 ms LED observation on the next available frame', () => {
  const { accept, reserve, frame, presenter } = blink(30);
  reserve(2, 5700);
  expect(frame(19_400, 19_800)).toBe(true);
  expect(frame(23_500, 24_000)).toBe(true);
  reserve(30_004, 34_700);
  expect(frame(45_500, 46_400)).toBe(false);
  expect(frame(59_400, 60_800)).toBe(false);
  reserve(60_007, 63_200);
  expect(frame(77_800, 78_700)).toBe(true);
  accept(90_009, 92_600);
  expect(presenter.prepareElapsedFrame(92_600)).toBeNull();
  expect(frame(94_800, 95_250, undefined, 105_800)).toBe(false);
  expect(frame(108_300, 109_300)).toBe(false);
  expect(frame(122_300, 123_300)).toBe(false);
  reserve(120_012, 125_500);
  expect(frame(146_000, 146_300)).toBe(true);
  accept(150_014, 153_100);
  expect(presenter.prepareElapsedFrame(153_100)).toBeNull();
  expect(frame(165_200, 165_400)).toBe(true);
  expect(frame(171_000, 171_400)).toBe(false);
  expect(presenter.presentedMicroseconds).toBe(150_014);
  expect(presenter.reanchorCount).toBe(0);
});

it.each([true, false])(
  'balances a missed and shortened two-refresh pulse inside its measured deadline (HIGH=%s)',
  (high) => {
    const proposal = {
      last: {
        edge: 120_012,
        wall: 146_300,
        high,
        visible: 40_500,
        duration: 30_003,
        skew: high ? -19_100 : 19_100,
        paintTail: 300,
        missedRefreshGap: 21_000,
        coveredAtRefresh: false,
      },
      next: {
        edge: 150_014,
        wall: 165_200,
        high: !high,
        visible: 18_900,
        duration: 30_002,
        skew: high ? -30_200 : 30_200,
      },
      betweenFrames: false,
      elapsedAck: true,
      previousCost: 500,
      cost: 450,
      lateness: 15_186,
      frame: 16_667,
    };
    expect(shouldHoldPulse(proposal)).toBe(true);
    expect(shouldHoldPulse({ ...proposal, lateness: 16_400 })).toBe(false);
    expect(shouldHoldPulse({ ...proposal, cost: 1800 })).toBe(false);
    expect(
      shouldHoldPulse({ ...proposal, last: { ...proposal.last, coveredAtRefresh: true } }),
    ).toBe(false);
    expect(shouldHoldPulse({ ...proposal, next: { ...proposal.next, skew: 0 } })).toBe(false);
  },
);

it('protects a covered edge if the next transition would overcorrect the exposure', () => {
  const { presenter, accept, frame } = blink(30);
  accept(2, 10_000);
  const high = presenter.prepareElapsedFrame(10_000)!;
  expect(presenter.acknowledgeFrame(high, 10_500, true)).toBe(true);
  expect(frame(26_000, 27_300)).toBe(true);
  // LOW was already solved. The current refresh began just before its edge.
  accept(30_004, 29_600);
  expect(frame(29_800, 31_400)).toBe(true);
  const low = presenter.prepareElapsedFrame(32_700)!;
  expect(presenter.acknowledgeFrame(low, 33_200, true)).toBe(true);
  expect(frame(57_600, 60_100)).toBe(false);
  accept(60_007, 62_800);
  expect(presenter.prepareElapsedFrame(62_800)).toBeNull();
  expect(frame(70_500, 70_900)).toBe(false);
  expect(frame(79_900, 81_000)).toBe(true);
  expect(presenter.presentedMicroseconds).toBe(60_007);
});

it.each([29_900, 30_003])(
  'keeps the normal deadline when the previous slot ended at %i µs before LOW',
  (end) => {
    const { presenter, accept, reserve, frame } = blink(30);
    reserve(2, 10_000);
    expect(frame(26_000, 27_300)).toBe(true);
    expect(frame(29_800, end)).toBe(true);
    reserve(30_004, 32_700);
    expect(frame(57_600, 60_100)).toBe(false);
    accept(60_007, 62_800);
    expect(presenter.prepareElapsedFrame(62_800)).toBeNull();
    expect(frame(70_500, 70_900)).toBe(true);
    expect(presenter.presentedMicroseconds).toBe(60_007);
  },
);

it.each([false, true])('uses a missed slot only inside the measured deadline (HIGH=%s)', (high) => {
  // A 32.8 ms phase followed by 10.3 ms would compress a 60 ms period,
  // even when earlier cycles make integrated light seem balanced.
  const proposal = {
    last: {
      edge: 30_004,
      wall: 60_100,
      high,
      visible: 32_800,
      duration: 30_002,
      skew: high ? 25_000 : -25_000,
      paintTail: 2_500,
      missedRefreshGap: 26_200,
    },
    next: {
      edge: 60_007,
      wall: 70_400,
      high: !high,
      visible: 10_300,
      duration: 30_003,
      skew: high ? 5_297 : -5_297,
    },
    betweenFrames: false,
    elapsedAck: true,
    previousCost: 1_000,
    cost: 1_000,
    lateness: 10_393,
    frame: 16_667,
  };
  expect(shouldHoldPulse(proposal)).toBe(true);
  const covered = { ...proposal.last, coveredAtRefresh: true };
  expect(shouldHoldPulse({ ...proposal, last: covered })).toBe(false);
  expect(
    shouldHoldPulse({
      ...proposal,
      last: { ...covered, skew: high ? 2_800 : -2_800 },
      next: { ...proposal.next, skew: high ? -16_900 : 16_900 },
    }),
  ).toBe(true);
  expect(shouldHoldPulse({ ...proposal, lateness: 14_167 })).toBe(false);
  expect(shouldHoldPulse({ ...proposal, cost: 7_000 })).toBe(false);
  expect(
    shouldHoldPulse({ ...proposal, last: { ...proposal.last, missedRefreshGap: 16_667 } }),
  ).toBe(false);
});

it.each([
  [12, 402_700, 404_200, true],
  [11, 402_700, 404_200, false],
  [12, 399_700, 404_200, false],
  [12, 402_700, 412_000, false],
] as const)(
  'uses only a completed steady slot (%i refreshes, last %i, arrival %i)',
  (slots, last, arrival, ready) => {
    const { presenter, accept, frame } = blink(200);
    accept(2, 4_000);
    expect(frame(6_000, 7_000)).toBe(true);
    for (let t = 20_000; t <= 200_000; t += 20_000) {
      accept(t, t);
      expect(frame(t, t + 300)).toBe(true);
    }
    accept(200_004, 203_000);
    expect(frame(229_500, 239_400)).toBe(false);
    for (let i = 1; i < slots; i++) {
      const raf = Math.floor(229_500 + (i * (last - 229_500)) / (slots - 1));
      const at = Math.min(399_000, raf - 1000);
      accept(at, raf - 500);
      expect(frame(raf, raf + 400)).toBe(false);
    }
    accept(400_007, arrival);
    const next = presenter.prepareElapsedFrame(arrival);
    expect(!!next).toBe(ready);
    expect(presenter.sample().get('led')).toBe(0);
    if (next) {
      expect(next.atMicroseconds).toBe(400_007);
      expect(presenter.acknowledgeFrame(next, arrival + 500, true)).toBe(true);
      expect(frame(419_200, 420_400)).toBe(true);
    }
    expect(presenter.reanchorCount).toBe(0);
  },
);

it.each([
  [300_009, 203_600, false],
  [undefined, 203_600, true],
  [210_000, 203_600, true],
  [300_009, 212_000, true],
] as const)(
  'protects the visible part of a reserved level when idle through %s at %i',
  (idleUntil, now, high) => {
    const { accept, reserve, frame, presenter } = blink(100);
    reserve(2, 7_300);
    expect(frame(21_300, 22_000)).toBe(true);
    for (const t of [38_000, 54_000, 71_000, 87_000, 104_000]) {
      accept(Math.min(t - 1000, 99_000), t - 500);
      expect(frame(t, t + 400)).toBe(true);
    }
    reserve(100_004, 107_100);
    for (const t of [120_900, 137_000, 154_000, 170_200, 187_600]) {
      accept(t - 1000, t - 500);
      expect(frame(t, t + 300)).toBe(false);
    }
    accept(200_007, 203_200);
    expect(frame(now, now + 600, idleUntil)).toBe(high);
    if (!high) {
      expect(presenter.presentedMicroseconds).toBeLessThan(200_007);
      expect(frame(220_700, 221_000, idleUntil)).toBe(true);
      expect(presenter.presentedMicroseconds).toBe(200_007);
    }
  },
);
