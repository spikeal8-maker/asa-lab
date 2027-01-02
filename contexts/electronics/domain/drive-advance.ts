import type { ElectronicsDocument, SchematicComponent, Terminal } from './document.js';
import type { ComponentResult, SolveResult, prepareCircuitSolve } from './solver.js';
import { isArduinoUno } from './arduino-model.js';
import { arduinoServoWaveforms, type ArduinoServoRuntimeState } from './arduino-servo-runtime.js';
import { arduinoWaveformLevel } from './arduino-waveform-runtime.js';
import { dividerRatio } from './line-reflectance.js';
import { nextThermalEntry } from './passive-scan.js';
import { GMIN } from './numerical-shunt-power.js';
import {
  createMotorCheckpoint,
  brushedMotorProfile,
  brushedMotorStepInput,
  type MotorCheckpointFrame,
  type MotorCheckpointPair,
} from './motor-checkpoint.js';
import { isServoMotor } from './models/servo-runtime.js';
import { isHcSr04 } from './models/hc-sr04-runtime.js';
import { isPingUltrasonic } from './models/ping-ultrasonic-runtime.js';
import {
  motorDriverIsOriginal,
  L298N_DC_MODEL,
  type L298nIterationState,
  type L298nOperatingPoint,
} from './models/l298n-dc-model.js';
import { SOURCE_DEVICE_MODEL, batteryModelIsOriginal } from './models/linear-dc-models.js';
import type { CapacitorTransientState } from './models/capacitor-transient-model.js';
import { advanceThermalState, thermalProfileFor } from './models/thermal-transient-model.js';
import {
  electricalNumericalQuality,
  round,
  roundCurrent,
  SHORT_CIRCUIT_CURRENT_A,
  CLOSED_RESISTANCE,
  MOTOR_TRANSIENT_STEP_MS,
} from './solver-numerics.js';

type CircuitSolvePreparation = ReturnType<typeof prepareCircuitSolve>;
type DrivePoint = {
  matrix: number[][];
  rhs: number[];
  solution: number[];
  bridge: L298nIterationState;
  device: ReturnType<typeof L298N_DC_MODEL.normalize>;
  operatingPoint: (values: number[]) => L298nOperatingPoint;
  source: SchematicComponent;
  sourceIndex: number;
  nodeCount: number;
  variable: ReadonlyMap<number, number>;
  voltage: (values: number[], node: number) => number;
};

type Branch = { component: SchematicComponent; terminal: Terminal; resistanceOhm: number };

