import { describe, it, expect } from 'vitest';
import {
  generateStudioSimple,
  lessonKeys,
  createStudioBlockWorkspace,
  createStudioRoboticsProject,
  studioRobotGeometry,
  parseStudioBlockWorkspace,
  createLessonMachine,
} from '@asa-lab/robotics/document';
import {
  argumentRule,
  numberRule,
  commandArguments,
  simplePalette,
  shortCommands,
  blockTemplate,
  choices,
  isValue,
  type Hardware,
  type Command,
} from '../studio-actions';
import { parseStudioText } from '../studio-text';
import { parseArmText } from '../studio-arm-text';
import { studioCompletions, insertStudioCommand } from '../studio-command-library';
import { toRoboticsWebProject } from '../robotics-project';
import { createMechanicalSession, hasStudioPusher } from '../use-mechanical-playback';
import { studioArmConfig } from '../studio-arm-config';
import { createStudioEmptyField } from '../world';

type Workspace = ReturnType<typeof createStudioBlockWorkspace>;
type Block = Workspace['blocks']['blocks'][number];
const block = (type: Command) => blockTemplate(type) as Block;
function stack(...items: Block[]) {
  for (let i = 1; i < items.length; i++) items[i - 1]!.next = { block: items[i]! };
  return items[0]!;
}
function sample(type: Command) {
  const ws = createStudioBlockWorkspace();
  const b = block(type);
  const print = block('lesson_serial_print');
  const statements: Block[] = [];
  if (type.startsWith('lesson_var_') && type !== 'lesson_var_set')
    statements.push(block('lesson_var_set'));
  if (isValue(type)) {
    print.inputs = { TEXT: { block: b } };
    statements.push(print);
  } else if (type === 'lesson_break' || type === 'lesson_continue') {
    const loop = block('asa_repeat');
    loop.inputs = { ...loop.inputs, DO: { block: stack(b, print) } };
    statements.push(loop);
  } else {
    if (['lesson_if', 'lesson_if_else', 'lesson_while', 'asa_repeat'].includes(type)) {
      b.inputs = {
        ...b.inputs,
        DO: { block: type === 'lesson_while' ? stack(print, block('lesson_break')) : print },
      };
      if (type === 'lesson_if_else') b.inputs.ELSE = { block: block('lesson_write') };
    }
    statements.push(b);
    if (type === 'lesson_var_set' || type === 'lesson_var_change') {
      print.inputs = { TEXT: { block: block('lesson_var_get') } };
      statements.push(print);
    }
  }
  statements.push(block('asa_wait'));
  ws.blocks.blocks[0]!.inputs = { DO: { block: stack(...statements) } };
  return parseStudioBlockWorkspace(ws);
}

function executeCard(ws: Workspace, h: Hardware, code: string) {
  // The keyboard controller is intentionally continuous, including when
  // inserted inside setup. Exercise the exact key chosen on each card.
  if (!/^while (?:True:|\(true\))/.test(code)) return execute(ws, h);
  const target = /key\("(\w+)"\)/.exec(code)?.[1];
  const key = lessonKeys.find((k) => k.replace(/^(Arrow|Digit|Key)/, '').toLowerCase() === target);
  expect(key).toBeDefined();
  const keys = new Set<string>();
  const run = createLessonMachine(ws, {
    input: { keys },
    rpm: 160,
    mark: () => false,
    reflection: () => 0,
    distance: () => 0,
  });
  expect(run.step(0)).toMatchObject({ finished: false, leftRpm: 0, rightRpm: 0 });
  keys.add(key!);
  expect(run.step(0.02)).toMatchObject({ finished: false, leftRpm: 64, rightRpm: 64 });
  keys.clear();
  expect(run.step(0.02)).toMatchObject({ finished: false, leftRpm: 0, rightRpm: 0 });
  return { out: [] };
}

function execute(ws: Workspace, h: Hardware, key = false) {
  const out: string[] = [];
  const servo: number[] = [],
    lift: number[] = [];
  const run = createLessonMachine(ws, {
    input: { keys: new Set(key ? ['ArrowUp'] : []) },
    rpm: 160,
    mark: () => true,
    distance: (p = 1) => 12 * p,
    reflection: (i) => 100 * i,
    ev3Color: () => '#ff0055',
    color: () => 55,
    print: (s) => out.push(s),
    servo: (deg) => servo.push(deg),
    servoRead: () => servo.at(-1) ?? 25,
    lift: (deg) => lift.push(deg),
    ...(h.arm
      ? {
          arm: {
            angles: [0, 30, 40, 0, 0].slice(0, h.axes),
            tool: 'gripper' as const,
            gripper: 1,
            sensors: { color: true, distance: true },
            toolActive: false,
          },
        }
      : {}),
  });
  let state = run.step(0);
  const start = [state.leftRpm, state.rightRpm];
  let ticks = 0;
  while (!state.finished && ticks++ < 1500) state = run.step(0.01);
  expect(state.finished).toBe(true);
  return { start, ticks, out, servo, lift, arm: state.arm };
}

