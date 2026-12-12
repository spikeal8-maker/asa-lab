import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import {
  advanceElectronicsToHorizon,
  resetElectronicsTimedState,
  type ElectronicsTimedInputEvent,
} from '@asa-lab/electronics/engine';
import {
  measureRoboticsDistance,
  ROBOTICS_SENSOR_INTERVAL_MICROSECONDS,
} from '@asa-lab/robotics/world';
import { createRoboticsRuntime } from '@asa-lab/robotics/runtime';
import {
  createInitialRoboticsProject,
  createStudioBlockWorkspace,
  generateStudioBlockCpp,
  generateStudioBlockPython,
  parseStudioBlockWorkspace,
  parseRoboticsProject,
  prepareStudioDriveProject,
  type StudioBlockWorkspace,
  STUDIO_DRIVE_EXAMPLE,
  STUDIO_SONAR_DRIVE_EXAMPLE,
  STUDIO_DRIVE_EXAMPLES,
  studioExampleWorkspace,
  STUDIO_DRIVE_MAX_SOURCE_LENGTH,
} from '@asa-lab/robotics/document';

const projectWith = (source: string) => ({
  ...createInitialRoboticsProject(),
  studioDrive: { active: true, source },
});

function generatedSketch(source: string): string {
  const result = prepareStudioDriveProject(projectWith(source));
  if (!result.ok) throw new Error(result.message);
  const sketch = result.project.circuit.components.find((part) => part.id === 'uno')
    ?.stateProperties?.arduinoSource;
  if (typeof sketch !== 'string') throw new Error('Missing compiled sketch');
  return sketch;
}

describe('Studio TT example library', () => {
  it.each(STUDIO_DRIVE_EXAMPLES)(
    'round-trips and compiles $id from the editable graph and the independent Python source',
    (example) => {
      const workspace = studioExampleWorkspace(example);
      const authored = {
        ...projectWith('# Мой черновик'),
        studioDrive: {
          active: true,
          mode: 'blocks' as const,
          source: '# Мой черновик',
          pythonEdited: true,
          workspace,
        },
      };
      const reopened = parseRoboticsProject(JSON.parse(JSON.stringify(authored)));
      if (!reopened.ok) throw new Error(reopened.message);
      expect(reopened.project.studioDrive).toEqual(authored.studioDrive);
      const python = generateStudioBlockPython(workspace);
      const blocks = prepareStudioDriveProject(reopened.project);
      if (!blocks.ok) throw new Error(blocks.message);
      expect(
        blocks.project.circuit.components.find((c) => c.id === 'uno')?.stateProperties
          ?.arduinoSource,
      ).toBe(generatedSketch(python));
      expect(python).toContain('motors.stop()');
      if (example.id.startsWith('v24-'))
        expect(generatedSketch(python)).toContain(
          'Serial.println("Программа завершена: ' + example.id + '");',
        );
      expect(studioExampleWorkspace(example)).not.toBe(workspace);
    },
  );

  it('translates editable repeat bodies and preserves serial strings including comment characters', () => {
    const square = STUDIO_DRIVE_EXAMPLES.find((example) => example.id === 'square')!;
    const python = generateStudioBlockPython(studioExampleWorkspace(square));
    expect(python).toContain('for _ in range(4):\n        motors.set(');
    expect(generatedSketch(python)).toContain('studioRepeat0 < 4;');
    const source = 'for _ in range(2):\n    print("PWM #1", end="")\nprint(" готово")';
    const sketch = generatedSketch(source);
    expect(sketch).toContain('Serial.print("PWM #1");');
    expect(sketch).toContain('Serial.println(" готово");');
    expect(sketch.match(/Serial.begin/g)).toHaveLength(1);
    for (const invalid of [
      'for _ in range(1001):\n  pass',
      'for _ in range(3):\npass',
      'print("ok"); digitalWrite(9,1)',
    ]) {
      expect(prepareStudioDriveProject(projectWith(invalid)).ok).toBe(false);
    }
  });
});