export function registerDriveSeed(
  owner: CircuitSolvePreparation,
  nodes: SolveResult['nodes'],
  point: DrivePoint,
  {
    preparation,
    document,
    physicalNodeIndex,
    nodeIndex,
    ultrasonicBranches,
    arduinoBranches,
  }: {
    preparation: NonNullable<ReturnType<CircuitSolvePreparation>>;
    document: ElectronicsDocument;
    physicalNodeIndex: (component: SchematicComponent, terminal: Terminal) => number;
    nodeIndex: (component: SchematicComponent, terminal: 'a' | 'b' | 'wiper') => number;
    ultrasonicBranches: readonly (Branch & { rail: Terminal })[];
    arduinoBranches: readonly (Branch & { id: string; ground: Terminal; targetVoltage: number })[];
  },
) {
  const { source, device, variable: nodeVariables } = point;
  const make = () => {
    if (
      source.componentTypeId === 'regulated-power-supply' ||
      source.componentTypeId === 'signal-generator' ||
      preparation.orderedThermalComponents.length !== 1 ||
      preparation.orderedThermalComponents[0] !== source
    )
      return;
    const pairs: MotorCheckpointPair[] = [];
    for (const component of preparation.orderedMotors) {
      const profile = brushedMotorProfile(component);
      const a = nodeVariables.get(nodeIndex(component, 'a')),
        b = nodeVariables.get(nodeIndex(component, 'b'));
      if (!profile || a === undefined || b === undefined) return;
      pairs.push({ component, profile, a, b });
    }
    const resistors = ultrasonicBranches.map((branch) => ({
      a: physicalNodeIndex(branch.component, branch.terminal),
      b: physicalNodeIndex(branch.component, branch.rail),
      g: 1 / branch.resistanceOhm,
    }));
    for (const part of document.components) {
      if (part.kind !== 'potentiometer') continue;
      const ratio = dividerRatio(part),
        wiper = nodeIndex(part, 'wiper');
      resistors.push(
        {
          a: nodeIndex(part, 'a'),
          b: wiper,
          g: 1 / Math.max(CLOSED_RESISTANCE, part.value * ratio),
        },
        {
          a: wiper,
          b: nodeIndex(part, 'b'),
          g: 1 / Math.max(CLOSED_RESISTANCE, part.value * (1 - ratio)),
        },
      );
    }
    const pins = preparation.terminalNodes.get(device.componentId);
    if (!pins) return;
    const driverPins = new Map<Terminal, number>();
    for (const [pin, node] of pins) if (node !== undefined) driverPins.set(pin, node);
    const nodesByPart = document.components
      .filter((c) => isArduinoUno(c) || isHcSr04(c) || isPingUltrasonic(c) || isServoMotor(c))
      .map((c) => ({
        componentId: c.id,
        terminals: [...preparation.terminalNodes.get(c.id)!].filter(
          (entry): entry is [Terminal, number] => entry[1] !== undefined,
        ),
      }));
    return prepareDriveAdvance(point, {
      pairs,
      pins: driverPins,
      resistors,
      servoSignals: new Set(
        document.components.filter(isServoMotor).map((c) => physicalNodeIndex(c, 'signal')),
      ),
      outputs: arduinoBranches.map((branch) => ({
        pin: branch.id === 'servo-' + branch.terminal ? branch.terminal : undefined,
        a: physicalNodeIndex(branch.component, branch.terminal),
        b: physicalNodeIndex(branch.component, branch.ground),
        resistance: branch.resistanceOhm,
        target: branch.targetVoltage,
      })),
      nodesByPart,
    });
  };
  driveSeeds.set(owner, { nodes, make });
}

/** A private continuation from a verified DC point. Never a public observation. */
type Projection = Pick<ComponentResult, 'componentId' | 'terminalVoltages'>[];
interface DriveAdvance {
  advance(
    prior: CapacitorTransientState,
    targetMs: number,
    canSleep?: (components: Projection) => boolean,
  ): { state: CapacitorTransientState; components: Projection; sleeping?: boolean } | undefined;
  hold(state: CapacitorTransientState): Projection | undefined;
  servoEdge(
    state: CapacitorTransientState,
    servo: ArduinoServoRuntimeState,
  ): Projection | undefined;
}

// Bound the lifetime to the scheduler's private preparation. Retaining a
// public frame must not keep the matrix or its solver closures alive.
const driveSeeds = new WeakMap<
  CircuitSolvePreparation,
  {
    nodes: SolveResult['nodes'];
    make: () => DriveAdvance | undefined;
  }
>();

export function takeDriveAdvance(
  prepared: CircuitSolvePreparation | undefined,
  nodes: SolveResult['nodes'],
) {
  if (!prepared) return;
  const seed = driveSeeds.get(prepared);
  driveSeeds.delete(prepared);
  return seed?.nodes === nodes ? seed.make() : undefined;
}

