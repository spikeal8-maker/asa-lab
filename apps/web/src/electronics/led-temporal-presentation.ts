import {
  ARDUINO_INDICATOR_ON_VOLTS,
  FAST_PHASE_MICROSECONDS,
  confirmPulse,
  earliestHeldChange,
  fastCycleBrightness,
  filledOpticalPhase,
  sameHeldState,
  sharedHeldInterval,
  holdsVisibleValue,
  needsExposureSlot,
  sampleShortPulse,
  type HeldHistory,
  type HeldPresentationSample,
  PulseLayout,
  shouldHoldPulse,
  type OpticalPulse,
} from './led-pulse-balance';
import {
  alignDisplayScans,
  measuredDisplayScan,
  type DisplayScan,
} from './seven-segment-scan-window';
import type {
  ElectronicsArduinoIndicatorSample,
  ElectronicsArduinoIndicatorTemporal,
  ElectronicsLedTemporalComponent,
  ElectronicsLedTemporalObservation,
  ElectronicsLedTemporalSample,
  ElectronicsSevenSegmentTemporal,
} from '@asa-lab/electronics/engine';
import type { SolveResult } from '../api';

// A complete observation can be 25 ms apart. Two distinct phases must each fit
// the available cadence; the monitor's frame rate cannot restore omitted states.
export const LED_PRESENTATION_PHASE_LIMIT_MICROSECONDS = 25_000;
// Two complete cycles plus the current phase, including near the cadence limit.
const HISTORY_MICROSECONDS = 5 * LED_PRESENTATION_PHASE_LIMIT_MICROSECONDS;
const MAX_HISTORY_SAMPLES = 513;
const DISPLAY_SEGMENTS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'dp'];
// One wall microsecond advances one physical microsecond; instruction time is unchanged.
export const ELECTRONICS_CLASSROOM_PACE = 1;
// Keep the requested future window within 50 ms of wall time at the shared pace.
// This demand bound is separate from the unchanged optical phase classification.
export const ELECTRONICS_CLASSROOM_LOOKAHEAD_MICROSECONDS = 50_000;

export function classroomRequestedHorizon(
  hostOffsetMicroseconds: number,
  elapsedWallMicroseconds: number,
  presentedMicroseconds: number,
): number {
  return (
    hostOffsetMicroseconds +
    Math.min(
      Math.max(0, Math.floor(elapsedWallMicroseconds * ELECTRONICS_CLASSROOM_PACE)),
      Math.max(0, presentedMicroseconds) + ELECTRONICS_CLASSROOM_LOOKAHEAD_MICROSECONDS,
    )
  );
}

export interface LedPresentationFrame {
  readonly token: string;
  readonly atMicroseconds: number;
  readonly brightness: ReadonlyMap<string, number>;
  readonly arduinoLStates: ReadonlyMap<string, boolean>;
  readonly sevenSegmentBrightness?: ReadonlyMap<string, Readonly<Record<string, number>>>;
}

export interface LedNativeAssetFrame extends Omit<LedPresentationFrame, 'token'> {
  readonly generation: number;
}

function sameLedBrightness(
  left: ReadonlyMap<string, number>,
  right: ReadonlyMap<string, number>,
): boolean {
  return (
    left.size === right.size &&
    [...left].every(([id, value]) => Math.round(value) === Math.round(right.get(id) ?? -1))
  );
}

export function sameOpticalFrame(left: LedPresentationFrame, right: LedPresentationFrame): boolean {
  return (
    sameLedBrightness(left.brightness, right.brightness) &&
    (left.sevenSegmentBrightness?.size ?? 0) === (right.sevenSegmentBrightness?.size ?? 0) &&
    [...(left.sevenSegmentBrightness ?? [])].every(([id, branches]) =>
      DISPLAY_SEGMENTS.every(
        (segment) =>
          Math.round(branches[segment]!) ===
          Math.round(right.sevenSegmentBrightness?.get(id)?.[segment] ?? -1),
      ),
    ) &&
    left.arduinoLStates.size === right.arduinoLStates.size &&
    [...left.arduinoLStates].every(([id, value]) => right.arduinoLStates.get(id) === value)
  );
}

function validArduinoIndicator(
  indicator: ElectronicsArduinoIndicatorTemporal,
  from: number,
  to: number,
): boolean {
  return (
    typeof indicator?.componentId === 'string' &&
    typeof indicator.truncated === 'boolean' &&
    Array.isArray(indicator.samples) &&
    indicator.samples.length > 0 &&
    indicator.samples.length <= MAX_HISTORY_SAMPLES &&
    (indicator.truncated || indicator.samples[0]?.atMicroseconds === from) &&
    indicator.samples.at(-1)?.atMicroseconds === to &&
    indicator.samples.every(
      (sample, index) =>
        sample !== null &&
        sample !== undefined &&
        Number.isSafeInteger(sample.atMicroseconds) &&
        sample.atMicroseconds >= from &&
        sample.atMicroseconds <= to &&
        Number.isFinite(sample.voltage) &&
        (index === 0 || sample.atMicroseconds > indicator.samples[index - 1]!.atMicroseconds),
    )
  );
}

function validComponent(
  component: ElectronicsLedTemporalComponent,
  from: number,
  to: number,
): boolean {
  const duration = to - from;
  if (
    typeof component?.componentId !== 'string' ||
    typeof component.truncated !== 'boolean' ||
    !Number.isFinite(component.brightnessIntegral) ||
    component.brightnessIntegral < 0 ||
    component.brightnessIntegral > 100 * duration + 1e-6 ||
    !Number.isSafeInteger(component.litDurationMicroseconds) ||
    component.litDurationMicroseconds < 0 ||
    component.litDurationMicroseconds > duration ||
    !Number.isSafeInteger(component.transitionCount) ||
    component.transitionCount < 0 ||
    !Array.isArray(component.samples) ||
    component.samples.length < 1 ||
    component.samples.length > MAX_HISTORY_SAMPLES
  )
    return false;
  let integral = 0;
  let litDuration = 0;
  let transitions = 0;
  for (let index = 0; index < component.samples.length; index++) {
    const sample = component.samples[index]!;
    if (
      !sample ||
      !Number.isSafeInteger(sample.atMicroseconds) ||
      sample.atMicroseconds < from ||
      sample.atMicroseconds > to ||
      !Number.isFinite(sample.brightness) ||
      sample.brightness < 0 ||
      sample.brightness > 100 ||
      !Number.isFinite(sample.current) ||
      (sample.brightness > 0 && sample.current <= 0)
    )
      return false;
    const previous = component.samples[index - 1];
    if (previous) {
      const elapsed = sample.atMicroseconds - previous.atMicroseconds;
      if (elapsed <= 0) return false;
      integral += previous.brightness * elapsed;
      if (previous.brightness > 0) litDuration += elapsed;
      if (previous.brightness !== sample.brightness) transitions++;
    }
  }
  if (component.samples.at(-1)!.atMicroseconds !== to) return false;
  const tolerance = Math.max(1, component.brightnessIntegral) * 1e-9;
  return component.truncated
    ? integral <= component.brightnessIntegral + tolerance &&
        litDuration <= component.litDurationMicroseconds &&
        transitions <= component.transitionCount
    : component.samples[0]!.atMicroseconds === from &&
        Math.abs(integral - component.brightnessIntegral) <= tolerance &&
        litDuration === component.litDurationMicroseconds &&
        transitions === component.transitionCount;
}

