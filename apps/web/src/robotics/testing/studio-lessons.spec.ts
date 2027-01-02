import { describe, it, expect } from 'vitest';
import {
  createStudioRoboticsProject,
  editedStudioLesson,
  studioRobotGeometry,
  generateStudioBlockCpp,
  generateStudioBlockPython,
  parseStudioBlockWorkspace,
  createLessonMachine,
  hasLessonBlocks,
} from '@asa-lab/robotics/document';
import { createStudioEmptyField, parseRoboticsWorldDocument } from '../world';
import {
  toRoboticsWebProject,
  parseRoboticsProject,
  type RoboticsProject,
} from '../robotics-project';
import { switchStudioMode } from '../studio-arduino-mode';
import { cargoTerminal } from '../studio-cargo-field';
import { createCopy } from '../studio-garage';
import {
  createMechanicalSession,
  createPusherSession,
  isMechanical,
} from '../use-mechanical-playback';
import { studioFields, studioScene } from '../studio-field-library';
import { studioExamples, studioTasks, exampleWorkspace, openStudioTask } from '../studio-lessons';

const base = toRoboticsWebProject(createStudioRoboticsProject());
const original = {
  ...base,
  studioDrive: {
    active: true,
    source: 'my own Python',
    cppSource: 'my own C++',
    pythonEdited: true,
    cppEdited: true,
  },
};
describe('Arduino return after a Studio assignment', () => {
  function open(result: ReturnType<typeof parseRoboticsProject>) {
    if (!result.ok) throw Error(result.message);
    return result.project;
  }
  function arduino(selected: 'user' | 'round', modified = false) {
    return open(
      parseRoboticsProject({
        ...original,
        studioDrive: { ...original.studioDrive, active: false },
        studioAssembly: {
          ...original.studioAssembly,
          selected,
          ...(modified && {
            rovers: {
              [selected]: {
                ...(selected === 'round' && { parts: { sensor: 'sensor-ping3' } }),
                placements: { sensor: { x: 0.005 } },
              },
            },
          }),
        },
        world: {
          ...original.world,
          robot: { ...original.world.robot, wheelTrackMeters: 0.154 },
          rearLines: [{ owner: selected, count: 2 }],
          rangeMounts: [
            {
              owner: selected,
              port: 2,
              sensor: 'hc-sr04',
              enabled: true,
              forward: 0,
              left: 0.08,
              height: 0.07,
              angle: Math.PI / 2,
            },
          ],
        },
      }),
    );
  }
  function resume(project: RoboticsProject) {
    const saved = open(parseRoboticsProject(JSON.parse(JSON.stringify(project))));
    return open(switchStudioMode(saved, { ...saved.studioDrive!, active: false }, JSON.stringify));
  }
  it.each(['user', 'round'] as const)(
    'protects modified %s parts, wiring, sketch and measurements through successive assignments',
    (selected) => {
      const project = arduino(selected, true);
      const board = project.circuit.components.find((part) => part.id === 'uno')!;
      board.position = { ...board.position, x: board.position.x + 1 };
      board.stateProperties = {
        arduinoCodeMode: 'text',
        arduinoSource: 'void setup(){} void loop(){ delay(32); }',
      };
      const lesson = open(openStudioTask(project, 'asa-stack-' + selected, cargoTerminal().scene));
      expect(lesson.studioDrive).toMatchObject({ active: true, mode: 'blocks' });
      expect(lesson.studioAssembly?.rovers?.[selected]?.liftKit).toBe('gripper');
      expect(lesson.studioAssembly?.garage?.active).toBeUndefined();
      const arm = studioFields.find((f) => f.id === 'arm-articulated')!;
      const second = open(openStudioTask(lesson, arm.id, studioScene(arm)));
      expect(second.studioAssembly?.selected).toBe(arm.id);
      const restored = resume(second);
      expect(restored.circuit).toEqual(project.circuit);
      expect(restored.world.robot).toEqual(project.world.robot);
      expect(restored.studioAssembly?.garage?.entries).toHaveLength(1);
      expect(restored.studioAssembly?.garage?.active).toBe('custom-1');
      expect(restored.studioAssembly?.rovers?.[selected]).toEqual(
        project.studioAssembly?.rovers?.[selected],
      );
      expect(restored.world.rangeMounts).toEqual([
        { ...project.world.rangeMounts![0], owner: 'custom-1' },
      ]);
      expect(restored.world.rearLines).toEqual([{ owner: 'custom-1', count: 2 }]);
    },
  );
  it('retains the original Uno board on a stock rover without allocating a copy', () => {
    const project = arduino('user');
    const line = studioFields.find((f) => f.id === 'line')!;
    const restored = resume(open(openStudioTask(project, line.id, studioScene(line))));
    expect(restored.studioAssembly?.garage).toBeUndefined();
    expect(restored.circuit).toEqual(project.circuit);
    expect(restored.world.robot).toEqual(project.world.robot);
  });
  it('reopens the same saved build after an EV3 assignment', () => {
    const project = arduino('round');
    const studioAssembly = createCopy(project.studioAssembly!, 'Перевозчик', 'round', false);
    const lesson = open(
      openStudioTask({ ...project, studioAssembly }, 'asa-cargo', cargoTerminal().scene),
    );
    expect(lesson.studioAssembly?.selected).toBe('ev3');
    const restored = resume(lesson);
    expect(restored.studioAssembly?.garage).toEqual(studioAssembly.garage);
    expect(restored.world.robot).toEqual(project.world.robot);
  });
  it('rejects destructive replacements when the garage is full but allows another model', () => {
    const source = arduino('user', true);
    const entries = Array.from({ length: 32 }, (_, i) => ({
      id: 'custom-' + (i + 1),
      name: 'Робот ' + (i + 1),
      model: 'user',
      settings: {},
    }));
    const project = open(
      parseRoboticsProject({
        ...source,
        studioAssembly: { ...source.studioAssembly, garage: { entries } },
      }),
    );
    const snapshot = JSON.stringify(project);
    expect(openStudioTask(project, 'asa-stack-user', cargoTerminal().scene)).toMatchObject({
      ok: false,
      message: expect.stringContaining('32 робота'),
    });
    expect(JSON.stringify(project)).toBe(snapshot);
    expect(openStudioTask(project, 'asa-cargo', cargoTerminal().scene).ok).toBe(true);
  });
});

