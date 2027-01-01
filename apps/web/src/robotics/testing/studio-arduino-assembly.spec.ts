/* @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  advanceElectronicsToHorizon,
  resetElectronicsTimedState,
} from '@asa-lab/electronics/engine';
import {
  createStudioRoboticsProject,
  studioRobotGeometry,
  type StudioAssemblyDocument as Assembly,
} from '@asa-lab/robotics/document';
import { createRoboticsRuntime } from '@asa-lab/robotics/runtime';
import { ROBOTICS_MODULE } from '@asa-lab/robotics';
import { configureProductionLibrary } from '../../electronics/production-manifest-adapter';
import { changeArduinoAssembly, switchStudioMode } from '../studio-arduino-mode';
import { projectDrive } from '../studio-dynamics';
import { createCopy, standardAssembly, updateRover } from '../studio-garage';
import {
  parseRoboticsProject,
  toRoboticsWebProject,
  validateRoboticsBindings,
  type RoboticsProject,
} from '../robotics-project';

beforeAll(() =>
  configureProductionLibrary(
    JSON.parse(
      readFileSync('apps/web/public/assets/electronics/component-database/catalog.json', 'utf8'),
    ),
  ),
);

const canonical = (value: unknown) =>
  JSON.stringify(value, (_key, v) =>
    v && !Array.isArray(v) && typeof v === 'object'
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );

function open(result: ReturnType<typeof parseRoboticsProject>) {
  if (!result.ok) throw Error(result.message);
  return result.project;
}

function start(selected: Assembly['selected'] = 'user', ping = false) {
  const project = toRoboticsWebProject(createStudioRoboticsProject());
  return open(
    parseRoboticsProject({
      ...project,
      studioDrive: { active: true, mode: 'python', source: 'motors.stop()' },
      studioAssembly: {
        version: 1,
        selected,
        arms: {},
        ...(ping ? { rovers: { round: { parts: { sensor: 'sensor-ping3' } } } } : {}),
      },
    }),
  );
}

function mode(project: RoboticsProject, active: boolean) {
  return open(switchStudioMode(project, { ...project.studioDrive!, active }, canonical));
}
function choose(project: RoboticsProject, selected: 'user' | 'round') {
  return open(
    parseRoboticsProject(
      changeArduinoAssembly(
        project,
        {
          ...standardAssembly(project.studioAssembly!),
          selected,
        },
        canonical,
      ),
    ),
  );
}

describe('saved Studio and Arduino projects', () => {
  it('passes account replacement and preserves board metadata, annotations and assembly choices after reload', () => {
    const provider = ROBOTICS_MODULE.provider!;
    const original = provider.createEmptyProject();
    const arduino = mode(toRoboticsWebProject(original), false);
    const board = arduino.circuit.components.find((p) => p.id === 'uno')!;
    Object.assign(board.stateProperties!, {
      arduinoCodeMode: 'blocks-text',
      arduinoSerialOpen: true,
      arduinoSource: 'void setup(){} void loop(){ delay(32); }',
      arduinoBaudRate: 115200,
      arduinoInputPins: ['2', '3'],
    });
    const other = choose(arduino, 'round');
    const annotated = {
      ...other,
      circuit: { ...other.circuit, schemaVersion: 5 as const, annotations: [] },
    };
    const submitted = provider.validate(annotated);
    if (!submitted.ok) throw Error(JSON.stringify(submitted.diagnostics));
    expect(provider.validateReplacement!(original, submitted.payload)).toEqual({ ok: true });
    const restored = open(parseRoboticsProject(JSON.parse(canonical(submitted.payload))));
    expect(restored).toEqual(annotated);
    expect(restored.circuit.components.find((p) => p.id === 'uno')).toEqual(board);
    const simple = mode(restored, true);
    expect(simple.studioAssembly?.selected).toBe('user');
    expect(simple.circuit).toEqual(restored.circuit);
    expect(provider.validateReplacement!(submitted.payload, simple)).toEqual({ ok: true });
    expect(mode(simple, false).circuit).toEqual(restored.circuit);
  });
  it.each(['user', 'round', 'ev3', 'arm-parallel'] as const)(
    'returns to %s after changing the Arduino rover, saving and reopening',
    (selected) => {
      const simple = start(selected);
      const arduino = mode(simple, false);
      expect(arduino.studioAssembly?.selected).toBe(selected === 'round' ? 'round' : 'user');
      expect(arduino.circuit.components.some((part) => part.id === 'studio-l298n')).toBe(true);
      const other = choose(arduino, selected === 'round' ? 'user' : 'round');
      expect(validateRoboticsBindings(other)).toBeNull();
      expect(projectDrive(other)?.model).toBe(other.studioAssembly?.selected);
      const restored = mode(open(parseRoboticsProject(JSON.parse(JSON.stringify(other)))), true);
      expect(restored.studioAssembly).toEqual(simple.studioAssembly);
      expect(restored.studioDrive).toEqual(simple.studioDrive);
      expect(restored.world.robot).toEqual(simple.world.robot);
      expect(restored.studioReturn).toBeUndefined();
      const resumed = mode(open(parseRoboticsProject(JSON.parse(JSON.stringify(restored)))), false);
      expect(resumed.studioAssembly).toEqual(other.studioAssembly);
      expect(validateRoboticsBindings(resumed)).toBeNull();
      const different = open(
        parseRoboticsProject({
          ...restored,
          studioAssembly: {
            ...restored.studioAssembly,
            selected: selected === 'user' ? 'arm-parallel' : 'user',
          },
        }),
      );
      expect(different.arduinoSelection).toBeUndefined();
    },
  );
  it('restores a custom rover and retains separate wheel measurements across mode changes', () => {
    const project = start('round');
    const studioAssembly = createCopy(project.studioAssembly!, 'Перевозчик', 'round', false);
    const first = mode({ ...project, studioAssembly }, false);
    const manual = { ...first.world.robot, wheelTrackMeters: 0.152 };
    const tt = choose({ ...first, world: { ...first.world, robot: manual } }, 'user');
    expect(tt.world.robot).toEqual(studioRobotGeometry(tt.studioAssembly!));
    const simple = mode(tt, true);
    expect(simple.studioAssembly).toEqual(studioAssembly);
    const resumed = mode(simple, false);
    expect(resumed.studioAssembly?.selected).toEqual('user');
    expect(changeArduinoAssembly(resumed, studioAssembly, canonical).world.robot).toEqual(manual);
  });
  it('rewires the stock Uno for a custom PING and 9 V pack, then restores both programs', () => {
    const initial = mode(start('ev3'), false);
    const round = choose(initial, 'round');
    const copy = createCopy(round.studioAssembly!, 'Погрузчик', 'round', false);
    const build = updateRover(copy, 'round', {
      parts: { sensor: 'sensor-ping3', battery: 'battery-holder-9v-open' },
    });
    const custom = open(parseRoboticsProject(changeArduinoAssembly(round, build, canonical)));
    expect(validateRoboticsBindings(custom)).toBeNull();
    const get = (p: RoboticsProject, id: string) =>
      p.circuit.components.find((part) => part.id === id);
    expect(get(custom, 'battery')?.componentTypeId).toBe('battery-9v');
    expect(get(custom, 'sonar')?.componentTypeId).toBe('ultrasonic-sensor');
    expect(get(custom, 'uno')?.stateProperties?.arduinoCodeMode).toBe('text');
    const simple = mode(custom, true);
    expect(simple.studioAssembly?.selected).toBe('ev3');
    const saved = open(parseRoboticsProject(JSON.parse(JSON.stringify(simple))));
    const resumed = mode(saved, false);
    expect(resumed.studioAssembly).toEqual(custom.studioAssembly);
    expect(resumed.circuit).toEqual(custom.circuit);
    const factory = choose(resumed, 'round');
    expect(factory.circuit).toEqual(round.circuit);
  });
  it('migrates manual TT dimensions before a visit to N20 and copies them into a new build', () => {
    const simple = start('round');
    const manual = { ...simple.world.robot, wheelTrackMeters: 0.18 };
    const round = mode({ ...simple, arduinoRobot: manual }, false);
    expect(round.world.robot).not.toEqual(manual);
    const tt = choose(open(parseRoboticsProject(JSON.parse(JSON.stringify(round)))), 'user');
    expect(tt.world.robot).toEqual(manual);
    const copy = createCopy(tt.studioAssembly!, 'Перевозчик', 'user', false);
    expect(changeArduinoAssembly(tt, copy, canonical).world.robot).toEqual(manual);
  });
  it('updates stock motors while retaining the Blockly and text program and Serial settings', () => {
    const arduino = mode(start(), false);
    const uno = arduino.circuit.components.find((p) => p.id === 'uno')!;
    Object.assign(uno.stateProperties!, {
      arduinoCodeMode: 'text',
      arduinoSource: 'void setup(){} void loop(){ delay(1); }',
      arduinoSerialOpen: true,
      arduinoBaudRate: 115200,
    });
    const round = choose(arduino, 'round');
    expect(round.circuit.components.find((p) => p.id === 'uno')).toEqual(uno);
    expect(validateRoboticsBindings(round)).toBeNull();
    expect(round.circuit.components.find((p) => p.id === 'left-motor')?.modelProfileId).toBe(
      'sparkfun-12125-n20-100to1',
    );
    expect(mode(mode(round, true), false).circuit.components.find((p) => p.id === 'uno')).toEqual(
      uno,
    );
  });
  it.each(['wire', 'component', 'sketch for another sonar'] as const)(
    'preserves a hand-edited %s on a standard circuit',
    (edit) => {
      const arduino = mode(start('user', edit === 'sketch for another sonar'), false);
      if (edit === 'sketch for another sonar')
        arduino.circuit.components.find((p) => p.id === 'uno')!.stateProperties!.arduinoSource =
          'void setup(){} void loop(){ delay(1); }';
      if (edit === 'wire') arduino.circuit.connections.pop();
      if (edit === 'component') arduino.circuit.components[0]!.position.x += 1;
      const saved = structuredClone(arduino.circuit);
      const other = choose(arduino, 'round');
      expect(validateRoboticsBindings(other)).toContain('разные двигатели');
      expect(other.circuit).toEqual(saved);
      expect(mode(mode(other, true), false).circuit).toEqual(saved);
    },
  );
  it('keeps Uno live with an open SPST and lets a real contact start the wheels', () => {
    const base = start();
    const arduino = mode(
      {
        ...base,
        studioAssembly: { ...base.studioAssembly!, rovers: { user: { powerSwitchOn: false } } },
      },
      false,
    );
    expect(validateRoboticsBindings(arduino)).toBeNull();
    const contact = arduino.circuit.components.find((p) => p.id === 'studio-power-switch')!;
    expect(contact.state).toBe(true);
    let state = resetElectronicsTimedState();
    for (const [at, closed] of [
      [25000, false],
      [75000, true],
    ] as const) {
      const step = advanceElectronicsToHorizon(arduino.circuit, {
        state,
        requestedHorizonMicroseconds: at,
        inputEvents: closed
          ? [{ atMicroseconds: 25001, targetId: contact.id, operation: 'state', payload: false }]
          : [],
        maxEvents: 1024,
      });
      if (step.executionStatus !== 'ready') throw Error(JSON.stringify(step.diagnostics));
      expect(step.observation.quality?.passed).toBe(true);
      const motors = step.observation.components.filter((p) => p.componentId.endsWith('-motor'));
      expect(motors).toHaveLength(2);
      for (const part of motors) {
        if (closed) expect(part.outputRpm).toBeGreaterThan(1);
        else expect(part.outputRpm).toBeCloseTo(0, 3);
      }
      state = step.state;
    }
  });
  it.each(['user', 'round'] as const)(
    'drives the actual %s chassis from the Uno and signed motor RPM',
    (model) => {
      const project = mode(start(model, model === 'round'), false);
      expect(validateRoboticsBindings(project)).toBeNull();
      const { circuit } = project;
      const board = circuit.components.find((part) => part.id === 'uno')!;
      if (model === 'round') {
        expect(board.stateProperties?.arduinoSource).toContain('pulseIn(13, HIGH');
        expect(
          circuit.connections.some(
            ({ from, to }) => from.terminal === 'd13' && to.terminal === 'signal',
          ),
        ).toBe(true);
      } else expect(board.stateProperties?.arduinoCodeMode).toBe('blocks');
      const drive = projectDrive(project)!;
      const runtime = createRoboticsRuntime(project.world, drive.model, drive);
      const before = runtime.read().pose;
      let state = resetElectronicsTimedState();
      for (const atMicroseconds of [25_000, 50_000, 75_000, 100_000]) {
        const request = {
          requestedHorizonMicroseconds: atMicroseconds,
          inputEvents: [],
          maxEvents: 1024,
        };
        let step = advanceElectronicsToHorizon(circuit, { ...request, state });
        while (step.executionStatus === 'yielded')
          step = advanceElectronicsToHorizon(circuit, { ...request, state: step.state });
        if (step.executionStatus !== 'ready') throw Error(JSON.stringify(step.diagnostics));
        expect(step.observation.quality?.passed).toBe(true);
        state = step.state;
        const rpm = (id: string) =>
          step.observation.components.find((part) => part.componentId === id)!.outputRpm!;
        const leftRpm = rpm('left-motor'),
          rightRpm = rpm('right-motor');
        expect(leftRpm).toBeGreaterThan(0);
        expect(rightRpm).toBeGreaterThan(0);
        expect(runtime.advance({ atMicroseconds, leftRpm, rightRpm }).haltReason).toBeNull();
      }
      expect(runtime.read().pose.xMeters - before.xMeters).toBeGreaterThan(0.002);
    },
    15000,
  );
});
