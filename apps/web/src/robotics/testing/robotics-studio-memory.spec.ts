// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { Box3, Group } from 'three';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { StudioAssemblyInspector } from '../StudioAssemblyInspector';
import * as rover from '../studio-rover';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { StudioAssemblyViewport } from '../studio-assembly-model';

const gpu = vi.hoisted(() => ({ resize: vi.fn(), frame: vi.fn() }));
vi.mock('three', async (original) => ({
  ...(await original<typeof import('three')>()),
  WebGLRenderer: class {
    domElement = document.createElement('canvas');
    shadowMap = {};
    getPixelRatio() {
      return 1;
    }
    setViewport() {}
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
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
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

it('bakes the inactive saved platform when its card first becomes visible after reopening', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const settings = { parts: { sensor: null }, explode: 1 };
  const bake = vi.spyOn(rover, 'bakeStudioRover').mockResolvedValue(new Group());
  const load = vi.spyOn(GLTFLoader.prototype, 'loadAsync');
  const display = vi.spyOn(StudioAssemblyViewport.prototype, 'display').mockResolvedValue();
  const thumbnails = vi.spyOn(StudioAssemblyViewport.prototype, 'thumbnail');
  let showCard: (() => void) | undefined;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(
        private callback: (entries: { target: Element; isIntersecting: boolean }[]) => void,
      ) {}
      observe(target: HTMLElement) {
        if (target.dataset.preset === 'round')
          showCard = () => this.callback([{ target, isIntersecting: true }]);
      }
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private callback: (entries: { target: Element }[]) => void) {}
      observe(target: HTMLElement) {
        if (target.dataset.preset === 'round') this.callback([{ target }]);
      }
      disconnect() {}
    },
  );
  try {
    await act(async () =>
      root.render(
        createElement(StudioAssemblyInspector, {
          active: true,
          value: { version: 1, selected: 'user', arms: {}, rovers: { round: settings } },
          onCommit: () => true,
        }),
      ),
    );
    expect(display.mock.calls.map(([id]) => id)).toEqual(['user']);
    expect(bake).not.toHaveBeenCalled();
    const card = container.querySelector<HTMLCanvasElement>('canvas[data-preset="round"]')!;
    Object.defineProperties(card, { clientWidth: { value: 90 }, clientHeight: { value: 60 } });
    vi.spyOn(card, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    expect(showCard).toBeTypeOf('function');
    showCard!();
    await Promise.all(thumbnails.mock.results.map((result) => result.value));
    expect(bake).toHaveBeenCalledExactlyOnceWith('round', { parts: { sensor: null } });
    expect(load).not.toHaveBeenCalled();
    expect(card.width).toBe(135);
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