function retainHistory<T extends HeldPresentationSample>(
  previous: HeldHistory<T> | undefined,
  component: { readonly samples: readonly T[]; readonly truncated: boolean },
  from: number,
  to: number,
  cursor = to,
): HeldHistory<T> {
  const first = component.samples[0]!;
  const previousEnd = previous?.samples.at(-1);
  const continuous =
    !component.truncated &&
    previousEnd?.atMicroseconds === first.atMicroseconds &&
    sameHeldState(previousEnd, first);
  const combined = continuous
    ? [...previous!.samples.slice(0, -1), ...component.samples]
    : [...component.samples];
  const samples: T[] = [];
  for (let index = 0; index < combined.length; index++) {
    const sample = combined[index]!;
    const last = samples.at(-1);
    if (last && sameHeldState(last, sample) && index !== combined.length - 1) continue;
    samples.push(sample);
  }
  const firstRecent = samples.findIndex(
    (sample) => sample.atMicroseconds >= cursor - HISTORY_MICROSECONDS,
  );
  return {
    samples: samples.slice(Math.max(0, firstRecent - 1, samples.length - MAX_HISTORY_SAMPLES)),
    completeSince: component.truncated ? to : continuous ? previous!.completeSince : from,
  };
}

/** Only accepted optical observations are retained; electrical results stay untouched. */
export class LedTemporalPresentation {
  private a: number | null = null;
  private b = new Map<string, HeldHistory<ElectronicsLedTemporalSample>>();
  private c = new Map<string, HeldHistory<ElectronicsArduinoIndicatorSample>>();
  private d: number | null = null;
  private e: { w: number; m: number } | null = null;
  private f = 0;
  private g = 0;
  private h = 0;
  private i = -3;
  private j: LedPresentationFrame | null = null;
  private k: LedPresentationFrame | null = null;
  private l: Omit<LedPresentationFrame, 'token'> | null = null;
  private m = 0;
  private displays = new Map<string, Map<string, HeldHistory<ElectronicsLedTemporalSample>>>();
  private displayFailures = new Map<string, number>();
  private playbackRate = 1;
  private pacingChanged = false;
  private paceFrame: LedPresentationFrame | null = null;
  private elapsedFrame: { readonly proposal: LedPresentationFrame; readonly slot: number } | null =
    null;
  private elapsedAckSlot = -1;
  private rafStarted: number | null = null;
  private heldSlot = -1;
  private heldHorizon = 0;
  private heldUntil = 0;
  private layout = new PulseLayout();
  // Only a witnessed direct mount can price the next refresh of this polarity.
  private readonly paintCosts = new Map<boolean, number>();
  private measuringLayout = false;
  private distinctCommitWallMicroseconds: number | null = null;
  private firstRafAfterCommit: number | null = null;
  private paintDeferred = false;
  private opticalTransitions: 0 | 1 | 2 = 0;
  private firstPulse: OpticalPulse | null = null;
  private pulse: OpticalPulse | null = null;

  /** Reanchor only this host adapter; pending frames retain their original ACK. */
  setPlaybackRate(rate: number, wallMicroseconds: number): void {
    this.playbackRate = rate;
    this.pacingChanged = true;
    this.paceFrame = this.k;
    if (this.d !== null) this.e = { w: wallMicroseconds, m: this.presentedMicroseconds };
  }

  /** A discontinuity is observable evidence, never successful phase preservation. */
  get reanchorCount(): number {
    return this.m;
  }

  /** The cap follows acknowledged display, never a prepared future asset. */
  get presentedMicroseconds(): number {
    return this.j?.atMicroseconds ?? 0;
  }

  get preparedFrame(): LedPresentationFrame | null {
    return this.k;
  }

  get displayedFrame(): LedPresentationFrame | null {
    return this.j;
  }

  /**
   * Read the nearest native resource need in already accepted history. This is
   * not a display frame: it has no ACK token and cannot advance the cursor or
   * count a RAF. In particular, an intermediate HIGH must not be skipped just
   * because the accepted endpoint has returned LOW before the next paint.
   */
  get nextNativeAssetFrame(): LedNativeAssetFrame | null {
    return this.nextNativeAssetFrameAt();
  }

  /** Resource demand can follow wall time without preparing or acknowledging a frame. */
  nextNativeAssetFrameAt(wallMicroseconds?: number): LedNativeAssetFrame | null {
    if (this.d === null || this.a === null) return null;
    // Multiplexed digits draw their own segments. Without a discrete LED
    // there is no image to prefetch between the actual joint display frames.
    if (!this.l && !this.b.size && this.displays.size) return null;
    const due =
      wallMicroseconds === undefined || this.e === null
        ? this.d
        : Math.max(
            this.d,
            this.e.m + Math.floor(Math.max(0, wallMicroseconds - this.e.w) * this.playbackRate),
          );
    const current = this.sampleDueFrame(Math.min(this.a, due), due);
    if (!current) return null;
    const target = current.atMicroseconds;
    const times = new Set([target, this.a]);
    if (!this.l) {
      for (const { samples } of this.b.values()) {
        for (const sample of samples) {
          // Native brightness can change at a solved sample or when the
          // existing fast-cycle policy expires into the real held state.
          for (const time of [
            sample.atMicroseconds,
            sample.atMicroseconds + FAST_PHASE_MICROSECONDS,
          ])
            if (time > target && time < this.a) times.add(time);
        }
      }
    }
    let last: LedNativeAssetFrame | null = null;
    for (const time of [...times].sort((left, right) => left - right)) {
      const frame = time === target ? current : this.o(time);
      if (!frame) return null;
      last = { ...frame, generation: this.g };
      if (!this.j || !sameLedBrightness(frame.brightness, this.j.brightness)) return last;
    }
    return last;
  }

