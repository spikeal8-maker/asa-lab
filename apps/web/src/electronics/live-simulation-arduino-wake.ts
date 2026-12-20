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
