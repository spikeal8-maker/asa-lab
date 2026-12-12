import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { attachFittings, type Fitting } from '../studio-fittings';
import { disposeStudioModel } from '../studio-model-resources';
import { mountPreview, type ProjectMount } from '../studio-mount-preview';

const mounts = [
  { x: 20, z: -40, label: 'Arduino Uno', spacer: false },
  { x: 120, z: 10, label: 'Стойка', spacer: true },
];
const preview: Fitting = { id: 'm3-1', type: 'screw12', x: 20, y: 3, z: -40 };

function topCamera() {
  const camera = new THREE.OrthographicCamera(-0.1, 0.1, 0.1, -0.1, 0.01, 2);
  camera.position.set(0, 1, 0);
  camera.up.set(0, 0, -1);
  camera.lookAt(0, 0, 0);
  return camera;
}

function rover(deck: number) {
  const group = new THREE.Group();
  const chassis = new THREE.Group();
  chassis.position.y = deck - 0.002;
  chassis.add(new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.004, 0.19)));
  group.add(chassis);
  const parts = new Map([['chassis', chassis]]);
  attachFittings(group, parts, [{ ...preview, x: 0, y: 0, z: 0 }]);
  return { group, parts, original: parts.get(preview.id)! };
}

function watchResources(root: THREE.Object3D) {
  const resources = new Set<THREE.Material | THREE.BufferGeometry>();
  root.traverse((node) => {
    if (!(node instanceof THREE.Mesh)) return;
    resources.add(node.geometry);
    resources.add(node.material);
  });
  return Array.from(resources, (resource) => vi.spyOn(resource, 'dispose'));
}

describe('Studio mount guides in the 3D viewport', () => {
  it('projects millimetres into viewport percentages on each frame and hides clipped or missing mounts', () => {
    const scene = new THREE.Scene();
    const camera = topCamera();
    const model = rover(0.004);
    scene.add(model.group);
    const project = vi.fn<ProjectMount>();
    const guide = mountPreview(mounts, undefined, project);
    try {
      guide.draw(model, camera, scene);
      expect(project.mock.calls).toEqual([
        [0, expect.closeTo(60), expect.closeTo(30), true],
        [1, 0, 0, false],
      ]);
      expect(scene.children).toHaveLength(1);
      expect(model.original.visible).toBe(true);

      project.mockClear();
      camera.position.x = 0.15;
      guide.draw(model, camera, scene);
      expect(project.mock.calls).toEqual([
        [0, 0, 0, false],
        [1, expect.closeTo(35), expect.closeTo(55), true],
      ]);

      camera.far = 0.5;
      camera.updateProjectionMatrix();
      for (const target of [model, undefined, { parts: new Map() }]) {
        project.mockClear();
        guide.draw(target, camera, scene);
        expect(project.mock.calls).toEqual([
          [0, 0, 0, false],
          [1, 0, 0, false],
        ]);
        camera.far = 2;
        camera.updateProjectionMatrix();
      }
    } finally {
      guide.dispose();
      disposeStudioModel(model.group);
    }
  });

  it('reuses the preview within a frame sequence and releases only its own resources on model changes and teardown', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-0.1, 0.1, 0.1, -0.1, 0.01, 2);
    camera.position.z = 1;
    const project = vi.fn<ProjectMount>();
    const first = rover(0.004);
    const second = rover(0.018);
    second.original.visible = false;
    const originalPosition = first.original.position.clone();
    const baseResources = [...watchResources(first.group), ...watchResources(second.group)];
    const guide = mountPreview(mounts, preview, project);
    try {
      scene.add(first.group);
      guide.draw(first, camera, scene);
      expect(project).toHaveBeenCalledWith(0, expect.closeTo(60), expect.closeTo(48), true);
      expect(first.original.visible).toBe(false);
      expect(first.parts.get(preview.id)).toBe(first.original);
      expect(first.original.position).toEqual(originalPosition);
      expect(first.group.children).toHaveLength(2);
      const ghost = scene.children.find((child) => child !== first.group)!;
      const part = ghost.getObjectByName(preview.id)!;
      expect(part.position.toArray()).toEqual([0.02, expect.closeTo(0.007, 6), -0.04]);
      const resources = watchResources(ghost);
      expect(resources).toHaveLength(3); // Two geometries share one material.
      guide.draw(first, camera, scene);
      expect(scene.children).toHaveLength(2);
      expect(ghost.parent).toBe(scene);
      for (const dispose of resources) expect(dispose).not.toHaveBeenCalled();

      scene.remove(first.group);
      scene.add(second.group);
      project.mockClear();
      guide.draw(second, camera, scene);
      expect(project).toHaveBeenCalledWith(0, expect.closeTo(60), expect.closeTo(41), true);
      expect(ghost.parent).toBeNull();
      expect(first.original.visible).toBe(true);
      for (const dispose of resources) expect(dispose).toHaveBeenCalledTimes(1);
      const next = scene.children.find((child) => child !== second.group)!;
      expect(next.getObjectByName(preview.id)!.position.y).toBeCloseTo(0.021, 6);
      const nextResources = watchResources(next);
      guide.dispose();
      guide.dispose();
      expect(scene.children).toHaveLength(1);
      expect(next.parent).toBeNull();
      expect(second.original.visible).toBe(false);
      for (const dispose of nextResources) expect(dispose).toHaveBeenCalledTimes(1);
      for (const dispose of baseResources) expect(dispose).not.toHaveBeenCalled();
    } finally {
      guide.dispose();
      disposeStudioModel(first.group);
      disposeStudioModel(second.group);
    }
  });

  it('restores the edited part when the model is unloaded or the preview is cancelled', () => {
    const scene = new THREE.Scene();
    const camera = topCamera();
    const model = rover(0.004);
    scene.add(model.group);
    const guide = mountPreview(mounts, preview, vi.fn());
    try {
      guide.draw(model, camera, scene);
      guide.draw(undefined, camera, scene);
      expect(model.original.visible).toBe(true);
      expect(scene.children).toHaveLength(1);
      guide.draw(model, camera, scene);
      expect(model.original.visible).toBe(false);
      guide.dispose();
      expect(model.original.visible).toBe(true);
      expect(scene.children).toHaveLength(1);
    } finally {
      guide.dispose();
      disposeStudioModel(model.group);
    }
  });
});
