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
  choices,
} from '../studio-actions';
import { parseStudioText, extendedStudioText } from '../studio-text';
import { parseArmText } from '../studio-arm-text';
import { exampleWorkspace, studioExamples } from '../studio-lessons';
import { toRoboticsWebProject, parseRoboticsProject } from '../robotics-project';
import { createMechanicalSession } from '../use-mechanical-playback';
import { createStudioEmptyField } from '../world';

type Block = ReturnType<typeof createStudioBlockWorkspace>['blocks']['blocks'][number];
const sensors = {
  input: { keys: new Set(['ArrowUp']), pointer: { x: 3, y: 7 } },
  mark: () => false,
  reflection: (i: number) => (i === 1 ? 150 : 700),
  distance: (n = 1) => n * 10,
  rpm: 160,
};
describe('Studio simple palette', () => {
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
    expect(cppSource.trim()).toBe('// Заметка\nwait(0.55);');
    const base = toRoboticsWebProject(createStudioRoboticsProject(createStudioEmptyField()));
    const run = createMechanicalSession({
      ...base,
      studioAssembly: { version: 1, selected: 'user', arms: {} },
      studioDrive: { mode: 'cpp', active: true, source: '', cppSource },
    });
    expect(run(300_000).finished).toBe(false);
    expect(run(650_000).finished).toBe(true);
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
