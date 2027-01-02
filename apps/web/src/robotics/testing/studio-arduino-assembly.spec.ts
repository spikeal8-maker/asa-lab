/* @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  advanceElectronicsToHorizon,
  resetElectronicsTimedState,
} from '@asa-lab/electronics/engine';
import {
  createStudioRoboticsProject,
  prepareStudioDriveProject,
  studioRobotGeometry,
  type StudioAssemblyDocument as Assembly,
} from '@asa-lab/robotics/document';
import { createRoboticsRuntime } from '@asa-lab/robotics/runtime';
import { ROBOTICS_MODULE } from '@asa-lab/robotics';
import { configureProductionLibrary } from '../../electronics/production-manifest-adapter';
import { createRoboticsProgramPreset, roboticsPresetVariant } from '../robotics-program-presets';
import { changeArduinoAssembly, switchStudioMode } from '../studio-arduino-mode';
import { updateFactorySwitch } from '../studio-arduino-wiring';
import { layoutStudioCircuit } from '../studio-circuit-layout';
import { projectDrive } from '../studio-dynamics';
import { createCopy, discardCopy, standardAssembly, updateRover } from '../studio-garage';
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

function installDriveExample({ circuit, world }: RoboticsProject) {
  const board = circuit.components.find((p) => p.id === world.bindings.boardId)!;
  const example = createRoboticsProgramPreset(
    'safe-rover',
    roboticsPresetVariant(circuit, world.bindings.distanceSensorId),
  );
  Object.assign(board.stateProperties!, {
    arduinoCodeMode: example.mode,
    arduinoSource: example.source,
    arduinoWorkspace: example.workspaceJson,
    arduinoInputPins: example.inputPins,
  });
  return board;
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
  it.each(['user', 'round'] as const)(
    'starts %s with no motion and retains a saved driving example after switching modes',
    (model) => {
      const project = mode(start(model, model === 'round'), false);
      const board = project.circuit.components.find((part) => part.id === 'uno')!;
      expect(board.stateProperties?.arduinoCodeMode).toBe('blocks');
      expect(board.stateProperties?.arduinoSource).not.toMatch(/digitalWrite|pulseIn|Serial/);
      const step = advanceElectronicsToHorizon(project.circuit, {
        state: resetElectronicsTimedState(),
        // A no-op Arduino loop still costs one MCU instruction per iteration.
        // Observe the initialized board well inside this first clock budget.
        requestedHorizonMicroseconds: 750,
        inputEvents: [],
        maxEvents: 1024,
      });
      if (step.executionStatus !== 'ready') throw Error(JSON.stringify(step.diagnostics));
      expect(step.observation.quality.passed).toBe(true);
      const motors = step.observation.components.filter((p) => p.componentId.endsWith('-motor'));
      expect(motors).toHaveLength(2);
      for (const motor of motors) expect(motor.outputRpm).toBeCloseTo(0, 3);

      const original = structuredClone(installDriveExample(project));
      const saved = open(parseRoboticsProject(JSON.parse(JSON.stringify(mode(project, true)))));
      const restored = mode(saved, false);
      expect(restored.circuit.components.find((part) => part.id === 'uno')).toEqual(original);
    },
  );

  it.each(['battery', 'controller', 'driver'] as const)(
    'can finish a legacy assembly opened without its %s',
    (slot) => {
      const base = mode(start(), false);
      const build = updateRover(
        createCopy(base.studioAssembly!, 'Конструктор', 'user', false),
        'user',
        { parts: { [slot]: null } },
      );
      const project = open(parseRoboticsProject(changeArduinoAssembly(base, build, canonical)));
      const original = prepareStudioDriveProject(
        { ...project, studioDrive: { active: true, source: '' } },
        undefined,
        'legacy-diagram',
      );
      const legacy = layoutStudioCircuit(toRoboticsWebProject(original.project).circuit);
      // The drawing generator supplies a stopped sketch. Arduino projects
      // store the actual user's board program separately from the drawing.
      legacy.components = legacy.components.map((p) =>
        p.id === 'uno' ? project.circuit.components.find((c) => c.id === p.id)! : p,
      );
      const migrated = updateFactorySwitch({ ...project, circuit: legacy }, canonical);
      expect(migrated.circuit).toEqual(project.circuit);
      const restored = choose(migrated, 'user');
      expect(restored.circuit.connections).toEqual(base.circuit.connections);
      expect(validateRoboticsBindings(restored)).toBeNull();
    },
  );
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
  it.each(['user', 'round'] as const)(
    'tracks the edited %s axle and sonar without losing individual measurements',
    (model) => {
      const project = mode(start(model), false);
      const robot = { ...project.world.robot, bodyWidthMeters: 0.175, wheelRadiusMeters: 0.034 };
      const moved = updateRover(project.studioAssembly!, model, {
        placements: {
          motorLeft: {
            x: -0.048,
            y: 0,
            z: model === 'round' ? -0.0085 : -0.01410570562,
            rotation: 0,
          },
          sensor: { x: 0.012, y: 0, z: -0.07, rotation: 0.2 },
        },
      });
      const updated = open(
        parseRoboticsProject(
          changeArduinoAssembly(
            { ...project, world: { ...project.world, robot } },
            moved,
            canonical,
          ),
        ),
      );
      const geometry = studioRobotGeometry(moved);
      expect(geometry.wheelTrackMeters).not.toBe(robot.wheelTrackMeters);
      expect(geometry.sensorLateralMeters).not.toBe(robot.sensorLateralMeters);
      expect(updated.world.robot).toEqual({
        ...geometry,
        bodyWidthMeters: 0.175,
        wheelRadiusMeters: 0.034,
      });
      expect(mode(mode(updated, true), false).world.robot).toEqual(updated.world.robot);
    },
  );
  it('removes just the deleted Arduino chassis sensors before reusing its garage ID', () => {
    const base = mode(start(), false);
    const copy = createCopy(base.studioAssembly!, 'Первый', 'user', false);
    const project = open(parseRoboticsProject(changeArduinoAssembly(base, copy, canonical)));
    const owners = ['user', copy.garage!.active!];
    const world = {
      ...project.world,
      rearLines: owners.map((owner) => ({ owner, count: 2 as const })),
      rangeMounts: owners.map((owner) => ({
        owner,
        port: 2 as const,
        sensor: 'hc-sr04' as const,
        enabled: true,
        forward: 0,
        left: 0.08,
        height: 0.07,
        angle: Math.PI / 2,
      })),
    };
    const removed = open(
      parseRoboticsProject(
        changeArduinoAssembly({ ...project, world }, discardCopy(copy), canonical),
      ),
    );
    const replacement = createCopy(removed.studioAssembly!, 'Второй', 'round', false);
    expect(replacement.garage!.active).toEqual(copy.garage!.active);
    const updated = open(
      parseRoboticsProject(changeArduinoAssembly(removed, replacement, canonical)),
    );
    expect(updated.world.rearLines).toEqual([world.rearLines[0]]);
    expect(updated.world.rangeMounts).toEqual([world.rangeMounts[0]]);
  });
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
    expect(get(custom, 'uno')?.stateProperties?.arduinoCodeMode).toBe('blocks');
    expect(get(custom, 'uno')?.stateProperties?.arduinoSource).not.toContain('pulseIn');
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
  it.each(['user', 'round'] as const)(
    'opens under load and restarts %s without resetting Uno',
    (model) => {
      const { circuit } = mode(start(model), false);
      const board = circuit.components.find((p) => p.id === 'uno')!;
      board.stateProperties = {
        arduinoCodeMode: 'text',
        arduinoSource: [
          'void setup() {',
          ...[4, 5, 6, 7, 8, 12].map((pin) => 'pinMode(' + pin + ', OUTPUT);'),
          ...[4, 5, 6, 8].map((pin) => 'digitalWrite(' + pin + ', HIGH);'),
          '} void loop() { delay(1); }',
        ].join('\n'),
      };
      let state = resetElectronicsTimedState();
      const advance = (at: number, open?: boolean) => {
        const inputEvents =
          open === undefined
            ? []
            : [
                {
                  atMicroseconds: at,
                  targetId: 'studio-power-switch',
                  operation: 'state' as const,
                  payload: open,
                },
              ];
        const request = { requestedHorizonMicroseconds: at, inputEvents, maxEvents: 1024 };
        let step = advanceElectronicsToHorizon(circuit, { ...request, state });
        for (let n = 0; step.executionStatus === 'yielded' && n < 20; n++)
          step = advanceElectronicsToHorizon(circuit, { ...request, state: step.state });
        if (step.executionStatus !== 'ready')
          throw Error(at + ' ' + JSON.stringify(step.diagnostics).slice(0, 800));
        expect(step.committedHorizonMicroseconds).toBe(at);
        expect(step.observation.quality.passed).toBe(true);

        state = step.state;
        const motors = step.observation.components.filter((p) => p.componentId.endsWith('-motor'));
        expect(motors).toHaveLength(2);
        // The inductive transient can exceed the nominal TT voltage. It must
        // not trip a source short, stop the clock, or erase winding current.
        expect(step.observation.diagnostics.map((d) => d.code)).not.toContain('short_circuit');
        const bridge = step.observation.components.find((p) => p.componentId === 'studio-l298n')!;
        expect(bridge.terminalVoltages['+12V']! - bridge.terminalVoltages.GND!).toBeGreaterThan(
          4.5,
        );
        expect(bridge.lit).toBe(at < 50_001 || at > 155_000);
        return motors;
      };
      advance(0);
      const moving = advance(50_000);
      const opened = advance(50_001, true);
      const off = advance(155_000);
      advance(155_001, false);
      const resumed = advance(230_000);
      for (const [i, m] of moving.entries()) {
        expect(m.current).toBeGreaterThan(0.01);
        expect(opened[i]!.current).toBeCloseTo(m.current, 3);
        expect(opened[i]!.outputRpm).toBeGreaterThan(0);
        expect(off[i]!.outputRpm).toBeLessThan(m.outputRpm!);
        expect(off[i]!.current).toBeCloseTo(0, 4);
        expect(resumed[i]!.outputRpm).toBeGreaterThan(off[i]!.outputRpm!);
      }
    },
    15000,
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
    installDriveExample(arduino);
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
      const board = installDriveExample(project);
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
