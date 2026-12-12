// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { Group, Vector3, Mesh, type Object3D } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { expect, it, vi } from 'vitest';
import type { StudioAssemblyDocument } from '@asa-lab/robotics/document';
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
