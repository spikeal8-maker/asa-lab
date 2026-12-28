import { ARDUINO_GROUND_TERMINALS, type ArduinoRuntimeSnapshot } from './arduino-model.js';
import type { SchematicComponent, Terminal } from './document.js';
import type { ComponentResult, SolveResult, prepareCircuitSolve } from './solver.js';
import type {
  CapacitorTransientState,
  ThermalTransientStateEntry,
} from './models/capacitor-transient-model.js';
import {
  type advanceThermalState,
  prepareThermalAdvance,
  thermalProfileFor,
  thermalProfileKey,
} from './models/thermal-transient-model.js';

interface Preparation {
  readonly observationRouting: {
    readonly components: readonly {
      readonly component: SchematicComponent;
      readonly nodes: readonly (number | undefined)[];
    }[];
  };
  readonly terminalNodes: ReadonlyMap<string, ReadonlyMap<Terminal, number | undefined>>;
}
type Rows = readonly ComponentResult[];
type Runtime = ArduinoRuntimeSnapshot['state'];
type Check = (components: Rows, runtime: Runtime) => boolean;

// In a passive scan each MCU output is an independent Thevenin branch to
// ground. Removing that reference exposes independent blocks of the matrix.
// Only a purely resistive input block can be varied independently: a path to
// a junction or a display, even through a resistor or board trace, rejects it.
function isolateControls(prepared: Preparation) {
  const parts = prepared.observationRouting.components;
  const board = parts.find(({ component }) => component.componentTypeId === 'arduino-uno');
  if (!board) return;
  const pins = prepared.terminalNodes.get(board.component.id)!;
  const ground = ARDUINO_GROUND_TERMINALS.map((t) => pins.get(t)).find((n) => n !== undefined);
  if (ground === undefined) return;
  const controls = new Set<string>();
  const nodes = new Set<number>();
  const include = (part: (typeof parts)[number]) => {
    controls.add(part.component.id);
    for (const n of part.nodes) if (n !== undefined && n !== ground) nodes.add(n);
  };
  for (const part of parts)
    if (part.component.kind === 'potentiometer' || part.component.kind === 'button') include(part);
  let changed = true;
  while (changed) {
    changed = false;
    for (const part of parts) {
      if (part === board || part.component.kind === 'breadboard' || controls.has(part.component.id))
        continue;
      if (!part.nodes.some((n) => n !== undefined && nodes.has(n))) continue;
      if (part.component.kind !== 'resistor') return;
      include(part);
      changed = true;
    }
  }
  const terminals = [...pins].filter(([, n]) => n !== undefined && nodes.has(n)).map(([t]) => t);
  return { controls, terminals, boardId: board.component.id };
}

type Bank = Map<string, Rows>;
export interface ScanBank {
  readonly points: Bank;
  // The netlist belongs to exactly one validated scan layout. No live
  // component or published terminal array is shared between requests.
  wiring?: {
    readonly topology: object;
    readonly terminalNodes: Preparation['terminalNodes'];
    readonly columns: ReadonlyMap<
      string,
      {
        readonly terminals: readonly Terminal[];
        readonly nodes: readonly (number | undefined)[];
      }
    >;
  };
  active?: {
    inputs: string;
    rows: Bank;
    reference: Map<
      string,
      { rows: Map<string, ComponentResult>; pins: ComponentResult['terminalVoltages'] }
    >;
  };
}
// Compare ordinary, already cloned input graphs. The order of components,
// terminals and even object properties is preserved. Bound recursion and
// visit a shared object only once, including on malformed input.
export function sameScanDocument(
  left: unknown,
  right: unknown,
  depth = 0,
  seen = new WeakMap<object, object>(),
): boolean {
  if (Object.is(left, right)) return true;
  if (
    depth > 12 ||
    !left ||
    !right ||
    typeof left !== 'object' ||
    typeof right !== 'object' ||
    Array.isArray(left) !== Array.isArray(right)
  )
    return false;
  if (Array.isArray(left) && Array.isArray(right) && left.length !== right.length) return false;
  if (seen.has(left)) return seen.get(left) === right;
  seen.set(left, right);
  const keys = Object.keys(left);
  const other = Object.keys(right);
  if (keys.length !== other.length) return false;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]!;
    if (
      k !== other[i] ||
      !sameScanDocument(
        (left as Record<string, unknown>)[k],
        (right as Record<string, unknown>)[k],
        depth + 1,
        seen,
      )
    )
      return false;
  }
  return true;
}

