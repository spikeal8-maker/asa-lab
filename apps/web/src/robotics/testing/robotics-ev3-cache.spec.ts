// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { BoxGeometry, Group, Mesh } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { isArm, StudioAssemblyViewport } from '../studio-assembly-model';
import { acquireStudioFieldAssembly } from '../studio-field-assembly';
import { acquireStudioEv3, ev3WheelNames } from '../studio-ev3-model';

vi.mock('three', async (original) => ({
  ...(await original<typeof import('three')>()),
  WebGLRenderer: class {
    shadowMap = {};
    render() {}
    dispose() {}
    setPixelRatio() {}
  },
}));

it('classifies EV3 independently of its loader and keeps its thumbnail and inspector on the same chassis', () => {
  expect(isArm('ev3')).toBe(false);
  expect(isArm('round')).toBe(false);
  expect(isArm('user')).toBe(false);
  expect(isArm('arm-articulated')).toBe(true);
  expect(isArm('arm-articulated-long')).toBe(true);
  expect(isArm('arm-parallel')).toBe(true);
});

it('shares a single styled EV3 between inspector and field and releases it after the last transition', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  const scene = new Group();
  const geometry = new BoxGeometry(0.03, 0.06, 0.06);
  const dispose = vi.spyOn(geometry, 'dispose');
  for (const name of ev3WheelNames) {
    const wheel = new Mesh(geometry);
    wheel.name = name;
    scene.add(wheel);
  }
  const load = vi
    .spyOn(GLTFLoader.prototype, 'loadAsync')
    .mockResolvedValue({ scene } as Awaited<ReturnType<GLTFLoader['loadAsync']>>);
  const canvas = document.createElement('canvas');
  const inspector = new StudioAssemblyViewport(canvas);
  const design = { version: 1, selected: 'ev3', arms: {} } as const;
  const field = acquireStudioFieldAssembly(design);
  try {
    const [instance] = await Promise.all([field.ready, inspector.display('ev3', undefined)]);
    if (!instance) throw Error('No field model');
    expect(canvas.dataset.assemblyReady).toBe('true');
    const firstWheel = instance.model.getObjectByName(ev3WheelNames[0]!) as Mesh;
    expect(firstWheel.geometry).toBe(geometry);
    expect(firstWheel.children.length).toBe(2);
    const rest = firstWheel.quaternion.toArray();
    inspector.rotateEv3Wheels(90, -90);
    expect(firstWheel.quaternion.toArray()).toEqual(rest);
    expect(load).toHaveBeenCalledTimes(1);
    inspector.dispose();
    await vi.advanceTimersByTimeAsync(3000);
    expect(dispose).not.toHaveBeenCalled();
    field.release();
    await vi.advanceTimersByTimeAsync(1000);
    const reopened = acquireStudioEv3();
    expect(await reopened.ready).toBe(scene);
    expect(load).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(dispose).not.toHaveBeenCalled();
    reopened.release();
    reopened.release();
    await vi.advanceTimersByTimeAsync(3000);
    expect(dispose).toHaveBeenCalledTimes(1);
  } finally {
    field.release();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
