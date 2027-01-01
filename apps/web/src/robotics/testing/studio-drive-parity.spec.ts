import { describe, expect, it } from 'vitest';
import { prepareTrack } from '../../guest/robotProject';
import {
  createStudioRoboticsProject,
  generateStudioBlockCpp,
  generateStudioBlockPython,
  generateStudioSimple,
  hasLessonBlocks,
  studioRobotGeometry,
  type StudioDriveProgram,
} from '@asa-lab/robotics/document';
import {
  parseRoboticsProject,
  toRoboticsWebProject,
  type RoboticsProject,
} from '../robotics-project';
import { createStudioEmptyField, setRoboticsPhysicsMode } from '../world';
import { studioMotorSupply } from '../studio-dynamics';
import { exampleWorkspace, studioExamples } from '../studio-lessons';
import { parseStudioText } from '../studio-text';
import { createMechanicalSession, isMechanical } from '../use-mechanical-playback';

const models = ['user', 'round', 'ev3'] as const;
const modes = ['blocks', 'cpp', 'python'] as const;
const forward = studioExamples.find((e) => e.id === 'v24-forward-time')!;
const field = createStudioEmptyField();
const start = { xMeters: 0.6, yMeters: 0.2, headingRadians: Math.PI / 2 };
function project(
  selected: (typeof models)[number],
  program: StudioDriveProgram,
  physics: 'spatial' | 'dynamic' = 'spatial',
): RoboticsProject {
  const studioAssembly = { version: 1, selected, arms: {} } as const;
  return {
    ...toRoboticsWebProject(createStudioRoboticsProject()),
    studioAssembly,
    world: {
      ...setRoboticsPhysicsMode(field, physics),
      robot: studioRobotGeometry(studioAssembly),
      initialPose: start,
    },
    studioDrive: program,
  };
}
function fromText(source: string) {
  return project('user', { active: true, mode: 'python', source });
}
const run = (p: RoboticsProject) => createMechanicalSession(p)(5_000_000);
const forwardCm = (result: ReturnType<typeof run>) =>
  100 * (result.state.pose.yMeters - start.yMeters);