describe('Studio simple C++', () => {
  // generateStudioEditorSourceV29 at Studio 7dfb8416 for robotPresetConfig('user').
  const originalHashes: Record<string, string> = {
    square: '5cdc00cd292121fcedead2807455272899badf39766bb7c99d757f1070191e75',
    'drive-ramp': '1b09e2fa955cf9ba9d72b892846f809e69068a8dca058da6dc91d4b6cec43ecd',
    'v24-forward-time': 'd8cb61239511550fe2212354f020ea1dbdceb851743e15689ef8617912fb1ae3',
    'v24-reverse-time': '5c408f9447ced038252e3b4dfbcb6c86c5157089757bb462663df6ccc0cc4d6d',
    'v24-pivot-time': '8478d4d851adefdb71f0a94d1441d4d69a6b2454a1f5387e5139e85b43d29619',
    'v24-square-sequence': 'dab897def4cff3e2733609558cfd09255480d407dc0c86e4f90d90928b69565e',
  };
  function cppProject(cppSource: string) {
    return {
      ...createInitialRoboticsProject(),
      studioDrive: {
        active: true,
        source: '# независимый черновик Python',
        pythonEdited: true,
        mode: 'cpp' as const,
        cppEdited: true,
        cppSource,
        workspace: createStudioBlockWorkspace(),
      },
    };
  }
  it.each(STUDIO_DRIVE_EXAMPLES)(
    'reopens $id byte-identically and emits the same native motor program as its blocks',
    (example) => {
      const workspace = studioExampleWorkspace(example);
      const cpp = generateStudioBlockCpp(workspace);
      expect(createHash('sha256').update(cpp).digest('hex')).toBe(originalHashes[example.id]);
      const authored = cppProject(cpp);
      const reopened = parseRoboticsProject(JSON.parse(JSON.stringify(authored)));
      if (!reopened.ok) throw new Error(reopened.message);
      expect(reopened.project.studioDrive).toEqual(authored.studioDrive);
      const prepared = prepareStudioDriveProject(reopened.project);
      if (!prepared.ok) throw new Error(prepared.message);
      const sketch = prepared.project.circuit.components.find((c) => c.id === 'uno')
        ?.stateProperties?.arduinoSource;
      const pythonSketch = generatedSketch(generateStudioBlockPython(workspace));
      // Studio's C++ generator opens Serial even when the program never writes to it.
      expect(String(sketch).replace('  Serial.begin(9600);\n', '')).toBe(
        pythonSketch.replace('  Serial.begin(9600);\n', ''),
      );
    },
  );

  it('runs edited motor power, converted waits and independent stops on the native clock', () => {
    const prepared = prepareStudioDriveProject(
      cppProject(
        'void setup() {\n  motors.set(Motor::Right, Direction::Forward, 100); wait((40) / 1000.0);\n  motors.stop(Motor::Right);\n}\nvoid loop() {}',
      ),
    );
    if (!prepared.ok) throw new Error(prepared.message);
    let state = resetElectronicsTimedState();
    for (const [time, running] of [
      [10000, true],
      [90000, false],
    ] as const) {
      const step = advanceElectronicsToHorizon(prepared.project.circuit, {
        state,
        requestedHorizonMicroseconds: time,
        inputEvents: [],
        maxEvents: 256,
      });
      if (step.executionStatus !== 'ready') throw new Error(JSON.stringify(step.diagnostics));
      state = step.state;
      const volts = step.observation.components.find(
        (c) => c.componentId === 'uno',
      )!.terminalVoltages;
      expect(Math.abs(volts.d5!)).toBeLessThan(1e-5);
      if (running) expect(volts.d6!).toBeGreaterThan(4.5);
      else expect(Math.abs(volts.d6!)).toBeLessThan(1e-5);
    }
  });
  it('handles comments, strings, explicit serial init, multiline calls and bounded nested loops', () => {
    const text =
      'void setup(){Serial.begin(19200); /* ignore } */ for (int i=0;i<2;i++) {\n for (int j=0;j<3;++j) { Serial.print("PWM // # {;}"); }\n} Serial.println("OK"); }\nvoid loop(){wait((1) / 1000000.0);}';
    const prepared = prepareStudioDriveProject(cppProject(text));
    if (!prepared.ok) throw new Error(prepared.message);
    const sketch = prepared.project.circuit.components.find((c) => c.id === 'uno')?.stateProperties
      ?.arduinoSource;
    for (const command of [
      'Serial.begin(19200);',
      'Serial.print("PWM // # {;}");',
      'Serial.println("OK");',
      'studioRepeat1 < 3',
      'delayMicroseconds(1);',
    ])
      expect(sketch).toContain(command);
  });
  it.each([
    'digitalWrite(5,HIGH);',
    'motors.set(Motor::Bow,Direction::Forward,50);',
    'motors.wheels(-101,30);',
    'for(int i=0;i<1001;++i){}',
    'motors.stop()',
    'Serial.print("unterminated);',
    'motors.',
  ])('saves an unfinished draft and reports its C++ source position for %s', (command) => {
    const source = 'void setup(){\n  ' + command + '\n}';
    const parsed = parseRoboticsProject(cppProject(source));
    if (!parsed.ok) throw new Error(parsed.message);
    expect(parsed.project.studioDrive?.cppSource).toBe(source);
    expect(prepareStudioDriveProject(parsed.project)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/Строка [23], столбец \d+/),
    });
  });
  it('validates C++ metadata independently of legacy Python', () => {
    const project = cppProject('');
    for (const invalid of [
      { cppSource: undefined },
      { cppEdited: 'yes' },
      { cppSource: 'x'.repeat(STUDIO_DRIVE_MAX_SOURCE_LENGTH + 1) },
    ])
      expect(
        parseRoboticsProject({ ...project, studioDrive: { ...project.studioDrive, ...invalid } })
          .ok,
      ).toBe(false);
    expect(parseRoboticsProject(projectWith('')).ok).toBe(true);
  });
});

