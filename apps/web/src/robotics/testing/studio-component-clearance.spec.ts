import { readFileSync } from 'node:fs';
import { Box3, Mesh, Triangle, Vector3, type Object3D } from 'three';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { openGap, studioRobotGeometry, warehouseParts } from '@asa-lab/robotics/document';
import { createSpatialPhysics } from '@asa-lab/robotics/runtime';
import { acquireStudioFieldAssembly } from '../studio-field-assembly';
import { driveAssembly, fittedDrive, worldForDrivePack } from '../studio-dynamics';
import { disposeStudioModel } from '../studio-model-resources';
import {
  createStudioRover,
  warmRoverGeometry,
  type StudioRoverPreset,
  type StudioRoverSettings,
} from '../studio-rover';
import { createStudioEmptyField, setRoboticsPhysicsMode } from '../world';

const blank = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');
const build = (selected: StudioRoverPreset, settings: StudioRoverSettings) => ({
  version: 1 as const,
  selected,
  arms: {},
  rovers: { [selected]: settings },
});
type Gauge = [x: number, y: number, base: number, height: number, slot: string | null];

// Decode the shared 14 MB CAD pack before timing any individual probe.
beforeAll(async () => {
  const bytes = readFileSync('apps/web/src/robotics/assets/studio-constructor/geometry.bin.gz');
  vi.stubGlobal('fetch', async () => new Response(new Uint8Array(bytes)));
  try {
    await warmRoverGeometry();
  } finally {
    vi.unstubAllGlobals();
  }
}, 20000);

function touches(part: Object3D, probe: Box3) {
  const tri = new Triangle();
  let hit = false;
  part.traverseVisible((mesh) => {
    if (!(mesh instanceof Mesh) || hit || !new Box3().setFromObject(mesh).intersectsBox(probe))
      return;
    const {
      index,
      attributes: { position },
    } = mesh.geometry;
    const vertex = (target: Vector3, i: number) =>
      target.fromBufferAttribute(position, index?.getX(i) ?? i).applyMatrix4(mesh.matrixWorld);
    for (let i = 0; i < (index?.count ?? position.count); i += 3) {
      vertex(tri.a, i);
      vertex(tri.b, i + 1);
      vertex(tri.c, i + 2);
      if (tri.intersectsBox(probe)) {
        hit = true;
        return;
      }
    }
  });
  return hit;
}

// Probe the constructor's triangles, not a second set of catalogue bounds.
// The same 10 mm square gauge is then tested by Cannon's live narrow phase.
async function compare(
  selected: StudioRoverPreset,
  settings: StudioRoverSettings,
  gauges: Gauge[],
) {
  const assembly = build(selected, settings);
  const drive = driveAssembly(assembly)!;
  const robot = studioRobotGeometry(assembly);
  const model = await createStudioRover(selected, settings, true);
  try {
    model.group.updateMatrixWorld(true);
    const wheel = (side: string) =>
      model.parts.get('wheel' + side)!.getWorldPosition(new Vector3());
    const axle = wheel('Left').lerp(wheel('Right'), 0.5);
    for (const [x, y, z, height, expected] of gauges) {
      const probe = new Box3(
        new Vector3(axle.x - (y + 5) / 1000, z / 1000, axle.z - (x + 5) / 1000),
        new Vector3(axle.x - (y - 5) / 1000, (z + height) / 1000, axle.z - (x - 5) / 1000),
      );
      const touching = new Set<string>();
      for (const [slot, part] of model.parts) if (touches(part, probe)) touching.add(slot);
      const label = [selected, x, y, z, height].join(' ');
      if (expected) expect(touching, label).toContain(expected);
      else expect(touching.size, label).toBe(0);
      const gauge = {
        id: 'gauge',
        xMeters: 0.6 + (x - 5) / 1000,
        yMeters: 0.5 + (y - 5) / 1000,
        widthMeters: 0.01,
        heightMeters: 0.01,
        baseHeightMeters: z / 1000,
        verticalHeightMeters: height / 1000,
      };
      const world = {
        ...blank,
        robot,
        initialPose: { xMeters: 0.6, yMeters: 0.5, headingRadians: 0 },
        field: { ...blank.field, obstacles: [gauge] },
      };
      const probePhysics = createSpatialPhysics(world, selected, false, drive).rightRobot;
      if (expected) expect(probePhysics, label).toThrow(/препятствие/);
      else expect(probePhysics, label).not.toThrow();
    }
  } finally {
    disposeStudioModel(model.group);
  }
}

