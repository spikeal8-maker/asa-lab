import type {
  ElectronicsArduinoIndicatorSample,
  ElectronicsArduinoIndicatorTemporal,
  ElectronicsLedTemporalComponent,
  ElectronicsLedTemporalSample,
} from '@asa-lab/electronics/engine';

// Optical averaging is separate from the complete-observation producer cadence.
// A 20 ms held phase is visible at 60 Hz; genuinely sub-frame cycles retain
// their integrated brightness from actual complete electrical history.
export const FAST_PHASE_MICROSECONDS = 16_667;
export const ARDUINO_INDICATOR_ON_VOLTS = 2.5;

// A complete observation can be 25 ms apart. Two distinct phases must each fit
// the available cadence; the monitor's frame rate cannot restore omitted states.
export const LED_PRESENTATION_PHASE_LIMIT_MICROSECONDS = 25_000;
// Two complete cycles plus the current phase, including near the cadence limit.
export const HISTORY_MICROSECONDS = 5 * LED_PRESENTATION_PHASE_LIMIT_MICROSECONDS;
export const MAX_HISTORY_SAMPLES = 513;

export function validArduinoIndicator(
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

export function validComponent(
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

export type HeldPresentationSample =
  ElectronicsLedTemporalSample | ElectronicsArduinoIndicatorSample;

export interface HeldHistory<T extends HeldPresentationSample> {
  readonly samples: readonly T[];
  readonly completeSince: number;
}

export function heldValue(sample: HeldPresentationSample): number {
  return 'voltage' in sample ? sample.voltage : sample.brightness;
}

export function sameHeldState(left: HeldPresentationSample, right: HeldPresentationSample) {
  return (
    heldValue(left) === heldValue(right) &&
    ('current' in left ? left.current : undefined) ===
      ('current' in right ? right.current : undefined)
  );
}

export function retainHistory<T extends HeldPresentationSample>(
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

// Intersect the actual held intervals for the complete LED and Uno vector.
// A truncated interval or rapid change cannot qualify a short pulse for a hold.
export function sharedHeldInterval(
  histories: readonly HeldHistory<HeldPresentationSample>[],
  cursor: number,
  target: number,
  elapsed: number,
): { from: number; to: number } | null {
  let from = 0;
  let to = target;
  for (const history of histories) {
    const { samples } = history;
    let index = samples.length - 1;
    while (index >= 0 && samples[index]!.atMicroseconds > cursor) index--;
    if (index < 0) return null;
    const held = samples[index]!;
    let first = index;
    while (first > 0 && sameHeldState(samples[first - 1]!, held)) first--;
    from = Math.max(from, history.completeSince, samples[first]!.atMicroseconds);
    for (let next = index + 1; next < samples.length; next++) {
      const sample = samples[next]!;
      if (sample.atMicroseconds > target + FAST_PHASE_MICROSECONDS) break;
      if (sameHeldState(samples[next - 1]!, sample)) continue;
      // The successor may end before the next paint. Offer it now if so.
      if (sample.atMicroseconds > target) return null;
      to = Math.min(to, sample.atMicroseconds);
    }
    if (to - from < 2 * FAST_PHASE_MICROSECONDS || elapsed >= to - from) return null;
  }
  return { from, to };
}

function opticalLevel(sample: HeldPresentationSample): number {
  return 'voltage' in sample
    ? Number(sample.voltage >= ARDUINO_INDICATOR_ON_VOLTS)
    : Math.round(sample.brightness);
}

// Both external LEDs and the board indicator can be the only output
// that changed twice between two display opportunities.
export function earliestHeldChange(
  samples: readonly HeldPresentationSample[],
  shown: number,
  cursor: number,
  target: number,
  earliest: number,
): number {
  let phase = samples[0]!;
  let level = opticalLevel(phase);
  for (const sample of samples) {
    if (sample.atMicroseconds > target) break;
    const next = opticalLevel(sample);
    if (next > 0 === level > 0) continue;
    const start = phase.atMicroseconds;
    if (
      start > cursor &&
      start < earliest &&
      sample.atMicroseconds - start >= FAST_PHASE_MICROSECONDS &&
      level !== shown
    )
      return start;
    phase = sample;
    level = next;
  }
  return earliest;
}

export function holdsVisibleValue(
  { samples, completeSince }: HeldHistory<HeldPresentationSample>,
  start: number,
  end: number,
): boolean {
  if (completeSince > start || samples.at(-1)!.atMicroseconds < end) return false;
  let initial: number | undefined;
  for (const sample of samples) {
    if (sample.atMicroseconds >= end) break;
    const value = opticalLevel(sample);
    if (sample.atMicroseconds <= start) initial = value;
    else if (value !== initial) return false;
  }
  return initial !== undefined;
}

/** A between-frame commit still needs the upcoming refresh. Count the
 * previous reserved slot just once. Sparse callbacks cannot establish a
 * complete phase, and a cold start also needs a recently observed refresh. */
export function filledOpticalPhase({
  first,
  refreshes,
  duration,
  frame,
  sinceCommit,
  visible,
  sinceRefresh,
}: {
  first: boolean;
  refreshes: number;
  duration: number;
  frame: number;
  sinceCommit: number;
  visible: number;
  sinceRefresh: number;
}) {
  if (refreshes < 3 || refreshes * frame < duration) return false;
  // With at least half the interval still available, mounting can overlap
  // that half without shortening the visible level by another refresh.
  if (!first) return sinceCommit + frame >= duration;
  const interval = Math.min(frame, (visible - sinceRefresh) / (refreshes - 1));
  return (
    sinceRefresh >= 0 && sinceRefresh < interval / 2 && visible + frame + interval / 2 >= duration
  );
}

export function fastCycleBrightness(samples: readonly ElectronicsLedTemporalSample[], to: number) {
  const edges: number[] = [];
  for (let index = 1; index < samples.length; index++) {
    if (samples[index - 1]!.brightness > 0 !== samples[index]!.brightness > 0)
      edges.push(samples[index]!.atMicroseconds);
  }
  // Five alternating edges delimit two fully observed optical cycles. Nothing
  // about the programme, GPIO level or host timer supplies a missing edge.
  if (edges.length < 5) return undefined;
  const recent = edges.slice(-5);
  if (to - recent[4]! >= FAST_PHASE_MICROSECONDS) return undefined;
  for (let index = 1; index < recent.length; index++) {
    const phase = recent[index]! - recent[index - 1]!;
    if (phase <= 0 || phase >= FAST_PHASE_MICROSECONDS) return undefined;
  }
  const start = recent[0]!;
  const end = recent[4]!;
  let integral = 0;
  for (let index = 1; index < samples.length; index++) {
    const previous = samples[index - 1]!;
    const duration =
      Math.min(end, samples[index]!.atMicroseconds) - Math.max(start, previous.atMicroseconds);
    if (duration > 0) integral += previous.brightness * duration;
  }
  return integral / (end - start);
}

export interface OpticalPulse {
  edge: number;
  wall: number;
  high: boolean;
  visible: number;
  duration: number;
  skew: number;
  readonly rawSkew?: number;
  paintTail?: number;
  missedRefreshGap?: number;
  coveredAtRefresh?: boolean;
}

export function changesPolarityAt(
  current: OpticalPulse,
  indicator: HeldHistory<ElectronicsArduinoIndicatorSample>,
  to: number,
): boolean {
  return indicator.samples.some(
    (sample) =>
      sample.atMicroseconds === to && sample.voltage >= ARDUINO_INDICATOR_ON_VOLTS !== current.high,
  );
}

/** Correct only the first witnessed D13 phase and its first complete period.
 * Other outputs and later pulses must not inherit that startup latency. */
export function needsExposureSlot(
  start: OpticalPulse | null,
  current: OpticalPulse,
  indicator: HeldHistory<ElectronicsArduinoIndicatorSample>,
  to: number,
  paint: number,
) {
  if (
    start?.paintTail === undefined ||
    (start !== current &&
      (start.high === current.high || current.edge - start.edge < 4 * FAST_PHASE_MICROSECONDS)) ||
    current.wall - current.edge <= paint - to ||
    start.wall - start.edge - (paint - to) <= FAST_PHASE_MICROSECONDS
  )
    return false;
  return changesPolarityAt(current, indicator, to);
}

// For pulses just above one refresh, a delayed receipt can repeatedly
// give the extra frame to the same level. Compare actual display times
// with the solved edge times. Never count an out-of-RAF commit as visible
// before its reserved refresh.
export function sampleShortPulse(
  indicator: HeldHistory<ElectronicsArduinoIndicatorSample>,
  leds: Iterable<HeldHistory<ElectronicsLedTemporalSample>>,
  last: OpticalPulse | null,
  cursor: number,
  wall: number,
  phaseLimit: number,
): OpticalPulse | null {
  const { samples } = indicator;
  let i = samples.length - 1;
  while (i >= 0 && samples[i]!.atMicroseconds > cursor) i--;
  if (i < 0) return null;
  const high = samples[i]!.voltage >= ARDUINO_INDICATOR_ON_VOLTS;
  while (i > 0 && samples[i - 1]!.voltage >= ARDUINO_INDICATOR_ON_VOLTS === high) i--;
  const edge = samples[i]!.atMicroseconds;
  if (!i || edge <= indicator.completeSince) return null;
  const start = { edge, wall, high, skew: 0, visible: 0, duration: 0 };
  if (!last || last.high === high) return start;
  const duration = edge - last.edge;
  const visible = wall - last.wall;
  if (
    duration < FAST_PHASE_MICROSECONDS ||
    duration >= 2 * FAST_PHASE_MICROSECONDS ||
    visible <= 0 ||
    visible > 2 * phaseLimit ||
    !holdsVisibleValue(indicator, last.edge, edge)
  )
    return start;
  for (const history of leds)
    if (
      !holdsVisibleValue(history, last.edge, edge) ||
      (cursor > edge && !holdsVisibleValue(history, edge, cursor))
    )
      return start;
  const skew = last.skew + (last.high ? 1 : -1) * (visible - duration);
  return {
    edge,
    wall,
    high,
    visible,
    duration,
    rawSkew: skew,
    skew: Math.max(-2 * FAST_PHASE_MICROSECONDS, Math.min(2 * FAST_PHASE_MICROSECONDS, skew)),
  };
}

// A commit between frames and a synchronous one have different mount
// times. Compare both levels at the same verified post-render boundary.
export function confirmPulse(pulse: OpticalPulse, wall: number): void {
  if (pulse.paintTail !== undefined) return;
  const tail = wall - pulse.wall;
  if (!(tail >= 0 && tail < FAST_PHASE_MICROSECONDS)) return;
  pulse.paintTail = tail;
  pulse.wall = wall;
  if (!pulse.duration) return;
  pulse.visible += tail;
  // A paint can bring the provisional error back inside the two-frame cap.
  const skew = (pulse.rawSkew ?? pulse.skew) + (pulse.high ? -tail : tail);
  pulse.skew = Math.max(-2 * FAST_PHASE_MICROSECONDS, Math.min(2 * FAST_PHASE_MICROSECONDS, skew));
}

/** Measure the complete synchronous mount. HIGH and LOW can have different SVG costs. */
export class PulseLayout {
  last = 0;
  private high: number | null = null;
  private low: number | null = null;

  // Only a witnessed direct mount can price the next refresh of this polarity.
  private readonly paintCosts = new Map<boolean, number>();

  confirmPaint(pulse: OpticalPulse, wall: number, directRefresh: number | null): void {
    confirmPulse(pulse, wall);
    if (pulse.paintTail === undefined || directRefresh === null) return;
    const cost = wall - directRefresh;
    if (cost >= 0 && cost < FAST_PHASE_MICROSECONDS) this.paintCosts.set(pulse.high, cost);
    else this.paintCosts.delete(pulse.high);
  }

  // A commit can precede its visible SVG by most of a refresh. Price the
  // incoming level against the previous phase's witnessed exposure. Without
  // a matching edge and a measured paint, leave the regular slot rules intact.
  holdLongPhase(
    pulse: OpticalPulse,
    indicator: HeldHistory<ElectronicsArduinoIndicatorSample>,
    to: number,
    wall: number,
    lateBy: number,
  ): boolean | undefined {
    if (!changesPolarityAt(pulse, indicator, to)) return undefined;
    const cost = this.paintCosts.get(!pulse.high);
    if (cost === undefined) return undefined;
    const visible = wall + cost - pulse.wall;
    return (
      visible + FAST_PHASE_MICROSECONDS < to - pulse.edge && lateBy + cost < FAST_PHASE_MICROSECONDS
    );
  }

  estimate(high: boolean) {
    return (high ? this.high : this.low) ?? this.last;
  }

  record(pulse: OpticalPulse | null, cost: number, frame: number) {
    if (!pulse?.duration) this.high = this.low = null;
    // Never use a pending asset or a paused tab as a mount estimate.
    if (!pulse || !(cost >= 0 && cost < frame)) return;
    this.last = cost;
    const previous = pulse.high ? this.high : this.low;
    const estimate = previous === null ? cost : (previous + 2 * cost) / 3;
    if (pulse.high) this.high = estimate;
    else this.low = estimate;
  }
}

/** Defer at most one refresh, only when it fits inside the phase deadline. */
export function shouldHoldPulse({
  last,
  next,
  betweenFrames,
  elapsedAck,
  previousCost,
  cost,
  lateness,
  frame,
}: {
  last: OpticalPulse;
  next: OpticalPulse;
  betweenFrames: boolean;
  elapsedAck: boolean;
  previousCost: number;
  cost: number;
  lateness: number;
  frame: number;
}) {
  // An early offer can occupy the main thread through the next MCU wake.
  // Declining the offer does not consume the next refresh. That refresh
  // still checks the full measured mount cost before holding a phase.
  const short = Math.max(last.duration, next.duration) < 1.5 * frame;
  const early = betweenFrames && !elapsedAck && short && next.visible < frame / 2;
  // When each phase rounds to one refresh, the difference between
  // synchronous mount costs shortens one level and extends the other.
  // Account for both shifts, retaining half a frame of hysteresis.
  const loss = previousCost - cost;
  // A slow synchronous mount can leave the following refresh closer than
  // a frame. Share only the measured excess between the two refreshes,
  // bounded by both the saved work and the phase's remaining slack.
  const recovery =
    !betweenFrames && !elapsedAck && short
      ? Math.max(0, Math.min(loss, next.duration - frame, next.visible + previousCost - frame)) / 2
      : 0;
  const threshold =
    !betweenFrames && !elapsedAck && loss > 0 && short
      ? Math.max(frame / 2, frame - 2 * loss)
      : next.duration;
  const skew = (last.high ? next.skew : -next.skew) + cost;
  const phaseDeficit = next.duration - next.visible - cost;
  const cycleDeficit = phaseDeficit + last.duration - last.visible;
  // A refresh gap can compress a two-refresh level into a fraction of a
  // frame. Its lost exposure does not cancel against an earlier long level.
  // Wait for a measured mount and a complete cycle before spending a slot.
  const tail = last.paintTail;
  const closeToTwoFrames =
    tail !== undefined && Math.min(last.duration, next.duration) >= 1.5 * frame;
  // A solved edge can also be held on purpose. If switching now already
  // corrects an overlong level, do not compensate that slot a second time.
  const balancedNow =
    last.coveredAtRefresh &&
    (last.high ? last.skew : -last.skew) > frame / 2 &&
    Math.abs(skew) < frame / 2;
  const clipped =
    closeToTwoFrames &&
    !balancedNow &&
    last.missedRefreshGap !== undefined &&
    last.missedRefreshGap > frame + tail + cost &&
    last.visible >= last.duration &&
    last.visible < 2 * frame &&
    next.visible + cost < frame &&
    (betweenFrames || phaseDeficit > frame);
  // A missed solve can give one level an extra refresh and shorten
  // its opposite. Recover only a measured deficit, inside both the
  // current phase and the period, without borrowing the next deadline.
  const missedExposure =
    closeToTwoFrames &&
    !betweenFrames &&
    last.coveredAtRefresh === false &&
    (last.missedRefreshGap ?? 0) > frame &&
    last.visible > last.duration &&
    next.visible >= frame &&
    skew < -frame &&
    phaseDeficit > frame / 2 &&
    phaseDeficit < frame &&
    cycleDeficit >= 0 &&
    cycleDeficit < frame;
  // Declining an offer leaves the upcoming refresh available. On that
  // refresh, use the witnessed tail of the reserved slot and the next
  // mount estimate. Ordinary pulses keep their half-frame safety margin.
  const reserve =
    !betweenFrames && elapsedAck && next.visible < frame
      ? Math.max(cost, clipped ? tail : frame / 2)
      : cost;
  const balanceCycle =
    closeToTwoFrames &&
    phaseDeficit > frame / 2 &&
    cycleDeficit > frame / 2 &&
    // At an actual refresh, a phase and a full cycle already within one
    // refresh of their targets need no extra slot. Keep protecting clipped
    // phases and leave accumulated skew to the independent check below.
    (betweenFrames || clipped || phaseDeficit > frame || cycleDeficit > frame) &&
    (last.visible < last.duration || skew < -frame / 2 || clipped);
  return (
    next.visible > 0 &&
    next.visible + cost < next.duration &&
    next.visible + last.visible <= next.duration + last.duration &&
    lateness + (early || (clipped && betweenFrames) ? 0 : reserve) < frame + recovery &&
    (skew < -threshold || balanceCycle || missedExposure)
  );
}