  get canPublishDistinctFrame(): boolean {
    return (
      this.j === null ||
      this.h > this.i ||
      (this.elapsedFrame !== null && this.elapsedFrame.proposal === this.k)
    );
  }

  reset(rate = this.playbackRate): void {
    this.a = null;
    this.b.clear();
    this.c.clear();
    this.displays.clear();
    this.displayFailures.clear();
    this.d = null;
    this.e = null;
    // History resets retain the active pace. A new generation can supply a
    // different rate selected while the stopped presenter had no listener.
    this.playbackRate = rate;
    this.pacingChanged = this.playbackRate !== ELECTRONICS_CLASSROOM_PACE;
    this.paceFrame = null;
    this.elapsedFrame = null;
    this.elapsedAckSlot = -1;
    this.rafStarted = null;
    this.heldSlot = -1;
    this.heldHorizon = 0;
    this.layout = new PulseLayout();
    this.paintCosts.clear();
    this.measuringLayout = false;
    this.k = null;
    this.j = null;
    this.l = null;
    this.h = 0;
    this.i = -3;
    this.distinctCommitWallMicroseconds = null;
    this.firstRafAfterCommit = null;
    this.paintDeferred = false;
    this.opticalTransitions = 0;
    this.firstPulse = null;
    this.pulse = null;
    this.g++;
  }

  accept(
    result: SolveResult,
    observation?: ElectronicsLedTemporalObservation,
    wallMicroseconds?: number,
  ): ReadonlyMap<string, number> {
    const brightness = new Map<string, number>();
    if (
      !observation ||
      observation.profile !== 'ordinary-led-held-v1' ||
      !Number.isSafeInteger(observation.fromMicroseconds) ||
      !Number.isSafeInteger(observation.toMicroseconds) ||
      observation.fromMicroseconds < 0 ||
      observation.toMicroseconds < observation.fromMicroseconds ||
      !Array.isArray(observation.components) ||
      (observation.arduinoIndicators !== undefined &&
        !Array.isArray(observation.arduinoIndicators)) ||
      (observation.sevenSegments !== undefined && !Array.isArray(observation.sevenSegments)) ||
      !result.solved ||
      !result.quality?.passed
    ) {
      this.reset();
      return brightness;
    }
    const ids = new Set<string>();
    for (const component of observation.components) {
      if (
        !validComponent(component, observation.fromMicroseconds, observation.toMicroseconds) ||
        ids.has(component.componentId)
      ) {
        this.reset();
        return brightness;
      }
      ids.add(component.componentId);
    }
    const arduinoIndicators = observation.arduinoIndicators ?? [];
    for (const indicator of arduinoIndicators) {
      if (
        !validArduinoIndicator(
          indicator,
          observation.fromMicroseconds,
          observation.toMicroseconds,
        ) ||
        ids.has(indicator.componentId)
      ) {
        this.reset();
        return brightness;
      }
      ids.add(indicator.componentId);
    }
    const displays: readonly ElectronicsSevenSegmentTemporal[] = observation.sevenSegments ?? [];
    for (const display of displays) {
      if (
        !display ||
        typeof display.componentId !== 'string' ||
        ids.has(display.componentId) ||
        !Array.isArray(display.branches) ||
        display.branches.length !== DISPLAY_SEGMENTS.length ||
        Array.from(display.branches).some(
          (branch) =>
            !validComponent(branch, observation.fromMicroseconds, observation.toMicroseconds) ||
            !DISPLAY_SEGMENTS.includes(branch.componentId),
        ) ||
        new Set(display.branches.map((branch) => branch.componentId)).size !==
          DISPLAY_SEGMENTS.length
      ) {
        this.reset();
        return brightness;
      }
      if (display.failedAtMicroseconds !== undefined) {
        const failedAt = display.failedAtMicroseconds;
        if (
          !Number.isSafeInteger(failedAt) ||
          failedAt < observation.fromMicroseconds ||
          failedAt > observation.toMicroseconds ||
          display.branches.some((branch: ElectronicsLedTemporalComponent) => {
            const held = branch.samples
              .filter((sample) => sample.atMicroseconds <= failedAt)
              .at(-1);
            return (
              !held ||
              held.brightness !== 0 ||
              held.current !== 0 ||
              branch.samples.some(
                (sample) =>
                  sample.atMicroseconds >= failedAt &&
                  (sample.brightness !== 0 || sample.current !== 0),
              )
            );
          })
        ) {
          this.reset();
          return brightness;
        }
      }
      ids.add(display.componentId);
    }
    if (observation.sevenSegments !== undefined) {
      const required = result.components.filter((component) =>
        DISPLAY_SEGMENTS.every((segment) => component.branchBrightness?.[segment] !== undefined),
      );
      if (
        required.length !== displays.length ||
        required.some(
          (component) => !displays.some((display) => display.componentId === component.componentId),
        )
      ) {
        this.reset();
        return brightness;
      }
    }
    if (this.a !== observation.fromMicroseconds) {
      if (this.a !== null) this.m++;
      this.reset();
    }
    if (wallMicroseconds !== undefined && this.d === null) {
      this.d = observation.fromMicroseconds;
      this.e = { w: wallMicroseconds, m: observation.fromMicroseconds };
    }
    const next = new Map<string, HeldHistory<ElectronicsLedTemporalSample>>();
    for (const component of observation.components) {
      const electrical = result.components.find(
        (entry) => entry.componentId === component.componentId,
      );
      const final = component.samples.at(-1)!;
      const previous = this.b.get(component.componentId);
      if (
        !electrical ||
        electrical.brightness !== final.brightness ||
        electrical.current !== final.current ||
        // A proved dark reverse channel remains part of the joint history. Dropping
        // it on HIGH and adding it back on LOW would make the older cursor appear
        // uncovered and prematurely move every indicator to the new LOW endpoint.
        (electrical.junctionState === 'reverse_blocking' &&
          (component.samples.some(
            (sample: ElectronicsLedTemporalSample) => sample.brightness !== 0 || sample.current > 0,
          ) ||
            previous?.samples.some((sample) => sample.brightness !== 0 || sample.current > 0))) ||
        electrical.presentationState === 'failed' ||
        electrical.deviceHealth === 'failed_open' ||
        electrical.damageState === 'failed'
      )
        continue;
      const history = retainHistory(
        previous,
        component,
        observation.fromMicroseconds,
        observation.toMicroseconds,
        this.d ?? observation.toMicroseconds,
      );
      next.set(component.componentId, history);
      const mean = fastCycleBrightness(history.samples, observation.toMicroseconds);
      if (mean !== undefined) brightness.set(component.componentId, mean);
    }
    const nextDisplays = new Map<string, Map<string, HeldHistory<ElectronicsLedTemporalSample>>>();
    const nextDisplayFailures = new Map<string, number>();
    for (const display of displays) {
      const electrical = result.components.find(
        (component) => component.componentId === display.componentId,
      );
      if (!electrical) {
        this.reset();
        return new Map();
      }
      if (
        electrical.presentationState === 'failed' ||
        electrical.deviceHealth === 'failed_open' ||
        electrical.damageState === 'failed'
      ) {
        if (
          display.failedAtMicroseconds === undefined ||
          display.branches.some(
            (branch) =>
              branch.samples.at(-1)!.brightness !== 0 || branch.samples.at(-1)!.current !== 0,
          )
        ) {
          this.reset();
          return new Map();
        }
        // A scan can already be dark before thermal failure. Only the captured
        // failed-health observation may cut off an earlier healthy-cycle mean.
        const failedAt = display.failedAtMicroseconds;
        nextDisplayFailures.set(
          display.componentId,
          Math.min(this.displayFailures.get(display.componentId) ?? failedAt, failedAt),
        );
      } else if (display.failedAtMicroseconds !== undefined) {
        this.reset();
        return new Map();
      }
      const branches = new Map<string, HeldHistory<ElectronicsLedTemporalSample>>();
      for (const branch of display.branches) {
        const final = branch.samples.at(-1)!;
        if (
          electrical.branchBrightness?.[branch.componentId] !== final.brightness ||
          electrical.branchCurrents?.[branch.componentId] !== final.current
        ) {
          this.reset();
          return new Map();
        }
        branches.set(
          branch.componentId,
          retainHistory(
            this.displays.get(display.componentId)?.get(branch.componentId),
            branch,
            observation.fromMicroseconds,
            observation.toMicroseconds,
            this.d ?? observation.toMicroseconds,
          ),
        );
      }
      nextDisplays.set(display.componentId, branches);
    }
    const nextIndicators = new Map<string, HeldHistory<ElectronicsArduinoIndicatorSample>>();
    for (const indicator of arduinoIndicators) {
      const electrical = result.components.find(
        (entry) => entry.componentId === indicator.componentId,
      );
      const final = indicator.samples.at(-1)!;
      if (!electrical || electrical.terminalVoltages.d13 !== final.voltage) {
        this.reset();
        return new Map();
      }
      nextIndicators.set(
        indicator.componentId,
        retainHistory(
          this.c.get(indicator.componentId),
          indicator,
          observation.fromMicroseconds,
          observation.toMicroseconds,
          this.d ?? observation.toMicroseconds,
        ),
      );
    }
    this.c = nextIndicators;
    this.a = observation.toMicroseconds;
    this.b = next;
    this.displays = nextDisplays;
    this.displayFailures = nextDisplayFailures;
    if (this.k && [...this.k.brightness.keys()].some((id) => !next.has(id))) this.k = null;
    if (
      this.k &&
      [...(this.k.sevenSegmentBrightness?.keys() ?? [])].some((id) => !nextDisplays.has(id))
    )
      this.k = null;
    // Ingestion never advances or publishes the optical cursor. In particular,
    // a burst of completed Worker windows cannot compress a later visible phase.
    return brightness;
  }