describe('One program clock and motor model per Studio run', () => {
  // Both 50 cm cases run three editors on a shared CI worker. Its timeout
  // is independent of the 5 s timed trace and the 12 s encoder deadline.
  const threeEditorTimeoutMs = 20_000;
  describe.each(['spatial', 'dynamic'] as const)('50 cm in %s', (physics) => {
    it.each(models)(
      'uses the original timed example to travel 50 cm on %s',
      (selected) => {
        const workspace = exampleWorkspace(forward, selected);
        const source = generateStudioSimple(workspace, false);
        const cppSource = generateStudioSimple(workspace, true);
        // No saved blocks to help the text parser. Keep the two v29 durations
        // independent of the simulator's actual velocity and final position.
        if (selected === 'user') expect(source).toContain('wait(2.7914826680777445)');
        if (selected === 'round') expect(source).toContain('wait(2.9130409523831964)');
        const traces = modes.map((mode) => {
          const program =
            mode === 'blocks'
              ? { mode, workspace, source: '' }
              : mode === 'cpp'
                ? { mode, cppSource, source: '' }
                : { mode, source };
          const p = project(selected, { active: true, ...program }, physics);
          expect(isMechanical(p)).toBe(true);
          const runner = createMechanicalSession(p);
          const trace = [0, 50_000, 800_000, 2_000_000, 3_100_000, 5_000_000].map((t) => runner(t));
          const last = trace.at(-1)!;
          expect(last.finished).toBe(true);
          expect(last.state.haltReason).toBeFalsy();
          expect(Math.abs(forwardCm(last) - 50)).toBeLessThan(physics === 'spatial' ? 0.25 : 1);
          expect(Math.abs(last.state.pose.xMeters - start.xMeters)).toBeLessThan(0.002);
          for (const wheel of [last.state.drive?.left, last.state.drive?.right])
            expect(Math.abs(wheel!.rpm)).toBeLessThanOrEqual(0.1);
          expect(run(p)).toEqual(last);
          return trace.map(({ state: s }) => [s.atMicroseconds, s.pose, s.drive]);
        });
        expect(traces[1]).toEqual(traces[0]);
        expect(traces[2]).toEqual(traces[0]);
      },
      threeEditorTimeoutMs,
    );
  });
  it.each(models)(
    'uses encoders for a hand-written 50 cm move on %s',
    (selected) => {
      const source = 'power(35)\ngo(50)\nstop()';
      const workspace = parseStudioText(source, false);
      const results = modes.map((mode) =>
        createMechanicalSession(
          project(selected, {
            mode,
            active: true,
            workspace,
            source,
            cppSource: 'power(35); go(50); stop();',
          }),
        )(12_000_000),
      );
      for (const result of results) {
        expect(result.finished).toBe(true);
        expect(result.state.haltReason).toBeFalsy();
        expect(Math.abs(forwardCm(result) - 50)).toBeLessThan(0.25);
      }
      expect(results[0].state.pose).toEqual(results[1].state.pose);
      expect(results[0].state.pose).toEqual(results[2].state.pose);
    },
    threeEditorTimeoutMs,
  );
  it('keeps unplugged and disabled blocks inert, even in the forever stack', () => {
    const workspace = exampleWorkspace(forward, 'user');
    const p = project('user', { active: true, mode: 'blocks', source: 'drive(-35)', workspace });
    const reference = run(p);
    workspace.blocks.blocks.push({ type: 'lesson_millis', id: 'orphan' });
    workspace.blocks.blocks[1]!.inputs = {
      DO: { block: { type: 'lesson_wheel', enabled: false, fields: { MOTOR: 'RIGHT' } } },
    };
    expect(hasLessonBlocks(workspace)).toBe(false);
    expect(run(p)).toEqual(reference);
  });
  it('checks the direction selector separately from signed wheel powers', () => {
    const workspace = parseStudioText('drive(40)\nwait(1)\nstop()', false);
    const speed = workspace.blocks.blocks[0]!.inputs!.DO!.block!.inputs!.SPEED!.block!.fields!;
    const p = project('user', { active: true, mode: 'blocks', workspace, source: '' });
    for (const invalid of [-1, 101]) {
      speed.VALUE = invalid;
      expect(() => createMechanicalSession(p)).toThrow(/от 0 до 100/);
    }
    speed.VALUE = 42;
    expect(forwardCm(run(p))).toBeGreaterThan(10);
    expect(() => createMechanicalSession(fromText('wheels(-101, 100)'))).toThrow(/от -100 до 100/);
    for (const cpp of [false, true]) {
      for (const command of ['drive(-42)', 'drive(1, -42)', 'spin(-42)', 'wheels(-42, 42)']) {
        const text = command + (cpp ? ';' : '');
        const graph = parseStudioText(text, cpp);
        expect(generateStudioSimple(graph, cpp).trim()).toBe(text);
        const first = createMechanicalSession(
          project('user', {
            active: true,
            mode: cpp ? 'cpp' : 'python',
            source: text,
            cppSource: text,
          }),
        )(0);
        expect(first.state.leftRpm).toBe(-84);
        expect(first.state.rightRpm).toBe(
          command === 'drive(-42)' ? -84 : command.startsWith('drive') ? 0 : 84,
        );
      }
    }
  });
  it('keeps Arduino independent and never executes a stale stack after a text error', () => {
    const workspace = exampleWorkspace(forward, 'user');
    for (const mode of ['python', 'cpp'] as const)
      for (const text of ['wait(', 'motors.wheels(101,0)', 'wait(-1)']) {
        const p = project('user', {
          active: true,
          mode,
          source: text,
          cppSource: text + ';',
          workspace,
        });
        expect(isMechanical(p)).toBe(true);
        expect(() => createMechanicalSession(p)).toThrow();
        expect(isMechanical({ ...p, studioDrive: { ...p.studioDrive!, active: false } })).toBe(
          false,
        );
      }
  });
  it('models a real ramp, dead zone, braking and changes in load, power and battery', () => {
    const p = fromText('drive(35)\nwait(1)\nstop()');
    const runner = createMechanicalSession(p);
    const rpm = (us: number) => runner(us).state.drive!.left.rpm;
    const early = rpm(50_000),
      cruise = rpm(500_000),
      braking = rpm(1_050_000);
    expect(early).toBeGreaterThan(0);
    expect(cruise).toBeGreaterThan(early);
    expect(braking).toBeGreaterThan(0);
    expect(braking).toBeLessThan(cruise);
    const displacement = forwardCm(runner(2_000_000));
    expect(displacement).toBeGreaterThan(15);
    expect(displacement).toBeLessThan(20);
    const heavy = { ...p, world: { ...p.world, physics: { ...p.world.physics!, robotMassKg: 1 } } };
    const cells = {
      ...p,
      studioAssembly: {
        ...p.studioAssembly!,
        rovers: { user: { parts: { battery: 'battery-4aa' } } },
      },
    };
    expect(forwardCm(run(heavy))).toBeLessThan(displacement - 0.5);
    expect(forwardCm(run(cells))).toBeLessThan(displacement - 2);
    const drive = (n: number) => {
      const trial = fromText('drive(' + n + ')\nwait(1)\nstop()');
      // Both directions need more clearance than the default 10 cm to the rear wall.
      const offset = 0.4;
      return (
        forwardCm(
          run({
            ...trial,
            world: { ...trial.world, initialPose: { ...start, yMeters: start.yMeters + offset } },
          }),
        ) -
        100 * offset
      );
    };
    expect(Math.abs(drive(6))).toBeLessThan(0.01);
    expect(drive(70)).toBeGreaterThan(2 * displacement);
    expect(drive(-35)).toBeCloseTo(-displacement, 1);
    const againstWall = forwardCm(run(fromText('drive(-35)\nwait(1)\nstop()')));
    expect(againstWall).toBeLessThan(-5);
    expect(againstWall).toBeGreaterThan(-11);
    expect(
      studioMotorSupply({
        version: 1,
        selected: 'round',
        arms: {},
        rovers: { round: { parts: { battery: 'battery-holder-9v-open' } } },
      }),
    ).toBe(9);
  });
  it('keeps an immediate power switch on in all editors and brakes at a timed end', () => {
    for (const mode of modes) {
      const workspace = parseStudioText('drive(40)', false);
      const runner = createMechanicalSession(
        project('user', {
          active: true,
          mode,
          workspace,
          source: generateStudioSimple(workspace, false),
          cppSource: generateStudioSimple(workspace, true),
        }),
      );
      expect(runner(0).finished).toBe(false);
      expect(forwardCm(runner(500_000))).toBeGreaterThan(5);
      const timed = parseStudioText('drive(40)\nwait(0.5)', false);
      expect(
        run(
          project('user', {
            active: true,
            mode,
            workspace: timed,
            source: generateStudioSimple(timed, false),
            cppSource: generateStudioSimple(timed, true),
          }),
        ).finished,
      ).toBe(true);
    }
  });
  it('preserves imported C++ setup, comments, strings and qualified calls', () => {
    const output: string[] = [];
    const code =
      'void setup(){ Serial.begin(19200); /* start }\n */ motors . wheels(40,40); wait(0.2); show("/* x */"); }';
    const p = project('user', { active: true, mode: 'cpp', source: '', cppSource: code });
    const result = createMechanicalSession(p, undefined, (v) => output.push(v))(500_000);
    expect(result.finished).toBe(false);
    expect(forwardCm(result)).toBeGreaterThan(5);
    expect(output).toEqual(['/* x */']);
    expect(() => parseStudioText('drive(10);\n/* unfinished', true)).toThrow(/Строка 2/);
  });
  it('accepts positive unsigned serial rates only in imported C++ programs', () => {
    for (const rate of ['1', '9600', '115200', '4294967295'])
      expect(() => parseStudioText('Serial.begin(' + rate + ');', true)).not.toThrow();
    for (const rate of ['0', '-1', '1.5', '4294967296', '"9600"', 'n'])
      expect(() => parseStudioText('Serial.begin(' + rate + ');', true)).toThrow();
    expect(() => parseStudioText('Serial.begin(9600)', false)).toThrow();
  });
  it('runs the longest guest track with a sonar without changing saved workspace limits', () => {
    const route = prepareTrack(['drive(4)\n'.repeat(30), 20, 0, 1, 1, 1, '', 45, 5]);
    const p = toRoboticsWebProject(route.document);
    const start = p.world.initialPose;
    const result = createMechanicalSession(p)(500_000);
    expect(result.state.haltReason).toBeFalsy();
    expect(
      Math.hypot(
        result.state.pose.yMeters - start.yMeters,
        result.state.pose.xMeters - start.xMeters,
      ),
    ).toBeGreaterThan(0.01);
  });
  it('accepts both public exports of each wheeled example without its workspace', () => {
    for (const example of studioExamples.filter((e) => e.family !== 'arm'))
      for (const model of ['user', 'round'] as const) {
        const ws = exampleWorkspace(example, model);
        for (const cpp of [true, false]) {
          const full = (cpp ? generateStudioBlockCpp : generateStudioBlockPython)(ws);
          for (const text of [full, generateStudioSimple(ws, cpp)])
            expect(() => parseStudioText(text, cpp), model + ' ' + example.id).not.toThrow();
        }
      }
  });
});

