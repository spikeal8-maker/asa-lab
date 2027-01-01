import { readFileSync } from 'node:fs';
import { Box3, Group, Matrix4, Mesh, Triangle, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { studioRobotGeometry } from '@asa-lab/robotics/document';
import { createSpatialPhysics } from '@asa-lab/robotics/runtime';
import { poseStudioEv3Lift } from '../studio-ev3-model';
import { disposeStudioModel } from '../studio-model-resources';
import { createStudioEmptyField, setRoboticsPhysicsMode } from '../world';

const blank = setRoboticsPhysicsMode(createStudioEmptyField(), 'spatial');
const robot = studioRobotGeometry({ version: 1, selected: 'ev3', arms: {} });
const initialPose = { xMeters: 0.6, yMeters: 0.5, headingRadians: 0 };
let scene: Group;

beforeAll(async () => {
  const glb = readFileSync('apps/web/src/robotics/assets/studio-ev3.glb');
  scene = (await new GLTFLoader().parseAsync(Uint8Array.from(glb).buffer, '')).scene;
  scene.applyMatrix4(
    new Matrix4().makeBasis(new Vector3(0, 1, 0), new Vector3(0, 0, 1), new Vector3(1, 0, 0)),
  );
});
afterAll(() => disposeStudioModel(scene));

// 10 × 10 mm gauge in axle coordinates, with independently variable elevation.
type Probe = [x: number, y: number, bottom: number, height: number, mesh: string | null];
function check(gauges: Probe[], angle = 105, s2 = true) {
  poseStudioEv3Lift(scene, angle);
  scene.getObjectByName('S2')!.visible = s2;
  scene.updateMatrixWorld(true);
  for (const [x, y, z, h, expected] of gauges) {
    const label = [x, y, z, h, angle, s2].join(' ');
    const box = new Box3(
      new Vector3((x - 5) / 1000, (y - 5) / 1000, z / 1000),
      new Vector3((x + 5) / 1000, (y + 5) / 1000, (z + h) / 1000),
    );
    const tri = new Triangle();
    const hits = new Set<string>();
    scene.traverseVisible((mesh) => {
      if (!(mesh instanceof Mesh) || !new Box3().setFromObject(mesh).intersectsBox(box)) return;
      const {
        index,
        attributes: { position },
      } = mesh.geometry;
      const set = (vector: Vector3, i: number) =>
        vector.fromBufferAttribute(position, index?.getX(i) ?? i).applyMatrix4(mesh.matrixWorld);
      for (let i = 0; i < (index?.count ?? position.count); i += 3) {
        set(tri.a, i);
        set(tri.b, i + 1);
        set(tri.c, i + 2);
        if (tri.intersectsBox(box)) {
          hits.add(mesh.name);
          break;
        }
      }
    });
    if (expected) expect(hits, label).toContain(expected);
    else expect(hits.size, label).toBe(0);
    // rightRobot checks the parked assembly only. The lowered pose is
    // checked under power against movable objects below.
    if (angle !== 105) continue;
    const gauge = {
      id: 'gauge',
      xMeters: initialPose.xMeters + box.min.x,
      yMeters: initialPose.yMeters + box.min.y,
      widthMeters: 0.01,
      heightMeters: 0.01,
      baseHeightMeters: box.min.z,
      verticalHeightMeters: h / 1000,
    };
    const world = { ...blank, robot, initialPose, field: { ...blank.field, obstacles: [gauge] } };
    const test = createSpatialPhysics(world, 'ev3', false, undefined, undefined, s2).rightRobot;
    if (expected) expect(test, label).toThrow(/препятствие/);
    else expect(test, label).not.toThrow();
  }
}

describe('EV3 45544 • contact envelopes versus the mounted GLB', () => {
  const chassis = 'Chassis_and_motors',
    wheel = '56_mm_Technic_wheel_and_tire';
  const fork = 'Medium_motor_lift_fork_pivot',
    line = 'Color_sensor_1';
  it('clears the tunnel between motors, the rear shoulders and the brick sides', () => {
    check([
      [-105, 35, 0, 20, null],
      [-100, -28, 0, 26, null],
      [-66, 0, 0, 32, null],
      [-38, 0, 0, 32, null],
      [-68, 17, 0, 24, chassis],
      [-82, 20, 0, 26, chassis],
      [-88, 41, 50, 12, chassis],
      [-98, 33, 109, 14, null],
      [-80, 42, 92, 10, null],
      [-45, 42, 92, 10, null],
      [0, 20, 0, 18, chassis],
    ]);
  });
  it.each([-1, 1])('distinguishes wheel %i tyre, hub and outer clearance', (side) => {
    check([
      [0, side * 86, 22, 10, wheel],
      [15, side * 85, 19, 10, null],
      [15, side * 84, 19, 10, wheel],
      [0, side * 72, 49, 10, wheel],
    ]);
  });
  it('keeps S3 and the narrow S4 lug when the S2 sensor is removed', () => {
    for (const s2 of [true, false])
      check(
        [
          [57, 63, 0, 18, s2 ? line : null],
          [57, -63, 0, 18, line],
          [57, -63, 0, 14, null],
          [63, 74, 34, 10, null],
          [63, -74, 34, 10, null],
          [41, 0, 0, 11, 'Ultrasonic_sensor_1'],
          [41, 10, 0, 11, null],
          [50, 15, 0, 18, 'Ultrasonic_sensor_1'],
          [50, -20, 0, 17, null],
        ],
        105,
        s2,
      );
  });
  it('keeps the light gap behind the tip axle in both fork poses', () => {
    check([
      [62, 20, 127, 10, fork],
      [62, -20, 127, 10, fork],
      [62, 0, 124, 10, fork],
      [72, 32, 89, 10, fork],
      [72, -32, 89, 10, fork],
      [72, 0, 89, 10, null],
      [64, 17, 93, 10, null],
      [56, 0, 54, 10, fork],
      [62, 20, 130, 10, null],
    ]);
    check(
      [
        [111, 0, 20, 10, fork],
        [111, 22, 18, 10, fork],
        [111, -22, 18, 10, fork],
        [111, 45, 18, 10, null],
        [111, 0, 27, 10, null],
        [85, 32, 18, 10, fork],
        [85, 0, 18, 10, null],
        [85, -17, 18, 10, null],
      ],
      0,
    );
  });
  it('stalls an empty fork under a fixed shelf without lifting the chassis and allows retreat', () => {
    const roof = {
      kind: 'box' as const,
      fixed: true,
      id: 'roof',
      widthMeters: 0.054,
      depthMeters: 0.08,
      heightMeters: 0.01,
      baseHeightMeters: 0.058,
      xMeters: 0.78,
      yMeters: 0.5,
      headingRadians: 0,
      massKg: 0.08,
      contactFrictionCoefficient: 0.45,
      slidingFrictionCoefficient: 0.25,
      restitution: 0,
    };
    const run = createSpatialPhysics(
      { ...blank, robot, initialPose, field: { ...blank.field, bodies: [roof] } },
      'ev3',
    );
    const advance = (n: number, speed = 0) => {
      for (let i = 0; i < n; ++i) run.step(speed, speed);
      return run.read();
    };
    run.setLift(0);
    advance(200);
    advance(120, 0.1);
    const ready = advance(50);
    expect(ready.pose.xMeters).toBeGreaterThan(0.65);
    run.setLift(70);
    const stalled = advance(240);
    const fork = stalled.drive!.lift!;
    expect(fork).toMatchObject({ blocked: true, loadKg: 0, target: 70 });
    expect(fork.degrees).toBeGreaterThan(20);
    expect(fork.degrees).toBeLessThan(28);
    expect(stalled.chassis!.centerZMeters).toBeCloseTo(ready.chassis!.centerZMeters, 4);
    expect(stalled.pose.xMeters).toBeCloseTo(ready.pose.xMeters, 4);
    run.setLift(0);
    expect(advance(200).drive!.lift).toMatchObject({ blocked: false, degrees: 0 });
  });
  it.each([0, 105])(
    'drives with the fork at %i° past adjacent objects without sweeping the whole lane',
    (angle) => {
      const bodies = [0, 0.028, -0.028, 0.057, -0.057].map((y, i) => ({
        kind: 'box' as const,
        id: 'cargo' + i,
        xMeters: 0.75,
        yMeters: 0.5 + y,
        widthMeters: 0.018,
        depthMeters: 0.018,
        heightMeters: 0.04,
        headingRadians: 0,
        massKg: 0.03,
        contactFrictionCoefficient: 0.45,
        slidingFrictionCoefficient: 0.25,
        restitution: 0,
      }));
      const world = { ...blank, robot, initialPose, field: { ...blank.field, bodies } };
      const run = createSpatialPhysics(world, 'ev3');
      run.setLift(angle);
      for (let i = 0; i < 220; i++) run.step(0, 0);
      for (let i = 0; i < 100; i++) run.step(0.1, 0.1);
      const state = run.read();
      expect(state.drive?.lift?.degrees).toBe(angle);
      expect(state.pose.xMeters).toBeGreaterThan(0.638);
      for (const [i, body] of bodies.entries()) {
        const moved = state.bodies!.find((p) => p.id === body.id)!;
        if (i > 2 || angle === 105) expect(moved.xMeters).toBeCloseTo(body.xMeters, 3);
        else {
          expect(moved.xMeters - body.xMeters).toBeGreaterThan(0.01);
          const face = moved.xMeters - body.widthMeters / 2 - state.pose.xMeters;
          expect(face).toBeCloseTo(i === 0 ? 0.11459 : 0.11569, 3);
        }
      }
      expect(state.drive?.lift?.carried).toBeUndefined();
    },
  );
});
