// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { createRoboticsRuntime } from '@asa-lab/robotics/runtime';
import { useFieldAudio } from '../studio-field-audio';
import {
  createRoboticsWorldState,
  createStudioEmptyField,
  setRoboticsPhysicsMode,
  type RoboticsWorldState,
} from '../world';

const blank = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');

function run(baseHeightMeters: number, xMeters = 0.6) {
  const box = {
    id: 'load',
    kind: 'box' as const,
    widthMeters: 0.06,
    depthMeters: 0.06,
    heightMeters: 0.06,
    massKg: 0.08,
    xMeters,
    yMeters: 0.5,
    baseHeightMeters,
    headingRadians: 0,
    contactFrictionCoefficient: 0.5,
    slidingFrictionCoefficient: 0.3,
    restitution: 0,
  };
  const runtime = createRoboticsRuntime(
    {
      ...blank,
      initialPose: { xMeters: 0.2, yMeters: 0.5, headingRadians: 0 },
      field: { ...blank.field, bodies: [box] },
    },
    'user',
  );
  return (ms: number, rpm = 0) =>
    runtime.advance({ atMicroseconds: ms * 1000, leftRpm: rpm, rightRpm: rpm });
}

it('records the actual drop impulse across intermediate ticks without replaying resting weight', () => {
  const drop = run(0.1);
  expect(drop(75).contactAudio?.impact).toBeUndefined();
  const hit = drop(300).contactAudio!.impact!;
  expect(hit.atMicroseconds).toBeGreaterThan(120000);
  expect(hit.atMicroseconds).toBeLessThan(180000);
  expect(hit.energyJ).toBeGreaterThan(0.01);
  expect(drop(1500).contactAudio?.impact).toEqual(hit);
  expect(run(0)(1500).contactAudio).toBeUndefined();
  expect(run(0.1)(300).contactAudio?.impact).toEqual(hit);
});

it('reports residual sliding at the contact while a chassis pushes a block', () => {
  const drive = run(0, 0.42);
  drive(0, 50);
  const state = drive(1300, 50);
  expect(state.haltReason).toBeNull();
  expect(state.bodies![0]!.xMeters).toBeGreaterThan(0.44);
  expect(state.contactAudio?.slide?.powerW).toBeGreaterThan(0.001);
  expect(state.contactAudio?.impact?.energyJ).toBeGreaterThan(0);
});

