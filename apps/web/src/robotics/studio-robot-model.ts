import {
  Box3,
  EdgesGeometry,
  Line,
  LineBasicMaterial,
  LineSegments,
  MathUtils,
  Mesh,
  Scene,
  Vector3,
  Vector4,
  type Camera,
  type Group,
  type Object3D,
} from 'three';
import type { StudioAssemblyDocument } from '@asa-lab/robotics/document';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { RoboticsFieldGeometry } from './RobotField';
import type { RoboticsWorldState } from './world';
import roundModelUrl from './assets/studio-round.glb?url';
import modelUrl from './assets/studio-tt.glb?url';
import fieldModelUrl from './assets/studio-tt-lod.glb?url';
import distantModelUrl from './assets/studio-tt-distant.glb?url';
import { acquireStudioFieldAssembly, usesPresetCad } from './studio-field-assembly';

type Robot = RoboticsFieldGeometry['robot'];
type Detail = 0 | 1 | 2;
type Geometry = Mesh['geometry'];
const detailUrls = [distantModelUrl, fieldModelUrl, modelUrl] as const;
interface Instance {
  model?: Object3D;
  fit?: ReturnType<typeof fitAssembly>;
  stopDetailUpdates?: () => void;
  release?: () => void;
  assembly?: StudioAssemblyDocument;
  pose?: (value: StudioAssemblyDocument) => void;
  lift?: number | undefined;
  gap?: number | undefined;
  axles?: import('./studio-axles').AxleSamples;
  spin?: (
    left: number,
    right: number,
    lift?: number,
    samples?: import('./studio-axles').AxleSamples,
    gap?: number,
  ) => void;
  stamp: number | undefined;
  rpm: [number, number];
  angle: [number, number];
}
const instances = new WeakMap<Group, Instance>();
const loader = new GLTFLoader();
const templates = new Map<string, Promise<Object3D>>();
let users = 0;

// The wheel GLB includes the inboard encoder disk. Its full bounds are wider
// than the tyre; these are the tyre dimensions of the Studio TT preset.
const tyre = { radius: 0.0325, width: 0.026 };
// Studio measures the HC-SR04 from the front of the transducers, 12.5 mm
// forward of the bracket pivot in the source CAD.
const sensorFaceForward = 0.0125;

function requiredPart(parts: Object3D, name: string): Mesh {
  const part = parts.getObjectByName(name);
  if (!(part instanceof Mesh)) throw new Error('Missing Studio TT part: ' + name);
  return part;
}

// Keep the document's exact decimal for a scale/measure round trip that differs
// only by floating-point rounding. A genuine discrepancy stays measurable.
function measuredLength(length: number, requested: number) {
  return Math.abs(length - requested) <= Number.EPSILON * Math.abs(requested) ? requested : length;
}