  /** A non-clocked circuit supplies a real endpoint, never an invented timeline. */
  acceptSnapshot(result: SolveResult, atMicroseconds: number): void {
    if (
      !result.solved ||
      !result.quality?.passed ||
      !Number.isSafeInteger(atMicroseconds) ||
      atMicroseconds < 0 ||
      (this.a !== null && atMicroseconds < this.a)
    ) {
      this.reset();
      return;
    }
    if (this.b.size || this.c.size || this.displays.size) this.reset();
    this.l = {
      atMicroseconds,
      brightness: new Map(
        result.components.flatMap((component) =>
          Number.isFinite(component.brightness)
            ? [[component.componentId, component.brightness!] as const]
            : [],
        ),
      ),
      arduinoLStates: new Map(),
    };
    this.a = atMicroseconds;
    if (this.d === null) this.d = atMicroseconds;
  }

  /**
   * Bootstrap only a complete, entirely dark H0 that can reuse an actual native
   * OFF vector. This is not an animation-frame tick or a presentation ACK.
   */
  prepareInitialFrame(): LedPresentationFrame | null {
    if (this.j || this.k || this.d !== 0 || this.a !== 0 || this.l) return null;
    const values = this.o(0);
    if (
      !values ||
      (values.brightness.size === 0 && !values.sevenSegmentBrightness?.size) ||
      [...values.brightness.values()].some((value) => value !== 0) ||
      [...(values.sevenSegmentBrightness?.values() ?? [])].some((branches) =>
        Object.values(branches).some((value) => value !== 0),
      ) ||
      [...values.arduinoLStates.values()].some(Boolean)
    )
      return null;
    const frame = { ...values, token: `${this.g}:${++this.f}` };
    this.k = frame;
    return frame;
  }

