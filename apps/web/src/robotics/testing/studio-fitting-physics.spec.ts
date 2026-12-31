import { readFileSync } from 'node:fs';
import { Box3, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { studioRobotGeometry } from '@asa-lab/robotics/document';
import { createSpatialPhysics } from '@asa-lab/robotics/runtime';
import { driveAssembly, kitBalance } from '../studio-dynamics';
import { fittingDimensions, type Fitting } from '../studio-fittings';
import { disposeStudioModel } from '../studio-model-resources';
import { createStudioRover, roverInspector, type StudioRoverPreset } from '../studio-rover';
import { createStudioEmptyField, setRoboticsPhysicsMode } from '../world';

const blank = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');
const screw: Fitting = { id: 'm3-1', type: 'screw30', x: 0, y: 0, z: -49 };
function build(selected: StudioRoverPreset, fittings: Fitting[], drivePack?: string) {
  const settings = { fittings, ...(drivePack ? { parts: { drivePack } } : {}) };
  const assembly = { version: 1 as const, selected, arms: {}, rovers: { [selected]: settings } };
  return { settings, robot: studioRobotGeometry(assembly), drive: driveAssembly(assembly)! };
}

describe.each(['user', 'round'] as const)('M3 geometry on %s', (model) => {
  const round = model === 'round';
  const axis = round ? 0.0405 : 0.03489429438;
  const deck = round ? 0.0302 : 0.047;
  function place(items: Fitting[], height: number, lateral = 0, base = 0) {
    const { robot, drive } = build(model, items);
    const obstacle = {
      id: 'gauge',
      xMeters: 0.6 + axis - 0.005,
      yMeters: 0.5 + lateral - 0.005,
      widthMeters: 0.01,
      heightMeters: 0.01,
      verticalHeightMeters: height,
      baseHeightMeters: base,
    };
    const world = {
      ...blank,
      robot,
      initialPose: { xMeters: 0.6, yMeters: 0.5, headingRadians: 0 },
      field: { ...blank.field, obstacles: [obstacle] },
    };
    return () => createSpatialPhysics(world, model, false, drive).rightRobot();
  }
  it('hits a gauge only at the projecting screw and restores the clearance when removed', () => {
    const high = round ? 0.01 : 0.018;
    expect(place([], high)).not.toThrow();
    expect(place([screw], high)).toThrow(/препятствие/);
    expect(place([{ ...screw, type: 'screw8' }], high)).not.toThrow();
    expect(place([{ ...screw, y: 10 }], high)).not.toThrow();
    expect(place([screw], high, 0.007)).not.toThrow();
    if (!round) expect(place([screw], 0.016)).not.toThrow();
  });

  it('does not launch a robot with a screw through the floor', () => {
    expect(place([{ ...screw, y: -35 }], 0.01)).toThrow(/m3-1.*ниже колёс/);
  });

  it('halts at the projected shaft under motor power, not at an invisible full-width bumper', () => {
    function driveToGauge(fittings: Fitting[]) {
      const { robot, drive } = build(model, fittings);
      const world = {
        ...blank,
        robot,
        initialPose: { xMeters: 0.6, yMeters: 0.5, headingRadians: 0 },
        field: {
          ...blank.field,
          obstacles: [
            {
              id: 'gauge',
              xMeters: 0.75,
              yMeters: 0.495,
              widthMeters: 0.01,
              heightMeters: 0.01,
              verticalHeightMeters: round ? 0.01 : 0.018,
            },
          ],
        },
      };
      const runtime = createSpatialPhysics(world, model, false, drive);
      for (let i = 0; i < 340; i++) runtime.step(0.28, 0.28);
      return runtime.read().pose.xMeters;
    }
    expect(driveToGauge([screw])).toBeCloseTo(0.75 - axis - 0.0015, 3);
    expect(driveToGauge([{ ...screw, x: 10 }])).toBeGreaterThan(0.74);
  });

  it('distinguishes the wider screw head from its shaft under a high beam', () => {
    const elevated = { ...screw, y: 120 };
    expect(place([elevated], 0.01, 0.007, deck + 0.105)).not.toThrow();
    expect(place([elevated], 0.01, 0.007, deck + 0.12)).toThrow(/препятствие/);
    expect(place([elevated], 0.01, 0.007, deck + 0.124)).not.toThrow();
  });

  it('keeps the flats of an M3 spacer clear while its corners project farther', () => {
    const spacer = { ...screw, type: 'spacer30' as const, y: 120 };
    expect(place([spacer], 0.01, 0.00775, deck + 0.13)).toThrow(/препятствие/);
    expect(place([spacer], 0.01, 0.008, deck + 0.13)).not.toThrow();
    expect(place([{ ...spacer, z: -46 }], 0.01, 0, deck + 0.13)).toThrow(/препятствие/);
    expect(place([{ ...spacer, z: -41.4 }], 0.01, 0, deck + 0.13)).not.toThrow();
  });

  it('adds metal once, removes the bore and socket and shifts the centre towards the extra hardware', () => {
    const spacer = { ...screw, id: 'm3-2', type: 'spacer20' as const, x: 24 };
    const material = [
      7850 * (Math.PI * (30 * 1.5 ** 2 + 3 * 2.75 ** 2) - (1.4 * 2.5 ** 2 * Math.sqrt(3)) / 2),
      8500 * 20 * ((25 * Math.sqrt(3)) / 2 - Math.PI * 1.5 ** 2),
    ].map((n) => n * 1e-9);
    const increase = material[0]! + material[1]!;
    for (const pack of [
      undefined,
      (round ? 'n20' : 'tt') + '-4wd',
      (round ? 'n20' : 'tt') + '-6wd',
    ]) {
      const bare = build(model, [], pack).drive;
      const { drive, settings } = build(model, [screw, spacer], pack);
      const extras = drive.elements.filter((e) => e.slot.startsWith('m3-'));
      expect(extras).toHaveLength(2);
      expect(extras[0]!.contacts).toHaveLength(2);
      expect(extras[0]!.mass).toBeCloseTo(material[0]!, 10);
      expect(extras[1]!.mass).toBeCloseTo(material[1]!, 10);
      expect(drive.mass - bare.mass).toBeCloseTo(increase, 10);
      expect(drive.elements.reduce((sum, e) => sum + e.mass, 0)).toBeCloseTo(drive.mass, 10);
      expect(drive.center.x).toBeCloseTo(
        (bare.center.x * bare.mass + axis * increase) / drive.mass,
        10,
      );
      expect(drive.center.y).toBeCloseTo(
        (bare.center.y * bare.mass - 0.024 * material[1]!) / drive.mass,
        10,
      );
      const inspector = pack ? kitBalance(model, settings)! : roverInspector(model, settings);
      expect(inspector.massKg).toBeCloseTo(drive.mass, 10);
      expect(inspector.center.x).toBeCloseTo(-drive.center.y, 10);
      expect(inspector.center.y).toBeCloseTo(drive.center.z, 10);
    }
  });

  it('projects the fitted centre onto each support edge and predicts tipping in all directions', () => {
    const fittings = [{ ...screw, x: 30, y: 100, z: -30 }];
    const bare = roverInspector(model).stability;
    const { center, contacts, edges, minimumMargin, criticalSlope } = roverInspector(model, {
      fittings,
    }).stability;
    expect(edges).toHaveLength(3);
    const margins = (x: number, z: number) =>
      edges.map(({ inward }, i) => {
        const start = contacts[i]!;
        return (x - start.x) * inward.x + (z - start.z) * inward.z;
      });
    const projected = margins(center.x, center.z);
    edges.forEach((edge, i) => expect(edge.margin).toBeCloseTo(projected[i]!, 12));
    expect(minimumMargin).toBeCloseTo(Math.min(...projected), 12);
    expect(criticalSlope.front).toBeLessThan(bare.criticalSlope.front);
    for (const [angle, dx, dz] of [
      [criticalSlope.front, 0, -1],
      [criticalSlope.rear, 0, 1],
      [criticalSlope.left, -1, 0],
      [criticalSlope.right, 1, 0],
    ] as const) {
      // At the critical tilt, the vertical through the centre hits the polygon boundary.
      const offset = center.y * Math.tan((angle * Math.PI) / 180);
      expect(Math.min(...margins(center.x + offset * dx, center.z + offset * dz))).toBeCloseTo(
        0,
        12,
      );
    }
    const incomplete = roverInspector(model, { fittings, parts: { caster: null } }).stability;
    expect(incomplete.inside).toBe(false);
    expect(incomplete.minimumMargin).toBe(0);
    expect(incomplete.criticalSlope).toEqual({ front: 0, rear: 0, left: 0, right: 0 });
  });

  it('matches the 3D geometry of each fitting and updates the gravity marker after an edit', async () => {
    const bytes = readFileSync('apps/web/src/robotics/assets/studio-constructor/geometry.bin.gz');
    vi.stubGlobal('fetch', async () => new Response(new Uint8Array(bytes)));
    try {
      const fittings = (Object.keys(fittingDimensions) as Fitting['type'][]).map((type, i) => ({
        id: 'm3-' + (i + 1),
        type,
        x: i * 8 - 40,
        y: 3 * i,
        z: -32,
      }));
      const { drive } = build(model, fittings);
      const editor = await createStudioRover(model, {}, true);
      try {
        editor.updateFittings(fittings);
        editor.update(0, undefined, true);
        const marker = editor.group.getObjectByName('estimated-centre-of-mass')!;
        expect(marker.position.y).toBeCloseTo(drive.center.z, 8);
        const wheel = editor.parts
          .get('wheelLeft')!
          .getObjectByName('spin')!
          .getWorldPosition(new Vector3());
        for (const fitting of fittings) {
          const contacts = drive.elements.find((e) => e.slot === fitting.id)!.contacts!;
          const box = new Box3().setFromObject(editor.parts.get(fitting.id)!, true);
          expect(Math.min(...contacts.map((c) => c.z - c.height / 2))).toBeCloseTo(box.min.y, 7);
          expect(Math.max(...contacts.map((c) => c.z + c.height / 2))).toBeCloseTo(box.max.y, 7);
          expect(contacts[0]!.length).toBeCloseTo(box.max.z - box.min.z, 7);
          expect(contacts[0]!.width).toBeCloseTo(box.max.x - box.min.x, 7);
          expect(contacts[0]!.x).toBeCloseTo(wheel.z - (box.max.z + box.min.z) / 2, 7);
          expect(contacts[0]!.y).toBeCloseTo(-(box.max.x + box.min.x) / 2, 7);
        }
        editor.updateFittings([]);
        editor.update(0, undefined, true);
        expect(marker.position.y).toBeCloseTo(build(model, []).drive.center.z, 8);
      } finally {
        disposeStudioModel(editor.group);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