describe('Studio constructor • 3D assembly clearances', () => {
  it('supports an inverted robot on the real UNO sockets, leaving the space between them open', async () => {
    await compare('round', {}, [
      [-60, 25, 87, 10, 'controller'],
      [-28, 29, 86, 10, 'controller'],
      [-40, 14, 84, 10, null],
      [-40, -20, 84, 10, null],
      [-17, -25, 84, 10, 'controller'],
    ]);
    await compare('user', {}, [
      [-53, 25, 98, 10, 'controller'],
      [-33, 14, 96, 10, null],
    ]);
  });
  it('distinguishes the TT heatsink, motor casing, drive shaft and four caster posts', async () => {
    await compare('user', {}, [
      [-68, 16, 0, 17, null],
      [-42, 0, 0, 17, 'driver'],
      [-50, 20, 16, 10, null],
      [-50, 34, 16, 10, 'motorLeft'],
      [-51, 50, 18, 10, null],
      [-111, 17, 28, 10, 'casterRiser'],
      [-89, -17, 27, 10, 'caster'],
      [-89, 26, 27, 10, null],
      [-20, 15, 0, 23, 'fasteners'],
      [-20, 15, 0, 20, null],
      [25, 10, 0, 20, 'lineSensor'],
      [25, 10, 0, 16, null],
    ]);
  });
  it('turns the true low side of the heatsink with the inverted TT board', async () => {
    await compare(
      'user',
      { placements: { driver: { x: 0, z: 0.038, rotation: Math.PI / 2, deck: 'underside' } } },
      [
        [-50, -12, 0, 17, null],
        [-50, 12, 0, 17, 'driver'],
      ],
    );
  });
  it('lets a powered TT reverse past a 17 mm post until the actual heatsink catches it', () => {
    const assembly = build('user', {});
    function reverse(y: number) {
      const gauge = {
        id: 'gauge',
        xMeters: 0.455,
        yMeters: 0.5 + (y - 5) / 1000,
        widthMeters: 0.01,
        heightMeters: 0.01,
        verticalHeightMeters: 0.017,
      };
      const world = {
        ...blank,
        robot: studioRobotGeometry(assembly),
        initialPose: { xMeters: 0.6, yMeters: 0.5, headingRadians: 0 },
        field: { ...blank.field, obstacles: [gauge] },
      };
      const run = createSpatialPhysics(world, 'user', false, driveAssembly(assembly));
      for (let i = 0; i < 200; i++) run.step(-0.15, -0.15);
      return 0.6 - run.read().pose.xMeters;
    }
    // At 16 mm offset the post reaches the fins by half a millimetre.
    // At 19 mm it clears their edge and rolls beneath the connectors.
    expect(reverse(16)).toBeCloseTo(0.0845, 3);
    expect(reverse(19)).toBeGreaterThan(0.13);
  });
  it('accounts for N20 encoder hardware, bolt heads and mounting screws below the deck', async () => {
    await compare('round', {}, [
      [30, 40, 0, 24, 'wheelLeft'],
      [30, -40, 0, 24, 'wheelRight'],
      [30, 40, 0, 22, null],
      [49, 19, 0, 22, 'driver'],
      [40, 45, 0, 24, 'fasteners'],
      [40, 35, 0, 24, null],
      [-40, 25, 0, 24, 'battery'],
      [15, 0, 0, 20, 'lineSensor'],
      [15, 0, 0, 16, null],
      [15, 30, 0, 22, null],
      [15, 30, 0, 25, 'motorMounts'],
    ]);
  });
  it('removes just the detachable hardware without deleting the N20 reader', async () => {
    await compare('round', { parts: { fasteners: null } }, [
      [40, 45, 0, 24, null],
      [-40, 25, 0, 24, null],
      [49, 19, 0, 22, null],
      [30, 40, 0, 24, 'wheelLeft'],
    ]);
  });
  it('copies encoder contacts to all axles and fits them to the calibrated track', () => {
    const assembly = build('round', { parts: { drivePack: 'n20-6wd' } });
    const robot = studioRobotGeometry(assembly);
    const drive = fittedDrive(assembly, {
      ...robot,
      wheelTrackMeters: robot.wheelTrackMeters + 0.008,
    })!;
    const sensors = drive.elements.filter((p) => p.slot === 'encoderLeft');
    expect(sensors).toHaveLength(3);
    for (const [index, sensor] of sensors.entries()) {
      const pcb = sensor.contacts![0]!;
      expect(pcb.x).toBeCloseTo(drive.axleOffsets![index]! + 0.016, 8);
      expect(pcb.y).toBeCloseTo((robot.wheelTrackMeters + 0.008) / 2 - 0.0128, 8);
    }
    expect(drive.elements.reduce((a, b) => a + b.mass, 0)).toBeCloseTo(drive.mass, 9);
  });
  it.each(['user', 'round'] as const)(
    'uses the %s lift in 3D with a single axle and counts its mass once',
    (id) => {
      const assembly = build(id, { liftKit: 'gripper' });
      const drive = driveAssembly(assembly)!;
      expect(driveAssembly(assembly)).toBe(drive);
      // Fitting the lift removes the stock TT servo and its arm.
      const bare = driveAssembly(build(id, { parts: { servo: null } }))!;
      expect(drive.pusher).toBeUndefined();
      const parts = warehouseParts(id);
      expect(drive.mass - bare.mass).toBeCloseTo(
        parts.reduce((sum, p) => sum + p.mass, 0),
        9,
      );
      expect(drive.elements.length - bare.elements.length).toBe(parts.length);
      expect(drive.elements.reduce((a, b) => a + b.mass, 0)).toBeCloseTo(drive.mass, 9);
      const world = worldForDrivePack(createStudioEmptyField(), assembly);
      expect(world.physicsProfile).toBe('rigid-body-3d-v1');
      expect(worldForDrivePack(world, assembly)).toBe(world);
    },
  );
  it.each(['user', 'round'] as const)(
    'matches the %s rack, both fingers and counterweight to the field mesh through the full stroke',
    async (id) => {
      const assembly = build(id, {
        liftKit: 'gripper',
        parts: { drivePack: id === 'user' ? 'tt-6wd' : 'n20-6wd' },
      });
      const nominal = studioRobotGeometry(assembly);
      const calibrated = {
        ...nominal,
        bodyLengthMeters: nominal.bodyLengthMeters * 1.15,
        bodyWidthMeters: nominal.bodyWidthMeters * 1.08,
        wheelRadiusMeters: nominal.wheelRadiusMeters * 1.2,
      };
      const fixture = warehouseParts(id);
      for (const robot of [nominal, calibrated]) {
        const lease = acquireStudioFieldAssembly(assembly, robot);
        try {
          const instance = (await lease.ready)!;
          const { model, spin } = instance;
          const rack = model.getObjectByName('warehouse-lift')!;
          const meshes: Mesh[] = [];
          rack.traverse((child) => {
            if (child instanceof Mesh) meshes.push(child);
          });
          expect(meshes).toHaveLength(fixture.length);
          const drive = fittedDrive(assembly, robot)!;
          const solids = drive.elements.filter((p) => p.slot.startsWith('gripper-'));
          expect(solids).toEqual(
            driveAssembly(assembly)!.elements.filter((p) => p.slot.startsWith('gripper-')),
          );
          const sweep = new Map<Mesh, Box3>();
          for (const [degrees, gap] of [
            [105, openGap],
            [55, 0.044],
            [0, openGap],
          ] as const) {
            spin!(0, 0, degrees, undefined, gap);
            model.updateMatrixWorld(true);
            for (const mesh of meshes) {
              const box = new Box3().setFromObject(mesh, true);
              const center = box.getCenter(new Vector3());
              const part = fixture.find(
                (p) =>
                  p.name === mesh.name && Math.sign(p.y) === Math.sign(Math.round(center.y * 1000)),
              )!;
              const mass = solids.find(
                (e) => e.slot === 'gripper-' + mesh.name && Math.sign(e.y) === Math.sign(part.y),
              )!;
              expect(mass.x).toBeCloseTo(center.x, 7);
              expect(mass.y).toBeCloseTo(part.y, 7);
              expect(mass.z).toBeCloseTo(part.z + (part.moving ? 0.105 : 0), 7);
              expect(mass.surface).toBe(part.moving ? undefined : 'box');
              expect(center.y).toBeCloseTo(part.side ? part.side * (gap / 2 + 0.005) : part.y, 7);
              expect(center.z).toBeCloseTo(part.z + (part.moving ? degrees / 1000 : 0), 7);
              const size = box.getSize(new Vector3());
              expect(size.x).toBeCloseTo(mass.length, 7);
              expect(size.y).toBeCloseTo(mass.width, 7);
              expect(size.z).toBeCloseTo(mass.height, 7);
              sweep.set(mesh, (sweep.get(mesh) ?? new Box3()).union(box));
            }
          }
          // A compound chassis never collides with itself in Cannon.
          // Check even the wires of the foremost encoder against the swept
          // carriage and allow only tangent surfaces at the mounting plates.
          if (robot === nominal)
            for (const [mesh, box] of sweep) {
              box.expandByScalar(-1e-5);
              const overlap = model.children
                .filter((node) => node !== rack && touches(node, box))
                .map((node) => node.userData.slot);
              expect(overlap, mesh.name).toEqual([]);
            }
        } finally {
          lease.release();
        }
      }
    },
    20_000,
  );
  it.each(['user', 'round'] as const)(
    'checks the %s parked lift against the live contact solver',
    async (id) => {
      const rear = id === 'user' ? -95 : -73;
      await compare(id, { liftKit: 'gripper' }, [
        [rear, 0, 124, 10, 'warehouse-lift'],
        [rear, 0, 101, 10, 'warehouse-lift'],
        [rear, 0, 95, 10, null],
        [94, 34, 0, 10, 'warehouse-lift'],
        [94, -34, 0, 10, 'warehouse-lift'],
        [94, 0, 0, 10, null],
        [126, 34, 112, 10, 'warehouse-lift'],
        [126, -34, 112, 10, 'warehouse-lift'],
        [126, 0, 112, 10, null],
        [126, 34, 105, 10, null],
        [154, 34, 112, 10, null],
      ]);
    },
  );
});