export function createScanProjection(prepared: Preparation, storage: ScanBank) {
  const bank = storage.points;
  const block = isolateControls(prepared);
  if (!block) return;
  const { controls, terminals, boardId } = block;
  const boards = new Set(
    prepared.observationRouting.components
      .filter((p) => p.component.kind === 'breadboard')
      .map((p) => p.component.id),
  );
  const inputs = JSON.stringify(
    prepared.observationRouting.components
      .filter((p) => controls.has(p.component.id))
      .map(({ component: c }) => [c.id, c.state, c.wiperPosition]),
  );
  if (storage.active?.inputs !== inputs)
    storage.active = { inputs, rows: new Map(), reference: new Map() };
  const local = storage.active.rows;
  const limit = Math.max(
    1,
    Math.min(512, Math.floor(16384 / prepared.observationRouting.components.length)),
  );
  const put = (map: Bank, key: string, rows: Rows) => {
    if (map.size >= limit) map.delete(map.keys().next().value!);
    map.set(key, rows);
  };
  const reference = storage.active.reference;
  const signature = (r: Runtime) =>
    JSON.stringify(terminals.map((t) => [r.pinModes[t], r.outputVoltages[t]]));
  return {
    retain(key: string, point: SolveResult) {
      const runtime = point.controllerState?.boards[0]?.runtime;
      if (!runtime || point.controllerState?.boards.length !== 1) return;
      if (local.has(key)) return;
      const compact = structuredClone(point.components.filter((c) => !boards.has(c.componentId)));
      put(local, key, compact);
      const input = signature(runtime);
      if (!reference.has(input) && reference.size < limit) {
        const rows = new Map(compact.map((c) => [c.componentId, c]));
        const pins = rows.get(boardId)?.terminalVoltages;
        if (!pins) return;
        reference.set(input, { rows, pins });
      }
      if (bank.has(key)) return;
      // Retain only private numerical observations. No callback, netlist,
      // mutable controller, board holes or published result may escape.
      put(bank, key, compact);
    },
    get(key: string, runtime: Runtime, check: Check): Rows | undefined {
      let rows = local.get(key);
      if (rows) return rows;
      const cached = bank.get(key);
      if (!cached) return;
      const current = reference.get(signature(runtime));
      if (!current) return;
      rows = cached.map((c) => {
        if (controls.has(c.componentId)) return current.rows.get(c.componentId)!;
        if (c.componentId !== boardId) return c;
        const terminalVoltages = { ...c.terminalVoltages };
        for (const terminal of terminals) terminalVoltages[terminal] = current.pins[terminal]!;
        return { ...c, terminalVoltages };
      });
      if (!check(rows, runtime)) return;
      put(local, key, rows);
      return rows;
    },
  };
}

export function scanPointKey(
  state: Runtime,
  regions: Readonly<Record<string, 'cutoff' | 'active' | 'saturation'>> | undefined,
): string | undefined {
  if (state.faults.length || Object.keys(state.tones).length || state.servo) return undefined;
  return JSON.stringify([state.pinModes, state.outputVoltages, regions]);
}

/**
 * A private passive scan can read the already checked voltages and light output
 * between instructions. Only a held, stable operating point may advance heat.
 * The public endpoint and any change of state go through the full solver.
 */
export function createPassiveScanReader(maxStepMs: number) {
  let last:
    | {
        prepared: unknown;
        modes: Runtime['pinModes'];
        outputs: Runtime['outputVoltages'];
        regions: CapacitorTransientState['bjtRegions'];
        rows: Rows;
      }
    | undefined;
  const columns = new WeakMap<
    Rows,
    {
      thermal: readonly ArduinoThermalColumn[];
      next: NonNullable<CapacitorTransientState['bjtRegions']>;
    }
  >();
  return (
    prepared: ReturnType<ReturnType<typeof prepareCircuitSolve>>,
    runtime: Runtime | undefined,
    checked: WeakMap<SolveResult['nodes'], unknown>,
    previous: CapacitorTransientState,
    timeMs: number,
    verify: Check,
  ) => {
    const step = timeMs - previous.simulationTimeMs;
    if (
      !prepared?.scanPoints ||
      !Number.isFinite(step) ||
      step < 0 ||
      step > maxStepMs ||
      !previous.bjtRegions ||
      previous.thermal.length !== prepared.orderedThermalComponents.length ||
      previous.thermal.some((entry) => entry.failureMode !== 'none')
    )
      return undefined;
    if (!runtime || runtime.faults.length || runtime.servo || Object.keys(runtime.tones).length)
      return;
    let rows: Rows | undefined;
    if (
      last &&
      last.prepared === prepared &&
      last.modes === runtime.pinModes &&
      last.outputs === runtime.outputVoltages &&
      last.regions === previous.bjtRegions
    ) {
      rows = last.rows;
    } else {
      const regions = Object.fromEntries(
        previous.bjtRegions.map((bjt) => [bjt.componentId, bjt.region]),
      );
      const key = scanPointKey(runtime, regions);
      if (!key) return;
      const point = prepared.scanPoints.get(key);
      rows =
        point && checked.has(point.nodes)
          ? point.components
          : prepared.projection?.get(key, runtime, verify);
      if (!rows) return undefined;
      last = {
        prepared,
        modes: runtime.pinModes,
        outputs: runtime.outputVoltages,
        regions: previous.bjtRegions,
        rows,
      };
    }
    let layout = columns.get(rows);
    if (!layout) {
      const next: NonNullable<CapacitorTransientState['bjtRegions']>[number][] = [];
      for (const c of rows) {
        const region = c.operatingRegion;
        if (region === 'active' || region === 'cutoff' || region === 'saturation')
          next.push({ componentId: c.componentId, region });
      }
      const thermal = compileThermalColumns(rows, prepared);
      if (!thermal) return undefined;
      // Checkpoints use canonical ID order, independent of layout/insertion order.
      next.sort((a, b) =>
        a.componentId < b.componentId ? -1 : a.componentId > b.componentId ? 1 : 0,
      );
      layout = { thermal, next };
      columns.set(rows, layout);
    }
    if (step === 0) return { components: rows, state: previous };
    const thermal: ThermalTransientStateEntry[] = [];
    for (const [i, column] of layout.thermal.entries()) {
      const before = previous.thermal[i]!;
      if (before.componentId !== column.componentId || before.profileKey !== column.profileKey)
        return undefined;
      const result = column.advance(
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
      components: rows,
      state: { ...previous, simulationTimeMs: timeMs, thermal, bjtRegions: layout.next },
    };
  };
}

export interface ArduinoThermalColumn {
  readonly componentId: string;
  readonly profile: NonNullable<ReturnType<typeof thermalProfileFor>>;
  readonly profileKey: string;
  readonly advance: ReturnType<typeof prepareThermalAdvance>;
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
      advance: prepareThermalAdvance(profile, observation),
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
