import { armTable } from '../studio-arm-contact';
import { createManipulatorConfig, getManipulatorPose } from '../studio-arm-model.js';
import { drivePoint, createStudioRoboticsProject } from '@asa-lab/robotics/document';
import { toRoboticsWebProject } from '../robotics-project';
import { describe, expect, it } from 'vitest';
import {
  createRoboticsWorldState,
  createStudioEmptyField,
  setRoboticsPhysicsMode,
  objectInertiaFactor,
  fieldSurface,
  parseRoboticsWorldDocument,
} from '../world';
import { exportRoboticsField, importRoboticsField } from '../field-files';
import { buildCatalogBall, buildCatalogBody, FIELD_CATALOG } from '../field-object-presets';
import { displayPreferences, defaultFieldGuides } from '../studio-field-display';
import { studioAxis, studioCourse, labHeading } from '../studio-field-frame';

const blank = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');
const pick = (id: string) => FIELD_CATALOG.find((x) => x.id === id)!;
const ball = buildCatalogBall('ball', { xMeters: 0.22, yMeters: 0.36 }, pick('ball-football-5'));
const can = buildCatalogBody('can', 'can', { xMeters: 0.95, yMeters: 0.8 }, pick('can-330-empty'));
const field = {
  ...blank.field,
  surface: 'wood' as const,
  surfaceTuning: { grip: 0.4, resistance: 1.75 },
  balls: [
    {
      ...ball,
      slidingFrictionCoefficient: 0.6,
      spinResistanceCoefficient: 0.004,
      inertiaFactor: 2 / 3,
    },
  ],
  bodies: [{ ...can, rollingResistanceCoefficient: 0.005, inertiaFactor: 0.82 }],
};
describe('Contact properties belong to the field', () => {
  it('preserves independent values through export and import without changing motor settings', () => {
    const saved = exportRoboticsField({ ...blank, field });
    const copy = importRoboticsField(blank, saved);
    expect(copy.field).toMatchObject({
      surfaceTuning: field.surfaceTuning,
      balls: [
        { slidingFrictionCoefficient: 0.6, spinResistanceCoefficient: 0.004, inertiaFactor: 2 / 3 },
      ],
      bodies: [{ rollingResistanceCoefficient: 0.005, inertiaFactor: 0.82 }],
    });
    expect(copy.physics).toEqual(blank.physics);
    expect(
      importRoboticsField(copy, exportRoboticsField(blank)).field.surfaceTuning,
    ).toBeUndefined();
  });
  it('recognises original hollow Studio presets in saved projects', () => {
    expect(objectInertiaFactor(ball)).toBeCloseTo(2 / 3, 10);
    expect(objectInertiaFactor(can)).toBe(0.85);
  });
  it.each([
    { surfaceTuning: { grip: 2.1 } },
    { surfaceTuning: { resistance: -1 } },
    { surfaceTuning: { grip: '1' } },
    { surfaceTuning: { resistance: Infinity } },
    { balls: [{ ...ball, spinResistanceCoefficient: -1 }] },
    { balls: [{ ...ball, slidingFrictionCoefficient: 1.01 }] },
    { balls: [{ ...ball, inertiaFactor: 0.9 }] },
    { bodies: [{ ...can, inertiaFactor: 0.4 }] },
    { bodies: [{ ...can, rollingResistanceCoefficient: NaN }] },
  ])('rejects invalid overrides %j', (patch) => {
    expect(parseRoboticsWorldDocument({ ...blank, field: { ...field, ...patch } }).ok).toBe(false);
  });
  it.each(['user', 'round', 'ev3'] as const)(
    'uses the local surface for %s but gives measured tyre pairs priority',
    (model) => {
      const tune = field.surfaceTuning;
      const stock = drivePoint(model, { motor: 'kit' }, blank.physics, 'wood', 7.4)!;
      const custom = drivePoint(model, { motor: 'kit' }, blank.physics, 'wood', 7.4, tune)!;
      expect(custom.grip).toBeCloseTo(stock.grip * 0.4);
      expect(custom.rolling).toBeCloseTo(stock.rolling * 1.75);
      const measured = { grip: 0.67, rolling: 0.018, radialNPerMm: 13 };
      expect(
        drivePoint(
          model,
          { motor: 'kit', surfaces: { wood: measured } },
          blank.physics,
          'wood',
          7.4,
          tune,
        ),
      ).toMatchObject(measured);
      expect(fieldSurface('smooth', { grip: 0, resistance: 0 })).toMatchObject({
        gripMultiplier: 0,
        resistanceMultiplier: 0,
      });
    },
  );
});
describe('Studio field coordinates and view preferences', () => {
  it('maps near-left metres and yaw to the original centred square', () => {
    const f = { widthMeters: 2.4, heightMeters: 2.4 };
    expect(studioAxis(f, 'xMeters').read(0.875)).toBeCloseTo(-32.5);
    expect(studioAxis(f, 'yMeters').read(0.875)).toBeCloseTo(32.5);
    expect(studioCourse(Math.PI / 2)).toBe(0);
    expect(studioCourse(labHeading(122.005))).toBeCloseTo(122.005, 6);
    for (const axis of ['xMeters', 'yMeters'] as const) {
      const ref = studioAxis(f, axis, 0.2);
      expect(ref.read(1.1)).toBeCloseTo(0);
      expect(ref.write(ref.read(0.342))).toBeCloseTo(0.342, 9);
    }
  });
  it('ignores malformed view options, never invents sensor displays', () => {
    expect(displayPreferences('broken')).toEqual({ guides: defaultFieldGuides, grid: true });
    expect(displayPreferences('{"range":true,"grid":false,"trail":false,"labels":"x"}')).toEqual({
      grid: false,
      guides: { ...defaultFieldGuides, trail: false },
    });
  });
});

it('marks a ramp only when the physical pen touches its inclined surface', () => {
  const pose = {
    ...createManipulatorConfig('arm-parallel'),
    tool: 'pen' as const,
    toolActive: true,
    angles: [0, 60, 0, 0],
  };
  const { tcp } = getManipulatorPose({ manipulator: pose });
  const ramp = {
    id: 'wedge',
    xMeters: 0.6 - tcp.z - 0.1,
    yMeters: 0.3,
    widthMeters: 0.2,
    heightMeters: 0.4,
    verticalHeightMeters: 2 * tcp.y,
    appearance: { variantId: 'ramp-30', material: 'wood' as const, color: '#223344' },
  };
  const world = {
    ...blank,
    initialPose: { xMeters: 0.6, yMeters: 0.5, headingRadians: 0 },
    field: { ...blank.field, obstacles: [ramp] },
  };
  const step = armTable({ ...toRoboticsWebProject(createStudioRoboticsProject()), world });
  const touch = step(createRoboticsWorldState(world), pose, 5000);
  expect(touch.trail.at(-1)?.surfaceZMeters).toBeCloseTo(tcp.y, 6);
  const raised = step(touch, { ...pose, angles: [0, 50, 0, 0] }, 10000);
  expect(raised.trail.length).toBe(touch.trail.length);
});
