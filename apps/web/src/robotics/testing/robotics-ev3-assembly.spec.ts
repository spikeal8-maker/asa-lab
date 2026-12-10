// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { Box3, BoxGeometry, Group, Mesh, PropertyBinding, Vector3, type Scene } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { expect, it, vi } from 'vitest';
import { createInitialRoboticsProject, parseRoboticsProject } from '@asa-lab/robotics/document';
import { api } from '../../api';
import ev3Url from '../assets/studio-ev3.glb?url';
import { toRoboticsWebProject } from '../robotics-project';
import { StudioAssemblyInspector } from '../StudioAssemblyInspector';
import { useRoboticsProject, type OpenRoboticsProject } from '../use-robotics-project';

const gpu = vi.hoisted(() => ({ render: vi.fn<(scene: Scene) => void>() }));
vi.mock('three', async (original) => ({
  ...(await original<typeof import('three')>()),
  WebGLRenderer: class {
    setPixelRatio() {}
    render = gpu.render;
    dispose() {}
    forceContextLoss() {}
  },
}));

it('ships the assembled EV3 with a renderable lift, wheels and sensors without a runtime decoder', async () => {
  const glb = readFileSync('apps/web/src/robotics/assets/studio-ev3.glb');
  expect(glb.toString('ascii', 0, 4)).toBe('glTF');
  expect(glb.readUInt32LE(4)).toBe(2);
  expect(glb.toString('ascii', 16, 20)).toBe('JSON');
  const jsonChunkEnd = 20 + glb.readUInt32LE(12);
  const manifest = JSON.parse(glb.toString('utf8', 20, jsonChunkEnd)) as {
    scene: number;
    scenes: { nodes: number[] }[];
    nodes: {
      name: string;
      children?: number[];
      mesh?: number;
      extras?: { ev3Port?: number | string; ev3Ports?: (number | string)[]; motorNode?: number };
    }[];
    meshes: { name: string }[];
    extensionsUsed?: string[];
    extensionsRequired?: string[];
  };
  const rootName = 'EV3 Driving Base 45544';
  const rotorName = 'Medium motor A output';
  const forkName = 'Medium motor lift fork pivot';
  const components = [
    { name: rotorName, port: 'A' },
    { name: forkName, port: 'A' },
    { name: 'Left drive wheel' },
    { name: 'Right drive wheel' },
    { name: 'Gyro sensor', port: 2 },
    { name: 'Color sensor', port: 3 },
    { name: 'Ultrasonic sensor', port: 4 },
    { name: 'EV3 cable routing' },
  ];
  const root = manifest.scenes[manifest.scene]?.nodes
    .map((index) => manifest.nodes[index])
    .find((node) => node?.name === rootName);
  if (!root?.children) throw new Error(`EV3 manifest is missing ${rootName} or its children`);
  const rootChildren = root.children.map((index) => manifest.nodes[index]);
  const rotorIndex = root.children.find((index) => manifest.nodes[index]?.name === rotorName);
  for (const { name, port } of components) {
    const component = rootChildren.find((node) => node?.name === name);
    if (component?.mesh === undefined)
      throw new Error(`EV3 manifest is missing the mesh for ${name}`);
    if (port !== undefined) expect(component.extras?.ev3Port, name).toBe(port);
    if (name === forkName) {
      expect(manifest.meshes[component.mesh]?.name).toBe(
        'Technic U-shaped lift fork and transverse axle',
      );
      expect(component.extras?.motorNode).toBe(rotorIndex);
    }
  }

  expect(manifest.nodes.map((node) => node.extras?.ev3Port)).not.toContain(1);
  const assetNames = [...manifest.nodes, ...manifest.meshes].map(({ name }) => name);
  expect(assetNames).not.toContain('Touch sensor');
  expect(assetNames).not.toContain('Touch sensor reference');
  expect(assetNames).not.toContain('Cable 1');
  const cablePorts = rootChildren.find((node) => node?.name === 'EV3 cable routing')?.extras
    ?.ev3Ports;
  expect(cablePorts).toHaveLength(6);
  expect(cablePorts).toEqual(expect.arrayContaining(['A', 'B', 'C', 2, 3, 4]));

  const { extensionsUsed = [], extensionsRequired = [] } = manifest;
  expect(extensionsUsed).not.toContain('EXT_meshopt_compression');
  expect(extensionsRequired.filter((extension) => extension !== 'KHR_mesh_quantization')).toEqual(
    [],
  );

  const { scene } = await new GLTFLoader().parseAsync(Uint8Array.from(glb).buffer, '');
  const model = scene.getObjectByName(PropertyBinding.sanitizeNodeName(rootName));
  expect(model).toBeDefined();
  for (const { name } of components) {
    const component = model?.getObjectByName(PropertyBinding.sanitizeNodeName(name));
    if (!component) throw new Error(`EV3 scene is missing ${name}`);
    let triangles = 0;
    component.traverseVisible((object) => {
      if (!(object instanceof Mesh)) return;
      const { geometry } = object;
      const positions = geometry.getAttribute('position');
      if (positions?.count >= 3) triangles += (geometry.index?.count ?? positions.count) / 3;
    });
    expect(triangles, name).toBeGreaterThan(0);
    const bounds = new Box3().setFromObject(component).getSize(new Vector3());
    for (const size of bounds.toArray()) {
      expect(Number.isFinite(size) && size > 0, name).toBe(true);
    }
  }
});

