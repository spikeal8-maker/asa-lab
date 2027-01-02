import type { SchematicComponent } from './document.js';
import { solveLinear } from './linear-system.js';
import {
  resolveBrushedMotorProfileSelection,
  type BrushedMotorAssemblyProfile,
} from './models/motor-assembly-registry.js';
import {
  advanceBrushedMotorTransientState,
  brushedMotorCompanion,
  brushedMotorTransientStateIsCompatible,
  motorStampNeedsUpdate,
  type BrushedMotorStepInput,
  type BrushedMotorTransientStateEntry,
} from './models/brushed-motor-transient-model.js';
import type { L298nIterationState } from './models/l298n-dc-model.js';
import { GMIN } from './numerical-shunt-power.js';

export function brushedMotorProfile(
  component: SchematicComponent,
): BrushedMotorAssemblyProfile | null {
  const selection = resolveBrushedMotorProfileSelection(component);
  return selection.ok ? selection.profile : null;
}

export function brushedMotorStepInput(
  component: SchematicComponent,
  voltageVolt: number,
  stepSeconds: number,
): BrushedMotorStepInput {
  return {
    voltageVolt,
    stepSeconds,
    outputLoadTorqueNewtonMeter: Number(
      component.stateProperties?.['outputLoadTorqueNewtonMeter'] ?? 0,
    ),
    shaftLocked: component.stateProperties?.['shaftLocked'] === true,
    ambientTemperatureCelsius: Number(
      component.stateProperties?.['ambientTemperatureCelsius'] ?? 25,
    ),
  };
}

export interface MotorCheckpointPair {
  readonly component: SchematicComponent;
  readonly profile: BrushedMotorAssemblyProfile;
  /** MNA variable indices in positive and negative terminal order. */
  readonly a: number;
  readonly b: number;
}

export interface MotorCheckpointFrame {
  readonly matrix: number[][];
  readonly rhs: number[];
  readonly solution: number[];
  readonly motors: BrushedMotorTransientStateEntry[];
  /** Unrounded electrical observations. Motor integration uses the reported voltage. */
  readonly currents: number[];
  readonly voltages: number[];
}

export type MotorCheckpoint = (
  previous: readonly BrushedMotorTransientStateEntry[],
  stepSeconds: number,
) => MotorCheckpointFrame | undefined;

interface MotorCheckpointSeed {
  readonly matrix: readonly (readonly number[])[];
  readonly rhs: readonly number[];
  readonly solution: readonly number[];
  readonly pairs: readonly MotorCheckpointPair[];
  readonly armResistanceOhm: number;
  readonly bridge: L298nIterationState;
  readonly input: (
    component: SchematicComponent,
    voltage: number,
    seconds: number,
  ) => BrushedMotorStepInput;
  readonly roundVoltage: (value: number) => number;
}

// In both directions because the controlled regulator's matrix is asymmetric.
// A disconnected row cannot pivot into this block. Keep the original variable
// order so solveLinear applies exactly the same operations on the retained rows.
function coupledRows(matrix: MotorCheckpointSeed['matrix'], terminals: Set<number>) {
  const rows = [...terminals];
  const seen = new Set(rows);
  for (const i of rows) {
    for (let j = 0; j < matrix.length; j++) {
      if (!seen.has(j) && (matrix[i]![j] !== 0 || matrix[j]![i] !== 0)) {
        seen.add(j);
        rows.push(j);
      }
    }
  }
  return rows.sort((a, b) => a - b);
}

// The same winding stamp is used in the compact solve and full verification.
function stampWinding(matrix: number[][], a: number, b: number, g: number, arm: number) {
  matrix[a] = matrix[a]!.slice();
  matrix[b] = matrix[b]!.slice();
  matrix[a]![a] = matrix[b]![b] = GMIN + g + arm;
  matrix[a]![b] = matrix[b]![a] = 0 - g;
}

/**
 * Private, constant-topology candidate. The owner proves that each output
 * connects just one winding to one enabled arm and that other stamps are
 * unchanged. It must still check the new bridge iteration, power and KCL
 * before committing. A rejected candidate never advances the previous state.
 */