function fitAssembly(model: Object3D, robot: Robot, round: boolean) {
  const name = round ? 'StudioRound' : 'StudioTT';
  const parts = model.getObjectByName(name);
  if (!parts) throw new Error('Missing assembly: ' + name);
  const sourceTyre = round ? { radius: 0.021, width: 0.019 } : tyre;
  const deck = requiredPart(parts, 'chassis');
  if (!deck.geometry.boundingBox) deck.geometry.computeBoundingBox();
  const size = deck.geometry.boundingBox!.getSize(new Vector3());
  const sx = robot.bodyLengthMeters / size.x;
  const sy = robot.bodyWidthMeters / size.y;
  const sz = robot.wheelRadiusMeters / sourceTyre.radius;
  const tyreScale = robot.wheelWidthMeters / sourceTyre.width;
  const sensor = requiredPart(parts, 'sensor');
  function driveParts(side: 'Left' | 'Right') {
    const wheel = requiredPart(model, 'wheel' + side);
    const motor = requiredPart(model, 'motor' + side);
    const encoder = requiredPart(model, 'wheel' + side + 'EncoderMount');
    return {
      wheel,
      motor,
      encoder,
      side: side === 'Left' ? 1 : -1,
      // Distance from the inner tyre face to the pivot of the source gearmotor.
      inset: Math.abs(wheel.position.y - motor.position.y) - sourceTyre.width / 2,
    };
  }
  const drives = [driveParts('Left'), driveParts('Right')] as const;
  // In Studio the origin is the centre of the chassis. Lab places the origin
  // on the drive axle. Translate every CAD part in that same coordinate frame.
  const axleX = drives[0].wheel.position.x;
  for (const part of parts.children) {
    part.position.set((part.position.x - axleX) * sx, part.position.y * sy, part.position.z * sz);
    part.scale.set(sx, sy, sz);
  }
  for (const { wheel, motor, encoder, side, inset } of drives) {
    const wheelY = (side * robot.wheelTrackMeters) / 2;
    wheel.position.y = wheelY;
    wheel.scale.set(sz, tyreScale, sz);
    encoder.position.y = wheelY;
    encoder.scale.copy(wheel.scale);
    motor.position.y = wheelY - side * (robot.wheelWidthMeters / 2 + inset * sy);
  }
  sensor.rotation.z = robot.sensorHeadingRadians;
  const faceForward = sensorFaceForward * sensor.scale.x;
  const faceX = faceForward * Math.cos(sensor.rotation.z);
  const faceY = faceForward * Math.sin(sensor.rotation.z);
  sensor.position.x = robot.sensorForwardMeters - faceX;
  sensor.position.y = robot.sensorLateralMeters - faceY;

  const left = drives[0].wheel;
  const right = drives[1].wheel;
  return {
    wheels: [left, right] as const,
    // Sample the fitted visible meshes in robot-local metres, before wheel
    // animation. Rotation around the local Y axis never moves these pivots.
    axles: drives.map(({ motor, wheel, encoder }) => ({
      motor: motor.position.toArray(),
      wheel: wheel.position.toArray(),
      encoder: encoder.position.toArray(),
    })),
    geometry: {
      bodyLengthMeters: measuredLength(size.x * deck.scale.x, robot.bodyLengthMeters),
      bodyWidthMeters: measuredLength(size.y * deck.scale.y, robot.bodyWidthMeters),
      wheelRadiusMeters: measuredLength(left.position.z, robot.wheelRadiusMeters),
      wheelWidthMeters: measuredLength(sourceTyre.width * left.scale.y, robot.wheelWidthMeters),
      wheelTrackMeters: left.position.y - right.position.y,
      sensorForwardMeters: measuredLength(sensor.position.x + faceX, robot.sensorForwardMeters),
      sensorLateralMeters: measuredLength(sensor.position.y + faceY, robot.sensorLateralMeters),
      sensorHeadingRadians: sensor.rotation.z,
    },
  };
}

export function readStudioRobotFit(group: Group) {
  return instances.get(group)?.fit;
}

function release(sourceModel: Object3D) {
  const geometries = new Set<Mesh['geometry']>();
  const materials = new Set<Exclude<Mesh['material'], unknown[]>>();
  sourceModel.traverse((node) => {
    if (!(node instanceof Mesh || node instanceof Line)) return;
    geometries.add(node.geometry);
    for (const material of Array.isArray(node.material) ? node.material : [node.material])
      materials.add(material);
  });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
}

function loadTemplate(url: string) {
  const cached = templates.get(url);
  if (cached) return cached;
  const pending = loader.loadAsync(url).then(({ scene }) => {
    // The fitted exports keep coloured faces only. Restore Studio's CAD creases
    // once per loaded level. Both views share the same buffers and material.
    const ink = new LineBasicMaterial({
      color: 0x101722,
      toneMapped: false,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });
    const meshes: Mesh[] = [];
    scene.traverse((node) => {
      if (node instanceof Mesh) meshes.push(node);
    });
    for (const mesh of meshes) {
      const edges = new LineSegments(new EdgesGeometry(mesh.geometry, 37), ink);
      edges.name = 'studio-cad-edges';
      mesh.add(edges);
    }
    return scene;
  });
  templates.set(url, pending);
  void pending.catch(() => {
    if (templates.get(url) === pending) templates.delete(url);
  });
  return pending;
}

// Both renderers must choose the same CAD geometry for a given viewport.
// The software path has no Three WebGL render hooks.
const softwareDetail = new WeakMap<
  Scene,
  (camera: Camera, width: number, height: number) => void
>();
export function prepareSoftwareDetail(scene: Scene, camera: Camera, width: number, height: number) {
  softwareDetail.get(scene)?.(camera, width, height);
}

