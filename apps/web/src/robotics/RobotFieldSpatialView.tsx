import type { HandleLayer, FieldResize } from './studio-field-handles';
import { fieldPlayback } from './studio-field-motion';
import { rideCamera } from './studio-field-tracking';
import { fieldOrbit } from './studio-field-orbit';
import { metricScale, type SideMetricScale } from './studio-metric';
import { studioRenderer, StudioCpuRenderer } from './studio-3d-renderer';
import type { StudioAssemblyDocument } from '@asa-lab/robotics/document';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import * as THREE from 'three';
import { inkPoint, inkRayDistance, sampleFieldInk, type FieldInkGesture } from './studio-field-ink';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  bodyExtents,
  roadFrame,
  terrainBottom,
  terrainHull,
  type RoboticsObjectKey,
  type RoboticsRectObstacle,
  type RoboticsPoint,
  type RoboticsWorldDocument,
} from '@asa-lab/robotics/world-document';
import type { RoboticsFieldGeometry } from './RobotField';
import {
  FIELD_CAMERA_NORMAL_MAGNIFICATION,
  fitFieldCamera,
  type FieldCamera,
  type FieldViewport,
} from './field-camera';
import {
  createFieldSpatialScene,
  type SpatialPlacement,
  type FieldGuides,
  type FieldStroke,
  createRobotSpatialScene,
  SPATIAL_FIELD_BACKGROUND,
} from './field-spatial-scene';
import type { RoboticsDistanceMeasurement, RoboticsWorldState } from './world';
import { prepareSoftwareDetail } from './studio-robot-model';
import { studioFieldKey } from './studio-field-assembly';
type AssemblyStatus = 'ready' | 'loading' | 'unavailable';

export type FieldView = 'top' | 'orbit' | 'side' | 'front';
export interface FieldViewportControls {
  attachHandles?: (
    key: RoboticsObjectKey,
    layer: HandleLayer,
  ) => {
    begin: () => void;
    preview: (value: FieldResize | null) => void;
    detach: () => void;
  };
  tilt?: (origin: FieldCamera, dx: number, dy: number) => void;
  zoom: (factor: number) => void;
  fit: () => void;
  focus: (key?: RoboticsObjectKey) => void;
  projectGround: (clientX: number, clientY: number) => RoboticsPoint | null;
}

/** Exactly the SVG ground transform, including CSS size and its upward world Y. */
export function configureTopCamera(
  camera: THREE.OrthographicCamera,
  reference: FieldCamera,
  viewport: FieldViewport,
): void {
  const { width, height } = viewport;
  if (
    ![width, height, reference.xMeters, reference.yMeters, reference.pixelsPerMeter].every(
      Number.isFinite,
    ) ||
    width <= 0 ||
    height <= 0 ||
    reference.pixelsPerMeter <= 0
  )
    throw new Error('Invalid field projection');
  camera.left = -width / (2 * reference.pixelsPerMeter);
  camera.right = -camera.left;
  camera.top = height / (2 * reference.pixelsPerMeter);
  camera.bottom = -camera.top;
  camera.zoom = 1;
  camera.up.set(0, 1, 0);
  camera.position.set(reference.xMeters, reference.yMeters, 30);
  camera.lookAt(reference.xMeters, reference.yMeters, 0);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
}
type ViewportCamera = THREE.PerspectiveCamera | THREE.OrthographicCamera;

// Fit the actual projected corners of the field and the tallest placed
// object. The overview in v29 uses a 15% margin in both screen axes.
export function studioFieldOverview(field: RoboticsFieldGeometry['field'], aspect: number) {
  const view = new THREE.Vector3(3.5, -4.8, 3.6).normalize();
  const right = new THREE.Vector3(-view.y, view.x, 0).normalize();
  const up = new THREE.Vector3().crossVectors(view, right);
  let highest = 0.16;
  for (const body of field.bodies ?? [])
    highest = Math.max(
      highest,
      (body.baseHeightMeters ?? terrainBottom(field.obstacles, body)) + 2 * bodyExtents(body).z,
    );
  for (const ball of field.balls)
    highest = Math.max(
      highest,
      (ball.baseHeightMeters ?? terrainBottom(field.obstacles, ball)) + 2 * ball.radiusMeters,
    );
  for (const wall of field.obstacles)
    for (const point of terrainHull(wall)) highest = Math.max(highest, point.z);
  const target = new THREE.Vector3(
    field.widthMeters / 2,
    field.heightMeters / 2,
    (highest + 0.02 - 0.025) / 2,
  );
  const tanY = Math.tan(THREE.MathUtils.degToRad(42 / 2));
  const tanX = tanY * Math.max(0.1, aspect);
  let distance = 0.2;
  const point = new THREE.Vector3();
  for (const x of [-0.025, field.widthMeters + 0.025])
    for (const y of [-0.025, field.heightMeters + 0.025])
      for (const z of [-0.025, highest + 0.02]) {
        point.set(x, y, z).sub(target);
        const depth = point.dot(view);
        distance = Math.max(
          distance,
          depth + (1.15 * Math.abs(point.dot(right))) / tanX,
          depth + (1.15 * Math.abs(point.dot(up))) / tanY,
        );
      }
  return { target, position: view.multiplyScalar(distance).add(target) };
}

function robotOrbitDistance(diameter: number, aspect: number, fovDegrees: number): number {
  const angle = Math.atan(Math.tan(THREE.MathUtils.degToRad(fovDegrees / 2)) * Math.min(1, aspect));
  return (diameter * 0.59) / Math.sin(angle);
}

/** Shared by native OrbitControls (wheel/pinch) and toolbar/keyboard dolly. */
function robotOrbitBounds(diameter: number, aspect: number, fovDegrees: number) {
  const minimum = diameter / 2 + Math.max(diameter * 0.05, 0.004);
  const maximum = Math.max(robotOrbitDistance(diameter, aspect, fovDegrees) * 4, minimum * 2);
  return { minimum, maximum, far: Math.max(5, maximum + diameter * 2) };
}

/** Camera-only construction fit: no document pose changes, no field-size proxy. */
export function frameRobotCamera(
  camera: ViewportCamera,
  view: FieldView,
  centre: THREE.Vector3,
  diameter: number,
  width: number,
  height: number,
): void {
  if (
    ![diameter, width, height].every(Number.isFinite) ||
    diameter <= 0 ||
    width <= 0 ||
    height <= 0
  )
    throw new Error('Invalid robot bounds');
  const aspect = width / height;
  camera.near = 0.001;
  camera.far = Math.max(5, diameter * 40);
  if (camera instanceof THREE.PerspectiveCamera) {
    camera.aspect = aspect;
    camera.far = robotOrbitBounds(diameter, aspect, camera.fov).far;

    camera.position.copy(centre).add(
      // Studio v29's observer looks from (0.8, 0.62, -1). The CAD importer
      // maps Studio axes to (-z, -x, y): +X is the sonar face, +Z is up.
      new THREE.Vector3(1, -0.8, 0.62)
        .normalize()
        .multiplyScalar(robotOrbitDistance(diameter, aspect, camera.fov)),
    );
    camera.up.set(0, 0, 1);
  } else {
    const span = (diameter * 1.18) / Math.min(1, aspect);
    camera.left = (-span * aspect) / 2;
    camera.right = -camera.left;
    camera.top = span / 2;
    camera.bottom = -camera.top;
    camera.zoom = 1;
    const direction =
      view === 'top'
        ? new THREE.Vector3(0, 0, 1)
        : view === 'front'
          ? new THREE.Vector3(1, 0, 0)
          : new THREE.Vector3(0, -1, 0);
    camera.up.set(0, view === 'top' ? 1 : 0, view === 'top' ? 0 : 1);
    camera.position.copy(centre).add(direction.multiplyScalar(diameter * 3));
  }
  camera.lookAt(centre);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
}

/** CSS pixels, not drawing-buffer pixels: DPR never changes a physical ruler. */
export function readSideMetricScale(
  camera: ViewportCamera,
  width: number,
  height: number,
  enabled = true,
): SideMetricScale | null {
  if (!enabled || !(camera instanceof THREE.OrthographicCamera)) return null;
  if (
    ![width, height, camera.left, camera.right, camera.top, camera.bottom, camera.zoom].every(
      Number.isFinite,
    ) ||
    width <= 32 ||
    height <= 0 ||
    camera.zoom <= 0 ||
    camera.right <= camera.left ||
    camera.top <= camera.bottom
  )
    return null;
  const metersPerPixel = (camera.right - camera.left) / (camera.zoom * width);
  const verticalMetersPerPixel = (camera.top - camera.bottom) / (camera.zoom * height);
  // The side camera has square CSS pixels and no view offset. Hide invalid projections.
  if (
    !Number.isFinite(metersPerPixel) ||
    metersPerPixel <= 0 ||
    Math.abs(metersPerPixel - verticalMetersPerPixel) > metersPerPixel * 1e-9 ||
    camera.view?.enabled
  )
    return null;
  return metricScale(metersPerPixel, [
    camera.left,
    camera.right,
    camera.top,
    camera.bottom,
    camera.zoom,
    width,
    height,
  ]);
}

