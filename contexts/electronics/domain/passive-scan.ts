import type { ArduinoRuntimeSnapshot } from './arduino-model.js';
import type { ComponentResult, SolveResult, prepareCircuitSolve } from './solver.js';
import type {
  CapacitorTransientState,
  ThermalTransientStateEntry,
} from './models/capacitor-transient-model.js';
import {
  advanceThermalState,
  thermalProfileFor,
  thermalProfileKey,
} from './models/thermal-transient-model.js';

export function scanPointKey(
  snapshot: ArduinoRuntimeSnapshot,
  regions: Readonly<Record<string, 'cutoff' | 'active' | 'saturation'>> | undefined,
): string | undefined {
  if (snapshot.diagnostics.length || snapshot.tones.size || snapshot.state.servo) return undefined;
  return JSON.stringify([[...snapshot.pinModes], [...snapshot.outputs], regions]);
}

/**
 * A private passive scan can read the already checked voltages and light output
 * between instructions. Only a held, stable operating point may advance heat.
 * The public endpoint and any change of state go through the full solver.
 */
export function createPassiveScanReader(maxStepMs: number) {
  const columns = new WeakMap<SolveResult, readonly ArduinoThermalColumn[]>();
  return (
    prepared: ReturnType<ReturnType<typeof prepareCircuitSolve>>,
    held: ReadonlyMap<string, ArduinoRuntimeSnapshot>,
    checked: WeakMap<SolveResult['nodes'], unknown>,
    previous: CapacitorTransientState,
    timeMs: number,
  ) => {
    const step = timeMs - previous.simulationTimeMs;
    if (
      !prepared?.scanPoints ||
      held.size !== 1 ||
      !Number.isFinite(step) ||
      step < 0 ||
      step > maxStepMs ||
      !previous.bjtRegions ||
      previous.thermal.length !== prepared.orderedThermalComponents.length ||
      previous.thermal.some((entry) => entry.failureMode !== 'none')
    )
      return undefined;
    const regions = Object.fromEntries(
      previous.bjtRegions.map((bjt) => [bjt.componentId, bjt.region]),
    );
    const key = scanPointKey(held.values().next().value!, regions);
    const point = key && prepared.scanPoints.get(key);
    if (!point || !checked.has(point.nodes)) return undefined;
    let layout = columns.get(point);
    if (!layout) {
      for (const c of point.components) {
        const region = c.operatingRegion;
        if (
          (region === 'active' || region === 'cutoff' || region === 'saturation') &&
          regions[c.componentId] !== region
        )
          return undefined;
      }
      layout = compileThermalColumns(point.components, prepared);
      if (!layout) return undefined;
      columns.set(point, layout);
    }
    if (step === 0) return { components: point.components, state: previous };
    const thermal: ThermalTransientStateEntry[] = [];
    for (const [i, column] of layout.entries()) {
      const before = previous.thermal[i]!;
      if (before.componentId !== column.componentId || before.profileKey !== column.profileKey)
        return undefined;
      const result = advanceThermalState(
        column.profile,
        column.observation,
        before.temperatureCelsius,
        before.accumulatedDamage,
        step / 1000,
      );
      if (
        result.failed ||
        !Number.isFinite(result.temperatureCelsius) ||
        !Number.isFinite(result.accumulatedDamage) ||
        !Number.isFinite(result.loadRatio)
      )
        return undefined;
      thermal.push(nextThermalEntry(before, result));
    }
    return {
      components: point.components,
      state: { ...previous, simulationTimeMs: timeMs, thermal },
    };
  };
}

export interface ArduinoThermalColumn {
  readonly componentId: string;
  readonly profile: NonNullable<ReturnType<typeof thermalProfileFor>>;
  readonly profileKey: string;
  readonly observation: ComponentResult;
}

export function compileThermalColumns(
  components: readonly ComponentResult[],
  preparation: NonNullable<ReturnType<ReturnType<typeof prepareCircuitSolve>>>,
): readonly ArduinoThermalColumn[] | undefined {
  const byId = new Map(components.map((component) => [component.componentId, component]));
  const thermal: ArduinoThermalColumn[] = [];
  for (const component of preparation.orderedThermalComponents) {
    const profile = thermalProfileFor(component);
    const observation = byId.get(component.id);
    if (!profile || !observation) return undefined;
    thermal.push({
      componentId: component.id,
      profile,
      profileKey: thermalProfileKey(component, profile),
      observation,
    });
  }
  return thermal;
}

export function nextThermalEntry(
  previous: ThermalTransientStateEntry,
  observation: Pick<
    ReturnType<typeof advanceThermalState>,
    'temperatureCelsius' | 'loadRatio' | 'accumulatedDamage' | 'failed'
  >,
): ThermalTransientStateEntry {
  return {
    ...previous,
    temperatureCelsius: observation.temperatureCelsius,
    loadRatio: observation.loadRatio,
    accumulatedDamage: observation.failed
      ? Math.max(1, observation.accumulatedDamage)
      : observation.accumulatedDamage,
    failureMode: observation.failed ? 'open' : 'none',
  };
}
