import { armCommands, parseArmText } from '../studio-arm-text';
import { createMechanicalSession, mechanicalError } from '../use-mechanical-playback';
import { toRoboticsWebProject } from '../robotics-project';
import { describe, expect, it } from 'vitest';
import { createRoboticsBody } from '@asa-lab/robotics/world-document';
import {
  createInitialRoboticsProject,
  createStudioMotion,
  parseRoboticsProject,
  createStudioBlockWorkspace,
  type StudioAssemblyDocument,
} from '@asa-lab/robotics/document';
import { insertStudioCommand, studioCompletions } from '../studio-command-library';
import { readRoverFile, roverFile } from '../studio-garage';
import { studioExamples, exampleWorkspace } from '../studio-lessons';
import { generateStudioBlockPython, generateStudioBlockCpp } from '@asa-lab/robotics/document';
import { armEditor, armExecutable, checkArmInputs } from '../studio-program-dock';
import { commands, cppCommands, ev3Commands, cppEv3Commands } from '../studio-command-library';
import { createManipulatorConfig } from '../studio-arm-model.js';
import { readArmSensor } from '../studio-arm-sensors';
import { createRoboticsWorldState, createStudioEmptyField } from '../world';

describe('Studio v29 active program', () => {
  it('loads a separate validated rover without merging projects or foreign code', () => {
    const settings = { powerSwitchOn: false, lineSensorCount: 2 as const };
    expect(readRoverFile(roverFile('round', settings))).toEqual({ model: 'round', settings });
    expect(() => readRoverFile(roverFile('round', { lineSensorCount: 23 }))).toThrow();
    expect(() => readRoverFile('{"model":"round","settings":{}}')).toThrow();
  });
  it('places multi-line drops inside functions even over a header or closing brace', () => {
    const cpp = 'void setup() {\n}\nvoid loop() {\n}\n';
    for (const line of [0, 1, 2, 3, 4]) {
      const { text } = insertStudioCommand(
        cpp,
        true,
        'motors.wheels(35, 35);\nwait(1);',
        0,
        0,
        line,
      );
      expect(text).toContain('{\n  motors.wheels(35, 35);\n  wait(1);\n}');
      expect(() =>
        createStudioMotion({ active: true, mode: 'cpp', cppSource: text, source: '' }, 'round'),
      ).not.toThrow();
    }
    const py = 'def loop():\n    if sensors.distance_cm() > 20:\n        motors.stop()';
    expect(
      insertStudioCommand(py, false, 'motors.wheels(20, 20)\nwait(1)', 0, 0, 2).text,
    ).toContain('        wait(1)\n        motors.stop()');
  });
  it('offers only commands available for the current robot at an unfinished statement', () => {
    const palette = armCommands(4, true, { color: false, distance: false });
    const src = 'void setup() {\n  armJ';
    const choices = studioCompletions(src, src.length, palette);
    expect(choices?.start).toBe(src.indexOf('armJ'));
    expect(choices?.options.map((c) => c[0])).toEqual(
      [1, 2, 3, 4].map((i) => 'armJoint(' + i + ', 30);'),
    );
    expect(studioCompletions(src, src.length - 1, palette)).toBeUndefined();
    expect(studioCompletions(' ', 1, palette, true)?.options.length).toBe(6);
    expect(studioCompletions('  // arm', 8, palette)).toBeUndefined();
    expect(studioCompletions('armJoint(2, 35)', 8, palette)).toBeUndefined();
    expect(
      studioCompletions('motors.', 7, commands)?.options.every(([code]) =>
        code.startsWith('motors.'),
      ),
    ).toBe(true);
  });
  const id = 'arm-parallel';
  const assembly: StudioAssemblyDocument = { version: 1, selected: id, arms: {} };
  const drive = { active: true, source: '' };
  for (const language of ['python', 'cpp'] as const) {
    const cpp = language === 'cpp';
    it('retains arm example logic in ' + language + ' after saving and reopening', () => {
      const editor = armEditor(assembly, drive)!;
      const examples = studioExamples.filter((e) => e.family === 'arm');
      expect(examples.length).toBeGreaterThan(0);
      for (const example of examples) {
        const graph = exampleWorkspace(example, id);
        const code = cpp ? generateStudioBlockCpp(graph) : generateStudioBlockPython(graph);
        const updated = editor.save({
          ...editor.panel,
          mode: language,
          ...(cpp ? { cppSource: code, cppBlocks: graph } : { source: code, pythonBlocks: graph }),
        });
        const parsed = parseRoboticsProject(
          JSON.parse(
            JSON.stringify({
              ...createInitialRoboticsProject(),
              studioAssembly: assembly,
              studioDrive: updated,
            }),
          ),
        );
        if (!parsed.ok) throw Error(parsed.message);
        const executable = armExecutable(assembly, parsed.project.studioDrive)!;
        expect(
          cpp ? generateStudioBlockCpp(executable) : generateStudioBlockPython(executable),
        ).toBe(code);
      }
    });
    const wrap = (code: string) =>
      cpp
        ? 'void setup() {\n  ' + code.replaceAll('\n', '\n  ') + '\n}\nvoid loop() {\n}\n'
        : 'def setup():\n    ' + code.replaceAll('\n', '\n    ') + '\ndef loop():\n    pass\n';
    it(
      'translates the original v29 tool and sensor commands to the same graph as saved Lab ' +
        language,
      () => {
        const original = cpp
          ? 'armJoint(1, 45);\narmGripper(100);\narmTool(ArmTool::Suction);\nif (sensors.distanceCm() < 5) {\n  armToolActive(true);\n}\nif (sensors.color(ColorChannel::Red) > 99) {\n  armToolActive(false);\n}'
          : 'robot.joint(1, 45)\nrobot.gripper(100)\nrobot.tool("suction")\nif sensors.distance_cm() < 5:\n    robot.tool_active(True)\nif sensors.color("r") > 99:\n    robot.tool_active(False)';
        const legacy = cpp
          ? 'robot.joint(1, 45);\nrobot.gripper(100);\nrobot.tool("suction");\nif (sensors.distance() < 5) {\n  robot.activate(1);\n}\nif (sensors.color("R") > 99) {\n  robot.activate(0);\n}'
          : 'robot.joint(1, 45)\nrobot.gripper(100)\nrobot.tool("suction")\nif sensors.distance() < 5:\n    robot.activate(1)\nif sensors.color("R") > 99:\n    robot.activate(0)';
        expect(parseArmText(wrap(original), cpp)).toEqual(parseArmText(wrap(legacy), cpp));
        expect(() =>
          parseArmText(wrap(cpp ? 'armToolActive(3);' : 'robot.tool_active(2)'), cpp),
        ).toThrow();
        expect(() =>
          parseArmText(wrap(cpp ? 'armJoint(1, 45); evil();' : 'armJoint(1, 45)'), cpp),
        ).toThrow();
      },
    );
    for (const [command] of armCommands(4, cpp, { color: true, distance: true })) {
      it('accepts ' + language + ' arm command ' + command, () => {
        const ws = parseArmText(wrap(command), cpp);
        expect(ws.blocks.blocks[0]?.inputs?.DO?.block).toBeDefined();
      });
    }
    it(
      'runs the saved ' + language + ' draft without replacing the blocks or wheel program',
      () => {
        const editor = armEditor(assembly, drive)!;
        const source = wrap('robot.joint(1, 42)' + (cpp ? ';' : ''));
        const updated = editor.save({
          ...editor.panel,
          mode: language,
          ...(cpp ? { cppSource: source } : { source }),
        });
        expect(updated.source).toBe('');
        const candidate = {
          ...createInitialRoboticsProject(),
          studioAssembly: assembly,
          studioDrive: updated,
        };
        const parsed = parseRoboticsProject(JSON.parse(JSON.stringify(candidate)));
        if (!parsed.ok) throw Error(parsed.message);
        const project = toRoboticsWebProject(parsed.project);
        expect(mechanicalError(project)).toBeNull();
        const run = createMechanicalSession(project);
        expect(run(3000000).state.joints?.[0]?.degrees).toBeCloseTo(42);
        const invalid = {
          ...updated,
          armText: { [id]: { [language]: wrap('robot.joint(5, 30)' + (cpp ? ';' : '')) } },
        };
        expect(mechanicalError({ ...project, studioDrive: invalid })).toMatch(/Оси 5/);
        expect(() => parseArmText(wrap('other(1)' + (cpp ? ';' : '')), cpp)).toThrow();
      },
    );
  }
  it('keeps both poses and blocks after save and reload, including legacy poses', () => {
    const poses = {
      ...assembly,
      armProgram: {
        [id]: [{ angles: [0, 35, 15, 0], gripper: 0.45, toolActive: false, durationMs: 1200 }],
      },
    };
    expect(armEditor(assembly, drive)?.graph).toBeDefined();
    expect(armEditor(poses, drive)?.mode).toBe('poses');
    const graph = createStudioBlockWorkspace();
    for (const mode of ['poses', 'blocks'] as const) {
      const input = {
        ...createInitialRoboticsProject(),
        studioAssembly: poses,
        studioDrive: { ...drive, armModes: { [id]: mode }, armWorkspaces: { [id]: graph } },
      };
      const result = parseRoboticsProject(JSON.parse(JSON.stringify(input)));
      if (!result.ok) throw Error(result.message);
      const { studioDrive, studioAssembly } = result.project;
      expect(studioAssembly?.armProgram?.[id]).toEqual(poses.armProgram[id]);
      expect(studioDrive?.armWorkspaces?.[id]).toBeDefined();
      expect(armEditor(studioAssembly, studioDrive)?.mode).toBe(mode);
      expect(!!armEditor(studioAssembly, studioDrive)?.graph).toBe(mode === 'blocks');
    }
  });
  it('checks invalid joints even inside a nested block and does not execute disabled sensors', () => {
    const graph = createStudioBlockWorkspace();
    const sensors = { color: true, distance: false };
    const head = graph.blocks.blocks[0]!;
    const check = (type: string, disabled = false) =>
      checkArmInputs(
        {
          ...graph,
          blocks: {
            ...graph.blocks,
            blocks: [
              {
                ...head,
                inputs: {
                  DO: { block: { id: 'cmd', type, fields: { JOINT: '5' }, enabled: !disabled } },
                },
              },
            ],
          },
        },
        4,
        sensors,
      );
    expect(() => check('lesson_joint_set')).toThrow(/Оси 5/);
    expect(() => check('lesson_distance')).toThrow(/расстояния/);
    expect(() => check('lesson_distance', true)).not.toThrow();
    expect(() => check('lesson_color')).not.toThrow();
  });
  it('only checks hardware reachable from enabled start and forever stacks', () => {
    const ws = createStudioBlockWorkspace();
    const [start, loop] = ws.blocks.blocks;
    const sensors = { color: false, distance: false };
    const unused = { id: 'loose', type: 'lesson_distance' };
    const motion = { id: 'move', type: 'lesson_joint_set', fields: { JOINT: '2' } };
    const check = (enabled: boolean, detached: boolean) =>
      checkArmInputs(
        {
          blocks: {
            ...ws.blocks,
            blocks: [
              { ...start!, inputs: { DO: { block: motion } } },
              { ...loop!, enabled, inputs: { DO: { block: { ...unused, id: 'in-loop' } } } },
              ...(detached ? [unused] : []),
            ],
          },
        },
        4,
        sensors,
      );
    expect(() => check(false, true)).not.toThrow();
    expect(() => check(true, false)).toThrow(/расстояния/);
  });
  it.each(['distance', 'color'] as const)(
    'tracks legacy elevation and prefers spatial transforms for %s',
    (sensor) => {
      const blank = createStudioEmptyField();
      const arm = { ...createManipulatorConfig(id), sensors: { color: true, distance: true } };
      const { ray } = readArmSensor(blank, createRoboticsWorldState(blank), arm, sensor);
      const at = 0.025;
      const bottom = ray.z + ray.dz * at - 0.01;
      expect(bottom).toBeGreaterThan(0.02);
      const body = {
        ...createRoboticsBody('box', 'cube', {
          xMeters: ray.x + ray.dx * at,
          yMeters: ray.y + ray.dy * at,
        }),
        widthMeters: 0.02,
        depthMeters: 0.02,
        heightMeters: 0.02,
        appearance: { variantId: 'foam-20', material: 'foam' as const, color: '#c02010' },
      };
      const world = { ...blank, field: { ...blank.field, bodies: [body] } };
      const state = createRoboticsWorldState(world);
      const pose = state.bodies![0]!;
      const raised = readArmSensor(
        world,
        { ...state, bodies: [{ ...pose, elevationMeters: bottom }] },
        arm,
        sensor,
      );
      expect(raised.color).toBe(body.appearance.color);
      expect(raised.cm).toBeCloseTo(
        (at - 0.01 / Math.max(Math.abs(ray.dx), Math.abs(ray.dy), Math.abs(ray.dz))) * 100,
        5,
      );
      const fallen = readArmSensor(
        world,
        { ...state, bodies: [{ ...pose, elevationMeters: 0 }] },
        arm,
        sensor,
      );
      expect(fallen.cm).toBeGreaterThan(raised.cm);
      // With a vertical ray the lowered cube is still under the wrist.
      expect(fallen.color).toBe(raised.color);
      const moved = readArmSensor(
        world,
        { ...state, bodies: [{ ...pose, xMeters: pose.xMeters + 0.1, elevationMeters: bottom }] },
        arm,
        sensor,
      );
      expect(moved.color).not.toBe(raised.color);
      const spatial = {
        centerZMeters: bottom + 0.01,
        rotation: [0, 0, 0, 1] as const,
        spin: [0, 0, 0] as const,
        velocityZMetersPerSecond: 0,
      };
      expect(
        readArmSensor(
          world,
          { ...state, bodies: [{ ...pose, elevationMeters: 0, spatial }] },
          arm,
          sensor,
        ),
      ).toEqual(raised);
    },
  );
  it('measures from the two installed optical ports and rotates with the wrist', () => {
    const world = createStudioEmptyField();
    const state = createRoboticsWorldState(world);
    const arm = { ...createManipulatorConfig(id), sensors: { color: true, distance: true } };
    const a = readArmSensor(world, state, arm, 'distance'),
      b = readArmSensor(world, state, arm, 'color');
    expect(Math.hypot(a.ray.x - b.ray.x, a.ray.y - b.ray.y, a.ray.z - b.ray.z)).toBeCloseTo(
      0.024,
      6,
    );
    expect(Math.hypot(a.ray.dx, a.ray.dy, a.ray.dz)).toBeCloseTo(1, 6);
    expect(a.cm).toBeGreaterThanOrEqual(0);
    expect(
      readArmSensor(world, state, { ...arm, angles: [45, 35, 0, 0] }, 'distance').ray,
    ).not.toEqual(a.ray);
    expect(() =>
      readArmSensor(world, state, { ...arm, sensors: { color: false, distance: true } }, 'color'),
    ).toThrow(/отключён/);
  });
  for (const model of ['round', 'ev3'] as const) {
    for (const [snippet] of model === 'ev3' ? ev3Commands : commands) {
      it(model + ' runs Python ' + snippet, () => {
        const source = snippet.endsWith(':') ? snippet + '\n    motors.stop()' : snippet;
        expect(() => createStudioMotion({ ...drive, mode: 'python', source }, model)).not.toThrow();
      });
    }
    for (const [snippet] of model === 'ev3' ? cppEv3Commands : cppCommands) {
      it(model + ' runs C++ ' + snippet, () => {
        expect(() =>
          createStudioMotion(
            {
              ...drive,
              mode: 'cpp',
              cppSource: 'void setup() {\n' + snippet + '\n}\nvoid loop() {}',
            },
            model,
          ),
        ).not.toThrow();
      });
    }
  }
});
