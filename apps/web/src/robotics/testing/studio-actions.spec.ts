import { describe, it, expect } from 'vitest';
import {
  generateStudioSimple,
  createStudioBlockWorkspace,
  createStudioRoboticsProject,
  studioRobotGeometry,
  parseStudioBlockWorkspace,
  createLessonMachine,
} from '@asa-lab/robotics/document';
import {
  availableCommands,
  blockTemplate,
  isValue,
  shortCommands,
  simplePalette,
  hardwareChoices,
  choices,
} from '../studio-actions';
import { parseStudioText, extendedStudioText } from '../studio-text';
import { parseArmText } from '../studio-arm-text';
import { exampleWorkspace, studioExamples } from '../studio-lessons';
import { toRoboticsWebProject, parseRoboticsProject } from '../robotics-project';
import { createMechanicalSession } from '../use-mechanical-playback';
import {
  createStudioEmptyField,
  measureRoboticsDistance,
  createRoboticsWorldState,
} from '../world';
import { studioArmConfig } from '../studio-arm-config';
import { readArmSensor } from '../studio-arm-sensors';
import { sensorBlocks } from '../studio-sensor-blocks';
import { createCopy, standardAssembly, updateRover } from '../studio-garage';
import { connectedPorts, liftAvailable, pusherAvailable, sampleInstrument } from '../studio-simple';