function trackDetail(
  group: Group,
  model: Object3D,
  local: Instance,
  base: Detail,
  invalidate: () => void,
) {
  // The field and observer each own one robot scene. Select the geometry before
  // Three builds the render list from these meshes and the active camera.
  let scene = group.parent;
  while (scene && !(scene instanceof Scene)) scene = scene.parent;
  if (!(scene instanceof Scene)) return;
  const previous = scene.onBeforeRender;
  const viewport = new Vector4();
  const projected = new Vector3();
  const bounds = new Box3().setFromObject(model);
  const corners = [bounds.min.x, bounds.max.x].flatMap((x) =>
    [bounds.min.y, bounds.max.y].flatMap((y) =>
      [bounds.min.z, bounds.max.z].map((z) => new Vector3(x, y, z)),
    ),
  );
  // Capture bounds while the fitted model is detached, in the robot's local frame.
  type Level = { faces: Geometry; lines: Geometry };
  const parts: { mesh: Mesh; edges: LineSegments; levels: [Level?, Level?, Level?] }[] = [];
  function outline(mesh: Mesh) {
    const edges = mesh.children.find((node) => node.name === 'studio-cad-edges');
    if (!(edges instanceof LineSegments)) throw new Error('Missing Studio CAD outline');
    return edges;
  }
  model.traverse((node) => {
    if (!(node instanceof Mesh)) return;
    const edges = outline(node);
    const levels: [Level?, Level?, Level?] = [];
    levels[base] = { faces: node.geometry, lines: edges.geometry };
    parts.push({ mesh: node, edges, levels });
  });
  const requested = new Set<Detail>([base]);
  const ready = new Set<Detail>([base]);
  const failed = new Set<Detail>();
  let wanted = base;
  let displayed = base;

  function loadDetail(detail: Detail) {
    requested.add(detail);
    void loadTemplate(detailUrls[detail])
      .then((source) => {
        if (instances.get(group) !== local) return;
        for (const part of parts) {
          const mesh = requiredPart(source, part.mesh.name);
          part.levels[detail] = { faces: mesh.geometry, lines: outline(mesh).geometry };
        }
        ready.add(detail);
        invalidate();
      })
      .catch(() => {
        // Keep the available model. Only another visit to this zoom tier
        // can retry a failed request, never each simulation frame.
        if (!ready.has(detail)) failed.add(detail);
      });
  }
  const choose = (camera: Camera, width: number, height: number) => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const corner of corners) {
      projected.copy(corner).applyMatrix4(group.matrixWorld).project(camera);
      minX = Math.min(minX, projected.x);
      minY = Math.min(minY, projected.y);
      maxX = Math.max(maxX, projected.x);
      maxY = Math.max(maxY, projected.y);
    }
    // Panning a zoomed field should not fetch a higher tier for an off-screen robot.
    if (maxX < -1 || minX > 1 || maxY < -1 || minY > 1) return;
    const pixels = Math.max((maxX - minX) * width, (maxY - minY) * height) / 2;
    // The fitted observer spans ~205 CSS px. It shares the field's 29k triangles
    // until the user zooms in. Hysteresis avoids swapping tiers during small motions.
    const previousTier = wanted;
    if (pixels >= (wanted === 2 ? 220 : 256)) wanted = 2;
    else if (pixels >= (wanted >= 1 ? 46 : 56)) wanted = 1;
    else wanted = base;
    if (wanted !== previousTier && failed.delete(wanted)) requested.delete(wanted);
    if (!requested.has(wanted)) loadDetail(wanted);
    const next = ready.has(wanted) ? wanted : wanted === 2 && ready.has(1) ? 1 : base;
    if (next === displayed) return;
    for (const { mesh, edges, levels } of parts) {
      const level = levels[next]!;
      mesh.geometry = level.faces;
      edges.geometry = level.lines;
    }
    displayed = next;
  };
  const update: Scene['onBeforeRender'] = function (this: Scene, ...args) {
    previous.apply(this, args);
    const [renderer, , camera] = args;
    renderer.getViewport(viewport);
    choose(camera, viewport.z, viewport.w);
  };
  softwareDetail.set(scene, choose);
  scene.onBeforeRender = update;
  return () => {
    if (softwareDetail.get(scene) === choose) softwareDetail.delete(scene);
    if (scene.onBeforeRender === update) scene.onBeforeRender = previous;
  };
}