function param() {
  return {
    value: 0,
    setTargetAtTime: vi.fn(),
    cancelScheduledValues: vi.fn(),
    setValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
  };
}
function node() {
  return {
    connect: <T>(next: T) => next,
    disconnect: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
    onended: null,
    frequency: param(),
    gain: param(),
    type: '',
    buffer: null,
  };
}
class Context {
  currentTime = 0;
  sampleRate = 48000;
  destination = node();
  gains: ReturnType<typeof node>[] = [];
  oscillators: ReturnType<typeof node>[] = [];
  filters: ReturnType<typeof node>[] = [];
  sources: ReturnType<typeof node>[] = [];
  close = vi.fn().mockResolvedValue(undefined);
  resume = vi.fn().mockResolvedValue(undefined);
  createGain() {
    const n = node();
    this.gains.push(n);
    return n;
  }
  createOscillator() {
    const n = node();
    this.oscillators.push(n);
    return n;
  }
  createBiquadFilter() {
    const n = node();
    this.filters.push(n);
    return n;
  }
  createBufferSource() {
    const n = node();
    this.sources.push(n);
    return n;
  }
  createBuffer(_channels: number, size: number) {
    return { getChannelData: () => new Float32Array(size) };
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount() {
  const contexts: Context[] = [];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'AudioContext',
    class extends Context {
      constructor() {
        super();
        contexts.push(this);
      }
    },
  );
  const visibility = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const root = createRoot(document.createElement('div'));
  let audio: ReturnType<typeof useFieldAudio>;
  const fail = vi.fn();
  function View({ state, running }: { state: RoboticsWorldState; running: boolean }) {
    audio = useFieldAudio(state, running, fail);
    return null;
  }
  function show(state: RoboticsWorldState, running = true) {
    act(() => root.render(createElement(View, { state, running })));
  }
  show(createRoboticsWorldState(blank), false);
  expect(contexts).toHaveLength(0);
  act(() => audio.setEnabled(true));
  expect(contexts).toHaveLength(1);
  const ctx = contexts[0]!;
  return {
    ctx,
    show,
    visibility,
    unmount: () => {
      act(() => root.unmount());
      expect(ctx.close).toHaveBeenCalledOnce();
      expect(fail).not.toHaveBeenCalled();
    },
  };
}

it('uses actual motor speed and effort and stops short sources on pause, reset and tab hiding', () => {
  const { ctx, show, visibility, unmount } = mount();
  const idle = createRoboticsWorldState(blank);
  const wheel = {
    rpm: 80,
    turns: 1,
    torqueNm: 0,
    powerW: 0,
    slipping: false,
    workJ: 0,
    utilization: 0,
    derated: false,
    stalled: false,
  };
  const moving = { ...idle, leftRpm: 0, rightRpm: 0, drive: { left: wheel, right: wheel } };
  show(moving);
  expect(ctx.gains[0]!.gain.value).toBe(0.16);
  expect(ctx.oscillators[0]!.type).toBe('triangle');
  expect(ctx.oscillators[0]!.frequency.setTargetAtTime).toHaveBeenLastCalledWith(132.5, 0, 0.05);
  const gain = ctx.gains[1]!.gain;
  expect(gain.setTargetAtTime).toHaveBeenLastCalledWith(0.055, 0, 0.02);
  const hit = {
    ...moving,
    atMicroseconds: 20000,
    drive: { left: { ...wheel, utilization: 0.8 }, right: wheel },
    contactAudio: {
      impact: { atMicroseconds: 15000, energyJ: 0.02 },
      slide: { atMicroseconds: 20000, powerW: 0.1 },
    },
  };
  show(hit);
  expect(gain.setTargetAtTime.mock.lastCall![0]).toBeGreaterThan(0.055);
  expect(ctx.filters.map((n) => [n.type, n.frequency.value])).toEqual([
    ['lowpass', 1400],
    ['lowpass', 650],
  ]);
  expect(ctx.sources.map((n) => n.stop.mock.lastCall![0])).toEqual([0.055, 0.1]);
  ctx.currentTime = 0.2;
  show({ ...hit, atMicroseconds: 30000 });
  expect(ctx.sources).toHaveLength(2);
  show(hit, false);
  for (const n of ctx.sources) expect(n.disconnect).toHaveBeenCalled();
  expect(gain.setValueAtTime).toHaveBeenLastCalledWith(0, 0.2);
  show(hit);
  show({ ...hit, atMicroseconds: 40000 });
  expect(ctx.sources).toHaveLength(2);
  const finish = {
    ...hit,
    atMicroseconds: 50000,
    course: { passed: [], total: 1, inside: [], startedAt: 0, finishedAt: 50000 },
  };
  show(finish);
  expect(ctx.oscillators).toHaveLength(2);
  show({ ...finish, atMicroseconds: 60000 });
  expect(ctx.oscillators).toHaveLength(2);
  visibility.mockReturnValue(true);
  document.dispatchEvent(new Event('visibilitychange'));
  expect(ctx.oscillators[1]!.disconnect).toHaveBeenCalled();
  show({ ...hit, atMicroseconds: 75000 });
  visibility.mockReturnValue(false);
  document.dispatchEvent(new Event('visibilitychange'));
  show({ ...hit, atMicroseconds: 85000 });
  expect(ctx.sources).toHaveLength(2);
  show({
    ...hit,
    atMicroseconds: 90000,
    contactAudio: { impact: { atMicroseconds: 90000, energyJ: 0.005 } },
  });
  expect(ctx.sources).toHaveLength(3);
  show(idle);
  expect(ctx.sources[2]!.disconnect).toHaveBeenCalled();
  expect(gain.setValueAtTime).toHaveBeenLastCalledWith(0, 0.2);
  unmount();
});