/** One horizontal metre at the depth of the orbit target, in CSS pixels. */
export function readOrbitMetricScale(
  camera: THREE.PerspectiveCamera,
  target: THREE.Vector3,
  width: number,
  height: number,
): SideMetricScale | null {
  const distance = camera.position.distanceTo(target);
  const halfHeight = distance * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  if (
    ![width, height, halfHeight, camera.zoom].every(Number.isFinite) ||
    width <= 32 ||
    height <= 0 ||
    halfHeight <= 0 ||
    camera.zoom <= 0 ||
    camera.view?.enabled
  )
    return null;
  const halfWidth = (halfHeight * width) / height;
  return metricScale((2 * halfHeight) / (height * camera.zoom), [
    -halfWidth,
    halfWidth,
    halfHeight,
    -halfHeight,
    camera.zoom,
    width,
    height,
  ]);
}

export interface SpatialObjectPreview {
  key: RoboticsObjectKey;
  pushed?: Pick<RoboticsWorldDocument['field'], 'balls' | 'bodies'>;
  dxMeters: number;
  dyMeters: number;
  yaw?: number;
  pivot?: RoboticsPoint;
  angles?: { headingRadians: number; tiltXRadians: number; tiltYRadians: number };
}
interface SpatialEdit {
  ink?: FieldInkGesture | undefined;
  deselect?: () => void;
  place?: ((point: RoboticsPoint) => void) | undefined;
  begin: (key: RoboticsObjectKey, point: RoboticsPoint) => boolean;
  preview: (
    point: RoboticsPoint,
    gesture: { dx: number; alt: boolean; shift: boolean },
  ) => SpatialObjectPreview | null;
  finish: (point: RoboticsPoint, gesture: { dx: number; alt: boolean; shift: boolean }) => void;
  cancel: () => void;
}

/** The picked surface's horizontal plane preserves the exact grab-to-anchor offset. */
export function spatialEditPoint(
  camera: THREE.Camera,
  area: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  clientX: number,
  clientY: number,
  z: number,
  roads?: readonly RoboticsRectObstacle[],
): RoboticsPoint | null {
  if (
    ![area.left, area.top, area.width, area.height, clientX, clientY, z].every(Number.isFinite) ||
    area.width <= 0 ||
    area.height <= 0 ||
    clientX < area.left ||
    clientY < area.top ||
    clientX > area.left + area.width ||
    clientY > area.top + area.height
  )
    return null;
  camera.updateMatrixWorld(true);
  const ray = new THREE.Raycaster();
  ray.setFromCamera(
    new THREE.Vector2(
      ((clientX - area.left) / area.width) * 2 - 1,
      1 - ((clientY - area.top) / area.height) * 2,
    ),
    camera,
  );
  if (Math.abs(ray.ray.direction.z) <= Number.EPSILON) return null;
  const t = (z - ray.ray.origin.z) / ray.ray.direction.z;
  if (!Number.isFinite(t) || t < 0) return null;
  const p = ray.ray.at(roads ? inkRayDistance(ray.ray, roads, t) : t, new THREE.Vector3());
  return [p.x, p.y].every(Number.isFinite) ? { xMeters: p.x, yMeters: p.y } : null;
}

/** Capture-phase ownership leaves OrbitControls tracking touch positions, without moving
 * its camera. A second finger restores camera features before its normal bubble handler. */
export function bindSpatialFieldGestures(
  canvas: HTMLCanvasElement,
  env: {
    current: () => {
      world: unknown;
      enabled: boolean;
      edit: SpatialEdit | undefined;
      controls: OrbitControls | null;
    };
    hit: (x: number, y: number) => { key: RoboticsObjectKey; point: THREE.Vector3 } | undefined;
    project: (x: number, y: number, z: number) => RoboticsPoint | null;
    inkAt?: (x: number, y: number, clamp: boolean) => RoboticsPoint | null;
    preview: (value: SpatialObjectPreview | null) => void;
    select: (key: RoboticsObjectKey) => void;
    resetControls: () => void;
  },
) {
  let press: {
    id: number;
    x: number;
    y: number;
    world: unknown;
    key: RoboticsObjectKey | undefined;
    z: number;
    lastRobotMove?: { point: RoboticsPoint; gesture: { dx: number; alt: boolean; shift: boolean } };
    samples: RoboticsPoint[];
    moved: boolean;
    edit: SpatialEdit;
    controls: OrbitControls;
    features: readonly [boolean, boolean, boolean];
  } | null = null;
  const inkAt = (x: number, y: number) => env.inkAt?.(x, y, true) ?? null;
  function cancelEdit(edit: SpatialEdit) {
    if (edit.ink) edit.ink.cancel();
    else edit.cancel();
  }
  function clear(reset: boolean) {
    const old = press;
    press = null;
    if (!old) return;
    old.controls.enableRotate = old.features[0];
    old.controls.enablePan = old.features[1];
    old.controls.enableZoom = old.features[2];
    env.preview(null);
    if (reset) {
      cancelEdit(old.edit);
      if (canvas.hasPointerCapture?.(old.id)) canvas.releasePointerCapture(old.id);
      env.resetControls();
    }
    canvas.classList.remove('robotics-object-dragging');
  }
  function sync() {
    if (
      press &&
      (!env.current().enabled ||
        env.current().world !== press.world ||
        !env.current().edit ||
        env.current().edit?.ink?.mode !== press.edit.ink?.mode)
    )
      clear(true);
  }
  function down(event: PointerEvent) {
    if (press) {
      if (event.pointerId !== press.id) {
        const old = press;
        clear(false);
        cancelEdit(old.edit);
      }
      return;
    }
    const state = env.current();
    if (
      !state.enabled ||
      !state.edit ||
      state.edit.place ||
      !state.controls ||
      event.button !== 0 ||
      !event.isPrimary
    )
      return;
    const hit = state.edit.ink ? undefined : env.hit(event.clientX, event.clientY);
    const point = state.edit.ink
      ? env.inkAt?.(event.clientX, event.clientY, false)
      : hit && env.project(event.clientX, event.clientY, hit.point.z);
    if (!point || (hit && !state.edit.begin(hit.key, point))) return;
    const controls = state.controls;
    press = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      world: state.world,
      key: hit?.key,
      z: hit?.point.z ?? 0,
      samples: [point],
      moved: false,
      edit: state.edit,
      controls,
      features: [controls.enableRotate, controls.enablePan, controls.enableZoom],
    };
    controls.enableRotate = controls.enablePan = controls.enableZoom = false;
    canvas.classList.add('robotics-object-dragging');
  }
  function move(event: PointerEvent) {
    sync();
    if (!press || press.id !== event.pointerId) return;
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > 5) press.moved = true;
    if (!press.moved) return;
    if (press.edit.ink) {
      const cursor = inkAt(event.clientX, event.clientY);
      if (!cursor) return;
      if (press.edit.ink.mode === 'free') sampleFieldInk(press.samples, event, inkAt);
      press.edit.ink.preview([...press.samples, cursor]);
      return;
    }
    const point = env.project(event.clientX, event.clientY, press.z);
    // A captured pointer can leave the canvas, or pass over the horizon.
    // Keep the last accepted contacts until a new pose or an explicit cancel.
    if (!point) {
      if (press.key !== 'robot') clear(true);
      return;
    }
    const gesture = { dx: event.clientX - press.x, alt: event.altKey, shift: event.shiftKey };
    const next = press.edit.preview(point, gesture);
    if (press.key === 'robot') {
      if (!next) return;
      press.lastRobotMove = { point, gesture };
    }
    env.preview(next);
  }
  function up(event: PointerEvent) {
    sync();
    const old = press;
    if (!old || old.id !== event.pointerId) return;
    // Evaluate final travel too: missing/coalesced pointermove must never turn a drag into a click.
    const moved = old.moved || Math.hypot(event.clientX - old.x, event.clientY - old.y) > 5;
    if (old.edit.ink) {
      const point = inkAt(event.clientX, event.clientY);
      if (moved && old.edit.ink.mode === 'free') sampleFieldInk(old.samples, event, inkAt);
      clear(false);
      if (point || (old.moved && old.samples.length > 1))
        old.edit.ink.finish(point ? [...old.samples, point] : old.samples, moved);
      else old.edit.ink.cancel();
      return;
    }
    const point = env.project(event.clientX, event.clientY, old.z);
    clear(false);
    if (moved && !point && old.lastRobotMove)
      old.edit.finish(old.lastRobotMove.point, old.lastRobotMove.gesture);
    else if (moved && point)
      old.edit.finish(point, {
        dx: event.clientX - old.x,
        alt: event.altKey,
        shift: event.shiftKey,
      });
    else {
      old.edit.cancel();
      if (!moved && point && old.key) env.select(old.key);
    }
  }
  function cancel() {
    clear(true);
  }
  function key(event: globalThis.KeyboardEvent) {
    if (event.key === 'Escape') cancel();
  }
  canvas.addEventListener('pointerdown', down, true);
  canvas.addEventListener('pointermove', move, true);
  canvas.addEventListener('pointerup', up, true);
  canvas.addEventListener('pointercancel', cancel, true);
  canvas.addEventListener('lostpointercapture', cancel);
  window.addEventListener('blur', cancel);
  window.addEventListener('keydown', key);
  return {
    sync,
    cancel,
    owns: () => Boolean(press),
    dispose() {
      cancel();
      canvas.removeEventListener('pointerdown', down, true);
      canvas.removeEventListener('pointermove', move, true);
      canvas.removeEventListener('pointerup', up, true);
      canvas.removeEventListener('pointercancel', cancel, true);
      canvas.removeEventListener('lostpointercapture', cancel);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', key);
    },
  };
}