describe('Studio v29 lessons', () => {
  it('exposes 48 mobile and 12 arm examples and all 36 non-empty tasks', () => {
    expect(studioExamples.filter((e) => e.family === 'mobile')).toHaveLength(48);
    expect(studioExamples.filter((e) => e.family === 'arm')).toHaveLength(12);
    expect(studioTasks.map((t) => t.id)).toEqual(
      studioFields.filter((f) => f.id !== 'empty').map((f) => f.id),
    );
  });
  it.each(studioTasks)('loads and reopens $id atomically', ({ id }) => {
    const scene = studioScene(studioFields.find((f) => f.id === id)!);
    const result = openStudioTask(original, id, scene);
    if (!result.ok) throw Error(id + ' ' + result.message);
    expect(result.project.studioDrive).toMatchObject(original.studioDrive);
    const next = parseRoboticsProject(JSON.parse(JSON.stringify(result.project)));
    if (!next.ok) throw Error(next.message);
    expect(next.project.world.field.templateLabel).toBe(scene.field.templateLabel);
    if (isMechanical(next.project)) {
      const run = createMechanicalSession(next.project);
      const { state } = run(200000);
      expect(state.atMicroseconds).toBeGreaterThan(0);
    }
  });
  it.each(studioExamples)(
    'renders checked graphs and executes $id on both matching variants',
    (e) => {
      for (const model of (e.family === 'arm'
        ? ['arm-articulated', 'arm-parallel']
        : ['user', 'round']) as ('user' | 'round' | 'arm-articulated' | 'arm-parallel')[]) {
        const graph = exampleWorkspace(e, model);
        const ws = parseStudioBlockWorkspace(JSON.parse(JSON.stringify(graph)));
        expect(generateStudioBlockPython(ws)).toContain('def setup()');
        expect(generateStudioBlockCpp(ws)).toContain('void loop()');
        if (!hasLessonBlocks(ws)) continue;
        for (const cpp of [true, false]) {
          const source = (cpp ? generateStudioBlockCpp : generateStudioBlockPython)(ws);
          const annotated =
            (cpp ? '// a comment\n' : '# a comment\n') + source.replaceAll('\n', '  \r\n') + '\n';
          const parsed = editedStudioLesson(ws, annotated, cpp);
          expect(parsed).toBeDefined();
          expect((cpp ? generateStudioBlockCpp : generateStudioBlockPython)(parsed!)).toEqual(
            source,
          );
        }
        const session = createLessonMachine(ws, {
          distance: () => 20,
          reflection: () => 220,
          mark: () => false,
          rpm: 140,
          input: { keys: new Set(['ArrowUp']), pointer: { x: 10, y: 15 } },
          ...(e.family === 'arm'
            ? {
                arm: {
                  gripper: 0.65,
                  tool: 'gripper',
                  toolActive: false,
                  angles: model === 'arm-parallel' ? [0, 35, 20, 0] : [0, 35, 70, 0, 0],
                },
              }
            : {}),
        });
        let result = session.step(0);
        for (let i = 0; i < 800 && !result.finished; i++) result = session.step(0.005);
        expect(Number.isFinite(result.leftRpm + result.rightRpm)).toBe(true);
      }
    },
  );
  it('moves a TT with encoders on the actual Lab clock and brakes', () => {
    const ws = exampleWorkspace(
      studioExamples.find((e) => e.id === 'encoder-one-turn')!,
      'user',
    );
    const project = {
      ...original,
      studioDrive: { ...original.studioDrive, mode: 'blocks' as const, workspace: ws },
    };
    const run = createMechanicalSession(project);
    const start = run(0).state.pose;
    const end = run(6000000);
    expect(
      Math.hypot(start.xMeters - end.state.pose.xMeters, start.yMeters - end.state.pose.yMeters),
    ).toBeGreaterThan(0.12);
    expect(end.state.leftRpm).toBe(0);
    expect(end.state.haltReason).toBeNull();
  });
  it('restores saved field snapshots and rejects invalid geometry or extra slots', () => {
    const scene = studioScene(studioFields[1]!);
    const save = (savedFields: unknown) =>
      parseRoboticsProject({ ...original, studioDrive: { ...original.studioDrive, savedFields } });
    expect(save([scene]).ok).toBe(true);
    expect(save(Array(9).fill(scene)).ok).toBe(false);
    expect(save([{ ...scene, initialPose: { ...scene.initialPose, yMeters: 5000 } }]).ok).toBe(
      false,
    );
  });
  it('keeps N20 fields in the library after changing the active robot to EV3', () => {
    const world = createStudioEmptyField();
    const round = { ...original.studioAssembly!, selected: 'round' as const };
    const ev3 = { ...round, selected: 'ev3' as const };
    const pose = { xMeters: 0.6, yMeters: 0.6, headingRadians: 0 };
    const wall = { id: 'near', xMeters: 0.7, yMeters: 0.56, widthMeters: 0.05, heightMeters: 0.08 };
    const snapshot = { initialPose: pose, field: { ...world.field, obstacles: [wall] } };
    const smaller = { ...world, robot: studioRobotGeometry(round) };
    const larger = { ...world, robot: studioRobotGeometry(ev3) };
    expect(parseRoboticsWorldDocument({ ...smaller, ...snapshot }).ok).toBe(true);
    expect(parseRoboticsWorldDocument({ ...larger, ...snapshot }).ok).toBe(false);
    const save = (entry: typeof snapshot) =>
      parseRoboticsProject(
        JSON.parse(
          JSON.stringify({
            ...original,
            world: larger,
            studioAssembly: ev3,
            studioDrive: { ...original.studioDrive, savedFields: [entry] },
          }),
        ),
      );
    const reopened = save(snapshot);
    if (!reopened.ok) throw Error(reopened.message);
    const entry = reopened.project.studioDrive?.savedFields?.[0];
    expect(entry?.field.obstacles[0]?.xMeters).toBe(wall.xMeters);
    expect(parseRoboticsWorldDocument({ ...reopened.project.world, ...entry }).ok).toBe(false);
    expect(parseRoboticsWorldDocument({ ...smaller, ...entry }).ok).toBe(true);
    expect(
      save({ ...snapshot, field: { ...snapshot.field, obstacles: [{ ...wall, xMeters: 1.19 }] } })
        .ok,
    ).toBe(false);
  });
  it('matches C++ lesson edits on the round robot without running stale source', () => {
    const ws = exampleWorkspace(
      studioExamples.find((e) => e.id === 'avoid')!,
      'round',
    );
    const source = generateStudioBlockCpp(ws);
    expect(source).toContain('sensors.distance()');
    const cppSource =
      '/* header */\n' +
      source.replace('sensors.distance()', 'sensors . distance( /* sensor */ )') +
      '\n// end\n';
    const project = {
      ...original,
      studioAssembly: { ...original.studioAssembly!, selected: 'round' as const },
      studioDrive: { ...original.studioDrive, mode: 'cpp' as const, cppSource, cppBlocks: ws },
    };
    const reopened = parseRoboticsProject(JSON.parse(JSON.stringify(project)));
    if (!reopened.ok) throw Error(reopened.message);
    const moving = createMechanicalSession(reopened.project)(200000).state;
    expect(moving.haltReason).toBeNull();
    expect(moving.leftRpm).toBeGreaterThan(0);
    const faster = cppSource.replace('"forward", 30', '"forward", 60');
    const changed = {
      ...reopened.project,
      studioDrive: { ...reopened.project.studioDrive!, cppSource: faster },
    };
    expect(createMechanicalSession(changed)(200000).state.leftRpm).toBeCloseTo(moving.leftRpm * 2);
    expect(generateStudioBlockCpp(ws)).toBe(source);
    expect(editedStudioLesson(ws, source.replace('"forward"', '"backward"'), true)).toBeDefined();
    expect(editedStudioLesson(ws, source.replace('"forward"', '"maybe"'), true)).toBeUndefined();
    expect(
      editedStudioLesson(ws, source.replace('motors.turn', '// motors.turn'), true),
    ).toBeUndefined();
    expect(() => editedStudioLesson(ws, source + '/* open', true)).toThrow();
    expect(() => editedStudioLesson(ws, source.replace('0.12', '1e9999'), true)).toThrow();
    expect(editedStudioLesson(ws, source + '\nother();', true)).toBeUndefined();
    expect(
      editedStudioLesson(ws, source.replace('sensors.distance()', 'sensors.other()'), true),
    ).toBeUndefined();
    expect(
      editedStudioLesson(ws, source.replace('sensors.distance()', 'sensors.distance(5)'), true),
    ).toBeUndefined();
    const py = generateStudioBlockPython(ws);
    expect(editedStudioLesson(ws, py.replace('\n    if', '\nif'), false)).toBeUndefined();
    const adjusted = editedStudioLesson(
      ws,
      '# motors.turn("right", 999)\n' + py.replace('0.12', '0.25'),
      false,
    );
    expect(generateStudioBlockPython(adjusted!)).toEqual(py.replace('0.12', '0.25'));
  });
  it('never runs a stale graph after editing the generated source', () => {
    const ws = exampleWorkspace(
      studioExamples.find((e) => e.id === 'avoid')!,
      'user',
    );
    const drive = {
      ...original.studioDrive,
      mode: 'python' as const,
      source: generateStudioBlockPython(ws),
      pythonBlocks: ws,
    };
    expect(isMechanical({ ...original, studioDrive: drive })).toBe(true);
    const edited = { ...original, studioDrive: { ...drive, source: 'motors.stop("all")' } };
    expect(isMechanical(edited)).toBe(true);
    expect(createMechanicalSession(edited)(200_000)).toMatchObject({
      finished: true,
      state: { leftRpm: 0, rightRpm: 0, pose: original.world.initialPose },
    });
  });
});