/** Use the reduced Studio CAD first, while keeping the fitted part transforms. */
export function attachStudioRobotModel(
  group: Group,
  robot: Robot,
  invalidate: () => void,
  round = false,
  assembly?: StudioAssemblyDocument,
): void {
  if (
    typeof WebGL2RenderingContext === 'undefined' &&
    typeof CanvasRenderingContext2D === 'undefined'
  )
    return;
  const local: Instance = { stamp: undefined, rpm: [0, 0], angle: [0, 0] };
  instances.set(group, local);
  if (assembly) {
    group.userData.studioCad = 'loading';
    round = assembly.selected === 'round';
  }
  if (assembly && !usesPresetCad(assembly)) {
    local.assembly = assembly;
    const handle = acquireStudioFieldAssembly(assembly, robot);
    local.release = handle.release;
    void handle.ready
      .then((result) => {
        if (!result || instances.get(group) !== local) return;
        const { model, spin, pose } = result;
        local.model = model;
        if (spin) local.spin = spin;
        if (pose) local.pose = pose;
        pose?.(local.assembly ?? assembly);
        spin?.(...local.angle, local.lift, local.axles, local.gap);
        group.add(model);
        group.userData.studioCad = 'ready';
        group.userData.studioAssembly = assembly.selected;
        invalidate();
      })
      .catch(() => {
        if (instances.get(group) !== local) return;
        group.userData.studioCad = 'unavailable';
        invalidate();
      });
    return;
  }
  users += 1;
  const fallback = [...group.children];
  function install(sourceModel: Object3D, detail: Detail) {
    if (instances.get(group) !== local) return;
    const model = sourceModel.clone(true);
    local.fit = fitAssembly(model, robot, round);
    local.model = model;
    local.fit.wheels.forEach((wheel, i) => {
      wheel.rotation.y = local.angle[i]!;
    });
    for (const child of fallback) child.visible = false;
    if (detail < 2) {
      const stopDetailUpdates = trackDetail(group, model, local, detail, invalidate);
      if (stopDetailUpdates) local.stopDetailUpdates = stopDetailUpdates;
    }
    group.add(model);
    group.userData.studioCad = 'ready';
    if (assembly) group.userData.studioAssembly = assembly.selected;
    invalidate();
  }
  function markFallback() {
    if (instances.get(group) !== local) return;
    group.userData.studioCad = assembly ? 'unavailable' : 'fallback';
    invalidate();
  }
  if (round) {
    void loadTemplate(roundModelUrl)
      .then((source) => install(source, 2))
      .catch(markFallback);
    return;
  }
  void loadTemplate(distantModelUrl)
    .then((source) => install(source, 0))
    .catch(async () => {
      if (instances.get(group) === local) install(await loadTemplate(fieldModelUrl), 1);
    })
    .catch(async () => {
      if (instances.get(group) === local) install(await loadTemplate(modelUrl), 2);
    })
    .catch(markFallback);
}

export function updateStudioRobotPose(group: Group, assembly: StudioAssemblyDocument): void {
  const local = instances.get(group);
  if (!local?.assembly || local.assembly === assembly) return;
  local.assembly = assembly;
  local.pose?.(assembly);
}

export function updateStudioRobotWheels(group: Group, state?: RoboticsWorldState): void {
  const local = instances.get(group);
  if (!local) return;
  const time = state?.atMicroseconds ?? 0;
  const next = [state?.leftRpm ?? 0, state?.rightRpm ?? 0] as const;
  if (time === 0 || (local.stamp !== undefined && time < local.stamp)) local.angle = [0, 0];
  else if (local.stamp !== undefined) {
    const seconds = (time - local.stamp) / 1_000_000;
    for (const side of [0, 1] as const) {
      const radians = MathUtils.degToRad((local.rpm[side] + next[side]) * 3 * seconds);
      local.angle[side] = (local.angle[side] + radians) % (2 * Math.PI);
    }
  }
  if (state?.drive)
    local.angle = [state.drive.left.turns * 2 * Math.PI, state.drive.right.turns * 2 * Math.PI];
  local.lift = state?.drive?.lift?.degrees;
  local.gap = state?.drive?.lift?.gapMeters;
  local.stamp = time;
  local.rpm = [...next];
  local.axles = state?.drive?.axles;
  local.spin?.(...local.angle, local.lift, local.axles, local.gap);
  local.fit?.wheels.forEach((wheel, i) => {
    wheel.rotation.y = local.angle[i]!;
  });
}

/** Detach instanced resources before the enclosing scene disposes its own meshes. */
export function disposeStudioRobotModel(group: Group): void {
  const local = instances.get(group);
  if (!local) return;
  local.stopDetailUpdates?.();
  local.model?.removeFromParent();
  instances.delete(group);
  if (local.release) {
    local.release();
    return;
  }
  if (--users === 0)
    queueMicrotask(() => {
      if (users !== 0) return;
      for (const retired of templates.values()) void retired.then(release).catch(() => {});
      templates.clear();
    });
}