export type RobotCamera = 'follow' | 'pilot';

interface SpatialViewProps {
  playing?: boolean;
  displayRange?: ((pose: RoboticsWorldState) => RoboticsDistanceMeasurement) | undefined;
  autoFrameField?: boolean;
  robotCamera?: RobotCamera | undefined;
  world: RoboticsFieldGeometry;
  roundRobot?: boolean;
  studioAssembly?: StudioAssemblyDocument | undefined;
  preview?: boolean;
  subject?: 'field' | 'robot';
  state?: RoboticsWorldState | undefined;
  distance?: RoboticsDistanceMeasurement | undefined;
  selection?: RoboticsObjectKey | null;
  view: FieldView;
  showGrid?: boolean;
  guides?: FieldGuides;
  active?: boolean;
  onSelect?: ((key: RoboticsObjectKey) => void) | undefined;
  edit?: SpatialEdit | undefined;
  placementPreview?: SpatialPlacement | null;
  stroke?: FieldStroke | null;
  topMove?: SpatialObjectPreview | null;
  topProjection?: { camera: FieldCamera; viewport: FieldViewport } | undefined;
  onReady?: ((ready: boolean) => void) | undefined;
  onControls?: ((controls: FieldViewportControls | null) => void) | undefined;
  onZoom?: ((zoom: number) => void) | undefined;
}

interface SceneProps {
  playing: boolean;
  displayRange: ((pose: RoboticsWorldState) => RoboticsDistanceMeasurement) | undefined;
  autoFrameField: boolean;
  robotCamera: RobotCamera | undefined;
  world: RoboticsFieldGeometry;
  roundRobot?: boolean;
  studioAssembly?: StudioAssemblyDocument | undefined;
  preview?: boolean;
  subject: 'field' | 'robot';
  state: RoboticsWorldState | undefined;
  distance: RoboticsDistanceMeasurement | undefined;
  selection: RoboticsObjectKey | null;
  showGrid: boolean;
  guides: FieldGuides | undefined;
  active: boolean;
  view: FieldView;
  onSelect: SpatialViewProps['onSelect'];
  edit: SpatialViewProps['edit'];
  placementPreview: SpatialPlacement | null;
  stroke: FieldStroke | null;
  topMove: SpatialObjectPreview | null;
  topProjection: SpatialViewProps['topProjection'];
  onReady: SpatialViewProps['onReady'];
  onZoom: SpatialViewProps['onZoom'];
}

