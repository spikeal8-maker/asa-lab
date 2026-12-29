import type { SimulationTimedAdvancePayload } from './simulation-worker-protocol';

export interface ArduinoWakeSnapshot {
  readonly reachedMicroseconds?: number;
  readonly inputs?: readonly unknown[];
  readonly nextInputIndex?: number;
  readonly thermalEpochs?: readonly { readonly loadRatio: number }[];
  readonly boards?: readonly {
    readonly componentId: string;
    readonly runtime?: {
      readonly programFingerprint?: string;
      readonly resumeAtMs?: number;
      readonly tones?: Readonly<Record<string, unknown>>;
      readonly outputVoltages?: Readonly<Record<string, number>>;
      readonly faults?: readonly unknown[];
      readonly serial?: unknown;
      readonly servo?: unknown;
      readonly pulseWait?: unknown;
      readonly ultrasonicAdapter?: unknown;
    };
  }[];
}

export interface ArduinoWake {
  readonly dueMicroseconds: number;
  readonly coalesceIdlePolls: boolean;
}

// Only defer the last ordinary poll before a known wake, within one host tick.
const ARDUINO_WAKE_RESERVATION_MICROSECONDS = 10_000;

/** Pure deadline calculation. The controller retains timer and generation ownership. */
export function planArduinoWake({
  wake,
  committed,
  horizon,
  window,
  coalesceIdlePolls,
  balanced,
  proactive,
  canPrepare,
}: {
  wake: ArduinoWake;
  committed: number;
  horizon: number;
  window: number;
  coalesceIdlePolls: boolean;
  balanced: boolean;
  proactive: boolean;
  canPrepare: boolean;
}) {
  const gap = wake.dueMicroseconds - committed;
  // Reserve the physical wake, with just enough earlier refreshes to stay
  // within the normal observation window. Retain that plan for its last span.
  const due = balanced
    ? committed + Math.ceil(gap / Math.ceil(gap / window))
    : coalesceIdlePolls
      ? Math.min(wake.dueMicroseconds, committed + window)
      : wake.dueMicroseconds;
  // A delayed receipt can leave too little of the next poll for the Worker
  // to prepare the edge. Allow up to one poll of measured lag for private
  // preparation. The timer and admission still use the actual MCU deadline.
  const preparationLead = canPrepare
    ? Math.min(ARDUINO_WAKE_RESERVATION_MICROSECONDS, Math.max(0, horizon - committed))
    : 0;
  // A real reply can arrive early in a short, confirmed delay. Reserving
  // that wake now lets the Worker prepare while the browser paints. Polls
  // with no measured progress and executors without preparation keep the
  // smaller reservation. Never defer past one complete observation window.
  if (
    (proactive &&
      !balanced &&
      (!coalesceIdlePolls ||
        (preparationLead === 0 && due - horizon > ARDUINO_WAKE_RESERVATION_MICROSECONDS))) ||
    horizon >= due ||
    due > committed + window ||
    (!coalesceIdlePolls && due - horizon > ARDUINO_WAKE_RESERVATION_MICROSECONDS)
  )
    return null;
  return { due, preparationLead };
}

export function acknowledgedArduinoWake(
  advance: SimulationTimedAdvancePayload,
  snapshot: ArduinoWakeSnapshot,
  balancedWakeDeadline: number | null,
): ArduinoWake | null {
  const committed = advance.committedHorizonMicroseconds;
  // This engine profile admits one Uno and only axial resistors/red LEDs. Other
  // topologies can have independent deadlines not represented by the MCU wake.
  if (
    advance.executionStatus !== 'ready' ||
    !advance.result?.solved ||
    !advance.result.quality?.passed ||
    advance.state.continuation?.clockProfileId !== 'electrothermal-events-v2' ||
    advance.ledTemporal?.toMicroseconds !== committed ||
    snapshot.reachedMicroseconds !== committed ||
    snapshot.inputs?.length !== snapshot.nextInputIndex ||
    !snapshot.inputs ||
    snapshot.boards?.length !== 1 ||
    !snapshot.thermalEpochs?.every((epoch) => epoch.loadRatio >= 0 && epoch.loadRatio <= 1)
  )
    return null;
  // A current load at or below rating cannot increase damage or reach failure
  // temperature under either passive profile before a new output/input event.
  const runtime = snapshot.boards[0]?.runtime;
  if (
    typeof runtime?.resumeAtMs !== 'number' ||
    !runtime.tones ||
    Object.keys(runtime.tones).length !== 0 ||
    runtime.servo ||
    runtime.pulseWait ||
    runtime.ultrasonicAdapter
  )
    return null;
  const due = Math.round(runtime.resumeAtMs * 1000);
  // Only an already balanced sleep can reserve its remaining short tail.
  const shortTail = due - committed <= 5_000;
  if (!Number.isSafeInteger(due) || due <= committed || (shortTail && due !== balancedWakeDeadline))
    return null;
  const coalesceIdlePolls =
    snapshot.inputs.length === 0 &&
    advance.diagnostics.length === 0 &&
    advance.ledTemporal.components.every((channel) => !channel.truncated) &&
    (advance.ledTemporal.arduinoIndicators ?? []).every((channel) => !channel.truncated) &&
    runtime.faults?.length === 0 &&
    !runtime.serial &&
    runtime.outputVoltages !== undefined &&
    Object.values(runtime.outputVoltages).every((voltage) => voltage === 0 || voltage === 5);
  if (shortTail && !coalesceIdlePolls) return null;
  return { dueMicroseconds: due, coalesceIdlePolls };
}

/** A zero observation starts the host clock. Only a read from that same clock
 * may admit the first positive slice, even if a callback reanchors it. */
export function requestInitialArduinoTime({
  offset,
  current,
  read,
  request,
  schedule,
  reserve,
}: {
  offset: number;
  current: () => boolean;
  read: () => number | null;
  request: (elapsed: number) => void;
  schedule: ((due: number, dispatch: () => void) => (() => void) | null) | undefined;
  reserve: (cancel: () => void) => () => void;
}) {
  const pull = () => {
    if (!current()) return false;
    const host = read();
    if (!current() || host === null || !Number.isSafeInteger(host) || host < offset) return false;
    if (host === offset) return true;
    request(host - offset);
    return false;
  };
  if (!pull()) return;
  queueMicrotask(() => {
    // Two reads can fall in the same clock tick. Give the editor one wake
    // at the first slice limit. A third zero must not rearm the timer.
    if (!pull() || !schedule) return;
    const due = offset + 1000;
    if (!Number.isSafeInteger(due)) return;
    let fired = false;
    let release: (() => void) | undefined;
    const cancel = schedule(due, () => {
      fired = true;
      if (!release) return;
      release();
      release = undefined;
      pull();
    });
    if (!cancel) return;
    if (fired || !current()) return cancel();
    release = reserve(() => {
      release = undefined;
      cancel();
    });
  });
}
