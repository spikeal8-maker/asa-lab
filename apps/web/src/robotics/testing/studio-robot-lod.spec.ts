import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { createStudioRoboticsProject } from '@asa-lab/robotics/document';
import {
  Box3,
  Group,
  Mesh,
  MeshStandardMaterial,
  OrthographicCamera,
  Scene,
  Vector3,
  type BufferGeometry,
  type Object3D,
  type Vector4,
  type WebGLRenderer,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { expect, it, vi } from 'vitest';
import {
  attachStudioRobotModel,
  disposeStudioRobotModel,
  readStudioRobotFit,
} from '../studio-robot-model';

async function loadGltf(filename: string) {
  const data = await readFile(new URL(`../assets/${filename}`, import.meta.url));
  const gltf = await new GLTFLoader().parseAsync(Uint8Array.from(data).buffer, '');
  return { gltf, bytes: data.byteLength };
}

async function load(filename: string) {
  const { gltf, bytes } = await loadGltf(filename);
  const parts = new Map<string, Mesh>();
  const assembly = gltf.scene.getObjectByName('StudioTT')!;
  assembly.traverse((part: Object3D) => {
    if (part instanceof Mesh) parts.set(part.name, part);
  });
  const triangles = [...parts.values()].reduce((total, part) => {
    return total + part.geometry.index!.count / 3;
  }, 0);
  return { assembly, parts, triangles, bytes };
}

function paintedVertices(mesh: Mesh) {
  const position = mesh.geometry.getAttribute('position');
  const color = mesh.geometry.getAttribute('color');
  return Array.from({ length: position.count }, (_, i) =>
    [
      position.getX(i),
      position.getY(i),
      position.getZ(i),
      color.getX(i),
      color.getY(i),
      color.getZ(i),
    ].join(','),
  );
}

it('keeps the original Studio CAD pivots and painted parts within field detail budgets', async () => {
  const [full, medium, distant] = await Promise.all([
    load('studio-tt.glb'),
    load('studio-tt-lod.glb'),
    load('studio-tt-distant.glb'),
  ]);
  expect(medium.bytes).toBeLessThan(full.bytes / 2);
  expect(medium.triangles).toBeLessThan(full.triangles / 2);
  expect(distant.bytes).toBeLessThan(300_000);
  expect(distant.triangles).toBeLessThan(6_000);

  for (const tier of [medium, distant]) {
    expect(tier.assembly.userData).toEqual(full.assembly.userData);
    expect([...tier.parts.keys()]).toEqual([...full.parts.keys()]);
    for (const [name, source] of full.parts) {
      const part = tier.parts.get(name)!;
      expect(part.position.toArray()).toEqual(source.position.toArray());
      expect(part.quaternion.toArray()).toEqual(source.quaternion.toArray());
      expect(part.geometry.index!.count).toBeGreaterThan(0);
      expect(part.geometry.hasAttribute('normal')).toBe(true);
      expect(part.geometry.hasAttribute('color')).toBe(true);
      expect(part.material).toBeInstanceOf(MeshStandardMaterial);
      expect((part.material as MeshStandardMaterial).vertexColors).toBe(true);
      const sourcePaint = new Set(paintedVertices(source));
      expect(
        paintedVertices(part).every((vertex) => sourcePaint.has(vertex)),
        name,
      ).toBe(true);
    }
    for (const name of ['wheelLeft', 'wheelRight', 'chassis', 'sensor']) {
      const source = full.parts.get(name)!.geometry;
      const part = tier.parts.get(name)!.geometry;
      source.computeBoundingBox();
      part.computeBoundingBox();
      const maximumShift = name === 'chassis' ? 0 : name === 'sensor' ? 0.001 : 0.003;
      expect(part.boundingBox!.min.distanceTo(source.boundingBox!.min)).toBeLessThanOrEqual(
        maximumShift,
      );
      expect(part.boundingBox!.max.distanceTo(source.boundingBox!.max)).toBeLessThanOrEqual(
        maximumShift,
      );
    }
  }
});

it.each([false, true])(
  'shares the field tier and loads full TT CAD on visible zoom (first request fails: %s)',
  async (failOnce) => {
    const scene = new Scene();
    const group = new Group();
    scene.add(group);
    const [distant, medium, full] = await Promise.all([
      loadGltf('studio-tt-distant.glb'),
      loadGltf('studio-tt-lod.glb'),
      loadGltf('studio-tt.glb'),
    ]);
    const loadAsync = vi
      .spyOn(GLTFLoader.prototype, 'loadAsync')
      .mockResolvedValueOnce(distant.gltf)
      .mockResolvedValueOnce(medium.gltf);
    if (failOnce) loadAsync.mockRejectedValueOnce(new Error('offline'));
    loadAsync.mockResolvedValueOnce(full.gltf);
    vi.stubGlobal('WebGL2RenderingContext', class {});
    const previous = scene.onBeforeRender;
    try {
      const invalidated = vi.fn();
      attachStudioRobotModel(group, createStudioRoboticsProject().world.robot, invalidated);
      await vi.waitFor(() => expect(invalidated).toHaveBeenCalledTimes(1));
      const deck = group.getObjectByName('chassis') as Mesh<BufferGeometry, MeshStandardMaterial>;
      const camera = new OrthographicCamera(-0.5, 0.5, 0.5, -0.5, 0.01, 8);
      camera.position.z = 2;
      camera.updateMatrixWorld();
      const renderer = {
        getViewport: (viewport: Vector4) => viewport.set(0, 0, 262, 262),
      } as WebGLRenderer;
      const size = new Box3().setFromObject(group).getSize(new Vector3());
      function render(pixels: number, x = 0) {
        group.position.x = x;
        scene.updateMatrixWorld();
        camera.zoom = pixels / (262 * Math.max(size.x, size.y));
        camera.updateProjectionMatrix();
        scene.onBeforeRender(renderer, scene, camera, deck.geometry, deck.material, group);
        return deck.geometry;
      }

      const initial = render(40);
      expect(loadAsync).toHaveBeenCalledTimes(1);
      render(88);
      await vi.waitFor(() => expect(invalidated).toHaveBeenCalledTimes(2));
      expect(loadAsync.mock.calls[1]![0]).toContain('studio-tt-lod.glb');
      const fitted = render(205);
      expect(fitted).not.toBe(initial);
      render(354, 10);
      expect(loadAsync).toHaveBeenCalledTimes(2);
      render(354);
      if (failOnce) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        for (let frame = 0; frame < 60; frame++) expect(render(354)).toBe(fitted);
        expect(loadAsync).toHaveBeenCalledTimes(3);
        expect(render(205)).toBe(fitted);
        render(354);
      }
      await vi.waitFor(() => expect(invalidated).toHaveBeenCalledTimes(3));
      expect(loadAsync.mock.calls[2]![0]).toContain('studio-tt.glb');
      const close = render(354);
      expect(close).not.toBe(fitted);
      expect(render(240)).toBe(close);
      expect(render(205)).toBe(fitted);
      expect(render(354)).toBe(close);
      expect(loadAsync).toHaveBeenCalledTimes(failOnce ? 4 : 3);
    } finally {
      disposeStudioRobotModel(group);
      loadAsync.mockRestore();
      vi.unstubAllGlobals();
    }
    expect(scene.onBeforeRender).toBe(previous);
  },
);

