import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import {
  createElectronicsAdvanceSession,
  parseElectronicsEngineDocument,
  type ElectronicsLedTemporalComponent,
  type ElectronicsLedTemporalObservation,
} from '@asa-lab/electronics/engine';
import { LedTemporalPresentation, sameOpticalFrame } from '../led-temporal-presentation';
import { NativeOpticalPresentation } from '../native-optical-presentation';
import type { SolveResult } from '../../api';

let result: SolveResult;
let observation: ElectronicsLedTemporalObservation;
const segments = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'dp'];
function channel(
  componentId: string,
  samples: ElectronicsLedTemporalComponent['samples'],
): ElectronicsLedTemporalComponent {
  let brightnessIntegral = 0,
    litDurationMicroseconds = 0,
    transitionCount = 0;
  for (let i = 1; i < samples.length; i++) {
    const previous = samples[i - 1]!;
    const next = samples[i]!;
    const duration = next.atMicroseconds - previous.atMicroseconds;
    brightnessIntegral += previous.brightness * duration;
    if (previous.brightness > 0) litDurationMicroseconds += duration;
    if (previous.brightness !== next.brightness) transitionCount++;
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
function create(input = result, history = observation) {
  const p = new LedTemporalPresentation();
  p.accept(input, history, 0);
  const initial = p.prepareInitialFrame() ?? p.prepareFrame(0);
  expect(initial).not.toBeNull();
  p.acknowledgeFrame(initial!, 0);
  return p;
}
function scanFixture(withBoard = false) {
  const saved = JSON.parse(
    gunzipSync(
      readFileSync(
        new URL(
          '../../../../../docs/product/electronics/examples/arduino-seven-segment-matrix/npn-4-before.json.gz',
          import.meta.url,
        ),
      ),
    ).toString('utf8'),
  ) as { document: unknown };
  const parsed = parseElectronicsEngineDocument(saved.document);
  if (!parsed.ok) throw new Error(parsed.message);
  const session = createElectronicsAdvanceSession(
    parsed.document,
    { requestedHorizonMicroseconds: 30000 },
    { observeSevenSegmentTemporal: true, observeLedTemporal: withBoard },
  );
  try {
    let value;
    do {
      value = session.step();
    } while (!value);
    if (value.executionStatus !== 'ready') throw new Error(JSON.stringify(value.diagnostics));
    return {
      result: { ...value.observation, status: 'solved' } as unknown as SolveResult,
      observation: value.observation.ledTemporal!,
    };
  } finally {
    session.dispose();
  }
}
beforeAll(() => {
  ({ result, observation } = scanFixture());
});

describe('raw display optical admission and joint native cursor', () => {
  it('does not rescan four displays to prefetch a nonexistent discrete LED image', () => {
    const p = create();
    expect(p.nextNativeAssetFrameAt(30000)).toBeNull();
    expect(p.presentedMicroseconds).toBe(0);
    expect(p.prepareFrame(30000)?.sevenSegmentBrightness?.size).toBe(4);
  });

  it('offers the same complete scan between refreshes and reserves only one real refresh', () => {
    const { result, observation } = scanFixture(true);
    const p = create(result, observation);
    const expected = create(result, observation).prepareFrame(30000)!;
    const early = p.prepareElapsedFrame(30000);
    expect(early?.sevenSegmentBrightness).toEqual(expected.sevenSegmentBrightness);
    expect(p.presentedMicroseconds).toBe(0);
    p.cancelElapsedFrame(early!);
    expect(p.acknowledgeFrame(early!, 30000)).toBe(false);
    const retry = p.prepareElapsedFrame(30000)!;
    expect(p.acknowledgeFrame(retry, 30000)).toBe(true);
    expect(p.presentedMicroseconds).toBe(30000);
    expect(p.prepareFrame(31000)).toBeNull();
    expect(p.prepareFrame(32000)?.sevenSegmentBrightness).toEqual(expected.sevenSegmentBrightness);
  });
  it('projects all four physical glyphs at measured duty without altering electrical results', () => {
    const bytes = JSON.stringify(result);
    const p = create();
    const frame = p.prepareFrame(30000)!;
    expect(frame.sevenSegmentBrightness?.size).toBe(4);
    for (const [index, pattern] of ['bc', 'abdeg', 'abcdg', 'bcfg'].entries())
      for (const segment of segments) {
        const value = frame.sevenSegmentBrightness!.get('display-' + index)![segment]!;
        expect(value > 0).toBe(pattern.includes(segment));
        const branch = observation.sevenSegments![index]!.branches.find(
          (branch) => branch.componentId === segment,
        )!;
        const peak = Math.max(...branch.samples.map((sample) => sample.brightness));
        if (peak > 0) {
          expect(value).toBeGreaterThan(peak * 0.22);
          expect(value).toBeLessThan(peak * 0.27);
          expect(Math.abs(value - branch.brightnessIntegral / 30000)).toBeLessThan(peak * 0.05);
        }
      }
    expect(JSON.stringify(result)).toBe(bytes);
  });
  it('accepts different shared segments in consecutive scan periods', () => {
    const masks = ['bc', 'bc', 'abdeg', 'acdfg'];
    const display = observation.sevenSegments![0]!;
    const end = 32000;
    const dark = (atMicroseconds: number) => ({ atMicroseconds, brightness: 0, current: 0 });
    const branches = segments.map((name) => {
      const samples = [dark(0)];
      for (const [i, mask] of masks.entries()) {
        if (!mask.includes(name)) continue;
        const atMicroseconds = 200 + 8000 * i;
        samples.push(
          { atMicroseconds, brightness: 80, current: 0.012 },
          dark(atMicroseconds + 1600),
        );
      }
      samples.push(dark(end));
      return channel(name, samples);
    });
    const zeros = Object.fromEntries(segments.map((s) => [s, 0]));
    const endpoint = {
      ...result,
      components: result.components
        .filter((c) => c.componentId === display.componentId)
        .map((c) => ({ ...c, branchBrightness: zeros, branchCurrents: zeros })),
    };
    const history = {
      ...observation,
      toMicroseconds: end,
      components: [],
      arduinoIndicators: [],
      sevenSegments: [{ ...display, branches }],
    };
    const p = create(endpoint, history);
    const frame = p.prepareFrame(end)!;
    const values = frame.sevenSegmentBrightness!.get(display.componentId)!;
    for (const name of segments) expect(values[name]).toBe('acdfg'.includes(name) ? 16 : 0);
  });

  it('keeps independent segment pulse trains on their own measured duty cycles', () => {
    const dark = (atMicroseconds: number) => ({ atMicroseconds, brightness: 0, current: 0 });
    const display = observation.sevenSegments![0]!;
    const end = 24000;
    const branches = segments.map((name) => {
      const samples = [dark(0)];
      if (name === 'a' || name === 'b') {
        for (let t = name === 'a' ? 300 : 1800; t + 1000 < end; t += name === 'a' ? 6000 : 9000) {
          samples.push({ atMicroseconds: t, brightness: 80, current: 0.012 }, dark(t + 1000));
        }
      }
      samples.push(dark(end));
      return channel(name, samples);
    });
    const zeros = Object.fromEntries(segments.map((s) => [s, 0]));
    const endpoint = {
      ...result,
      components: result.components
        .filter((c) => c.componentId === display.componentId)
        .map((c) => ({ ...c, branchBrightness: zeros, branchCurrents: zeros })),
    };
    const history = {
      ...observation,
      toMicroseconds: end,
      components: [],
      arduinoIndicators: [],
      sevenSegments: [{ ...display, branches }],
    };
    const frame = create(endpoint, history).prepareFrame(end)!;
    const values = frame.sevenSegmentBrightness!.get(display.componentId)!;
    expect(values.a).toBeCloseTo(80 / 6, 8);
    expect(values.b).toBeCloseTo(80 / 9, 8);
  });

  it.each([
    { period: 8000, offset: 1900, width: 1600 },
    { period: 12000, offset: 2500, width: 2000 },
  ])(
    'shows one complete sweep when the next value changes every digit mid-scan ($period µs)',
    ({ period, offset, width }) => {
      // Three scans of 0999 followed by a fourth of 1000. The return gap is
      // longer than the gaps between digits. No display ID encodes its phase.
      const end = 4 * period;
      const dark = (atMicroseconds: number) => ({ atMicroseconds, brightness: 0, current: 0 });
      const before = ['abcdef', 'abcdfg', 'abcdfg', 'abcdfg'];
      const after = ['bc', 'abcdef', 'abcdef', 'abcdef'];
      const displays = observation
        .sevenSegments!.map((entry, i) => ({
          ...entry,
          branches: segments.map((name) => {
            const samples = [dark(0)];
            for (let k = 0; k < 4; k++) {
              if (!(k === 3 ? after : before)[i]!.includes(name)) continue;
              const atMicroseconds = period * k + 200 + offset * i;
              samples.push(
                { atMicroseconds, brightness: 80, current: 0.012 },
                dark(atMicroseconds + width),
              );
            }
            samples.push(dark(end));
            return channel(name, samples);
          }),
        }))
        .reverse();
      const zeros = Object.fromEntries(segments.map((s) => [s, 0]));
      const endpoint = {
        ...result,
        components: result.components
          .filter((c) => displays.some((d) => d.componentId === c.componentId))
          .map((c) => ({ ...c, branchBrightness: zeros, branchCurrents: zeros })),
      };
      const history = {
        ...observation,
        toMicroseconds: end,
        components: [],
        arduinoIndicators: [],
        sevenSegments: displays,
      };
      const completed = 3 * period + 200 + 3 * offset + width;
      const cursors = [completed - 1, completed, completed + 1];
      for (let t = 3 * period; t <= end; t += 100) cursors.push(t);
      for (const at of cursors) {
        const p = create(endpoint, history);
        const frame = p.prepareFrame(at)!;
        expect(frame.atMicroseconds).toBe(at);
        for (const [i, mask] of (at >= completed ? after : before).entries()) {
          const values = frame.sevenSegmentBrightness!.get(
            observation.sevenSegments![i]!.componentId,
          )!;
          for (const name of segments)
            expect(values[name]).toBe(mask.includes(name) ? (80 * width) / period : 0);
        }
      }
    },
  );

  it('uses segment values in frame equality and waits for every displayed digit before acknowledgment', () => {
    const frame = create().prepareFrame(30000)!;
    const changed = { ...frame, sevenSegmentBrightness: new Map(frame.sevenSegmentBrightness) };
    changed.sevenSegmentBrightness.set('display-0', {
      ...changed.sevenSegmentBrightness.get('display-0'),
      b: 0,
    });
    expect(sameOpticalFrame(frame, changed)).toBe(false);
    const port = new NativeOpticalPresentation();
    let commits = 0;
    port.setBarrier(() => commits++);
    port.setObservation({ result, frame, ledAssets: new Map() }, true);
    const snapshot = port.getSnapshot();
    for (let i = 0; i < 3; i++) port.rendered('display-' + i, snapshot);
    port.afterLayout(snapshot);
    expect(commits).toBe(0);
    port.rendered('display-3', snapshot);
    port.afterLayout(snapshot);
    expect(commits).toBe(1);
    expect(port.getSnapshot().committed).toBeNull();
  });
  it.each([
    'missing-display',
    'missing-dp',
    'duplicate-display',
    'duplicate-branch',
    'nonfinite',
    'wrong-endpoint',
    'bad-integral',
    'null-branch',
    'sparse-branches',
  ] as const)('rejects %s rather than claiming complete optical coverage', (fault) => {
    const history = structuredClone(observation);
    const displays = history.sevenSegments! as {
      componentId: string;
      branches: ElectronicsLedTemporalComponent[];
    }[];
    if (fault === 'missing-display') displays.pop();
    if (fault === 'missing-dp') displays[0]!.branches.pop();
    if (fault === 'duplicate-display') displays[1]!.componentId = displays[0]!.componentId;
    if (fault === 'duplicate-branch') displays[0]!.branches[7] = displays[0]!.branches[0]!;
    if (fault === 'nonfinite')
      displays[0]!.branches[0] = { ...displays[0]!.branches[0]!, brightnessIntegral: Number.NaN };
    if (fault === 'wrong-endpoint') {
      const b = displays[0]!.branches[0]!;
      displays[0]!.branches[0] = channel(
        b.componentId,
        b.samples.map((sample, i) =>
          i === b.samples.length - 1 ? { ...sample, current: 0.01 } : sample,
        ),
      );
    }
    if (fault === 'bad-integral')
      displays[0]!.branches[0] = { ...displays[0]!.branches[0]!, brightnessIntegral: 100 };
    if (fault === 'null-branch')
      displays[0]!.branches[0] = null as unknown as ElectronicsLedTemporalComponent;
    if (fault === 'sparse-branches')
      displays[0]!.branches = Array(8) as ElectronicsLedTemporalComponent[];
    const p = create();
    p.accept(result, history, 30000);
    expect(p.prepareFrame(30000)).toBeNull();
    expect(p.displayedFrame).toBeNull();
  });
  it('retains the prior legitimate cursor but kills old mean emission at explicit whole-display thermal failure', () => {
    const history = structuredClone(observation);
    const display = history.sevenSegments![0]!;
    const branches = display.branches.map((branch) =>
      channel(branch.componentId, [
        ...branch.samples.filter((sample) => sample.atMicroseconds < 18000),
        { atMicroseconds: 18000, brightness: 0, current: 0 },
        { atMicroseconds: 30000, brightness: 0, current: 0 },
      ]),
    );
    const failed = {
      ...history,
      sevenSegments: history.sevenSegments!.map((entry, i) =>
        i === 0 ? { ...entry, branches, failedAtMicroseconds: 20000 } : entry,
      ),
    };
    const endpoint = {
      ...result,
      components: result.components.map((component) =>
        component.componentId === 'display-0'
          ? {
              ...component,
              deviceHealth: 'failed_open' as const,
              damageState: 'failed' as const,
              branchBrightness: Object.fromEntries(segments.map((s) => [s, 0])),
              branchCurrents: Object.fromEntries(segments.map((s) => [s, 0])),
            }
          : component,
      ),
    };
    const p = create(endpoint, failed);
    const earlier = p.prepareFrame(19000)!;
    expect(earlier.sevenSegmentBrightness!.get('display-0')!.b).toBeGreaterThan(0);
    p.acknowledgeFrame(earlier, 19000);
    const frame = p.prepareFrame(20000)!;
    expect(
      Object.values(frame.sevenSegmentBrightness!.get('display-0')!).every((value) => value === 0),
    ).toBe(true);
    expect(frame.sevenSegmentBrightness!.get('display-1')!.a).toBeGreaterThan(0);
    const missing = new LedTemporalPresentation();
    missing.accept(
      endpoint,
      {
        ...failed,
        sevenSegments: failed.sevenSegments!.map((entry, i) =>
          i === 0 ? { componentId: entry.componentId, branches: entry.branches } : entry,
        ),
      },
      0,
    );
    expect(missing.prepareFrame(30000)).toBeNull();
  });
  it('rejects nonfinite or out-of-window failed-health timestamps', () => {
    for (const failedAtMicroseconds of [Number.NaN, -1, 30001]) {
      const history = {
        ...observation,
        sevenSegments: observation.sevenSegments!.map((entry, i) =>
          i === 0 ? { ...entry, failedAtMicroseconds } : entry,
        ),
      };
      const p = create();
      p.accept(result, history, 30000);
      expect(p.prepareFrame(30000)).toBeNull();
    }
  });
  it('expires a normal constant-zero tail without inventing per-branch damage or retaining an old cycle forever', () => {
    const display = observation.sevenSegments![0]!;
    const branches = display.branches.map((branch) =>
      channel(branch.componentId, [
        ...branch.samples.filter((sample) => sample.atMicroseconds < 30000),
        { atMicroseconds: 30000, brightness: 0, current: 0 },
        { atMicroseconds: 60000, brightness: 0, current: 0 },
      ]),
    );
    const history = {
      ...observation,
      toMicroseconds: 60000,
      sevenSegments: [{ ...display, branches }],
    };
    const endpoint = {
      ...result,
      components: result.components
        .filter(
          (component) =>
            !component.componentId.startsWith('display-') || component.componentId === 'display-0',
        )
        .map((component) =>
          component.componentId === 'display-0'
            ? {
                ...component,
                branchBrightness: Object.fromEntries(segments.map((s) => [s, 0])),
                branchCurrents: Object.fromEntries(segments.map((s) => [s, 0])),
              }
            : component,
        ),
    };
    const p = create(endpoint, history);
    const frame = p.prepareFrame(60000)!;
    expect(
      Object.values(frame.sevenSegmentBrightness!.get('display-0')!).every((value) => value === 0),
    ).toBe(true);
  });
  it('clears segment history and proposed frames on reset and does not carry it into static snapshots', () => {
    const p = create();
    expect(p.prepareFrame(30000)?.sevenSegmentBrightness?.size).toBe(4);
    p.reset();
    expect(p.preparedFrame).toBeNull();
    expect(p.displayedFrame).toBeNull();
    p.acceptSnapshot(result, 30000);
    expect(p.prepareFrame(30000)?.sevenSegmentBrightness).toBeUndefined();
  });
});