describe('Studio native Scratch workspace', () => {
  const literal = (value: number) => ({ type: 'asa_number', fields: { VALUE: value } });
  type Block = StudioBlockWorkspace['blocks']['blocks'][number];
  function stack(...commands: [Block, ...Block[]]) {
    for (let i = 1; i < commands.length; i++) commands[i - 1]!.next = { block: commands[i]! };
    return { DO: { block: commands[0] } };
  }
  function driveWorkspace() {
    const workspace = createStudioBlockWorkspace();
    const start = workspace.blocks.blocks[0]!;
    start.inputs = stack(
      {
        type: 'robot_motors',
        fields: { DIRECTION: 'FORWARD' },
        inputs: { SPEED: { shadow: literal(80), block: literal(40) } },
      },
      {
        type: 'asa_wait',
        fields: { UNIT: 'MILLISECONDS' },
        inputs: { TIME: { shadow: literal(550) } },
      },
      { type: 'robot_motor_stop', fields: { MOTOR: 'ALL' } },
    );
    workspace.blocks.blocks.push({
      type: 'robot_turn',
      id: 'detached',
      x: 115,
      y: 360,
      fields: { DIRECTION: 'LEFT' },
      inputs: { SPEED: { shadow: literal(53) } },
    });
    return workspace;
  }
  it('creates two empty hat stacks and keeps the rover idle', () => {
    const workspace = createStudioBlockWorkspace();
    const [start, loop] = workspace.blocks.blocks;
    expect(start!.y).toBe(loop!.y);
    // Studio v29 places the empty stacks 204 units (167.28 px at 0.82 zoom) apart.
    expect([start!.x, loop!.x]).toEqual([22, 226]);
    const source = generateStudioBlockPython(workspace);
    expect(source).toBe('def setup():\n    pass\n\ndef loop():\n    pass\n');
    expect(generatedSketch(source)).not.toContain('analogWrite');
  });

  it('runs only connected commands, prefers attached numeric blocks to their shadows and preserves the detached graph', () => {
    const workspace = driveWorkspace();
    workspace.blocks.blocks[1]!.x = 89;
    workspace.blocks.blocks[1]!.y = 405;
    const source = generateStudioBlockPython(workspace);
    expect(source).toBe(
      'def setup():\n    motors.set("all", "forward", 40)\n    wait(0.55)\n    motors.stop()\n\ndef loop():\n    pass\n',
    );
    const studioDrive = {
      active: true,
      mode: 'blocks' as const,
      source: 'a private unfinished Python draft',
      workspace,
    };
    const result = parseRoboticsProject({ ...createInitialRoboticsProject(), studioDrive });
    if (!result.ok) throw new Error(result.message);
    expect(result.project.studioDrive).toEqual(studioDrive);
    expect(result.project.studioDrive!.workspace).not.toBe(workspace);
    const prepared = prepareStudioDriveProject(result.project);
    expect(prepared.ok).toBe(true);
    expect(
      prepared.project.circuit.components.find((part) => part.id === 'uno')?.stateProperties
        ?.arduinoSource,
    ).toBe(generatedSketch(source));
    expect(
      prepareStudioDriveProject({
        ...result.project,
        studioDrive: { ...studioDrive, mode: 'python' },
      }).ok,
    ).toBe(false);
  });

  it('supports reverse, signed wheel speeds, turns, side stop and wait in the repeat stack', () => {
    const workspace = createStudioBlockWorkspace();
    workspace.blocks.blocks[1]!.inputs = stack(
      {
        type: 'robot_motor',
        fields: { MOTOR: 'RIGHT', DIRECTION: 'BACKWARD' },
        inputs: { SPEED: { block: literal(42) } },
      },
      {
        type: 'robot_wheels',
        inputs: { LEFT: { block: literal(-46) }, RIGHT: { block: literal(80) } },
      },
      {
        type: 'robot_turn',
        fields: { DIRECTION: 'LEFT' },
        inputs: { SPEED: { shadow: literal(35) } },
      },
      { type: 'robot_motor_stop', fields: { MOTOR: 'RIGHT' } },
      {
        type: 'asa_wait',
        fields: { UNIT: 'MICROSECONDS' },
        inputs: { TIME: { shadow: literal(1) } },
      },
    );
    expect(generateStudioBlockPython(workspace)).toBe(
      'def setup():\n    pass\n\ndef loop():\n    motors.set("right", "backward", 42)\n    motors.wheels(-46, 80)\n    motors.turn("left", 35)\n    motors.stop("right")\n    wait(0.000001)\n',
    );
  });

  it('distinguishes untouched, edited and legacy Python drafts across a save', () => {
    const project = projectWith('');
    for (const metadata of [{}, { pythonEdited: false }, { pythonEdited: true }]) {
      const studioDrive = { ...project.studioDrive, ...metadata };
      const result = parseRoboticsProject({ ...project, studioDrive });
      if (!result.ok) throw new Error(result.message);
      expect(result.project.studioDrive).toEqual(studioDrive);
    }
    for (const pythonEdited of [null, 'false', 0]) {
      expect(
        parseRoboticsProject({
          ...project,
          studioDrive: { ...project.studioDrive, pythonEdited },
        }).ok,
      ).toBe(false);
    }
  });

  it('preserves disabled statements while excluding them from execution', () => {
    const workspace = driveWorkspace();
    workspace.blocks.blocks[0]!.inputs!.DO!.block!.enabled = false;
    expect(generateStudioBlockPython(workspace)).not.toContain('motors.set');
    expect(generateStudioBlockPython(workspace)).toContain('wait(0.55)');
  });

  it('converts fractional microseconds through the same rounding as a handwritten program', () => {
    const workspace = createStudioBlockWorkspace();
    workspace.blocks.blocks[0]!.inputs = stack({
      type: 'asa_wait',
      fields: { UNIT: 'MICROSECONDS' },
      inputs: { TIME: { shadow: literal(0.1) } },
    });
    const code = generateStudioBlockPython(workspace);
    expect(code).toContain('wait(0)');
    expect(generatedSketch(code)).toContain('delay(0);');
    expect(generatedSketch('wait(1e-7)')).toContain('delay(0);');
  });

  it('allows saving unfinished inputs while refusing to execute them', () => {
    const workspace = driveWorkspace();
    workspace.blocks.blocks[0]!.inputs!.DO!.block!.inputs = {};
    const result = parseRoboticsProject({
      ...createInitialRoboticsProject(),
      studioDrive: { active: true, mode: 'blocks', source: '', workspace },
    });
    if (!result.ok) throw new Error(result.message);
    expect(prepareStudioDriveProject(result.project)).toMatchObject({ ok: false });
  });

  it('rejects duplicate ids, bad enums, unsafe values, circular graphs and mismatched connector types', () => {
    for (const badRoot of [
      { type: 'asa_number', fields: { VALUE: '1 + motors.stop()' } },
      { type: 'robot_wheels', id: 'studio-start' },
      { type: 'robot_turn', fields: { DIRECTION: 'AROUND' } },
      { type: 'robot_motor_stop', next: { block: literal(4) } },
      { type: 'robot_motors', inputs: { SPEED: { block: { type: 'robot_stop' } } } },
      { type: 'robot_start' },
      { type: 'unknown' },
    ]) {
      const workspace = createStudioBlockWorkspace();
      expect(() =>
        parseStudioBlockWorkspace({
          blocks: { ...workspace.blocks, blocks: [...workspace.blocks.blocks, badRoot] },
        }),
      ).toThrow();
    }
    const loop = { type: 'robot_stop', next: {} as { block?: unknown } };
    loop.next.block = loop;
    const workspace = createStudioBlockWorkspace();
    expect(() =>
      parseStudioBlockWorkspace({
        blocks: { ...workspace.blocks, blocks: [...workspace.blocks.blocks, loop] },
      }),
    ).toThrow();
  });
});