it('fits the Studio transducer face, including sensor yaw and chassis scale, to the field ray', async () => {
  const group = new Group();
  const { gltf } = await loadGltf('studio-tt-distant.glb');
  const full = await load('studio-tt.glb');
  const sourceSensor = full.parts.get('sensor')!;
  sourceSensor.geometry.computeBoundingBox();
  const opticalPlane = sourceSensor.geometry.boundingBox!.max.x;
  const loadAsync = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockResolvedValue(gltf);
  vi.stubGlobal('WebGL2RenderingContext', class {});
  const robot = {
    bodyLengthMeters: 0.24,
    bodyWidthMeters: 0.13,
    wheelRadiusMeters: 0.0325,
    wheelWidthMeters: 0.026,
    wheelTrackMeters: 0.15,
    sensorForwardMeters: 0.105,
    sensorLateralMeters: -0.02,
    sensorHeadingRadians: Math.PI / 3,
  };
  try {
    await new Promise<void>((ready) => attachStudioRobotModel(group, robot, ready));
    const sensor = group.getObjectByName('sensor')!;
    group.updateMatrixWorld(true);
    const face = new Vector3(opticalPlane, 0, 0).applyMatrix4(sensor.matrixWorld);
    expect(face.x).toBeCloseTo(robot.sensorForwardMeters, 8);
    expect(face.y).toBeCloseTo(robot.sensorLateralMeters, 8);
    const fit = readStudioRobotFit(group)!.geometry;
    expect(fit.sensorForwardMeters).toBe(robot.sensorForwardMeters);
    expect(fit.sensorLateralMeters).toBe(robot.sensorLateralMeters);
    expect(fit.sensorHeadingRadians).toBe(robot.sensorHeadingRadians);
  } finally {
    disposeStudioRobotModel(group);
    loadAsync.mockRestore();
    vi.unstubAllGlobals();
  }
});