function createViewport(
  canvas: HTMLCanvasElement,
  software: boolean,
  recover: () => void,
  getProps: () => SceneProps,
  setUnavailable: (unavailable: boolean) => void,
  setAssemblyStatus: (status: AssemblyStatus) => void,
  setScale: (scale: SideMetricScale | null) => void,
) {
  const renderer = studioRenderer(canvas, { software });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, getProps().preview ? 1.25 : 2));
  if (!(renderer instanceof StudioCpuRenderer)) {
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1;
    renderer.localClippingEnabled = true;
  }
  renderer.setClearColor(SPATIAL_FIELD_BACKGROUND);

  // A tracking view never changes the free camera or its OrbitControls target.
  const tracking = new THREE.PerspectiveCamera(54, 1, 0.002, 100);
  const aim = new THREE.Vector3();
  const ride = rideCamera();
  let previousMode: RobotCamera | undefined;
  let ridePointer: { id: number; x: number; y: number } | undefined;
  function rideZoom(event: WheelEvent) {
    if (!available() || getProps().robotCamera !== 'follow') return;
    event.preventDefault();
    ride.dolly(event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? size.y : 1));
    invalidate();
  }
  function suppressRideMenu(event: MouseEvent) {
    if (getProps().robotCamera) event.preventDefault();
  }
  const playback = fieldPlayback();
  function frameCamera(state: RoboticsWorldState | undefined): ViewportCamera {
    const { robotCamera, world } = getProps();
    if (previousMode !== robotCamera) {
      previousMode = robotCamera;
      ridePointer = undefined;
      ride.reset();
    }
    if (!robotCamera || selectedView !== 'orbit') return camera();
    const pose = state?.pose ?? world.initialPose;
    const halfZ = Math.max(0.026, world.robot.wheelRadiusMeters * 1.25);
    tracking.aspect = size.x / size.y;
    tracking.fov = robotCamera === 'pilot' ? 68 : 54;
    ride.place(
      tracking,
      aim,
      robotCamera,
      world.robot,
      pose,
      state?.chassis ?? roadFrame(world.field.obstacles, pose, halfZ),
      halfZ,
      getProps().studioAssembly?.selected.startsWith('arm-') ?? false,
    );
    return tracking;
  }
  const perspective = new THREE.PerspectiveCamera(
    getProps().subject === 'robot' ? 34 : getProps().studioAssembly ? 42 : 38,
    1,
    0.01,
    200,
  );
  const top = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 200);
  const front = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.001, 200);
  front.up.set(0, 0, 1);
  top.up.set(0, 1, 0);
  const side = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 200);
  perspective.up.set(0, 0, 1);
  side.up.set(0, 0, 1);

  let selectedView: FieldView | null = null;
  let controls: OrbitControls | null = null;
  let drawing = null as
    ReturnType<typeof createFieldSpatialScene> | ReturnType<typeof createRobotSpatialScene> | null;
  let source: RoboticsFieldGeometry | null = null;
  let sourceRoundRobot = false;
  let sourceAssembly: StudioAssemblyDocument | undefined;
  let sourceKey: string | undefined;
  let lastStatus: AssemblyStatus | undefined;
  const size = new THREE.Vector2();
  let visible = false;
  let frame = 0;
  let disposed = false;
  let contextLost = false;
  let renderFailed = false;
  let press: {
    x: number;
    y: number;
    pointerId: number;
    placement: boolean;
    world: RoboticsFieldGeometry;
  } | null = null;
  let preview: SpatialObjectPreview | null = null;
  let flight = 0;
  let handles: { key: RoboticsObjectKey; layer: HandleLayer } | null = null;
  let resizeDraft: FieldResize | null = null;
  function attachHandles(key: RoboticsObjectKey, layer: HandleLayer) {
    handles = { key, layer };
    invalidate();
    function show(value: FieldResize | null) {
      if (handles?.layer !== layer || disposed) return;
      if (value) interrupt();
      resizeDraft = value;
      drawing?.previewResize(value);
      invalidate();
    }
    return {
      begin: interrupt,
      preview: show,
      detach() {
        if (handles?.layer !== layer) return;
        show(null);
        handles = null;
      },
    };
  }
  let orbit: ReturnType<typeof fieldOrbit> | null = null;
  let navigating = false;
  let panning = false;
  function interrupt() {
    orbit = null;
    navigating = false;
    stopFlight();
  }
  function stopFlight() {
    if (flight) window.cancelAnimationFrame(flight);
    flight = 0;
  }
  function orbitSelection() {
    const { autoFrameField, subject, selection } = getProps();
    if (
      !autoFrameField ||
      subject !== 'field' ||
      !selection ||
      !interactive() ||
      selectedView !== 'orbit' ||
      !drawing ||
      !controls ||
      gestures.owns() ||
      orbit?.key === selection
    )
      return;
    stopFlight();
    const target = new THREE.Vector3();
    drawing.readFocus(selection, target);
    if (!target.toArray().every(Number.isFinite)) return;
    orbit = fieldOrbit(
      selection,
      target,
      drawing.selectionRoot(selection)?.position,
      !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
    );
    invalidate();
  }
  function glide(to: THREE.Vector3, end: THREE.Vector3) {
    interrupt();
    if (!controls) return;
    const start = performance.now(),
      from = controls.target.clone(),
      eye = perspective.position.clone();
    const duration = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 0 : 260;
    function tick() {
      flight = 0;
      if (!controls || !available() || selectedView !== 'orbit' || getProps().robotCamera) return;
      const t = duration ? Math.min(1, (performance.now() - start + 15) / duration) : 1;
      const k = t * t * (3 - 2 * t);
      controls.target.lerpVectors(from, to, k);
      perspective.position.lerpVectors(eye, end, k);
      controls.update();
      invalidate();
      if (t < 1) flight = window.requestAnimationFrame(tick);
    }
    tick();
  }
  const cameraPointers = new Set<number>();
  const point = new THREE.Vector2();
  const viewOffset = new THREE.Vector3();
  const angles = new THREE.Spherical();
  const cameraTargets = {
    top: new THREE.Vector3(),
    orbit: new THREE.Vector3(),
    side: new THREE.Vector3(),
    front: new THREE.Vector3(),
  };
  const fittedViews = new Set<FieldView>();

  function releaseCameraPointers(): void {
    const ids = [...cameraPointers];
    cameraPointers.clear();
    for (const id of ids) if (canvas.hasPointerCapture?.(id)) canvas.releasePointerCapture(id);
  }
  function suspendRobotControls(): void {
    if (getProps().subject !== 'robot') return;
    if (selectedView && controls) cameraTargets[selectedView].copy(controls.target);
    controls?.dispose();
    controls = null;
    releaseCameraPointers();
    canvas.style.cursor = '';
    press = null;
  }

  function camera(): ViewportCamera {
    return selectedView === 'top'
      ? top
      : selectedView === 'side'
        ? side
        : selectedView === 'front'
          ? front
          : perspective;
  }

  function projection(): void {
    const aspect = size.x / Math.max(1, size.y);
    const { widthMeters: width, heightMeters: height } = getProps().world.field;
    if (getProps().subject === 'robot') {
      perspective.aspect = aspect;
      perspective.updateProjectionMatrix();
      if (drawing) {
        const diameter = drawing.readFocus('robot', new THREE.Vector3());
        const limits = robotOrbitBounds(diameter, aspect, perspective.fov);
        perspective.far = limits.far;
        perspective.updateProjectionMatrix();
        if (controls && selectedView === 'orbit') {
          controls.minDistance = limits.minimum;
          controls.maxDistance = limits.maximum;
        }
        if (fittedViews.has('orbit')) {
          const target =
            selectedView === 'orbit' && controls ? controls.target : cameraTargets.orbit;
          const offset = perspective.position.clone().sub(target);
          const nextFit = robotOrbitDistance(diameter, aspect, perspective.fov);
          // Preserve angle, pan and magnification while the viewport aspect changes.
          if (offset.length() > 0) {
            const distance = THREE.MathUtils.clamp(
              (offset.length() * nextFit) / orbitFitDistance,
              limits.minimum,
              limits.maximum,
            );
            perspective.position.copy(target).add(offset.setLength(distance));
          }
          orbitFitDistance = nextFit;
          perspective.updateMatrixWorld(true);
        }
        const span = diameter * 1.18;
        for (const ortho of [top, side, front]) {
          ortho.top = span / Math.min(1, aspect) / 2;
          ortho.bottom = -ortho.top;
          ortho.right = ortho.top * aspect;
          ortho.left = -ortho.right;
          ortho.near = 0.001;
          ortho.updateProjectionMatrix();
        }
      }
      return;
    }
    const reference = getProps().topProjection;
    if (reference) configureTopCamera(top, reference.camera, reference.viewport);
    else if (getProps().preview) {
      const viewport = { width: size.x, height: size.y };
      configureTopCamera(
        top,
        fitFieldCamera({ minX: 0, minY: 0, maxX: width, maxY: height }, viewport, 8),
        viewport,
      );
    }
    perspective.fov = getProps().studioAssembly ? 42 : 38;
    if (!(renderer instanceof StudioCpuRenderer))
      renderer.toneMappingExposure = getProps().studioAssembly ? 1.05 : 1;
    perspective.aspect = aspect;
    perspective.updateProjectionMatrix();
    const verticalSpan = Math.max(1.25, width / Math.max(aspect, 0.01)) * 1.22;
    side.left = (-verticalSpan * aspect) / 2;
    side.right = -side.left;
    side.top = verticalSpan / 2;
    side.bottom = -side.top;
    side.far = Math.max(width, height) * 4 + 10;
    side.updateProjectionMatrix();
  }

  function invalidate(): void {
    if (disposed) return;
    if (
      renderFailed ||
      contextLost ||
      !visible ||
      !getProps().active ||
      !drawing ||
      (getProps().subject === 'field' &&
        getProps().view === 'top' &&
        !getProps().topProjection &&
        !getProps().preview) ||
      size.x <= 0 ||
      size.y <= 0
    ) {
      setScale(null);
      return;
    }
    if (frame) return;
    frame = window.requestAnimationFrame((now) => {
      frame = 0;
      if (disposed || contextLost || !visible || !getProps().active || !drawing) return;
      try {
        if (orbit && controls && !gestures.owns()) {
          if (!interactive() || orbit.key !== getProps().selection) orbit = null;
          else if (orbit.step(now, perspective.position, controls.target)) invalidate();
          // Both vectors moved by the same amount; orientation is unchanged.
          // Avoid emitting a second OrbitControls change for this frame.
        }
        const current = getProps();
        let displayed = current.state;
        if (playback.pending()) {
          displayed = playback.sample(performance.now());
          drawing.applySnapshot(
            displayed,
            displayed && displayed !== current.state && current.displayRange
              ? current.displayRange(displayed)
              : current.distance,
            current.showGrid,
            current.selection,
            null,
            current.guides,
          );
          if (playback.pending()) invalidate();
        }
        const renderedCamera = frameCamera(displayed);
        drawing.prepareTrail(renderedCamera, size.x, size.y);
        if (renderer instanceof StudioCpuRenderer) {
          drawing.scene.updateMatrixWorld();
          renderedCamera.updateMatrixWorld();
          prepareSoftwareDetail(drawing.scene, renderedCamera, size.x, size.y);
        }
        renderer.render(drawing.scene, renderedCamera);
        if (handles) {
          const root =
            handles.key === getProps().selection ? drawing.selectionRoot(handles.key) : undefined;
          const move = getProps().topMove;
          handles.layer.draw(
            root && !preview && (!move || (move.angles && move.key === handles.key))
              ? { camera: renderedCamera, root, width: size.x, height: size.y }
              : null,
          );
        }
        canvas.dataset.tracking = renderedCamera === tracking ? getProps().robotCamera : 'free';
        canvas.dataset.rendered = 'true';
        const robot = drawing.scene.getObjectByName('robot');
        canvas.dataset.studioCad = robot?.userData.studioCad ?? 'loading';
        const status =
          !getProps().studioAssembly || canvas.dataset.studioCad === 'ready'
            ? 'ready'
            : canvas.dataset.studioCad === 'unavailable'
              ? 'unavailable'
              : 'loading';
        if (lastStatus !== status) {
          lastStatus = status;
          setAssemblyStatus(status);
        }
        canvas.dataset.gridRendered = String(getProps().showGrid);
        if (drawing.robotGeometry)
          canvas.dataset.robotGeometry = JSON.stringify(drawing.robotGeometry);
        else delete canvas.dataset.robotGeometry;
        const assembly = robot?.userData.studioAssembly;
        const angles = robot?.children.find((child) => child.userData.manipulator)?.userData
          .armAngles;
        if (angles) canvas.dataset.armAngles = JSON.stringify(angles);
        else delete canvas.dataset.armAngles;
        const servo =
          assembly === 'user' && getProps().studioAssembly?.rovers?.user?.servoAngle !== undefined
            ? robot?.getObjectByName('servo-hinge')
            : null;
        if (servo)
          canvas.dataset.servoDegrees = String(Math.round((servo.rotation.y * 180) / Math.PI + 90));
        else delete canvas.dataset.servoDegrees;
        if (assembly) canvas.dataset.studioAssembly = assembly;
        else delete canvas.dataset.studioAssembly;
        if (drawing.studioAxles) canvas.dataset.studioAxles = JSON.stringify(drawing.studioAxles);
        else delete canvas.dataset.studioAxles;
        canvas.dataset.renderCount = String(Number(canvas.dataset.renderCount ?? 0) + 1);
        if (current.subject === 'field')
          canvas.dataset.presentedTime = String(displayed?.atMicroseconds ?? 0);
        canvas.dataset.projection = JSON.stringify(renderedCamera.projectionMatrix.toArray());
        getProps().onReady?.(true);
        if (getProps().subject === 'robot')
          getProps().onZoom?.(
            camera() instanceof THREE.OrthographicCamera
              ? camera().zoom
              : orbitFitDistance /
                  Math.max(0.001, perspective.position.distanceTo(controls!.target)),
          );
        else if (selectedView !== 'top')
          getProps().onZoom?.(
            selectedView === 'side'
              ? side.zoom / FIELD_CAMERA_NORMAL_MAGNIFICATION
              : orbitFitDistance /
                  Math.max(0.001, perspective.position.distanceTo(controls!.target)),
          );
        // Read-only browser evidence from the actual rendered camera, never an alternate transform.
        canvas.dataset.camera = JSON.stringify([
          renderedCamera.position.toArray(),
          renderedCamera.quaternion.toArray(),
          renderedCamera === tracking ? aim.toArray() : controls?.target.toArray(),
        ]);
        const editPreview = preview ?? getProps().topMove;
        canvas.dataset.editPreview = JSON.stringify(
          editPreview?.pushed ? { ...editPreview, pushed: undefined } : editPreview,
        );
        if (getProps().subject === 'field')
          canvas.dataset.placementPreview = JSON.stringify(drawing.readPlacementPreview());
        setScale(
          selectedView === 'orbit' &&
            getProps().view === 'orbit' &&
            getProps().subject === 'field' &&
            getProps().studioAssembly &&
            !getProps().robotCamera &&
            controls
            ? readOrbitMetricScale(perspective, controls.target, size.x, size.y)
            : readSideMetricScale(
                camera(),
                size.x,
                size.y,
                selectedView !== 'orbit' && selectedView === getProps().view,
              ),
        );
      } catch {
        fail();
        if (!(renderer instanceof StudioCpuRenderer) && getProps().studioAssembly) recover();
      }
    });
  }

  let orbitFitDistance = 1;
  function fit(): void {
    interrupt();
    if (!controls || !selectedView || !visible) return;
    if (getProps().subject === 'robot') {
      if (!drawing) return;
      const diameter = drawing.readFocus('robot', controls.target);
      frameRobotCamera(camera(), selectedView, controls.target, diameter, size.x, size.y);
      controls.update();
      if (selectedView === 'orbit')
        orbitFitDistance = perspective.position.distanceTo(controls.target);
      fittedViews.add(selectedView);
      invalidate();
      return;
    }
    if (selectedView === 'top') return;
    const { widthMeters: width, heightMeters: height } = getProps().world.field;
    const extent = Math.hypot(width, height);
    const aspect = size.x / Math.max(1, size.y);
    if (selectedView === 'side') {
      controls.target.set(width / 2, height / 2, 0.28);
      side.position.copy(controls.target);
      side.position.y -= extent + 3;
      side.zoom = 1;
      side.updateProjectionMatrix();
    } else if (getProps().studioAssembly) {
      const overview = studioFieldOverview(getProps().world.field, aspect);
      controls.target.copy(overview.target);
      perspective.position.copy(overview.position);
    } else {
      controls.target.set(width / 2, height / 2, 0);
      const distance =
        (extent * 0.54) /
        (Math.tan(THREE.MathUtils.degToRad(perspective.fov / 2)) *
          Math.min(1, Math.max(0.1, aspect)));
      orbitFitDistance = distance;
      viewOffset.set(0.78, -1.15, 0.97).normalize().multiplyScalar(distance);
      perspective.position.copy(controls.target).add(viewOffset);
    }
    fittedViews.add(selectedView);
    controls.update();
    if (selectedView === 'orbit')
      orbitFitDistance = perspective.position.distanceTo(controls.target);
    invalidate();
  }

  function switchView(view: FieldView): void {
    interrupt();
    if (selectedView && controls) cameraTargets[selectedView].copy(controls.target);
    controls?.dispose();
    releaseCameraPointers();
    selectedView = view;
    controls = new OrbitControls(camera(), canvas);
    controls.enabled =
      !getProps().robotCamera && (view !== 'top' || getProps().subject === 'robot');
    controls.rotateSpeed = getProps().studioAssembly
      ? Math.min(0.62, Math.max(0.12, size.y / 1050))
      : 1;
    controls.addEventListener('start', () => {
      handles?.layer.cancel();
      stopFlight();
      navigating = !panning && !gestures.owns();
    });
    controls.addEventListener('end', () => {
      navigating = false;
    });
    controls.enableRotate = view === 'orbit';
    controls.mouseButtons.RIGHT = view === 'orbit' ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN;
    controls.mouseButtons.MIDDLE = THREE.MOUSE.PAN;
    if (view === 'side' || view === 'front' || (view === 'top' && getProps().subject === 'robot')) {
      controls.mouseButtons.LEFT = THREE.MOUSE.PAN;
      controls.touches.ONE = THREE.TOUCH.PAN;
    }
    controls.enableDamping = false;
    controls.minPolarAngle =
      getProps().subject === 'field' && getProps().studioAssembly ? 0.001 : 0.08;
    controls.maxPolarAngle = getProps().subject === 'robot' ? Math.PI - 0.08 : Math.PI / 2;
    const robotLimits =
      getProps().subject === 'robot' && drawing
        ? robotOrbitBounds(
            drawing.readFocus('robot', new THREE.Vector3()),
            size.x / size.y,
            perspective.fov,
          )
        : null;
    controls.minDistance = robotLimits?.minimum ?? 0.2;
    controls.maxDistance = robotLimits?.maximum ?? 180;
    controls.minZoom = 0.4;
    controls.maxZoom = 18;
    controls.addEventListener('change', () => {
      if (navigating) orbitSelection();
      invalidate();
    });
    if (fittedViews.has(view)) {
      controls.target.copy(cameraTargets[view]);
      controls.update();
    } else if (getProps().subject === 'robot') {
      fit();
    } else if (view !== 'top') {
      fit();
      if (view === 'orbit') return;
      // The side inspector starts at the robot.
      const pose = getProps().state?.pose ?? getProps().world.initialPose;
      const delta = new THREE.Vector3(pose.xMeters, pose.yMeters, controls.target.z).sub(
        controls.target,
      );
      camera().position.add(delta);
      controls.target.add(delta);
      zoom(FIELD_CAMERA_NORMAL_MAGNIFICATION);
    }
  }

  function setSize(width: number, height: number): void {
    const wasVisible = visible;
    visible = width > 0 && height > 0;
    if (!visible) {
      clearPlacementPreview();
      gestures.cancel();
      suspendRobotControls();
      if (controls) controls.enabled = false;
      if (frame) window.cancelAnimationFrame(frame);
      frame = 0;
      setScale(null);
      return;
    }
    if (size.x !== width || size.y !== height) {
      handles?.layer.cancel();
      gestures.cancel();
      size.set(width, height);
      if (controls && getProps().studioAssembly)
        controls.rotateSpeed = Math.min(0.62, Math.max(0.12, height / 1050));
      renderer.setSize(width, height, false);
      projection();
      if (
        getProps().subject === 'field' &&
        getProps().autoFrameField &&
        getProps().studioAssembly &&
        fittedViews.has('orbit')
      ) {
        // Preserve the operator's orbit, pan and relative zoom across panel and orientation changes.
        const target = selectedView === 'orbit' && controls ? controls.target : cameraTargets.orbit;
        const overview = studioFieldOverview(getProps().world.field, width / height);
        const nextFit = overview.position.distanceTo(overview.target);
        perspective.position
          .sub(target)
          .multiplyScalar(nextFit / orbitFitDistance)
          .add(target);
        orbitFitDistance = nextFit;
        perspective.updateMatrixWorld(true);
      }
      if (selectedView && !fittedViews.has(selectedView)) fit();
    }
    if (!wasVisible) update();
    invalidate();
  }

  function clearPlacementPreview(): void {
    if (getProps().subject !== 'field') return;
    drawing?.setPlacementPreview(null);
    canvas.dataset.placementPreview = 'null';
  }

  function update(): void {
    gestures.sync();
    const {
      world,
      roundRobot = false,
      studioAssembly,
      state,
      distance,
      showGrid,
      selection,
      active,
      view,
    } = getProps();
    if (orbit && (orbit.key !== selection || source !== world || getProps().robotCamera))
      interrupt();
    if (!active || !visible || disposed || contextLost || renderFailed) {
      interrupt();
      clearPlacementPreview();
      gestures.cancel();
      suspendRobotControls();
      if (controls) controls.enabled = false;
      if (frame) window.cancelAnimationFrame(frame);
      frame = 0;
      playback.push(undefined, performance.now(), false);
      if (!disposed) setScale(null);
      return;
    }
    if (controls)
      controls.enabled =
        !getProps().robotCamera && (view !== 'top' || getProps().subject === 'robot');
    const nextKey =
      sourceAssembly === studioAssembly
        ? sourceKey
        : studioAssembly
          ? studioFieldKey(studioAssembly)
          : undefined;
    if (
      sourceRoundRobot !== roundRobot ||
      sourceKey !== nextKey ||
      (source !== world &&
        (getProps().subject !== 'robot' ||
          source?.robot !== world.robot ||
          source?.rearLines !== world.rearLines ||
          source?.rangeMounts !== world.rangeMounts))
    ) {
      const resize =
        !source ||
        source.field.widthMeters !== world.field.widthMeters ||
        source.field.heightMeters !== world.field.heightMeters;
      playback.push(undefined, performance.now(), false);
      suspendRobotControls();
      drawing?.dispose();
      let framedModel = false;
      drawing =
        getProps().subject === 'robot'
          ? createRobotSpatialScene(
              world,
              () => {
                if (
                  !framedModel &&
                  studioAssembly &&
                  selectedView &&
                  drawing?.scene.getObjectByName('robot')?.userData.studioCad === 'ready'
                ) {
                  framedModel = true;
                  fittedViews.clear();
                  switchView(selectedView);
                }
                invalidate();
              },
              roundRobot,
              studioAssembly,
            )
          : createFieldSpatialScene(world, invalidate, roundRobot, studioAssembly);
      source = world;
      sourceRoundRobot = roundRobot;
      sourceKey = nextKey;
      if (resize || getProps().subject === 'robot') {
        fittedViews.clear();
        projection();
        fit();
      }
    }
    if (studioAssembly && studioAssembly !== sourceAssembly) drawing?.poseAssembly(studioAssembly);
    sourceAssembly = studioAssembly;
    if (selectedView !== view || !controls) switchView(view);
    if (controls && view === 'orbit')
      controls.touches.TWO = getProps().edit?.ink
        ? THREE.TOUCH.DOLLY_ROTATE
        : THREE.TOUCH.DOLLY_PAN;
    if (view === 'top') projection();
    const live = getProps();
    playback.push(
      state,
      performance.now(),
      live.playing &&
        live.subject === 'field' &&
        !studioAssembly?.selected.startsWith('arm-') &&
        !preview &&
        !live.topMove,
    );
    if (!playback.pending())
      drawing?.applySnapshot(
        state,
        distance,
        showGrid,
        selection,
        view === 'top' ? getProps().topMove : (preview ?? getProps().topMove),
        getProps().guides,
      );
    if (resizeDraft && resizeDraft.key === selection) drawing?.previewResize(resizeDraft);
    drawing?.setStroke(view === 'top' || view === 'orbit' ? getProps().stroke : null);
    if (getProps().subject === 'field')
      drawing?.setPlacementPreview(
        view === 'orbit' || view === 'top' ? getProps().placementPreview : null,
      );
    invalidate();
  }

  function zoom(factor: number): void {
    gestures.cancel();
    if (
      !controls ||
      !interactive() ||
      (selectedView === 'top' && getProps().subject === 'field') ||
      !Number.isFinite(factor) ||
      factor <= 0
    )
      return;
    if (getProps().subject === 'robot' && camera() instanceof THREE.OrthographicCamera) {
      const ortho = camera() as THREE.OrthographicCamera;
      ortho.zoom = THREE.MathUtils.clamp(ortho.zoom * factor, controls.minZoom, controls.maxZoom);
      ortho.updateProjectionMatrix();
    } else if (selectedView === 'side') {
      side.zoom = THREE.MathUtils.clamp(side.zoom * factor, controls.minZoom, controls.maxZoom);
      side.updateProjectionMatrix();
    } else {
      viewOffset.copy(perspective.position).sub(controls.target);
      const distance = THREE.MathUtils.clamp(
        viewOffset.length() / factor,
        controls.minDistance,
        controls.maxDistance,
      );
      perspective.position.copy(controls.target).add(viewOffset.setLength(distance));
    }
    controls.update();
    orbitSelection();
    invalidate();
  }

  function nudge(horizontal: number, vertical: number): void {
    gestures.cancel();
    if (!controls || !interactive() || (selectedView === 'top' && getProps().subject === 'field'))
      return;
    if (getProps().subject === 'robot' && selectedView !== 'orbit') {
      const ortho = camera() as THREE.OrthographicCamera;
      viewOffset
        .set(horizontal, vertical, 0)
        .applyQuaternion(ortho.quaternion)
        .multiplyScalar((ortho.right - ortho.left) / ortho.zoom / 12);
      ortho.position.add(viewOffset);
      controls.target.add(viewOffset);
      controls.update();
      invalidate();
      return;
    }
    if (selectedView === 'side') {
      const distance = (side.right - side.left) / side.zoom / 12;
      side.position.x += horizontal * distance;
      side.position.z += vertical * distance;
      controls.target.x += horizontal * distance;
      controls.target.z += vertical * distance;
    } else {
      // Three's spherical angles are Y-up. Swap the Y/Z components for the canonical Z-up field.
      viewOffset.copy(perspective.position).sub(controls.target);
      angles.setFromCartesianCoords(viewOffset.x, viewOffset.z, -viewOffset.y);
      angles.theta += horizontal * 0.16;
      angles.phi = THREE.MathUtils.clamp(
        angles.phi - vertical * 0.16,
        controls.minPolarAngle,
        controls.maxPolarAngle,
      );
      viewOffset.setFromSpherical(angles);
      perspective.position
        .copy(controls.target)
        .add(new THREE.Vector3(viewOffset.x, -viewOffset.z, viewOffset.y));
    }
    controls.update();
    orbitSelection();
    invalidate();
  }

  function focus(requested?: RoboticsObjectKey): void {
    gestures.cancel();
    if (getProps().subject === 'robot') {
      fit();
      return;
    }
    // The toolbar can focus the free camera in the very event that exits
    // tracking. Pointer gestures stay blocked until React has changed the mode.
    if (!controls || !drawing || !available() || selectedView === 'top') return;
    const key = requested ?? getProps().selection ?? 'robot';
    viewOffset.copy(camera().position).sub(controls.target);
    const target = new THREE.Vector3();
    const span = Math.max(0.65, drawing.readFocus(key, target) * 1.45);
    if (selectedView === 'side') controls.target.copy(target);
    if (selectedView === 'side') {
      side.position.copy(controls.target).add(viewOffset);
      side.zoom = THREE.MathUtils.clamp(
        Math.min(side.right - side.left, side.top - side.bottom) / span,
        controls.minZoom,
        controls.maxZoom,
      );
      side.updateProjectionMatrix();
    } else {
      const aspect = size.x / size.y;
      const distance =
        span / (2 * Math.tan(THREE.MathUtils.degToRad(perspective.fov / 2)) * Math.min(1, aspect));
      if (getProps().studioAssembly) {
        if (viewOffset.clone().normalize().z > 0.98) viewOffset.set(0.6, -1, 0.68);
        glide(target, target.clone().add(viewOffset.setLength(distance)));
        return;
      }
      controls.target.copy(target);
      perspective.position.copy(controls.target).add(viewOffset.setLength(distance));
    }
    controls.update();
    invalidate();
  }

  function available(): boolean {
    return !disposed && !renderFailed && !contextLost && visible && getProps().active;
  }
  function interactive(): boolean {
    return available() && !getProps().robotCamera;
  }
  function fail(): void {
    // Invalidate ownership before publishing fallback. A late release can never commit
    // an invisible draft, even before React processes the unavailable state.
    interrupt();
    handles?.layer.cancel();
    renderFailed = true;
    suspendRobotControls();
    canvas.dataset.rendered = 'false';
    press = null;
    gestures.cancel();
    preview = null;
    canvas.dataset.editPreview = 'null';
    clearPlacementPreview();
    if (controls) controls.enabled = false;
    setScale(null);
    getProps().onReady?.(false);
    setUnavailable(true);
  }
  // A click is only a selection, including the click after a drag.
  function pickObject(key: RoboticsObjectKey) {
    getProps().onSelect?.(key);
  }
  function hit(x: number, y: number) {
    if (!interactive() || !drawing) return undefined;
    const area = canvas.getBoundingClientRect();
    if (area.width <= 0 || area.height <= 0) return undefined;
    point.set(((x - area.left) / area.width) * 2 - 1, 1 - ((y - area.top) / area.height) * 2);
    drawing.scene.updateMatrixWorld(true);
    camera().updateMatrixWorld(true);
    return drawing.pickHit(point, camera());
  }
  function lessonPointer(e: PointerEvent) {
    const { world, subject, active } = getProps();
    if (!active || subject !== 'field') return;
    const point =
      e.type === 'pointerleave' || e.type === 'pointercancel'
        ? null
        : spatialEditPoint(camera(), canvas.getBoundingClientRect(), e.clientX, e.clientY, 0);
    const { widthMeters, heightMeters } = world.field;
    const detail =
      point &&
      point.xMeters >= 0 &&
      point.xMeters <= widthMeters &&
      point.yMeters >= 0 &&
      point.yMeters <= heightMeters
        ? {
            x: (point.xMeters - widthMeters / 2) * 100,
            y: (point.yMeters - heightMeters / 2) * 100,
          }
        : null;
    window.dispatchEvent(new CustomEvent('studio-field-pointer', { detail }));
  }
  const pointerEvents = ['pointerdown', 'pointermove', 'pointerleave', 'pointercancel'] as const;
  for (const type of pointerEvents) canvas.addEventListener(type, lessonPointer);
  const gestures = bindSpatialFieldGestures(canvas, {
    current: () => ({
      world: getProps().world,
      enabled: interactive() && getProps().subject === 'field' && getProps().view === 'orbit',
      edit: getProps().edit,
      controls,
    }),
    hit,
    project: (x, y, z) => spatialEditPoint(camera(), canvas.getBoundingClientRect(), x, y, z),
    inkAt: (x, y, clamp) => {
      const { field } = getProps().world;
      return inkPoint(
        field,
        spatialEditPoint(camera(), canvas.getBoundingClientRect(), x, y, 0, field.obstacles),
        clamp,
        getProps().edit?.ink?.radius ?? 0,
      );
    },
    preview: (next) => {
      preview = next;
      update();
    },
    select: pickObject,
    resetControls: () => {
      if (selectedView && !disposed) switchView(selectedView);
    },
  });
  function pointerDown(event: PointerEvent): void {
    if (
      available() &&
      getProps().robotCamera === 'follow' &&
      event.isPrimary &&
      (event.button === 2 || event.button === 0)
    ) {
      press = null;
      ridePointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
      canvas.setPointerCapture(event.pointerId);
      return;
    }
    // Capture runs after the edit recognizer and before OrbitControls.
    panning =
      event.button === 1 || event.shiftKey || event.ctrlKey || event.metaKey || !event.isPrimary;
    if (panning || gestures.owns() || event.button === 0) interrupt();
    if (getProps().subject === 'robot' && interactive()) cameraPointers.add(event.pointerId);
    if (
      !interactive() ||
      gestures.owns() ||
      getProps().edit?.ink ||
      !event.isPrimary ||
      event.button !== 0
    ) {
      press = null;
      return;
    }
    press = {
      x: event.clientX,
      y: event.clientY,
      pointerId: event.pointerId,
      placement: !!getProps().edit?.place,
      world: getProps().world,
    };
  }
  function pointerTravel(event: PointerEvent) {
    if (ridePointer?.id === event.pointerId && getProps().robotCamera === 'follow') {
      ride.orbit(event.clientX - ridePointer.x, event.clientY - ridePointer.y);
      ridePointer.x = event.clientX;
      ridePointer.y = event.clientY;
      invalidate();
      return;
    }
    if (
      press?.pointerId === event.pointerId &&
      Math.hypot(event.clientX - press.x, event.clientY - press.y) > 5
    )
      press = null;
  }
  function pointerUp(event: PointerEvent): void {
    if (ridePointer?.id === event.pointerId) ridePointer = undefined;
    panning = false;
    cameraPointers.delete(event.pointerId);
    const start = press;
    press = null;
    if (
      !start ||
      start.pointerId !== event.pointerId ||
      Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5
    )
      return;
    if (start.world !== getProps().world || !interactive()) return;
    if (start.placement) {
      const point = spatialEditPoint(
        camera(),
        canvas.getBoundingClientRect(),
        event.clientX,
        event.clientY,
        0,
      );
      if (point) getProps().edit?.place?.(point);
      return;
    }
    const picked = hit(event.clientX, event.clientY);
    if (picked) pickObject(picked.key);
    else getProps().edit?.deselect?.();
  }
  function pointerCancel(event: PointerEvent): void {
    if (ridePointer?.id === event.pointerId) ridePointer = undefined;
    panning = false;
    cameraPointers.delete(event.pointerId);
    press = null;
  }

  let recoveryTimer: number | undefined;
  function loseContext(event: Event): void {
    event.preventDefault();
    gestures.cancel();
    suspendRobotControls();
    interrupt();
    handles?.layer.cancel();
    contextLost = true;
    window.clearTimeout(recoveryTimer);
    if (!(renderer instanceof StudioCpuRenderer) && getProps().studioAssembly) {
      recoveryTimer = window.setTimeout(() => {
        if (!disposed && contextLost) recover();
      }, 1200);
    }
    clearPlacementPreview();
    canvas.dataset.rendered = 'false';
    setScale(null);
    getProps().onReady?.(false);
    setUnavailable(true);
  }

  function restoreContext(): void {
    window.clearTimeout(recoveryTimer);
    contextLost = false;
    renderFailed = false;
    if (controls)
      controls.enabled =
        !getProps().robotCamera && (selectedView !== 'top' || getProps().subject === 'robot');
    setUnavailable(false);
    update();
  }

  canvas.addEventListener('wheel', rideZoom, { passive: false });
  canvas.addEventListener('contextmenu', suppressRideMenu);
  canvas.addEventListener('pointerdown', pointerDown, true);
  canvas.addEventListener('pointermove', pointerTravel, true);
  canvas.addEventListener('pointerup', pointerUp);
  canvas.addEventListener('pointercancel', pointerCancel);
  canvas.addEventListener('webglcontextlost', loseContext);
  canvas.addEventListener('webglcontextrestored', restoreContext);
  const resize = new ResizeObserver(([entry]) => {
    if (entry) setSize(entry.contentRect.width, entry.contentRect.height);
  });
  resize.observe(canvas);

  function dispose(): void {
    handles?.layer.cancel();
    handles = null;
    interrupt();
    disposed = true;
    window.clearTimeout(recoveryTimer);
    for (const type of pointerEvents) canvas.removeEventListener(type, lessonPointer);
    gestures.dispose();
    if (frame) window.cancelAnimationFrame(frame);
    resize.disconnect();
    canvas.removeEventListener('wheel', rideZoom);
    canvas.removeEventListener('contextmenu', suppressRideMenu);
    canvas.removeEventListener('pointerdown', pointerDown, true);
    canvas.removeEventListener('pointermove', pointerTravel, true);
    canvas.removeEventListener('pointerup', pointerUp);
    canvas.removeEventListener('pointercancel', pointerCancel);
    canvas.removeEventListener('webglcontextlost', loseContext);
    canvas.removeEventListener('webglcontextrestored', restoreContext);
    controls?.dispose();
    releaseCameraPointers();
    drawing?.dispose();
    renderer.dispose();
    // StrictMode can immediately reuse the same connected canvas.
    queueMicrotask(() => {
      if (!canvas.isConnected && !(renderer instanceof StudioCpuRenderer))
        renderer.forceContextLoss();
    });
  }

  return {
    update,
    attachHandles,
    retryAssembly() {
      if (!getProps().studioAssembly || disposed) return;
      sourceKey = undefined;
      sourceAssembly = undefined;
      update();
    },
    fail,
    fit: () => {
      gestures.cancel();
      fit();
    },
    focus,
    tilt(origin: FieldCamera, dx: number, dy: number) {
      if (!available() || getProps().subject !== 'field' || !controls || !size.y) return;
      interrupt();
      if (selectedView !== 'orbit') switchView('orbit');
      const angle = Math.min(1.52, Math.abs(dy) * 0.0045 + 0.001),
        azimuth = -dx * 0.0045;
      const length = THREE.MathUtils.clamp(
        size.y /
          (2 * origin.pixelsPerMeter * Math.tan(THREE.MathUtils.degToRad(perspective.fov / 2))),
        0.2,
        180,
      );
      controls.target.set(origin.xMeters, origin.yMeters, 0);
      // Keep the top view continuous on the first pixel, then pivot around the selected part.
      const key = getProps().selection;
      if (key && drawing) {
        const pivot = new THREE.Vector3();
        drawing.readFocus(key, pivot);
        const t = Math.min(1, Math.hypot(dx, dy) / Math.min(180, Math.max(60, size.y * 0.26)));
        if (pivot.toArray().every(Number.isFinite))
          controls.target.lerp(pivot, t * t * (3 - 2 * t));
      }
      perspective.position
        .set(
          Math.sin(angle) * Math.sin(azimuth),
          -Math.sin(angle) * Math.cos(azimuth),
          Math.cos(angle),
        )
        .multiplyScalar(length)
        .add(controls.target);
      controls.update();
      invalidate();
    },
    zoom,
    projectGround: (clientX: number, clientY: number) => {
      const { view, subject } = getProps();
      if (
        !interactive() ||
        !drawing ||
        view !== 'orbit' ||
        selectedView !== view ||
        subject !== 'field'
      )
        return null;
      return spatialEditPoint(camera(), canvas.getBoundingClientRect(), clientX, clientY, 0);
    },
    nudge,
    dispose,
  };
}

