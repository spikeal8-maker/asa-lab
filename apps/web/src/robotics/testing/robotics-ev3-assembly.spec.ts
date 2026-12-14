// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Box3,
  BoxGeometry,
  Group,
  Matrix4,
  Mesh,
  PropertyBinding,
  Raycaster,
  Vector3,
  type Scene,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { expect, it, vi } from 'vitest';
import { createInitialRoboticsProject, parseRoboticsProject } from '@asa-lab/robotics/document';
import { createFieldSpatialScene } from '../field-spatial-scene';
import {
  advanceRoboticsWorld,
  createRoboticsWorldDocument,
  createRoboticsWorldState,
  type RoboticsPose,
} from '../world';
import { api } from '../../api';
import ev3Url from '../assets/studio-ev3.glb?url';
import { toRoboticsWebProject } from '../robotics-project';
import { StudioAssemblyInspector } from '../StudioAssemblyInspector';
import { useRoboticsProject, type OpenRoboticsProject } from '../use-robotics-project';

const gpu = vi.hoisted(() => ({ render: vi.fn<(scene: Scene) => void>() }));
vi.mock('three', async (original) => ({
  ...(await original<typeof import('three')>()),
  WebGLRenderer: class {
    shadowMap = {};
    getPixelRatio = () => 1;
    setPixelRatio() {}
    setSize() {}
    setViewport() {}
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
  expect(assetNames).not.toContain('Gyro sensor');
  expect(manifest.nodes.map((node) => node.extras?.ev3Port)).toContain(2);
  expect(cablePorts).toEqual(['A', 'B', 'C', 3, 4]);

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

it('places the real EV3 wheels and S3/S4 sensor rays in the ASA field frame', async () => {
  const bytes = readFileSync('apps/web/src/robotics/assets/studio-ev3.glb');
  const { scene } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '');
  const part = (name: string) => {
    const object = scene.getObjectByName(PropertyBinding.sanitizeNodeName(name));
    if (!object) throw new Error(`EV3 scene is missing ${name}`);
    return object;
  };

  const up = new Vector3(0, 0, 1);
  // The GLB is +Z forward and +Y up. ASA uses +X forward, +Y left and +Z up.
  scene.applyMatrix4(new Matrix4().makeBasis(new Vector3(0, 1, 0), up, new Vector3(1, 0, 0)));
  const carrier = new Group().add(scene);
  carrier.updateMatrixWorld(true);
  const wheels = [part('Left drive wheel'), part('Right drive wheel')];
  const centers = wheels.map((wheel) => wheel.getWorldPosition(new Vector3()));
  const radius = 0.028;
  const track = 0.1312;
  for (const [index, wheel] of wheels.entries()) {
    const center = centers[index]!;
    expect(center.x).toBeCloseTo(0, 6);
    expect(center.y).toBeCloseTo(((index === 0 ? 1 : -1) * track) / 2, 6);
    expect(center.z).toBeCloseTo(radius, 6);
    const tire = new Box3().setFromObject(wheel, true);
    expect(tire.min.z).toBeCloseTo(0, 4);
    expect(tire.max.z - tire.min.z).toBeCloseTo(2 * radius, 4);
  }

  const base = createRoboticsWorldDocument();
  const world = {
    ...base,
    initialPose: { xMeters: 0.6, yMeters: 0.56, headingRadians: Math.PI / 2 },
    robot: { ...base.robot, wheelRadiusMeters: radius, wheelTrackMeters: track },
    field: {
      ...base.field,
      floorMarks: [
        {
          id: 's3-stripe',
          kind: 'line' as const,
          start: { xMeters: 0.63, yMeters: 0.646 },
          end: { xMeters: 0.69, yMeters: 0.646 },
          widthMeters: 0.005,
          color: '#000000',
        },
      ],
      obstacles: [
        {
          id: 's4-wall',
          xMeters: 0.45,
          yMeters: 0.85,
          widthMeters: 0.3,
          heightMeters: 0.04,
        },
      ],
    },
  };
  const initial = advanceRoboticsWorld(world, createRoboticsWorldState(world), {
    atMicroseconds: 0,
    leftRpm: 60,
    rightRpm: 60,
  });
  expect(initial.haltReason).toBeNull();
  const poseAt = (atMicroseconds: number) => {
    const state = advanceRoboticsWorld(world, initial, {
      atMicroseconds,
      leftRpm: 60,
      rightRpm: 60,
    });
    expect(state.haltReason).toBeNull();
    return state.pose;
  };
  const quarter = poseAt(250_000);
  const travel = quarter.yMeters - initial.pose.yMeters;
  expect(travel / radius).toBeCloseTo(Math.PI / 2, 10);
  expect(quarter.xMeters).toBeCloseTo(initial.pose.xMeters, 10);
  expect(quarter.headingRadians).toBeCloseTo(initial.pose.headingRadians, 10);

  // The mirrored wheel pivots need opposite local angles for the same signed travel.
  for (const [index, wheel] of wheels.entries()) {
    const sign = index === 0 ? 1 : -1;
    const axle = new Vector3(0, 1, 0).transformDirection(wheel.matrixWorld);
    expect(axle.distanceTo(new Vector3(0, sign, 0))).toBeLessThan(1e-6);
    for (const signedTravel of [travel, -travel]) {
      const tread = new Vector3(0, 0, -radius).applyAxisAngle(axle, (sign * signedTravel) / radius);
      expect(tread.x).toBeCloseTo(-Math.sign(signedTravel) * radius, 6);
      expect(tread.y).toBeCloseTo(0, 6);
      expect(tread.z).toBeCloseTo(0, 6);
    }
  }

  // jsdom has no 2D context for the start-label texture. The field meshes are real.
  const canvasContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const field = (() => {
    try {
      return createFieldSpatialScene(world, () => {});
    } finally {
      canvasContext.mockRestore();
    }
  })();
  try {
    field.scene.updateMatrixWorld(true);
    const mark = field.scene.getObjectByName('mark:s3-stripe');
    const wall = field.scene.getObjectByName('wall:s4-wall');
    const floor = field.scene.children.find(
      (child) =>
        child instanceof Mesh &&
        child.geometry instanceof BoxGeometry &&
        child.position.z === -0.006,
    );
    if (!mark || !wall || !floor) throw new Error('Missing field geometry');

    const mountPose = (pose: RoboticsPose) => {
      carrier.position.set(pose.xMeters, pose.yMeters, 0);
      carrier.rotation.z = pose.headingRadians;
      carrier.updateMatrixWorld(true);
    };
    const s3 = part('Color sensor reference');
    const s2 = part('Left color sensor reference');
    expect(s2.userData.ev3Port).toBe(2);
    expect(s2.getWorldPosition(new Vector3()).y).toBeCloseTo(0.059, 6);
    expect(part('S2 wiring').parent).toBe(part('S2'));
    expect(s2.parent?.parent).toBe(part('S2'));
    expect(s3.userData).toMatchObject({ ev3Port: 3, sourceFacing: [0, 0, -1] });
    const s3Direction = new Vector3(0, 0, -1);
    // The exported S3 reference is at the larger window. The smaller window is
    // 5.2 mm forward in the same part; check both against the actual lens triangles.
    const windows = [new Vector3(), new Vector3(0.0052, 0, 0)];
    for (const [pose, onMark] of [
      [initial.pose, [false, false]],
      [poseAt(220_000), [false, true]],
      [quarter, [true, false]],
    ] as const) {
      mountPose(pose);
      const down = s3Direction.clone().transformDirection(s3.matrixWorld);
      expect(down.dot(up)).toBeLessThan(-0.99);
      const hits = windows.map((window, index) => {
        const surface = s3.localToWorld(window.clone());
        const outside = surface.clone().addScaledVector(down, 0.005);
        const [lens] = new Raycaster(outside, down.clone().negate(), 0, 0.008).intersectObject(
          scene,
          true,
        );
        expect(lens?.object).toBe(part('Color_sensor_3'));
        if (!lens) throw new Error('Missing S3 lens surface');
        const [ground] = new Raycaster(
          lens.point.clone().addScaledVector(down, 0.0001),
          down,
        ).intersectObjects([scene, floor, mark], true);
        expect(ground?.object).toBe(onMark[index] ? mark : floor);
        return lens.point;
      });
      expect(hits[0]!.distanceTo(hits[1]!)).toBeCloseTo(0.0052, 4);
    }

    const s4 = part('Ultrasonic sensor reference');
    expect(s4.userData).toMatchObject({ ev3Port: 4, sourceFacing: [1, 0, 0] });
    const origin = s4.getWorldPosition(new Vector3());
    const forward = new Vector3(1, 0, 0).transformDirection(s4.matrixWorld);
    expect(forward.y).toBeGreaterThan(0.999);
    const [obstacle] = new Raycaster(origin, forward).intersectObjects([scene, wall], true);
    expect(obstacle?.point.y).toBeCloseTo(world.field.obstacles[0]!.yMeters, 5);
  } finally {
    field.dispose();
  }
});

it('loads the EV3 inspector model and restores the saved selection with the EV3 drive geometry and original circuit', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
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
  model.scene.name = 'EV3 fixture';
  const tt = { ...model, scene: new Group() };
  for (const { scene } of [model, tt]) scene.add(new Mesh(new BoxGeometry(0.1, 0.1, 0.1)));
  const load = vi
    .spyOn(GLTFLoader.prototype, 'loadAsync')
    .mockImplementation(async (url) => (url === ev3Url ? model : tt));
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
    // Loading the GLTF and yielding between edge batches are separate operations.
    const finishEv3 = async (resolve: (loaded: typeof model) => void) => {
      await act(async () => {
        resolve(model);
        await vi.waitFor(() =>
          expect(
            container.querySelector(
              'canvas[data-assembly-ready="true"][data-assembly-preset="ev3"]',
            ),
          ).not.toBeNull(),
        );
      });
    };
    await finishEv3(finishLoad);
    expect(load).toHaveBeenLastCalledWith(ev3Url);
    expect(load.mock.calls.filter(([url]) => url === ev3Url)).toHaveLength(2);
    expect(setDecoder).not.toHaveBeenCalled();
    expect(container.querySelector('canvas[data-assembly-ready="true"]')).toHaveProperty(
      'dataset.assemblyPreset',
      'ev3',
    );
    const stage = container.querySelector<HTMLCanvasElement>('canvas[data-assembly-ready="true"]')!;
    expect(topView.getAttribute('aria-pressed')).toBe('true');
    await vi.waitFor(() => {
      const [orbitX, orbitY, orbitZ] = stage.dataset.orbit!.split(',').map(Number);
      expect(orbitY).toBeGreaterThan(0);
      expect(orbitX).toBeCloseTo(0);
      expect(orbitZ).toBeCloseTo(0);
    });
    const displayed = gpu.render.mock.lastCall?.[0].getObjectByName(model.scene.name);
    expect(new Vector3(0, 0, 1).applyQuaternion(displayed!.quaternion).z).toBeCloseTo(-1);
    expect(model.scene.rotation.y).toBe(0);
    expect(container.textContent).not.toContain('Гироскоп S2');
    await act(async () => {
      expect(await host.saveAll()).toBe(true);
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]![2]).toBe(1);
    const restored = parseRoboticsProject(JSON.parse(JSON.stringify(save.mock.calls[0]![1])));
    if (!restored.ok) throw new Error(restored.message);
    expect(restored.project.studioAssembly).toEqual({ version: 1, selected: 'ev3', arms: {} });
    const single = parseRoboticsProject({
      ...restored.project,
      studioAssembly: { ...restored.project.studioAssembly, ev3S2: false },
    });
    expect(single.ok && single.project.studioAssembly?.ev3S2).toBe(false);
    expect(
      parseRoboticsProject({
        ...restored.project,
        studioAssembly: { ...restored.project.studioAssembly, ev3S2: 'false' },
      }).ok,
    ).toBe(false);
    expect(restored.project.world).toEqual({
      ...initial.world,
      robot: expect.objectContaining({
        wheelRadiusMeters: 0.028,
        wheelTrackMeters: 0.1312,
        sensorForwardMeters: 0.060615,
      }),
    });
    expect(restored.project.circuit).toEqual(initial.circuit);
    const reopened: OpenRoboticsProject = {
      ...opened,
      draft: { ...opened.draft, revision: 2, document: toRoboticsWebProject(restored.project) },
    };
    const reopen = (active: boolean) =>
      root.render(createElement(Inspector, { key: 'reopened', opening: reopened, active }));
    // A cold reopen still exercises deactivation during a pending load. Rapid
    // transitions intentionally reuse the template (robotics-ev3-cache.spec.ts).
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await act(async () => root.render(null));
      await vi.advanceTimersByTimeAsync(2100);
    } finally {
      vi.useRealTimers();
    }
    let finishReopen!: (loaded: typeof model) => void;
    load.mockImplementationOnce(() => new Promise((resolve) => (finishReopen = resolve)));
    await act(async () => reopen(true));
    await vi.waitFor(() => expect(finishReopen).toBeTypeOf('function'));
    await act(async () => reopen(false));
    await finishEv3(finishReopen);
    const retainedCanvas = container.querySelector('canvas[data-assembly-ready="true"]');
    expect(retainedCanvas?.closest('[hidden]')).not.toBeNull();
    const loadsWhileHidden = load.mock.calls.length;
    await act(async () => reopen(true));
    const visibleCanvas = container.querySelector('canvas[data-assembly-preset="ev3"]');
    expect(visibleCanvas).toBe(retainedCanvas);
    expect(visibleCanvas?.closest('[hidden]')).toBeNull();
    expect(load).toHaveBeenCalledTimes(loadsWhileHidden);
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