  /**
   * Prepare one frame from accepted history on the shared animation-frame path.
   * The caller must acknowledge its actual joint DOM commit. A pending native
   * asset or React commit freezes this exact frame. The monotonic wall origin
   * remains unchanged; after ACK only complete accepted history can catch up.
   */
  prepareFrame(
    wallMicroseconds: number,
    confirmedIdleUntil?: number,
    measureLayout = false,
    onShortHold?: () => void,
  ): LedPresentationFrame | null {
    this.measuringLayout = measureLayout;
    this.h++;
    this.rafStarted = wallMicroseconds;
    if (this.j && this.firstRafAfterCommit === null) this.firstRafAfterCommit = wallMicroseconds;
    if (this.h === this.elapsedAckSlot) {
      this.pulse = this.j && this.shortPulseAt(this.j.atMicroseconds, wallMicroseconds);
      return null;
    }
    const elapsed = this.e === null ? 0 : Math.max(0, wallMicroseconds - this.e.w);
    if (this.k) return this.k;
    if (this.playbackRate === 0 && this.j !== null) return null;
    if (this.d === null || this.a === null) return null;
    const due = this.pacingChanged
      ? Math.max(this.d, (this.e?.m ?? this.d) + Math.floor(elapsed * this.playbackRate))
      : (this.e?.m ?? this.d) + Math.floor(elapsed * ELECTRONICS_CLASSROOM_PACE);
    const target = this.l?.atMicroseconds ?? (this.j === null ? this.d : Math.min(this.a, due));
    const values = this.sampleDueFrame(target, due);
    if (!values) {
      // Missing/truncated coverage cannot establish a displayable frame. Report
      // the discontinuity and forget it; never jump across unpresented phases.
      this.m++;
      this.reset();
      return null;
    }
    const frame: LedPresentationFrame = {
      ...values,
      token: `${this.g}:${++this.f}`,
    };
    if (this.j && !sameOpticalFrame(this.j, frame)) {
      if (!this.canPublishDistinctFrame) return null;
      if (
        frame.atMicroseconds === target &&
        this.balanceShortPulse(target, wallMicroseconds, false)
      ) {
        // Keep this refresh for duty balance. A single-refresh pulse can
        // mount its confirmed successor after paint, before the next RAF.
        if (this.pulse && this.pulse.duration < 1.5 * FAST_PHASE_MICROSECONDS) onShortHold?.();
        return null;
      }
      // Do not queue stale frames or suppress a recovered intermediate phase.
      if (
        !this.paintDeferred &&
        // Never sacrifice the only refresh of an unknown short successor.
        // For the first phase require the controller's accepted idle interval
        // to cover the next refresh. It supplies no display values or time.
        (this.opticalTransitions === 2 ||
          (this.opticalTransitions === 1 &&
            confirmedIdleUntil !== undefined &&
            confirmedIdleUntil > due + FAST_PHASE_MICROSECONDS)) &&
        this.c.size === 1 &&
        frame.atMicroseconds === target &&
        this.waitForPaint(
          target,
          wallMicroseconds,
          'raf',
          confirmedIdleUntil !== undefined && confirmedIdleUntil > due + FAST_PHASE_MICROSECONDS,
        )
      ) {
        this.paintDeferred = true;
        return null;
      }
    }
    this.k = frame;
    return frame;
  }

  /**
   * Offer one distinct phase after the host has witnessed the prior mounted vector.
   * This does not count an RAF. A successful ACK reserves the next actual one.
   */
  prepareElapsedFrame(
    wallMicroseconds: number,
    retryAfter?: (microseconds: number) => void,
  ): LedPresentationFrame | null {
    if (
      this.k ||
      !this.j ||
      this.h < this.i ||
      this.d === null ||
      this.a === null ||
      !this.e ||
      this.l ||
      this.displays.size ||
      !this.b.size ||
      this.c.size !== 1 ||
      this.playbackRate !== 1 ||
      this.pacingChanged
    )
      return null;
    const target = Math.min(this.a, this.e.m + Math.max(0, wallMicroseconds - this.e.w));
    if (target <= this.d) return null;
    const points = new Set([target]);
    for (const { samples, completeSince } of this.b.values()) {
      if (completeSince > this.d) return null;
      for (const sample of samples)
        for (const time of [sample.atMicroseconds, sample.atMicroseconds + FAST_PHASE_MICROSECONDS])
          if (time > this.d && time < target) points.add(time);
    }
    for (const { samples, completeSince } of this.c.values()) {
      if (completeSince > this.d) return null;
      for (const sample of samples)
        if (sample.atMicroseconds > this.d && sample.atMicroseconds < target)
          points.add(sample.atMicroseconds);
    }
    let changed = false;
    let previous = this.j;
    for (const time of [...points].sort((left, right) => left - right)) {
      const values = this.o(time, false);
      if (!values) return null;
      const candidate = { ...values, token: '' };
      if (!sameOpticalFrame(previous, candidate)) {
        if (changed) return null;
        changed = true;
      }
      previous = candidate;
    }
    if (
      !changed ||
      this.balanceShortPulse(target, wallMicroseconds, true) ||
      this.waitForPaint(target, wallMicroseconds, 'offer', false, retryAfter)
    )
      return null;
    const lastUnaveraged = this.o(this.d, false);
    if (!lastUnaveraged || !sameOpticalFrame(this.j, { ...lastUnaveraged, token: '' })) return null;
    const frame = { ...previous, token: `${this.g}:${++this.f}` };
    this.k = frame;
    this.elapsedFrame = { proposal: frame, slot: this.h + 1 };
    return frame;
  }

  cancelElapsedFrame(frame: LedPresentationFrame): void {
    if (this.elapsedFrame?.proposal !== frame) return;
    if (this.k === frame) this.k = null;
    this.elapsedFrame = null;
  }

  private shortPulseAt(cursor: number, wall: number) {
    if (this.c.size !== 1 || !this.b.size || this.displays.size || this.pacingChanged || this.l)
      return null;
    const indicator = this.c.values().next().value!;
    const pulse = sampleShortPulse(
      indicator,
      this.b.values(),
      this.pulse,
      cursor,
      wall,
      LED_PRESENTATION_PHASE_LIMIT_MICROSECONDS,
    );
    // Only the immediately preceding completed refresh can prove that
    // this edge was already due while the old level was still mounted.
    if (
      pulse?.duration &&
      this.e &&
      this.rafStarted !== null &&
      this.h === this.i &&
      this.heldSlot === this.h - 1 &&
      this.heldUntil >= this.e.w - this.e.m + pulse.edge
    ) {
      pulse.missedRefreshGap = this.rafStarted - this.heldUntil;
      pulse.coveredAtRefresh = this.heldHorizon >= pulse.edge;
    }
    return pulse;
  }

  confirmVisiblePulse(frame: LedPresentationFrame, wall: number): void {
    if (this.pulse && frame === this.j && this.h === this.i) {
      if (this.pulse.paintTail !== undefined) return;
      confirmPulse(this.pulse, wall);
      if (
        this.pulse.paintTail !== undefined &&
        this.i !== this.elapsedAckSlot &&
        this.rafStarted !== null
      ) {
        const cost = wall - this.rafStarted;
        if (cost >= 0 && cost < FAST_PHASE_MICROSECONDS) this.paintCosts.set(this.pulse.high, cost);
        else this.paintCosts.delete(this.pulse.high);
      }
      if (this.opticalTransitions === 1) this.firstPulse = this.pulse;
    }
  }