it.each([
  'campus-arm-articulated-v24',
  'campus-arm-parallel-v24',
  'arm-articulated',
  'arm-parallel',
  'arm-articulated-long',
])(
  'lifts, transports and releases a cube with %s',
  (id) => {
    const scene = studioScene(studioFields.find((f) => f.id === id)!);
    const result = openStudioTask(original, id, scene);
    if (!result.ok) throw Error(result.message);
    const run = createMechanicalSession(result.project);
    const before = run(0).state.bodies![0]!;
    let top = 0,
      after = before;
    let held = false;
    let finished = false;
    const lifted = new Set<string>();
    for (let us = 50000; us <= 38000000; us += 50000) {
      const step = run(us);
      after = step.state.bodies![0]!;
      if (step.state.grasp?.id) lifted.add(step.state.grasp.id);
      if (step.state.grasp?.id === before.id) {
        held = true;
        expect(step.state.grasp.forceN).toBeGreaterThanOrEqual(step.state.grasp.massKg * 9.81);
      }
      top = Math.max(top, after.elevationMeters ?? 0);
      if (step.finished) {
        expect(step.state.haltReason).toBeNull();
        expect(step.state.movingIn3D).toBe(false);
        for (const box of step.state.bodies!) {
          expect(lifted.has(box.id)).toBe(true);
          expect(box.elevationMeters).toBe(0);
        }
        finished = true;
        break;
      }
    }
    expect(finished).toBe(true);
    expect(held).toBe(true);
    expect(top).toBeGreaterThan(0.015);
    expect(
      Math.hypot(after.xMeters - before.xMeters, after.yMeters - before.yMeters),
    ).toBeGreaterThan(0.15);
    expect(after.elevationMeters).toBe(0);
    expect(result.project.world.field.bodies?.[0]?.xMeters).toBe(before.xMeters);
  },
  30000,
); // Simulate up to 38 s at the full solver rate on shared CI runners.
it.each(['arm-parallel-draw', 'arm-articulated-draw'])('marks a path with the pen for %s', (id) => {
  const scene = studioScene(studioFields.find((f) => f.id === id)!);
  const result = openStudioTask(original, id, scene);
  if (!result.ok) throw Error(result.message);
  const run = createMechanicalSession(result.project);
  expect(run(30000000).state.trail.length).toBeGreaterThan(10);
});