export function createMotorCheckpoint(seed: MotorCheckpointSeed): MotorCheckpoint | undefined {
  const { bridge, armResistanceOhm, input, roundVoltage } = seed;
  const arm = 1 / armResistanceOhm;
  const size = seed.rhs.length;
  if (
    !bridge.logicPowered ||
    !bridge.motorPowered ||
    !bridge.inputKnown ||
    bridge.supplyCollapsed ||
    bridge.regulatorConflict ||
    bridge.voltageOutOfRange ||
    bridge.flybackMask !== 0 ||
    bridge.regulatorMode !== 'regulated' ||
    [bridge.channelA, bridge.channelB].some((c) => !c.firstRail || !c.secondRail) ||
    !Number.isFinite(arm) ||
    arm <= 0 ||
    seed.pairs.length !== 2 ||
    seed.matrix.length !== size ||
    seed.solution.length !== size ||
    !seed.rhs.every(Number.isFinite) ||
    !seed.solution.every(Number.isFinite) ||
    !seed.matrix.every((row) => row.length === size && row.every(Number.isFinite))
  )
    return undefined;
  const pairs = seed.pairs.map((pair) => ({ ...pair }));
  const terminals = new Set(pairs.flatMap(({ a, b }) => [a, b]));
  if (
    terminals.size !== 4 ||
    pairs[0]!.component.id === pairs[1]!.component.id ||
    [...terminals].some((i) => !Number.isInteger(i) || i < 0 || i >= size)
  )
    return undefined;
  for (const { a, b } of pairs) {
    const conductance = -seed.matrix[a]![b]!;
    if (
      conductance < 0 ||
      seed.matrix[b]![a] !== -conductance ||
      seed.matrix[a]![a] !== GMIN + conductance + arm ||
      seed.matrix[b]![b] !== GMIN + conductance + arm ||
      seed.rhs[a] !== -seed.rhs[b]!
    )
      return undefined;
  }

  const rows = coupledRows(seed.matrix, terminals);
  const matrix = seed.matrix.map((row) => row.slice());
  // The four winding rows are always copied by stampWinding before a
  // frame escapes. Keep those private templates as packed numeric arrays.
  for (let i = 0; i < matrix.length; i++) if (!terminals.has(i)) Object.freeze(matrix[i]!);
  const rhs = seed.rhs.slice();
  const solution = seed.solution.slice();
  const block = rows.map((i) => rows.map((j) => matrix[i]![j]!));
  const indices = pairs.map(({ a, b }) => [rows.indexOf(a), rows.indexOf(b)] as const);

  return (previous, seconds) => {
    if (previous.length !== pairs.length || !Number.isFinite(seconds) || seconds < 0) return;
    const updated = matrix.slice();
    const right = rhs.slice();
    const reduced = block.slice();
    const inputs: BrushedMotorStepInput[] = [];
    for (let i = 0; i < pairs.length; i++) {
      const { component, profile, a, b } = pairs[i]!;
      const prior = previous[i]!;
      if (
        !prior ||
        prior.failureMode !== 'none' ||
        !brushedMotorTransientStateIsCompatible(prior, component.id, profile)
      )
        return;
      const request = input(component, 0, seconds);
      const load = request.outputLoadTorqueNewtonMeter ?? 0;
      if (
        !Number.isFinite(load) ||
        load < 0 ||
        !Number.isFinite(request.ambientTemperatureCelsius ?? 25)
      )
        return;
      inputs.push(request);
      // A zero-time observation holds winding current fixed without an Euler step.
      const stamp = seconds === 0 ? undefined : brushedMotorCompanion(profile, prior, request);
      const g = stamp?.conductanceSiemens ?? 0;
      const offset = stamp?.historyCurrentAmp ?? -prior.currentAmp;
      if (!Number.isFinite(g) || g < 0 || !Number.isFinite(offset)) return;
      const [x, y] = indices[i]!;
      // Same summation order as the full MNA stamp, even when seeded by a hold.
      stampWinding(updated, a, b, g, arm);
      stampWinding(reduced, x, y, g, arm);
      right[a] = 0 + offset;
      right[b] = 0 - offset;
    }
    const values = solveLinear(
      reduced,
      rows.map((i) => right[i]!),
    );
    if (!values || !values.every(Number.isFinite)) return;
    const full = solution.slice();
    for (let i = 0; i < rows.length; i++) full[rows[i]!] = values[i]!;
    const motors: BrushedMotorTransientStateEntry[] = [];
    const currents: number[] = [];
    const voltages: number[] = [];
    for (let i = 0; i < pairs.length; i++) {
      const { a, b, profile } = pairs[i]!;
      const prior = previous[i]!;
      const voltage = full[a]! - full[b]!;
      const request = inputs[i]!;
      if (
        !Number.isFinite(voltage) ||
        (seconds > 0 && motorStampNeedsUpdate(profile, prior, request, voltage))
      )
        return;
      const current = seconds === 0 ? prior.currentAmp : -updated[a]![b]! * voltage - right[a]!;
      const reportedVoltage = roundVoltage(voltage);
      if (!Number.isFinite(current) || !Number.isFinite(reportedVoltage)) return;
      const next =
        seconds === 0
          ? prior
          : advanceBrushedMotorTransientState(profile, prior, {
              ...request,
              voltageVolt: reportedVoltage,
            }).state;
      if (
        next.failureMode !== 'none' ||
        !brushedMotorTransientStateIsCompatible(next, prior.componentId, profile)
      )
        return;
      motors.push(next);
      currents.push(current);
      voltages.push(voltage);
    }
    return { matrix: updated, rhs: right, solution: full, motors, currents, voltages };
  };
}