  private balanceShortPulse(target: number, wall: number, betweenFrames: boolean): boolean {
    const last = this.pulse;
    if (!last || !this.e || this.h !== this.i + (betweenFrames ? 0 : 1)) return false;
    // A between-frame offer can mount now but will only be seen on the next refresh.
    // Charge that wait to the visibility estimate alone, never to the electrical cursor.
    const wait =
      betweenFrames && last.paintTail !== undefined && this.rafStarted !== null
        ? Math.max(0, this.rafStarted + FAST_PHASE_MICROSECONDS - wall)
        : 0;
    const next = this.shortPulseAt(target, wall + wait);
    if (!next) return false;
    // Mounting the lit and dark SVGs can take very different amounts of time.
    // Budget for the level we are about to show. Until both have been measured,
    // keep the last synchronous commit as the estimate.
    const cost = this.layout.estimate(next.high);
    return shouldHoldPulse({
      last,
      next,
      betweenFrames,
      elapsedAck: this.i === this.elapsedAckSlot,
      previousCost: this.layout.last,
      cost,
      lateness:
        wall +
        wait -
        this.e.w +
        this.e.m -
        next.edge +
        (this.i === this.elapsedAckSlot ? 0 : (last.paintTail ?? 0)),
      frame: FAST_PHASE_MICROSECONDS,
    });
  }

  /** A held phase must be confirmed by every LED and the onboard indicator. */
  private waitForPaint(
    target: number,
    wall: number,
    path: 'offer' | 'raf',
    idleNextFrame = false,
    retryAfter?: (microseconds: number) => void,
  ): boolean {
    const shown = this.j;
    if (
      !shown ||
      !this.e ||
      this.distinctCommitWallMicroseconds === null ||
      this.pacingChanged ||
      this.l ||
      this.displays.size ||
      !this.b.size ||
      this.b.size !== shown.brightness.size
    )
      return false;
    const sinceCommit = wall - this.distinctCommitWallMicroseconds;
    // A DOM commit may precede the first visible refresh by a full interval.
    const established = sinceCommit >= ELECTRONICS_CLASSROOM_LOOKAHEAD_MICROSECONDS;
    // After a missed refresh both paths use its observed start. Never defer that refresh.
    const missedRefresh =
      this.opticalTransitions === 2 &&
      this.firstRafAfterCommit !== null &&
      this.firstRafAfterCommit < wall &&
      this.firstRafAfterCommit - this.distinctCommitWallMicroseconds > FAST_PHASE_MICROSECONDS;
    const elapsed =
      (missedRefresh || (path === 'raf' ? this.i === this.elapsedAckSlot : established)) &&
      this.firstRafAfterCommit !== null
        ? wall - this.firstRafAfterCommit
        : sinceCommit;
    const cursor = shown.atMicroseconds;
    const interval = sharedHeldInterval(
      [...this.b.values(), ...this.c.values()],
      cursor,
      target,
      elapsed,
    );
    if (!interval) return false;
    const { from, to } = interval;
    // Keep the original wall epoch when protecting a late phase's exposure.
    const transitionWall = this.e.w + (to - this.e.m);
    // For the first phase count an inter-frame mount from its reserved refresh.
    const first = this.opticalTransitions === 1;
    // A long phase committed between refreshes may start much later on
    // screen. Protect its actual exposure only for a known idle successor.
    const reservedLate =
      idleNextFrame &&
      missedRefresh &&
      this.i === this.elapsedAckSlot &&
      to - from > HISTORY_MICROSECONDS;
    const mounted = first || reservedLate ? elapsed : sinceCommit;
    // A reserved refresh incurs paint cost but no synchronous mount.
    const slotCost =
      (this.i === this.elapsedAckSlot ? 0 : this.layout.last) + (this.pulse?.paintTail ?? 0);
    // Measure a steady SVG mount only after synchronous commit and a paint witness.
    const measuredSteadySlot =
      to - from > HISTORY_MICROSECONDS &&
      this.i !== this.elapsedAckSlot &&
      this.pulse?.paintTail !== undefined;
    const lateBy = wall - transitionWall;
    // The commit of a long phase can precede its visible SVG by most of a refresh.
    // Once each level has been seen, use the actual previous exposure and the
    // cost of the *incoming* level. Only spend a refresh on a known idle successor.
    if (
      path === 'raf' &&
      idleNextFrame &&
      !first &&
      this.firstPulse === null &&
      to - from > HISTORY_MICROSECONDS &&
      this.pulse?.edge === from &&
      this.pulse.paintTail !== undefined &&
      lateBy >= 0 &&
      this.c
        .values()
        .next()
        .value!.samples.some(
          (sample) =>
            sample.atMicroseconds === to &&
            sample.voltage >= ARDUINO_INDICATOR_ON_VOLTS !== this.pulse!.high,
        )
    ) {
      const cost = this.paintCosts.get(!this.pulse.high);
      if (cost !== undefined) {
        const visible = wall + cost - this.pulse.wall;
        return (
          visible + FAST_PHASE_MICROSECONDS < to - from && lateBy + cost < FAST_PHASE_MICROSECONDS
        );
      }
    }
    // Two closely spaced refreshes can follow a late mount. Counting the
    // unobserved part of that mount as visible clips a full held phase. Allow
    // just one more refresh, only with a known idle successor and spare time.
    if (
      idleNextFrame &&
      this.h === this.i + 2 &&
      this.firstRafAfterCommit !== null &&
      wall - this.firstRafAfterCommit < FAST_PHASE_MICROSECONDS &&
      to - from >= 2 * LED_PRESENTATION_PHASE_LIMIT_MICROSECONDS &&
      sinceCommit < 2 * FAST_PHASE_MICROSECONDS &&
      this.distinctCommitWallMicroseconds - (this.e.w + from - this.e.m) >
        2 * FAST_PHASE_MICROSECONDS &&
      lateBy >= 0 &&
      lateBy + slotCost < FAST_PHASE_MICROSECONDS
    )
      return true;
    // When the first visible edge missed a refresh, recovering the entire
    // delay at once can clip both the next phase and its period. Spend at
    // most one slot and only when the successor is known to outlast it.
    if (
      idleNextFrame &&
      this.h > this.i + 2 &&
      to - from >= 3 * LED_PRESENTATION_PHASE_LIMIT_MICROSECONDS &&
      this.pulse?.edge === from &&
      this.pulse.paintTail !== undefined &&
      lateBy >= 0 &&
      lateBy + slotCost < FAST_PHASE_MICROSECONDS &&
      needsExposureSlot(
        this.firstPulse,
        this.pulse,
        this.c.values().next().value!,
        to,
        wall + slotCost,
      )
    )
      return true;
    // A between-frame commit can wait almost a frame for its first paint.
    // In a repeating blink this can systematically clip one level. Round
    // to the closer visible refresh only with confirmed coverage of the
    // successor. Unknown or brief successors still use their first slot.
    if (
      idleNextFrame &&
      !first &&
      this.i === this.elapsedAckSlot &&
      this.firstRafAfterCommit !== null &&
      this.pulse?.paintTail !== undefined &&
      to - from >= 2 * LED_PRESENTATION_PHASE_LIMIT_MICROSECONDS &&
      to - from <= HISTORY_MICROSECONDS &&
      elapsed + FAST_PHASE_MICROSECONDS / 2 < to - from &&
      elapsed + 2 * FAST_PHASE_MICROSECONDS >= to - from &&
      lateBy + slotCost < FAST_PHASE_MICROSECONDS / 2
    )
      return true;
    if (
      path === 'raf' &&
      established &&
      this.h > this.i + 1 &&
      to - from > 2 * LED_PRESENTATION_PHASE_LIMIT_MICROSECONDS &&
      mounted + FAST_PHASE_MICROSECONDS < to - from &&
      mounted + 2 * FAST_PHASE_MICROSECONDS >= to - from &&
      // Keep the steady hold limit and only split the remaining time
      // between two refreshes if the next mount also fits.
      (first || lateBy < FAST_PHASE_MICROSECONDS / 3) &&
      (!(first || measuredSteadySlot) || lateBy < (FAST_PHASE_MICROSECONDS - slotCost) / 2)
    )
      return true;
    if (path === 'raf' && first) return false;
    // Two full observation intervals leave room for a missed refresh.
    // Shorter pulses need every opportunity, even before the next edge is known.
    if (
      path === 'raf' &&
      (to - from < 2 * LED_PRESENTATION_PHASE_LIMIT_MICROSECONDS ||
        elapsed * 2 >= to - from ||
        wall - transitionWall >= ELECTRONICS_CLASSROOM_LOOKAHEAD_MICROSECONDS)
    )
      return false;
    const withinOneRefresh = elapsed + FAST_PHASE_MICROSECONDS >= to - from;
    if (path === 'offer' && established) {
      // The old level occupied every expected refresh, including the one
      // after this edge was due. Mount the confirmed successor between frames
      // only if the measured work fits. Its ACK still reserves the next RAF.
      if (
        !first &&
        measuredSteadySlot &&
        this.rafStarted !== null &&
        this.rafStarted >= transitionWall &&
        wall >= this.rafStarted &&
        (this.h - this.i + 1) * FAST_PHASE_MICROSECONDS >= to - from &&
        sinceCommit + 2 * FAST_PHASE_MICROSECONDS >= to - from &&
        wall - this.rafStarted + slotCost < FAST_PHASE_MICROSECONDS
      )
        return false;
      const filled =
        this.i === this.elapsedAckSlot &&
        filledOpticalPhase({
          first,
          refreshes: this.h - this.i + 1,
          duration: to - from,
          frame: FAST_PHASE_MICROSECONDS,
          sinceCommit,
          visible: elapsed,
          sinceRefresh: wall - (this.rafStarted ?? -Infinity),
        });
      if (
        filled ||
        (!first && (this.firstRafAfterCommit === null || withinOneRefresh)) ||
        wall - transitionWall >= ELECTRONICS_CLASSROOM_LOOKAHEAD_MICROSECONDS
      )
        return false;
    }
    // Allow one refresh interval of quantisation once the screen has had two
    // opportunities to paint. The next call samples the current confirmed history.
    if (this.h > this.i + 1 && withinOneRefresh) return false;
    const unaveraged = this.o(cursor, false);
    if (!unaveraged || !sameOpticalFrame(shown, { ...unaveraged, token: shown.token }))
      return false;
    // A long phase first painted late can finish its minimum exposure
    // between refreshes. Offer a time to recheck, never an ACK or a cached frame.
    const remaining = to - from - elapsed - FAST_PHASE_MICROSECONDS;
    if (
      retryAfter &&
      established &&
      this.h > this.i + 1 &&
      to - from > HISTORY_MICROSECONDS &&
      lateBy >= 0 &&
      remaining > 0 &&
      remaining <= FAST_PHASE_MICROSECONDS
    )
      retryAfter(remaining);
    return true;
  }

