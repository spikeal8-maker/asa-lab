import { describe, expect, it } from 'vitest';
import { createReadStream, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import {
  createElectronicsAdvanceSession,
  parseElectronicsEngineDocument,
  type ElectronicsTimedState,
  type ElectronicsLedTemporalComponent,
  type ElectronicsLedTemporalObservation,
  type ElectronicsLedTemporalSample,
} from '@asa-lab/electronics/engine';
import type { SolveResult } from '../../api';
import { ArduinoHostWake } from '../simulation-pacing';
import { confirmPulse, sampleShortPulse } from '../led-pulse-balance';
import {
  LedTemporalPresentation,
  ELECTRONICS_CLASSROOM_PACE,
  ELECTRONICS_CLASSROOM_LOOKAHEAD_MICROSECONDS,
  LED_PRESENTATION_PHASE_LIMIT_MICROSECONDS,
  classroomRequestedHorizon,
} from '../led-temporal-presentation';
import {
  matchingOpticalValues,
  opticalAssetLeasesReady,
  createOpticalReadinessQueue,
  recordOpticalAssetReadiness,
  restorableOpticalObservation,
} from '../native-optical-presentation';

function channel(
  componentId: string,
  samples: readonly ElectronicsLedTemporalSample[],
): ElectronicsLedTemporalComponent {
  let brightnessIntegral = 0;
  let litDurationMicroseconds = 0;
  let transitionCount = 0;
  for (let index = 1; index < samples.length; index++) {
    const before = samples[index - 1]!;
    const elapsed = samples[index]!.atMicroseconds - before.atMicroseconds;
    brightnessIntegral += before.brightness * elapsed;
    if (before.brightness > 0) litDurationMicroseconds += elapsed;
    if (before.brightness !== samples[index]!.brightness) transitionCount++;
  }
  return {
    componentId,
    samples,
    brightnessIntegral,
    litDurationMicroseconds,
    transitionCount,
    truncated: false,
  };
}

function point(atMicroseconds: number, brightness: number): ElectronicsLedTemporalSample {
  return { atMicroseconds, brightness, current: brightness > 0 ? 0.01 : 0 };
}

function square(from: number, to: number, half: number, brightness = 80, id = 'led') {
  const at = (time: number) => point(time, Math.floor(time / half) % 2 === 0 ? brightness : 0);
  const samples = [at(from)];
  for (let time = (Math.floor(from / half) + 1) * half; time < to; time += half)
    samples.push(at(time));
  if (to !== from) samples.push(at(to));
  return channel(id, samples);
}

function window(
  fromMicroseconds: number,
  toMicroseconds: number,
  components = [square(fromMicroseconds, toMicroseconds, 1000)],
): ElectronicsLedTemporalObservation {
  return { profile: 'ordinary-led-held-v1', fromMicroseconds, toMicroseconds, components };
}

// A deterministic renderer harness: only explicit frame ticks prepare values,
// then this synchronous test renderer acknowledges the actual requested frame.
// Delayed/error/native resource proofs have separate barrier/renderer cases.
const lastDraw = new WeakMap<LedTemporalPresentation, number>();
function drawFrame(presentation: LedTemporalPresentation, wallMicroseconds: number) {
  const frame = presentation.prepareFrame(wallMicroseconds);
  if (frame) expect(presentation.acknowledgeFrame(frame, wallMicroseconds)).toBe(true);
  lastDraw.set(presentation, wallMicroseconds);
  return presentation.sample();
}

function drawUntil(presentation: LedTemporalPresentation, wallMicroseconds: number) {
  if (!lastDraw.has(presentation)) drawFrame(presentation, 0);
  for (let wall = lastDraw.get(presentation)! + 5_000; wall < wallMicroseconds; wall += 5_000)
    drawFrame(presentation, wall);
  if (lastDraw.get(presentation)! < wallMicroseconds) drawFrame(presentation, wallMicroseconds);
  return presentation.sample();
}

// These optical signals are deliberately analytic. Actual solver/current provenance
// and transport are challenged in the domain and Worker integration tests.
function electrical(observation: ElectronicsLedTemporalObservation): SolveResult {
  return {
    solved: true,
    status: 'solved',
    current: 0,
    nodes: [],
    diagnostics: [],
    iterations: 1,
    numericalResidual: 0,
    numericalTolerance: 1e-9,
    quality: {
      passed: true,
      finite: true,
      maxKclResidualAmp: 0,
      maxSourceVoltageResidualVolt: 0,
      powerBalanceResidualWatt: 0,
      powerBalanceToleranceWatt: 1e-9,
      kclToleranceAmp: 1e-9,
      sourceVoltageToleranceVolt: 1e-9,
    },
    components: observation.components.map((component) => {
      const final = component.samples.at(-1)!;
      return {
        componentId: component.componentId,
        brightness: final.brightness,
        current: final.current,
        voltageDrop: 0,
        lit: final.brightness > 0,
        terminalVoltages: {},
      };
    }),
  };
}

// Execute the real pure browser-oracle functions without importing a Playwright
// suite (which initializes database fixtures). These are counterexamples, not
// substitutes for the actual Worker/browser journeys.
const oracleSource = ts.createSourceFile(
  'electronics-ready-cadence.spec.ts',
  readFileSync(
    new URL('../../../../../e2e/electronics-ready-cadence.spec.ts', import.meta.url),
    'utf8',
  ),
  ts.ScriptTarget.Latest,
  true,
);
const oracleNames = new Set([
  'validTemporalPaint',
  'temporalPhysicalBrightness',
  'temporalJointWitness',
  'temporalStartupBoundary',
  'temporalPaintCausality',
]);
const oracleDeclarations = oracleSource.statements
  .filter(
    (statement) =>
      (ts.isFunctionDeclaration(statement) &&
        statement.name &&
        oracleNames.has(statement.name.text)) ||
      (ts.isVariableStatement(statement) &&
        statement.declarationList.declarations.some(
          (declaration) =>
            ts.isIdentifier(declaration.name) &&
            declaration.name.text === 'OWNER_TEMPORAL_PUBLICATION_LAG_MS',
        )),
  )
  .map((statement) => statement.getText(oracleSource));
if (oracleDeclarations.length !== 6)
  throw new Error('actual browser joint oracle declarations not found');
const oracle = runInNewContext(
  ts.transpileModule(
    `${oracleDeclarations.join('\n')}\n({ joint: temporalJointWitness, paint: temporalPaintCausality });`,
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } },
  ).outputText,
) as {
  joint: (frame: Record<string, unknown>, brightness: readonly number[]) => number | undefined;
  paint: (
    raw: Record<string, unknown>,
    source: string,
    generation: number,
    from: number,
  ) => {
    witnesses: Array<{ modelTimeMicroseconds: number; supersededAt: number | null }>;
    violations: Array<{ reason: string }>;
  };
};

function oracleFrame(
  observation: ElectronicsLedTemporalObservation,
  at = observation.toMicroseconds / 1000,
) {
  return {
    source: 'analytic',
    generationId: 1,
    responseGenerationId: 1,
    requestAt: Math.max(0, at - 1),
    at,
    executionStatus: 'ready',
    solved: true,
    qualityPassed: true,
    requestedHorizonMicroseconds: observation.toMicroseconds,
    committedHorizonMicroseconds: observation.toMicroseconds,
    continuationHorizonMicroseconds: observation.toMicroseconds,
    components: electrical(observation).components,
    ledTemporal: observation,
  };
}

function oraclePaint(frames: ReturnType<typeof oracleFrame>[], at: number, brightness: number[]) {
  // These are post-H0 counterexamples: include the accepted analytic dark start,
  // then retain every supplied receipt and the original paint time/vector.
  const initial = oracleFrame(
    window(
      0,
      0,
      ['led0', 'led1', 'led2'].map((id) => channel(id, [point(0, 0)])),
    ),
  );
  return {
    frames: [initial, ...frames],
    paintRuns: [
      {
        first: {
          previousFrameAt: at - 16,
          brightness,
          images: brightness.map((value) => ({
            decoded: true,
            visible: true,
            unoccluded: true,
            opacity: 1,
            lit: value > 0,
          })),
        },
        lastAt: at,
        witnessAt: [at],
      },
    ],
  };
}

describe('actual browser joint provenance oracle counterexamples', () => {
  const observation = window(175_000, 200_000, [
    square(175_000, 200_000, 50_000, 80, 'led0'),
    channel('led1', [point(175_000, 0), point(190_000, 80), point(200_000, 80)]),
    channel('led2', [point(175_000, 0), point(200_000, 0)]),
  ]);

  it('uses one real190ms joint time in ready200 and expires it at200+50ms without a later receipt', () => {
    const frame = oracleFrame(observation);
    expect(oracle.joint(frame, [0, 80, 0])).toBe(190_000);
    const first = oracle.paint(oraclePaint([frame], 215, [0, 80, 0]), 'analytic', 1, 0);
    expect(first.violations).toEqual([]);
    expect(first.witnesses[0]).toMatchObject({ modelTimeMicroseconds: 190_000, supersededAt: 200 });
    expect(
      oracle.paint(oraclePaint([frame], 250, [0, 80, 0]), 'analytic', 1, 0).violations,
    ).toEqual([]);
    const expired = oracle.paint(oraclePaint([frame], 250.001, [0, 80, 0]), 'analytic', 1, 0);
    expect(expired.violations).toHaveLength(1);
    expect(expired.violations[0]!.reason).toBe('electrical state superseded more than 50 ms ago');
  });

  it('rejects individually present light values that never coexist at one time', () => {
    const neverJoint = window(0, 25_000, [
      channel('led0', [point(0, 80), point(12_500, 0), point(25_000, 0)]),
      channel('led1', [point(0, 0), point(12_500, 80), point(25_000, 80)]),
      channel('led2', [point(0, 0), point(25_000, 0)]),
    ]);
    expect(oracle.joint(oracleFrame(neverJoint), [80, 80, 0])).toBeUndefined();
    const painted = oracle.paint(
      oraclePaint([oracleFrame(neverJoint)], 30, [80, 80, 0]),
      'analytic',
      1,
      0,
    );
    expect(painted.violations).toHaveLength(1);
    expect(painted.violations[0]!.reason).toBe('no causally preceding electrical state');
  });

  it.each([
    'yielded',
    'fault',
    'quality',
    'unsolved',
    'horizon',
    'continuation',
    'generation',
    'failure',
    'future-sample',
  ])('withholds a %s optical witness', (reason) => {
    const frame = oracleFrame(structuredClone(observation));
    if (reason === 'yielded' || reason === 'fault') frame.executionStatus = reason;
    if (reason === 'quality') frame.qualityPassed = false;
    if (reason === 'unsolved') frame.solved = false;
    if (reason === 'horizon') frame.requestedHorizonMicroseconds++;
    if (reason === 'continuation') frame.continuationHorizonMicroseconds--;
    if (reason === 'generation') frame.responseGenerationId++;
    if (reason === 'failure') Object.assign(frame.components[0]!, { presentationState: 'failed' });
    if (reason === 'future-sample')
      Object.assign(frame.ledTemporal.components[0]!.samples.at(-1)!, { atMicroseconds: 200_001 });
    expect(oracle.joint(frame, [0, 80, 0])).toBeUndefined();
  });

  it('rejects receipts arriving in the future and a previously valid but inactive generation', () => {
    const future = oracleFrame(observation, 220);
    const futurePaint = oracle.paint(oraclePaint([future], 215, [0, 80, 0]), 'analytic', 1, 0);
    expect(futurePaint.violations).toHaveLength(1);
    expect(futurePaint.violations[0]!.reason).toBe('no causally preceding electrical state');
    const old = oracleFrame(observation);
    const active = {
      ...future,
      requestAt: 210,
      source: 'changed',
      generationId: 2,
      responseGenerationId: 2,
    };
    const stalePaint = oracle.paint(oraclePaint([old, active], 215, [0, 80, 0]), 'analytic', 1, 0);
    expect(stalePaint.violations).toHaveLength(1);
    expect(stalePaint.violations[0]!.reason).toBe('foreign source or inactive generation');
  });
});