const tt: Hardware = {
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
  ports: [1, 3],
};
for (const model of ['user', 'round', 'ev3', 'arm']) {
  const arm = model === 'arm';
  const h: Hardware = {
    ...tt,
    arm,
    axes: arm ? 5 : 0,
    lineCount: arm ? 0 : 2,
    tt: model === 'user',
    ev3: model === 'ev3',
    colorSensor: arm,
  };
  const parse = arm ? parseArmText : parseStudioText;
  describe('Simple studio ' + model, () => {
    const all = [...new Set(choices.map((c) => c[2]))].flatMap((c) => simplePalette(h, c).flat());
    it.each(all)('executes %s identically in all three modes', (type) => {
      const ws = sample(type);
      const expected = execute(ws, h, true);
      if (isValue(type)) expect(expected.out).toHaveLength(1);
      for (const cpp of [true, false]) {
        const text = generateStudioSimple(ws, cpp);
        expect(execute(parse(text, cpp), h, true), text).toEqual(expected);
      }
    });
    for (const cpp of [true, false]) {
      const source = cpp
        ? 'void setup() {\n}\nvoid loop() {\n}\n'
        : 'def setup():\n    pass\n\ndef loop():\n    pass\n';
      it.each(shortCommands(h, cpp))((cpp ? 'C++' : 'Python') + ' card %s', (code) => {
        const dep = /^(?:a \+=|show\(a\))/.test(code) ? (cpp ? 'int a = 1;\n' : 'a = 1\n') : '';
        const { text } = insertStudioCommand(source, cpp, dep + code, 0, 0);
        const result = executeCard(parse(text, cpp), h, code);
        if (code.startsWith('show(')) expect(result.out).toHaveLength(1);
      });
    }
  });
}
it.each(['blocks', 'cpp', 'python'] as const)('drives the default TT pusher in %s', (mode) => {
  const selected = 'user';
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

  const source = 'push(90)\nwait(0.5)\nshow(push_pos())';
  const workspace = parseStudioText(source, false);
  const project = {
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
  };
  expect(hasStudioPusher(project)).toBe(true);
  for (const user of [
    { parts: { servo: null } },
    { accessoryPowerOn: false },
    { powerSwitchOn: false },
  ]) {
    const unpowered = hasStudioPusher({
      ...project,
      studioAssembly: { ...studioAssembly, rovers: { user } },
    });
    expect(unpowered).toBe(false);
    const h = { ...tt, pusher: unpowered };
    expect(simplePalette(h, 'Движение').flat()).not.toContain('lesson_servo');
    expect(
      shortCommands(h, false)
        .map(([code]) => code)
        .join(),
    ).not.toContain('push');
  }
  const log: string[] = [];
  const run = createMechanicalSession(project, { keys: new Set() }, (s) => log.push(s));
  expect(run(1_000_000).finished).toBe(true);
  expect(log.join('').trim()).toBe('90');
});