  private sampleDueFrame(
    target: number,
    wallDue: number,
  ): Omit<LedPresentationFrame, 'token'> | null {
    const cursor = this.d;
    const displayed = this.j;
    // The accepted horizon is capped by the cursor. Use the uncapped wall time
    // to expire replay when the browser can no longer keep up with the phases.
    if (
      cursor === null ||
      !displayed ||
      this.l ||
      this.pacingChanged ||
      this.displays.size > 0 ||
      displayed.brightness.size !== this.b.size ||
      wallDue - cursor > HISTORY_MICROSECONDS ||
      target - cursor < FAST_PHASE_MICROSECONDS
    )
      return this.o(target);

    // Two accepted edges can arrive between frames. Keep a complete, visibly
    // distinct phase instead of sampling past both edges. The wall target stays
    // fixed and only the existing native ACK can advance the displayed cursor.
    let earliest = target;
    for (const [id, { samples }] of this.b) {
      const shown = displayed.brightness.get(id);
      if (shown === undefined) return this.o(target);
      earliest = earliestHeldChange(samples, Math.round(shown), cursor, target, earliest);
    }
    for (const [id, { samples }] of this.c) {
      const shown = displayed.arduinoLStates.get(id);
      if (shown === undefined) return this.o(target);
      earliest = earliestHeldChange(samples, Number(shown), cursor, target, earliest);
    }
    if (earliest === target) return this.o(target);
    // Individually slow channels can change the joint vector faster than a
    // frame. Only retain a jointly held phase with complete optical history.
    const end = earliest + FAST_PHASE_MICROSECONDS;
    for (const history of this.b.values()) {
      const { samples } = history;
      if (
        !holdsVisibleValue(history, earliest, end) ||
        fastCycleBrightness(this.n(samples, target), target) !== undefined ||
        fastCycleBrightness(this.n(samples, earliest), earliest) !== undefined
      )
        return this.o(target);
    }
    for (const history of this.c.values()) {
      if (!holdsVisibleValue(history, earliest, end)) return this.o(target);
    }
    return this.o(earliest) ?? this.o(target);
  }

