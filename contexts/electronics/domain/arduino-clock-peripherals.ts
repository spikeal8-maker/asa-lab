import type { ElectronicsDocument, SchematicComponent } from './document.js';
import { terminalKey } from './netlist.js';
import type { SolveResult } from './solver.js';
import {
  advanceHcSr04Due,
  hcSr04AcceptsTriggerFall,
  hcSr04NextDueMicroseconds,
  hcSr04DistanceMeters,
  hcSr04EchoAvailable,
  hcSr04InputLevels,
  observeHcSr04Inputs,
  type HcSr04EnvironmentSample,
  type HcSr04RuntimeState,
} from './models/hc-sr04-runtime.js';
import {
  advancePingUltrasonicDue,
  pingNextDueMicroseconds,
  observePingUltrasonicSignal,
  pingUltrasonicDistanceMeters,
  pingUltrasonicInputLevels,
  type PingUltrasonicRuntimeState,
} from './models/ping-ultrasonic-runtime.js';
import {
  observeServoMotorInputs,
  servoMotorInputLevels,
  type ServoMotorRuntimeState,
} from './models/servo-runtime.js';

export function createClockSensorObserver(
  document: () => ElectronicsDocument,
  hcSr04Components: readonly SchematicComponent[],
  pingUltrasonicComponents: readonly SchematicComponent[],
  servoComponents: readonly SchematicComponent[],
  hcSr04States: Map<string, HcSr04RuntimeState>,
  pingUltrasonicStates: Map<string, PingUltrasonicRuntimeState>,
  servoStates: Map<string, ServoMotorRuntimeState>,
  queryComponentId?: string,
) {
  const observeSensors = (
    frame: {
      readonly components: readonly Pick<
        SolveResult['components'][number],
        'componentId' | 'terminalVoltages'
      >[];
    },
    time: number,
    environment?: HcSr04EnvironmentSample,
    onEchoChange?: () => void,
  ): boolean => {
    const activeDocument = document();
    let echoChanged = false;
    for (const component of hcSr04Components) {
      const terminalVoltages =
        frame.components.find((entry) => entry.componentId === component.id)?.terminalVoltages ??
        {};
      const levels = hcSr04InputLevels(terminalVoltages);
      const activeComponent =
        activeDocument.components.find((entry) => entry.id === component.id) ?? component;
      const step = observeHcSr04Inputs(
        hcSr04States.get(component.id)!,
        time,
        levels.powered,
        levels.triggerHigh,
        environment?.kind === 'echo'
          ? environment.distanceMeters
          : hcSr04DistanceMeters(activeComponent)!,
        environment ? environment.kind === 'echo' : hcSr04EchoAvailable(activeComponent)!,
      );
      hcSr04States.set(component.id, step.state);
      echoChanged ||= step.echoChanged;
    }
    for (const component of pingUltrasonicComponents) {
      const terminalVoltages =
        frame.components.find((entry) => entry.componentId === component.id)?.terminalVoltages ??
        {};
      const levels = pingUltrasonicInputLevels(terminalVoltages);
      const activeComponent =
        activeDocument.components.find((entry) => entry.id === component.id) ?? component;
      const step = observePingUltrasonicSignal(
        pingUltrasonicStates.get(component.id)!,
        time,
        levels.powered,
        levels.signalHigh,
        pingUltrasonicDistanceMeters(activeComponent)!,
      );
      pingUltrasonicStates.set(component.id, step.state);
      echoChanged ||= step.echoChanged;
    }
    if (echoChanged) onEchoChange?.();
    for (const component of servoComponents) {
      const terminalVoltages =
        frame.components.find((entry) => entry.componentId === component.id)?.terminalVoltages ??
        {};
      const levels = servoMotorInputLevels(terminalVoltages);
      const previousServo = servoStates.get(component.id)!;
      const nextServo = observeServoMotorInputs(
        previousServo,
        time,
        levels.powered,
        levels.signalHigh,
        Number(component.stateProperties?.['servoLoadPercent'] ?? 0),
      );
      servoStates.set(component.id, nextServo);
      echoChanged ||= nextServo !== previousServo;
    }
    return echoChanged;
  };

  const selectedTriggerFall = (
    frame: Pick<SolveResult, 'components'>,
    time: number,
  ): number | undefined => {
    const selected =
      queryComponentId === undefined ? undefined : hcSr04States.get(queryComponentId);
    if (!selected) return undefined;
    const voltages =
      frame.components.find((entry) => entry.componentId === queryComponentId)?.terminalVoltages ??
      {};
    const { powered, triggerHigh } = hcSr04InputLevels(voltages);
    return hcSr04AcceptsTriggerFall(selected, time, powered, triggerHigh)
      ? selected.triggerHighSinceMicroseconds
      : undefined;
  };

  const nextSensorTime = (): number => {
    let next = Number.POSITIVE_INFINITY;
    for (const component of hcSr04Components) {
      next = Math.min(next, hcSr04NextDueMicroseconds(hcSr04States.get(component.id)!));
    }
    for (const component of pingUltrasonicComponents) {
      next = Math.min(next, pingNextDueMicroseconds(pingUltrasonicStates.get(component.id)!));
    }
    return next;
  };

  // Apply every edge at this timestamp before the scheduler samples the circuit.
  const advanceDueSensors = (time: number): boolean => {
    let sensorOutputChanged = false;
    for (const component of hcSr04Components) {
      const state = hcSr04States.get(component.id)!;
      if (hcSr04NextDueMicroseconds(state) !== time) continue;
      const step = advanceHcSr04Due(state, time);
      hcSr04States.set(component.id, step.state);
      sensorOutputChanged ||= step.echoChanged;
    }
    for (const component of pingUltrasonicComponents) {
      const state = pingUltrasonicStates.get(component.id)!;
      if (pingNextDueMicroseconds(state) !== time) continue;
      const step = advancePingUltrasonicDue(state, time);
      pingUltrasonicStates.set(component.id, step.state);
      sensorOutputChanged ||= step.echoChanged;
    }
    return sensorOutputChanged;
  };
  return { observeSensors, selectedTriggerFall, nextSensorTime, advanceDueSensors };
}