it('uses the current generated code if a different lesson was previously opened as text', () => {
  const ws = exampleWorkspace(
    studioExamples.find((e) => e.id === 'line')!,
    'user',
  );
  const old = exampleWorkspace(
    studioExamples.find((e) => e.id === 'avoid')!,
    'user',
  );
  const drive = {
    ...original.studioDrive,
    mode: 'python' as const,
    source: generateStudioBlockPython(ws),
    pythonBlocks: old,
    workspace: ws,
  };
  expect(isMechanical({ ...original, studioDrive: drive })).toBe(true);
});

it('sweeps the supported ball off the cup without changing the saved scene or moving a distant ball', () => {
  const scene = studioScene(studioFields.find((f) => f.id === 'pusher')!);
  const opened = openStudioTask(original, 'pusher', scene);
  if (!opened.ok) throw Error(opened.message);
  const project = opened.project,
    ball = project.world.field.balls[0]!;
  const run = createPusherSession(project);
  expect(run(70000).state.balls[0]?.xMeters).toBeCloseTo(ball.xMeters, 6);
  const result = run(2000000);
  expect(result.state.haltReason).toBeNull();
  expect(result.finished).toBe(true);
  expect(result.assembly.rovers?.user?.servoAngle).toBe(110);
  expect(
    Math.hypot(
      result.state.balls[0]!.xMeters - ball.xMeters,
      result.state.balls[0]!.yMeters - ball.yMeters,
    ),
  ).toBeGreaterThan(0.06);
  expect(createPusherSession(project)(0).state.balls[0]?.xMeters).toBe(ball.xMeters);
  const distant = {
    ...project,
    world: {
      ...project.world,
      field: { ...project.world.field, balls: [{ ...ball, xMeters: 0.25 }] },
    },
  };
  expect(createPusherSession(distant)(2000000).state.balls[0]?.xMeters).toBeCloseTo(0.25, 6);
});