describe('Studio simple drive on the standard Lab circuit', () => {
  it('accepts the generated Studio v17 straight example without rewriting its source', () => {
    const straight = `# ASA Robotics Studio — Python, виртуальный API симулятора.
# Программа выполняется в учебном интерпретаторе Studio; для Arduino Uno используйте C++.
import math
import random
from collections import defaultdict
from asa_robot import (motors, sensors, wait, millis, pusher)
_vars = defaultdict(float)

def setup():
  pass

def loop():
  motors.set("left", "forward", 45)
  motors.set("right", "forward", 45)
  wait(0.02)

setup()
while True:
  loop()
`;
    const sketch = generatedSketch(straight);
    expect(sketch).toContain('analogWrite(5, 115);');
    expect(sketch).toContain('analogWrite(6, 115);\n  delay(20);');
    expect(
      prepareStudioDriveProject(projectWith(straight.replace('wait(0.02)', 'sensors.distance()')))
        .ok,
    ).toBe(false);
  });

  it('switches both bridges from drive to stop after the HC-SR04 receives a nearer obstacle', () => {
    const prepared = prepareStudioDriveProject(projectWith(STUDIO_SONAR_DRIVE_EXAMPLE));
    if (!prepared.ok) throw new Error(prepared.message);
    let state = resetElectronicsTimedState();
    for (const [time, expected] of [
      [25000, 5],
      [140000, 0],
    ] as const) {
      const inputs: ElectronicsTimedInputEvent[] =
        time === 25000
          ? []
          : [
              {
                atMicroseconds: 25001,
                targetId: 'sonar',
                operation: 'distanceMeters',
                payload: 0.3,
              },
            ];
      const step = advanceElectronicsToHorizon(prepared.project.circuit, {
        state,
        requestedHorizonMicroseconds: time,
        inputEvents: inputs,
        maxEvents: 1024,
      });
      expect(step.executionStatus, JSON.stringify(step.diagnostics)).toBe('ready');
      state = step.state;
      const board = step.observation.components.find(
        (component) => component.componentId === 'uno',
      )!;
      for (const pin of ['d4', 'd8']) expect(board.terminalVoltages[pin]).toBeCloseTo(expected, 2);
    }
  });

  it('retains the authored Python and original Arduino independently through a document round-trip', () => {
    const legacy = createInitialRoboticsProject();
    expect(prepareStudioDriveProject(legacy).project).toBe(legacy);
    const source = projectWith(STUDIO_DRIVE_EXAMPLE);
    const parsed = parseRoboticsProject(JSON.parse(JSON.stringify(source)));
    if (!parsed.ok) throw new Error(parsed.message);
    const result = prepareStudioDriveProject(parsed.project);
    expect(result.ok).toBe(true);
    expect(parsed.project.studioDrive).toEqual(source.studioDrive);
    expect(parsed.project.circuit).toEqual(legacy.circuit);
    expect(result.project.circuit).not.toEqual(legacy.circuit);
    const inactive = {
      ...parsed.project,
      studioDrive: { active: false, source: source.studioDrive.source },
    };
    expect(prepareStudioDriveProject(inactive).project.circuit).toEqual(legacy.circuit);
  });

  it('executes motor power and timed stop in the native circuit on its simulation clock', () => {
    const result = prepareStudioDriveProject(
      projectWith('motors.set("right", "forward", 100)\nwait(.04)\nmotors.stop()'),
    );
    if (!result.ok) throw new Error(result.message);
    let state = resetElectronicsTimedState();
    for (const [time, moving] of [
      [10_000, true],
      [90_000, false],
    ] as const) {
      const step = advanceElectronicsToHorizon(result.project.circuit, {
        state,
        requestedHorizonMicroseconds: time,
        inputEvents: [],
        maxEvents: 256,
      });
      if (step.executionStatus !== 'ready') throw new Error(JSON.stringify(step.diagnostics));
      state = step.state;
      expect(step.observation.solved).toBe(true);
      const board = step.observation.components.find((part) => part.componentId === 'uno')!;
      expect(Math.abs(board.terminalVoltages.d5!)).toBeLessThan(1e-5);
      if (moving) expect(board.terminalVoltages.d6).toBeGreaterThan(4.5);
      else expect(Math.abs(board.terminalVoltages.d6!)).toBeLessThan(1e-5);
      const right = step.observation.components.find((part) => part.componentId === 'right-motor');
      expect(Number.isFinite(right?.outputRpm)).toBe(true);
      if (moving) expect(right!.outputRpm).toBeGreaterThan(0);
    }
  });

  it('runs setup once, repeats loop on the native clock and keeps independent motor outputs', () => {
    const sketch = generatedSketch(`from asa_robot import motors, wait
def setup():
    motors.wheels(10, 60)
def loop():
    motors.stop('right')
    wait(0.02)
setup()
while True:
    loop()
`);
    expect(sketch).toContain('analogWrite(5, 26);');
    expect(sketch).toContain('analogWrite(6, 153);');
    expect(sketch.split('void loop()')[1]).toContain(
      'digitalWrite(8, LOW);\n  digitalWrite(12, LOW);\n  analogWrite(6, 0);\n  delay(20);',
    );
    expect(sketch.split('void loop()')[1]).not.toContain('analogWrite(5');
  });

  function observeDrive(source: string, horizon = 15_000) {
    const prepared = prepareStudioDriveProject(projectWith(source));
    if (!prepared.ok) throw new Error(prepared.message);
    const request = { requestedHorizonMicroseconds: horizon, inputEvents: [], maxEvents: 1024 };
    let step = advanceElectronicsToHorizon(prepared.project.circuit, {
      ...request,
      state: resetElectronicsTimedState(),
    });
    while (step.executionStatus === 'yielded')
      step = advanceElectronicsToHorizon(prepared.project.circuit, {
        ...request,
        state: step.state,
      });
    if (step.executionStatus !== 'ready' || !step.observation.solved)
      throw new Error(JSON.stringify(step.diagnostics));
    return step.observation.components;
  }

  it('preserves setup power through a declared idle loop and resolves both actual TT shafts at 30% and 75% PWM', () => {
    const observation = observeDrive('def setup():\n  motors.wheels(30,75)\ndef loop():\n  pass');
    const left = observation.find(({ componentId }) => componentId === 'left-motor')!;
    const right = observation.find(({ componentId }) => componentId === 'right-motor')!;
    expect(left.outputRpm).toBeGreaterThan(0);
    expect(right.outputRpm).toBeGreaterThan(left.outputRpm!);
  });

  it.each([
    ['motors.wheels(-60,60)', -1, 1],
    ['motors.turn("right",60)', 1, -1],
    ['motors.set("all","backward",100)', -1, -1],
  ] as const)('resolves signed shaft motion for %s', (command, leftSign, rightSign) => {
    const observation = observeDrive(command + '\nwait(0.1)');
    for (const [side, sign] of [
      ['left', leftSign],
      ['right', rightSign],
    ] as const) {
      const motor = observation.find(({ componentId }) => componentId === side + '-motor')!;
      expect(sign * motor.outputRpm!).toBeGreaterThan(0);
    }
  });

  it('honours the implicit stop at the end of a one-shot script', () => {
    const sketch = generatedSketch('motors.wheels(100,100)\nwait(0.00005)');
    expect(sketch).toContain(
      'delayMicroseconds(50);\n  digitalWrite(4, LOW);\n  digitalWrite(7, LOW);\n  digitalWrite(8, LOW);\n  digitalWrite(12, LOW);\n  analogWrite(5, 0);\n  analogWrite(6, 0);',
    );
  });

  it.each([
    [40, 300],
    [40, 400],
    [42, 300],
    [42, 400],
  ])(
    'drives and coasts both TT shafts at %i%% through 3.5 s on observation phase +%i μs',
    (power, phase) => {
      const command = power === 40 ? 'motors.stop()' : 'motors.wheels(0, 0)';
      const commands = [`motors.set("all", "forward", ${power})`, 'wait(0.55)', command];
      const program =
        power === 40
          ? commands.join('\n')
          : `def setup():\n    ${commands.join('\n    ')}\n\ndef loop():\n    pass\n`;
      const prepared = prepareStudioDriveProject(projectWith(program));
      if (!prepared.ok) throw new Error(prepared.message);
      const { world, circuit } = prepared.project;
      const runtime = createRoboticsRuntime(world);
      let state = resetElectronicsTimedState();
      let inputs: ElectronicsTimedInputEvent[] = [];
      let lastSensor = 0;
      const nominalTimes = [0, 25_000];
      for (let time = 50_000; time <= 3_500_000; time += 50_000) nominalTimes.push(time);
      for (const nominal of nominalTimes) {
        const time = nominal + phase;
        const request = { requestedHorizonMicroseconds: time, maxEvents: 1024 };
        let step = advanceElectronicsToHorizon(circuit, { ...request, state, inputEvents: inputs });
        while (step.executionStatus === 'yielded')
          step = advanceElectronicsToHorizon(circuit, {
            ...request,
            state: step.state,
            inputEvents: [],
          });
        if (
          step.executionStatus !== 'ready' ||
          !step.observation.solved ||
          !step.observation.quality?.passed
        ) {
          throw new Error(
            `Drive ${power}% at ${time} μs: ${JSON.stringify(step.diagnostics)} ${JSON.stringify(step.observation?.diagnostics)}`,
          );
        }
        state = step.state;
        const component = (id: string) =>
          step.observation.components.find((part) => part.componentId === id)!;
        const leftRpm = component(world.bindings.leftMotorId).outputRpm!;
        const rightRpm = component(world.bindings.rightMotorId).outputRpm!;
        expect(Number.isFinite(leftRpm) && Number.isFinite(rightRpm)).toBe(true);
        const frame = runtime.advance({ atMicroseconds: time, leftRpm, rightRpm });
        expect(frame.haltReason).toBeNull();
        if (nominal === 500_000) expect(Math.min(leftRpm, rightRpm)).toBeGreaterThan(1);
        if (nominal >= 600_000) {
          const pins = component(world.bindings.boardId).terminalVoltages;
          for (const pin of ['d4', 'd7', 'd8', 'd12', 'd5', 'd6'])
            expect(Math.abs(pins[pin]!)).toBeLessThan(1e-5);
        }
        if (nominal === 3_500_000) {
          expect(Math.max(Math.abs(leftRpm), Math.abs(rightRpm))).toBeLessThan(1);
          expect(frame.pose.xMeters - world.initialPose.xMeters).toBeGreaterThan(0.01);
        }
        inputs = [];
        if (time - lastSensor >= ROBOTICS_SENSOR_INTERVAL_MICROSECONDS) {
          const observation = measureRoboticsDistance(world, frame.pose, frame.balls, frame.bodies);
          if (observation.status !== 'ok')
            throw new Error('Expected a measured echo in front of the rover');
          inputs.push({
            targetId: world.bindings.distanceSensorId,
            atMicroseconds: time + 1,
            operation: 'distanceMeters',
            payload: observation.distanceMeters,
          });
          lastSensor = time;
        }
      }
    },
    30_000,
  );

  it.each([
    'motors.turn("around", 50)',
    'motors.set("all","backward",-30)',
    'motors.wheels(-101, 70)',
    'motors.set("left","forward",101)',
    'digitalWrite(5, HIGH);',
    'wait(1); arbitrary()',
    'def loop():\n    wait(0.1)\n        motors.stop()',
  ])('keeps an invalid draft editable and rejects execution: %s', (source) => {
    const parsed = parseRoboticsProject(projectWith(source));
    if (!parsed.ok) throw new Error(parsed.message);
    expect(parsed.project.studioDrive?.source).toBe(source);
    expect(prepareStudioDriveProject(parsed.project)).toMatchObject({
      ok: false,
      message: expect.stringContaining('Строка'),
    });
  });

  it('rejects malformed persisted metadata and incompatible drive bindings', () => {
    const project = projectWith('');
    for (const invalid of [
      null,
      { active: 'yes', source: '' },
      { active: true, source: 'x'.repeat(STUDIO_DRIVE_MAX_SOURCE_LENGTH + 1) },
    ])
      expect(parseRoboticsProject({ ...project, studioDrive: invalid }).ok).toBe(false);
    expect(
      prepareStudioDriveProject({
        ...project,
        world: {
          ...project.world,
          bindings: { ...project.world.bindings, leftMotorId: 'custom-motor' },
        },
      }).ok,
    ).toBe(false);
  });
});