describe('one early elapsed optical phase', () => {
  function accepted(from: number, to: number, samples: ElectronicsLedTemporalSample[]) {
    return {
      ...window(from, to, [channel('led', samples)]),
      arduinoIndicators: [
        {
          componentId: 'uno',
          truncated: false,
          samples: samples.map(({ atMicroseconds, brightness }) => ({
            atMicroseconds,
            voltage: brightness ? 5 : 0,
          })),
        },
      ],
    };
  }

  function solved(observation: ReturnType<typeof accepted>) {
    const result = electrical(observation);
    result.components.push({
      componentId: 'uno',
      current: 0,
      voltageDrop: 5,
      terminalVoltages: { d13: observation.arduinoIndicators[0]!.samples.at(-1)!.voltage },
    });
    return result;
  }

  function withDarkFrame() {
    const presenter = new LedTemporalPresentation();
    const initial = accepted(0, 0, [point(0, 0)]);
    presenter.accept(solved(initial), initial, 0);
    const dark = presenter.prepareFrame(0)!;
    expect(presenter.acknowledgeFrame(dark, 0, true)).toBe(true);
    return presenter;
  }

  it('skips native demand only for an acknowledged endpoint of the same history', () => {
    const presenter = new LedTemporalPresentation();
    const initial = accepted(0, 0, [point(0, 0)]);
    const lit = accepted(0, 1000, [point(0, 0), point(2, 70), point(1000, 70)]);
    presenter.accept(solved(initial), initial, 0);
    const dark = presenter.prepareInitialFrame()!;
    expect(presenter.nextNativeAssetFrameAt(100)?.brightness.get('led')).toBe(0);
    expect(presenter.acknowledgeFrame(dark, 200, true)).toBe(true);
    expect(presenter.nextNativeAssetFrameAt(300)).toBeNull();
    presenter.accept(solved(lit), lit, 1000);
    expect(presenter.nextNativeAssetFrameAt(1000)?.brightness.get('led')).toBe(70);
    const high = presenter.prepareFrame(1200)!;
    expect(presenter.acknowledgeFrame(high, 1300, true)).toBe(true);
    expect(presenter.nextNativeAssetFrameAt(1400)).toBeNull();
    expect(presenter.presentedMicroseconds).toBe(1000);
    presenter.reset();
    presenter.accept(solved(initial), initial, 2000);
    expect(presenter.nextNativeAssetFrameAt(2200)?.brightness.get('led')).toBe(0);
  });

  it('does not suppress the next native request when a new window arrives before ACK', () => {
    const presenter = new LedTemporalPresentation();
    const initial = accepted(0, 0, [point(0, 0)]);
    presenter.accept(solved(initial), initial, 0);
    const pending = presenter.prepareInitialFrame()!;
    const lit = accepted(0, 1000, [point(0, 0), point(2, 70), point(1000, 70)]);
    presenter.accept(solved(lit), lit, 1100);
    expect(presenter.acknowledgeFrame(pending, 1200, true)).toBe(true);
    expect(presenter.nextNativeAssetFrameAt(1300)?.brightness.get('led')).toBe(70);
  });

  it.each(['reserved', 'direct'])(
    'uses the first eligible 30 ms refresh after a full %s phase',
    (mode) => {
      const presenter = withDarkFrame();
      const push = (from: number, to: number, level: number, wall: number) => {
        const observation = accepted(from, to, [point(from, 80 - level), point(to, level)]);
        presenter.accept(solved(observation), observation, wall);
      };
      // A witnessed 29.4 ms HIGH followed by a 14.9 ms LOW. Holding the
      // successor until 83.9 ms would miss the eligible refresh at 66 ms.
      push(0, 2, 80, 5800);
      const high = presenter.prepareElapsedFrame(6000)!;
      expect(presenter.acknowledgeFrame(high, 7300, true)).toBe(true);
      expect(presenter.prepareFrame(18800)).toBeNull();
      presenter.confirmVisiblePulse(high, 21500);
      drawFrame(presenter, 25500);
      push(2, 30004, 0, 34900);
      const low =
        mode === 'reserved'
          ? presenter.prepareElapsedFrame(35000)!
          : presenter.prepareFrame(48500)!;
      expect(presenter.acknowledgeFrame(low, mode === 'reserved' ? 36100 : 48800, true)).toBe(true);
      if (mode === 'reserved') expect(presenter.prepareFrame(48500)).toBeNull();
      presenter.confirmVisiblePulse(low, 50900);
      push(30004, 60007, 80, 62400);
      expect(presenter.prepareElapsedFrame(62700)).toBeNull();
      const lit = presenter.prepareFrame(65800);
      expect(lit?.brightness.get('led')).toBe(80);
      expect(presenter.acknowledgeFrame(lit!, 66000)).toBe(true);
      expect(presenter.arduinoLStates().get('uno')).toBe(true);
    },
  );

  it('keeps two shortened 30 ms phases from compressing a full cycle', () => {
    const presenter = withDarkFrame();
    const push = (from: number, to: number, level: number) => {
      const observation = accepted(from, to, [point(from, 80 - level), point(to, level)]);
      presenter.accept(solved(observation), observation, to);
    };
    push(0, 2, 80);
    const high = presenter.prepareElapsedFrame(9_100)!;
    expect(presenter.acknowledgeFrame(high, 9_500, true)).toBe(true);
    expect(presenter.prepareFrame(31_000)).toBeNull();
    presenter.confirmVisiblePulse(high, 32_000);
    push(2, 30_004, 0);
    const low = presenter.prepareElapsedFrame(34_600)!;
    expect(presenter.acknowledgeFrame(low, 35_000, true)).toBe(true);
    expect(presenter.prepareFrame(51_500)).toBeNull();
    presenter.confirmVisiblePulse(low, 52_500);
    push(30_004, 60_007, 80);
    expect(presenter.prepareElapsedFrame(63_100)).toBeNull();
    expect(presenter.prepareFrame(72_700)).toBeNull();
    expect(presenter.sample().get('led')).toBe(0);
    expect(drawFrame(presenter, 75_800).get('led')).toBe(80);
    expect(presenter.arduinoLStates().get('uno')).toBe(true);
  });

  it.each(['between paints', 'at paint'])(
    'does not cut a confirmed long LOW after a delayed commit %s',
    (delivery) => {
      const presenter = withDarkFrame();
      const push = (
        from: number,
        to: number,
        wall: number,
        samples: ElectronicsLedTemporalSample[],
      ) => {
        const observation = accepted(from, to, samples);
        presenter.accept(solved(observation), observation, wall);
      };
      // Replay the irregular refresh intervals from the Blockly 50 ms blink.
      push(0, 15_600, 27_600, [point(0, 0), point(15_435, 80), point(15_600, 80)]);
      const high = presenter.prepareElapsedFrame(27_600)!;
      expect(presenter.acknowledgeFrame(high, 27_600)).toBe(true);
      expect(presenter.prepareFrame(34_200)).toBeNull();
      push(15_600, 40_600, 60_500, [point(15_600, 80), point(40_600, 80)]);
      expect(presenter.acknowledgeFrame(presenter.prepareFrame(68_200)!, 68_200)).toBe(true);
      expect(presenter.acknowledgeFrame(presenter.prepareFrame(84_400)!, 84_400)).toBe(true);
      push(40_600, 65_600, 84_800, [point(40_600, 80), point(65_438, 0), point(65_600, 0)]);
      if (delivery === 'between paints') {
        const early = presenter.prepareElapsedFrame(84_800)!;
        expect(early.brightness.get('led')).toBe(0);
        expect(presenter.acknowledgeFrame(early, 84_800)).toBe(true);
      }
      push(65_600, 90_600, 101_200, [point(65_600, 0), point(90_600, 0)]);
      const low = presenter.prepareFrame(109_000);
      if (delivery === 'between paints') expect(low).toBeNull();
      else expect(presenter.acknowledgeFrame(low!, 109_000)).toBe(true);
      expect(presenter.sample().get('led')).toBe(0);
      expect(presenter.acknowledgeFrame(presenter.prepareFrame(119_800)!, 119_800)).toBe(true);
      push(90_600, 115_600, 120_700, [point(90_600, 0), point(115_441, 80), point(115_600, 80)]);
      expect(presenter.prepareElapsedFrame(120_700)).toBeNull();
      expect(presenter.prepareFrame(132_100)).toBeNull();
      expect(presenter.presentedMicroseconds).toBe(90_600);
      expect(presenter.arduinoLStates().get('uno')).toBe(false);
      const next = presenter.prepareFrame(148_400)!;
      expect(next.brightness.get('led')).toBe(80);
      expect(next.arduinoLStates.get('uno')).toBe(true);
      expect(presenter.acknowledgeFrame(next, 148_400)).toBe(true);
      push(115_600, 165_600, 173_000, [point(115_600, 80), point(165_444, 0), point(165_600, 0)]);
      expect(presenter.prepareFrame(182_000)?.brightness.get('led')).toBe(0);
      expect(presenter.reanchorCount).toBe(0);
    },
  );

  it.each([
    { paintTail: 6000, idle: 200026, defer: true },
    { paintTail: 12000, idle: 200026, defer: false },
    { paintTail: 6000, idle: undefined, defer: false },
  ])(
    'preserves a reserved 50 ms blink under load ($paintTail, $idle)',
    ({ paintTail, idle, defer }) => {
      const presenter = withDarkFrame();
      const push = (
        from: number,
        to: number,
        wall: number,
        samples: ElectronicsLedTemporalSample[],
      ) => {
        const observation = accepted(from, to, samples);
        presenter.accept(solved(observation), observation, wall);
      };
      const raf = (at: number, until?: number) => {
        const frame = presenter.prepareFrame(at, until);
        if (frame) expect(presenter.acknowledgeFrame(frame, at)).toBe(true);
        return frame;
      };
      // Replay the 400–450 ms interval under 3x CPU throttling, relative to 300 ms.
      push(0, 26000, 27000, [point(0, 0), point(17, 70), point(26000, 70)]);
      raf(28000);
      raf(44000);
      raf(55500);
      push(26000, 51000, 59800, [point(26000, 70), point(50019, 0), point(51000, 0)]);
      expect(raf(61000)?.brightness.get('led')).toBe(0);
      raf(72000);
      push(51000, 76000, 80200, [point(51000, 0), point(76000, 0)]);
      raf(90000);
      raf(106600);
      push(76000, 101000, 110900, [point(76000, 0), point(100022, 70), point(101000, 70)]);
      const high = presenter.prepareElapsedFrame(111700)!;
      expect(presenter.acknowledgeFrame(high, 113800)).toBe(true);
      expect(raf(121900)).toBeNull();
      presenter.confirmVisiblePulse(high, 121900 + paintTail);
      push(101000, 126000, 129300, [point(101000, 70), point(126000, 70)]);
      raf(139400);
      push(126000, 151000, 154900, [point(126000, 70), point(150024, 0), point(151000, 0)]);
      expect(presenter.prepareElapsedFrame(155600)).toBeNull();
      const low = raf(156400, idle);
      if (defer) {
        expect(low).toBeNull();
        expect(presenter.arduinoLStates().get('uno')).toBe(true);
        expect(raf(171700, idle)?.brightness.get('led')).toBe(0);
      } else {
        expect(low?.brightness.get('led')).toBe(0);
      }
      expect(presenter.arduinoLStates().get('uno')).toBe(false);
    },
  );

  function threeLedBlink() {
    const presenter = new LedTemporalPresentation();
    const push = (from: number, to: number, wall: number, edge?: number, level = 0) => {
      const signals = [0, 1, 2].map((index) => {
        const samples = [point(from, edge === undefined ? level : 70 - level)];
        if (edge !== undefined) samples.push(point(edge + index, level));
        if (to > from) samples.push(point(to, level));
        return channel('led' + index, samples);
      });
      const observation = {
        ...accepted(from, to, [...signals[0]!.samples]),
        components: signals,
      };
      presenter.accept(solved(observation), observation, wall);
    };
    return { presenter, push };
  }

  it.each([
    { lowAck: 85_200, highPaint: 21_000, lowPaint: 96_200, hold: true },
    { lowAck: 83_100, highPaint: 21_000, lowPaint: 87_000, hold: true },
    { lowAck: 83_100, highPaint: 21_000, lowPaint: 96_200, hold: true },
    { lowAck: 85_200, highPaint: 29_000, lowPaint: 96_200, hold: false },
    { lowAck: 85_200, highPaint: 29_000, lowPaint: 87_000, hold: false },
  ])(
    'prices the next visible three-LED edge independently of the outgoing paint ($lowAck, $highPaint, $lowPaint)',
    ({ lowAck, highPaint, lowPaint, hold }) => {
      const { presenter, push } = threeLedBlink();
      const refresh = (at: number, committed = at, paint?: number, idle?: number) => {
        const frame = presenter.prepareFrame(at, idle, true);
        if (frame) expect(presenter.acknowledgeFrame(frame, committed)).toBe(true);
        presenter.finishOpticalFrame(committed);
        if (paint !== undefined) presenter.confirmVisiblePulse(frame!, paint);
        return frame;
      };
      // Worker, RAF and DOM timings relative to 300 ms in the recorded 50 ms blink.
      // Vary the LOW ACK and paint callbacks independently of these observations.
      push(0, 0, 0);
      refresh(0);
      push(0, 500, 3300, 31, 70);
      expect(refresh(18_000, 19_100, highPaint)?.brightness.get('led0')).toBe(70);
      push(500, 25_500, 30_400, undefined, 70);
      refresh(42_800);
      push(25_500, 50_200, 54_400, 50_035);
      push(50_200, 75_200, 77_500);
      expect(refresh(82_700, lowAck, lowPaint)?.brightness.get('led0')).toBe(0);
      push(75_200, 75_500, 96_200);
      refresh(97_700);
      push(75_500, 100_500, 103_400, 100_040, 70);
      expect(presenter.prepareElapsedFrame(103_400)).toBeNull();
      // Earliest visible LOW at 97.7 ms. Committing now would expose it for
      // just 24.5 ms at 122.2 ms. A costly HIGH cannot afford to defer.
      const next = refresh(112_100, 113_200, undefined, 150_044);
      if (hold) {
        expect(next).toBeNull();
        expect(presenter.arduinoLStates().get('uno')).toBe(false);
        expect(refresh(122_200, 123_200, undefined, 150_044)).not.toBeNull();
      } else {
        expect(next).not.toBeNull();
      }
      expect([...presenter.sample().values()]).toEqual([70, 70, 70]);
      expect(presenter.arduinoLStates().get('uno')).toBe(true);
      expect(presenter.reanchorCount).toBe(0);
    },
  );

  it.each([
    { idleUntil: 150044, hold: true },
    { idleUntil: 120000, hold: false },
    { idleUntil: undefined, hold: false },
  ])(
    'protects a late three-LED phase only with known spare time ($idleUntil)',
    ({ idleUntil, hold }) => {
      // Measured times from the 50 ms blink, relative to 300 ms. The output
      // writes to D13, D12 and D11 are separate instructions, one us apart.
      const { presenter, push } = threeLedBlink();
      const refresh = (at: number, committed = at, idleUntil?: number) => {
        const frame = presenter.prepareFrame(at, idleUntil);
        if (frame) expect(presenter.acknowledgeFrame(frame, committed)).toBe(true);
        return frame;
      };
      push(0, 0, 0);
      refresh(0);
      push(0, 300, 9600, 30, 70);
      expect(refresh(20700, 21900)?.brightness.get('led0')).toBe(70);
      push(300, 25300, 33500, undefined, 70);
      refresh(46000);
      push(25300, 50300, 52700, 50035);
      push(50300, 75300, 78500);
      expect(refresh(84400, 85400)?.brightness.get('led0')).toBe(0);
      refresh(100100);
      push(75300, 100300, 105400, 100040, 70);
      // DARK was mounted at 85.4 ms but only observed at 100.1 ms. Changing
      // it at 112.8 ms would expose it for 24.3 ms at the next observation.
      expect(presenter.prepareElapsedFrame(105400)).toBeNull();
      const next = refresh(112800, 114200, idleUntil);
      if (!hold) {
        expect(next?.brightness.get('led0')).toBe(70);
        return;
      }
      expect(next).toBeNull();
      expect(presenter.arduinoLStates().get('uno')).toBe(false);
      const lit = refresh(124400, 125400, 150044);
      expect([...lit!.brightness.values()]).toEqual([70, 70, 70]);
      expect(presenter.arduinoLStates().get('uno')).toBe(true);
      expect(presenter.reanchorCount).toBe(0);
    },
  );

  it('protects a late first paint when two quick refreshes follow a missed Blockly frame', () => {
    const presenter = withDarkFrame();
    const push = (samples: ElectronicsLedTemporalSample[], wall: number) => {
      const observation = accepted(
        samples[0]!.atMicroseconds,
        samples.at(-1)!.atMicroseconds,
        samples,
      );
      presenter.accept(solved(observation), observation, wall);
    };
    const raf = (wall: number) => {
      const frame = presenter.prepareFrame(wall);
      if (frame) expect(presenter.acknowledgeFrame(frame, wall)).toBe(true);
      return frame;
    };
    // Measured model edges relative to 300 ms, wall clock relative to its
    // corresponding epoch. The light and D13 use the same acknowledged vector.
    push([point(0, 0), point(36, 80), point(100, 80)], 3100);
    expect(raf(12000)?.brightness.get('led')).toBe(80);
    push([point(100, 80), point(25100, 80)], 48200);
    raf(59800);
    push([point(25100, 80), point(50038, 0), point(50100, 0)], 75200);
    push([point(50100, 0), point(75100, 0)], 88600);
    expect(raf(102000)?.brightness.get('led')).toBe(0);
    push([point(75100, 0), point(100041, 80), point(100100, 80)], 110500);
    raf(118300);
    expect(raf(131900)?.brightness.get('led')).toBe(80);
    raf(152700);
    push([point(100100, 80), point(125100, 80)], 154700);
    raf(169500);
    push([point(125100, 80), point(150043, 0), point(150100, 0)], 171800);
    // The first actual refresh arrived 20.8 ms after commit. At the next
    // proposed change only 24.7 ms have elapsed since that refresh.
    expect(presenter.prepareElapsedFrame(171800)).toBeNull();
    expect(raf(177400)).toBeNull();
    expect(presenter.arduinoLStates().get('uno')).toBe(true);
    push([point(150100, 0), point(175100, 0)], 189400);
    expect(raf(193400)?.brightness.get('led')).toBe(0);
    expect(presenter.arduinoLStates().get('uno')).toBe(false);
    expect(presenter.reanchorCount).toBe(0);
  });

  it('defers an early LED/L offer after a late native commit until the next paint', () => {
    const presenter = withDarkFrame();
    const observation = accepted(0, 85_000, [
      point(0, 0),
      point(10_000, 80),
      point(60_000, 0),
      point(85_000, 0),
    ]);
    presenter.accept(solved(observation), observation, 0);
    const high = presenter.prepareFrame(45_000)!;
    expect(high.brightness.get('led')).toBe(80);
    expect(presenter.acknowledgeFrame(high, 55_000, true)).toBe(true);
    expect(presenter.prepareElapsedFrame(60_000)).toBeNull();
    expect(presenter.presentedMicroseconds).toBe(45_000);
    expect(presenter.arduinoLStates().get('uno')).toBe(true);
    const low = presenter.prepareFrame(70_000)!;
    expect(low.atMicroseconds).toBe(70_000);
    expect(low.brightness.get('led')).toBe(0);
    expect(low.arduinoLStates.get('uno')).toBe(false);
    expect(presenter.acknowledgeFrame(low, 70_000)).toBe(true);
    expect(presenter.prepareFrame(91_000)?.atMicroseconds).toBe(85_000);
    expect(presenter.reanchorCount).toBe(0);
  });

  it.each([119000, 124000])(
    'keeps one render opportunity for LOW when its unknown successor arrives at %i µs',
    (successor) => {
      const p = withDarkFrame();
      const edges = [10000, 40000, 69000, 104000, successor, 138000];
      const packets = [
        [11000, 10000],
        [55000, 45000],
        [90000, 80000],
        [114000, 110000],
        [125000, successor],
        [145000, 140000],
      ] as const;
      const draw = Array.from({ length: 11 }, (_, index) =>
        Math.round(((index + 1) * 1000000) / 60),
      );
      let from = 0;
      let witnessed = false;
      const levelAt = (at: number) => (edges.filter((t) => t <= at).length % 2 ? 80 : 0);
      const shown: number[] = [];
      for (const wall of [...packets.map((packet) => packet[0]), ...draw].sort((a, b) => a - b)) {
        const packet = packets.find((entry) => entry[0] === wall);
        if (packet) {
          const to = packet[1];
          const times = [...new Set([from, ...edges.filter((t) => t > from && t <= to), to])];
          const data = accepted(
            from,
            to,
            times.map((time) => point(time, levelAt(time))),
          );
          p.accept(solved(data), data, wall);
          const offer = witnessed && p.prepareElapsedFrame(wall);
          if (offer) {
            expect(p.acknowledgeFrame(offer, wall)).toBe(true);
            witnessed = false;
          }
          from = to;
          continue;
        }
        const frame = p.prepareFrame(wall);
        if (frame) expect(p.acknowledgeFrame(frame, wall)).toBe(true);
        witnessed = true;
        const level = p.sample().get('led')!;
        if (shown.at(-1) !== level) shown.push(level);
      }
      // HIGH at 69 ms, LOW at 104, the new HIGH, and then LOW at 138 each
      // received distinct refresh opportunities. New history never erases one.
      expect(shown).toEqual([80, 0, 80, 0, 80, 0]);
    },
  );

  it('offers an already confirmed short pulse after two long mounted phases', () => {
    const presenter = withDarkFrame();
    let from = 0;
    let level = 0;
    for (const [edge, refresh] of [
      [10000, 16000],
      [40000, 48000],
      [70000, 76000],
    ] as const) {
      const nextLevel = level ? 0 : 80;
      const observation = accepted(from, edge, [point(from, level), point(edge, nextLevel)]);
      presenter.accept(solved(observation), observation, edge);
      const frame = presenter.prepareFrame(refresh)!;
      expect(presenter.acknowledgeFrame(frame, refresh)).toBe(true);
      from = edge;
      level = nextLevel;
    }
    // The 4 ms dark pulse is already complete in electrical history. Holding
    // its predecessor to correct the display integral would miss this opportunity.
    const future = accepted(70000, 140000, [
      point(70000, 80),
      point(100000, 0),
      point(104000, 80),
      point(140000, 0),
    ]);
    presenter.accept(solved(future), future, 101000);
    expect(presenter.prepareElapsedFrame(101000)?.brightness.get('led')).toBe(0);
  });

  it.each([false, true])(
    'shows a short successor at both paints after a late ACK (streamed %s)',
    (streamed) => {
      const presenter = withDarkFrame();
      const start = [point(0, 0), point(10_000, 80)];
      const end = [point(100_000, 0), point(132_000, 80), point(145_000, 80)];
      const first = streamed
        ? accepted(0, 99_000, [...start, point(99_000, 80)])
        : accepted(0, 145_000, [...start, ...end]);
      presenter.accept(solved(first), first, 0);
      const high = presenter.prepareFrame(90_000)!;
      expect(presenter.acknowledgeFrame(high, 95_000, true)).toBe(true);
      if (streamed) {
        const next = accepted(99_000, 108_000, [point(99_000, 80), end[0]!, point(108_000, 0)]);
        presenter.accept(solved(next), next, 107_000);
      }
      expect(presenter.prepareElapsedFrame(107_000)).toBeNull();
      for (const [wall, level] of [
        [108_000, 0],
        [124_000, 0],
        [140_000, 80],
      ] as const) {
        if (streamed && wall === 124_000) {
          const last = accepted(108_000, 145_000, [point(108_000, 0), ...end.slice(1)]);
          presenter.accept(solved(last), last, wall);
        }
        const frame = presenter.prepareFrame(wall)!;
        expect(frame.brightness.get('led')).toBe(level);
        expect(frame.arduinoLStates.get('uno')).toBe(level > 0);
        expect(presenter.acknowledgeFrame(frame, wall)).toBe(true);
      }
    },
  );

  it('keeps a short phase until the next refresh when mounting its successor would occupy the next wake', () => {
    const presenter = withDarkFrame();
    // Replay the irregular refresh and mount intervals in tenths of a millisecond.
    // The repeated slots have no new electrical edge. The next one is due at 280037 µs.
    const slots = [
      [137, 242],
      [271, 276],
      [467, 473],
      [573, 645],
      [800, 807],
      [907, 987],
      [1132, 1140],
      [1244, 1247],
      [1407, 1479],
      [1654, 1659],
      [1743, 1839],
      [1983, 1994],
      [2073, 2077],
      [2242, 2311],
      [2406, 2512],
      [2576, 2672],
    ] as const;
    let from = 0,
      level = 0,
      index = 0;
    const change = () => {
      const at = 2 + Math.floor(index / 2) * 40_005 + (index % 2) * 20_002;
      const next = accepted(from, at, [point(from, level), point(at, 80 - level)]);
      presenter.accept(solved(next), next, at);
      from = at;
      level = 80 - level;
      index++;
    };
    for (const [slot, [raf, ack]] of slots.entries()) {
      if (![1, 7, 12].includes(slot)) change();
      const f = presenter.prepareFrame(raf * 100)!;
      expect(presenter.acknowledgeFrame(f, ack * 100)).toBe(true);
    }
    change();
    expect(presenter.prepareElapsedFrame(272_500)).toBeNull();
    expect(presenter.sample().get('led')).toBe(80);
    const low = presenter.prepareFrame(285_100)!;
    expect(low.brightness.get('led')).toBe(0);
    expect(presenter.acknowledgeFrame(low, 285_400)).toBe(true);
    change();
    expect(presenter.prepareFrame(299_000)?.brightness.get('led')).toBe(80);
  });

  it('uses an early offer when the confirmed successor ends before the next paint', () => {
    const presenter = withDarkFrame();
    const observation = accepted(0, 145_000, [
      point(0, 0),
      point(10_000, 80),
      point(100_000, 0),
      point(132_000, 80),
      point(145_000, 80),
    ]);
    presenter.accept(solved(observation), observation, 0);
    expect(presenter.acknowledgeFrame(presenter.prepareFrame(90_000)!, 95_000, true)).toBe(true);
    const low = presenter.prepareElapsedFrame(120_000)!;
    expect(low.brightness.get('led')).toBe(0);
    expect(presenter.acknowledgeFrame(low, 120_000)).toBe(true);
    expect(presenter.prepareFrame(135_000)).toBeNull();
    expect(presenter.prepareFrame(150_000)?.brightness.get('led')).toBe(80);
  });

  it('times a fresh transition from its due edge after a late first HIGH', () => {
    const presenter = withDarkFrame();
    const sameDark = presenter.prepareFrame(0)!;
    expect(presenter.acknowledgeFrame(sameDark, 0, true)).toBe(true);
    const observation = accepted(0, 105_000, [
      point(0, 0),
      point(21, 80),
      point(100_023, 0),
      point(105_000, 0),
    ]);
    presenter.accept(solved(observation), observation, 0);
    const high = presenter.prepareFrame(35_000)!;
    expect(high.brightness.get('led')).toBe(80);
    expect(presenter.acknowledgeFrame(high, 38_000)).toBe(true);
    expect(presenter.acknowledgeFrame(presenter.prepareFrame(66_000)!, 66_000)).toBe(true);
    expect(presenter.prepareElapsedFrame(106_700)).toBeNull();
    const low = presenter.prepareFrame(110_600)!;
    expect(low.brightness.get('led')).toBe(0);
    expect(low.arduinoLStates.get('uno')).toBe(false);
    expect(low.atMicroseconds).toBe(105_000);
  });

  it('offers an already overdue startup edge immediately', () => {
    const presenter = withDarkFrame();
    const observation = accepted(0, 105_000, [
      point(0, 0),
      point(21, 80),
      point(100_023, 0),
      point(105_000, 0),
    ]);
    presenter.accept(solved(observation), observation, 0);
    const high = presenter.prepareFrame(35_000)!;
    expect(presenter.acknowledgeFrame(high, 90_000)).toBe(true);
    expect(presenter.prepareElapsedFrame(166_700)?.brightness.get('led')).toBe(0);
  });

  it.each([false, true])(
    'counts the reserved refresh in a ten-second LOW with a missed frame = %s',
    (missed) => {
      const presenter = withDarkFrame();
      const push = (samples: ElectronicsLedTemporalSample[]) => {
        const observation = accepted(
          samples[0]!.atMicroseconds,
          samples.at(-1)!.atMicroseconds,
          samples,
        );
        presenter.accept(solved(observation), observation);
      };
      // D13 delay(10000). Commits and refreshes are relative to the first
      // confirmed electrical response. Each offer arrives between paints.
      push([point(0, 0), point(2, 80), point(12_000, 80)]);
      const high = presenter.prepareElapsedFrame(12_000)!;
      expect(presenter.acknowledgeFrame(high, 12_000)).toBe(true);
      expect(presenter.prepareFrame(22_000)).toBeNull();
      push([point(12_000, 80), point(10_000_004, 0), point(10_000_800, 0)]);
      drawFrame(presenter, 9_970_000);
      drawFrame(presenter, 9_990_000);
      const low = presenter.prepareElapsedFrame(10_006_000)!;
      expect(low.brightness.get('led')).toBe(0);
      expect(presenter.acknowledgeFrame(low, 10_006_000)).toBe(true);
      push([point(10_000_800, 0), point(19_975_800, 0)]);
      for (let slot = 0; slot < 600; slot++) {
        if (missed && slot === 300) continue;
        drawFrame(presenter, 10_021_700 + slot * 16_665);
      }
      push([point(19_975_800, 0), point(20_000_007, 80), point(20_000_800, 80)]);
      const next = presenter.prepareElapsedFrame(20_004_600);
      expect(next !== null).toBe(!missed);
      const shown = next ?? presenter.prepareFrame(20_020_600)!;
      expect(shown.brightness.get('led')).toBe(80);
      expect(shown.arduinoLStates.get('uno')).toBe(true);
    },
  );

  it.each([
    { phase: 20_000, paints: [14_000, 39_000, 50_000, 78_000, 90_000] },
    { phase: 30_000, paints: [20_000, 59_000, 75_000, 116_000, 130_000] },
  ])('uses a short catch-up refresh for a late $phase µs pulse', ({ phase, paints }) => {
    const presenter = withDarkFrame();
    let from = 0;
    let level = 0;
    for (const [index, wall] of paints.entries()) {
      const edge = 2 + index * phase + Math.floor(index / 2) * 5 + (index % 2) * 2;
      const change = accepted(from, edge, [point(from, level), point(edge, 80 - level)]);
      presenter.accept(solved(change), change, edge);
      from = edge;
      level = 80 - level;
      if (index === 3) {
        // The LOW is already mounted before the next short refresh interval.
        const low = presenter.prepareElapsedFrame(edge + 5_000)!;
        expect(low.brightness.get('led')).toBe(0);
        expect(presenter.acknowledgeFrame(low, edge + 6_000, true)).toBe(true);
      }
      expect(drawFrame(presenter, wall).get('led')).toBe(level);
      expect(presenter.arduinoLStates().get('uno')).toBe(level > 0);
    }
  });

  it.each([
    { first: 10_000, lit: 1_000, dark: 6_000 },
    { first: 3_000, lit: 6_000, dark: 1_000 },
  ])('keeps 20 ms duty with $lit µs lit and $dark µs dark mounts', ({ first, lit, dark }) => {
    const presenter = withDarkFrame();
    const shown: number[] = [];
    const edge = (i: number) => 2 + Math.floor(i / 2) * 40_005 + (i % 2) * 20_002;
    let index = 0;
    for (let raf = first; raf <= 450_000 && shown.length < 21; raf += 16_667) {
      const at = edge(index);
      if (at + 2_500 <= raf) {
        const from = index === 0 ? 0 : edge(index - 1);
        const level = index % 2 === 0 ? 80 : 0;
        const next = accepted(from, at, [point(from, 80 - level), point(at, level)]);
        presenter.accept(solved(next), next, at + 2_500);
        index++;
      }
      const before = presenter.sample().get('led');
      const frame = presenter.prepareFrame(raf);
      if (!frame) continue;
      const level = frame.brightness.get('led')!;
      const ack = raf + (level === before ? 0 : level ? lit : dark);
      expect(presenter.acknowledgeFrame(frame, ack)).toBe(true);
      expect(presenter.arduinoLStates().get('uno')).toBe(level > 0);
      if (level !== before) shown.push(ack);
    }
    expect(shown).toHaveLength(21);
    const late = shown.map((at, i) => at - edge(i));
    for (const [i, value] of late.entries()) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(2_000 + 2e6 / 60);
      for (const n of [1, 2])
        if (i >= n) expect(Math.abs(value - late[i - n]!)).toBeLessThanOrEqual(2_000 + 1e6 / 60);
    }
    const on = shown.reduce((sum, at, i) => (i % 2 ? sum + at - shown[i - 1]! : sum), 0);
    expect(Math.abs(on / (shown[20]! - shown[0]!) - 20_002 / 40_005)).toBeLessThanOrEqual(0.05);
  });

  // Refresh start and visibility in 0.1 ms from two Chromium short20 traces.
  // A repeated refresh has no new acknowledged electrical transition yet.
  const layoutSlots = [
    [206, 292],
    [322, 326],
    [511, 515],
    [646, 654],
    [810, 818],
    [918, 1014],
    [1156, 1190],
    [1251, 1261],
    [1417, 1490],
    [1632, 1640],
    [1750, 1812],
    [1986, 1996],
    [2084, 2095],
    [2251, 2313],
    [2417, 2479],
    [2584, 2671],
    [2852, 2855],
    [2919, 3006],
    [3150, 3154],
    [3250, 3253],
    [3417, 3473],
    [3654, 3665],
    [3751, 3838],
    [3985, 3989],
    [4084, 4088],
    [4250, 4341],
  ] as const;
  // Run 52013427346. A quick mount between expensive renders used to
  // consume the only spare refresh on the wrong level.
  const receiptSlots = [
    [120, 236],
    [268, 272],
    [486, 493],
    [632, 640],
    [823, 826],
    [907, 1003],
    [1154, 1162],
    [1240, 1244],
    [1490, 1502],
    [1667, 1671],
    [1741, 1815],
    [1960, 1967],
    [2074, 2085],
    [2240, 2311],
    [2408, 2474],
    [2574, 2636],
    [2817, 2821],
    [2907, 3019],
    [3141, 3144],
    [3254, 3257],
    [3406, 3468],
    [3651, 3662],
    [3740, 3844],
    [3982, 3992],
    [4073, 4082],
    [4240, 4319],
  ] as const;
  // A slow synchronous change was followed by a shorter refresh, at both
  // polarities. Replay the native slots from the s4 reference journal.
  const compressedSlots = [
    [259, 262],
    [469, 472],
    [508, 511],
    [729, 736],
    [841, 908],
    [1077, 1088],
    [1171, 1267],
    [1389, 1396],
    [1504, 1578],
    [1747, 1749],
    [1839, 1842],
    [2003, 2064],
    [2218, 2226],
    [2337, 2427],
    [2573, 2575],
    [2670, 2673],
    [2847, 2932],
    [3074, 3078],
    [3171, 3254],
    [3383, 3390],
    [3503, 3594],
    [3742, 3752],
    [3845, 3848],
    [4004, 4076],
    [4241, 4251],
  ] as const;
  // Also replay alternating early receipts and synchronous changes. Only
  // the actual refresh counts as visible after a between-frame commit.
  const offers = [137, 522, 836, 1307, 1636, 2100, 2464, 2835, 3294, 3629, 4121];
  it.each(
    [layoutSlots, receiptSlots, compressedSlots, compressedSlots].flatMap((slots, trace) =>
      [0, 80].flatMap((initial) =>
        [1, 0.3].map((ackFraction) => ({
          slots,
          trace,
          initial,
          ackFraction,
          repeated: slots === compressedSlots ? [2, 10, 15, 22] : [1, 7, 12, 19, 24],
        })),
      ),
    ),
  )(
    'balances short pulses with unequal SVG costs from level $initial on trace $trace (ACK at $ackFraction)',
    ({ slots, initial, repeated, trace, ackFraction }) => {
      const presenter = new LedTemporalPresentation();
      const start = accepted(0, 0, [point(0, initial)]);
      presenter.accept(solved(start), start, 0);
      drawFrame(presenter, 0);
      let from = 0,
        level = initial,
        index = 0;
      const shown: number[] = [];
      for (const [slot, [raf, ready]] of slots.entries()) {
        const before = presenter.sample().get('led');
        if (!repeated.includes(slot)) {
          const edge = 2 + index * 20_000 + Math.floor(index / 2) * 5 + (index % 2) * 2;
          const next = accepted(from, edge, [point(from, level), point(edge, 80 - level)]);
          // A receipt during synchronous layout waits for the previous ACK.
          // Its electrical timestamp is still the original solved edge.
          const available = slot === 0 ? 0 : (slots[slot - 1]![1] + 1) * 100;
          const offer =
            trace === 3 && index % 2 === 0 ? Math.max(available, offers[index / 2]! * 100) : null;
          presenter.accept(solved(next), next, offer ?? Math.max(edge, available));
          if (offer !== null) {
            const early = presenter.prepareElapsedFrame(offer);
            if (early) {
              expect(
                presenter.acknowledgeFrame(early, Math.min(raf * 100 - 100, offer + 6800), true),
              ).toBe(true);
            }
          }
          from = edge;
          level = 80 - level;
          index++;
        }
        // React confirms the mounted vector before synchronous subscribers finish.
        const frame = presenter.prepareFrame(raf * 100, undefined, ackFraction !== 1);
        const ack = Math.round((raf + (ready - raf) * ackFraction) * 100);
        if (frame) expect(presenter.acknowledgeFrame(frame, ack)).toBe(true);
        presenter.finishOpticalFrame(ready * 100);
        // A second completion cannot charge the cost twice or move a reserved slot.
        presenter.finishOpticalFrame(ready * 100 + 5_000);
        const value = presenter.sample().get('led')!;
        expect(presenter.arduinoLStates().get('uno')).toBe(value > 0);
        if (before !== value) shown.push(ready);
      }
      expect(shown).toHaveLength(21);
      const lateness = shown.map(
        (at, i) => at * 100 - (2 + i * 20_000 + Math.floor(i / 2) * 5 + (i % 2) * 2),
      );
      for (const [i, late] of lateness.entries()) {
        expect(late).toBeGreaterThanOrEqual(0);
        expect(late).toBeLessThanOrEqual(2 * 16_667 + 2_000);
        if (i > 0) expect(Math.abs(late - lateness[i - 1]!)).toBeLessThanOrEqual(16_667 + 2_000);
        if (i > 1) expect(Math.abs(late - lateness[i - 2]!)).toBeLessThanOrEqual(16_667 + 2_000);
      }
      const active = shown.reduce((sum, at, i) => (i % 2 ? sum + at - shown[i - 1]! : sum), 0);
      expect(Math.abs(active / (shown[20]! - shown[0]!) - 0.5)).toBeLessThan(0.05);
    },
  );

  it.each([
    [0, false],
    [80, false],
    [0, true],
    [80, true],
  ] as const)(
    'counts queued layout work on a 20 ms scan from level %i with render witness %s',
    async (initial, witness) => {
      // Refresh, observed frame end, optional earlier Worker receipt (0.1 ms).
      // Replay the irregular first ten cycles from 52473207920, both polarities.
      const timings: Array<[number, number, number?]> = [
        [127, 131],
        [180, 273],
        [476, 480, 356],
        [547, 641],
        [674, 678],
        [909, 913, 706],
        [1001, 1095],
        [1251, 1264, 1119],
        [1335, 1435],
        [1574, 1577, 1487],
        [1667, 1671],
        [1837, 1903],
        [2001, 2105],
        [2168, 2288],
        [2419, 2422, 2334],
        [2500, 2576],
        [2732, 2739, 2631],
        [2841, 2845],
        [3000, 3095],
        [3218, 3223, 3116],
        [3334, 3444],
        [3574, 3577, 3487],
        [3669, 3674],
        [3836, 3898],
        [4054, 4076, 3915],
        [4169, 4249],
      ];
      const presenter = new LedTemporalPresentation();
      const start = accepted(0, 0, [point(0, initial)]);
      presenter.accept(solved(start), start, 0);
      drawFrame(presenter, 0);
      const shown: number[] = [];
      const edge = (i: number) => 2 + Math.floor(i / 2) * 40_005 + (i % 2) * 20_002;
      let from = 0,
        level = initial,
        index = 0;
      for (const [slot, [raf, end, receipt]] of timings.entries()) {
        const before = presenter.sample().get('led');
        if (![0, 4, 12, 18, 23].includes(slot)) {
          const at = edge(index++);
          const next = accepted(from, at, [point(from, level), point(at, 80 - level)]);
          presenter.accept(solved(next), next, receipt ? receipt * 100 : undefined);
          if (receipt) {
            const early = presenter.prepareElapsedFrame(receipt * 100 + 1000);
            if (early)
              expect(presenter.acknowledgeFrame(early, receipt * 100 + 4000, true)).toBe(true);
          }
          from = at;
          level = 80 - level;
        }
        const frame = presenter.prepareFrame(raf * 100 + 200, undefined, true);
        if (frame) expect(presenter.acknowledgeFrame(frame, raf * 100 + 200)).toBe(true);
        const changed = before !== presenter.sample().get('led');
        // When a previously idle refresh mounts a new asset, include its render cost.
        const cost = frame && changed && end - raf < 25 ? 92 : end - raf;
        let now = raf * 100 + Math.max(200, cost * 30);
        queueMicrotask(() => {
          if (!witness) now = (raf + cost) * 100;
        });
        presenter.finishOpticalFrame(now, () => now);
        await Promise.resolve();
        if (witness && presenter.displayedFrame) {
          const current = presenter.displayedFrame;
          const rendered = (raf + cost) * 100;
          // A replaced token, a late task and a second receipt must be inert.
          presenter.confirmVisiblePulse({ ...current }, rendered + 7000);
          presenter.confirmVisiblePulse(current, rendered + 20_000);
          presenter.confirmVisiblePulse(current, rendered);
          presenter.confirmVisiblePulse(current, rendered + 7000);
        }
        if (changed) shown.push(raf + cost);
      }
      expect(shown).toHaveLength(21);
      const delay = shown.map((t, i) => t * 100 - edge(i));
      for (const [i, t] of delay.entries()) {
        expect(t).toBeGreaterThanOrEqual(0);
        expect(t).toBeLessThanOrEqual(35_334);
        for (const delta of [1, 2])
          if (i >= delta) expect(Math.abs(t - delay[i - delta]!)).toBeLessThanOrEqual(18_667);
      }
      const active = shown.reduce((sum, t, i) => (i % 2 ? sum + t - shown[i - 1]! : sum), 0);
      expect(Math.abs(active / (shown[20]! - shown[0]!) - 0.5)).toBeLessThan(0.05);
    },
  );

  it.each([false, true])('caps cumulative skew only after the actual render (HIGH=%s)', (high) => {
    const sign = high ? 1 : -1;
    const indicator = {
      completeSince: 0,
      samples: [
        { atMicroseconds: 1, voltage: high ? 0 : 5 },
        { atMicroseconds: 20_001, voltage: high ? 5 : 0 },
      ],
    };
    const previous = {
      edge: 1,
      wall: 30_000,
      high: !high,
      skew: sign * 30_000,
      visible: 0,
      duration: 0,
    };
    const pulse = sampleShortPulse(indicator, [], previous, 20_001, 40_000, 25_000)!;
    expect(pulse.skew).toBe(sign * 33_334);
    confirmPulse(pulse, 48_000);
    expect(pulse.skew).toBe(sign * 32_000);
    expect(pulse.visible).toBe(18_000);
    confirmPulse(pulse, 51_000);
    expect(pulse.skew).toBe(sign * 32_000);
  });

  it.each([false, true])(
    'offers a balanced short edge after its held refresh without skipping later input (changed=%s)',
    (changed) => {
      const presenter = withDarkFrame();
      let from = 0;
      const push = (index: number) => {
        const edge = 2 + index * 20_000 + Math.floor(index / 2) * 5 + (index % 2) * 2;
        const level = index % 2 ? 0 : 80;
        const next = accepted(from, edge, [point(from, 80 - level), point(edge, level)]);
        presenter.accept(solved(next), next, edge);
        from = edge;
      };
      // Observed short20 refreshes. The last HIGH was too brief to switch
      // at 187.6 ms, but its successor is already electrically confirmed.
      const refreshes = [
        22_300, 45_200, 70_900, 84_300, 111_800, 131_500, 151_000, 162_800, 178_200,
      ];
      for (const [index, time] of refreshes.entries()) {
        push(index);
        expect(drawFrame(presenter, time).get('led')).toBe(index % 2 ? 0 : 80);
      }
      push(9);
      let offers = 0;
      expect(presenter.prepareFrame(187_600, undefined, true, () => offers++)).toBeNull();
      expect(offers).toBe(1);
      expect(presenter.arduinoLStates().get('uno')).toBe(true);
      if (changed) push(10);
      const offer = presenter.prepareElapsedFrame(changed ? 203_100 : 189_000);
      if (changed) {
        expect(offer).toBeNull();
        expect(presenter.prepareFrame(207_400)?.brightness.get('led')).toBe(0);
        return;
      }
      expect(offer?.brightness.get('led')).toBe(0);
      expect(presenter.acknowledgeFrame(offer!, 198_500, true)).toBe(true);
      push(10);
      expect(presenter.prepareFrame(207_400)).toBeNull();
      expect(presenter.arduinoLStates().get('uno')).toBe(false);
      expect(drawFrame(presenter, 220_300).get('led')).toBe(80);
      expect(presenter.reanchorCount).toBe(0);
    },
  );

  it('keeps a late 20 ms edge after a slow synchronous SVG commit', () => {
    const presenter = withDarkFrame();
    let from = 0;
    let level = 0;
    for (const [index, [raf, ready]] of (
      [
        [21_000, 22_000],
        [47_000, 49_000],
        [59_000, 60_000],
        [80_100, 88_600],
        [96_200, 105_000],
      ] as const
    ).entries()) {
      const edge = 2 + index * 20_000 + Math.floor(index / 2) * 5 + (index % 2) * 2;
      const next = accepted(from, edge, [point(from, level), point(edge, 80 - level)]);
      presenter.accept(solved(next), next, edge);
      from = edge;
      level = 80 - level;
      const frame = presenter.prepareFrame(raf)!;
      expect(frame?.brightness.get('led')).toBe(level);
      expect(presenter.acknowledgeFrame(frame, ready, true)).toBe(true);
      expect(presenter.arduinoLStates().get('uno')).toBe(level > 0);
    }
  });

  it.each(
    [false, true].flatMap((between) =>
      [undefined, 5_015_004, 10_000_007].map((wake) => ({ between, wake })),
    ),
  )(
    'preserves the first long D13 pulse without losing a short successor (between paints $between, wake $wake)',
    ({ between, wake }) => {
      const presenter = withDarkFrame();
      const high = accepted(0, 1_000, [point(0, 0), point(2, 80), point(1_000, 80)]);
      presenter.accept(solved(high), high, 13_100);
      const first = between
        ? presenter.prepareElapsedFrame(18_000)
        : presenter.prepareFrame(30_900);
      expect(presenter.acknowledgeFrame(first!, between ? 18_000 : 34_900, true)).toBe(true);
      if (between) expect(presenter.prepareFrame(30_900)).toBeNull();
      drawFrame(presenter, 38_600);
      const hold = accepted(1_000, 4_976_000, [point(1_000, 80), point(4_976_000, 80)]);
      presenter.accept(solved(hold), hold, 4_979_000);
      drawFrame(presenter, 4_988_200);
      const low = accepted(4_976_000, 5_001_000, [
        point(4_976_000, 80),
        point(5_000_004, 0),
        point(5_001_000, 0),
      ]);
      presenter.accept(solved(low), low, 5_004_900);
      expect(presenter.prepareElapsedFrame(5_004_900)).toBeNull();
      const frame = presenter.prepareFrame(5_006_200, wake);
      if (wake !== 10_000_007) {
        expect(frame?.brightness.get('led')).toBe(0);
        expect(presenter.acknowledgeFrame(frame!, 5_006_200)).toBe(true);
        expect(presenter.arduinoLStates().get('uno')).toBe(false);
        const short = accepted(5_001_000, 5_016_000, [
          point(5_001_000, 0),
          point(5_015_004, 80),
          point(5_016_000, 80),
        ]);
        presenter.accept(solved(short), short, 5_017_000);
        expect(drawFrame(presenter, 5_022_000).get('led')).toBe(80);
        expect(presenter.arduinoLStates().get('uno')).toBe(true);
        return;
      }
      expect(frame).toBeNull();
      expect(presenter.arduinoLStates().get('uno')).toBe(true);
      expect(drawFrame(presenter, 5_022_000).get('led')).toBe(0);
      expect(presenter.arduinoLStates().get('uno')).toBe(false);
      expect(presenter.presentedMicroseconds).toBe(5_001_000);
      expect(presenter.reanchorCount).toBe(0);
    },
  );

  it.each(['complete', 'missed', 'stale'])(
    'starts mounting early only after witnessed startup frames (%s)',
    (cadence) => {
      const presenter = withDarkFrame();
      const high = accepted(0, 800, [point(0, 0), point(2, 80), point(800, 80)]);
      presenter.accept(solved(high), high, 13900);
      const first = presenter.prepareElapsedFrame(13900)!;
      expect(presenter.acknowledgeFrame(first, 24000, true)).toBe(true);
      expect(presenter.prepareFrame(26400)).toBeNull();
      for (const at of [37_200, 52_800, 69_300]) {
        if (cadence !== 'missed' || at !== 52_800) drawFrame(presenter, at);
      }
      const steady = accepted(800, 75_800, [point(800, 80), point(75_800, 80)]);
      presenter.accept(solved(steady), steady, 78_300);
      drawFrame(presenter, 86_000);
      drawFrame(presenter, cadence === 'stale' ? 94_100 : 103_100);
      const low = accepted(75800, 100600, [point(75800, 80), point(100004, 0), point(100600, 0)]);
      presenter.accept(solved(low), low, 104900);
      // Waiting to start the 11.6 ms mount at 119.4 ms leaves the first LOW
      // at 131 ms, over one refresh out of phase with the following LOW.
      const off = presenter.prepareElapsedFrame(104_900);
      if (cadence !== 'complete') {
        expect(off).toBeNull();
        expect(presenter.arduinoLStates().get('uno')).toBe(true);
        expect(drawFrame(presenter, 119_400).get('led')).toBe(0);
        return;
      }
      expect(off?.brightness.get('led')).toBe(0);
      expect(presenter.acknowledgeFrame(off!, 116_500, true)).toBe(true);
      expect(presenter.prepareFrame(119400)).toBeNull();
      expect(presenter.arduinoLStates().get('uno')).toBe(false);
      expect(presenter.presentedMicroseconds).toBe(100600);
    },
  );

  it.each([
    [100, 8, 118_000],
    [144, 11, 111_333],
  ])('protects the first phase at %i Hz', (hz, slot, expected) => {
    const presenter = withDarkFrame();
    const high = accepted(0, 800, [point(0, 0), point(2, 80), point(800, 80)]);
    presenter.accept(solved(high), high, 24_000);
    const first = presenter.prepareElapsedFrame(24_000)!;
    expect(presenter.acknowledgeFrame(first, 26_700, true)).toBe(true);
    const raf = (n: number) => 28_000 + Math.round((n * 1e6) / hz);
    expect(presenter.prepareFrame(raf(0))).toBeNull();
    for (let i = 1; i < slot; i++) drawFrame(presenter, raf(i));
    const low = accepted(800, 100_600, [point(800, 80), point(100_004, 0), point(100_600, 0)]);
    presenter.accept(solved(low), low, 103_200);
    expect(presenter.prepareElapsedFrame(103_200)).toBeNull();
    expect(presenter.prepareFrame(raf(slot), 200_007)).toBeNull();
    expect(raf(slot + 1)).toBe(expected);
    expect(drawFrame(presenter, expected).get('led')).toBe(0);
    expect(Math.abs(expected - raf(0) - 100_002)).toBeLessThanOrEqual(2000 + 1e6 / 60);
  });

  it('reserves time to mount the next SVG before deferring the first long D13 edge', () => {
    const presenter = withDarkFrame();
    const high = accepted(0, 1_000, [point(0, 0), point(2, 80), point(1_000, 80)]);
    presenter.accept(solved(high), high, 11_800);
    const frame = presenter.prepareFrame(30_300)!;
    expect(presenter.acknowledgeFrame(frame, 33_700, true)).toBe(true);
    drawFrame(presenter, 41_300);
    const held = accepted(1_000, 4_976_000, [point(1_000, 80), point(4_976_000, 80)]);
    presenter.accept(solved(held), held, 4_979_300);
    drawFrame(presenter, 4_991_100);
    const low = accepted(4_976_000, 5_001_000, [
      point(4_976_000, 80),
      point(5_000_004, 0),
      point(5_001_000, 0),
    ]);
    presenter.accept(solved(low), low, 5_004_500);
    // The following refresh starts at 5,024.4 ms. Its 12.1 ms SVG layout
    // would put the first LOW more than two display intervals behind.
    const next = presenter.prepareFrame(5_007_600, 10_000_007);
    expect(next?.brightness.get('led')).toBe(0);
    expect(next?.arduinoLStates.get('uno')).toBe(false);
    expect(presenter.acknowledgeFrame(next!, 5_019_700, true)).toBe(true);
    expect(presenter.presentedMicroseconds).toBe(5_001_000);
    expect(presenter.reanchorCount).toBe(0);
  });

  it.each([
    { paintCost: 3_200, deferred: false },
    { paintCost: 400, deferred: true },
  ])(
    'reserves the observed post-RAF cost of a between-frame HIGH ($paintCost µs)',
    ({ paintCost, deferred }) => {
      const presenter = withDarkFrame();
      const high = accepted(0, 900, [point(0, 0), point(2, 80), point(900, 80)]);
      presenter.accept(solved(high), high, 9_900);
      const first = presenter.prepareElapsedFrame(9_900)!;
      expect(presenter.acknowledgeFrame(first, 22_000, true)).toBe(true);
      expect(presenter.prepareFrame(30_700)).toBeNull();
      presenter.confirmVisiblePulse(first, 30_700 + paintCost);
      // The first reserved refresh has no synchronous mount cost. Ignoring
      // its actual paint tail can incorrectly spend the next refresh too.
      const steady = accepted(900, 9_975_500, [point(900, 80), point(9_975_500, 80)]);
      presenter.accept(solved(steady), steady, 9_977_500);
      drawFrame(presenter, 9_991_400);
      const low = accepted(9_975_500, 10_000_300, [
        point(9_975_500, 80),
        point(10_000_004, 0),
        point(10_000_300, 0),
      ]);
      presenter.accept(solved(low), low, 10_003_500);
      expect(presenter.prepareElapsedFrame(10_003_500)).toBeNull();
      const due = presenter.prepareFrame(10_007_900, 20_000_007);
      expect(due === null).toBe(deferred);
      expect(presenter.arduinoLStates().get('uno')).toBe(true);
      const next = due ?? presenter.prepareFrame(10_024_600)!;
      expect(next.brightness.get('led')).toBe(0);
      expect(next.arduinoLStates.get('uno')).toBe(false);
      expect(presenter.acknowledgeFrame(next, deferred ? 10_025_000 : 10_019_000, true)).toBe(true);
      expect(presenter.presentedMicroseconds).toBe(10_000_300);
      expect(presenter.reanchorCount).toBe(0);
    },
  );

  it.each([
    { period: 10_000_000, mount: 9_000, defer: false },
    { period: 10_000_000, mount: 1_200, defer: true },
    { period: 100_000, mount: 9_000, defer: true },
    { period: 50_000, mount: 9_000, defer: true },
  ])(
    'budgets a witnessed $mount µs mount after a steady $period µs phase',
    ({ period, mount, defer }) => {
      const presenter = withDarkFrame();
      const push = (from: number, to: number, level: number) => {
        const observation = accepted(from, to, [point(from, 80 - level), point(to, level)]);
        presenter.accept(solved(observation), observation, to);
      };
      push(0, 2, 80);
      drawFrame(presenter, 32_000);
      push(2, period + 4, 0);
      const raf = period + 23_100;
      const low = presenter.prepareFrame(raf, undefined, true)!;
      expect(presenter.acknowledgeFrame(low, raf + mount, true)).toBe(true);
      presenter.finishOpticalFrame(raf + mount);
      presenter.confirmVisiblePulse(low, raf + mount + 800);
      drawFrame(presenter, period + 40_000);

      // The next edge is solved before the first eligible refresh. A second
      // refresh plus another costly SVG mount can put it two frames behind.
      const edge = 2 * period + 7;
      push(period + 4, edge, 80);
      const due = presenter.prepareFrame(edge + 5_000);
      expect(due === null).toBe(defer);
      expect(presenter.presentedMicroseconds).toBe(period + 4);
      expect(presenter.arduinoLStates().get('uno')).toBe(false);
      const high = due ?? presenter.prepareFrame(edge + 21_700)!;
      expect(high.brightness.get('led')).toBe(80);
      expect(high.arduinoLStates.get('uno')).toBe(true);
      expect(presenter.acknowledgeFrame(high, edge + (defer ? 21_700 : 5_000) + mount)).toBe(true);
      expect(presenter.presentedMicroseconds).toBe(edge);
      expect(presenter.reanchorCount).toBe(0);
    },
  );

  it.each([
    { reserved: 5_030_300, idle: 7_000_020, defer: true },
    { reserved: 5_016_800, idle: 7_000_020, defer: false },
    { reserved: 5_030_300, idle: undefined, defer: false },
  ])(
    'measures a long LOW from its reserved refresh at $reserved with idle until $idle',
    ({ reserved, idle, defer }) => {
      const presenter = withDarkFrame();
      const push = (samples: ElectronicsLedTemporalSample[]) => {
        const observation = accepted(
          samples[0]!.atMicroseconds,
          samples.at(-1)!.atMicroseconds,
          samples,
        );
        presenter.accept(solved(observation), observation);
      };
      push([point(0, 0), point(4_000_012, 80), point(4_975_400, 80)]);
      drawFrame(presenter, 4_010_000);
      drawFrame(presenter, 4_016_000);
      drawFrame(presenter, 5_003_500);
      push([point(4_975_400, 80), point(5_000_014, 0), point(5_000_400, 0)]);
      const low = presenter.prepareElapsedFrame(5_006_100)!;
      expect(presenter.acknowledgeFrame(low, 5_010_000, true)).toBe(true);
      expect(presenter.prepareFrame(reserved)).toBeNull();
      push([point(5_000_400, 0), point(5_975_400, 0)]);
      for (let slot = 0; slot < 58; slot++) drawFrame(presenter, 5_036_800 + slot * 16_672);
      push([point(5_975_400, 0), point(6_000_017, 80), point(6_000_400, 80)]);
      if (defer) expect(presenter.prepareElapsedFrame(6_003_400)).toBeNull();
      const due = presenter.prepareFrame(6_004_500, idle);
      expect(due === null).toBe(defer);
      expect(presenter.arduinoLStates().get('uno')).toBe(false);
      const high = due ?? presenter.prepareFrame(6_020_300, idle)!;
      expect(high.brightness.get('led')).toBe(80);
      expect(presenter.acknowledgeFrame(high, 6_021_300, true)).toBe(true);
      expect(presenter.presentedMicroseconds).toBe(6_000_400);
      expect(presenter.reanchorCount).toBe(0);
    },
  );

  it('keeps the first measured period intact when both paint costs are already known', () => {
    const presenter = withDarkFrame();
    const transition = (from: number, at: number, level: number) => {
      const o = accepted(from, at, [point(from, 80 - level), point(at, level)]);
      presenter.accept(solved(o), o, at);
    };
    const paint = (at: number, cost: number) => {
      const frame = presenter.prepareFrame(at, undefined, true)!;
      expect(presenter.acknowledgeFrame(frame, at + 2_000, true)).toBe(true);
      presenter.finishOpticalFrame(at + 2_000);
      presenter.confirmVisiblePulse(frame, at + cost);
    };
    transition(0, 2, 80);
    paint(24_000, 7_000);
    drawFrame(presenter, 40_000);
    transition(2, 5_000_004, 0);
    paint(5_015_000, 5_000);
    drawFrame(presenter, 5_032_000);
    drawFrame(presenter, 9_986_700);
    transition(5_000_004, 10_000_007, 80);
    expect(presenter.prepareFrame(10_003_007, 15_000_009)).toBeNull();
    paint(10_020_000, 7_000);
    expect(presenter.arduinoLStates().get('uno')).toBe(true);
    expect(presenter.reanchorCount).toBe(0);
  });

  it('counts steady exposure from the witnessed LED, including a slow HIGH paint', () => {
    const presenter = withDarkFrame();
    const transition = (from: number, at: number, level: number) => {
      const o = accepted(from, at, [point(from, 80 - level), point(at, level)]);
      presenter.accept(solved(o), o, at);
    };
    // A paint can take longer than the synchronous mount. The next LOW
    // previously cut 21.5 ms off this HIGH despite an exact MCU history.
    transition(0, 2, 80);
    drawFrame(presenter, 24_000);
    const paint = (at: number, mount: number, cost: number) => {
      const frame = presenter.prepareFrame(at, undefined, true)!;
      expect(presenter.acknowledgeFrame(frame, at + mount, true)).toBe(true);
      presenter.finishOpticalFrame(at + mount);
      presenter.confirmVisiblePulse(frame, at + cost);
    };
    transition(2, 5_000_004, 0);
    paint(5_020_000, 3_000, 9_100);
    drawFrame(presenter, 5_038_000);
    transition(5_000_004, 10_000_007, 80);
    paint(10_020_400, 6_000, 13_600);
    drawFrame(presenter, 10_038_000);
    drawFrame(presenter, 14_986_700);
    transition(10_000_007, 15_000_009, 0);
    expect(presenter.prepareElapsedFrame(15_002_400)).toBeNull();
    expect(presenter.prepareFrame(15_003_400, 20_000_011)).toBeNull();
    expect(presenter.arduinoLStates().get('uno')).toBe(true);
    paint(15_021_200, 3_000, 9_100);
    expect(presenter.arduinoLStates().get('uno')).toBe(false);
    expect(presenter.presentedMicroseconds).toBe(15_000_009);
    expect(presenter.reanchorCount).toBe(0);
  });

  it('avoids shortening a steady five-second phase by two refreshes after a late commit', () => {
    const presenter = withDarkFrame();
    const change = (from: number, at: number, level: number) => {
      const observation = accepted(from, at, [point(from, 80 - level), point(at, level)]);
      presenter.accept(solved(observation), observation, at);
    };
    change(0, 2, 80);
    drawFrame(presenter, 24_000);
    change(2, 5_000_004, 0);
    drawFrame(presenter, 5_031_000);
    change(5_000_004, 10_000_007, 80);
    const high = presenter.prepareFrame(10_020_500)!;
    expect(presenter.acknowledgeFrame(high, 10_032_900, true)).toBe(true);
    drawFrame(presenter, 10_037_500);
    drawFrame(presenter, 14_986_800);
    change(10_000_007, 15_000_009, 0);
    expect(presenter.prepareFrame(15_004_200)).toBeNull();
    expect(presenter.arduinoLStates().get('uno')).toBe(true);
    expect(drawFrame(presenter, 15_020_200).get('led')).toBe(0);
    expect(presenter.arduinoLStates().get('uno')).toBe(false);
  });

  it('can mount a solved long successor between refreshes after a late first paint', () => {
    const presenter = withDarkFrame();
    const edge = 40_000_007;
    const change = (from: number, at: number, level: number) => {
      const observation = accepted(from, at, [point(from, 80 - level), point(at, level)]);
      presenter.accept(solved(observation), observation, at);
    };
    change(0, 2, 80);
    for (const t of [6_000, 14_000, 33_000, 19_989_000]) drawFrame(presenter, t);
    change(2, 20_000_004, 0);
    const low = presenter.prepareElapsedFrame(20_004_000)!;
    expect(presenter.acknowledgeFrame(low, 20_005_000)).toBe(true);
    expect(presenter.prepareFrame(20_027_000)).toBeNull();
    for (const t of [20_050_000, 30_000_000, 40_001_490]) drawFrame(presenter, t);
    change(20_000_004, edge, 80);
    const retries: number[] = [];
    const arrived = 40_004_590;
    expect(presenter.prepareElapsedFrame(arrived, (us) => retries.push(us))).toBeNull();
    expect(retries).toHaveLength(1);
    const due = arrived + retries[0]!;
    expect(due).toBeGreaterThan(arrived);
    expect(due).toBeLessThan(40_016_667);
    expect(presenter.prepareElapsedFrame(due - 1)).toBeNull();
    const high = presenter.prepareElapsedFrame(due)!;
    expect(presenter.arduinoLStates().get('uno')).toBe(false);
    expect(presenter.acknowledgeFrame(high, due)).toBe(true);
    expect(presenter.arduinoLStates().get('uno')).toBe(true);
    expect(presenter.prepareFrame(40_034_590)).toBeNull();
    expect(presenter.presentedMicroseconds).toBe(edge);
    expect(presenter.reanchorCount).toBe(0);
  });

  it('keeps the usual early offer once steady cycling has begun', () => {
    const presenter = withDarkFrame();
    const observation = accepted(0, 310_000, [
      point(0, 0),
      point(21, 80),
      point(100_023, 0),
      point(200_026, 80),
      point(300_028, 0),
      point(310_000, 0),
    ]);
    presenter.accept(solved(observation), observation, 0);
    for (const [wall, ack] of [
      [35_000, 38_000],
      [120_000, 120_000],
      [235_000, 238_000],
    ] as const) {
      const phase = presenter.prepareFrame(wall)!;
      expect(presenter.acknowledgeFrame(phase, ack)).toBe(true);
    }
    expect(presenter.prepareElapsedFrame(306_700)?.brightness.get('led')).toBe(0);
  });

  it.each([
    { firstPaint: 208_000, expectsEarly: true },
    { firstPaint: 221_000, expectsEarly: false },
  ])(
    'respects a steady phase first sampled at $firstPaint after the same commit',
    ({ firstPaint, expectsEarly }) => {
      const presenter = withDarkFrame();
      const observation = accepted(0, 305_000, [
        point(0, 0),
        point(21, 80),
        point(100_023, 0),
        point(200_026, 80),
        point(300_028, 0),
        point(305_000, 0),
      ]);
      presenter.accept(solved(observation), observation, 0);
      for (const [wall, ack] of [
        [35_000, 38_000],
        [120_000, 120_000],
        [205_000, 207_000],
      ] as const) {
        expect(presenter.acknowledgeFrame(presenter.prepareFrame(wall)!, ack)).toBe(true);
      }
      for (const wall of [firstPaint, 240_000, 260_000, 280_000]) {
        const high = presenter.prepareFrame(wall)!;
        expect(high.brightness.get('led')).toBe(80);
        expect(presenter.acknowledgeFrame(high, wall)).toBe(true);
      }
      const early = presenter.prepareElapsedFrame(301_500);
      expect(early !== null).toBe(expectsEarly);
      const low = early ?? presenter.prepareFrame(305_000)!;
      expect(low.brightness.get('led')).toBe(0);
      expect(low.arduinoLStates.get('uno')).toBe(false);
      expect(presenter.acknowledgeFrame(low, early ? 301_500 : 305_000)).toBe(true);
    },
  );

  it('does not extend a short pulse or queue missed opportunities after a stall', () => {
    for (const [off, secondRaf] of [
      [22_000, 23_000],
      [60_000, 1_000_000],
    ] as const) {
      const presenter = withDarkFrame();
      const observation = accepted(0, 80_000, [
        point(0, 0),
        point(10_000, 80),
        point(off, 0),
        point(80_000, 0),
      ]);
      presenter.accept(solved(observation), observation, 0);
      const high = presenter.prepareFrame(15_000)!;
      expect(presenter.acknowledgeFrame(high, 15_000, true)).toBe(true);
      const low = presenter.prepareFrame(secondRaf)!;
      expect(low.brightness.get('led')).toBe(0);
      expect(low.atMicroseconds).toBe(Math.min(secondRaf, 80_000));
    }
  });

  it('samples only elapsed accepted time and reserves the following actual RAF for exactly one ACK', () => {
    const presenter = withDarkFrame();
    const high = accepted(0, 23_000, [point(0, 0), point(20_000, 80), point(23_000, 80)]);
    presenter.accept(solved(high), high, 18_000);
    expect(presenter.prepareElapsedFrame(19_999)).toBeNull();
    const candidate = presenter.prepareElapsedFrame(21_000)!;
    expect(candidate.atMicroseconds).toBe(21_000);
    expect(candidate.brightness.get('led')).toBe(80);
    expect(candidate.arduinoLStates.get('uno')).toBe(true);
    expect(presenter.presentedMicroseconds).toBe(0);
    expect(presenter.acknowledgeFrame(candidate, 21_000, true)).toBe(true);
    expect(presenter.acknowledgeFrame(candidate, 21_000, true)).toBe(false);
    expect(presenter.prepareFrame(22_000)).toBeNull();
    expect(presenter.presentedMicroseconds).toBe(21_000);
    const next = presenter.prepareFrame(30_000)!;
    expect(next.atMicroseconds).toBe(23_000);
  });

  it('releases a declined native proposal for the ordinary RAF and clears its ownership on reset', () => {
    const presenter = withDarkFrame();
    const high = accepted(0, 23_000, [point(0, 0), point(20_000, 80), point(23_000, 80)]);
    presenter.accept(solved(high), high, 18_000);
    const candidate = presenter.prepareElapsedFrame(21_000)!;
    presenter.cancelElapsedFrame(candidate);
    expect(presenter.acknowledgeFrame(candidate, 21_000, true)).toBe(false);
    const normal = presenter.prepareFrame(22_000)!;
    expect(normal.atMicroseconds).toBe(22_000);
    expect(normal.brightness.get('led')).toBe(80);
    presenter.reset();
    expect(presenter.acknowledgeFrame(normal, 23_000, true)).toBe(false);
    expect(presenter.prepareElapsedFrame(23_000)).toBeNull();
  });

  it('leaves multiple due optical transitions to the ordinary RAF path without ACK', () => {
    const presenter = withDarkFrame();
    const pulse = accepted(0, 25_000, [
      point(0, 0),
      point(2_000, 80),
      point(20_000, 0),
      point(25_000, 0),
    ]);
    presenter.accept(solved(pulse), pulse, 25_000);
    expect(presenter.prepareElapsedFrame(25_000)).toBeNull();
    expect(presenter.presentedMicroseconds).toBe(0);
    expect(presenter.prepareFrame(10_000)?.brightness.get('led')).toBe(80);
  });

  it('leaves fast-cycle integration with the ordinary RAF path', () => {
    const presenter = withDarkFrame();
    const samples = [point(0, 0)];
    for (let index = 0; index < 16; index++)
      samples.push(point(index * 1_000 + 100, index % 2 === 0 ? 80 : 0));
    samples.push(point(16_000, 0));
    const pulse = accepted(0, 16_000, samples);
    presenter.accept(solved(pulse), pulse, 16_000);
    expect(presenter.prepareElapsedFrame(16_000)).toBeNull();
    expect(presenter.presentedMicroseconds).toBe(0);
    expect(presenter.prepareFrame(16_000)?.brightness.get('led')).toBeCloseTo(40);
  });
});
describe('accepted per-LED temporal presentation', () => {
  it.each([0.1, 0.5, 1, 2, 10])('presents actual accepted history at requested rate %s', (rate) => {
    const presentation = new LedTemporalPresentation();
    const observation = window(0, 125000, [square(0, 125000, 20000)]);
    presentation.accept(electrical(observation), observation, 0);
    drawFrame(presentation, 0);
    presentation.setPlaybackRate(rate, 1000);
    const frame = presentation.prepareFrame(11000)!;
    expect(frame.atMicroseconds).toBe(10000 * rate);
    expect(presentation.acknowledgeFrame(frame, 11000)).toBe(true);
    expect(presentation.presentedMicroseconds).toBe(10000 * rate);
  });

  it('settles an old proposed frame once at the latest rate without rewinding after a slow change', () => {
    const presentation = new LedTemporalPresentation();
    const observation = window(0, 125000, [square(0, 125000, 20000)]);
    presentation.accept(electrical(observation), observation, 0);
    drawFrame(presentation, 0);
    const old = presentation.prepareFrame(10000)!;
    presentation.setPlaybackRate(10, 11000);
    presentation.setPlaybackRate(0.1, 12000);
    expect(presentation.prepareFrame(50000)).toBe(old);
    expect(presentation.acknowledgeFrame(old, 50000)).toBe(true);
    expect(presentation.prepareFrame(51000)!.atMicroseconds).toBe(10100);
  });

  it('pauses a pending frame through its existing ACK, then holds the cursor across wall time', () => {
    const presentation = new LedTemporalPresentation();
    const observation = window(0, 125000, [square(0, 125000, 20000)]);
    presentation.accept(electrical(observation), observation, 0);
    drawFrame(presentation, 0);
    const proposed = presentation.prepareFrame(10000)!;
    presentation.setPlaybackRate(0, 11000);
    expect(presentation.prepareFrame(999999)).toBe(proposed);
    expect(presentation.acknowledgeFrame(proposed, 999999)).toBe(true);
    expect(presentation.prepareFrame(99999999)).toBeNull();
    expect(presentation.presentedMicroseconds).toBe(10000);
    presentation.setPlaybackRate(0.5, 99999999);
    expect(presentation.prepareFrame(100001999)!.atMicroseconds).toBe(11000);
  });

  it('allows only the complete initial endpoint while paused, including generic profiles', () => {
    const presentation = new LedTemporalPresentation();
    const observation = window(0, 0);
    presentation.setPlaybackRate(0, 0);
    presentation.acceptSnapshot(electrical(observation), 0);
    const initial = presentation.prepareFrame(50000)!;
    expect(initial.atMicroseconds).toBe(0);
    expect(presentation.acknowledgeFrame(initial, 50000)).toBe(true);
    expect(presentation.prepareFrame(100000)).toBeNull();
    presentation.setPlaybackRate(2, 100000);
    presentation.acceptSnapshot(electrical(observation), 12345);
    expect(presentation.prepareFrame(100001)!.atMicroseconds).toBe(12345);
  });

  it('publishes a ready joint HIGH on the next 40 ms RAF after native H0 ACK', () => {
    const presentation = new LedTemporalPresentation();
    const initial = window(
      0,
      0,
      ['d2', 'd3', 'd4'].map((id) => channel(id, [point(0, 0)])),
    );
    presentation.accept(electrical(initial), initial, 0);
    const h0 = presentation.prepareFrame(0)!;
    expect([...h0.brightness.values()]).toEqual([0, 0, 0]);
    // Only the real native/layout ACK permits progress, never preparation alone.
    expect(presentation.sample().size).toBe(0);
    expect(presentation.acknowledgeFrame(h0, 0, true)).toBe(true);
    expect(presentation.canPublishDistinctFrame).toBe(false);
    const observation = window(0, 6_250, [
      channel('d2', [point(0, 0), point(537, 70), point(6_250, 70)]),
      channel('d3', [point(0, 0), point(6_250, 0)]),
      channel('d4', [point(0, 0), point(6_250, 0)]),
    ]);
    presentation.accept(electrical(observation), observation, 1_000);
    expect(presentation.canPublishDistinctFrame).toBe(false);
    expect([...presentation.sample().values()]).toEqual([0, 0, 0]);
    const high = presentation.prepareFrame(40_000);
    expect(high).not.toBeNull();
    expect([...high!.brightness.values()]).toEqual([70, 0, 0]);
    expect(presentation.acknowledgeFrame(high!, 40_000, true)).toBe(true);
    expect(presentation.canPublishDistinctFrame).toBe(false);
    expect(40_000 - 1_000).toBeLessThanOrEqual(50_000);
  });

  it('ingests complete windows without publishing a frame or moving the acknowledged cursor', () => {
    const presentation = new LedTemporalPresentation();
    const first = window(0, 25_000, [square(0, 25_000, 100_000)]);
    presentation.accept(electrical(first), first, 0);
    expect(presentation.sample().size).toBe(0);
    expect(presentation.presentedMicroseconds).toBe(0);
    const initial = presentation.prepareFrame(10_000)!;
    expect(initial.atMicroseconds).toBe(0);
    expect(initial.brightness.get('led')).toBe(80);
    const next = window(25_000, 50_000, [square(25_000, 50_000, 100_000)]);
    presentation.accept(electrical(next), next, 20_000);
    expect(presentation.preparedFrame).toBe(initial);
    expect(presentation.sample().size).toBe(0);
    expect(presentation.prepareFrame(500_000)).toBe(initial);
    expect(presentation.presentedMicroseconds).toBe(0);
    expect(presentation.acknowledgeFrame(initial, 500_000)).toBe(true);
    expect(presentation.sample().get('led')).toBe(80);
    const after = presentation.prepareFrame(510_000)!;
    expect(after.atMicroseconds).toBe(50_000);
    expect(presentation.presentedMicroseconds).toBe(0);
  });

  it('recovers wall time only through complete accepted data after an underrun', () => {
    const presentation = new LedTemporalPresentation();
    const receive = (from: number, to: number, wall: number) => {
      const observation = window(from, to, [square(from, to, 100_000)]);
      presentation.accept(electrical(observation), observation, wall);
    };
    receive(0, 25_000, 0);
    drawFrame(presentation, 0);
    for (const wall of [40_000, 80_000, 120_000, 160_000, 200_000]) drawFrame(presentation, wall);
    expect(presentation.presentedMicroseconds).toBe(25_000);
    // Waiting for complete data does not permanently slow the physical clock.
    drawFrame(presentation, 1_000_000);
    receive(25_000, 50_000, 1_000_001);
    expect(presentation.presentedMicroseconds).toBe(25_000);
    drawFrame(presentation, 1_020_000);
    expect(presentation.presentedMicroseconds).toBe(50_000);
    for (let from = 50_000; from < 125_000; from += 25_000)
      receive(from, from + 25_000, 1_020_001 + from);
    for (let wall = 1_040_000; wall <= 1_600_000; wall += 20_000) drawFrame(presentation, wall);
    expect(presentation.presentedMicroseconds).toBe(125_000);
    expect(presentation.sample().get('led')).toBe(0);
    drawFrame(presentation, 1_620_000);
    expect(presentation.presentedMicroseconds).toBe(125_000);
    expect(presentation.reanchorCount).toBe(0);
  });

  it('prepares the first accepted native vector without publishing or skipping an intermediate phase', () => {
    const presentation = new LedTemporalPresentation();
    const observation: ElectronicsLedTemporalObservation = {
      ...window(0, 6_250, [
        channel('d2', [point(0, 0), point(7, 70), point(2_000, 0), point(6_250, 0)]),
        channel('d3', [point(0, 0), point(3_000, 70), point(6_250, 70)]),
        channel('d4', [point(0, 0), point(6_250, 0)]),
      ]),
      arduinoIndicators: [
        {
          componentId: 'uno',
          truncated: false,
          samples: [
            { atMicroseconds: 0, voltage: 0 },
            { atMicroseconds: 1_000, voltage: 5 },
            { atMicroseconds: 6_250, voltage: 0 },
          ],
        },
      ],
    };
    const result: SolveResult = {
      ...electrical(observation),
      components: [
        ...electrical(observation).components,
        { componentId: 'uno', current: 0, voltageDrop: 5, terminalVoltages: { d13: 0 } },
      ],
    };
    presentation.accept(result, observation, 0);
    drawFrame(presentation, 0);
    const next = presentation.nextNativeAssetFrame!;
    expect(next.atMicroseconds).toBe(7);
    expect([...next.brightness]).toEqual([
      ['d2', 70],
      ['d3', 0],
      ['d4', 0],
    ]);
    expect(next.arduinoLStates.get('uno')).toBe(false);
    // The endpoint is 010; the first future native need is the real 100 phase.
    expect(result.components[0]!.brightness).toBe(0);
    expect(result.components[1]!.brightness).toBe(70);
    expect(presentation.preparedFrame).toBeNull();
    expect(presentation.acknowledgeFrame({ ...next, token: 'native-preparation' }, 500)).toBe(
      false,
    );
    expect(presentation.presentedMicroseconds).toBe(0);
    expect([...presentation.sample().values()]).toEqual([0, 0, 0]);
    expect(classroomRequestedHorizon(0, 100_000, presentation.presentedMicroseconds)).toBe(50_000);
    // Repeated native preparation reads cannot count as shared RAFs.
    for (let read = 0; read < 10; read++) expect(presentation.nextNativeAssetFrame).toEqual(next);
    expect(presentation.canPublishDistinctFrame).toBe(false);
    const display = presentation.prepareFrame(1_000)!;
    expect(display.brightness.get('d2')).toBe(70);
    expect(presentation.acknowledgeFrame(display, 1_000)).toBe(true);
  });

  it('includes the accepted fast-cycle expiry when finding the next native asset', () => {
    const presentation = new LedTemporalPresentation();
    const fast = window(0, 25_000);
    presentation.accept(electrical(fast), fast, 0);
    drawUntil(presentation, 200_000);
    expect(presentation.sample().get('led')).toBe(40);
    const held = window(25_000, 50_000, [channel('led', [point(25_000, 0), point(50_000, 0)])]);
    presentation.accept(electrical(held), held, 200_000);
    expect(presentation.nextNativeAssetFrame?.atMicroseconds).toBe(41_667);
    expect(presentation.nextNativeAssetFrame?.brightness.get('led')).toBe(0);
    expect(presentation.sample().get('led')).toBe(40);
  });

  it('invalidates native preparation identity on Reset and rejected history', () => {
    const presentation = new LedTemporalPresentation();
    const observation = window(0, 0, [channel('led', [point(0, 80)])]);
    presentation.accept(electrical(observation), observation, 0);
    const first = presentation.nextNativeAssetFrame!;
    presentation.reset();
    expect(presentation.nextNativeAssetFrame).toBeNull();
    presentation.accept(electrical(observation), observation, 10_000);
    expect(presentation.nextNativeAssetFrame?.generation).not.toBe(first.generation);
    expect(presentation.presentedMicroseconds).toBe(0);
    expect(presentation.sample().size).toBe(0);
    presentation.accept({ ...electrical(observation), solved: false }, observation, 10_001);
    expect(presentation.nextNativeAssetFrame).toBeNull();
    expect(presentation.preparedFrame).toBeNull();
  });

  it('holds one immutable pending native frame while real ready data arrives', () => {
    const presentation = new LedTemporalPresentation();
    const first = window(0, 25_000, [
      channel('led', [point(0, 0), point(1, 80), point(25_000, 80)]),
    ]);
    presentation.accept(electrical(first), first, 0);
    drawFrame(presentation, 0);
    const high = presentation.prepareFrame(10_000)!;
    expect(high.brightness.get('led')).toBe(80);
    const next = window(25_000, 25_000, [channel('led', [point(25_000, 80)])]);
    presentation.accept(electrical(next), next, 50_000);
    for (const wall of [50_000, 100_000, 500_000]) {
      expect(presentation.prepareFrame(wall)).toBe(high);
      expect(presentation.sample().get('led')).toBe(0);
      expect(presentation.presentedMicroseconds).toBe(0);
      expect(
        classroomRequestedHorizon(0, wall, presentation.presentedMicroseconds),
      ).toBeLessThanOrEqual(50_000);
    }
    expect(presentation.acknowledgeFrame({ ...high }, 500_000)).toBe(false);
    expect(presentation.acknowledgeFrame(high, 500_000)).toBe(true);
    expect(presentation.sample().get('led')).toBe(80);
    const after = presentation.prepareFrame(510_000)!;
    expect(after.atMicroseconds).toBe(25_000);
  });

  it('requires the next shared RAF after an actual distinct DOM commit', () => {
    const presentation = new LedTemporalPresentation();
    const observation = window(0, 25_000, [
      channel('led', [point(0, 0), point(1, 80), point(25_000, 80)]),
    ]);
    presentation.accept(electrical(observation), observation, 0);
    const low = presentation.prepareFrame(0)!;
    expect(presentation.acknowledgeFrame(low, 1_000)).toBe(true);
    expect(presentation.canPublishDistinctFrame).toBe(false);
    const high = presentation.prepareFrame(17_000)!;
    expect(high.brightness.get('led')).toBe(80);
    expect(presentation.sample().get('led')).toBe(0);
    expect(presentation.acknowledgeFrame(high, 18_000)).toBe(true);
    expect(presentation.canPublishDistinctFrame).toBe(false);
    drawFrame(presentation, 34_000);
    expect(presentation.canPublishDistinctFrame).toBe(true);
  });

  it('keeps a single physical wall epoch across repeated delayed native ACKs', () => {
    const presentation = new LedTemporalPresentation();
    let from = 0;
    for (let wall = 0; wall <= 20_100_000; wall += 16_667) {
      const to = wall + 50_000;
      const observation = window(from, to, [square(from, to, 30_000)]);
      presentation.accept(electrical(observation), observation, wall);
      const frame = presentation.prepareFrame(wall)!;
      expect(frame.atMicroseconds).toBe(wall);
      // A 2ms React/native ACK cost on every frame must not accumulate drift.
      expect(presentation.acknowledgeFrame(frame, wall + 2_000)).toBe(true);
      expect(presentation.presentedMicroseconds).toBe(wall);
      from = to;
    }
  });

  it('samples independent staggered 30ms outputs at wall time without replay backlog', () => {
    const presentation = new LedTemporalPresentation();
    let from = 0;
    for (let wall = 0; wall <= 2_000_000; wall += 16_667) {
      const to = wall + 50_000;
      const offsets = [0, 10_000, 20_000];
      const components = offsets.map((offset, index) => {
        const at = (time: number) => point(time, Math.floor((time + offset) / 30_000) % 2 ? 0 : 80);
        const samples = [at(from)];
        for (
          let time = (Math.floor((from + offset) / 30_000) + 1) * 30_000 - offset;
          time < to;
          time += 30_000
        )
          samples.push(at(time));
        samples.push(at(to));
        return channel(`led${index}`, samples);
      });
      const observation = window(from, to, components);
      presentation.accept(electrical(observation), observation, wall);
      const frame = presentation.prepareFrame(wall)!;
      expect(frame.atMicroseconds).toBe(wall);
      for (const [index, offset] of offsets.entries())
        expect(frame.brightness.get(`led${index}`)).toBe(
          Math.floor((wall + offset) / 30_000) % 2 ? 0 : 80,
        );
      expect(presentation.acknowledgeFrame(frame, wall + 2_000)).toBe(true);
      from = to;
    }
  });

  it.each([0, 17_000, 1_000_000])(
    'bounds future model demand after a %i us host stall without a second clock',
    (stall) => {
      expect(ELECTRONICS_CLASSROOM_PACE).toBe(1);
      expect(ELECTRONICS_CLASSROOM_LOOKAHEAD_MICROSECONDS).toBe(50_000);
      expect(ELECTRONICS_CLASSROOM_LOOKAHEAD_MICROSECONDS / ELECTRONICS_CLASSROOM_PACE).toBe(
        50_000,
      );
      expect(LED_PRESENTATION_PHASE_LIMIT_MICROSECONDS).toBe(25_000);
      expect(classroomRequestedHorizon(70_000, 10_000, 0)).toBe(80_000);
      expect(classroomRequestedHorizon(70_000, 100_000 + stall, 0)).toBe(120_000);
      expect(classroomRequestedHorizon(70_000, 1_000_000 + stall, 100_000)).toBe(220_000);
      expect(classroomRequestedHorizon(70_000, -1, 0)).toBe(70_000);
    },
  );

  it.each(['reset', 'quality', 'unsolved', 'generation'] as const)(
    'cancels a pending native frame and its old ACK on %s',
    (reason) => {
      const presentation = new LedTemporalPresentation();
      const old = window(0, 25_000, [square(0, 25_000, 100_000)]);
      presentation.accept(electrical(old), old, 0);
      const pending = presentation.prepareFrame(0)!;
      if (reason === 'reset') presentation.reset();
      else if (reason === 'generation') {
        const seed = window(0, 0, [channel('led', [point(0, 0)])]);
        presentation.accept(electrical(seed), seed, 1_000_000);
      } else {
        const next = window(25_000, 25_000, [channel('led', [point(25_000, 0)])]);
        const result = electrical(next);
        if (reason === 'quality') result.quality!.passed = false;
        else result.solved = false;
        presentation.accept(result, next, 1_000_000);
      }
      expect(presentation.acknowledgeFrame(pending, 1_000_001)).toBe(false);
      expect(presentation.sample().size).toBe(0);
      expect(presentation.presentedMicroseconds).toBe(0);
      expect(presentation.arduinoLStates().size).toBe(0);
      const fresh = window(0, 25_000, [square(0, 25_000, 100_000, 0)]);
      presentation.accept(electrical(fresh), fresh, 1_010_000);
      const frame = presentation.prepareFrame(1_010_000)!;
      expect(frame.token).not.toBe(pending.token);
      expect(frame.atMicroseconds).toBe(0);
      expect(frame.brightness.get('led')).toBe(0);
    },
  );

  it.each([
    'neighbour edge',
    'reverted edge',
    'current only',
    'truncated',
    'missing prefix',
  ] as const)('does not borrow held time across a %s or fabricate missing coverage', (reason) => {
    const presentation = new LedTemporalPresentation();
    const first = window(0, 5_000, [
      channel('first', [point(0, 60), point(5_000, 60)]),
      channel('other', [point(0, 80), point(5_000, 80)]),
    ]);
    presentation.accept(electrical(first), first, 0);
    drawFrame(presentation, 0);
    drawFrame(presentation, 5_000);
    let other = channel('other', [
      point(5_000, 80),
      ...(reason === 'neighbour edge' ? [point(20_000, 0)] : []),
      ...(reason === 'reverted edge' ? [point(20_000, 0), point(21_000, 80)] : []),
      point(25_000, reason === 'neighbour edge' ? 0 : 80),
    ]);
    if (reason === 'current only')
      other = channel('other', [
        point(5_000, 80),
        { ...point(20_000, 80), current: 0.011 },
        { ...point(25_000, 80), current: 0.011 },
      ]);
    if (reason === 'truncated') other = { ...other, truncated: true };
    if (reason === 'missing prefix')
      other = { ...other, truncated: true, samples: [point(20_000, 80), point(25_000, 80)] };
    const next = window(5_000, 25_000, [
      channel('first', [point(5_000, 60), point(25_000, 60)]),
      other,
    ]);
    presentation.accept(electrical(next), next, 6_000);
    const frame = presentation.prepareFrame(6_000);
    if (reason === 'truncated' || reason === 'missing prefix') {
      expect(frame).toBeNull();
      expect(presentation.sample().size).toBe(0);
      expect(presentation.reanchorCount).toBe(1);
    } else {
      expect(frame!.atMicroseconds).toBe(6_000);
      expect([...frame!.brightness.values()]).toEqual([60, 80]);
      expect(presentation.reanchorCount).toBe(0);
    }
  });

  it.each([50_000, 100_000, 150_000, 200_000, 300_000])(
    'keeps complete joint order and half durations for an analytic %i us phase at the common pace',
    (half) => {
      const presentation = new LedTemporalPresentation();
      let committed = 0;
      const first = window(0, 0, [
        square(0, 0, half, 80, 'first'),
        square(0, 0, half * 2, 60, 'other'),
      ]);
      presentation.accept(electrical(first), first, 0);
      const edges: Array<{ at: number; lit: boolean }> = [];
      for (let wall = 0; wall <= half * 80; wall += 5_000) {
        const target = classroomRequestedHorizon(0, wall, presentation.presentedMicroseconds);
        if (target > committed) {
          const observation = window(committed, target, [
            square(committed, target, half, 80, 'first'),
            square(committed, target, half * 2, 60, 'other'),
          ]);
          presentation.accept(electrical(observation), observation, wall);
          committed = target;
        }
        drawFrame(presentation, wall);
        const frame = presentation.displayedFrame!;
        expect(frame.brightness.get('first')).toBe(
          Math.floor(frame.atMicroseconds / half) % 2 ? 0 : 80,
        );
        expect(frame.brightness.get('other')).toBe(
          Math.floor(frame.atMicroseconds / (half * 2)) % 2 ? 0 : 60,
        );
        const lit = frame.brightness.get('first')! > 0;
        if (!edges.length || edges.at(-1)!.lit !== lit) edges.push({ at: wall, lit });
        expect(committed - presentation.presentedMicroseconds).toBeLessThanOrEqual(50_000);
      }
      expect(edges.length).toBeGreaterThanOrEqual(9);
      for (let index = 1; index < edges.length; index++) {
        expect(edges[index]!.lit).not.toBe(edges[index - 1]!.lit);
        expect(edges[index]!.at - edges[index - 1]!.at).toBe(half / ELECTRONICS_CLASSROOM_PACE);
      }
      expect(presentation.reanchorCount).toBe(0);
    },
  );

  it('does not jump to the latest endpoint merely because the old 33.333ms receipt deadline elapsed', () => {
    const presentation = new LedTemporalPresentation();
    const observation = window(0, 25_000, [square(0, 25_000, 50_000)]);
    presentation.accept(electrical(observation), observation, 0);
    const prepared = presentation.prepareFrame(0)!;
    for (const wall of [33_333, 33_334, 50_000, 500_000]) {
      expect(presentation.prepareFrame(wall)).toBe(prepared);
      expect(presentation.presentedMicroseconds).toBe(0);
      expect(presentation.reanchorCount).toBe(0);
    }
    expect(presentation.acknowledgeFrame(prepared, 500_000)).toBe(true);
    expect(presentation.prepareFrame(510_000)!.atMicroseconds).toBe(25_000);
  });

  it('holds actual complete data on underrun and never advances a future edge', () => {
    const presentation = new LedTemporalPresentation();
    const first = window(0, 3_400, [channel('led', [point(0, 0), point(3, 80), point(3_400, 80)])]);
    presentation.accept(electrical(first), first, 0);
    for (let wall = 0; wall <= 100_000; wall += 5_000) drawFrame(presentation, wall);
    expect(presentation.presentedMicroseconds).toBe(3_400);
    expect(presentation.sample().get('led')).toBe(80);
    const next = window(3_400, 25_000, [
      channel('led', [point(3_400, 80), point(10_000, 0), point(25_000, 0)]),
    ]);
    presentation.accept(electrical(next), next, 100_001);
    drawFrame(presentation, 120_000);
    expect(presentation.presentedMicroseconds).toBe(25_000);
    expect(presentation.sample().get('led')).toBe(0);
    drawFrame(presentation, 140_000);
    expect(presentation.sample().get('led')).toBe(0);
    drawFrame(presentation, 160_000);
    expect(presentation.sample().get('led')).toBe(0);
  });

  it('retains fast-cycle integrals while the frame clock and native ACK remain independent', () => {
    const presentation = new LedTemporalPresentation();
    const observation = window(0, 25_000);
    expect(presentation.accept(electrical(observation), observation, 0).get('led')).toBe(40);
    drawFrame(presentation, 0);
    expect(presentation.sample().get('led')).toBe(80);
    for (const wall of [16_667, 33_334, 50_001]) drawFrame(presentation, wall);
    expect(presentation.sample().get('led')).toBe(40);
    // The actual fast-cycle mean is sampled on the real wall clock.
    expect(presentation.displayedFrame!.atMicroseconds).toBe(25_000);
    expect(presentation.reanchorCount).toBe(0);
  });

  it('publishes only real endpoints for circuits without a timed Arduino history', () => {
    const presentation = new LedTemporalPresentation();
    const first = window(0, 0, [channel('led', [point(0, 80)])]);
    presentation.acceptSnapshot(electrical(first), 0);
    expect(presentation.sample().size).toBe(0);
    drawFrame(presentation, 0);
    const next = window(25_000, 25_000, [channel('led', [point(25_000, 60)])]);
    presentation.acceptSnapshot(electrical(next), 25_000);
    expect(presentation.sample().get('led')).toBe(80);
    drawFrame(presentation, 20_000);
    drawFrame(presentation, 40_000);
    drawFrame(presentation, 60_000);
    expect(presentation.presentedMicroseconds).toBe(25_000);
    expect(presentation.sample().get('led')).toBe(60);
  });

  it.each(['failure', 'reverse history'] as const)(
    'invalidates an uncommitted positive asset when %s excludes its optical channel',
    (reason) => {
      const presentation = new LedTemporalPresentation();
      const first = window(0, 10_000, [
        channel('led', [point(0, 80), point(5_000, 0), point(10_000, 0)]),
      ]);
      presentation.accept(electrical(first), first, 0);
      const old = presentation.prepareFrame(0)!;
      expect(old.brightness.get('led')).toBe(80);
      const next = window(10_000, 25_000, [channel('led', [point(10_000, 0), point(25_000, 0)])]);
      const result = electrical(next);
      Object.assign(
        result.components[0]!,
        reason === 'failure'
          ? { presentationState: 'failed' }
          : { junctionState: 'reverse_blocking' },
      );
      const before = JSON.stringify(result);
      presentation.accept(result, next, 10_000);
      expect(presentation.acknowledgeFrame(old, 10_001)).toBe(false);
      const replacement = presentation.prepareFrame(20_000)!;
      expect(replacement.token).not.toBe(old.token);
      expect(replacement.brightness.has('led')).toBe(false);
      expect(JSON.stringify(result)).toBe(before);
    },
  );

  it('preserves the saved ed14 startup receipt/RAF prefix on the acknowledged classroom cursor', () => {
    // Original owner-blink-100 raw, relative to its actual H0 receipt2670.4ms.
    // Preserve every ready/RAF through the failed receipt3021.1ms; the original
    // expiry mark3021.3ms follows callback bookkeeping by0.2ms.
    const ready = [
      [0, 0],
      [31_100, 11_500],
      [50_800, 27_700],
      [76_900, 49_800],
      [91_200, 62_100],
      [113_100, 80_600],
      [133_200, 100_400],
      [154_100, 125_400],
      [165_800, 147_700],
      [179_400, 160_000],
      [193_000, 174_500],
      [204_700, 179_500],
      [216_100, 199_000],
      [225_500, 208_900],
      [233_500, 224_900],
      [248_700, 230_000],
      [264_000, 252_900],
      [270_300, 261_600],
      [278_600, 270_100],
      [290_600, 277_700],
      [299_500, 290_600],
      [307_500, 297_800],
      [317_000, 309_700],
      [329_100, 322_800],
      [332_800, 327_700],
      [350_700, 340_300],
    ];
    const raf = [
      7800, 19_200, 42_000, 53_400, 79_700, 88_900, 110_300, 123_200, 140_600, 152_300, 173_000,
      190_500, 202_700, 223_000, 245_200, 256_000, 269_000, 287_700, 306_100, 319_100, 338_300,
    ];
    const presentation = new LedTemporalPresentation();
    const events = [
      ...ready.map(([at, to]) => ({ at: at!, to })),
      ...raf.map((at) => ({ at, to: undefined })),
    ].sort((left, right) => left.at - right.at);
    let from = 0;
    const states: boolean[] = [];
    for (const event of events) {
      let display: ReadonlyMap<string, number>;
      if (event.to !== undefined) {
        const observation = window(from, event.to, [
          ...[0, 1, 2].map((index) => {
            const edges = [4, 100_008, 200_013, 300_017].map((at) => at + index);
            const at = (time: number) => {
              const brightness = edges.filter((edge) => edge <= time).length % 2 ? 70.02 : 0;
              return { atMicroseconds: time, brightness, current: brightness ? 0.009058135491 : 0 };
            };
            return channel(`led${index}`, [
              at(from),
              ...edges.filter((edge) => edge > from && edge < event.to!).map(at),
              ...(event.to !== from ? [at(event.to)] : []),
            ]);
          }),
          channel('led3', [
            point(from, 70.91),
            ...(event.to !== from ? [point(event.to, 70.91)] : []),
          ]),
        ]);
        presentation.accept(electrical(observation), observation, event.at);
        display = presentation.sample();
        from = event.to;
      } else display = drawFrame(presentation, event.at);
      const lit = display.get('led0')! > 0;
      if (!states.length || states.at(-1) !== lit) states.push(lit);
      expect(presentation.reanchorCount).toBe(0);
    }
    // Original complete windows are deliberately ingested at their old receipt
    // times, even though the new host caps future data more tightly. Drain the
    // retained physical prefix with declared 10 ms RAFs, without a new receipt.
    for (let wall = 360_000; wall <= 3_600_000; wall += 10_000) {
      const display = drawFrame(presentation, wall);
      const lit = (display.get('led0') ?? 0) > 0;
      if (states.at(-1) !== lit) states.push(lit);
    }
    expect(states).toEqual([false, true, false, true, false]);
    expect(presentation.presentedMicroseconds).toBe(340_300);
    expect(presentation.reanchorCount).toBe(0);
  });

  it.each([
    {
      name: 'no-delay9.6ms',
      edges: [4, 5, 6],
      ready: [
        [2898.1, 0],
        [2948.8, 9600],
        [3002.5, 34600],
        [3046.5, 59600],
        [3114.5, 84600],
      ],
      raf: [
        2904.9, 2921.2, 2937.7, 2958.3, 2975.1, 2987.4, 3021.3, 3028.2, 3049.6, 3070.6, 3077.1,
        3110.6, 3128,
      ],
    },
    {
      name: 'millis3.4/21.2ms',
      edges: [3, null, 5],
      ready: [
        [2486.5, 0],
        [2513.5, 3400],
        [2589.1, 21200],
        [2698.4, 46200],
      ],
      raf: [
        2499.5, 2516, 2532.9, 2550.5, 2574.6, 2587.7, 2599.3, 2618.4, 2633.2, 2648.9, 2665.4,
        2682.3, 2700.8,
      ],
    },
  ])(
    'preserves the saved393 $name startup receipts and RAFs on one acknowledged cursor',
    ({ edges, ready, raf }) => {
      // Original owner-execution-no-delay-realtime / owner-r18-millis-independent
      // raw receipts and RAFs, rounded only from browser milliseconds to integer
      // microseconds. These startup samples contain no later optical transitions.
      const presentation = new LedTemporalPresentation();
      const events = [
        ...ready.map(([at, to]) => ({ at: Math.round(at! * 1000), to })),
        ...raf.map((at) => ({ at: Math.round(at * 1000), to: undefined })),
      ].sort((left, right) => left.at - right.at);
      let from = 0;
      for (const event of events) {
        let display: ReadonlyMap<string, number>;
        if (event.to !== undefined) {
          const to = event.to;
          const observation = window(
            from,
            to,
            edges.map((edge, index) => {
              const at = (time: number) => {
                const brightness = edge !== null && time >= edge ? 70.02 : 0;
                return {
                  atMicroseconds: time,
                  brightness,
                  current: brightness > 0 ? 0.009058135491 : 0,
                };
              };
              const samples = [at(from)];
              if (edge !== null && edge > from && edge < to) samples.push(at(edge));
              if (to !== from) samples.push(at(to));
              return channel(`led${index}`, samples);
            }),
          );
          presentation.accept(electrical(observation), observation, event.at);
          display = presentation.sample();
          from = to;
        } else display = drawFrame(presentation, event.at);
        // A ready callback is ingestion only. Every displayed value must be
        // justified at the actual acknowledged model time, including startup.
        const acknowledged = presentation.displayedFrame;
        expect([...display.values()]).toEqual(
          acknowledged
            ? edges.map((edge) =>
                edge !== null && acknowledged.atMicroseconds >= edge ? 70.02 : 0,
              )
            : [],
        );
        expect(presentation.presentedMicroseconds).toBeLessThanOrEqual(from);
        expect(presentation.reanchorCount).toBe(0);
      }
    },
  );

  it('keeps a real 1ms neighbour visible before, at and after another LED thermally fails', () => {
    const parsed = parseElectronicsEngineDocument({
      schemaVersion: 4,
      components: [
        {
          id: 'uno',
          kind: 'visual',
          componentTypeId: 'arduino-uno',
          value: 5,
          position: { x: 0, y: 0 },
          pinIds: ['d13', 'd12', 'd11', 'power-5v', 'power-3v3', 'power-gnd-1'],
          stateProperties: {
            // The unprotected 5V LED heats from time zero. Let the real MCU
            // wait during warmup, then measure multiple actual 1ms cycles
            // before the failure boundary; earlier switching is not required.
            arduinoSource:
              'void setup(){pinMode(12,OUTPUT);delay(3990);}void loop(){digitalWrite(12,HIGH);delay(1);digitalWrite(12,LOW);delay(1);}',
          },
        },
        {
          id: 'overdriven',
          kind: 'led',
          componentTypeId: 'led-5mm',
          value: 2,
          position: { x: 50, y: 0 },
          pinIds: ['anode', 'cathode'],
        },
        {
          id: 'protected',
          kind: 'led',
          componentTypeId: 'led-5mm',
          value: 2,
          position: { x: 100, y: 0 },
          pinIds: ['anode', 'cathode'],
        },
        {
          id: 'resistor',
          kind: 'resistor',
          componentTypeId: 'resistor-axial',
          value: 330,
          position: { x: 100, y: 50 },
          pinIds: ['lead-1', 'lead-2'],
        },
      ],
      connections: [
        {
          id: 'overdrive',
          from: { componentId: 'uno', terminal: 'power-5v' },
          to: { componentId: 'overdriven', terminal: 'anode' },
        },
        {
          id: 'overground',
          from: { componentId: 'overdriven', terminal: 'cathode' },
          to: { componentId: 'uno', terminal: 'power-gnd-1' },
        },
        {
          id: 'drive',
          from: { componentId: 'uno', terminal: 'd12' },
          to: { componentId: 'resistor', terminal: 'lead-1' },
        },
        {
          id: 'series',
          from: { componentId: 'resistor', terminal: 'lead-2' },
          to: { componentId: 'protected', terminal: 'anode' },
        },
        {
          id: 'ground',
          from: { componentId: 'protected', terminal: 'cathode' },
          to: { componentId: 'uno', terminal: 'power-gnd-1' },
        },
      ],
    });
    if (!parsed.ok) throw new Error(parsed.message);
    const presentation = new LedTemporalPresentation();
    let state: ElectronicsTimedState | undefined;
    let expectedMean = 0;
    for (const horizon of [3_999_999, 4_000_000, 4_000_001]) {
      const session = createElectronicsAdvanceSession(
        parsed.document,
        { requestedHorizonMicroseconds: horizon, ...(state ? { state } : {}) },
        { observeLedTemporal: true },
      );
      let done = session.step();
      for (let batch = 1; !done && batch < 100_000; batch++) done = session.step();
      if (!done) throw new Error('bounded mixed LED request did not finish');
      expect(done.executionStatus, JSON.stringify(done.diagnostics)).toBe('ready');
      const result = done.observation!;
      const damaged = result.components.find(
        (component) => component.componentId === 'overdriven',
      )!;
      if (horizon < 4_000_000) {
        // The destructive operating-point preview still conducts. stressState
        // alone must neither fabricate an open device nor silence its neighbour.
        expect(damaged).toMatchObject({
          lit: true,
          stressState: 'burned',
          damageState: 'none',
          presentationState: 'destructive',
        });
        expect(damaged.current).toBeGreaterThan(0.3);
      } else {
        expect(damaged).toMatchObject({
          lit: false,
          current: 0,
          brightness: 0,
          deviceHealth: 'failed_open',
          damageState: 'failed',
          presentationState: 'failed',
        });
      }
      expect(result.ledTemporal).toBeDefined();
      // Same structural status adapter as the Worker; all solved component,
      // node and quality values remain the actual engine observation.
      const presented = { ...result, status: 'solved' } as SolveResult;
      const projected = presentation.accept(presented, result.ledTemporal);
      const healthy = projected.get('protected');
      expect(healthy).toBeGreaterThan(0);
      expect(projected.has('overdriven')).toBe(false);
      if (horizon < 4_000_000) {
        const peak = Math.max(
          ...result
            .ledTemporal!.components.find((component) => component.componentId === 'protected')!
            .samples.map((sample) => sample.brightness),
        );
        expect(healthy! / peak).toBeCloseTo(0.5, 2);
        expectedMean = healthy!;
      } else expect(healthy).toBeCloseTo(expectedMean, 8);
      state = done.state;
    }
  });

  it.each([2_000_000, 100_000, 50_000])(
    'preserves instantaneous visible phases of %i us',
    (half) => {
      const presentation = new LedTemporalPresentation();
      for (let from = 0; from < half * 4; from += 25_000) {
        const observation = window(from, from + 25_000, [square(from, from + 25_000, half)]);
        expect(presentation.accept(electrical(observation), observation).size).toBe(0);
      }
    },
  );

  it.each([1000, 16_666])(
    'shows a steady measured cycle mean at %i us phases without a window beat',
    (half) => {
      const presentation = new LedTemporalPresentation();
      let from = 0;
      const terminalBrightness = new Set<number>();
      for (let index = 1; index <= 30; index++) {
        const to = from + [11_137, 24_923, 17_003][index % 3]!;
        const observation = window(from, to, [square(from, to, half)]);
        const result = electrical(observation);
        const mean = presentation.accept(result, observation).get('led');
        if (to > half * 5) expect(mean).toBeCloseTo(40, 10);
        terminalBrightness.add(result.components[0]!.brightness!);
        from = to;
      }
      expect([...terminalBrightness].sort()).toEqual([0, 80]);
    },
  );

  it('integrates unequal actual optical phases instead of averaging their states or current', () => {
    const samples = [point(0, 80)];
    for (let cycle = 0; cycle < 4; cycle++) {
      samples.push(point(cycle * 4000 + 1000, 0));
      samples.push(point((cycle + 1) * 4000, 80));
    }
    const observation = window(0, 16_000, [channel('led', samples)]);
    expect(
      new LedTemporalPresentation().accept(electrical(observation), observation).get('led'),
    ).toBe(20);
  });

  it('keeps a fast, a slow and a constant output independent', () => {
    const presentation = new LedTemporalPresentation();
    let from = 0;
    for (const to of [17_003, 41_997, 67_001, 90_007]) {
      const observation = window(from, to, [
        square(from, to, 1000, 80, 'fast'),
        square(from, to, 50_000, 60, 'slow'),
        channel('steady', [point(from, 30), point(to, 30)]),
      ]);
      const projection = presentation.accept(electrical(observation), observation);
      expect([...projection]).toEqual([['fast', 40]]);
      from = to;
    }
  });

  it.each([0, 80])(
    'replaces the previous average promptly after the output holds at %i',
    (level) => {
      const presentation = new LedTemporalPresentation();
      const fast = window(0, 10_000);
      expect(presentation.accept(electrical(fast), fast).get('led')).toBe(40);
      const held = window(10_000, 36_000, [
        channel('led', [point(10_000, 80), point(10_001, level), point(36_000, level)]),
      ]);
      expect(presentation.accept(electrical(held), held).size).toBe(0);
      expect(electrical(held).components[0]!.brightness).toBe(level);
    },
  );

  it('forgets history on reset and on missing or noncontiguous observations', () => {
    const presentation = new LedTemporalPresentation();
    const fast = window(0, 10_000);
    expect(presentation.accept(electrical(fast), fast).get('led')).toBe(40);
    presentation.reset();
    const short = window(0, 500);
    expect(presentation.accept(electrical(short), short).size).toBe(0);
    presentation.accept(electrical(fast), fast);
    presentation.accept(electrical(fast));
    const next = window(10_000, 10_500);
    expect(presentation.accept(electrical(next), next).size).toBe(0);
    presentation.accept(electrical(fast), fast);
    const gap = window(11_000, 11_500);
    expect(presentation.accept(electrical(gap), gap).size).toBe(0);
  });

  it.each(['reverse', 'burned', 'disconnected'])(
    'cannot override an actual %s electrical state',
    (failure) => {
      const observation = window(0, 10_000);
      const result = electrical(observation);
      const component = result.components[0]!;
      const changed =
        failure === 'reverse'
          ? { ...component, junctionState: 'reverse_blocking' }
          : failure === 'burned'
            ? { ...component, presentationState: 'failed', stressState: 'burned' }
            : { ...component, brightness: 0, current: 0 };
      expect(
        new LedTemporalPresentation().accept(
          { ...result, components: [changed] } as SolveResult,
          observation,
        ).size,
      ).toBe(0);
    },
  );

  it('retains the true cycle mean even when the bounded raw trace has overflowed', () => {
    const full = square(0, 2000, 1);
    const component = { ...full, truncated: true, samples: full.samples.slice(-512) };
    const observation = window(0, 2000, [component]);
    expect(component.transitionCount).toBe(2000);
    expect(
      new LedTemporalPresentation().accept(electrical(observation), observation).get('led'),
    ).toBe(40);
  });

  it.each([0, 80])(
    'expires a former fast cycle exactly 16,667 us after the last edge, held %i',
    (level) => {
      for (const age of [16_666, 16_667]) {
        const presentation = new LedTemporalPresentation();
        // End at the existing edge into the requested held state, so no programme
        // change or structural reset is invented at an already committed time.
        const lastEdge = level === 0 ? 11_000 : 10_000;
        const fast = window(0, lastEdge);
        presentation.accept(electrical(fast), fast);
        const held = window(lastEdge, lastEdge + age, [
          channel('led', [point(lastEdge, level), point(lastEdge + age, level)]),
        ]);
        const mean = presentation.accept(electrical(held), held).get('led');
        if (age === 16_666) expect(mean).toBe(40);
        else expect(mean).toBeUndefined();
      }
    },
  );

  it.each(['reverse', 'burned', 'disconnected'])(
    'keeps a healthy fast neighbour when a second LED is %s',
    (failure) => {
      const observation = window(0, 10_000, [
        square(0, 10_000, 1000, 80, 'healthy'),
        channel('other', [point(0, 0), point(10_000, 0)]),
      ]);
      const result = electrical(observation);
      const other = result.components[1]!;
      const state =
        failure === 'reverse'
          ? { junctionState: 'reverse_blocking' }
          : failure === 'burned'
            ? { presentationState: 'failed', stressState: 'burned' }
            : {};
      const projection = new LedTemporalPresentation().accept(
        { ...result, components: [result.components[0]!, { ...other, ...state }] } as SolveResult,
        observation,
      );
      expect([...projection]).toEqual([['healthy', 40]]);
    },
  );

  it.each(['nan', 'integral', 'order', 'duplicate', 'end', 'summary', 'profile'])(
    'rejects malformed %s metadata and clears old history',
    (kind) => {
      const presentation = new LedTemporalPresentation();
      const initial = window(0, 10_000);
      presentation.accept(electrical(initial), initial);
      const valid = window(10_000, 20_000);
      const malformed = structuredClone(valid);
      const component = malformed.components[0]!;
      if (kind === 'nan') Object.assign(component.samples[1]!, { brightness: NaN });
      if (kind === 'integral') Object.assign(component, { brightnessIntegral: -1 });
      if (kind === 'order') Object.assign(component.samples[1]!, { atMicroseconds: 9000 });
      if (kind === 'duplicate') Object.assign(malformed, { components: [component, component] });
      if (kind === 'end') Object.assign(component.samples.at(-1)!, { atMicroseconds: 19_999 });
      if (kind === 'summary') Object.assign(component, { transitionCount: 1 });
      if (kind === 'profile') Object.assign(malformed, { profile: 'invented' });
      expect(presentation.accept(electrical(valid), malformed).size).toBe(0);
      const next = window(20_000, 20_500);
      expect(presentation.accept(electrical(next), next).size).toBe(0);
    },
  );
});