// The DC endpoint is suitable for the *digital sensor inputs* only. The
// motors' companion stamps change to held currents after integration, so
// never publish it as a settled frame, use it for an ADC read or cache it.
// Restrict this to private fixed wiring: the motor rails are disjoint from
// all signal inputs, which are paired directly to Uno pins. Only the common
// regulated logic supply can couple a changing motor load to these inputs.
export function createSleepingDriveProbe(document: ElectronicsDocument) {
  const uno = document.components.find((c) => c.componentTypeId === 'arduino-uno');
  const bridges = document.components.filter((c) => c.componentTypeId === 'l298n-motor-driver');
  const bridge = bridges[0];
  const batteries = document.components.filter((c) => c.kind === 'source');
  const battery = batteries[0];
  if (
    !uno ||
    !bridge ||
    !battery ||
    batteries.length !== 1 ||
    bridges.length !== 1 ||
    !bridge.stateProperties?.['regulatorJumperInstalled'] ||
    !document.components.every(
      (c) =>
        c === uno ||
        c === bridge ||
        c === battery ||
        c.kind === 'potentiometer' ||
        c.componentTypeId === 'gearmotor' ||
        c.componentTypeId === 'servo-motor' ||
        c.componentTypeId === 'ultrasonic-hc-sr04' ||
        c.componentTypeId === 'ultrasonic-sensor',
    )
  )
    return;
  const sensors = document.components.filter(
    (c) =>
      c.componentTypeId === 'servo-motor' ||
      c.componentTypeId === 'ultrasonic-hc-sr04' ||
      c.componentTypeId === 'ultrasonic-sensor',
  );
  if (!sensors.length) return;
  const pairedWiring = (frame: SolveResult) => {
    const rail = frame.nodes.find((n) => n.terminals.includes(terminalKey(bridge.id, '+5V')));
    const ground = frame.nodes.find((n) => n.terminals.includes(terminalKey(bridge.id, 'GND')));
    if (
      !rail ||
      !ground ||
      rail === ground ||
      !ground.terminals.includes(terminalKey(uno.id, 'power-gnd-1'))
    )
      return false;
    const input = frame.nodes.find((n) => n.terminals.includes(terminalKey(bridge.id, '+12V')));
    if (
      !input ||
      input === rail ||
      input === ground ||
      !input.terminals.includes(terminalKey(battery.id, 'BAT+')) ||
      !ground.terminals.includes(terminalKey(battery.id, 'BAT-'))
    )
      return false;
    const pins = new Set(Array.from({ length: 14 }, (_, i) => terminalKey(uno.id, 'd' + i)));
    const connectedPair = (pin: string, others: ReadonlySet<string>) =>
      frame.nodes.some(
        (n) =>
          n.terminals.length === 2 &&
          n.terminals.includes(pin) &&
          n.terminals.some((t) => others.has(t)),
      );
    const motorOutputs = new Set([1, 2, 3, 4].map((i) => terminalKey(bridge.id, 'OUT' + i)));
    for (const component of document.components) {
      if (
        component.componentTypeId === 'gearmotor' &&
        (!connectedPair(terminalKey(component.id, 'positive'), motorOutputs) ||
          !connectedPair(terminalKey(component.id, 'negative'), motorOutputs))
      )
        return false;
    }
    return sensors.every((c) => {
      const pin = terminalKey(
        c.id,
        c.componentTypeId === 'ultrasonic-hc-sr04' ? 'trigger' : 'signal',
      );
      return (
        rail.terminals.includes(terminalKey(c.id, 'vcc')) &&
        ground.terminals.includes(terminalKey(c.id, 'gnd')) &&
        connectedPair(pin, pins) &&
        (c.componentTypeId !== 'ultrasonic-hc-sr04' ||
          connectedPair(terminalKey(c.id, 'echo'), pins))
      );
    });
  };
  let paired: boolean | undefined;
  const stableSignals = (
    components: readonly Pick<
      SolveResult['components'][number],
      'componentId' | 'terminalVoltages'
    >[],
  ) => {
    // Keep an inner band around nominal rails. Dropout, floating
    // mid-levels and transitions retain the full second quality check.
    return sensors.every((c) => {
      const v = components.find((s) => s.componentId === c.id)?.terminalVoltages;
      if (!v) return false;
      const supply = Number(v.vcc) - Number(v.gnd);
      const signal = Number(v.signal ?? v.trigger) - Number(v.gnd);
      return Math.abs(supply - 5) < 0.1 && (Math.abs(signal) < 0.1 || Math.abs(signal - 5) < 0.1);
    });
  };
  const accepts = (frame: SolveResult) => {
    if (
      !(paired ??= pairedWiring(frame)) ||
      !frame.transientState?.motors?.length ||
      frame.transientState.thermal.some((s) => s.failureMode === 'open') ||
      frame.transientState.motors.some((s) => s.failureMode !== 'none') ||
      frame.diagnostics.some((d) => d.code !== 'circuit_ok' && d.code !== 'motor_overvoltage')
    )
      return false;
    const driver = frame.components.find((c) => c.componentId === bridge.id);
    if (!driver?.energized || !driver.lit) return false;
    return stableSignals(frame.components);
  };
  return { accepts, stableSignals };
}
