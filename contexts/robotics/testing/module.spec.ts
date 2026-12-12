import { describe, expect, it } from 'vitest';
import { ModuleRegistry, MODULE_PREVIEW_SHAPE_LIMIT, previewDigest } from '@asa-lab/module-sdk';
import { createStudioEmptyField } from '../domain/world-document.js';
import { ROBOTICS_MODULE } from '../module.js';
import {
  createInitialRoboticsProject,
  prepareStudioDriveProject,
  type RoboticsProject,
} from '../domain/document.js';
import {
  createRoboticsBall,
  createRoboticsFloorMark,
  createRoboticsWorldDocument,
} from '../domain/world.js';

const provider = ROBOTICS_MODULE.provider!;

function savedPreview(studioAssembly: NonNullable<RoboticsProject['studioAssembly']>) {
  const validated = provider.validate({ ...provider.createEmptyProject(), studioAssembly });
  if (!validated.ok) throw new Error(JSON.stringify(validated.diagnostics));
  return provider.createPreview(validated.payload).figure!.shapes;
}

describe('Robotics Project Core provider', () => {
  it('is a creatable project module without implicit learning capabilities', () => {
    const registry = new ModuleRegistry([ROBOTICS_MODULE]);
    expect(registry.list()).toEqual([
      expect.objectContaining({
        moduleKey: 'robotics',
        projectType: 'robot-world',
        schemaVersion: 3,
        availability: 'active',
        creatable: true,
        learningCapabilities: {
          assignable: false,
          editableEvidence: false,
          submitProjectVersion: false,
          preview: 'none',
        },
      }),
    ]);
    expect(registry.listLearningAssignable()).toEqual([]);
    const project = provider.createEmptyProject();
    expect(provider.validate(project)).toEqual({ ok: true, payload: project, diagnostics: [] });
  });

  it('starts an account project with two empty simple-program hats and an editable Arduino circuit', () => {
    const project = provider.createEmptyProject();
    const drive = project.studioDrive;
    expect(drive).toMatchObject({
      active: true,
      mode: 'blocks',
      pythonEdited: false,
      source: 'def setup():\n    pass\n\ndef loop():\n    pass\n',
    });
    expect(drive?.workspace?.blocks.blocks.map((block) => block.type)).toEqual([
      'robot_start',
      'robot_forever',
    ]);
    expect(prepareStudioDriveProject(project).ok).toBe(true);
    expect(project.circuit).toEqual(
      createInitialRoboticsProject({ ...createStudioEmptyField(), robot: project.world.robot })
        .circuit,
    );
    expect(project.studioAssembly?.selected).toBe('user');
    expect(project.world.robot.wheelTrackMeters).toBeCloseTo(0.1252, 8);
    expect(project.world.robot.sensorForwardMeters).toBeCloseTo(0.07739429438, 8);
    expect(project.world.field).toMatchObject({
      widthMeters: 1.2,
      heightMeters: 2.4,
      gridMeters: 0.3,
      obstacles: [],
      balls: [],
      bodies: [],
      floorMarks: [],
      floorColor: '#ffffff',
    });
    expect(project.world.initialPose).toEqual({
      xMeters: 0.6,
      yMeters: 0.2,
      headingRadians: Math.PI / 2,
    });
    expect(createInitialRoboticsProject().world.field.widthMeters).toBe(5);
    if (!drive) throw new Error('Missing simple program');
    const arduino = { ...project, studioDrive: { ...drive, active: false } };
    expect(provider.validateReplacement!(project, arduino)).toEqual({ ok: true });
    expect(provider.validate(arduino)).toEqual({ ok: true, payload: arduino, diagnostics: [] });
    expect(prepareStudioDriveProject(arduino)).toEqual({ ok: true, project: arduino });
  });

  it('opens and saves a previously authored Arduino project without enabling simple mode', () => {
    const saved = { ...createInitialRoboticsProject(), title: 'Мой робот Arduino' };
    const opened = provider.validate(saved);
    expect(opened).toEqual({ ok: true, payload: saved, diagnostics: [] });
    if (!opened.ok) throw new Error('Expected a valid Arduino project');
    expect(opened.payload.studioDrive).toBeUndefined();
    expect(provider.validateReplacement!(saved, opened.payload)).toEqual({ ok: true });
    expect(prepareStudioDriveProject(opened.payload)).toEqual({ ok: true, project: saved });
  });

  it('validates editable incomplete work and reports invalid source without fallback', () => {
    const project = createInitialRoboticsProject();
    const unfinished = {
      ...project,
      circuit: { ...project.circuit, components: [], connections: [] },
    };
    expect(provider.validate(unfinished)).toEqual({
      ok: true,
      payload: unfinished,
      diagnostics: [],
    });
    expect(provider.validate({ schemaVersion: 2 })).toMatchObject({
      ok: false,
      diagnostics: [
        { code: 'robotics_document_invalid', severity: 'error', message: expect.any(String) },
      ],
    });
  });

  it.each([null, {}, [], { schemaVersion: 0 }, { schemaVersion: 4 }, { schemaVersion: '2' }])(
    'protects a previous unknown or future Robotics document: %j',
    (previous) => {
      expect(provider.validateReplacement!(previous, createInitialRoboticsProject())).toMatchObject(
        {
          ok: false,
          diagnostics: [{ code: 'robotics_document_version', severity: 'error' }],
        },
      );
    },
  );

  it('delegates protection of embedded Electronics annotation versions', () => {
    const initial = createInitialRoboticsProject();
    const annotated: RoboticsProject = {
      ...initial,
      circuit: {
        ...initial.circuit,
        schemaVersion: 5,
        annotations: [
          {
            id: 'note',
            text: 'Не терять',
            position: { x: 0, y: 0 },
            size: { width: 180, height: 80 },
            fontSize: 16,
          },
        ],
      },
    };
    expect(provider.validate(annotated).ok).toBe(true);
    expect(provider.validateReplacement!(annotated, initial)).toMatchObject({
      ok: false,
      diagnostics: [{ code: 'electronics_annotation_version' }],
    });
    expect(provider.validateReplacement!(annotated, annotated)).toEqual({ ok: true });
    expect(provider.validateReplacement!(initial, annotated)).toEqual({ ok: true });
    expect(provider.validateReplacement!({ ...initial, schemaVersion: 1 }, initial)).toEqual({
      ok: true,
    });
    expect(
      provider.validateReplacement!(
        { ...initial, circuit: { ...initial.circuit, schemaVersion: 6 } },
        annotated,
      ).ok,
    ).toBe(false);
  });
  it('preserves validated v2 identity and rejects old-client replacement of a v3 field', () => {
    const current = createInitialRoboticsProject();
    const legacy: RoboticsProject = {
      ...current,
      schemaVersion: 2,
      world: createRoboticsWorldDocument(),
    };
    const validated = provider.validate(legacy);
    expect(validated).toEqual({ ok: true, payload: legacy, diagnostics: [] });
    if (!validated.ok) throw new Error('Legacy source must remain valid');
    expect(provider.validateReplacement!(current, validated.payload)).toMatchObject({
      ok: false,
      diagnostics: [{ code: 'robotics_document_version' }],
    });
    expect(provider.validateReplacement!(legacy, current)).toEqual({ ok: true });
  });

  it('previews authored field geometry in consistent units without programs or private labels', () => {
    const initial = createInitialRoboticsProject();
    const project: RoboticsProject = {
      ...initial,
      world: {
        ...initial.world,
        field: {
          ...initial.world.field,
          balls: [createRoboticsBall('ball-private-label', { xMeters: 0.8, yMeters: 0.4 })],
        },
      },
    };
    const preview = provider.createPreview(project);
    expect(preview).toMatchObject({
      kind: 'scene',
      figure: { viewBox: { width: 500, height: 500 } },
    });
    const ballFigure = preview.figure?.shapes.find(
      (shape) => shape.shape === 'circle' && shape.cx === 80,
    );
    expect(ballFigure).toMatchObject({
      shape: 'circle',
      cx: 80,
      r: 6,
      fill: '#f59e0b',
      stroke: '#b45309',
    });
    if (!ballFigure || ballFigure.shape !== 'circle') throw new Error('Превью мяча отсутствует.');
    expect(ballFigure.cy).toBeCloseTo(460, 10);
    const changedProgram: RoboticsProject = {
      ...project,
      title: 'Приватное название',
      circuit: {
        ...project.circuit,
        components: project.circuit.components.map((component) => ({
          ...component,
          stateProperties: {
            ...component.stateProperties,
            arduinoSource: 'secret-source',
            arduinoWorkspace: 'secret-workspace',
          },
        })),
      },
    };
    expect(provider.createPreview(changedProgram)).toEqual(preview);
    expect(previewDigest(provider.createPreview(project))).toBe(previewDigest(preview));
    expect(JSON.stringify(preview)).not.toMatch(
      /arduino|Workspace|secret|Приватное|ball-private-label/,
    );
  });

  it('retains the original vector preview when there is no assembly and changes only the robot for Studio', () => {
    const legacy = provider.createPreview(createInitialRoboticsProject(createStudioEmptyField()))
      .figure!.shapes;
    expect(legacy.slice(-14).map((shape) => shape.stroke)).toEqual([
      ...Array(4).fill('#087d9b'),
      ...Array(8).fill('#334155'),
      '#087d9b',
      '#0d9488',
    ]);
    const field = legacy.slice(0, -14);
    const tt = savedPreview({ version: 1, selected: 'user', arms: {} });
    const round = savedPreview({ version: 1, selected: 'round', arms: {} });
    const ev3 = savedPreview({ version: 1, selected: 'ev3', arms: {} });
    for (const shapes of [tt, round, ev3]) {
      expect(shapes.slice(0, field.length)).toEqual(field);
      expect(shapes.filter((shape) => shape.stroke === '#334155')).toHaveLength(8);
      expect(shapes.at(-1)).toMatchObject({ shape: 'line', stroke: '#0d9488' });
    }
    expect(tt[field.length]).toMatchObject({ shape: 'line', stroke: '#087d9b' });
    expect(round[field.length]).toMatchObject({ shape: 'circle', cx: 60, r: 8, stroke: '#14638c' });
    expect(ev3.at(-2)).toMatchObject({ shape: 'circle', fill: '#bf3027' });
  });

  it.each(['user', 'round'] as const)(
    'shows only installed %s parts without garage labels',
    (selected) => {
      const settings = {
        parts: { chassis: null, wheelLeft: null, controller: null, sensor: null },
      };
      const shapes = savedPreview({
        version: 1,
        selected,
        arms: {},
        rovers: { [selected]: settings },
        garage: {
          active: 'custom-example',
          entries: [{ id: 'custom-example', name: 'Приватный робот', model: selected, settings }],
        },
      });
      const field = provider
        .createPreview(createInitialRoboticsProject(createStudioEmptyField()))
        .figure!.shapes.slice(0, -14);
      expect(shapes.slice(0, -4)).toEqual(field);
      // Facing north: the remaining right wheel must be east of the centre.
      for (const line of shapes.slice(-4)) {
        expect(line).toMatchObject({ shape: 'line', stroke: '#334155' });
        if (line.shape === 'line') expect(Math.min(line.x1, line.x2)).toBeGreaterThan(60);
      }
      expect(JSON.stringify(shapes)).not.toMatch(/custom-example|Приватный робот/);
      const removed = savedPreview({
        version: 1,
        selected,
        arms: {},
        rovers: { [selected]: { parts: { ...settings.parts, wheelRight: null } } },
      });
      expect(removed).toEqual(field);
    },
  );

  it.each(['arm-parallel', 'arm-articulated', 'arm-articulated-long'] as const)(
    'draws the %s base and rotated link without wheels or a sonar ray',
    (selected) => {
      const shapes = savedPreview({
        version: 1,
        selected,
        arms: {
          [selected]: {
            angles: selected === 'arm-parallel' ? [90, 0, 0, 0] : [90, 0, 0, 0, 0],
            gripper: 0,
            tool: 'gripper',
            toolActive: false,
          },
        },
      });
      expect(shapes.some((shape) => shape.stroke === '#334155' || shape.stroke === '#0d9488')).toBe(
        false,
      );
      expect(shapes.some((shape) => shape.stroke === '#ffffff')).toBe(selected === 'arm-parallel');
      const link = shapes.find((shape) => shape.stroke === '#db8e13');
      if (link?.shape !== 'line') throw new Error('В превью нет звена манипулятора.');
      expect(link.x2).toBeCloseTo(60 - (selected === 'arm-articulated-long' ? 18.3 : 13.8), 8);
      expect(link.y2).toBeCloseTo(220, 8);
    },
  );

  it('keeps the robot visible within the shared preview budget for a full scene', () => {
    const initial = createInitialRoboticsProject();
    const full: RoboticsProject = {
      ...initial,
      world: {
        ...initial.world,
        field: {
          ...initial.world.field,
          gridMeters: 0.02,
          obstacles: [
            ...initial.world.field.obstacles,
            ...Array.from({ length: 23 }, (_, index) => ({
              id: `wall-${index}`,
              xMeters: 0.4 + (index % 6) * 0.18,
              yMeters: 0.05 + Math.floor(index / 6) * 0.12,
              widthMeters: 0.04,
              heightMeters: 0.04,
              headingRadians: 0.1,
            })),
          ],
          balls: Array.from({ length: 12 }, (_, index) => ({
            ...createRoboticsBall(`ball-${index}`, { xMeters: 0.1 + index * 0.12, yMeters: 1.5 }),
            radiusMeters: 0.02,
          })),
          floorMarks: Array.from({ length: 48 }, (_, index) =>
            createRoboticsFloorMark('line', `mark-${index}`, {
              xMeters: 0.1,
              yMeters: 0.1 + index * 0.025,
            }),
          ),
        },
      },
    };
    expect(provider.validate(full).ok).toBe(true);
    const figure = provider.createPreview(full).figure!;
    expect(figure.shapes.length).toBeLessThanOrEqual(MODULE_PREVIEW_SHAPE_LIMIT);
    expect(
      figure.shapes.some((shape) => shape.shape === 'line' && shape.stroke === '#087d9b'),
    ).toBe(true);
    for (const shape of figure.shapes) {
      for (const value of Object.values(shape)) {
        if (typeof value === 'number') expect(Number.isFinite(value)).toBe(true);
      }
    }
  });
});