it('loads the EV3 inspector model and restores the saved selection alongside the original TT project', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const observeResize = vi.fn();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = observeResize;
      unobserve() {}
      disconnect() {}
    },
  );
  const observeIntersection = vi.fn();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe = observeIntersection;
      disconnect() {}
    },
  );
  const model = {
    scene: new Group(),
  } as Awaited<ReturnType<GLTFLoader['loadAsync']>>;
  model.scene.add(new Mesh(new BoxGeometry(0.1, 0.1, 0.1)));
  const load = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockResolvedValue(model);
  const setDecoder = vi.spyOn(GLTFLoader.prototype, 'setMeshoptDecoder');
  const projectId = '64d1b8a0-4500-4000-8000-000000000001';
  const ownerId = '64d1b8a0-4500-4000-8000-000000000002';
  const now = '2026-12-10T12:00:00Z';
  const initial = toRoboticsWebProject(createInitialRoboticsProject());
  const opened: OpenRoboticsProject = {
    project: {
      id: projectId,
      scope: 'personal',
      classroomId: null,
      moduleKey: 'robotics',
      title: 'Робот из аккаунта',
      status: 'active',
      createdAt: now,
      updatedAt: now,
      preview: null,
      snapshotRevision: null,
      copiedFrom: null,
    },
    draft: { projectId, document: initial, revision: 1, updatedAt: now },
    versions: [],
  };
  const save = vi.spyOn(api, 'saveDraft').mockImplementation(async (id, document, revision) => ({
    ok: true,
    status: 200,
    data: {
      draft: { projectId: id, document, revision: revision + 1, updatedAt: now },
      result: null,
    },
  }));
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  let host: ReturnType<typeof useRoboticsProject>;
  function Inspector({
    opening,
    active = true,
  }: {
    opening: OpenRoboticsProject;
    active?: boolean;
  }) {
    host = useRoboticsProject(opening, ownerId, false);
    return createElement(StudioAssemblyInspector, {
      active,
      value: host.robotProject.studioAssembly,
      onCommit: host.setStudioAssembly,
    });
  }
  const choice = () =>
    container.querySelector<HTMLSelectElement>('select[aria-label="Модель робота"]')!;
  try {
    await act(async () => root.render(createElement(Inspector, { opening: opened })));
    const ev3Card = container.querySelector('canvas[data-preset="ev3"]');
    expect(ev3Card).not.toBeNull();
    expect(observeIntersection).toHaveBeenCalledWith(ev3Card);
    expect(observeResize).not.toHaveBeenCalledWith(ev3Card);
    expect(load).not.toHaveBeenCalledWith(ev3Url);
    expect(setDecoder).not.toHaveBeenCalled();
    load.mockRejectedValueOnce(new Error('Network failed'));
    act(() => {
      choice().value = 'ev3';
      choice().dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => {
      await vi.waitFor(() => expect(load).toHaveBeenLastCalledWith(ev3Url));
    });
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      'Не удалось загрузить модель сборки.',
    );
    const retry = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Повторить загрузку',
    )!;
    let finishLoad!: (loaded: typeof model) => void;
    load.mockImplementationOnce(() => new Promise((resolve) => (finishLoad = resolve)));
    await act(async () => retry.click());
    await vi.waitFor(() => expect(finishLoad).toBeTypeOf('function'));
    const topView = container.querySelector<HTMLButtonElement>('button[aria-label="Вид сверху"]')!;
    act(() => topView.click());
    await act(async () => finishLoad(model));
    expect(load).toHaveBeenLastCalledWith(ev3Url);
    expect(load.mock.calls.filter(([url]) => url === ev3Url)).toHaveLength(2);
    expect(setDecoder).not.toHaveBeenCalled();
    expect(container.querySelector('canvas[data-assembly-ready="true"]')).toHaveProperty(
      'dataset.assemblyPreset',
      'ev3',
    );
    const stage = container.querySelector<HTMLCanvasElement>('canvas[data-assembly-ready="true"]')!;
    const [orbitX, orbitY, orbitZ] = stage.dataset.orbit!.split(',').map(Number);
    expect(topView.getAttribute('aria-pressed')).toBe('true');
    expect(orbitY).toBeGreaterThan(0);
    expect(orbitX).toBeCloseTo(0);
    expect(orbitZ).toBeCloseTo(0);
    const displayed = gpu.render.mock.lastCall?.[0].children.find(
      (child) => child instanceof Group,
    );
    expect(new Vector3(0, 0, 1).applyQuaternion(displayed!.quaternion).z).toBeCloseTo(-1);
    expect(model.scene.rotation.y).toBe(0);
    expect(container.textContent).toContain('На поле · Авторская TT');
    await act(async () => {
      expect(await host.saveAll()).toBe(true);
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]![2]).toBe(1);
    const restored = parseRoboticsProject(JSON.parse(JSON.stringify(save.mock.calls[0]![1])));
    if (!restored.ok) throw new Error(restored.message);
    expect(restored.project.studioAssembly).toEqual({ version: 1, selected: 'ev3', arms: {} });
    expect(restored.project.world).toEqual(initial.world);
    expect(restored.project.circuit).toEqual(initial.circuit);
    const reopened: OpenRoboticsProject = {
      ...opened,
      draft: { ...opened.draft, revision: 2, document: toRoboticsWebProject(restored.project) },
    };
    const reopen = (active: boolean) =>
      root.render(createElement(Inspector, { key: 'reopened', opening: reopened, active }));
    let finishReopen!: (loaded: typeof model) => void;
    load.mockImplementationOnce(() => new Promise((resolve) => (finishReopen = resolve)));
    await act(async () => reopen(true));
    await vi.waitFor(() => expect(finishReopen).toBeTypeOf('function'));
    await act(async () => reopen(false));
    await act(async () => finishReopen(model));
    expect(container.querySelector('canvas[data-assembly-ready="true"]')).toBeNull();
    await act(async () => reopen(true));
    await vi.waitFor(() =>
      expect(container.querySelector('canvas[data-assembly-ready="true"]')).toHaveProperty(
        'dataset.assemblyPreset',
        'ev3',
      ),
    );
    expect(choice().value).toBe('ev3');
    expect(host!.getSavedRevision()).toBe(2);
    expect(host!.hasUnsavedChanges()).toBe(false);
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
