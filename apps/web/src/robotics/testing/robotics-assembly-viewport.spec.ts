// @vitest-environment jsdom
import { Box3, CustomBlending, Group, type Scene } from 'three';
import { afterEach, expect, it, vi } from 'vitest';
import { createManipulatorConfig } from '../studio-arm-model.js';
import { StudioAssemblyViewport } from '../studio-assembly-model';

const render = vi.hoisted(() => vi.fn<(scene: Scene) => void>());
const setViewport = vi.hoisted(() => vi.fn());
vi.mock('three', async (importOriginal) => ({
  ...(await importOriginal<typeof import('three')>()),
  WebGLRenderer: class {
    shadowMap = {};
    render = render;
    getPixelRatio = () => 1;
    setPixelRatio() {}
    setSize() {}
    setViewport = setViewport;
    dispose() {}
    forceContextLoss() {}
  },
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  render.mockReset();
  setViewport.mockReset();
});

it('keeps the workspace at the arm base after lowering the tool and reopening that pose', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('devicePixelRatio', 1.5);
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
  const canvas = document.createElement('canvas');
  canvas.width = 1050;
  canvas.height = 751;
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 700, 501));
  const start = createManipulatorConfig('arm-articulated');
  const lowered = { ...start, angles: [0, 85, 85, 90, 0] };
  const viewport = new StudioAssemblyViewport(canvas);

  function workspace() {
    vi.advanceTimersToNextFrame();
    const scene = render.mock.lastCall![0];
    const arm = scene.children.find((object) => object.userData.manipulator)!;
    const backdrop = scene.children.find(
      (object): object is Group => object instanceof Group && object !== arm,
    )!;
    return { arm, backdrop };
  }

  await viewport.display('arm-articulated', start);
  expect(setViewport).toHaveBeenLastCalledWith(0, 0, 700, 751 / 1.5);
  const baseHeight = workspace().backdrop.position.y;
  await viewport.display('arm-articulated', lowered);
  const edited = workspace();
  expect(new Box3().setFromObject(edited.arm).min.y).toBeLessThan(baseHeight - 0.1);
  expect(edited.backdrop.position.y).toBe(baseHeight);
  for (const layer of edited.backdrop.children) {
    expect(layer).toHaveProperty('material.depthWrite', false);
    expect(layer).toHaveProperty('material.transparent', false);
    expect(layer).toHaveProperty('material.blending', CustomBlending);
    expect(layer.renderOrder).toBeLessThan(edited.arm.renderOrder);
  }
  viewport.dispose();

  const reopened = new StudioAssemblyViewport(canvas);
  await reopened.display('arm-articulated', lowered);
  expect(workspace().backdrop.position.y).toBe(baseHeight);
  reopened.dispose();
});
