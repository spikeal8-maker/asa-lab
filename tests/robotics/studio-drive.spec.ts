import { describe, expect, it } from 'vitest';
import {
  advanceElectronicsToHorizon,
  resetElectronicsTimedState,
} from '@asa-lab/electronics/engine';
import {
  createInitialRoboticsProject,
  createStudioBlockWorkspace,
  generateStudioBlockPython,
  parseStudioBlockWorkspace,
  parseRoboticsProject,
  prepareStudioDriveProject,
  type StudioBlockWorkspace,
  STUDIO_DRIVE_EXAMPLE,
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
    const source = generateStudioBlockPython(createStudioBlockWorkspace());
    expect(source).toBe('def setup():\n    pass\n\ndef loop():\n    pass\n');
    expect(generatedSketch(source)).not.toContain('analogWrite');
  });

  it('runs only connected commands, prefers attached numeric blocks to their shadows and preserves the detached graph', () => {
    const workspace = driveWorkspace();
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
    expect(sketch.split('void loop()')[1]).toContain('digitalWrite(6, LOW);\n  delay(20);');
    expect(sketch.split('void loop()')[1]).not.toContain('digitalWrite(5');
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
      'delayMicroseconds(50);\n  digitalWrite(5, LOW);\n  digitalWrite(6, LOW);',
    );
  });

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