describe('Arduino L and ordinary LED share one presentation cursor', () => {
  it('uses the shared cursor for both canonical and legacy Uno identities', () => {
    // Execute the production selector so a variant-only saved board cannot silently
    // fall back to the newer electrical result while its LED uses the older cursor.
    const source = ts.createSourceFile(
      'use-electronics-workbench.ts',
      readFileSync(new URL('../use-electronics-workbench.ts', import.meta.url), 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    const declarations: string[] = [];
    const visit = (node: ts.Node): void => {
      if (
        ts.isFunctionDeclaration(node) &&
        (node.name?.text === 'componentArduinoLActive' || node.name?.text === 'isArduinoUno')
      )
        declarations.push(node.getText(source));
      ts.forEachChild(node, visit);
    };
    visit(source);
    expect(declarations).toHaveLength(2);
    const state = {
      simulationRunning: true,
      liveObservation: { frame: { arduinoLStates: new Map([['uno', true]]) } } as {
        frame: { arduinoLStates: ReadonlyMap<string, boolean> };
      } | null,
    };
    Object.assign(state, {
      nativeOpticalPresentation: { getSnapshot: () => ({ committed: state.liveObservation }) },
    });
    const active = runInNewContext(
      ts.transpileModule(`${declarations.join('\n')}\ncomponentArduinoLActive;`, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      }).outputText,
      state,
    ) as (component: Record<string, unknown>) => boolean | undefined;
    const canonical = { id: 'uno', componentTypeId: 'arduino-uno' };
    const legacy = { id: 'uno', variantId: 'arduino-uno' };
    expect(active(canonical)).toBe(true);
    expect(active(legacy)).toBe(true);
    expect(active({ id: 'uno', componentTypeId: 'led-5mm' })).toBeUndefined();
    expect(active({ id: 'other-uno', variantId: 'arduino-uno' })).toBeUndefined();
    state.liveObservation = { frame: { arduinoLStates: new Map([['uno', false]]) } };
    expect(active(canonical)).toBe(false);
    expect(active(legacy)).toBe(false);
    state.simulationRunning = false;
    expect(active(legacy)).toBeUndefined();
    state.simulationRunning = true;
    state.liveObservation = null;
    expect(active(legacy)).toBeUndefined();
  });

  function indicatorWindow(
    from: number,
    to: number,
    edges: readonly [number, number][],
    external: 'connected' | 'dark' | 'absent',
  ): ElectronicsLedTemporalObservation {
    const samples = edges.map(([atMicroseconds, voltage]) => ({ atMicroseconds, voltage }));
    return {
      profile: 'ordinary-led-held-v1',
      fromMicroseconds: from,
      toMicroseconds: to,
      components:
        external === 'absent'
          ? []
          : [
              channel(
                'led',
                edges.map(([at, voltage]) =>
                  point(at, external === 'connected' && voltage >= 2.5 ? 80 : 0),
                ),
              ),
            ],
      arduinoIndicators: [{ componentId: 'uno', samples, truncated: false }],
    };
  }

  function solved(observation: ElectronicsLedTemporalObservation): SolveResult {
    const result = electrical(observation);
    return {
      ...result,
      components: [
        ...result.components,
        {
          componentId: 'uno',
          current: 0,
          voltageDrop: 0,
          lit: false,
          terminalVoltages: { d13: observation.arduinoIndicators![0]!.samples.at(-1)!.voltage },
        },
      ],
    };
  }

  it.each([
    {
      excess: 'light',
      external: 'connected',
      phase: 20000,
      frames: [
        16700, 31000, 48200, 64300, 82000, 97900, 114900, 131900, 148000, 166300, 181400, 198600,
        214900, 231500, 248200, 264200, 281900, 298000, 315900, 331700, 348200, 366400, 381400,
        399000, 414900, 431600, 448100,
      ],
      arrivals: [0, 1, 2, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 16, 17, 18, 19, 20, 21, 23, 24],
    },
    {
      excess: 'dark',
      external: 'connected',
      phase: 20000,
      frames: [
        5200, 18900, 34800, 52200, 69000, 84500, 102300, 118400, 136200, 151800, 168900, 187400,
        201300, 218200, 236300, 252200, 268400, 284500, 301700, 319200, 336000, 351800, 369100,
        386600, 401200, 418100, 435100,
      ],
      arrivals: [1, 2, 3, 4, 6, 7, 8, 9, 10, 11, 13, 14, 15, 16, 18, 19, 20, 21, 22, 23, 25],
    },
    {
      excess: 'dark at 30 ms',
      external: 'connected',
      phase: 30000,
      frames: [
        16600, 31800, 47600, 64300, 82700, 97700, 116800, 131700, 148400, 164400, 182000, 198100,
        215600, 231100, 249500, 264800, 281400, 298500, 315000, 331500, 348600, 364300, 382200,
        399000, 415100, 432000, 448500, 464500, 482800, 498100, 517300, 531400, 548700, 564400,
        581400, 598500, 614300, 632400, 648600,
      ],
      arrivals: [0, 2, 4, 5, 7, 9, 11, 12, 14, 16, 18, 20, 22, 23, 25, 27, 29, 30, 32, 34, 36],
    },
    {
      // The next LOW is already available when the deferred HIGH first
      // gets an opportunity. The external LED never changes in this run.
      excess: 'light on the board only',
      external: 'dark',
      phase: 20000,
      frames: [
        16700, 31000, 48200, 64300, 82000, 97900, 114900, 131900, 148000, 166300, 181400, 198600,
        214900, 231500, 248200, 264200, 281900, 298000, 315900, 331700, 348200, 366400, 381400,
        399000, 414900, 431600, 448100,
      ],
      arrivals: [0, 1, 2, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15, 17, 18, 19, 20, 21, 23, 24],
    },
  ] as const)(
    'balances repeated extra $excess frames without skipping or predicting an edge',
    ({ frames, arrivals, phase, external }) => {
      // Replay 60 Hz runs of D13. Each solved edge becomes available
      // at the specified refresh, independently of the external lamp.
      const presenter = new LedTemporalPresentation();
      const zero = indicatorWindow(0, 0, [[0, 0]], external);
      presenter.accept(solved(zero), zero, 0);
      drawFrame(presenter, 0);
      let from = 0;
      let voltage = 0;
      const shown: number[] = [];
      const edges = arrivals.map(
        (_, i) => 2 + Math.floor(i / 2) * (phase * 2 + 5) + (i % 2) * (phase + 2),
      );
      for (const [i, wall] of frames.entries()) {
        const k = arrivals.findIndex((slot) => slot === i);
        if (k >= 0) {
          const to = edges[k]!;
          const observation = indicatorWindow(
            from,
            to,
            [
              [from, voltage],
              [to, 5 - voltage],
            ],
            external,
          );
          presenter.accept(solved(observation), observation, wall);
          voltage = 5 - voltage;
          from = to;
        }
        const lamp = drawFrame(presenter, wall).get('led');
        const lit = presenter.arduinoLStates().get('uno');
        expect(lamp).toBe(lit && external === 'connected' ? 80 : 0);
        if (lit === (shown.length % 2 === 0)) {
          const edge = edges[shown.length]!;
          expect(presenter.presentedMicroseconds).toBe(edge);
          expect(wall - edge).toBeGreaterThanOrEqual(0);
          expect(wall - edge).toBeLessThan(35000);
          shown.push(wall);
        }
      }
      expect(shown).toHaveLength(edges.length);
      const light = shown.reduce((sum, at, i) => (i % 2 ? sum + at - shown[i - 1]! : sum), 0);
      expect(Math.abs(light / (shown.at(-1)! - shown[0]!) - 0.5)).toBeLessThan(0.05);
    },
  );

  it.each(['connected', 'dark', 'absent'] as const)(
    'presents solved D13 at the LED cursor with an external LED that is %s',
    (external) => {
      const presenter = new LedTemporalPresentation();
      const first = indicatorWindow(
        0,
        25_000,
        [
          [0, 0],
          [20_000, 5],
          [25_000, 5],
        ],
        external,
      );
      const canonical = solved(first);
      const before = JSON.stringify(canonical);
      presenter.accept(canonical, first, 0);
      drawUntil(presenter, 10_000);
      expect(presenter.arduinoLStates().get('uno')).toBe(false);
      const high = drawUntil(presenter, 21_000);
      expect(presenter.arduinoLStates().get('uno')).toBe(true);
      expect(high.get('led')).toBe(
        external === 'absent' ? undefined : external === 'connected' ? 80 : 0,
      );
      const second = indicatorWindow(
        25_000,
        50_000,
        [
          [25_000, 5],
          [40_000, 0],
          [50_000, 0],
        ],
        external,
      );
      presenter.accept(solved(second), second, 25_000);
      expect(presenter.arduinoLStates().get('uno')).toBe(true);
      const low = drawUntil(presenter, 41_000);
      expect(presenter.arduinoLStates().get('uno')).toBe(false);
      expect(low.get('led')).toBe(external === 'absent' ? undefined : 0);
      expect(JSON.stringify(canonical)).toBe(before);
      presenter.reset();
      expect(presenter.sample().size).toBe(0);
      expect(presenter.arduinoLStates().size).toBe(0);
    },
  );

  it('retains a solved dark reverse channel across junction changes without moving the D13 cursor', () => {
    const presenter = new LedTemporalPresentation();
    const first = indicatorWindow(
      0,
      25_000,
      [
        [0, 0],
        [10_000, 5],
        [25_000, 5],
      ],
      'dark',
    );
    const reverse = solved(first);
    Object.assign(
      reverse.components.find((entry) => entry.componentId === 'led')!,
      {
        junctionState: 'reverse_blocking',
      },
    );
    const originalReverse = JSON.stringify(reverse);
    presenter.accept(reverse, first, 0);
    drawUntil(presenter, 15_000);
    expect(presenter.arduinoLStates().get('uno')).toBe(true);

    const second = indicatorWindow(
      25_000,
      50_000,
      [
        [25_000, 5],
        [40_000, 0],
        [50_000, 0],
      ],
      'dark',
    );
    const forward = solved(second);
    Object.assign(
      forward.components.find((entry) => entry.componentId === 'led')!,
      {
        junctionState: 'forward_blocking',
      },
    );
    const originalForward = JSON.stringify(forward);
    // This complete LOW-ending window arrives while the joint cursor is still
    // before its from25ms boundary. The LED stayed physically dark in both windows;
    // its junction label cannot erase the earlier coverage or shorten D13 HIGH.
    presenter.accept(forward, second, 16_000);
    expect(presenter.presentedMicroseconds).toBe(15_000);
    expect(presenter.sample().get('led')).toBe(0);
    expect(presenter.arduinoLStates().get('uno')).toBe(true);
    expect(presenter.reanchorCount).toBe(0);
    expect(drawUntil(presenter, 39_999).get('led')).toBe(0);
    expect(presenter.arduinoLStates().get('uno')).toBe(true);
    expect(drawUntil(presenter, 40_000).get('led')).toBe(0);
    expect(presenter.arduinoLStates().get('uno')).toBe(false);
    expect(JSON.stringify(reverse)).toBe(originalReverse);
    expect(JSON.stringify(forward)).toBe(originalForward);
  });

  it('does not carry a former fast-cycle mean into a dark reverse window', () => {
    const presenter = new LedTemporalPresentation();
    // A LOW endpoint is a continuous join, but the older accepted samples still
    // contain light. A newly reverse-blocking channel cannot inherit that mean.
    const fast = window(0, 11_000);
    expect(presenter.accept(electrical(fast), fast).get('led')).toBe(40);
    const dark = window(11_000, 12_000, [channel('led', [point(11_000, 0), point(12_000, 0)])]);
    const reverse = electrical(dark);
    Object.assign(reverse.components[0]!, { junctionState: 'reverse_blocking' });
    expect(presenter.accept(reverse, dark).has('led')).toBe(false);
  });

  it.each(['brightness', 'positive current'] as const)(
    'does not admit a reverse channel with historical %s even when its endpoint is dark',
    (inconsistent) => {
      const presenter = new LedTemporalPresentation();
      const observation = indicatorWindow(
        0,
        25_000,
        [
          [0, 0],
          [10_000, 5],
          [20_000, 0],
          [25_000, 0],
        ],
        'dark',
      );
      const led = channel('led', [
        point(0, 0),
        inconsistent === 'brightness' ? point(10_000, 80) : { ...point(10_000, 0), current: 0.01 },
        point(20_000, 0),
        point(25_000, 0),
      ]);
      const changed = { ...observation, components: [led] };
      const result = solved(changed);
      Object.assign(
        result.components.find((entry) => entry.componentId === 'led')!,
        {
          junctionState: 'reverse_blocking',
        },
      );
      presenter.accept(result, changed, 0);
      expect(drawUntil(presenter, 15_000).has('led')).toBe(false);
      // Rejecting that LED must not invent a dependency for the independent board.
      expect(presenter.arduinoLStates().get('uno')).toBe(true);
    },
  );

  it('does not recover a dark external LED hold across unpresented D13 edges', () => {
    const presenter = new LedTemporalPresentation();
    const first = indicatorWindow(
      0,
      10_000,
      [
        [0, 0],
        [10_000, 0],
      ],
      'dark',
    );
    presenter.accept(solved(first), first, 0);
    drawUntil(presenter, 25_000);
    const second = indicatorWindow(
      10_000,
      60_000,
      [
        [10_000, 0],
        [20_000, 5],
        [40_000, 0],
        [60_000, 0],
      ],
      'dark',
    );
    presenter.accept(solved(second), second, 25_000);
    expect(presenter.arduinoLStates().get('uno')).toBe(false);
    expect(drawUntil(presenter, 35_000).get('led')).toBe(0);
    expect(presenter.arduinoLStates().get('uno')).toBe(true);
  });

  it('rejects indicator metadata that disagrees with the quality-passed solved voltage', () => {
    const presenter = new LedTemporalPresentation();
    const observation = indicatorWindow(
      0,
      25_000,
      [
        [0, 0],
        [20_000, 5],
        [25_000, 5],
      ],
      'connected',
    );
    const inconsistent = solved(observation);
    Object.assign(
      inconsistent.components.find((entry) => entry.componentId === 'uno')!.terminalVoltages,
      { d13: 0 },
    );
    expect(presenter.accept(inconsistent, observation, 0).size).toBe(0);
    expect(presenter.arduinoLStates().size).toBe(0);
  });
});

describe('ordinary LED native readiness and the shared host publication barrier', () => {
  const host = ts.createSourceFile(
    'use-electronics-workbench.ts',
    readFileSync(new URL('../use-electronics-workbench.ts', import.meta.url), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const barrier = {
    record: recordOpticalAssetReadiness,
    ready: opticalAssetLeasesReady,
    same: matchingOpticalValues,
    rollback: restorableOpticalObservation,
  } as unknown as {
    record: (pending: unknown, event: unknown) => boolean;
    ready: (pending: unknown, active?: boolean) => boolean;
    same: (previous: unknown, frame: unknown, assets: unknown) => boolean;
    rollback: (previous: unknown) => unknown;
  };

  // Read the actual nested RAF, parent layout decision and prop selector. These
  // tests do not duplicate their branches in a second host implementation.
  const hostClosures = new Map<string, string>();
  const visitHost = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'presentLeds' &&
      node.initializer &&
      ts.isArrowFunction(node.initializer)
    )
      hostClosures.set('raf', node.initializer.getText(host));
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      ['publishElapsedFrame', 'cancelElapsedRetry', 'requestAfterHeldRefresh'].includes(
        node.name.text,
      ) &&
      node.initializer
    )
      hostClosures.set(node.name.text, node.initializer.getText(host));
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'finishNativeLayout' && node.body)
      hostClosures.set('layout', `() => ${node.body.getText(host)}`);
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'rollbackComponentLedAsset')
      hostClosures.set('rollbackSelector', node.getText(host));
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'clearDisplayedObservation')
      hostClosures.set('clearDisplay', node.getText(host));
    ts.forEachChild(node, visitHost);
  };
  visitHost(host);
  if (hostClosures.size !== 7)
    throw new Error('actual host rollback/RAF closure declarations not found');

  it.each(['current', 'stopped', 'manual', 'averaged', 'unmounted'])(
    'requires a fresh paint for a held short pulse only in a live session (%s)',
    (mode) => {
      let cleared = 0;
      const state = {
        currentSession: () => mode !== 'stopped',
        simulationPacing: { explicit: mode === 'manual' },
        opticsIdle: mode !== 'averaged',
        displayed: mode === 'unmounted' ? null : {},
        nativeOpticalPresentation: { clearRenderWitness: () => cleared++ },
        elapsedWaitingForWitness: false,
      };
      runInNewContext(`(${hostClosures.get('requestAfterHeldRefresh')!})();`, state);
      expect(cleared).toBe(mode === 'current' ? 1 : 0);
      expect(state.elapsedWaitingForWitness).toBe(mode === 'current');
    },
  );

  it.each(['elapsed', 'cancelled', 'replaced', 'hidden'])(
    'rechecks the mounted vector once after a long hold (%s)',
    (mode) => {
      const session = { active: true };
      const source = {};
      let fire: (() => void) | undefined;
      let calls = 0;
      const state = {
        window: {
          document: { visibilityState: 'visible' },
          performance: { now: () => 40_004.59 },
          setTimeout(fn: () => void, delay: number) {
            expect(delay).toBe(6);
            expect(fire).toBeUndefined();
            fire = fn;
            return 7;
          },
          clearTimeout(timer: number) {
            expect(timer).toBe(7);
          },
        },
        currentSession: () => true,
        session,
        simulationPacing: { explicit: false },
        opticsIdle: true,
        latestResult: {},
        displayed: {},
        publishing: false,
        pending: null,
        assetsReady: createOpticalReadinessQueue({
          active: () => true,
          pending: () => null,
          publish: () => {
            throw new Error('unexpected publication');
          },
          clear: () => {
            throw new Error('unexpected asset cancellation');
          },
          resample: () => {
            throw new Error('unexpected resample');
          },
        }),
        latestResultDocument: source,
        runtimeDocumentRef: { current: source },
        nativePreparationSource: source,
        nativePreparationSourceRef: { current: source },
        nativeOpticalPresentation: { canReplaceMountedFrame: () => true },
        ledPresentation: {
          prepareElapsedFrame(_wall: number, arm?: (us: number) => void) {
            calls++;
            if (calls === 1) arm!(5746);
            else expect(arm).toBeUndefined();
            return null;
          },
        },
      };
      const cancel = runInNewContext(
        ts.transpileModule(
          `
        let elapsedRetry=null, elapsedWaitingForWitness=false;
        const cancelElapsedRetry=${hostClosures.get('cancelElapsedRetry')};
        const publishElapsedFrame=${hostClosures.get('publishElapsedFrame')};
        publishElapsedFrame(); cancelElapsedRetry;
      `,
          { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
        ).outputText,
        state,
      );
      expect(calls).toBe(1);
      if (mode === 'cancelled') cancel();
      if (mode === 'replaced') state.latestResult = {};
      if (mode === 'hidden') state.window.document.visibilityState = 'hidden';
      fire!();
      fire!();
      expect(calls).toBe(mode === 'elapsed' ? 2 : 1);
    },
  );

  function fixture() {
    const frame = {
      token: 'generation-4:frame-7',
      atMicroseconds: 20_000,
      brightness: new Map([
        ['red', 80],
        ['green', 60],
      ]),
      arduinoLStates: new Map([['uno', true]]),
    };
    const assets = new Map([
      ['red', '/real-red.svg'],
      ['green', '/real-green.svg'],
    ]);
    const pending = {
      frame,
      result: {},
      assets,
      readiness: new Map<string, ReturnType<typeof lease>>(),
    };
    function lease(componentId: string) {
      const state = { current: true, active: false };
      return {
        token: frame.token,
        componentId,
        asset: assets.get(componentId)!,
        href: assets.get(componentId)!,
        element: { componentId },
        bindingRevision: 2,
        status: 'ready',
        state,
        isCurrent: () => state.current,
        isActive: () => state.current && state.active,
      };
    }
    return { frame, assets, pending, red: lease('red'), green: lease('green') };
  }

  it.each(['ready', 'changed source', 'cancel'] as const)(
    'resamples a rejected offer at most once after all assets are current (%s)',
    async (mode) => {
      const { pending, red, green } = fixture();
      const actions: string[] = [];
      const queue = createOpticalReadinessQueue({
        active: () => true,
        pending: () => null,
        publish: () => actions.push('publish'),
        clear: () => actions.push('clear'),
        resample: () => actions.push('resample'),
      });
      type Signal = Parameters<typeof queue.accept>[0];
      const offer = { ...pending, canAcknowledge: () => mode !== 'changed source' };
      expect(
        queue.waitForAssets(offer as unknown as Parameters<typeof queue.waitForAssets>[0]),
      ).toBe(true);
      queue.accept(red as unknown as Signal);
      await Promise.resolve();
      expect(actions).toEqual([]);
      red.state.current = false;
      queue.accept(green as unknown as Signal);
      await Promise.resolve();
      expect(actions).toEqual([]);
      red.state.current = true;
      queue.accept(red as unknown as Signal);
      queue.accept(green as unknown as Signal);
      if (mode === 'cancel') queue.cancel();
      await Promise.resolve();
      queue.accept(red as unknown as Signal);
      await Promise.resolve();
      expect(actions).toEqual(mode === 'ready' ? ['clear', 'resample'] : ['clear']);
      expect(queue.waiting).toBe(false);
    },
  );

  it('requires every actual pending asset before preparation and every promoted node before layout ACK', () => {
    const { pending, red, green } = fixture();
    expect(barrier.ready(pending)).toBe(false);
    expect(barrier.record(pending, red)).toBe(true);
    expect(barrier.ready(pending)).toBe(false);
    expect(barrier.record(pending, green)).toBe(true);
    expect(barrier.ready(pending)).toBe(true);
    expect(barrier.ready(pending, true)).toBe(false);
    red.state.active = true;
    expect(barrier.ready(pending, true)).toBe(false);
    green.state.active = true;
    expect(barrier.ready(pending, true)).toBe(true);
    green.state.current = false;
    expect(barrier.ready(pending)).toBe(false);
    expect(barrier.ready(pending, true)).toBe(false);
  });

  it.each(['token', 'componentId', 'asset'] as const)(
    'rejects a ready/error callback whose %s belongs to a different pending binding',
    (field) => {
      const { pending, red } = fixture();
      expect(barrier.record(pending, red)).toBe(true);
      expect(barrier.record(pending, { ...red, [field]: 'stale', status: 'error' })).toBe(false);
      expect(pending.readiness.get('red')).toBe(red);
      expect(barrier.record(null, red)).toBe(false);
    },
  );

  it.each(['error', 'invalidated', 'stale native node'] as const)(
    'revokes only the matching pending lease on %s without granting an ACK',
    (reason) => {
      const { pending, red, green } = fixture();
      barrier.record(pending, red);
      barrier.record(pending, green);
      if (reason === 'stale native node') red.state.current = false;
      const invalid = { ...red, status: reason === 'stale native node' ? 'ready' : reason };
      expect(barrier.record(pending, invalid)).toBe(true);
      expect(pending.readiness.has('red')).toBe(false);
      expect(pending.readiness.get('green')).toBe(green);
      expect(barrier.ready(pending)).toBe(false);
    },
  );

  it('permits cursor-only progress only while the exact complete optical vector and native resources remain active', () => {
    const { frame, assets, red, green } = fixture();
    red.state.active = true;
    green.state.active = true;
    const previous = {
      frame,
      ledAssets: new Map([
        ['red', red],
        ['green', green],
      ]),
    };
    expect(
      barrier.same(previous, { ...frame, token: 'later', atMicroseconds: 21_000 }, assets),
    ).toBe(true);
    expect(
      barrier.same(previous, { ...frame, arduinoLStates: new Map([['uno', false]]) }, assets),
    ).toBe(false);
    expect(
      barrier.same(
        previous,
        {
          ...frame,
          brightness: new Map([
            ['red', 0],
            ['green', 60],
          ]),
        },
        assets,
      ),
    ).toBe(false);
    expect(
      barrier.same(
        previous,
        frame,
        new Map([
          ['red', '/different.svg'],
          ['green', '/real-green.svg'],
        ]),
      ),
    ).toBe(false);
    red.state.current = false;
    expect(barrier.same(previous, frame, assets)).toBe(false);
  });
  function executeHostClosure(name: 'raf' | 'layout', state: Record<string, unknown>): void {
    state.nativeOpticalPresentation = {
      commit: () => {},
      witnessAfterAnimationFrame: () => {},
    };
    state.settleSimulationPauseRef = { current: null };
    if (name === 'raf') {
      // Bind the real RAF's new display-only metric dependencies. The actual
      // mounted suite separately verifies source mismatch and lifecycle cancellation;
      // these closure cases continue to challenge native cleanup and rollback.
      const source = Object.freeze({ identity: 'closure-source' });
      state.nativePreparationSource = source;
      state.nativePreparationSourceRef = { current: source };
      state.controller = null;
      state.hostWake = new ArduinoHostWake();
      state.cancelElapsedRetry = () => {};
      state.latestCommittedHorizon = 0;
      state.readLayoutClock = () => Math.round((state.window as Window).performance.now() * 1000);
      state.startup = { positiveRefresh: () => {} };
      state.setCommittedHorizonMicroseconds = () => {};
      state.publishElapsedFrame = () => {};
      state.elapsedWaitingForWitness = false;
    }
    const text = `${hostClosures.get('clearDisplay')!}
      const requestAfterHeldRefresh = ${hostClosures.get('requestAfterHeldRefresh')!};
      const presentLeds = ${hostClosures.get(name)!};
      presentLeds();`;
    runInNewContext(
      ts.transpileModule(text, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      }).outputText,
      state,
    );
  }

  it.each(['accepted', 'rejected', 'invalid previous'] as const)(
    'finishes the actual parent layout with explicit rollback cleanup when %s',
    (outcome) => {
      const { frame, pending, red, green } = fixture();
      red.state.active = green.state.active = true;
      barrier.record(pending, red);
      barrier.record(pending, green);
      const previous = {
        frame,
        ledAssets: new Map([
          ['red', red],
          ['green', green],
        ]),
      };
      if (outcome === 'invalid previous') green.state.current = false;
      const next = { frame: { ...frame, token: 'next' } };
      const acknowledgements: number[] = [],
        rollbacks: unknown[] = [],
        live: unknown[] = [],
        retries: unknown[] = [];
      const publication = {
        next,
        previous,
        pending,
        acknowledge: (wall: number) => {
          acknowledgements.push(wall);
          return outcome === 'accepted';
        },
        retry: (value: unknown) => retries.push(value),
      };
      const ref = { current: publication as typeof publication | null };
      executeHostClosure('layout', {
        opticalPublicationRef: ref,
        liveObservation: next,
        opticalAssetLeasesReady: barrier.ready,
        restorableOpticalObservation: barrier.rollback,
        window: { performance: { now: () => 123 } },
        setRollbackLedAssets: (value: unknown) => rollbacks.push(value),
        setLiveObservation: (value: unknown) => live.push(value),
      });
      expect(ref.current).toBeNull();
      expect(rollbacks).toEqual([null]);
      expect(acknowledgements).toEqual(outcome === 'invalid previous' ? [] : [123_000]);
      if (outcome === 'accepted') {
        expect(live).toEqual([]);
        expect(retries).toEqual([]);
      } else {
        expect(live.length).toBe(1);
        expect(retries.length).toBe(1);
        expect(live[0]).toBe(outcome === 'rejected' ? previous : null);
        expect(retries[0]).toBe(live[0]);
      }
    },
  );

  it('exposes only the unacknowledged publication previous leases and releases them after ACK or Stop', () => {
    const { red } = fixture();
    const assets = new Map([['red', red]]);
    const publication = { next: {}, previous: { ledAssets: assets } };
    const state = {
      simulationRunning: true,
      liveObservation: publication.next,
      opticalPublicationRef: { current: publication as typeof publication | null },
      rollbackLedAssets: assets,
    };
    Object.assign(state, {
      nativeOpticalPresentation: {
        getSnapshot: () => ({
          observation: state.liveObservation,
          rollback: state.rollbackLedAssets,
        }),
      },
    });
    const select = runInNewContext(
      ts.transpileModule(`${hostClosures.get('rollbackSelector')!}; rollbackComponentLedAsset;`, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
      }).outputText,
      state,
    ) as (component: { id: string }) => unknown;
    expect(select({ id: 'red' })).toBe(red);
    expect(select({ id: 'other' })).toBeUndefined();
    state.rollbackLedAssets = new Map([['red', red]]);
    expect(select({ id: 'red' })).toBeUndefined();
    state.rollbackLedAssets = assets;
    state.liveObservation = {};
    expect(select({ id: 'red' })).toBeUndefined();
    state.liveObservation = publication.next;
    state.opticalPublicationRef.current = null;
    expect(select({ id: 'red' })).toBeUndefined();
    state.opticalPublicationRef.current = publication;
    state.simulationRunning = false;
    expect(select({ id: 'red' })).toBeUndefined();
  });

  it.each(['quality', 'unsolved', 'truncated coverage'] as const)(
    'clears the actual host vector after %s resets a presenter with no pending asset',
    (reason) => {
      const presenter = new LedTemporalPresentation();
      const initial = window(0, 25_000, [square(0, 25_000, 100_000)]);
      presenter.accept(electrical(initial), initial, 0);
      drawFrame(presenter, 0);
      const oldFrame = presenter.displayedFrame!;
      expect(oldFrame.brightness.get('led')).toBe(80);
      if (reason === 'truncated coverage') {
        const next = window(25_000, 50_000, [
          { ...square(25_000, 50_000, 100_000), truncated: true },
        ]);
        presenter.accept(electrical(next), next, 10_000);
      } else {
        const rejected = electrical(initial);
        if (reason === 'quality') rejected.quality!.passed = false;
        else rejected.solved = false;
        // Non-temporal ready endpoints can be unpowered/nonfatal. They are not
        // protected by the Arduino omitted-temporal failure branch.
        presenter.acceptSnapshot(rejected, 25_000);
      }
      const live: unknown[] = [],
        rollback: unknown[] = [],
        preparation: unknown[] = [];
      const state = {
        currentSession: () => true,
        animationFrame: null,
        session: { active: true },
        window: { requestAnimationFrame: () => 1, performance: { now: () => 30 } },
        ledPresentation: presenter,
        observeReanchor: () => {},
        pending: null,
        displayed: { frame: oldFrame },
        publishing: false,
        opticalPublicationRef: { current: null },
        latestResult: null,
        setLiveObservation: (value: unknown) => live.push(value),
        setRollbackLedAssets: (value: unknown) => rollback.push(value),
        setLedAssetPreparation: (value: unknown) => preparation.push(value),
      };
      executeHostClosure('raf', state);
      expect(presenter.displayedFrame).toBeNull();
      expect(state.displayed).toBeNull();
      expect(live).toEqual([null]);
      expect(rollback).toEqual([null]);
      expect(preparation).toEqual([null]);
      expect(state.pending).toBeNull();
    },
  );

  it('keeps a valid committed vector until the host can publish the next frame', () => {
    const presenter = new LedTemporalPresentation();
    const initial = window(0, 25_000, [
      channel('led', [point(0, 0), point(1, 80), point(25_000, 80)]),
    ]);
    presenter.accept(electrical(initial), initial, 0);
    drawFrame(presenter, 0);
    const previous = { frame: presenter.displayedFrame };
    const live: unknown[] = [],
      rollback: unknown[] = [];
    const state = {
      currentSession: () => true,
      animationFrame: null,
      session: { active: true },
      window: { requestAnimationFrame: () => 1, performance: { now: () => 17 } },
      ledPresentation: presenter,
      observeReanchor: () => {},
      pending: null,
      displayed: previous,
      publishing: false,
      latestResult: null,
      opticalPublicationRef: { current: null },
      setLiveObservation: (value: unknown) => live.push(value),
      setRollbackLedAssets: (value: unknown) => rollback.push(value),
    };
    executeHostClosure('raf', state);
    expect(state.displayed).toBe(previous);
    expect(presenter.displayedFrame).toBe(previous.frame);
    expect(live).toEqual([]);
    expect(rollback).toEqual([]);
  });
});