type Block = ReturnType<typeof createStudioBlockWorkspace>['blocks']['blocks'][number];
const sensors = {
  input: { keys: new Set(['ArrowUp']), pointer: { x: 3, y: 7 } },
  mark: () => false,
  reflection: (i: number) => (i === 1 ? 150 : 700),
  distance: (n = 1) => n * 10,
  rpm: 160,
};
describe('Studio simple palette', () => {
  const wheels = {
    arm: false,
    ev3: false,
    tt: true,
    ping: false,
    lineCount: 2,
    rear: 0,
    distanceSensor: true,
    colorSensor: false,
    hasSerial: true,
    axes: 0,
  };
  it('only offers motor primitives, current sensors and meaningful defaults', () => {
    expect(simplePalette(wheels, 'Движение').flat()).toEqual([
      'robot_motors',
      'robot_motor',
      'robot_wheels',
      'robot_turn',
      'robot_motor_stop',
      'lesson_power',
      'lesson_wheel',
      'lesson_servo',
    ]);
    expect(
      simplePalette({ ...wheels, ports: [] }, 'Датчики')
        .flat()
        .filter((t) => /range|distance|pin|available|read$/.test(t) && t !== 'lesson_servo_read'),
    ).toEqual([]);
    expect(simplePalette({ ...wheels, ports: [3] }, 'Датчики').flat()).toContain('lesson_range');
    expect(simplePalette({ ...wheels, arm: true }, 'Движение').flat()).not.toContain(
      'lesson_wheel',
    );
    for (const cpp of [true, false]) {
      const keys = shortCommands({ ...wheels, ports: [3] }, cpp)
        .map(([s]) => s)
        .join(' ');
      expect(keys).toContain('dist(3)');
      expect(keys).not.toMatch(
        /\b(?:go|back|left|right|go_s|back_s|left_s|right_s|pwm|pin|read|ready|adc)\(|dist\(1\)/,
      );
    }
    for (const type of ['lesson_if', 'lesson_if_else', 'lesson_while'] as const)
      expect(blockTemplate(type)).toMatchObject({
        inputs: { CONDITION: { shadow: { type: 'lesson_boolean' } } },
      });
  });
  it.each([true, false])('offers runnable keyboard drive templates (C++ %s)', (cpp) => {
    const available = shortCommands(wheels, cpp).filter(([text]) => /^(?:if|while)\b/.test(text));
    expect(available).toHaveLength(2);
    for (const [text] of available) {
      const workspace = parseStudioText(text, cpp);
      const keys = new Set<string>();
      const sim = createLessonMachine(workspace, {
        input: { keys },
        rpm: 200,
        allowKeyBindings: true,
        distance: () => 0,
        mark: () => false,
        reflection: () => 0,
      });
      expect(sim.step(0)).toMatchObject({ leftRpm: 0, rightRpm: 0, finished: false });
      keys.add('ArrowUp');
      expect(sim.step(0.02)).toMatchObject({ leftRpm: 80, rightRpm: 80 });
      keys.clear();
      expect(sim.step(0.02)).toMatchObject({ leftRpm: 0, rightRpm: 0 });
    }
  });
  it.each(['user', 'round', 'ev3'] as const)(
    'uses the installed lift on the saved %s without borrowing EV3 sensors',
    (selected) => {
      const base = toRoboticsWebProject(createStudioRoboticsProject());
      const defaultAssembly = { ...base.studioAssembly!, selected };
      const installed =
        selected === 'ev3'
          ? defaultAssembly
          : updateRover(createCopy(defaultAssembly, 'Погрузчик', selected, false), selected, {
              ...defaultAssembly.rovers?.[selected],
              liftKit: 'gripper',
            });
      const saved = parseRoboticsProject(
        JSON.parse(
          JSON.stringify({
            ...base,
            studioAssembly: installed,
            world: { ...base.world, robot: studioRobotGeometry(installed) },
          }),
        ),
      );
      if (!saved.ok) throw Error(saved.message);
      const { studioAssembly: assembly, world } = saved.project;
      const state = createRoboticsWorldState(world);
      const live = { assembly, world, state, distance: measureRoboticsDistance(world, state.pose) };
      const h = {
        ...wheels,
        tt: selected === 'user',
        ev3: selected === 'ev3',
        lift: liftAvailable(assembly),
        pusher: pusherAvailable(live),
      };
      expect(h.lift).toBe(true);
      expect(h.pusher).toBe(false);
      expect(simplePalette(h, 'Движение').flat()).not.toContain('lesson_servo');
      expect(simplePalette(h, 'Движение').flat()).toContain('lesson_lift');
      const readings = simplePalette(h, 'Датчики').flat();
      expect(readings).toEqual(
        expect.arrayContaining(['lesson_lift_angle', 'lesson_lift_load', 'lesson_lift_blocked']),
      );
      expect(readings.includes('lesson_ev3_color')).toBe(h.ev3);
      expect(sampleInstrument(live, 'lesson_lift_angle', () => '', 0)).toBe(
        selected === 'ev3' ? '105°' : '105 мм',
      );
      expect(sampleInstrument(live, 'lesson_lift_load', () => '', 0)).toBe('0 г');
      expect(sampleInstrument(live, 'lesson_lift_blocked', () => '', 0)).toBe('Нет');
      for (const cpp of [true, false]) {
        const keys = shortCommands(h, cpp)
          .map(([code]) => code)
          .join(' ');
        expect(keys).toContain('lift(0)');
        expect(keys).not.toContain('push(');
        expect(keys).toContain('show(load())');
        expect(keys).toContain('show(height())');
        expect(keys).toContain('show(stuck())');
        expect(keys.includes('show(mark())')).toBe(h.ev3);
      }
      const switched = standardAssembly(assembly!);
      if (selected === 'ev3') expect(liftAvailable(switched)).toBe(true);
      else {
        expect(liftAvailable(switched)).toBe(false);
        expect(
          sampleInstrument({ ...live, assembly: switched }, 'lesson_lift_angle', () => '', 0),
        ).toBe('Подъёмник не установлен');
      }
      const bare = { ...h, lift: false, ev3: false };
      for (const category of ['Движение', 'Датчики'] as const)
        expect(
          simplePalette(bare, category)
            .flat()
            .some((type) => type.startsWith('lesson_lift')),
        ).toBe(false);
      for (const cpp of [true, false])
        expect(
          shortCommands(bare, cpp)
            .map(([code]) => code)
            .join(' '),
        ).not.toMatch(/\b(?:lift|load|height|stuck)\(/);
    },
  );
  it('only offers connected hardware while keeping numeric arguments editable', () => {
    const h = { ...wheels, ports: [2, 4], rear: 1 };
    const options = (code: string) =>
      hardwareChoices(h, code, code.lastIndexOf('(') + 1)?.options.map(([value]) => value);
    expect(options('wheel(1, 90)')).toEqual([1, 2]);
    expect(options('drive(1, 40)')).toEqual([1, 2]);
    expect(options('drive(40)')).toBeUndefined();
    expect(options('show(line(1))')).toEqual([1, 2, 4]);
    expect(options('show(dist(2))')).toEqual([2, 4]);
    expect(shortCommands(h, false).filter(([code]) => code.includes('dist('))).toHaveLength(1);
  });
  it('samples the selected live socket and distinguishes unplugged sensors from zero', () => {
    const base = createStudioRoboticsProject(createStudioEmptyField());
    const left = {
      owner: 'user',
      port: 2 as const,
      sensor: 'hc-sr04' as const,
      forward: 0,
      left: 0.07,
      height: 0.08,
      angle: Math.PI / 2,
      enabled: true,
    };
    const world = {
      ...base.world,
      initialPose: { ...base.world.initialPose, headingRadians: 0, yMeters: 1.8 },
      rangeMounts: [left, { ...left, port: 3 as const, enabled: false }],
    };
    const state = createRoboticsWorldState(world);
    const live = {
      world,
      state,
      assembly: { version: 1 as const, selected: 'user' as const, arms: {} },
      distance: measureRoboticsDistance(world, state.pose),
    };
    expect(connectedPorts(live)).toEqual([1, 2]);
    expect(sampleInstrument(live, 'lesson_range', () => '2', 0)).toBe('Д2 · 53 см');
    expect(sampleInstrument(live, 'lesson_range', () => '3', 0)).toBe('Д3 · отключён');
  });
  it.each(['arm-parallel', 'arm-articulated', 'arm-articulated-long'] as const)(
    'reads both wrist sensors from %s rather than a rover echo',
    (selected) => {
      const world = createStudioEmptyField(),
        state = createRoboticsWorldState(world);
      const initial = studioArmConfig(selected, undefined);
      const saved = {
        angles: initial.angles,
        tool: 'gripper' as const,
        gripper: 1,
        toolActive: false,
        sensors: { color: true, distance: true },
      };
      const live = {
        world,
        state,
        assembly: { version: 1 as const, selected, arms: { [selected]: saved } },
        distance: measureRoboticsDistance(world, state.pose),
      };
      const arm = studioArmConfig(selected, saved);
      const d = readArmSensor(world, state, arm, 'distance'),
        c = readArmSensor(world, state, arm, 'color');
      expect(sampleInstrument(live, 'lesson_distance', () => '', 0)).toEqual(
        d.cm === 999 ? 'Нет эха' : Number(d.cm.toFixed(1)).toLocaleString('ru') + ' см',
      );
      expect(sampleInstrument(live, 'lesson_color', () => 'G', 0)).toEqual(
        c.cm === 999 ? 'Вне поля' : String(c.rgb[1]),
      );
      saved.sensors.distance = false;
      expect(sampleInstrument(live, 'lesson_distance', () => '', 0)).toBe('Датчик отключён');
    },
  );
  it('round-trips both editable stop examples through the two source languages', () => {
    for (const cpp of [true, false])
      for (const useMark of [true, false]) {
        const text = generateStudioSimple(sensorBlocks(useMark, 3), cpp);
        expect(text).toContain(useMark ? 'mark()' : 'dist(3) <= 60');
        const restored = parseStudioText(text, cpp);
        const run = createLessonMachine(restored, { ...sensors, mark: () => true });
        expect(run.step(0).leftRpm).toBe(0);
        const clear = createLessonMachine(restored, { ...sensors, distance: () => 90 });
        expect(clear.step(0).leftRpm).toBeGreaterThan(0);
      }
  });
  it('uses the selected encoder relative to its starting angle and stops a stalled motor', () => {
    const ws = parseStudioText('drive(2, 20)\npower(50)\nwheel(1, -90)\nwait(1)', false);
    const right = {
        turns: 0,
        rpm: 0,
        torqueNm: 0,
        powerW: 0,
        slipping: false,
        workJ: 0,
        utilization: 0,
        derated: false,
        stalled: false,
      },
      left = { ...right, turns: 4 };
    const run = createLessonMachine(ws, { ...sensors, drive: () => ({ left, right }) });
    expect(run.step(0)).toMatchObject({ leftRpm: -80, rightRpm: 32 });
    right.turns = 1;
    expect(run.step(0.1).leftRpm).toBeLessThan(0);
    left.turns = 3.75;
    expect(run.step(0.1)).toMatchObject({ leftRpm: 0, rightRpm: 32 });
    const stalled = createLessonMachine(ws, { ...sensors, drive: () => ({ left, right }) });
    stalled.step(0);
    expect(() => stalled.step(2.1)).toThrow(/Колесо/);
    for (const invalid of ['wheel(3, 90)', 'wheel(1)', 'wheel(1, 90, 2)'])
      expect(() => parseStudioText(invalid, false)).toThrow();
  });
  it.each(['user', 'round', 'ev3'] as const)(
    'rotates a real wheel with power and braking on %s',
    (selected) => {
      const studioAssembly = { version: 1, selected, arms: {} } as const;
      const robot = studioRobotGeometry(studioAssembly);
      const base = toRoboticsWebProject(
        createStudioRoboticsProject({
          ...createStudioEmptyField(),
          physicsProfile: 'rigid-body-3d-v1',
          robot,
          initialPose: { xMeters: 0.6, yMeters: 1.2, headingRadians: 0 },
        }),
      );
      const source = 'power(35)\nwheel(2, 360)\nwait(1)';
      const workspace = parseStudioText(source, false);
      for (const mode of ['blocks', 'python', 'cpp'] as const) {
        const run = createMechanicalSession({
          ...base,
          world: { ...base.world, robot },
          studioAssembly,
          studioDrive: {
            mode,
            active: true,
            source,
            cppSource: generateStudioSimple(workspace, true),
            workspace,
          },
        });
        const { state, finished } = run(8_000_000);
        expect(finished).toBe(true);
        expect(state.drive?.right.turns).toBeCloseTo(1, 1);
        expect(Math.abs(state.drive!.left.turns)).toBeLessThan(0.05);
      }
    },
    30000,
  );
  for (const cpp of [true, false]) {
    it('every selectable block has a valid template and editable source ' + cpp, () => {
      const models = ['user', 'round', 'ev3', 'arm'];
      const seen = new Set<string>();
      for (const id of models) {
        const h = {
          arm: id === 'arm',
          axes: 5,
          colorSensor: true,
          distanceSensor: true,
          ev3: id === 'ev3',
          tt: id === 'user',
          ping: false,
          lineCount: 3,
          rear: 2,
          hasSerial: true,
        };
        for (const [type] of availableCommands(h)) {
          seen.add(type);
          const ws = createStudioBlockWorkspace();
          const b = blockTemplate(type) as Block;
          const command = isValue(type)
            ? {
                type: type === 'asa_text' ? 'lesson_write' : 'lesson_serial_print',
                inputs: { TEXT: { block: b } },
              }
            : b;
          ws.blocks.blocks[0]!.inputs = {
            DO: {
              block:
                type === 'studio_change' || type === 'studio_get'
                  ? { ...(blockTemplate('studio_set') as Block), next: { block: command } }
                  : command,
            },
          };
          if (type === 'lesson_break' || type === 'lesson_continue')
            ws.blocks.blocks[0]!.inputs = {
              DO: { block: { type: 'lesson_forever', inputs: { DO: { block: b } } } },
            };
          const text = generateStudioSimple(parseStudioBlockWorkspace(ws), cpp);
          expect(() => parseStudioText(text, cpp), type + ' ' + text).not.toThrow();
        }
        for (const [s] of shortCommands(h, cpp))
          expect(() => (h.arm ? parseArmText(s, cpp) : parseStudioText(s, cpp)), s).not.toThrow();
      }
      expect([...seen].sort()).toEqual(choices.map((c) => c[0]).sort());
    });
    it.each(studioExamples)('reopens the short form of $id ' + cpp, (example) => {
      for (const model of example.family === 'arm'
        ? (['arm-articulated', 'arm-parallel'] as const)
        : (['user', 'round'] as const)) {
        const ws = exampleWorkspace(example, model);
        const text = generateStudioSimple(ws, cpp);
        expect(
          () => (example.family === 'arm' ? parseArmText(text, cpp) : parseStudioText(text, cpp)),
          text,
        ).not.toThrow();
      }
    });
    it('keeps one-shot variables short and preserves conditional initialization ' + cpp, () => {
      const first = parseStudioText(
        cpp ? 'double a = 2; a += 3; show(a);' : 'a = 2\na += 3\nshow(a)',
        cpp,
      );
      // The blocks use a direct update, so the first declaration stays on a single line.
      first.blocks.blocks[0]!.inputs!.DO!.block!.next!.block = {
        ...(blockTemplate('lesson_var_change') as Block),
        fields: { NAME: 'a' },
        next: first.blocks.blocks[0]!.inputs!.DO!.block!.next!.block!.next!,
      };
      const short = generateStudioSimple(first, cpp);
      expect(short.trim()).toBe(
        cpp ? 'double a = 2;\na += 1;\nshow(a);' : 'a = 2\na += 1\nshow(a)',
      );
      const conditional = parseStudioText(
        cpp ? 'if(false){a = 1;} show(a);' : 'if False:\n    a = 1\nshow(a)',
        cpp,
      );
      const safe = generateStudioSimple(conditional, cpp);
      expect(safe).not.toMatch(/setup|loop|global/);
      expect(safe).toMatch(/^((double )?a = 0)/);
      const log: string[] = [];
      for (const source of [short, safe]) {
        const run = createLessonMachine(parseStudioText(source, cpp), {
          ...sensors,
          print: (s) => log.push(s),
        });
        expect(run.step(0).finished).toBe(true);
      }
      expect(log).toEqual(['3', '0']);
    });
    it('runs pin, timer, bit and random commands through short names ' + cpp, () => {
      const calls = [
        'pin(4, "out")',
        'write(4, 1)',
        'pwm(5, 128)',
        'show(bit(4))',
        'show(adc(0))',
        'show(echo(10, 1, 30000))',
        'ms(10)',
        'us(500)',
        'seed(1)',
        'show(byte(260))',
        'show(bool(0))',
        'show(rand(1, 9))',
        'seed(1)',
        'show(rand(1, 9))',
      ];
      const src = calls.map((s) => s + (cpp ? ';' : '')).join('\n');
      expect(extendedStudioText(src)).toBe(true);
      const blocks = parseStudioText(src, cpp);
      expect(generateStudioSimple(blocks, cpp).trim()).toBe(src);
      const log: string[] = [];
      const run = createLessonMachine(blocks, {
        ...sensors,
        rover: true,
        print: (s) => log.push(s),
      });
      expect(run.step(0).finished).toBe(false);
      expect(log).toEqual(['1', String(1023 - sensors.reflection(0)), '580']);
      expect(run.step(0.01).finished).toBe(false);
      expect(run.step(0.001).finished).toBe(true);
      expect(log.slice(3, 5)).toEqual(['4', '0']);
      expect(log).toHaveLength(7);
      expect(log[5]).toBe(log[6]);
    });
    it('mixes nested readings, variables, input, logic and output ' + cpp, () => {
      const source = cpp
        ? 'int a = 2;\nrepeat(2){ if (line(2) && key("up")) { show(dist(2) + a); a += 1; } else {stop();} }\nshow(x()+y());'
        : 'a = 2\nfor i in range(2):\n    if line(2) and key("up"):\n        show(dist(2) + a)\n        a += 1\n    else:\n        stop()\nshow(x()+y())';
      const out: string[] = [];
      const m = createLessonMachine(parseStudioText(source, cpp), {
        ...sensors,
        print: (s) => out.push(s),
      });
      for (let i = 0; i < 10 && !m.step(0.005).finished; i++) continue;
      expect(out).toEqual(['22', '23', '10']);
    });
    it('waits for the gripper and can change tools ' + cpp, () => {
      const lines = ['claw()', 'grip()', 'show(1)', 'release()', 'joint(1, 15)', 'pen()', 'on()'];
      const source = lines.map((s) => s + (cpp ? ';' : '')).join('\n');
      const out: string[] = [];
      const m = createLessonMachine(parseArmText(source, cpp), {
        ...sensors,
        print: (s) => out.push(s),
        arm: {
          angles: [0, 30, 40, 0],
          tool: 'gripper',
          toolActive: false,
          gripper: 1,
          sensors: { distance: true, color: false },
        },
      });
      expect(m.step(0).finished).toBe(false);
      expect(out).toEqual([]);
      expect(m.step(0.4).arm?.gripper).toBe(0);
      expect(out).toEqual(['1']);
      expect(m.step(0.4).arm?.gripper).toBe(1);
      expect(m.step(0.6).arm).toMatchObject({
        tool: 'pen',
        toolActive: true,
        angles: [15, 30, 40, 0],
      });
    });
  }
  it('does not convert quoted text or a user function and rejects malformed inputs', () => {
    expect(extendedStudioText('printable = 3')).toBe(true);
    expect(extendedStudioText('# go(10)\n"line(2)"')).toBe(false);
    const custom = parseStudioText('def go(n):\n    show(n)\ngo(7)', false);
    expect(JSON.stringify(custom)).toContain('lesson_call');
    for (const s of [
      'line(0)',
      'show(line(6))',
      'go(10,20)',
      'stop(3)',
      'on(1)',
      'dist(2)',
      'power()',
      'grip(1)',
      'show(dist(9))',
    ])
      expect(() => parseStudioText(s, false), s).toThrow();
  });
  it('routes standalone C++ waits without matching comments, literals or a wrapped sketch', () => {
    expect(extendedStudioText('  // Старт\r\n// Ещё строка\r\n wait (1);', true)).toBe(true);
    expect(extendedStudioText('// wait(1);\n"wait(2)"', true)).toBe(false);
    expect(extendedStudioText('void setup() { wait(1); }', true)).toBe(false);
    expect(extendedStudioText('# Заметка\nwait(1)', false)).toBe(false);
  });
  it('runs a short C++ wait after a builder comment without a stored lesson', () => {
    const ws = createStudioBlockWorkspace();
    ws.blocks.blocks[0]!.inputs = {
      DO: {
        block: {
          ...(blockTemplate('asa_comment') as Block),
          next: { block: blockTemplate('asa_wait') as Block },
        },
      },
    };
    const cppSource = generateStudioSimple(ws, true);
    expect(cppSource.trim()).toBe('// Заметка\nwait(1);');
    const base = toRoboticsWebProject(createStudioRoboticsProject(createStudioEmptyField()));
    const run = createMechanicalSession({
      ...base,
      studioAssembly: { version: 1, selected: 'user', arms: {} },
      studioDrive: { mode: 'cpp', active: true, source: '', cppSource },
    });
    expect(run(300_000).finished).toBe(false);
    expect(run(650_000).finished).toBe(false);
    expect(run(1_100_000).finished).toBe(true);
    expect(parseArmText(cppSource, true).blocks.blocks[0]!.inputs?.DO?.block?.type).toBe(
      'asa_wait',
    );
  });
  it.each(['user', 'round', 'ev3'] as const)(
    'drives the same physical route in all three modes on %s',
    (selected) => {
      const studioAssembly = { version: 1, selected, arms: {} } as const;
      const robot = studioRobotGeometry(studioAssembly);
      const initialPose = { xMeters: 0.6, yMeters: 1.2, headingRadians: 0 };
      const base = toRoboticsWebProject(
        createStudioRoboticsProject({
          ...createStudioEmptyField(),
          physicsProfile: 'rigid-body-3d-v1',
          initialPose,
          robot,
        }),
      );
      const source = 'power(35)\ngo(20)\nright(90)\ngo(10)\nstop()';
      const workspace = parseStudioText(source, false);
      for (const mode of ['python', 'cpp', 'blocks'] as const) {
        const studioDrive = {
          mode,
          active: true,
          source,
          cppSource: generateStudioSimple(workspace, true),
          workspace,
        };
        const saved = parseRoboticsProject(
          JSON.parse(
            JSON.stringify({
              ...base,
              world: { ...base.world, robot },
              studioAssembly,
              studioDrive,
            }),
          ),
        );
        if (!saved.ok) throw Error(saved.message);
        const run = createMechanicalSession(saved.project);
        const { state, finished } = run(14_000_000);
        expect(state.haltReason).toBeFalsy();
        expect(finished).toBe(true);
        expect(state.pose.xMeters).toBeCloseTo(0.8, 2);
        expect(state.pose.yMeters).toBeCloseTo(1.1, 2);
        expect(Math.abs(state.pose.headingRadians + Math.PI / 2)).toBeLessThan(0.035);
      }
    },
    30000,
  );
});