for (const cpp of [true, false]) {
  const mode = cpp ? 'C++' : 'Python';
  const cards = shortCommands(tt, cpp);
  const line = (code: string) => code + (cpp ? ';' : '');
  it('inserts below a typed line, but above a drop target in ' + mode, () => {
    const source = line('drive(40)');
    const command = line('wait(1)');
    const next = insertStudioCommand(source, cpp, command, source.length, source.length);
    expect(next.text).toBe(source + '\n' + command + '\n');
    expect(insertStudioCommand(source, cpp, command, 0, 0, 0).text).toBe(command + '\n' + source);
    const other = insertStudioCommand(next.text, cpp, line('stop()'), next.caret, next.caret);
    expect(execute(parseStudioText(other.text, cpp), tt).start).toEqual([64, 64]);
    const structured = cpp
      ? 'void setup() {\n}\nvoid loop() {\n}\n'
      : 'def setup():\n    pass\n\ndef loop():\n    pass\n';
    const first = insertStudioCommand(structured, cpp, source, 0, 0);
    const second = insertStudioCommand(first.text, cpp, command, first.caret, first.caret);
    expect(execute(parseStudioText(second.text, cpp), tt).start).toEqual([64, 64]);
  });
  it('keeps readings executable at the start of a line and inside expressions in ' + mode, () => {
    expect(studioCompletions('di', 2, cards)?.options[0]?.[0]).toBe(line('show(dist(1))'));
    expect(studioCompletions('a = di', 6, cards)?.options[0]?.[0]).toBe('dist(1)');
  });
  it('keeps quotes, slashes, punctuation and Cyrillic in ' + mode, () => {
    const message = 'Робот "ТТ" \\ 1 # //';
    const text = generateStudioSimple(
      parseStudioText(line('show(' + JSON.stringify(message) + ')'), cpp),
      cpp,
    );
    expect(execute(parseStudioText(text, cpp), tt).out).toEqual([message]);
  });
  it('executes all keyboard, operator, joint, range and colour menu options in ' + mode, () => {
    for (const h of [tt, { ...tt, arm: true, tt: false, colorSensor: true, axes: 5 }]) {
      const parse = h.arm ? parseArmText : parseStudioText;
      const commands = shortCommands(h, cpp);
      for (const [code] of commands) {
        for (const arg of commandArguments(h, code)) {
          if (!arg.choices) continue;
          for (const [value] of arg.choices.options) {
            const changed =
              code.slice(0, arg.index) + value + code.slice(arg.index + arg.value.length);
            const result = executeCard(parse(changed, cpp), h, changed);
            if (changed.includes('key("1")'))
              expect(
                commandArguments(h, changed).filter((a) => !a.choices && a.value === '1'),
              ).toHaveLength(0);
            if (changed.startsWith('show(dist(3)')) expect(result.out).toEqual(['36']);
            if (arg.choices.name === 'Условие' && String(value).startsWith('dist')) {
              expect(commandArguments(h, changed).some((a) => a.value === '20')).toBe(true);
            }
          }
        }
      }
    }
  });
  it.each(['user', 'round', 'ev3'])(
    'builds a load interlock from the %s touch menu in ' + mode,
    (model) => {
      // No rangefinder is needed to choose a condition on an equipped rover.
      const h = {
        ...tt,
        tt: model === 'user',
        ev3: model === 'ev3',
        lift: model !== 'ev3',
        ports: [],
      };
      const cards = shortCommands(h, cpp).map(([text]) => text);
      const select = (code: string, label: string) => {
        const arg = commandArguments(h, code).find((arg) => arg.choices?.name === 'Условие')!;
        const option = arg.choices!.options.find(([, name]) => name === label)![0];
        return code.slice(0, arg.index) + option + code.slice(arg.index + arg.value.length);
      };
      const stop = cards.find((text) => text.startsWith('if ') && text.includes('stuck()'))!;
      const drive = cards.find((text) => text.startsWith('if ') && text.includes('key('))!;
      const loaded = select(drive, 'Груз поднят без перегрузки');
      const limit = select(stop, 'Груз тяжелее, г');
      const mass = commandArguments(h, limit).find((arg) => arg.value === '100')!;
      expect(argumentRule(limit, mass.index)).toMatchObject({ label: 'Масса груза, г', min: 0 });
      const edited =
        limit.slice(0, mass.index) + '75' + limit.slice(mass.index + mass.value.length);
      expect(select(edited, 'Груз тяжелее, г')).toBe(edited);
      const angle = select(stop, h.ev3 ? 'Угол меньше, °' : 'Ход меньше, мм');
      expect(argumentRule(angle, angle.indexOf('60'))).toEqual(numberRule('lift'));
      expect(select(edited, 'Перегрузка')).toBe(stop);

      const wheel = {
        turns: 0,
        rpm: 0,
        torqueNm: 0,
        powerW: 0,
        slipping: false,
        workJ: 0,
        utilization: 0,
        derated: false,
        stalled: false,
      };
      function rpm(card: string, grams: number, blocked = false, degrees = 70) {
        let text = '',
          caret = 0;
        for (const command of [
          card,
          ...(card === loaded ? [] : [line('drive(40)')]),
          line('wait(1)'),
        ]) {
          ({ text, caret } = insertStudioCommand(text, cpp, command, caret, caret));
        }
        const lift = { degrees, target: 70, loadKg: grams / 1000, blocked, torqueNm: 0 };
        const runner = createLessonMachine(parseStudioText(text, cpp), {
          input: { keys: new Set<string>() },
          rpm: 160,
          mark: () => false,
          reflection: () => 0,
          distance: () => 0,
          lift: () => {},
          drive: () => ({ left: wheel, right: wheel, lift }),
        });
        return runner.step(0).leftRpm;
      }
      expect(rpm(stop, 60)).toBe(64);
      expect(rpm(stop, 400, true)).toBe(0);
      expect(rpm(edited, 75)).toBe(64);
      expect(rpm(edited, 76)).toBe(0);
      expect(rpm(select(stop, 'Нет груза'), 0)).toBe(0);
      expect(rpm(angle, 60, false, 55)).toBe(0);
      expect(rpm(loaded, 60)).toBe(64);
      expect(rpm(loaded, 0)).toBe(0);
      expect(rpm(loaded, 400, true)).toBe(0);
      expect(rpm(loaded, 60, false, 15)).toBe(0);
    },
  );
  it('rejects loop controls outside a loop even in an untaken branch in ' + mode, () => {
    const text = cpp ? 'if (false) {break;}' : 'if False:\n    break';
    expect(() => execute(parseStudioText(text, cpp), tt)).toThrow(/цикл|Повторить/);
  });
  for (const [type, expected] of [
    ['lesson_logic_and', '1'],
    ['lesson_logic_or', '1'],
    ['lesson_math_mod', '-2'],
  ] as const) {
    it('retains the numeric result of ' + type + ' with negative operands in ' + mode, () => {
      const ws = sample(type);
      const value = ws.blocks.blocks[0]!.inputs!.DO!.block!.inputs!.TEXT!.block!;
      value.inputs = {
        A: { block: { type: 'asa_number', fields: { VALUE: -5 } } },
        B: { block: { type: 'asa_number', fields: { VALUE: 3 } } },
      };
      expect(execute(ws, tt).out).toEqual([expected]);
      const text = generateStudioSimple(ws, cpp);
      expect(execute(parseStudioText(text, cpp), tt).out, text).toEqual([expected]);
    });
  }
}