describe('owner repeated short optical phases', () => {
  const held20ms = (from: number, to: number, offset: number) => {
    const at = (time: number) =>
      point(time, time >= offset && Math.floor((time - offset) / 20_000) % 2 === 0 ? 70 : 0);
    const samples = [at(from)];
    for (let time = offset; time < to; time += 20_000) {
      if (time > from) samples.push(at(time));
    }
    if (to > from) samples.push(at(to));
    return samples;
  };

  it('keeps both complete 20ms phases when a frame misses their transitions', () => {
    const presentation = new LedTemporalPresentation();
    const accept = (wall: number, samples: Array<[number, number]>) => {
      const observation = window(samples[0]![0], samples.at(-1)![0], [
        channel(
          'led',
          samples.map(([time, brightness]) => point(time, brightness)),
        ),
      ]);
      presentation.accept(electrical(observation), observation, wall);
    };

    // Initial receipts and frame times from the short20 qualification run.
    accept(0, [[0, 0]]);
    drawFrame(presentation, 0);
    accept(24_500, [
      [0, 0],
      [2, 70],
      [700, 70],
    ]);
    expect(drawFrame(presentation, 28_300).get('led')).toBe(70);
    accept(46_800, [
      [700, 70],
      [20_004, 0],
      [25_500, 0],
    ]);
    accept(58_700, [
      [25_500, 0],
      [40_007, 70],
      [46_100, 70],
    ]);

    expect(presentation.nextNativeAssetFrameAt(60_600)?.atMicroseconds).toBe(20_004);
    expect(presentation.presentedMicroseconds).toBe(700);
    const low = presentation.prepareFrame(60_600)!;
    expect([low.atMicroseconds, low.brightness.get('led')]).toEqual([20_004, 0]);
    accept(66_200, [
      [46_100, 70],
      [50_700, 70],
    ]);
    accept(76_300, [
      [50_700, 70],
      [60_009, 0],
      [65_800, 0],
    ]);
    expect(presentation.preparedFrame).toBe(low);
    expect(presentation.presentedMicroseconds).toBe(700);
    expect(presentation.acknowledgeFrame(low, 76_300)).toBe(true);

    expect(drawFrame(presentation, 78_600).get('led')).toBe(70);
    expect(presentation.presentedMicroseconds).toBe(40_007);
    expect(drawFrame(presentation, 92_100).get('led')).toBe(0);
    expect(presentation.presentedMicroseconds).toBe(65_800);
    expect(presentation.reanchorCount).toBe(0);
  });

  it.each([false, true])(
    'retains the solved LOW at 60009 us across HIGH at 80012 us, restarted: %s',
    (restarted) => {
      const presenter = new LedTemporalPresentation();
      if (restarted) {
        presenter.setPlaybackRate(0, 1000);
        presenter.setPlaybackRate(1, 2000);
        presenter.reset();
      }
      const accept = (points: Array<[number, number]>) => {
        const first = points[0]![0];
        const last = points.at(-1)![0];
        const observation = window(first, last, [
          channel(
            'led',
            points.map(([at, level]) => point(at, level)),
          ),
        ]);
        const result = electrical(observation);
        const samples = points.map(([atMicroseconds, level]) => ({
          atMicroseconds,
          voltage: level > 0 ? 5 : 0,
        }));
        presenter.accept(
          {
            ...result,
            components: [
              ...result.components,
              {
                componentId: 'uno',
                current: 0,
                voltageDrop: 5,
                terminalVoltages: { d13: samples.at(-1)!.voltage },
              },
            ],
          },
          {
            ...observation,
            arduinoIndicators: [{ componentId: 'uno', truncated: false, samples }],
          },
          last,
        );
      };
      accept([[0, 0]]);
      drawFrame(presenter, 0);
      accept([
        [0, 0],
        [20_004, 0],
      ]);
      drawFrame(presenter, 20_004);
      accept([
        [20_004, 0],
        [40_007, 70],
        [45_000, 70],
      ]);
      expect(drawFrame(presenter, 45_000).get('led')).toBe(70);
      accept([
        [45_000, 70],
        [60_009, 0],
        [65_000, 0],
      ]);
      accept([
        [65_000, 0],
        [80_012, 70],
        [85_000, 70],
      ]);
      expect(presenter.prepareElapsedFrame(85_000)).toBeNull();
      expect(presenter.nextNativeAssetFrameAt(85_000)?.atMicroseconds).toBe(60_009);
      const low = presenter.prepareFrame(85_000)!;
      expect([low.atMicroseconds, low.brightness.get('led')]).toEqual([60_009, 0]);
      expect(low.arduinoLStates.get('uno')).toBe(false);
      expect(presenter.displayedFrame?.arduinoLStates.get('uno')).toBe(true);
      expect(presenter.presentedMicroseconds).toBe(45_000);
      expect(presenter.acknowledgeFrame(low, 86_000)).toBe(true);
      expect(drawFrame(presenter, 102_000).get('led')).toBe(70);
      expect(presenter.displayedFrame?.arduinoLStates.get('uno')).toBe(true);
      expect(presenter.presentedMicroseconds).toBe(85_000);
      expect(presenter.reanchorCount).toBe(0);
    },
  );

  it.each(['four LEDs', 'LED and Uno L'])(
    'keeps wall pace after missed frames with staggered %s transitions',
    (outputs) => {
      const presentation = new LedTemporalPresentation();
      const accept = (from: number, to: number, wall: number) => {
        const offsets = outputs === 'four LEDs' ? [2, 5_002, 10_002, 15_002] : [2];
        const observation = window(
          from,
          to,
          offsets.map((offset, index) => channel(`led${index}`, held20ms(from, to, offset))),
        );
        const result = electrical(observation);
        if (outputs === 'four LEDs') {
          presentation.accept(result, observation, wall);
          return;
        }
        const samples = held20ms(from, to, 5_002).map(({ atMicroseconds, brightness }) => ({
          atMicroseconds,
          voltage: brightness > 0 ? 5 : 0,
        }));
        presentation.accept(
          {
            ...result,
            components: [
              ...result.components,
              {
                componentId: 'uno',
                current: 0,
                voltageDrop: 5,
                terminalVoltages: { d13: samples.at(-1)!.voltage },
              },
            ],
          },
          {
            ...observation,
            arduinoIndicators: [{ componentId: 'uno', truncated: false, samples }],
          },
          wall,
        );
      };

      accept(0, 0, 0);
      const initial = presentation.prepareInitialFrame()!;
      expect(presentation.acknowledgeFrame(initial, 0, true)).toBe(true);
      let committed = 0;
      let nextReceipt = 10_000;
      let firstPresented: number | undefined;
      // Two missed RAFs, followed by regular frames and the real demand cap.
      for (let wall = 50_001; wall <= 1_000_020; wall += 16_667) {
        for (; nextReceipt <= wall; nextReceipt += 10_000) {
          const to = classroomRequestedHorizon(0, nextReceipt, presentation.presentedMicroseconds);
          if (to <= committed) continue;
          accept(committed, to, nextReceipt);
          committed = to;
        }
        drawFrame(presentation, wall);
        firstPresented ??= presentation.presentedMicroseconds;
      }
      expect(committed).toBe(1_000_000);
      expect(presentation.presentedMicroseconds).toBe(1_000_000);
      expect(firstPresented).toBe(50_000);
    },
  );

  it.each([
    { name: 'regular 30Hz', period: 33_334, dropFourth: false },
    { name: '60Hz with every fourth frame missed', period: 16_667, dropFourth: true },
  ])('expires old 20ms phases over sustained $name', ({ period, dropFourth }) => {
    const presentation = new LedTemporalPresentation();
    const accept = (from: number, to: number, wall: number) => {
      const observation = window(from, to, [channel('led', held20ms(from, to, 2))]);
      presentation.accept(electrical(observation), observation, wall);
    };
    accept(0, 0, 0);
    expect(presentation.acknowledgeFrame(presentation.prepareInitialFrame()!, 0, true)).toBe(true);

    let committed = 0;
    let nextReceipt = 10_000;
    let lastFrame = 0;
    let greatestDebt = 0;
    for (let wall = 50_001, index = 1; wall <= 10_000_000; wall += period, index++) {
      for (; nextReceipt <= wall; nextReceipt += 10_000) {
        const to = classroomRequestedHorizon(0, nextReceipt, presentation.presentedMicroseconds);
        if (to <= committed) continue;
        accept(committed, to, nextReceipt);
        committed = to;
      }
      if (dropFourth && index % 4 === 0) continue;
      drawFrame(presentation, wall);
      lastFrame = wall;
      greatestDebt = Math.max(greatestDebt, wall - presentation.presentedMicroseconds);
    }

    const retainedHistory = 5 * LED_PRESENTATION_PHASE_LIMIT_MICROSECONDS;
    expect(committed).toBeGreaterThanOrEqual(lastFrame - retainedHistory);
    expect(greatestDebt).toBeLessThanOrEqual(retainedHistory);
    expect(presentation.reanchorCount).toBe(0);
  });

  it.each([16_667, 20_000, 24_999, 30_000, 50_000, 100_000])(
    'keeps every complete %i us phase binary over twelve cycles',
    (phase) => {
      const presenter = new LedTemporalPresentation();
      // Complete windows retain every physical edge even when a window spans phases.
      for (let from = 0; from < phase * 24; from += 25_000) {
        const to = Math.min(from + 25_000, phase * 24);
        const observation = window(from, to, [square(from, to, phase)]);
        presenter.accept(electrical(observation), observation, from);
        if (from === 0) drawFrame(presenter, 0);
        for (let at = from + 1000; at <= to; at += 1000) {
          const values = drawFrame(presenter, at);
          expect(values.get('led')).toBe(Math.floor(at / phase) % 2 === 0 ? 80 : 0);
        }
      }
      expect(presenter.reanchorCount).toBe(0);
    },
  );

  it('requests the current complete phase instead of an obsolete fast-cycle transient without advancing state', () => {
    const presenter = new LedTemporalPresentation();
    const observation = window(0, 25_000);
    presenter.accept(electrical(observation), observation, 0);
    drawFrame(presenter, 0);
    const before = {
      frame: presenter.displayedFrame,
      cursor: presenter.presentedMicroseconds,
      pending: presenter.preparedFrame,
      distinct: presenter.canPublishDistinctFrame,
    };
    const demand = presenter.nextNativeAssetFrameAt(24_000)!;
    expect(demand.atMicroseconds).toBe(24_000);
    expect(demand.brightness.get('led')).toBe(40);
    expect({
      frame: presenter.displayedFrame,
      cursor: presenter.presentedMicroseconds,
      pending: presenter.preparedFrame,
      distinct: presenter.canPublishDistinctFrame,
    }).toEqual(before);
  });

  it('still prepares the nearest upcoming slow edge when the current native vector is resident', () => {
    const presenter = new LedTemporalPresentation();
    const observation = window(0, 25_000, [
      channel('led', [point(0, 0), point(20_000, 80), point(25_000, 80)]),
    ]);
    presenter.accept(electrical(observation), observation, 0);
    drawFrame(presenter, 0);
    expect(presenter.nextNativeAssetFrameAt(10_000)?.atMicroseconds).toBe(20_000);
    expect(presenter.nextNativeAssetFrameAt(10_000)?.brightness.get('led')).toBe(80);
  });
});

