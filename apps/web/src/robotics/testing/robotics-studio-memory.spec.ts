// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { Box3, Group } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { StudioAssemblyViewport } from '../studio-assembly-model';

const gpu = vi.hoisted(() => ({ resize: vi.fn(), frame: vi.fn() }));
vi.mock('three', async (original) => ({
  ...(await original<typeof import('three')>()),
  WebGLRenderer: class {
    domElement = document.createElement('canvas');
    setSize(w: number, h: number) {
      gpu.resize(w, h);
      this.domElement.width = w;
      this.domElement.height = h;
    }
    render = gpu.frame;
    setPixelRatio() {}
    dispose() {}
    forceContextLoss() {}
  },
}));

it('reuses bitmap storage and model bounds while a card turns and resizes on demand', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  const load = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockResolvedValue({
    scene: new Group(),
  } as Awaited<ReturnType<GLTFLoader['loadAsync']>>);
  const bounds = vi.spyOn(Box3.prototype, 'setFromObject');
  const card = document.createElement('canvas');
  const stage = document.createElement('canvas');
  document.body.append(card, stage);
  let width = 0;
  Object.defineProperties(card, {
    clientWidth: { get: () => width },
    clientHeight: { value: 80 },
  });
  const bitmapWidth = vi.spyOn(card, 'width', 'set');
  const bitmapHeight = vi.spyOn(card, 'height', 'set');
  vi.spyOn(card, 'getContext').mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  const viewer = new StudioAssemblyViewport(stage);
  try {
    await viewer.thumbnail('round', card);
    expect(load).not.toHaveBeenCalled();
    width = 120;
    for (let frame = 0; frame < 60; frame++) await viewer.thumbnail('round', card, frame * 0.09);
    expect(gpu.frame).toHaveBeenCalledTimes(60);
    expect(load).toHaveBeenCalledTimes(1);
    expect(bounds).toHaveBeenCalledTimes(1);
    expect(bitmapWidth).toHaveBeenCalledTimes(1);
    expect(bitmapHeight).toHaveBeenCalledTimes(1);
    expect(gpu.resize.mock.calls).toEqual([[180, 120]]);
    width = 160;
    await viewer.thumbnail('round', card);
    expect(gpu.resize.mock.calls).toEqual([
      [180, 120],
      [240, 120],
    ]);
    expect(bitmapWidth).toHaveBeenCalledTimes(2);
    expect(bitmapHeight).toHaveBeenCalledTimes(1);
  } finally {
    viewer.dispose();
    card.remove();
    stage.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
