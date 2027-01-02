import type { SimulationClockDelivery } from './simulation-worker-protocol';
import {
  acknowledgedArduinoWake,
  type ArduinoWake,
  type ArduinoWakeSnapshot,
} from './live-simulation-arduino-wake';
import { LED_PRESENTATION_PHASE_LIMIT_MICROSECONDS } from './led-temporal-presentation';

const RUNTIME_INPUT_OBSERVATION_WINDOW_MICROSECONDS = 100_000;
// Limit complete observations to 25 ms of model time even during catch-up.
// A 100 ms observation grid aliases a 50 ms HIGH / 50 ms LOW sketch.
export const COMPLETE_OBSERVATION_WINDOW_MICROSECONDS = LED_PRESENTATION_PHASE_LIMIT_MICROSECONDS;

export function boundedInputObservationHorizon(
  eventAtMicroseconds: number,
  ceilingMicroseconds: number,
): number {
  return Math.max(
    eventAtMicroseconds,
    Math.min(
      ceilingMicroseconds,
      eventAtMicroseconds + RUNTIME_INPUT_OBSERVATION_WINDOW_MICROSECONDS,
    ),
  );
}

interface EchoClock {
  readonly runtime?: {
    readonly echoStartMicroseconds?: number;
    readonly echoEndMicroseconds?: number;
    readonly echoReleaseMicroseconds?: number;
    readonly echoDecisionMicroseconds?: number;
  };
}

// A timer can lend this request its remaining sleep, never the next one.
// A pulse timeout is not a sleep guarantee: a pin edge can unblock it early.
function waitingWindow(
  snapshot: ArduinoWakeSnapshot & { hcSr04?: EchoClock[]; pingUltrasonic?: EchoClock[] },
  committed: number,
  activeWindow: number,
  previousWait: number | undefined,
): number | undefined {
  if (!snapshot.boards?.length) return;
  let window = COMPLETE_OBSERVATION_WINDOW_MICROSECONDS;
  let pulse = false;
  for (const { runtime } of snapshot.boards) {
    if (!runtime) return;
    const serial = runtime.serial as { wait?: unknown } | undefined;
    const gap = Math.round((runtime.resumeAtMs ?? 0) * 1000) - committed;
    if (!Number.isSafeInteger(gap) || gap <= 1 || serial?.wait) return;
    window = Math.min(window, gap);
    pulse ||= Boolean(runtime.pulseWait || runtime.ultrasonicAdapter);
  }
  if (!pulse) return window;
  // During a scheduled echo, grow the probe separately from the cost of
  // the active loop. Respect the earliest edge and never trust a sensor
  // beyond one physics quantum: another GPIO may wake first.
  let edge = Number.POSITIVE_INFINITY;
  for (const { runtime } of [...(snapshot.hcSr04 ?? []), ...(snapshot.pingUltrasonic ?? [])]) {
    for (const at of [
      runtime?.echoStartMicroseconds,
      runtime?.echoEndMicroseconds,
      runtime?.echoReleaseMicroseconds,
      runtime?.echoDecisionMicroseconds,
    ])
      if (at !== undefined && Number.isSafeInteger(at) && at > committed)
        edge = Math.min(edge, at - committed);
  }
  const probe = Number.isFinite(edge)
    ? Math.max(activeWindow, previousWait ?? 0) * 2
    : activeWindow;
  return Math.min(window, edge, 1_000, probe);
}

/** Per-generation presentation policy. Neither the observation window nor the
 * wall clock can change simulation state or advance past an engine deadline. */
export class LiveObservation {
  observationWindowMicroseconds = COMPLETE_OBSERVATION_WINDOW_MICROSECONDS;
  private adaptiveWindowMicroseconds = COMPLETE_OBSERVATION_WINDOW_MICROSECONDS;
  private waitWindowMicroseconds: number | undefined;
  get dispatchWindowMicroseconds() {
    return Math.min(
      this.observationWindowMicroseconds,
      this.waitWindowMicroseconds ?? this.adaptiveWindowMicroseconds,
    );
  }
  private readonly serialPrograms = new Map<
    string,
    { fingerprint: string | undefined; revision: number }
  >();

  start(clock?: () => number) {
    // A long timer-only request says nothing about the cost of the busy loop
    // it wakes up. Retain the previous estimate until that loop runs again.
    const measure =
      (this.waitWindowMicroseconds ?? 0) > this.adaptiveWindowMicroseconds ? undefined : clock;
    const sentAt = measure?.();

    if (!measure || sentAt === undefined) return;
    return (progress: number) => {
      const elapsedMs = measure() - sentAt;
      // A busy sketch can take seconds per model millisecond. Aim for 100 ms
      // between chances to deliver Serial/sensor input. Recover gradually on
      // cheap replies. Never advance the clock or drop outstanding demand.
      if (elapsedMs > 0)
        this.adaptiveWindowMicroseconds = Math.min(
          COMPLETE_OBSERVATION_WINDOW_MICROSECONDS,
          this.adaptiveWindowMicroseconds * 2,
          Math.max(32, Math.floor((progress * 100) / elapsedMs)),
        );
    };
  }

  accept(
    advance: SimulationClockDelivery,
    projectSessionId: string | null,
    generationId: number,
    balancedWakeDeadline: number | null,
    adaptive: boolean,
  ) {
    // UI-only identity from the accepted MCU state: source text or TX contents
    // cannot distinguish a reset with identical output from a retained stream.
    const fingerprints = new Map<string, string>();
    let wake: ArduinoWake | null = null;
    const previousWait = this.waitWindowMicroseconds;
    this.waitWindowMicroseconds = undefined;
    try {
      const snapshot = JSON.parse(
        advance.state.continuation?.serializedState ?? '{}',
      ) as ArduinoWakeSnapshot;
      for (const board of snapshot.boards ?? [])
        if (typeof board.runtime?.programFingerprint === 'string')
          fingerprints.set(board.componentId, board.runtime.programFingerprint);
      if (adaptive && advance.executionStatus === 'ready')
        this.waitWindowMicroseconds = waitingWindow(
          snapshot,
          advance.committedHorizonMicroseconds,
          this.adaptiveWindowMicroseconds,
          previousWait,
        );
      wake = acknowledgedArduinoWake(advance, snapshot, balancedWakeDeadline);
    } catch {
      // An absent/invalid optional continuation supplies no program identity or wake.
      fingerprints.clear();
    }
    const serial = advance.serial.map((entry) => {
      const fingerprint = fingerprints.get(entry.componentId);
      const previous = this.serialPrograms.get(entry.componentId);
      const revision = (previous?.revision ?? 0) + (previous?.fingerprint !== fingerprint ? 1 : 0);
      this.serialPrograms.set(entry.componentId, { fingerprint, revision });
      return {
        ...entry,
        streamGeneration: `${projectSessionId}:${generationId}:${revision}`,
      };
    });

    return { wake, serial };
  }
}