export default function RobotFieldSpatialView({
  world,
  roundRobot = false,
  robotCamera,
  studioAssembly,
  autoFrameField = false,
  preview = false,
  subject = 'field',
  state,
  distance,
  selection = null,
  view,
  showGrid = true,
  guides,
  active = true,
  playing = false,
  displayRange,
  onSelect,
  edit,
  placementPreview = null,
  stroke = null,
  topMove = null,
  topProjection,
  onReady,
  onControls,
  onZoom,
}: SpatialViewProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const props = useRef<SceneProps>({
    playing,
    displayRange,
    world,
    roundRobot,
    robotCamera,
    studioAssembly,
    autoFrameField,
    preview,
    subject,
    state,
    distance,
    selection,
    showGrid,
    guides,
    view,
    active,
    onSelect,
    edit,
    placementPreview,
    stroke,
    topMove,
    topProjection,
    onReady,
    onZoom,
  });
  props.current = {
    playing,
    displayRange,
    world,
    roundRobot,
    robotCamera,
    studioAssembly,
    autoFrameField,
    preview,
    subject,
    state,
    distance,
    selection,
    showGrid,
    guides,
    view,
    active,
    onSelect,
    edit,
    placementPreview,
    stroke,
    topMove,
    topProjection,
    onReady,
    onZoom,
  };
  const viewport = useRef<ReturnType<typeof createViewport> | null>(null);
  const [software, setSoftware] = useState(false);
  const [engine, setEngine] = useState('webgl');
  const [unavailable, setUnavailable] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [assemblyStatus, setAssemblyStatus] = useState<AssemblyStatus>('loading');
  const [scale, setScale] = useState<SideMetricScale | null>(null);
  useEffect(() => {
    const element = canvas.current;
    // A pending lazy module may finish after its tab was hidden. Allocate only
    // on an active visit; retain the initialized viewport until real unmount.
    if (!element || !active || viewport.current) return;
    try {
      viewport.current = createViewport(
        element,
        software,
        () => setSoftware(true),
        () => props.current,
        setUnavailable,
        setAssemblyStatus,
        (next) => {
          setScale((previous) => {
            if (!previous || !next) return previous === next ? previous : next;
            return previous.meters === next.meters &&
              previous.cssPixels === next.cssPixels &&
              previous.projection.every((value, index) => value === next.projection[index])
              ? previous
              : next;
          });
        },
      );
      setEngine(element.dataset.studioRenderer ?? 'webgl');
      setUnavailable(false);
      onControls?.(viewport.current);
    } catch {
      onReady?.(false);
      setUnavailable(true);
      if (!software && element.dataset.studioRenderer === 'webgl') setSoftware(true);
    }
  }, [active, attempt, software]);

  useEffect(
    () => () => {
      onControls?.(null);
      onReady?.(false);
      viewport.current?.dispose();
      viewport.current = null;
    },
    [attempt, software],
  );

  // Publish the committed pose before the next animation frame. A passive
  // effect could otherwise draw the pre-drag scene for a frame on release.
  useLayoutEffect(() => {
    try {
      viewport.current?.update();
    } catch {
      viewport.current?.fail();
    }
  }, [
    world,
    roundRobot,
    robotCamera,
    studioAssembly,
    autoFrameField,
    attempt,
    software,
    state,
    distance,
    selection,
    showGrid,
    guides,
    view,
    active,
    playing,
    displayRange,
    Boolean(edit),
    edit?.ink?.mode,
    placementPreview,
    stroke,
    topMove,
    topProjection,
    subject,
  ]);

  function keyDown(event: KeyboardEvent<HTMLCanvasElement>): void {
    switch (event.key) {
      case 'Home':
        if (event.shiftKey) viewport.current?.focus();
        else viewport.current?.fit();
        break;
      case '-':
        viewport.current?.zoom(1 / 1.25);
        break;
      case '+':
      case '=':
        viewport.current?.zoom(1.25);
        break;
      case 'ArrowLeft':
        viewport.current?.nudge(-1, 0);
        break;
      case 'ArrowRight':
        viewport.current?.nudge(1, 0);
        break;
      case 'ArrowUp':
        viewport.current?.nudge(0, 1);
        break;
      case 'ArrowDown':
        viewport.current?.nudge(0, -1);
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  const pose = state?.pose ?? world.initialPose;
  return (
    <div
      className="robotics-field-spatial"
      data-testid={
        preview
          ? 'robotics-field-preview-3d'
          : subject === 'robot'
            ? 'robotics-assembly-spatial'
            : 'robotics-field-spatial'
      }
      data-renderer={unavailable ? 'fallback' : engine}
      data-field-view={view}
      data-coordinate-frame={subject === 'robot' ? 'construction-local' : 'world'}
      data-microseconds={subject === 'field' ? (state?.atMicroseconds ?? 0) : undefined}
      data-physics-microseconds={
        subject === 'field' ? (state?.physicsAtMicroseconds ?? 0) : undefined
      }
      data-x-meters={subject === 'field' ? pose.xMeters : undefined}
      data-y-meters={subject === 'field' ? pose.yMeters : undefined}
      data-heading-radians={subject === 'field' ? pose.headingRadians : undefined}
    >
      <canvas
        key={String(software) + '-' + attempt}
        ref={canvas}
        tabIndex={unavailable || !active || (view === 'top' && subject === 'field') ? -1 : 0}
        onKeyDown={keyDown}
        aria-hidden={unavailable || (view === 'top' && subject === 'field')}
        aria-label={
          subject === 'robot'
            ? 'Конструкция робота, объёмный просмотр'
            : view === 'side'
              ? 'Поле робота, вид сбоку'
              : 'Поле робота, объёмный вид'
        }
      />
      {subject === 'field' &&
      (view !== 'orbit' || (studioAssembly && !robotCamera)) &&
      active &&
      !unavailable &&
      scale ? (
        <div
          className="robotics-side-scale"
          data-testid={
            view === 'orbit'
              ? 'robotics-orbit-scale'
              : view === 'side'
                ? 'robotics-side-scale'
                : 'robotics-top-scale'
          }
          data-meters={scale.meters}
          data-projection={JSON.stringify(scale.projection)}
          role="img"
          aria-label={
            (view === 'orbit'
              ? 'Масштаб в центре поля: '
              : view === 'side'
                ? 'Масштаб бокового вида: '
                : 'Масштаб вида сверху: ') + scale.label
          }
        >
          <span
            className="robotics-side-scale-bar"
            data-testid="robotics-side-scale-bar"
            style={{ inlineSize: scale.cssPixels }}
            aria-hidden="true"
          />
          <span aria-hidden="true">{scale.label}</span>
        </div>
      ) : null}
      {active && unavailable && (studioAssembly || (subject === 'field' && view !== 'top')) ? (
        <div className="robotics-spatial-notice" role="status" style={{ pointerEvents: 'auto' }}>
          {studioAssembly
            ? 'Объёмный вид недоступен.'
            : 'Объёмный вид недоступен. Выберите «Сверху» для работы с полем.'}{' '}
          <button
            type="button"
            onClick={() => {
              setSoftware(false);
              setAttempt((value) => value + 1);
            }}
          >
            Повторить
          </button>
        </div>
      ) : active && studioAssembly && !preview && assemblyStatus !== 'ready' ? (
        <div
          className="robotics-spatial-notice"
          role="status"
          style={{ pointerEvents: assemblyStatus === 'loading' ? 'none' : 'auto' }}
        >
          {assemblyStatus === 'loading' ? (
            'Загружаем модель робота…'
          ) : (
            <>
              Модель робота не загрузилась.{' '}
              <button type="button" onClick={() => viewport.current?.retryAssembly()}>
                Повторить загрузку
              </button>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
