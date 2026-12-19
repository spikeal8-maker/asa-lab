import { describe, expect, it } from 'vitest';
import {
  createInitialRoboticsProject,
  createStudioMotion,
  parseRoboticsProject,
  createStudioBlockWorkspace,
  type StudioAssemblyDocument,
} from '@asa-lab/robotics/document';
import { insertStudioCommand } from '../studio-command-library';
import { readRoverFile, roverFile } from '../studio-garage';
import { armEditor, checkArmInputs } from '../studio-program-dock';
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
  const id = 'arm-parallel';
  const assembly: StudioAssemblyDocument = { version: 1, selected: id, arms: {} };
  const drive = { active: true, source: '' };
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