function prepareDriveAdvance(
  {
    matrix,
    rhs,
    solution,
    bridge,
    device,
    operatingPoint,
    source,
    sourceIndex,
    nodeCount,
    variable,
    voltage,
  }: DrivePoint,
  {
    pairs,
    pins,
    resistors,
    outputs,
    servoSignals,
    nodesByPart,
  }: {
    pairs: MotorCheckpointPair[];
    pins: ReadonlyMap<Terminal, number>;
    resistors: { a: number; b: number; g: number }[];
    servoSignals: Set<number>;
    outputs: {
      pin: Terminal | undefined;
      a: number;
      b: number;
      resistance: number;
      target: number;
    }[];
    nodesByPart: { componentId: string; terminals: [Terminal, number][] }[];
  },
): DriveAdvance | undefined {
  const step = createMotorCheckpoint({
    matrix,
    rhs,
    solution,
    pairs,
    bridge,
    armResistanceOhm: device.parameters.outputOnResistanceOhm,
    input: brushedMotorStepInput,
    roundVoltage: round,
  });
  const profile = thermalProfileFor(source);
  if (!step || !profile?.caseKelvinPerWatt || !batteryModelIsOriginal() || !motorDriverIsOriginal())
    return;
  const battery = SOURCE_DEVICE_MODEL.normalize(source);
  const vs = pins.get('+12V')!,
    ground = pins.get('GND')!;
  const driverPins = [...pins];
  const balance = new Float64Array(nodeCount);
  const rowForVariable: number[] = [];
  for (const [node, index] of variable) rowForVariable[index] = node;
  const windingNodes = pairs.map(({ a, b }) => [rowForVariable[a]!, rowForVariable[b]!] as const);
  // createSleepingDriveProbe already proved direct two-terminal sensor wires.
  // Independently require a scalar MNA block in BOTH directions, referenced
  // to the actual ground. Never treat a bidirectional PING line as a servo.
  const signals = outputs.filter((o) => o.pin !== undefined);
  const isolated =
    signals.length > 0 &&
    signals.every((o) => {
      const i = variable.get(o.a);
      const g = 1 / o.resistance;
      return (
        servoSignals.has(o.a) &&
        o.b === ground &&
        !variable.has(ground) &&
        i !== undefined &&
        matrix[i]![i] === GMIN + g &&
        rhs[i] === g * o.target &&
        matrix[i]!.every((value, j) => i === j || (value === 0 && matrix[j]![i] === 0))
      );
    });
  let servoUpdated = false;
  // Validate independent branch currents, including the actual ground, on every candidate.
  // An unchanged control word alone cannot certify the bridge during braking or dropout.
  function checked(frame: MotorCheckpointFrame) {
    const values = frame.solution;
    // step() returns private copies from the original point on every call.
    // Re-stamp the new RHS even on later ticks, including both integration
    // and the zero-time observation. Keep GMIN and the normal quality checks.
    if (servoUpdated)
      for (const o of signals) {
        const i = variable.get(o.a)!;
        frame.rhs[i] = (1 / o.resistance) * o.target;
        values[i] = frame.rhs[i]! / frame.matrix[i]![i]!;
      }
    const q = electricalNumericalQuality(values, frame.matrix, frame.rhs);
    if (!(q.numericalResidual <= q.numericalTolerance)) return;
    const point = operatingPoint(values);
    if (L298N_DC_MODEL.evaluateIteration(device, bridge, point).changed) return;
    const driver = L298N_DC_MODEL.observe(device, bridge, point);
    if (driver.unsupported || !driver.motorPowered || !driver.logicPowered) return;
    const current = -values[sourceIndex]!;
    if (!(Math.abs(current) < SHORT_CIRCUIT_CURRENT_A)) return;
    const v = (node: number) => voltage(values, node);
    const drop = v(vs) - v(ground);
    const supply = SOURCE_DEVICE_MODEL.observe!(battery, { current, voltageDrop: drop });
    if (!((supply.voltageConstraintResidual ?? Infinity) <= 1e-9)) return;
    balance.fill(0);
    balance[vs] -= current;
    balance[ground] += current;
    let power = driver.powerWatt - current * drop;
    for (const [pin, node] of driverPins) balance[node] += driver.terminalCurrents[pin] ?? 0;
    for (const { a, b, g } of resistors) {
      const d = v(a) - v(b);
      const i = d * g;
      balance[a] += i;
      balance[b] -= i;
      power += i * d;
    }
    for (const { a, b, resistance, target } of outputs) {
      const d = v(a) - v(b);
      const i = (d - target) / resistance;
      if (!(Math.abs(i) < SHORT_CIRCUIT_CURRENT_A)) return;
      balance[a] += i;
      balance[b] -= i;
      power += i * d;
    }
    for (let i = 0; i < frame.motors.length; i++) {
      const [a, b] = windingNodes[i]!;
      const amp = frame.currents[i]!;
      balance[a] += amp;
      balance[b] -= amp;
      power += amp * frame.voltages[i]!;
    }
    for (let node = 0; node < nodeCount; node++) {
      const volts = v(node);
      if (!(Math.abs(balance[node]! + GMIN * volts) <= 1e-6)) return;
      power += GMIN * volts * volts;
    }
    if (!(Math.abs(power) <= Math.max(1e-9, Math.abs(current * drop) * 1e-6))) return;
    return supply;
  }
  function project(held: MotorCheckpointFrame) {
    // Only the controller and peripherals consume this private sample. The public
    // endpoint always emits the original full solution, diagnostics and quality.
    return nodesByPart.map(({ componentId, terminals }) => {
      const terminalVoltages: Partial<Record<Terminal, number>> = {};
      for (const [terminal, node] of terminals)
        terminalVoltages[terminal] = round(voltage(held.solution, node));
      return { componentId, terminalVoltages };
    });
  }
  const hold: DriveAdvance['hold'] = (state) => {
    const held = state.motors && step(state.motors, 0);
    return held && checked(held) ? project(held) : undefined;
  };
  const servoEdge: DriveAdvance['servoEdge'] = (state, servo) => {
    if (!isolated) return;
    const waves = arduinoServoWaveforms(servo);
    if (signals.length !== waves.length || new Set(waves.map((w) => w.pin)).size !== waves.length)
      return;
    for (const output of signals) {
      const wave = waves.find((w) => w.pin === output.pin);
      if (!wave) return;
      output.target = arduinoWaveformLevel(wave.waveform) * 5;
    }
    servoUpdated = true;
    return hold(state);
  };
  const advance: DriveAdvance['advance'] = (prior, targetMs, canSleep) => {
    const milliseconds = targetMs - prior.simulationTimeMs;
    const thermal = prior.thermal[0];
    if (
      !(
        milliseconds > 0 &&
        milliseconds <= MOTOR_TRANSIENT_STEP_MS + Number.EPSILON * Math.max(1, targetMs) * 8
      ) ||
      prior.l298nStartFailures?.length ||
      !prior.motors ||
      prior.thermal.length !== 1 ||
      thermal?.componentId !== source.id ||
      thermal.failureMode !== 'none'
    )
      return;
    const seconds = milliseconds / 1000;
    const advanced = step(prior.motors, seconds);
    if (!advanced) return;
    const supply = checked(advanced);
    if (
      !supply ||
      supply.currentUtilizationPercent === undefined ||
      supply.internalPower === undefined
    )
      return;
    const heat = advanceThermalState(
      profile,
      {
        componentId: source.id,
        terminalVoltages: {},
        voltageDrop: round(voltage(advanced.solution, vs) - voltage(advanced.solution, ground)),
        current: roundCurrent(supply.current),
        internalPower: round(supply.internalPower),
        currentUtilizationPercent: round(supply.currentUtilizationPercent, 2),
      },
      thermal.temperatureCelsius,
      thermal.accumulatedDamage,
      seconds,
    );
    if (heat.failed || !Number.isFinite(heat.temperatureCelsius)) return;
    // A sleeping Uno cannot read back winding voltages. The checked
    // transient sample is sufficient only for stable peripheral signals.
    const signals = canSleep && project(advanced);
    const sleeping = !!(signals && canSleep(signals));
    const components = sleeping ? signals : hold({ ...prior, motors: advanced.motors });
    if (!components) return;
    return {
      sleeping,
      state: {
        ...prior,
        simulationTimeMs: targetMs,
        motors: advanced.motors,
        thermal: [nextThermalEntry(thermal, heat)],
      },
      components,
    };
  };
  return { advance, hold, servoEdge };
}
