import { describe, expect, it } from 'vitest';
import { createRoboticsRuntime } from '@asa-lab/robotics/runtime';
import { createRoboticsBall, createStudioEmptyField } from '@asa-lab/robotics/world-document';
import {
  createStudioMotion,
  studioRobotGeometry,
  createInitialRoboticsProject,
  generateStudioBlockCpp,
  generateStudioBlockPython,
  prepareStudioDriveProject,
  STUDIO_DRIVE_EXAMPLES,
  STUDIO_EV3_MARK_EXAMPLE,
  STUDIO_SONAR_DRIVE_EXAMPLE,
  studioExampleWorkspace,
} from '@asa-lab/robotics/document';

const python = (source: string) => ({ active: true, source });

describe('Studio kinematic wheel drive', () => {
  it.each(['round', 'ev3'] as const)(
    'drives %s into a ball, transfers motion and resets the same authored course',
    (selected) => {
      const field = createStudioEmptyField();
      const ball = createRoboticsBall('ball-test', { xMeters: 0.6, yMeters: 0.55 });
      const world = {
        ...field,
        robot: studioRobotGeometry({ version: 1, selected, arms: {} }),
        field: { ...field.field, balls: [ball] },
      };
      const runtime = createRoboticsRuntime(world);
      const motion = createStudioMotion(
        python('motors.wheels(70, 70)\nwait(2.2)\nmotors.stop()\nwait(1)'),
        selected,
      );
      const starting = runtime.read();
      for (let i = 0; i <= 600; i++) {
        const { leftRpm, rightRpm } = motion.step(i === 0 ? 0 : 0.005, 999);
        const frame = runtime.advance({ atMicroseconds: i * 5000, leftRpm, rightRpm });
        if (i === 100) {
          expect(frame.pose.yMeters).toBeGreaterThan(starting.pose.yMeters);
          expect(frame.balls[0]!.yMeters).toBeCloseTo(ball.yMeters, 6);
        }
      }
      const final = runtime.read();
      expect(final.haltReason).toBeFalsy();
      expect(final.leftRpm).toBe(0);
      expect(final.balls[0]!.yMeters).toBeGreaterThan(ball.yMeters + 0.2);
      expect(final.balls[0]!.yMeters).toBeGreaterThan(final.pose.yMeters);
      expect(createRoboticsRuntime(world).read()).toEqual(starting);
    },
  );
  it.each([
    ['ev3', 160],
    ['round', 140],
  ] as const)('uses the %s limit and re-samples the field at the end of wait()', (model, limit) => {
    const run = createStudioMotion(python(STUDIO_SONAR_DRIVE_EXAMPLE), model);
    const moving = { leftRpm: limit / 4, rightRpm: limit / 4, finished: false };
    expect(run.step(0, 999)).toEqual(moving);
    expect(run.step(0.059999, 34)).toEqual(moving);
    expect(run.step(0.000001, 60)).toEqual({ leftRpm: 0, rightRpm: 0, finished: false });
    expect(run.step(0.06, 61)).toEqual(moving);
  });

  it('reads S3 once per active tick and combines colour, markings and sonar', () => {
    const run = createStudioMotion(
      python(`def loop():
    if sensors.distance_cm() > 20:
        if sensors.on_mark():
            if sensors.color() == "#AAbBcc": # red, green, blue
                motors.turn("left", 25)
            else:
                motors.turn("right", 25)
        else:
            motors.wheels(50, 50)
    else:
        motors.stop()
    wait(0.01)`),
      'ev3',
    );
    let reads = 0;
    const read = () => {
      reads++;
      return { kind: 'mark' as const, color: '#aabbCC' };
    };
    expect(run.step(0, 999, read)).toMatchObject({ leftRpm: -40, rightRpm: 40 });
    expect(run.step(0.005, 999, read).leftRpm).toBe(-40);
    expect(run.step(0.005, 10, read).leftRpm).toBe(0);
    expect(reads).toBe(1);
    expect(run.step(0.01, 999, () => ({ kind: 'floor', color: '#aabbcc' })).leftRpm).toBe(80);
    expect(run.step(0.01, 999, () => ({ kind: 'mark', color: '#00ff00' })).leftRpm).toBe(40);
  });

  it('compares the floor colour independently from the presence of marks', () => {
    const code = STUDIO_EV3_MARK_EXAMPLE.replace(
      'sensors.on_mark()',
      "sensors.color() != '#ffffff'",
    );
    const run = createStudioMotion(python(code), 'ev3');
    expect(run.step(0, 999, () => ({ kind: 'mark', color: '#FFFFFF' })).leftRpm).toBe(24);
    expect(run.step(0.01, 999, () => ({ kind: 'floor', color: '#ff00ff' })).leftRpm).toBe(0);
    expect(() => run.step(0.01, 999, () => ({ kind: 'outside' }))).toThrow(/S3/);
  });

  it('rejects S3 on N20 and TT instead of inventing a colour', () => {
    const studioDrive = python(STUDIO_EV3_MARK_EXAMPLE);
    expect(() => createStudioMotion(studioDrive, 'round')).toThrow(/S3.*EV3/);
    expect(
      prepareStudioDriveProject({ ...createInitialRoboticsProject(), studioDrive }),
    ).toMatchObject({
      ok: false,
      message: expect.stringMatching(/S3.*EV3/),
    });
    const run = createStudioMotion(studioDrive, 'ev3');
    expect(() => run.step(0, 999)).toThrow(/S3/);
  });

  it.each([
    'sensors.on_mark(1)',
    'sensors.color() == #ff0000',
    'sensors.color() == "#fff"',
    'sensors.color() = "#018faa"',
    'sensors.color() == "#ff0000" or motors.stop()',
  ])('reports the line and S3 syntax for %s', (condition) => {
    const code = `def loop():\n    if ${condition}:\n        motors.stop()`;
    expect(() => createStudioMotion(python(code), 'ev3')).toThrow(/Строка 2.*S3.*sensors.color/);
  });

  it('handles signed wheels, independent stops, setup and top-level implicit stop', () => {
    const run = createStudioMotion(
      python('motors.wheels(-75,40)\nwait(.5)\nmotors.stop("right")\nwait(.5)'),
      'round',
    );
    expect(run.step(0, 15)).toEqual({ leftRpm: -105, rightRpm: 56, finished: false });
    expect(run.step(0.5, 15)).toEqual({ leftRpm: -105, rightRpm: 0, finished: false });
    expect(run.step(0.5, 15)).toEqual({ leftRpm: 0, rightRpm: 0, finished: true });
    const idle = createStudioMotion(
      python('def setup():\n  motors.set("left","backward",50)\ndef loop():\n  pass'),
      'ev3',
    );
    expect(idle.step(1, 15)).toEqual({ leftRpm: -80, rightRpm: 0, finished: false });
  });

  it('runs bounded nested repeats and branches without flattening print strings into commands', () => {
    const run = createStudioMotion(
      python(
        [
          'for _ in range(2):',
          '    if sensors.distance_cm() <= 20:',
          '        motors.turn("left", 60)',
          '    else:',
          '        motors.turn("right", 60)',
          '    print("} else {")',
          '    wait(0.3)',
        ].join('\n'),
      ),
      'round',
    );
    expect(run.step(0, 20)).toEqual({ leftRpm: -84, rightRpm: 84, finished: false });
    expect(run.step(0.3, 21)).toEqual({ leftRpm: 84, rightRpm: -84, finished: false });
    expect(run.step(0.3, 21).finished).toBe(true);
  });

  it.each(STUDIO_DRIVE_EXAMPLES)('agrees across blocks, Python and C++ for $id', (example) => {
    const workspace = studioExampleWorkspace(example);
    const a = createStudioMotion({ ...python(''), mode: 'blocks', workspace }, 'ev3');
    const b = createStudioMotion(python(generateStudioBlockPython(workspace)), 'ev3');
    const c = createStudioMotion(
      { ...python(''), mode: 'cpp', cppSource: generateStudioBlockCpp(workspace) },
      'ev3',
    );
    let moved = false;
    for (let i = 0; i < 80; i++) {
      const dt = i === 0 ? 0 : 0.4;
      const frame = a.step(dt, 999);
      if (frame.leftRpm || frame.rightRpm) moved = true;
      expect(b.step(dt, 999)).toEqual(frame);
      expect(c.step(dt, 999)).toEqual(frame);
    }
    expect(moved).toBe(true);
    expect(a.step(0, 999).leftRpm).toBe(0);
  });

  it('validates unsupported commands, powers, intervals, and input values', () => {
    for (const text of [
      'motors.wheels(101,0)',
      'wait(-1)',
      'do_something()',
      'motors.turn("left", NaN)',
    ]) {
      expect(() => createStudioMotion(python(text), 'round')).toThrow();
    }
    expect(() =>
      createStudioMotion(
        { ...python(''), mode: 'cpp', cppSource: 'void loop(){ unrecognised(); }' },
        'ev3',
      ),
    ).toThrow();
    expect(() => createStudioMotion({ ...python(''), mode: 'blocks' }, 'ev3')).toThrow();
    const run = createStudioMotion(python('wait(1)'), 'round');
    expect(() => run.step(-1, 15)).toThrow();
    expect(() => run.step(0.1, Number.NaN)).toThrow();
    expect(() => run.step(Number.POSITIVE_INFINITY, 15)).toThrow();
    expect(run.step(1, 15).finished).toBe(true);
  });

  it('halts excessive zero-delay command nests instead of blocking the main thread', () => {
    const run = createStudioMotion(
      python('for _ in range(1000):\n  for _ in range(1000):\n    motors.wheels(99,99)'),
      'round',
    );
    expect(() => run.step(0, 999)).toThrow(/Добавьте ожидание/);
    expect(run.step(0, 999)).toEqual({ leftRpm: 0, rightRpm: 0, finished: true });
  });
});
