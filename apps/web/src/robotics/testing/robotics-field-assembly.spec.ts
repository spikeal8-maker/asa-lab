// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { Group, Vector3, Mesh, type Object3D } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { expect, it, vi } from 'vitest';
import { studioRobotGeometry, type StudioAssemblyDocument } from '@asa-lab/robotics/document';
import { attachStudioRobotModel, disposeStudioRobotModel } from '../studio-robot-model';
import {
  acquireStudioFieldAssembly,
  studioFieldKey,
  usesPresetCad,
} from '../studio-field-assembly';
import { createManipulatorConfig } from '../studio-arm-model.js';

function meshOf(root: Group) {
  const meshes: Mesh[] = [];
  root.traverse((object: Object3D) => {
    if (object instanceof Mesh) meshes.push(object);
  });
  return meshes[0]!;
}

it('shares constructor geometry across observers, keeps independent wheel pivots and retires only the final lease', async () => {
  const data = readFileSync('apps/web/src/robotics/assets/studio-constructor/geometry.bin.gz');
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(new Response('wrong asset'))
    .mockResolvedValueOnce(new Response(Uint8Array.from(data)));
  vi.stubGlobal('fetch', fetcher);
  try {
    const base = { version: 1, selected: 'user', arms: {} } as const;
    expect(usesPresetCad(base)).toBe(true);
    const tuned = {
      ...base,
      rovers: { user: { calibration: { motor: 'kit' as const, radialNPerMm: 25 } } },
    };
    expect(usesPresetCad(tuned)).toBe(true);
    expect(studioFieldKey(tuned)).toBe(studioFieldKey(base));
    expect(usesPresetCad({ ...base, selected: 'round' })).toBe(true);
    const edited = { ...base, rovers: { user: { parts: { sensor: null } } } };
    expect(usesPresetCad(edited)).toBe(false);
    const invalid = acquireStudioFieldAssembly(edited);
    await expect(invalid.ready).rejects.toThrow('Повреждены данные');
    invalid.release();

    const left = acquireStudioFieldAssembly(edited);
    const right = acquireStudioFieldAssembly({
      ...edited,
      rovers: { user: { ...edited.rovers.user, explode: 0.5 } },
    });
    const [a, b] = await Promise.all([left.ready, right.ready]);
    if (!a || !b) throw Error('Missing model');
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(a.model).not.toBe(b.model);
    expect(a.model.children.some((child) => child.userData.slot === 'sensor')).toBe(false);
    const geometry = meshOf(a.model).geometry;
    expect(geometry).toBe(meshOf(b.model).geometry);
    const dispose = vi.spyOn(geometry, 'dispose');
    const wheel = (model: Group) =>
      model.children.find((child) => child.userData.slot === 'wheelLeft')!.getObjectByName('spin')!;
    a.spin?.(0.75, 0.12);
    expect(wheel(a.model).rotation.x).toBeCloseTo(-0.75);
    expect(wheel(b.model).rotation.x).toBeCloseTo(0);
    expect(wheel(a.model).getWorldPosition(new Vector3()).y).toBeCloseTo(0.0626, 6);
    left.release();
    await Promise.resolve();
    expect(dispose).not.toHaveBeenCalled();
    right.release();
    right.release();
    await Promise.resolve();
    await Promise.resolve();
    expect(dispose).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(['user', 'round'] as const)(
  'fits edited %s to Arduino calibration without mutating the simultaneous Studio instance',
  async (selected) => {
    const data = readFileSync('apps/web/src/robotics/assets/studio-constructor/geometry.bin.gz');
    vi.stubGlobal('fetch', async () => new Response(Uint8Array.from(data)));
    vi.stubGlobal('WebGL2RenderingContext', class {});
    const design: StudioAssemblyDocument = {
      version: 1,
      selected,
      arms: {},
      rovers: { [selected]: { parts: { battery: 'battery-4aa' } } },
    };
    const nominal = studioRobotGeometry(design);
    const robot = {
      ...nominal,
      bodyWidthMeters: 0.13,
      wheelTrackMeters: 0.18,
      wheelRadiusMeters: 0.04,
      wheelWidthMeters: 0.03,
      sensorForwardMeters: 0.105,
      sensorLateralMeters: -0.02,
      sensorHeadingRadians: Math.PI / 3,
    };
    const original = acquireStudioFieldAssembly(design, nominal);
    const field = new Group();
    try {
      await new Promise<void>((ready) =>
        attachStudioRobotModel(field, robot, ready, false, design),
      );
      expect(field.userData.studioCad).toBe('ready');
      const standard = (await original.ready)!.model;
      const calibrated = field.children[0] as Group;
      expect(meshOf(calibrated).geometry).toBe(meshOf(standard).geometry);
      for (const [model, expected] of [
        [calibrated, robot],
        [standard, nominal],
      ] as const) {
        model.updateMatrixWorld(true);
        for (const side of ['Left', 'Right']) {
          const wheel = model.getObjectByName('wheel' + side)!;
          const pivot = wheel.getObjectByName('spin')!.getWorldPosition(new Vector3());
          expect(pivot.y).toBeCloseTo(
            ((side === 'Left' ? 1 : -1) * expected.wheelTrackMeters) / 2,
            8,
          );
          expect(pivot.z).toBeCloseTo(expected.wheelRadiusMeters, 8);
          expect(wheel.scale.x * nominal.wheelWidthMeters).toBeCloseTo(
            expected.wheelWidthMeters,
            8,
          );
        }
        const sensor = model.getObjectByName('sensor')!;
        const face = sensor.localToWorld(new Vector3(0, 0, -0.0125));
        expect(face.x).toBeCloseTo(expected.sensorForwardMeters, 8);
        expect(face.y).toBeCloseTo(expected.sensorLateralMeters, 8);
        expect(sensor.rotation.y).toBeCloseTo(expected.sensorHeadingRadians, 8);
      }
    } finally {
      disposeStudioRobotModel(field);
      original.release();
      vi.unstubAllGlobals();
    }
  },
);

it('keeps mirrored B/C pivots in the field frame and cancels stale EV3 recipients', async () => {
  const bytes = readFileSync('apps/web/src/robotics/assets/studio-ev3.glb');
  const gltf = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '');
  const load = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockResolvedValue(gltf);
  const design = { version: 1, selected: 'ev3', arms: {} } as const;
  const retired = acquireStudioFieldAssembly(design);
  const active = acquireStudioFieldAssembly(design);
  retired.release();
  try {
    expect(await retired.ready).toBeUndefined();
    const ev3 = await active.ready;
    if (!ev3) throw Error('Missing EV3');
    expect(load).toHaveBeenCalledTimes(1);
    const wheels = ['Left_drive_wheel', 'Right_drive_wheel'].map((name) =>
      ev3.model.getObjectByName(name)!,
    );
    ev3.spin?.(0.5, 0.5);
    ev3.model.updateMatrixWorld(true);
    for (const [index, wheel] of wheels.entries()) {
      const center = wheel.getWorldPosition(new Vector3());
      expect(center.x).toBeCloseTo(0, 6);
      expect(center.y).toBeCloseTo(index === 0 ? 0.0656 : -0.0656, 6);
      expect(center.z).toBeCloseTo(0.028, 6);
    }
    const pose = wheels.map((w) => w.quaternion.toArray());
    ev3.spin?.(0.5, 0.5);
    expect(wheels.map((w) => w.quaternion.toArray())).toEqual(pose);
  } finally {
    active.release();
    load.mockRestore();
  }
}, 15_000);

it.each(['arm-parallel', 'arm-articulated'] as const)(
  'animates %s in place without replacing its meshes',
  async (selected) => {
    const config = createManipulatorConfig(selected);
    const design = (angle: number): StudioAssemblyDocument => ({
      version: 1,
      selected,
      arms: {
        [selected]: {
          gripper: config.gripper,
          tool: config.tool,
          toolActive: false,
          angles: [angle, ...config.angles.slice(1)],
        },
      },
    });
    expect(studioFieldKey(design(0))).toEqual(studioFieldKey(design(20)));
    const handle = acquireStudioFieldAssembly(design(0));
    try {
      const arm = await handle.ready;
      if (!arm) throw Error('Missing arm');
      const mesh = meshOf(arm.model);
      const joints = arm.model.children.map((node) => node.position.clone());
      const base = arm.model.position.clone();
      arm.pose?.(design(20));
      expect(
        arm.model.children.some((node, i) => node.position.distanceTo(joints[i]!) > 0.005),
      ).toBe(true);
      expect(arm.model.userData.armAngles[0]).toBe(20);
      expect(arm.model.position).toEqual(base);
      expect(meshOf(arm.model)).toBe(mesh);
    } finally {
      handle.release();
    }
  },
);

it('moves the SG90 in the observer without rebuilding the field or moving the other instance', async () => {
  const data = readFileSync('apps/web/src/robotics/assets/studio-constructor/geometry.bin.gz');
  vi.stubGlobal('fetch', async () => new Response(Uint8Array.from(data)));
  const design = (servoAngle: number): StudioAssemblyDocument => ({
    version: 1,
    selected: 'user',
    arms: {},
    rovers: { user: { servoLevel: 'upper', servoAngle } },
  });
  const first = acquireStudioFieldAssembly(design(0)),
    second = acquireStudioFieldAssembly(design(90));
  try {
    expect(studioFieldKey(design(0))).toEqual(studioFieldKey(design(110)));
    const [a, b] = await Promise.all([first.ready, second.ready]);
    expect(b!.model.getObjectByName('servo-hinge')?.rotation.y).toBeCloseTo(0, 6);
    a!.pose!(design(110));
    b!.pose!(design(0));
    expect(a!.model.getObjectByName('servo-hinge')?.rotation.y).toBeCloseTo(Math.PI / 9, 6);
    expect(b!.model.getObjectByName('servo-hinge')?.rotation.y).toBeCloseTo(-Math.PI / 2, 6);
  } finally {
    first.release();
    second.release();
    vi.unstubAllGlobals();
  }
});