  /** The only cursor commit. A native load callback alone must never call this. */
  acknowledgeFrame(
    frame: LedPresentationFrame,
    wallMicroseconds: number,
    distinctOpticalCommit = false,
  ): boolean {
    if (this.k !== frame) return false;
    const changed = distinctOpticalCommit || this.j === null || !sameOpticalFrame(this.j, frame);
    if (changed && this.opticalTransitions === 2) this.firstPulse = null;
    if (
      this.j &&
      this.opticalTransitions < 2 &&
      changed &&
      (!distinctOpticalCommit || !sameOpticalFrame(this.j, frame))
    )
      this.opticalTransitions = this.opticalTransitions === 0 ? 1 : 2;
    this.d = frame.atMicroseconds;
    this.j = frame;
    this.k = null;
    this.e ??= { w: wallMicroseconds, m: frame.atMicroseconds };
    if (this.paceFrame === frame) {
      this.e = { w: wallMicroseconds, m: frame.atMicroseconds };
      this.paceFrame = null;
    }
    if (changed) {
      this.paintDeferred = false;
      this.distinctCommitWallMicroseconds = wallMicroseconds;
      this.firstRafAfterCommit = null;
      const reserved = this.elapsedFrame?.proposal === frame ? this.elapsedFrame.slot : this.h;
      this.i = Math.max(this.h, reserved);
      if (reserved > this.h) this.elapsedAckSlot = reserved;
      else if (!this.measuringLayout) this.recordPulse(frame, wallMicroseconds);
    }
    this.elapsedFrame = null;
    return true;
  }

  // ACK commits the cursor. Measure the same refresh after its queued SVG
  // work, without treating a pending asset or a later refresh as mount time.
  finishOpticalFrame(wall: number, afterLayout?: () => number): void {
    if (!this.measuringLayout) return;
    this.measuringLayout = false;
    if (this.i !== this.h) {
      if (this.j && !this.k && this.rafStarted !== null && wall >= this.rafStarted) {
        this.heldSlot = this.h;
        this.heldHorizon = this.a ?? 0;
        this.heldUntil = wall;
      }
      return;
    }
    if (this.i === this.elapsedAckSlot || !this.j) return;
    const ack = this.distinctCommitWallMicroseconds!;
    const frame = this.j;
    const slot = this.h;
    const end = Number.isFinite(wall) && wall >= ack ? wall : ack;
    if (!afterLayout || !frame.brightness.size || this.displays.size)
      return this.recordPulse(frame, end);
    queueMicrotask(() => {
      if (frame !== this.j || slot !== this.h || this.distinctCommitWallMicroseconds !== ack)
        return;
      const measured = afterLayout();
      this.recordPulse(
        frame,
        Number.isFinite(measured) && measured >= end && measured - ack < FAST_PHASE_MICROSECONDS
          ? measured
          : end,
      );
    });
  }

  private recordPulse(frame: LedPresentationFrame, wall: number) {
    this.pulse = this.shortPulseAt(frame.atMicroseconds, wall);
    this.layout.record(this.pulse, wall - (this.rafStarted ?? wall), FAST_PHASE_MICROSECONDS);
  }

  /** A read of the last acknowledged vector; it cannot advance model time. */
  sample(): ReadonlyMap<string, number> {
    return this.j?.brightness ?? new Map();
  }

  private n<T extends HeldPresentationSample>(samples: readonly T[], time: number) {
    let end = samples.length - 1;
    while (end >= 0 && samples[end]!.atMicroseconds > time) end--;
    if (end < 0) return [];
    const prefix = samples.slice(0, end + 1);
    const last = prefix.at(-1)!;
    if (last.atMicroseconds < time) prefix.push({ ...last, atMicroseconds: time });
    return prefix;
  }

  /** Arduino L and ordinary LED always refer to the same acknowledged frame. */
  arduinoLStates(): ReadonlyMap<string, boolean> {
    return this.j?.arduinoLStates ?? new Map();
  }

  /** Both preparation paths sample the same complete LED/L vector. */
  private o(
    atMicroseconds: number,
    allowAveraging = true,
  ): Omit<LedPresentationFrame, 'token'> | null {
    if (this.l) return this.l;
    const brightness = this.q(atMicroseconds, allowAveraging);
    if (!brightness) return null;
    const voltages = this.p(atMicroseconds);
    const scans = new Map<string, DisplayScan>();
    const sevenSegmentBrightness = new Map<string, Readonly<Record<string, number>>>();
    for (const [id, branches] of this.displays) {
      const values: Record<string, number> = {};
      const waves = new Map<string, ElectronicsLedTemporalSample[]>();
      for (const [segment, history] of branches) {
        if (history.completeSince > atMicroseconds) return null;
        const prefix = this.n(history.samples, atMicroseconds);
        if (!prefix.length) return null;
        waves.set(segment, prefix);
      }
      if (atMicroseconds < (this.displayFailures.get(id) ?? Number.POSITIVE_INFINITY)) {
        const scan = measuredDisplayScan(waves, atMicroseconds, FAST_PHASE_MICROSECONDS);
        if (scan) scans.set(id, scan);
        for (const [segment, prefix] of waves) {
          values[segment] =
            scan?.latest.values[segment] ??
            fastCycleBrightness(prefix, atMicroseconds) ??
            prefix.at(-1)!.brightness;
        }
      } else {
        for (const segment of waves.keys()) values[segment] = 0;
      }
      sevenSegmentBrightness.set(id, values);
    }
    alignDisplayScans(scans, sevenSegmentBrightness);
    if (brightness.size !== this.b.size || voltages.size !== this.c.size) return null;
    return {
      atMicroseconds,
      brightness,
      ...(sevenSegmentBrightness.size ? { sevenSegmentBrightness } : {}),
      arduinoLStates: new Map(
        [...voltages].map(([id, voltage]) => [id, voltage >= ARDUINO_INDICATOR_ON_VOLTS]),
      ),
    };
  }

  private p(time: number): ReadonlyMap<string, number> {
    const voltages = new Map<string, number>();
    for (const [id, { samples, completeSince }] of this.c) {
      if (completeSince > time) continue;
      const last = this.n(samples, time).at(-1);
      if (last) voltages.set(id, last.voltage);
    }
    return voltages;
  }

  private q(time: number, allowAveraging: boolean): ReadonlyMap<string, number> | null {
    const brightness = new Map<string, number>();
    for (const [id, { samples, completeSince }] of this.b) {
      if (completeSince > time) continue;
      const prefix = this.n(samples, time);
      const last = prefix.at(-1);
      if (!last) continue;
      const average = fastCycleBrightness(prefix, time);
      if (average !== undefined && !allowAveraging) return null;
      brightness.set(id, average ?? last.brightness);
    }
    return brightness;
  }
}