// Exercise the real session entry point, including model-specific drafts, motor
// feedback, port mapping, and the same actuator limits as the field preview.
for (const selected of ['user', 'round', 'ev3', 'arm-articulated', 'arm-parallel'] as const) {
  const preset =
    selected === 'arm-articulated' || selected === 'arm-parallel' ? selected : undefined;
  const angles = preset ? studioArmConfig(preset, undefined).angles : [];
  const studioAssembly = {
    version: 1,
    selected,
    arms: {
      [selected]: {
        angles,
        tool: 'gripper',
        gripper: 1,
        toolActive: false,
        sensors: { color: true, distance: true },
      },
    },
  } as const;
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
  if (selected === 'round')
    it('identifies a disconnected D2 instead of reporting an obstacle at 999 cm', () => {
      const mount = {
        owner: selected,
        port: 2,
        sensor: 'hc-sr04',
        forward: 0,
        left: 0.07,
        height: 0.08,
        angle: Math.PI / 2,
        enabled: false,
      } as const;
      const project = {
        ...base,
        studioAssembly,
        world: { ...base.world, robot, rangeMounts: [mount] },
        studioDrive: { active: true, mode: 'python', source: 'show(dist(2))' },
      } as const;
      expect(() => createMechanicalSession(project)(10000)).toThrow(/Д2/);
    });
  const h = {
    ...tt,
    arm: !!preset,
    axes: angles.length,
    ports: [1],
    lineCount: preset ? 0 : 2,
    tt: selected === 'user',
    ev3: selected === 'ev3',
    colorSensor: !!preset,
  };
  const types = [...new Set(choices.map((c) => c[2]))].flatMap((c) => simplePalette(h, c).flat());
  it.each(types)(
    selected + ' field session handles %s',
    (type) => {
      const workspace = sample(type);
      const start = workspace.blocks.blocks[0]!.inputs!.DO!.block!;
      // Keep an observable completion marker even for a no-op (e.g. stop).
      let tail = start;
      while (tail.next?.block) tail = tail.next.block;
      tail.next = { block: block('lesson_serial_print') };
      const source = generateStudioSimple(workspace, false);
      const cppSource = generateStudioSimple(workspace, true);
      const results = [];
      for (const mode of ['blocks', 'cpp', 'python'] as const) {
        const studioDrive = {
          mode,
          active: true,
          source,
          cppSource,
          ...(mode === 'blocks' ? { workspace } : {}),
          ...(preset
            ? {
                armModes: { [preset]: mode },
                armText: { [preset]: { python: source, cpp: cppSource } },
                ...(mode === 'blocks' ? { armWorkspaces: { [preset]: workspace } } : {}),
              }
            : {}),
        };
        const project = { ...base, world: { ...base.world, robot }, studioAssembly, studioDrive };
        const output: string[] = [];
        const run = createMechanicalSession(project, { keys: new Set() }, (s) => output.push(s));
        const { state, finished } = run(8_000_000);
        expect(state.haltReason, mode + ' ' + source).toBeFalsy();
        expect(finished, mode + ' ' + source).toBe(true);
        if (type !== 'lesson_return') expect(output.at(-1), mode + ' ' + source).toBe('1');
        results.push({ pose: state.pose, out: output, joints: state.joints });
      }
      expect(results[1], cppSource).toEqual(results[0]);
      expect(results[2], source).toEqual(results[0]);
    },
    30000,
  );
}

