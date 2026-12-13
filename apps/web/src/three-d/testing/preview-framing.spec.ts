import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { createEmptyThreeDDocument } from '@asa-lab/three-d';
import { SceneRuntime } from '../viewport/SceneRuntime';

// Use the runtime's real camera math without allocating a browser GPU context.
function scene(size: number, aspect: number, readOnly = true) {
  const runtime = Object.create(SceneRuntime.prototype) as SceneRuntime;
  const camera = new THREE.PerspectiveCamera(44.6, aspect, 0.5, 2400);
  camera.position.set(0, 181, 181);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(size, size, size));
  mesh.position.set(20, 10, -5);
  const orbit = {
    target: new THREE.Vector3(),
    minDistance: 35,
    maxDistance: 1200,
    minPolarAngle: 0.001,
    maxPolarAngle: Math.PI - 0.001,
    update() {
      camera.lookAt(this.target);
      camera.updateMatrixWorld();
    },
  };
  const container = { clientWidth: aspect * 500, clientHeight: 500 };
  Object.assign(runtime, {
    readOnly,
    camera,
    orbit,
    container,
    renderer: { setSize: vi.fn() },
    entries: new Map([['cube', { object: mesh }]]),
  });
  runtime.fitToScene();
  return {
    runtime,
    camera,
    orbit,
    distance: () => camera.position.distanceTo(orbit.target),
    resize(width: number, height: number) {
      container.clientWidth = width;
      container.clientHeight = height;
      (runtime as unknown as { resize(): void }).resize();
    },
    extent() {
      const vertices = mesh.geometry.getAttribute('position');
      let extent = 0;
      for (let i = 0; i < vertices.count; i++) {
        const point = new THREE.Vector3()
          .fromBufferAttribute(vertices, i)
          .applyMatrix4(mesh.matrixWorld)
          .project(camera);
        expect(Math.abs(point.z)).toBeLessThan(1);
        extent = Math.max(extent, Math.abs(point.x), Math.abs(point.y));
      }
      return extent;
    },
  };
}

it.each([0.5, 1, 2.2])(
  'frames small and large models at comparable scale in a %s aspect viewer',
  (aspect) => {
    const small = scene(0.3, aspect),
      large = scene(300, aspect);
    expect(large.distance() / small.distance()).toBeCloseTo(1000, 3);
    expect(small.extent()).toBeGreaterThan(0.5);
    expect(small.extent()).toBeCloseTo(large.extent(), 5);
    for (let i = 0; i < 12; i++) {
      small.runtime.orbitBy(45, i % 2 ? 7 : -7);
      expect(small.extent()).toBeLessThan(1);
    }
  },
);

it('preserves relative zoom, direction and pan through a round trip to portrait', () => {
  const view = scene(10, 2);
  view.runtime.zoom(1);
  view.runtime.orbitBy(42, 12);
  const shift = new THREE.Vector3(1, -2, 0);
  view.camera.position.add(shift);
  view.orbit.target.add(shift);
  const initial = view.camera.position.clone(),
    target = view.orbit.target.clone();
  view.resize(320, 800);
  expect(view.distance() / scene(10, 0.4).distance()).toBeCloseTo(0.82, 5);
  expect(view.orbit.target).toEqual(target);
  view.resize(1000, 500);
  expect(view.camera.position.distanceTo(initial)).toBeLessThan(1e-8);
});

it('keeps saved workplane and ruler settings exclusive to the editor', () => {
  const source = createEmptyThreeDDocument();
  const document = {
    ...source,
    grid: Object.freeze({ ...source.grid, visible: true }),
    ruler: Object.freeze({ ...source.ruler, visible: true }),
  };
  for (const readOnly of [true, false]) {
    const runtime = Object.create(SceneRuntime.prototype) as SceneRuntime;
    const syncGrid = vi.fn();
    const syncRuler = vi.fn();
    Object.assign(runtime, {
      readOnly,
      entries: new Map(),
      documentSignature: JSON.stringify(document.nodes),
      manipulator: { setGridSnap: vi.fn(), setSelection: vi.fn() },
      syncGrid,
      syncRuler,
    });
    runtime.setDocument(document, []);
    runtime.setDocument({ ...document, grid: { ...document.grid, snap: 2 } }, []);
    expect(syncGrid).toHaveBeenCalledTimes(readOnly ? 0 : 2);
    expect(syncRuler).toHaveBeenCalledTimes(readOnly ? 0 : 2);
  }
});

it('leaves workplane framing and camera limits unchanged for the editor', () => {
  const editor = scene(0.3, 2, false);
  expect(editor.distance()).toBeCloseTo(55);
  editor.resize(320, 800);
  expect(editor.distance()).toBeCloseTo(55);
  expect(editor.orbit).toMatchObject({ minDistance: 35, maxDistance: 1200 });
});