describe('native repeated-phase oracle with prospective instruction timing', () => {
  const text = readFileSync(
    new URL('../../../../../e2e/electronics-interactions.spec.ts', import.meta.url),
    'utf8',
  );
  const parsed = ts.createSourceFile(
    'native.ts',
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const declaration = parsed.statements.find(
    (row) => ts.isFunctionDeclaration(row) && row.name?.text === 'realtime682ShortCycleAudit',
  )!;
  const javascript = ts.transpileModule(declaration.getText(parsed), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  type Edge = { at: number; high: boolean };
  type Raf = { at: number; epoch: number };
  const audit = runInNewContext(`${javascript}; realtime682ShortCycleAudit`) as (
    ms: number,
    h0: number,
    electrical: Edge[],
    native: Edge[],
    cycles: number,
    render: { opportunities: Raf[]; samples: Raf[] },
  ) => { errors: string[]; phaseErrors: number[] };
  const h0 = 1000;
  const frameMs = 1000 / 60;
  const frames = Array.from({ length: 140 }, (_, index) => {
    const epoch = Math.ceil(h0 / frameMs) + index;
    return { at: epoch * frameMs, epoch };
  });
  const render = { opportunities: frames, samples: frames };
  const physical = (ms: number) =>
    Array.from({ length: 21 }, (_, index) => ({
      at: 2 + Math.floor(index / 2) * (2 * ms * 1000 + 5) + (index % 2) * (ms * 1000 + 2),
      high: index % 2 === 0,
    }));
  const native = (ms: number) =>
    physical(ms).map((edge) => ({
      ...edge,
      at: Math.ceil((h0 + edge.at / 1000) / frameMs) * frameMs,
    }));

  it.each([20, 30, 50, 100])(
    'accepts exactly ten actual %i ms cycles quantized to 60 Hz, with no widened tolerance',
    (ms) => {
      expect(audit(ms, h0, physical(ms), native(ms), 10, render).errors).toEqual([]);
    },
  );

  it.each([
    ['cold65ms', 'phase-duration-1'],
    ['lost-front', 'missing-front'],
    ['extra-front', 'phase-duration-1'],
    ['late-worker', 'edge-lateness-0'],
    ['drift', 'cumulative-drift'],
    ['wrong-duty', 'integrated-duty'],
    ['wrong-electrical-time', 'electrical-front-1'],
  ] as const)(
    'rejects %s rather than reanchoring or hiding first phases',
    (fault, expectedError) => {
      const electrical = physical(30),
        shown = native(30);
      if (fault === 'cold65ms') shown[1]!.at = shown[0]!.at + 65.3;
      if (fault === 'lost-front') shown.splice(1, 2);
      if (fault === 'extra-front')
        shown.splice(
          1,
          0,
          { at: shown[0]!.at + 5, high: false },
          { at: shown[0]!.at + 10, high: true },
        );
      if (fault === 'late-worker') for (const edge of shown) edge.at += 100;
      if (fault === 'drift') for (const [index, edge] of shown.entries()) edge.at += index * 3;
      if (fault === 'wrong-duty') {
        for (let index = 1; index < shown.length - 1; index += 2) {
          const low = shown[index]!;
          const laterFrame = frames.find((frame) => frame.at > low.at);
          if (laterFrame && laterFrame.at < shown[index + 1]!.at) low.at = laterFrame.at;
        }
      }
      if (fault === 'wrong-electrical-time') electrical[1]!.at++;
      expect(audit(30, h0, electrical, shown, 10, render).errors).toContain(expectedError);
    },
  );
});

describe('dark H0 bootstrap remains an unacknowledged native candidate', () => {
  it('does not count a fictitious RAF or reset the wall epoch', () => {
    const presenter = new LedTemporalPresentation();
    const h0 = window(0, 0, [channel('led', [point(0, 0)])]);
    presenter.accept(electrical(h0), h0, 100_000);
    const initial = presenter.prepareInitialFrame()!;
    expect(initial.atMicroseconds).toBe(0);
    expect(presenter.displayedFrame).toBeNull();
    expect(presenter.prepareInitialFrame()).toBeNull();
    expect(presenter.acknowledgeFrame(initial, 100_000)).toBe(true);
    expect(presenter.canPublishDistinctFrame).toBe(false);
    const high = window(0, 16_000, [
      channel('led', [point(0, 0), point(2, 80), point(16_000, 80)]),
    ]);
    presenter.accept(electrical(high), high, 116_000);
    const first = presenter.prepareFrame(116_000)!;
    expect(first.atMicroseconds).toBe(16_000);
    expect(first.brightness.get('led')).toBe(80);
    expect(presenter.canPublishDistinctFrame).toBe(true);
  });
  it.each(['nonzero', 'partial', 'rejected', 'board-L'] as const)(
    'rejects %s H0 rather than bypassing the normal RAF',
    (state) => {
      const presenter = new LedTemporalPresentation();
      let observation = window(0, state === 'partial' ? 1 : 0, [
        channel(
          'led',
          state === 'partial'
            ? [point(0, 0), point(1, 0)]
            : [point(0, state === 'nonzero' ? 80 : 0)],
        ),
      ]);
      let result = electrical(observation);
      if (state === 'rejected') result = { ...result, solved: false };
      if (state === 'board-L') {
        observation = {
          ...observation,
          arduinoIndicators: [
            { componentId: 'uno', truncated: false, samples: [{ atMicroseconds: 0, voltage: 5 }] },
          ],
        };
        result = {
          ...result,
          components: [
            ...result.components,
            {
              componentId: 'uno',
              current: 0,
              voltageDrop: 5,
              terminalVoltages: { d13: 5 },
            },
          ],
        };
      }
      presenter.accept(result, observation, 0);
      expect(presenter.prepareInitialFrame()).toBeNull();
      expect(presenter.preparedFrame).toBeNull();
    },
  );
});

describe('actual native observer render-opportunity callback ordering', () => {
  const text = readFileSync(
    new URL('../../../../../e2e/electronics-interactions.spec.ts', import.meta.url),
    'utf8',
  );
  const start = text.indexOf('    let capturingShortCycles = false;');
  const end =
    text.indexOf('\n    requestAnimationFrame(paint);', start) +
    '\n    requestAnimationFrame(paint);'.length;
  const javascript = ts.transpileModule(text.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  function observer() {
    let now = 0,
      high = true;
    const frames: Array<() => void> = [],
      tasks: Array<() => void> = [];
    const rows: Array<{
      kind: string;
      at: number;
      witnessAt?: number;
      witnessKind?: string;
      leds?: Array<{ brightness: number }>;
    }> = [];
    const box = { left: 0, top: 0, right: 10, bottom: 10 };
    const image = { getBoundingClientRect: () => box };
    const visual = { getAttribute: () => (high ? '80' : '0') };
    const root = {
      querySelector: (selector: string) => (selector === '[data-led-brightness]' ? visual : image),
    };
    const host = {} as { __realtime682ShortCapture: () => void };
    runInNewContext(javascript, {
      host,
      document: {
        querySelector: (selector: string) =>
          selector === '.arduino-serial-output'
            ? null
            : selector === '.workbench-stage'
              ? image
              : root,
      },
      performance: { now: () => now },
      loaded: new Map([[image, { href: 'real-native.svg', at: 0 }]]),
      href: () => 'real-native.svg',
      visible: Boolean,
      invalidate: () => {},
      mutations: { takeRecords: () => [] },
      requestAnimationFrame: (callback: () => void) => frames.push(callback),
      setTimeout: (callback: () => void) => tasks.push(callback),
      push: (kind: string, data: object) => rows.push({ kind, at: now, ...data }),
    });
    return {
      rows,
      arm: () => host.__realtime682ShortCapture(),
      high: (value: boolean) => {
        high = value;
      },
      raf: (at: number) => {
        now = at;
        const callback = frames.shift();
        if (!callback) throw new Error('Observer RAF missing');
        callback();
      },
      task: (at: number) => {
        now = at;
        const callback = tasks.shift();
        if (!callback) throw new Error('Observer task missing');
        callback();
      },
    };
  }

  it('rejects phantom HIGH seen by an early observer RAF but replaced LOW by the product in the same RAF batch', () => {
    const actual = observer();
    actual.arm();
    actual.raf(16);
    // The product RAF follows the observer and removes HIGH before render.
    actual.high(false);
    actual.task(16.8);
    actual.raf(33);
    expect(actual.rows.find((row) => row.kind === 'raf-snapshot')!.leds).toBeUndefined();
    const witnessed = actual.rows.filter((row) => row.kind === 'paint');
    expect(witnessed).toHaveLength(1);
    expect(witnessed[0]!.leds![0]!.brightness).toBe(0);
    expect(witnessed[0]!.witnessAt).toBe(16.8);
    expect(witnessed[0]!.witnessKind).toBe('render-opportunity-task');
  });

  it('retains a legitimate single-frame HIGH without requiring two identical RAF samples', () => {
    const actual = observer();
    actual.arm();
    actual.raf(16);
    actual.task(16.8);
    actual.raf(33);
    actual.high(false);
    actual.task(33.8);
    actual.raf(50);
    expect(
      actual.rows.filter((row) => row.kind === 'paint').map((row) => row.leds![0]!.brightness),
    ).toEqual([80, 0]);
    expect(actual.rows.filter((row) => row.kind.startsWith('render-opportunity-'))).toEqual([]);
  });

  it('marks an unobserved short-cycle frame when its task misses the next RAF, and does not promote a stale task', () => {
    const actual = observer();
    actual.arm();
    actual.raf(16);
    actual.raf(33);
    actual.task(33.8);
    expect(actual.rows.some((row) => row.kind === 'render-opportunity-missed')).toBe(true);
    expect(actual.rows.some((row) => row.kind === 'render-opportunity-late')).toBe(true);
    expect(actual.rows.filter((row) => row.kind === 'paint')).toEqual([]);
  });

  it('does not raise workload gap failures for idle unarmed background sampling', () => {
    const actual = observer();
    actual.raf(16);
    actual.raf(33);
    actual.task(33.8);
    expect(actual.rows.filter((row) => row.kind.startsWith('render-opportunity-'))).toEqual([]);
  });
});

describe('prospective repeated long-cycle stream and timing oracle', () => {
  const text = readFileSync(
    new URL('../../../../../e2e/electronics-interactions.spec.ts', import.meta.url),
    'utf8',
  );
  const parsed = ts.createSourceFile(
    'native.ts',
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const names = [
    'realtime682ShortCycleAudit',
    'createRealtime682LongAudit',
    'readRealtime682LongAudit',
  ];
  const declarations = names.map((name) =>
    parsed.statements
      .find((row) => ts.isFunctionDeclaration(row) && row.name?.text === name)!
      .getText(parsed),
  );
  const javascript = ts.transpileModule(declarations.join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  type Envelope = { kind: string; data: Record<string, unknown> };
  type Result = {
    errors: string[];
    errorCount: number;
    sequence: number;
    readyCount: number;
    report: { expected: unknown[]; shown: unknown[] };
  };
  const functions = runInNewContext(
    `${javascript}; ({createRealtime682LongAudit,readRealtime682LongAudit});`,
    { createReadStream, createInterface },
  ) as {
    createRealtime682LongAudit: (
      phase: number,
      source: string,
    ) => {
      envelope: (row: Envelope) => void;
      state: () => { retainedEdges: number };
      finish: () => Result;
    };
    readRealtime682LongAudit: (path: string, phase: number, source: string) => Promise<Result>;
  };
  const source = 'prospective-long-cycle-fixture';
  function fixture(phase: number) {
    const envelopes: Envelope[] = [{ kind: 'start-action', data: { at: 990, source } }];
    let sequence = 0,
      from = 0,
      previous = false;
    const push = (kind: string, at: number, extra: Record<string, unknown>) =>
      envelopes.push({ kind: 'browser', data: { sequence: ++sequence, kind, at, ...extra } });
    const ready = (to: number, high: boolean, at: number) => {
      const sample = (time: number, level: boolean) => ({
        atMicroseconds: time,
        brightness: level ? 70 : 0,
        current: level ? 0.01 : 0,
      });
      push('response', at, {
        source,
        ok: true,
        generation: 1,
        requestGeneration: 1,
        computeMs: 0.5,
        advance: {
          executionStatus: 'ready',
          requestedHorizonMicroseconds: to,
          committedHorizonMicroseconds: to,
          diagnostics: [],
          result: { solved: true, quality: { passed: true } },
          ledTemporal: {
            fromMicroseconds: from,
            toMicroseconds: to,
            components: [0, 1, 2].map((index) => ({
              componentId: `led${index}`,
              truncated: false,
              samples:
                from === to
                  ? [sample(to, high && index === 0)]
                  : [sample(from, previous && index === 0), sample(to, high && index === 0)],
            })),
          },
        },
      });
      from = to;
      previous = high;
    };
    const paint = (at: number, high: boolean) =>
      push('paint', at + 1000 / 60, {
        witnessAt: at,
        witnessKind: 'render-opportunity-task',
        leds: [0, 1, 2].map((index) => ({
          brightness: high && index === 0 ? 70 : 0,
          loadedAt: 980,
          visible: true,
        })),
      });
    ready(0, false, 1000);
    for (let index = 0; index < 7; index++) {
      const time =
        2 + Math.floor(index / 2) * (2 * phase * 1000 + 5) + (index % 2) * (phase * 1000 + 2);
      ready(time, index % 2 === 0, 1000 + time / 1000 + 1);
      paint(Math.ceil((1000 + time / 1000) / (1000 / 60)) * (1000 / 60), index % 2 === 0);
    }
    const stop = Number(envelopes.at(-1)!.data.at) + 5;
    envelopes.push({ kind: 'long-stop-action', data: { at: stop } });
    push('input', stop + 1, {
      type: 'click',
      trusted: true,
      controlLabel: 'Остановить моделирование',
    });
    envelopes.push({ kind: 'long-stop-ui', data: { visible: true } });
    envelopes.push({
      kind: 'ack-barrier',
      data: { sent: sequence, acknowledged: sequence, dropped: 0, errors: [] },
    });
    return envelopes;
  }
  const audit = (phase: number, rows: Envelope[]) => {
    const state = functions.createRealtime682LongAudit(phase, source);
    for (const row of rows) state.envelope(row);
    return { result: state.finish(), retainedEdges: state.state().retainedEdges };
  };

  it.each([1000, 5000, 10000, 20000])(
    'accepts three complete real-length %i ms cycles with the same absolute phase bounds',
    (phase) => {
      const { result, retainedEdges } = audit(phase, fixture(phase));
      expect(result.errors).toEqual([]);
      expect(result.errorCount).toBe(0);
      expect(result.report.expected).toHaveLength(7);
      expect(result.report.shown).toHaveLength(7);
      expect(retainedEdges).toBeLessThanOrEqual(18);
    },
  );

  it.each([
    'lost-middle',
    'mid-bad-ready',
    'wrong-order',
    'scaled-clock',
    'drift',
    'wrong-duty',
    'cold-late',
    'lost-ACK',
    'missing-native',
    'forged-Stop',
    'reanchored-H0',
    'extra-front',
  ] as const)(
    'rejects %s in the full original stream rather than the retained RAM tail',
    (fault) => {
      const rows = fixture(20_000);
      const browser = rows.filter((row) => row.kind === 'browser');
      if (fault === 'lost-middle') rows.splice(rows.indexOf(browser[4]!), 1);
      if (fault === 'mid-bad-ready') {
        const middle = browser.filter((row) => row.data.kind === 'response')[3]!;
        (
          (middle.data.advance as Record<string, unknown>).result as Record<string, unknown>
        ).quality = { passed: false };
      }
      const paints = browser.filter((row) => row.data.kind === 'paint');
      if (fault === 'wrong-order')
        (paints[2]!.data.leds as Array<Record<string, unknown>>)[0]!.brightness = 0;
      if (fault === 'scaled-clock')
        for (const row of paints)
          row.data.witnessAt = 1000 + (Number(row.data.witnessAt) - 1000) * 8;
      if (fault === 'drift')
        for (const [index, row] of paints.entries())
          row.data.witnessAt = Number(row.data.witnessAt) + index * 10;
      if (fault === 'wrong-duty')
        for (const [index, row] of paints.entries())
          if (index % 2) row.data.witnessAt = Number(row.data.witnessAt) + 100;
      if (fault === 'cold-late')
        paints[0]!.data.witnessAt = Number(paints[0]!.data.witnessAt) + 100;
      if (fault === 'reanchored-H0') {
        const middle = browser.filter((row) => row.data.kind === 'response')[3]!;
        const advance = middle.data.advance as Record<string, unknown>;
        advance.committedHorizonMicroseconds = 0;
        advance.requestedHorizonMicroseconds = 0;
      }
      if (fault === 'extra-front') {
        const first = paints[0]!;
        const low = structuredClone(first),
          high = structuredClone(first);
        low.data.at = 1166.667;
        low.data.witnessAt = 1150;
        (low.data.leds as Array<Record<string, unknown>>)[0]!.brightness = 0;
        high.data.at = 1183.334;
        high.data.witnessAt = 1166.667;
        rows.splice(rows.indexOf(first) + 1, 0, low, high);
        let sequence = 0;
        for (const row of rows) if (row.kind === 'browser') row.data.sequence = ++sequence;
        rows.at(-1)!.data.sent = sequence;
        rows.at(-1)!.data.acknowledged = sequence;
      }
      if (fault === 'lost-ACK') rows.at(-1)!.data.acknowledged = 1;
      if (fault === 'missing-native')
        (paints[2]!.data.leds as Array<Record<string, unknown>>)[0]!.loadedAt = null;
      if (fault === 'forged-Stop') browser.at(-1)!.data.trusted = false;
      expect(audit(20_000, rows).result.errorCount).toBeGreaterThan(0);
    },
  );

  it.each([
    'absent-generation',
    'zero-generation',
    'fractional-generation',
    'mismatched-generation',
    'switched-generation',
    'foreign-fault',
    'sample-before-window',
    'sample-after-window',
    'sample-out-of-order',
    'missing-start',
    'missing-end',
  ] as const)('rejects independently demonstrated integrity fault %s', (fault) => {
    const rows = fixture(1000);
    const responses = rows.filter((row) => row.kind === 'browser' && row.data.kind === 'response');
    const middle = responses[3]!;
    if (fault === 'absent-generation') {
      delete middle.data.generation;
      delete middle.data.requestGeneration;
    }
    if (fault === 'zero-generation') middle.data.generation = middle.data.requestGeneration = 0;
    if (fault === 'fractional-generation')
      middle.data.generation = middle.data.requestGeneration = 1.5;
    if (fault === 'mismatched-generation') middle.data.requestGeneration = 2;
    if (fault === 'switched-generation')
      for (const row of responses.slice(3)) row.data.generation = row.data.requestGeneration = 2;
    if (fault === 'foreign-fault') {
      const foreign = structuredClone(middle);
      foreign.data.source = 'foreign-program';
      foreign.data.ok = false;
      foreign.data.advance = null;
      rows.splice(rows.indexOf(middle), 0, foreign);
      let sequence = 0;
      for (const row of rows) if (row.kind === 'browser') row.data.sequence = ++sequence;
      rows.at(-1)!.data.sent = rows.at(-1)!.data.acknowledged = sequence;
    }
    const observation = (
      middle.data.advance as {
        ledTemporal: {
          fromMicroseconds: number;
          toMicroseconds: number;
          components: Array<{
            samples: Array<{ atMicroseconds: number; brightness: number; current: number }>;
          }>;
        };
      }
    ).ledTemporal;
    const samples = observation.components[0]!.samples;
    if (fault === 'sample-before-window') samples.unshift({ ...samples[0]!, atMicroseconds: -1 });
    if (fault === 'sample-after-window')
      samples.push({ ...samples.at(-1)!, atMicroseconds: observation.toMicroseconds + 1 });
    if (fault === 'sample-out-of-order') samples.splice(1, 0, { ...samples[0]! });
    if (fault === 'missing-start') samples.shift();
    if (fault === 'missing-end') samples.pop();
    expect(audit(1000, rows).result.errorCount).toBeGreaterThan(0);
  });

  it.each([
    'before',
    'after',
    'fractional',
    'order',
    'nonfinite',
    'missing-id',
    'duplicate-id',
  ] as const)('rejects corrupt inactive LED electrical evidence: %s', (fault) => {
    const rows = fixture(1000);
    const middle = rows.filter((row) => row.kind === 'browser' && row.data.kind === 'response')[3]!;
    const observation = (
      middle.data.advance as {
        ledTemporal: {
          fromMicroseconds: number;
          toMicroseconds: number;
          components: Array<{
            componentId: string;
            samples: Array<{ atMicroseconds: number; brightness: number }>;
          }>;
        };
      }
    ).ledTemporal;
    const led = observation.components[1]!;
    if (fault === 'before') led.samples[0]!.atMicroseconds = observation.fromMicroseconds - 1;
    if (fault === 'after') led.samples.at(-1)!.atMicroseconds = observation.toMicroseconds + 1;
    if (fault === 'fractional') led.samples[0]!.atMicroseconds += 0.5;
    if (fault === 'order') led.samples.splice(1, 0, { ...led.samples[0]! });
    if (fault === 'nonfinite') led.samples[0]!.brightness = NaN;
    if (fault === 'missing-id') observation.components.splice(1, 1);
    if (fault === 'duplicate-id') led.componentId = 'led0';
    expect(audit(1000, rows).result.errorCount).toBeGreaterThan(0);
  });

  it('streams every durable original, including a midstream bad result, without keeping full ready payloads in RAM', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'asa-long-stream-'));
    const path = join(directory, 'raw.jsonl');
    try {
      const rows = fixture(1000);
      writeFileSync(path, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
      const clean = await functions.readRealtime682LongAudit(path, 1000, source);
      expect(clean.errors).toEqual([]);
      const middle = rows.find(
        (row) =>
          row.kind === 'browser' &&
          row.data.kind === 'response' &&
          Number((row.data.advance as Record<string, unknown>).committedHorizonMicroseconds) > 2,
      )!;
      ((middle.data.advance as Record<string, unknown>).result as Record<string, unknown>).solved =
        false;
      writeFileSync(path, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
      expect(
        (await functions.readRealtime682LongAudit(path, 1000, source)).errorCount,
      ).toBeGreaterThan(0);
      writeFileSync(path, '{corrupted original}\n');
      await expect(functions.readRealtime682LongAudit(path, 1000, source)).rejects.toThrow();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('bounds only long-case Node retention at2048 while persisting and acknowledging all4096 originals', async () => {
    const declaration = parsed.statements.find(
      (row) => ts.isFunctionDeclaration(row) && row.name?.text === 'realtime682Journal',
    )!;
    const code = ts.transpileModule(declaration.getText(parsed), {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).outputText;
    for (const phase of [null, 20_000]) {
      const durable: Array<{ kind: string; data: { sequence?: number } }> = [];
      let binding: ((sender: unknown, batch: Array<Record<string, unknown>>) => number) | undefined;
      let limit: number | undefined;
      let observed = 0;
      const make = runInNewContext(`${code}; realtime682Journal`, {
        writeFileSync: () => {},
        appendFileSync: (_path: string, line: string, options: { flush: boolean }) => {
          expect(options.flush).toBe(true);
          expect(line.endsWith('\n')).toBe(true);
          durable.push(
            ...line
              .slice(0, -1)
              .split('\n')
              .map((row) => JSON.parse(row)),
          );
        },
      }) as (
        page: unknown,
        path: string,
        long?: { phaseMs: number; observe: () => void },
      ) => Promise<{ records: Array<{ sequence: number }>; errors: string[] }>;
      const page = {
        exposeBinding: async (_name: string, callback: typeof binding) => {
          binding = callback;
        },
        addInitScript: async (_callback: unknown, recordLimit: number) => {
          limit = recordLimit;
        },
      };
      const journal = await make(
        page,
        '/test/raw.jsonl',
        phase === null
          ? undefined
          : {
              phaseMs: phase,
              observe: () => {
                observed++;
              },
            },
      );
      for (let first = 1; first <= 4096; first += 256) {
        const batch = Array.from({ length: 256 }, (_, index) => ({
          sequence: first + index,
          kind: 'diagnostic',
          at: first + index,
        }));
        const ack = binding!({}, batch);
        expect(ack).toBe(first + 255);
        expect(durable.filter((row) => row.kind === 'browser').length).toBe(ack);
      }
      expect(
        durable.filter((row) => row.kind === 'browser').map((row) => row.data.sequence),
      ).toEqual(Array.from({ length: 4096 }, (_, index) => index + 1));
      expect(journal.records.length).toBe(phase === null ? 4096 : 2048);
      expect(journal.records[0]!.sequence).toBe(phase === null ? 1 : 2049);
      expect(observed).toBe(phase === null ? 0 : 4096);
      expect(limit).toBe(phase === null ? 30_000 : 76_000);
      expect(journal.errors).toEqual([]);
      expect(() => binding!({}, [{ sequence: 4098, kind: 'diagnostic', at: 4098 }])).toThrow(
        'sequence gap',
      );
      expect(journal.errors).toEqual(['Error: Baseline journal sequence gap']);
    }
  });
});

describe('confirmed optical delivery at real refresh opportunities', () => {
  // Wall times in microseconds. The second trace stalls the next native refresh.
  it.each([
    {
      name: '50 ms phases after a delayed first asset',
      arrivals: [15_000, 54_800, 104_400],
      edges: [2, 50_004, 100_007],
      refresh: [30_300, 46_800, 63_800, 80_100, 96_500, 112_600, 129_700],
      shown: [30_300, 63_800, 112_600],
    },
    {
      name: '30 ms phases before a 26 ms refresh gap',
      arrivals: [8_000, 56_000, 83_900, 95_000],
      edges: [2, 30_004, 60_007, 90_009],
      refresh: [16_667, 33_333, 42_000, 57_800, 67_700, 84_500, 100_000, 126_000],
      shown: [16_667, 57_800, 84_500, 100_000],
    },
  ])('shows every accepted change on its first available refresh: $name', (trace) => {
    const presenter = new LedTemporalPresentation();
    const initial = window(0, 0, [channel('led', [point(0, 0)])]);
    presenter.accept(electrical(initial), initial, 0);
    expect(presenter.acknowledgeFrame(presenter.prepareInitialFrame()!, 0)).toBe(true);
    let committed = 0;
    let previousLevel = 0;
    let shownLevel = 0;
    const shown: number[] = [];
    for (const wall of [...trace.arrivals, ...trace.refresh].sort((a, b) => a - b)) {
      const index = trace.arrivals.indexOf(wall);
      if (index >= 0) {
        const edge = trace.edges[index]!;
        const nextLevel = previousLevel ? 0 : 70;
        const observation = window(committed, edge, [
          channel('led', [point(committed, previousLevel), point(edge, nextLevel)]),
        ]);
        presenter.accept(electrical(observation), observation, wall);
        previousLevel = nextLevel;
        committed = edge;
        continue;
      }
      const frame = presenter.prepareFrame(wall);
      if (frame) {
        expect(frame.atMicroseconds).toBeLessThanOrEqual(committed);
        expect(presenter.acknowledgeFrame(frame, wall)).toBe(true);
      }
      const value = presenter.sample().get('led') ?? 0;
      if (value !== shownLevel) shown.push(wall);
      shownLevel = value;
    }
    expect(shown).toEqual(trace.shown);
  });
});