it('offers the correct limits after changing axis, unit or signed motor arguments', () => {
  expect(argumentRule('joint(2, 30)', 9)).toEqual(numberRule('lesson_joint_set', '2'));
  expect(numberRule('lesson_joint_set', '2')).toMatchObject({ min: 0, max: 85 });
  expect(argumentRule('wheels(-5.5, 20)', 13)).toMatchObject({ min: -100, max: 100 });
  expect(numberRule('lesson_lift')).toMatchObject({ min: 0, max: 105 });
  expect(numberRule('lesson_power')).toMatchObject({ min: 1, max: 100 });
});
it.each([
  ['SECONDS', 'wait', 600],
  ['MILLISECONDS', 'ms', 600_000],
  ['MICROSECONDS', 'us', 600_000_000],
] as const)('accepts a ten-minute wait in %s in blocks, C++ and Python', (unit, name, max) => {
  const limits = numberRule('asa_wait', unit);
  expect(limits).toMatchObject({ min: 0, max });
  expect(argumentRule(name + '(1)', name.length + 1)).toEqual(limits);

  const ws = createStudioBlockWorkspace();
  const wait = block('asa_wait');
  wait.fields = { UNIT: unit };
  wait.inputs!.TIME!.shadow!.fields!.VALUE = max;
  ws.blocks.blocks[0]!.inputs = { DO: { block: wait } };
  const cpp = parseStudioText(generateStudioSimple(ws, true), true);
  const python = parseStudioText(generateStudioSimple(ws, false), false);
  for (const workspace of [ws, cpp, python]) {
    const run = createLessonMachine(workspace, {
      input: { keys: new Set<string>() },
      rpm: 160,
      mark: () => false,
      reflection: () => 0,
      distance: () => 0,
    });
    expect(run.step(0).finished).toBe(false);
    expect(run.step(599.999).finished).toBe(false);
    expect(run.step(0.001).finished).toBe(true);
  }
  wait.inputs!.TIME!.shadow!.fields!.VALUE = max + 1;
  expect(() => generateStudioSimple(ws, false)).toThrow();
});

it.each([
  [false, 'wait(60)\nrobot.tool_active(True)'],
  [true, 'void setup() {\n  wait(60);\n  armToolActive(true);\n}'],
] as const)('executes a long arm wait before activating the tool (C++ %s)', (cpp, source) => {
  const run = createLessonMachine(parseArmText(source, cpp), {
    input: { keys: new Set<string>() },
    rpm: 0,
    mark: () => false,
    reflection: () => 0,
    distance: () => 0,
    arm: { angles: [0, 35, 20, 0], gripper: 0.65, tool: 'pen', toolActive: false },
  });
  run.step(0);
  for (let tick = 1; tick < 12000; tick++) {
    const state = run.step(0.005);
    if (tick === 8000 || tick === 11999)
      expect(state).toMatchObject({ finished: false, arm: { toolActive: false } });
  }
  expect(run.step(0.005)).toMatchObject({ finished: true, arm: { toolActive: true } });
  expect(() => parseArmText(source.replace('wait(60)', 'wait(600)'), cpp)).not.toThrow();
  expect(() => parseArmText(source.replace('wait(60)', 'wait(601)'), cpp)).toThrow();
});

it.each(['lesson_break', 'lesson_continue'] as const)(
  'checks dragged %s before running, even below an inactive condition',
  (type) => {
    const ws = createStudioBlockWorkspace();
    const condition = block('lesson_if');
    condition.inputs = {
      CONDITION: { block: { type: 'lesson_boolean', fields: { VALUE: 'FALSE' } } },
      DO: { block: block(type) },
    };
    ws.blocks.blocks[0]!.inputs = { DO: { block: condition } };
    expect(() => execute(ws, tt)).toThrow(/Повторить/);
  },
);
