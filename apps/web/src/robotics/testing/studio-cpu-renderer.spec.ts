import { describe, expect, it, vi } from 'vitest';
import {
  BoxGeometry,
  BufferGeometry,
  Color,
  DataTexture,
  DoubleSide,
  Float32BufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  OrthographicCamera,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
} from 'three';
import { createFieldTrail } from '../studio-field-trail';
import { createRoboticsWorldState, createStudioEmptyField } from '../world';
import { StudioCpuRenderer, studioRenderer } from '../studio-3d-renderer';

function target() {
  let data: Uint8ClampedArray;
  const context = {
    createImageData: (w: number, h: number) => ({
      data: new Uint8ClampedArray(4 * w * h),
      width: w,
      height: h,
    }),
    putImageData: vi.fn((image: ImageData) => {
      data = image.data;
    }),
  };
  const canvas = {
    width: 0,
    height: 0,
    dataset: {},
    getContext: vi.fn((type: string) => (type === '2d' ? context : null)),
  } as unknown as HTMLCanvasElement;
  const renderer = new StudioCpuRenderer(canvas, true);
  renderer.setSize(64, 64);
  const pixel = (x: number, y: number) =>
    Array.from(data.slice((y * 64 + x) * 4, (y * 64 + x + 1) * 4));
  return { renderer, canvas, context, pixel };
}