const constant = (VALUE: number) => ({ shadow: { type: 'asa_number', fields: { VALUE } } });
function lesson(...steps: Record<string, unknown>[]) {
  const block = steps.reduceRight<Record<string, unknown> | null>(
    (after, b) => (after ? { ...b, next: { block: after } } : b),
    null,
  );
  return parseStudioBlockWorkspace({
    blocks: {
      languageVersion: 0,
      blocks: [
        { type: 'robot_start', id: 'studio-start', inputs: { DO: { block } } },
        { type: 'robot_forever', id: 'studio-forever' },
      ],
    },
  });
}
const waitFor = (seconds: number) => ({
  type: 'asa_wait',
  fields: { UNIT: 'SECONDS' },
  inputs: { TIME: constant(seconds) },
});
const printNumber = (type: string, options = {}) => ({
  type: 'lesson_serial_print',
  inputs: { TEXT: { block: { type, ...options } } },
});
it('uses the same SG90 sweep for a TT block and the push button', () => {
  const scene = studioScene(studioFields.find((f) => f.id === 'pusher')!);
  const opened = openStudioTask(original, 'pusher', scene);
  if (!opened.ok) throw Error(opened.message);
  const workspace = lesson({ type: 'lesson_servo', inputs: { ANGLE: constant(110) } }, waitFor(2));
  const project = {
    ...opened.project,
    studioDrive: { active: true, source: '', mode: 'blocks' as const, workspace },
  };
  const run = createMechanicalSession(project);
  expect(run(100000).assembly.rovers?.user?.servoAngle).toBe(50);
  const step = run(2000000);
  expect(step.assembly.rovers?.user?.servoAngle).toBe(110);
  expect(step.state.balls).toEqual(createPusherSession(opened.project)(2000000).state.balls);
});
it('executes motor feedback, geared lift and numeric output in the saved graph and both text views', () => {
  const workspace = lesson(
    { type: 'lesson_lift', inputs: { ANGLE: constant(22) } },
    waitFor(0.5),
    printNumber('lesson_lift_angle'),
    printNumber('lesson_lift_load'),
    printNumber('lesson_lift_blocked'),
    printNumber('lesson_motor_torque', { fields: { MOTOR: 'RIGHT' } }),
    printNumber('lesson_motor_slip', { fields: { MOTOR: 'LEFT' } }),
    printNumber('lesson_motor_rpm', { fields: { MOTOR: 'RIGHT' } }),
    printNumber('lesson_motor_power', { fields: { MOTOR: 'RIGHT' } }),
    printNumber('lesson_motor_angle', { fields: { MOTOR: 'LEFT' } }),
    printNumber('lesson_map', {
      inputs: {
        VALUE: constant(50),
        MIN: constant(0),
        MAX: constant(100),
        LOW: constant(0),
        HIGH: constant(10),
      },
    }),
    printNumber('lesson_logic_or', {
      inputs: {
        A: { block: { type: 'lesson_compare_eq', inputs: { A: constant(2), B: constant(2) } } },
        B: constant(0),
      },
    }),
    printNumber('lesson_abs', {
      inputs: {
        VALUE: { block: { type: 'lesson_math_mod', inputs: { A: constant(-9), B: constant(5) } } },
      },
    }),
  );
  const assembly = { version: 1 as const, selected: 'ev3' as const, arms: {} };
  for (const mode of ['blocks', 'python', 'cpp'] as const) {
    const python = generateStudioBlockPython(workspace),
      cpp = generateStudioBlockCpp(workspace);
    expect(cpp).toContain('motors.lift(22)');
    expect(python).toContain('motors.power("right")');
    const output: number[] = [];
    const run = createMechanicalSession(
      {
        ...original,
        world: { ...createStudioEmptyField(), robot: studioRobotGeometry(assembly) },
        studioAssembly: assembly,
        studioDrive: {
          active: true,
          source: python,
          cppSource: cpp,
          mode,
          workspace,
          cppBlocks: workspace,
          pythonBlocks: workspace,
        },
      },
      undefined,
      (v) => output.push(Number(v)),
    );
    run(600000);
    expect(output).toEqual([22, 0, 0, 0, 0, 0, 0, 0, 5, 1, 4]);
  }
});
it('cannot lift a heavy cube through a weak friction contact', () => {
  const id = 'arm-parallel';
  const opened = openStudioTask(original, id, studioScene(studioFields.find((f) => f.id === id)!));
  if (!opened.ok) throw Error(opened.message);
  const world = opened.project.world;
  const run = createMechanicalSession({
    ...opened.project,
    world: {
      ...world,
      field: {
        ...world.field,
        bodies: world.field.bodies!.map((b) => ({
          ...b,
          massKg: 0.6,
          contactFrictionCoefficient: 0.01,
        })),
      },
    },
  });
  let overloaded = false;
  for (let us = 0; us < 38000000; us += 5000) {
    const step = run(us);
    if (step.state.grasp?.overload) overloaded = true;
    expect(step.state.bodies![0]!.elevationMeters ?? 0).toBe(0);
    if (step.finished) break;
  }
  expect(overloaded).toBe(true);
});