describe('One EV3 transfer with feedback from the physical fork', () => {
  // A small isolated stand with the same clearances as the loading bay.
  // The program has to bridge the initial gap before raising the load.
  const source =
    'lift(0)\nwait(0.3)\ndrive(12)\nwait(0.2)\nstop()\nlift(70)\nwait(0.4)\n' +
    'if 0 < load() < 100 and not stuck() and height() >= 60:\n' +
    '    drive(45)\n    wait(0.7)\n    stop()\n    wait(0.4)\n    lift(0)\n    wait(0.5)';
  const graph = parseStudioText(source, false);
  const cppSource = generateStudioSimple(graph, true);
  const workspace = parseStudioText(cppSource, true);
  const assembly = { ...createStudioRoboticsProject().studioAssembly!, selected: 'ev3' as const };
  const robot = studioRobotGeometry(assembly);
  function transfer(massKg: number, program: StudioDriveProgram) {
    const cube = {
      id: 'cube',
      kind: 'box' as const,
      widthMeters: 0.04,
      depthMeters: 0.04,
      heightMeters: 0.04,
      xMeters: 0.6 + robot.bodyLengthMeters / 2 + 0.023,
      yMeters: 0.5,
      headingRadians: 0,
      contactFrictionCoefficient: 0.5,
      slidingFrictionCoefficient: 0.3,
      restitution: 0,
      massKg,
    };
    const table = {
      ...cube,
      id: 'table',
      xMeters: 0.965,
      widthMeters: 0.2,
      depthMeters: 0.2,
      fixed: true,
      massKg: 3,
    };
    const base = toRoboticsWebProject(
      createStudioRoboticsProject(setRoboticsPhysicsMode(field, 'spatial')),
    );
    const restored = parseRoboticsProject(
      JSON.parse(
        JSON.stringify({
          ...base,
          studioAssembly: assembly,
          studioDrive: program,
          world: {
            ...base.world,
            robot,
            initialPose: { xMeters: 0.6, yMeters: 0.5, headingRadians: 0 },
            field: { ...base.world.field, balls: [], bodies: [cube, table] },
          },
        }),
      ),
    );
    if (!restored.ok) throw Error(restored.message);
    const step = createMechanicalSession(restored.project);
    return [0, 950_000, 1_400_000, 2_100_000, 3_000_000].map((t) => step(t));
  }
  it.each([0.06, 0.4])(
    'transfers %s kg only when lifted, in all editors after reopening',
    (massKg) => {
      expect(cppSource).toContain('0 < load() && load() < 100');
      // Keep text sessions independent of any previous block graph.
      const blocks = transfer(massKg, { active: true, mode: 'blocks', source: '', workspace });
      for (const other of [
        transfer(massKg, { active: true, mode: 'cpp', source: '', cppSource }),
        transfer(massKg, { active: true, mode: 'python', source }),
        transfer(massKg, {
          active: true,
          mode: 'python',
          source: generateStudioSimple(workspace, false),
        }),
      ])
        expect(other).toEqual(blocks);
      const raised = blocks[1]!.state;
      const final = blocks.at(-1)!;
      expect(final.finished).toBe(true);
      expect(final.state.haltReason).toBeNull();
      const cargo = final.state.bodies!.find((b) => b.id === 'cube')!;
      if (massKg === 0.06) {
        expect(raised.drive!.lift).toMatchObject({ carried: 'cube', degrees: 70, loadKg: massKg });
        expect(blocks[2]!.state.drive!.lift!.carried).toBe('cube');
        const fork = final.state.drive!.lift!;
        expect(fork.carried).toBeUndefined();
        expect(fork.loadKg).toBe(0);
        expect(fork.degrees).toBe(fork.target);
        const theta = (fork.degrees * Math.PI) / 180;
        expect(0.0684 * Math.sin(theta) + 0.03013 * (1 - Math.cos(theta))).toBeCloseTo(0.04, 2);
        expect(Math.abs(cargo.xMeters - 0.965)).toBeLessThan(0.08);
        expect(cargo.spatial!.centerZMeters).toBeCloseTo(0.06, 4);
      } else {
        expect(raised.drive!.lift).toMatchObject({ blocked: true, degrees: 0, loadKg: massKg });
        expect(final.state.pose.xMeters).toBeLessThan(0.62);
        expect(cargo.spatial!.centerZMeters).toBeCloseTo(0.02, 4);
      }
    },
  );
});