describe('Studio software 3D', () => {
  it.each([
    new OrthographicCamera(-0.5, 0.5, 0.5, -0.5, 0.01, 5),
    new PerspectiveCamera(28, 1, 0.01, 5),
  ])('keeps subpixel samples visible on a deck but not through it in $type', (camera) => {
    const { renderer, pixel } = target();
    const scene = new Scene();
    const path = createFieldTrail([], 0.004);
    const deck = new Mesh(
      new BoxGeometry(0.38, 0.4, 0.08),
      new MeshBasicMaterial({ color: 0xff0000 }),
    );
    deck.position.z = 0.16;
    scene.add(path.group, deck);
    camera.position.z = 2;
    const base = createRoboticsWorldState(createStudioEmptyField());
    function paint(surfaceZMeters: number) {
      const trail = Array.from({ length: 161 }, (_, n) => ({
        xMeters: -0.4 + n * 0.005,
        yMeters: 0,
        headingRadians: 0,
        surfaceZMeters,
      }));
      path.update({ ...base, trail }, true);
      path.prepare(camera, 64, 64);
      renderer.render(scene, camera);
    }
    paint(0);
    // The line reaches the left edge of the bridge and disappears underneath.
    for (let x = 12; x < 18; x++) expect(pixel(x, 32)[2]).toBeGreaterThan(170);
    expect(pixel(32, 32)).toEqual([255, 0, 0, 255]);
    paint(0.2);
    for (let x = 24; x < 40; x++) expect(pixel(x, 32)[2]).toBeGreaterThan(170);
    path.update(undefined, false);
    renderer.render(scene, camera);
    expect(pixel(32, 32)).toEqual([255, 0, 0, 255]);
    renderer.dispose();
  });

  it('keeps pen lifts and changes between disconnected decks separate', () => {
    const trace = createFieldTrail([], 0.004);
    const camera = new OrthographicCamera(-1, 1, 1, -1, 0.01, 10);
    camera.position.z = 2;
    const state = createRoboticsWorldState(createStudioEmptyField());
    const trail = [0, 0, 0.15, 0.15].map((surfaceZMeters, i) => ({
      xMeters: i * 0.005,
      yMeters: 0,
      headingRadians: 0,
      surfaceZMeters,
    }));
    const line = trace.group.getObjectByName('robot-motion-trace') as Mesh;
    trace.update({ ...state, trail }, true);
    expect(line.geometry.drawRange.count).toBe(12);
    trace.update(
      {
        ...state,
        penTrace: true,
        trail: trail.map((p, i) => ({
          ...p,
          surfaceZMeters: 0.08,
          ...(i === 2 ? { penStart: true as const } : {}),
        })),
      },
      true,
    );
    trace.prepare(camera, 360, 360);
    expect(line.geometry.drawRange.count).toBe(12);
    expect(line.geometry.getAttribute('position').getZ(6)).toBeCloseTo(0.084, 7);
  });

  it('switches on missing or rejected WebGL and fails explicitly if both contexts are blocked', () => {
    const { canvas, context } = target();
    delete canvas.dataset.studioRenderer;
    vi.stubGlobal('CanvasRenderingContext2D', class {});
    try {
      const get = vi.mocked(canvas.getContext).mockClear();
      get
        .mockReturnValueOnce(null)
        .mockReturnValueOnce(context as unknown as CanvasRenderingContext2D);
      expect(studioRenderer(canvas)).toBeInstanceOf(StudioCpuRenderer);
      expect(get.mock.calls.map((args) => args[0])).toEqual(['webgl2', '2d']);
      delete canvas.dataset.studioRenderer;
      get
        .mockImplementationOnce(() => {
          throw new Error('blocked');
        })
        .mockReturnValueOnce(context as unknown as CanvasRenderingContext2D);
      expect(studioRenderer(canvas)).toBeInstanceOf(StudioCpuRenderer);
      get.mockReturnValue(null);
      expect(() => studioRenderer(canvas)).toThrow('холсту');
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it.each([new OrthographicCamera(-2, 2, 2, -2, 0.1, 10), new PerspectiveCamera(55, 1, 0.1, 10)])(
    'uses depth in both draw orders and follows the camera with $type',
    (camera) => {
      const { renderer, pixel } = target();
      const scene = new Scene();
      const block = (color: number, z: number) => {
        const mesh = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial({ color }));
        mesh.position.z = z;
        scene.add(mesh);
        return mesh;
      };
      const front = block(0xff0000, 1.1);
      block(0x0000ff, 0);
      camera.position.z = 4;
      renderer.render(scene, camera);
      expect(pixel(32, 32)).toEqual([255, 0, 0, 255]);
      front.renderOrder = 2;
      renderer.render(scene, camera);
      expect(pixel(32, 32)).toEqual([255, 0, 0, 255]);
      front.position.x = 1.5;
      renderer.render(scene, camera);
      expect(pixel(32, 32)).toEqual([0, 0, 255, 255]);
      camera.position.x = -3;
      renderer.render(scene, camera);
      expect(pixel(32, 32)[3]).toBe(0);
    },
  );
  it.each([-0.61, 0.61])(
    'keeps every visible pixel of a thin oblique wall at %s radians',
    (angle) => {
      const { renderer, pixel } = target();
      const camera = new OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
      camera.position.z = 2;
      const scene = new Scene();
      const wall = new Mesh(new PlaneGeometry(3, 0.09), new MeshBasicMaterial({ color: 0xff0000 }));
      wall.rotation.z = angle;
      wall.position.set(0, 0.013, 0.1);
      // Submit the floor last so a missing wall depth write would hide the strip.
      scene.add(
        wall,
        new Mesh(new PlaneGeometry(2, 2), new MeshBasicMaterial({ color: 0x0000ff })),
      );
      renderer.render(scene, camera);
      const missed: number[] = [];
      for (let y = 0; y < 64; y++)
        for (let x = 0; x < 64; x++) {
          const dx = (x + 0.5) / 32 - 1;
          const dy = 1 - (y + 0.5) / 32 - wall.position.y;
          const onWall = Math.abs(dy * Math.cos(angle) - dx * Math.sin(angle)) < 0.045;
          const [red, , blue, alpha] = pixel(x, y);
          if (red !== (onWall ? 255 : 0) || blue !== (onWall ? 0 : 255) || alpha !== 255)
            missed.push(y * 64 + x);
        }
      expect(missed).toEqual([]);
    },
  );
  it('projects instances with individual colors and texture alpha', () => {
    const { renderer, pixel } = target();
    const camera = new OrthographicCamera(-2, 2, 2, -2, 0.1, 10);
    camera.position.z = 2;
    const scene = new Scene();
    const map = new DataTexture(new Uint8Array([255, 255, 255, 180]), 1, 1);
    const bodies = new InstancedMesh(
      new PlaneGeometry(1, 1),
      new MeshBasicMaterial({ map, transparent: true }),
      2,
    );
    bodies.setMatrixAt(0, new Matrix4().makeTranslation(-1, 0, 0));
    bodies.setMatrixAt(1, new Matrix4().makeTranslation(1, 0, 0));
    bodies.setColorAt(0, new Color(0xff0000));
    bodies.setColorAt(1, new Color(0x00ff00));
    scene.add(bodies);
    renderer.render(scene, camera);
    expect(pixel(16, 34)).toEqual([255, 0, 0, 180]);
    expect(pixel(48, 34)).toEqual([0, 255, 0, 180]);
    expect(pixel(32, 34)[3]).toBe(0);
  });
  it('clips triangles crossing the camera and bounds memory on large displays', () => {
    const { renderer, pixel, canvas, context } = target();
    const scene = new Scene();
    const camera = new PerspectiveCamera(60, 1, 0.1, 20);
    const shape = new BufferGeometry();
    shape.setAttribute(
      'position',
      new Float32BufferAttribute([-0.8, -0.7, -2, 0.8, -0.7, -2, 0, 0.8, 0.2], 3),
    );
    scene.add(new Mesh(shape, new MeshBasicMaterial({ color: 0x00ff00, side: DoubleSide })));
    renderer.render(scene, camera);
    expect(pixel(32, 32)).toEqual([0, 255, 0, 255]);
    renderer.setPixelRatio(3);
    renderer.setSize(3840, 2160);
    expect(canvas.width * canvas.height).toBeLessThan(782000);
    renderer.dispose();
    renderer.render(scene, camera);
    expect(context.putImageData).toHaveBeenCalledTimes(1);
  });
});
