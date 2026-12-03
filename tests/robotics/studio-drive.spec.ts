import { describe, expect, it } from 'vitest';
import {
  advanceElectronicsToHorizon,
  resetElectronicsTimedState,
} from '@asa-lab/electronics/engine';
import {
  createInitialRoboticsProject,
  parseRoboticsProject,
  prepareStudioDriveProject,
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