describe('Studio v29 control and monitor palette', () => {
  const run = (ws: ReturnType<typeof lesson>, serial: number[] = []) => {
    const output: string[] = [];
    const sim = createLessonMachine(ws, {
      input: { keys: new Set(), serial },
      rpm: 140,
      mark: () => false,
      distance: () => 50,
      reflection: () => 1023,
      print: (v, newline) => output.push(v + (newline ? '↵' : '')),
    });
    for (let n = 0; n < 16; n++) {
      if (sim.step(0.005).finished) break;
    }
    return output;
  };
  it('counts down inclusively, checks a condition and preserves the generated program', () => {
    const ws = lesson({
      type: 'lesson_for',
      fields: { NAME: 'i', DIRECTION: 'DOWN' },
      inputs: {
        FROM: constant(3),
        TO: constant(1),
        DO: {
          block: {
            type: 'lesson_if',
            inputs: {
              CONDITION: { block: { type: 'lesson_boolean', fields: { VALUE: 'TRUE' } } },
              DO: { block: printNumber('lesson_var_get', { fields: { NAME: 'i' } }) },
            },
          },
        },
      },
    });
    expect(run(ws)).toEqual(['3↵', '2↵', '1↵']);
    for (const cpp of [false, true]) {
      const src = (cpp ? generateStudioBlockCpp : generateStudioBlockPython)(ws);
      const parsed = editedStudioLesson(ws, src, cpp);
      expect(run(parsed!)).toEqual(['3↵', '2↵', '1↵']);
    }
  });
  it('yields on every forever pass and repeats the seeded sequence on reset', () => {
    const ws = lesson({
      type: 'lesson_forever',
      inputs: {
        DO: {
          block: printNumber('lesson_random', { inputs: { MIN: constant(3), MAX: constant(5) } }),
        },
      },
    });
    const result = run(ws);
    expect(result).toHaveLength(16);
    expect(new Set(result)).toEqual(new Set(['3↵', '4↵', '5↵']));
    expect(run(ws)).toEqual(result);
  });
  it('reads bytes in order, distinguishes an empty queue, and honours text line endings', () => {
    const workspace = lesson(
      {
        type: 'lesson_write',
        fields: { ENDING: 'NONE' },
        inputs: { TEXT: { shadow: { type: 'asa_text', fields: { VALUE: 'EV3' } } } },
      },
      printNumber('lesson_available'),
      printNumber('lesson_read'),
      printNumber('lesson_read'),
      printNumber('lesson_read'),
    );
    expect(run(workspace, [65, 66])).toEqual(['EV3', '2↵', '65↵', '66↵', '-1↵']);
    expect(generateStudioBlockCpp(workspace)).toContain('Serial.print("EV3");');
    expect(generateStudioBlockPython(workspace)).toContain('Serial.available()');
  });
  it('rejects malformed or oversized ranges before starting a loop', () => {
    expect(() =>
      run(
        lesson({
          type: 'lesson_for',
          fields: { NAME: 'i', DIRECTION: 'UP' },
          inputs: { FROM: constant(0), TO: constant(12000) },
        }),
      ),
    ).toThrow(/границы/);
    expect(() =>
      run(lesson(printNumber('lesson_random', { inputs: { MIN: constant(2), MAX: constant(1) } }))),
    ).toThrow(/границы/);
  });
});
