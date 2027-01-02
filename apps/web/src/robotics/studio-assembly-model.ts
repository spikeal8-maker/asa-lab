import { rangeHardware } from './studio-sensors';
import type { StudioRangeMount } from '@asa-lab/robotics/world-document';
import { metricScale, type SideMetricScale } from './studio-metric';
import { poseWarehouseLift } from './studio-warehouse-lift';
import { kitBalance } from './studio-dynamics';
import { fitRover } from './studio-field-assembly';
import { bindWheelPivots, mountAxles, platformSettings, driveLayout } from './studio-axles';
import {
  studioRenderer,
  StudioCpuRenderer,
  contextLost,
  type StudioRenderer,
} from './studio-3d-renderer';
import { EV3_PARK_ANGLE } from './studio-ev3-preview';
import * as THREE from 'three';
import type { RoboticsWorldDocument, RoboticsWorldState } from './world';
import type { StudioAssemblyDocument } from '@asa-lab/robotics/document';
import {
  bakeStudioRover,
  outlineStudioPart,
  addInk as addArmContours,
  createStudioRover,
  createStudioPart,
  type StudioRoverSettings,
} from './studio-rover';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import {
  createManipulatorConfig,
  createManipulatorModel,
  type ArmConfig,
  type ArmPresetId,
} from './studio-arm-model.js';
import { mountPreview, type ProjectMount } from './studio-mount-preview';
import type { FittingMount } from './studio-fitting-mounts';
import type { Fitting } from './studio-fittings';
import { disposeStudioModel as disposeObject } from './studio-model-resources';
import userUrl from './assets/studio-tt.glb?url';
import roundUrl from './assets/studio-round.glb?url';
import {
  acquireStudioEv3,
  ev3WheelNames as wheelNames,
  poseStudioEv3Lift,
} from './studio-ev3-model';
import markings from './assets/studio-inspector-markings.json';

export type StudioAssemblyId = StudioAssemblyDocument['selected'];
export type StudioAssemblyView = 'perspective' | 'top' | 'front' | 'side';
export type StudioPartView = 'perspective' | 'top' | 'bottom';
type RoverPresetId = Exclude<StudioAssemblyId, ArmPresetId>;
const roverUrls = { user: userUrl, round: roundUrl };
const wheelAxis = new THREE.Vector3(0, 1, 0);
const workspaceColor = '#f0f3f7';
const maxCanvasPixels = 1_600_000;
const roverOrientation = new THREE.Quaternion().setFromRotationMatrix(
  new THREE.Matrix4().set(0, -1, 0, 0, 0, 0, 1, 0, -1, 0, 0, 0, 0, 0, 0, 1),
);
// EV3 has a shared model loader, independent of the two single-file rover URLs.
export const isArm = (id: StudioAssemblyId): id is ArmPresetId =>
  id === 'arm-articulated' || id === 'arm-articulated-long' || id === 'arm-parallel';

function litScene() {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(workspaceColor);
  scene.add(new THREE.HemisphereLight('#ffffff', '#8c98ad', 1.9));
  const sun = new THREE.DirectionalLight('#fffaf3', 2.7);
  const fill = new THREE.DirectionalLight('#d4e0f3', 0.75);
  sun.position.set(0.6, 1.4, 0.7);
  fill.position.set(-3, 2, -3);
  scene.add(sun, fill);
  return { scene, sun };
}

function configureRenderer(renderer: StudioRenderer) {
  if (renderer instanceof StudioCpuRenderer) return;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
}

function addRoverMarkings(model: THREE.Group, id: Exclude<RoverPresetId, 'ev3'>) {
  const decals = markings[id].markings;
  const width = Math.max(...decals.map((decal) => decal.width));
  const height = decals.reduce((total, decal) => total + decal.height, 0);
  const pixels = new Uint8Array(width * height * 4);
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let startRow = 0;
  for (const decal of decals) {
    const mask = atob(decal.mask);
    for (let y = 0; y < decal.height; y++) {
      for (let x = 0; x < decal.width; x++) {
        const sourceY = decal.flipY ? decal.height - 1 - y : y;
        const offset = ((startRow + y) * width + x) * 4;
        const bit = sourceY * decal.width + x;
        const covered = mask.charCodeAt(bit >> 3) & (1 << (bit % 8));
        pixels.set(decal.rgb, offset);
        pixels[offset + 3] = covered ? 255 : 0;
      }
    }
    const vertexOffset = positions.length / 3;
    for (const index of decal.index) indices.push(vertexOffset + index);
    positions.push(...decal.position);
    for (let i = 0; i < decal.uv.length; i += 2)
      uvs.push(
        (decal.uv[i]! * decal.width) / width,
        (startRow + decal.uv[i + 1]! * decal.height) / height,
      );
    startRow += decal.height;
  }
  const atlas = new THREE.DataTexture(pixels, width, height, THREE.RGBAFormat);
  atlas.colorSpace = THREE.SRGBColorSpace;
  atlas.magFilter = THREE.LinearFilter;
  atlas.minFilter = THREE.LinearMipmapLinearFilter;
  atlas.generateMipmaps = true;
  atlas.needsUpdate = true;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  const material = new THREE.MeshBasicMaterial({
    map: atlas,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    forceSinglePass: true,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(geometry, material);
  // Decal coordinates are Studio Y-up, while the rover GLBs are Lab Z-up.
  mesh.quaternion.copy(roverOrientation).invert();
  mesh.userData.printedLabel = true;
  mesh.renderOrder = 5;
  model.add(mesh);
}

function createFloor() {
  const group = new THREE.Group();
  // Blend the workspace into the scene background before the opaque model.
  // Writing depth here would hide an arm's tool below the fixed base plane.
  const backdrop = {
    blending: THREE.CustomBlending,
    blendSrc: THREE.SrcAlphaFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor,
    depthWrite: false,
  } satisfies THREE.MaterialParameters;
  const grid = new THREE.GridHelper(2.4, 48, '#d9dee7', '#e2e6ec');
  grid.position.y = 0.0004;
  grid.material.setValues({ ...backdrop, opacity: 0.6 });
  grid.renderOrder = -1;
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(5, 5).rotateX(-Math.PI / 2),
    new THREE.ShadowMaterial({ ...backdrop, color: '#718297', opacity: 0.14, transparent: false }),
  );
  shadow.position.y = 0.0002;
  shadow.receiveShadow = true;
  shadow.renderOrder = -2;
  const contact = new THREE.Mesh(
    new THREE.CircleGeometry(1, 48).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({
      ...backdrop,
      color: '#718297',
      opacity: 0.06,
    }),
  );
  contact.position.y = 0.001;
  contact.visible = false;
  contact.renderOrder = -3;
  group.add(contact, shadow, grid);
  return { group, contact };
}

function placeCamera(
  camera: THREE.PerspectiveCamera,
  bounds: THREE.Box3,
  view: StudioAssemblyView | 'bottom',
  zoom: number,
  yaw = 0,
) {
  const center = bounds.getCenter(new THREE.Vector3());
  const direction =
    view === 'top'
      ? new THREE.Vector3(0, 1, 0.001)
      : view === 'bottom'
        ? new THREE.Vector3(0, -1, 0.001)
        : view === 'front'
          ? new THREE.Vector3(0, 0.12, -1)
          : view === 'side'
            ? new THREE.Vector3(1, 0, 0)
            : new THREE.Vector3(0.8, 0.62, -1);
  direction.applyAxisAngle(wheelAxis, yaw).normalize();
  const right = new THREE.Vector3().crossVectors(wheelAxis, direction).normalize();
  const up = new THREE.Vector3().crossVectors(direction, right);
  const vertical = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const horizontal = vertical * camera.aspect;
  const point = new THREE.Vector3();
  let distance = 0.025;
  for (const x of [bounds.min.x, bounds.max.x])
    for (const y of [bounds.min.y, bounds.max.y])
      for (const z of [bounds.min.z, bounds.max.z]) {
        point.set(x, y, z).sub(center);
        const extent = Math.max(
          Math.abs(point.dot(right)) / horizontal,
          Math.abs(point.dot(up)) / vertical,
        );
        distance = Math.max(distance, point.dot(direction) + (extent * 1.25) / zoom);
      }
  camera.position.copy(center).addScaledVector(direction, distance);
  camera.lookAt(center);
  camera.updateProjectionMatrix();
  return center;
}

// The inspector uses Y up and −Z forward. The EV3 model is Y up and +Z forward.
function uprightRover(id: RoverPresetId, source: THREE.Group) {
  if (id === 'ev3') return source.clone(true).rotateY(Math.PI);
  const group = new THREE.Group();
  group.quaternion.copy(roverOrientation);
  group.add(source.clone(true));
  return group;
}

export class StudioAssemblyViewport {
  private readonly lighting = litScene();
  private readonly scene = this.lighting.scene;
  private readonly floor = createFloor();
  private readonly ruler = new THREE.Group();
  private readonly camera = new THREE.PerspectiveCamera(34, 1, 0.001, 12);
  private readonly renderer: StudioRenderer;
  private readonly controls: OrbitControls;
  private readonly resizeObserver: ResizeObserver;
  private wheelObservation: RoboticsWorldState | undefined;
  private wheelTravel: [number, number] = [0, 0];
  private liftDegrees: number = EV3_PARK_ANGLE;
  private ev3Lease: ReturnType<typeof acquireStudioEv3> | undefined;
  private readonly loaders = new Map<RoverPresetId, Promise<THREE.Group>>();
  private readonly assets = new Set<THREE.Group>();
  private readonly thumbnails = new Map<StudioAssemblyId, THREE.Group>();
  private readonly thumbnailScene = litScene().scene;
  private readonly thumbnailCamera = new THREE.PerspectiveCamera(32, 1, 0.001, 12);
  private readonly thumbnailBounds = new WeakMap<THREE.Group, THREE.Box3>();
  private thumbnailRenderer: StudioRenderer | undefined;
  private current: THREE.Group | undefined;
  private arm: ReturnType<typeof createManipulatorModel> | undefined;
  private kitSupport: THREE.Group | undefined;
  private alignAxles: (() => void) | undefined;
  private undoFitting: (() => void) | undefined;
  private spinAxles: ReturnType<typeof bindWheelPivots> | undefined;
  private nativeRover: Awaited<ReturnType<typeof createStudioRover>> | undefined;
  private roverKey = '';
  private readonly savedCards = new Map<
    'user' | 'round',
    {
      key: string;
      settings: StudioRoverSettings;
      model?: THREE.Group;
      pending?: Promise<THREE.Group>;
    }
  >();
  private dragPreview: { node: THREE.Object3D; start: THREE.Vector3 } | undefined;
  private readonly componentThumbs = new Map<string, THREE.Group>();
  private armKey = '';
  private preset: StudioAssemblyId | undefined;
  private ev3Angles: readonly [number, number] = [0, 0];
  private ev3Wheels: { object: THREE.Object3D; rest: THREE.Quaternion }[] = [];
  private sequence = 0;
  private disposed = false;
  private active = true;
  private bounds = new THREE.Box3();
  private readonly center = new THREE.Vector3();
  private readonly viewOffset = new THREE.Vector2();
  private frame = 0;
  private draws = 0;
  private buildingContours = false;
  private contourTask: number | undefined;
  private cancelContours() {
    if (this.contourTask !== undefined) window.clearTimeout(this.contourTask);
    this.contourTask = undefined;
  }
  // Build topology between frames. A full shadowed render for each small part
  // costs much more than the contour work, especially on software WebGL.
  private queueContours() {
    if (this.contourTask !== undefined || !this.buildingContours || !this.active || this.disposed)
      return;
    this.contourTask = window.setTimeout(() => {
      this.contourTask = undefined;
      if (!this.nativeRover || !this.active || this.disposed || !this.buildingContours) return;
      const { done, total } = this.nativeRover.addContours(6);
      this.canvas.dataset.contours = done + '/' + total;
      this.buildingContours = done < total;
      if (this.buildingContours) this.queueContours();
      else this.render();
    }, 0);
  }
  private fitted = true;
  private changingCamera = false;
  private view: StudioAssemblyView = 'perspective';

  private sensors: THREE.Group | undefined;
  private cssWidth = 0;
  private cssHeight = 0;
  private displayKey = '';

  constructor(
    private readonly canvas: HTMLCanvasElement,
    software = false,
    private readonly onFailure?: () => void,
    private readonly onScale?: (scale: SideMetricScale | null) => void,
  ) {
    this.renderer = studioRenderer(canvas, { software, lowPower: true });
    configureRenderer(this.renderer);
    if (!(this.renderer instanceof StudioCpuRenderer)) {
      this.renderer.shadowMap.enabled = true;
      // Orbiting the camera reuses the map. Only assembly geometry dirties it.
      this.renderer.shadowMap.autoUpdate = false;
      this.renderer.shadowMap.type = THREE.PCFShadowMap;
    }
    const { sun } = this.lighting;
    sun.castShadow = true;
    const resolution = window.matchMedia('(pointer: coarse)').matches ? 512 : 1024;
    sun.shadow.mapSize.set(resolution, resolution);
    sun.shadow.camera.near = 0.5;
    sun.shadow.camera.far = 15;
    Object.assign(sun.shadow.camera, { left: -0.5, right: 0.5, top: 0.5, bottom: -0.5 });
    sun.shadow.camera.updateProjectionMatrix();
    sun.shadow.bias = -0.0003;
    sun.shadow.normalBias = 0.001;
    sun.shadow.radius = 4;
    this.scene.add(this.floor.group, this.ruler);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
    this.controls.rotateSpeed = 0.65;
    this.controls.zoomSpeed = 0.7;
    this.controls.maxPolarAngle = Math.PI - 0.02;
    this.controls.minDistance = 0.025;
    this.controls.maxDistance = 3;
    this.controls.addEventListener('change', this.cameraChanged);
    this.resizeObserver = new ResizeObserver(this.resize);
    this.resizeObserver.observe(canvas);
    this.resize();
  }

  setActive(active: boolean) {
    if (this.active === active) return;
    this.active = active;

    this.controls.enabled = active;
    if (active) {
      this.resize();
    } else {
      this.cancelContours();
      cancelAnimationFrame(this.frame);
      this.frame = 0;
    }
  }

  private guide: ReturnType<typeof mountPreview> | undefined;
  watchMounts(mounts: readonly FittingMount[], item: Fitting | undefined, project: ProjectMount) {
    this.guide?.dispose();
    const guide = mountPreview(mounts, item, project);
    this.guide = guide;
    this.render();
    return () => {
      if (this.guide !== guide) return;
      guide.dispose();
      this.guide = undefined;
      this.render();
    };
  }

  private render = () => {
    if (this.disposed || !this.active || this.frame) return;
    this.frame = requestAnimationFrame(this.drawFrame);
  };

  private drawFrame = () => {
    this.frame = 0;
    if (this.disposed || contextLost(this.renderer)) return;
    this.floor.group.visible = this.camera.position.y > this.floor.group.position.y + 0.002;
    if (this.nativeRover && this.buildingContours) this.queueContours();
    this.nativeRover?.outline(this.camera);
    if (this.arm) outlineStudioPart(this.arm.group, this.camera);
    this.guide?.draw(this.nativeRover, this.camera, this.scene);
    try {
      this.renderer.render(this.scene, this.camera);
    } catch (error) {
      if (!this.onFailure) throw error;
      this.onFailure();
      return;
    }
    if (this.current && !contextLost(this.renderer)) {
      // Optional draw statistics must never gate the first usable frame.
      const stats = this.renderer instanceof THREE.WebGLRenderer && this.renderer.info?.render;
      if (stats) {
        const { triangles, lines } = stats;
        this.canvas.dataset.drawnTriangles = String(triangles);
        this.canvas.dataset.drawnLines = String(lines);
        const projected = this.center.clone().project(this.camera);
        this.canvas.dataset.projectedCenter = projected.toArray().join(',');
      }
      this.canvas.dataset.assemblyReady = 'true';
      this.canvas.dataset.renderCount = String(++this.draws);
      this.canvas.dataset.cameraDistance = String(
        this.camera.position.distanceTo(this.controls.target),
      );
      this.canvas.dataset.cameraDirection = this.camera.position
        .clone()
        .sub(this.controls.target)
        .normalize()
        .toArray()
        .join(',');
      this.canvas.dataset.building = String(this.buildingContours);
    }
    if (this.onScale && this.current) {
      // The construction camera pans with a full-size view offset. This shifts
      // the projection centre but leaves the scale at the orbit target unchanged.
      const { cssWidth: w, cssHeight: h, camera } = this;
      const y =
        camera.position.distanceTo(this.controls.target) *
        Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      const x = y * camera.aspect;
      this.onScale(
        h > 0 ? metricScale((2 * y) / (h * camera.zoom), [-x, x, y, -y, camera.zoom, w, h]) : null,
      );
    }
    this.canvas.dataset.orbit = this.camera.position
      .toArray()
      .map((v) => v.toFixed(5))
      .join(',');
  };

  private cameraChanged = () => {
    if (!this.changingCamera) {
      this.fitted = false;
      if (this.current && this.controls.target.distanceToSquared(this.center) > 1e-18) {
        // Express pan in screen space so the model stays the orbit pivot.
        const delta = this.controls.target.clone().sub(this.center);
        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
        const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion);
        const height =
          2 *
          this.camera.position.distanceTo(this.controls.target) *
          Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
        this.viewOffset.x += delta.dot(right) / height;
        this.viewOffset.y -= delta.dot(up) / height;
        this.controls.target.copy(this.center);
        this.camera.position.sub(delta);
        this.projectPan();
      }
    }
    this.render();
  };

  private projectPan() {
    const aspect = this.camera.aspect;
    this.camera.setViewOffset(aspect, 1, this.viewOffset.x, this.viewOffset.y, aspect, 1);
  }

  private resize = () => {
    const { width, height } = this.canvas.getBoundingClientRect();
    if (width < 1 || height < 1) return;
    const ratio = Math.min(
      window.devicePixelRatio || 1,
      2.5,
      Math.sqrt(maxCanvasPixels / (width * height)),
    );
    if (
      this.cssWidth === width &&
      this.cssHeight === height &&
      this.renderer.getPixelRatio() === ratio
    ) {
      this.render();
      return;
    }
    this.cssWidth = width;
    this.cssHeight = height;
    if (this.renderer.getPixelRatio() !== ratio) this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(width, height, false);
    // Three rounds its viewport and floors the backing size at fractional DPR.
    // Align them so a newly opened canvas frames the same pixels as a resized one.
    if (!(this.renderer instanceof StudioCpuRenderer))
      this.renderer.setViewport(0, 0, this.canvas.width / ratio, this.canvas.height / ratio);
    this.camera.aspect = width / height;
    this.projectPan();
    if (this.current && this.fitted) this.fit(this.view);
    else this.render();
  };

  private rover(id: RoverPresetId) {
    let pending = this.loaders.get(id);
    if (!pending) {
      pending = this.loadRover(id).catch((error: unknown) => {
        this.loaders.delete(id);
        throw error;
      });
      this.loaders.set(id, pending);
    }
    return pending;
  }

  private async loadRover(id: RoverPresetId) {
    if (id === 'ev3') {
      const lease = acquireStudioEv3();
      this.ev3Lease = lease;
      try {
        return await lease.ready;
      } catch (error) {
        lease.release();
        if (this.ev3Lease === lease) this.ev3Lease = undefined;
        throw error;
      }
    }
    const loader = new GLTFLoader();
    const { scene } = await loader.loadAsync(roverUrls[id]);
    if (this.disposed) disposeObject(scene);
    else {
      scene.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          child.castShadow = true;
          child.receiveShadow = true;
        }
      });
      addRoverMarkings(scene, id);
      this.assets.add(scene);
    }
    return scene;
  }

  private dropCurrent() {
    this.cancelContours();
    this.buildingContours = false;
    delete this.canvas.dataset.contours;
    delete this.canvas.dataset.building;
    this.clearRuler();
    delete this.canvas.dataset.supportTriangle;
    delete this.canvas.dataset.wheelRotation;
    this.setRoverDragging(false);
    if (this.sensors) {
      this.scene.remove(this.sensors);
      disposeObject(this.sensors);
      this.sensors = undefined;
    }
    if (this.current) this.scene.remove(this.current);
    if (this.arm) disposeObject(this.arm.group);
    if (this.nativeRover) disposeObject(this.nativeRover.group);
    this.nativeRover = undefined;
    this.kitSupport = undefined;
    this.alignAxles = undefined;
    this.undoFitting = undefined;
    delete this.canvas.dataset.wheelTrackMeters;
    this.spinAxles = undefined;
    delete this.canvas.dataset.axles;
    this.roverKey = '';
    this.current = undefined;
    this.displayKey = '';
    this.arm = undefined;
    this.armKey = '';
    this.ev3Wheels = [];
    this.floor.contact.visible = false;
    delete this.canvas.dataset.ev3WheelBDegrees;
    delete this.canvas.dataset.ev3WheelCDegrees;
  }

  private updateModelBounds(resetCamera: boolean) {
    if (!this.current) return;
    if (this.nativeRover) {
      this.bounds.makeEmpty();
      for (const part of this.nativeRover.parts.values()) this.bounds.expandByObject(part);
      for (const part of this.nativeRover.group.children)
        if (part.userData.axle) this.bounds.expandByObject(part);
      if (this.bounds.isEmpty())
        this.bounds.set(new THREE.Vector3(-0.06, 0, -0.06), new THREE.Vector3(0.06, 0.04, 0.06));
    } else this.bounds.setFromObject(this.current);
    if (this.sensors) this.bounds.expandByObject(this.sensors);
    this.bounds.getCenter(this.center);
    if (!(this.renderer instanceof StudioCpuRenderer)) this.renderer.shadowMap.needsUpdate = true;
    if (resetCamera) {
      // The stationary arm is authored with its base plane at its local origin.
      this.floor.group.position.y = this.arm ? this.arm.group.position.y : this.bounds.min.y;
      this.fit();
    } else {
      this.camera.position.add(this.center.clone().sub(this.controls.target));
      this.controls.target.copy(this.center);
      this.changingCamera = true;
      this.controls.update();
      this.changingCamera = false;
      this.render();
    }
  }

  private applyEv3Wheels() {
    if (this.ev3Wheels.length !== 2) return;
    for (const [index, { object, rest }] of this.ev3Wheels.entries()) {
      // The C wheel's authored pivot is mirrored, so its local Y axis is reversed.
      const radians = THREE.MathUtils.degToRad(this.ev3Angles[index]! * (index === 0 ? 1 : -1));
      object.quaternion.copy(rest);
      object.rotateOnAxis(wheelAxis, radians);
    }
    this.canvas.dataset.ev3WheelBDegrees = String(this.ev3Angles[0]);
    this.canvas.dataset.ev3WheelCDegrees = String(this.ev3Angles[1]);
  }

  observeWheels(state: RoboticsWorldState | undefined, running: boolean) {
    const previous = this.wheelObservation;
    this.wheelObservation = state;
    if (
      !state ||
      state.atMicroseconds === 0 ||
      (previous && state.atMicroseconds < previous.atMicroseconds)
    ) {
      this.wheelTravel = [0, 0];
    } else if (running && previous) {
      const seconds = (state.atMicroseconds - previous.atMicroseconds) / 1_000_000;
      this.wheelTravel[0] += THREE.MathUtils.degToRad(
        (previous.leftRpm + state.leftRpm) * 3 * seconds,
      );
      this.wheelTravel[1] += THREE.MathUtils.degToRad(
        (previous.rightRpm + state.rightRpm) * 3 * seconds,
      );
    }
    if (state?.drive)
      this.wheelTravel = [
        state.drive.left.turns * 2 * Math.PI,
        state.drive.right.turns * 2 * Math.PI,
      ];
    const module = this.nativeRover?.parts.get('warehouse-lift');
    if (module && (state?.drive?.lift || previous?.drive?.lift)) {
      poseWarehouseLift(module, state?.drive?.lift?.degrees, state?.drive?.lift?.gapMeters);
      this.render();
    }
    this.renderRoverWheels();
    if (this.preset === 'ev3' && (state?.drive?.lift || previous?.drive?.lift)) {
      const lift = state?.drive?.lift?.degrees ?? EV3_PARK_ANGLE;
      if (lift !== this.liftDegrees) this.rotateEv3Lift(lift);
    }
    if (this.preset === 'ev3' && (running || state?.drive || previous?.drive)) {
      this.rotateEv3Wheels(
        THREE.MathUtils.radToDeg(this.wheelTravel[0]),
        THREE.MathUtils.radToDeg(this.wheelTravel[1]),
      );
    }
  }

  jogRoverWheels(left?: number, right?: number) {
    if (left === undefined || right === undefined) this.wheelTravel = [0, 0];
    else {
      this.wheelTravel[0] += THREE.MathUtils.degToRad(left);
      this.wheelTravel[1] += THREE.MathUtils.degToRad(right);
    }
    this.renderRoverWheels();
  }

  private renderRoverWheels() {
    if (!this.nativeRover) return;
    const rotation = this.wheelTravel.map((angle) => angle.toFixed(5)).join(',');
    const samples = this.wheelObservation?.drive?.axles;
    if (!samples && this.canvas.dataset.wheelRotation === rotation) return;
    this.spinAxles?.(...this.wheelTravel, samples);
    this.canvas.dataset.wheelRotation = rotation;
    this.render();
  }

  rotateEv3Lift(degrees: number) {
    this.liftDegrees = degrees;
    if (this.preset !== 'ev3' || !this.current) return;
    poseStudioEv3Lift(this.current, degrees);
    this.canvas.dataset.ev3LiftDegrees = String(degrees);
    if (!(this.renderer instanceof StudioCpuRenderer)) this.renderer.shadowMap.needsUpdate = true;
    this.render();
  }

  rotateEv3Wheels(b: number, c: number) {
    if (this.ev3Angles[0] === b && this.ev3Angles[1] === c) return;
    this.ev3Angles = [b, c];
    this.applyEv3Wheels();
    if (this.ev3Wheels.length === 2) this.render();
  }

  private intersections(clientX: number, clientY: number) {
    const rect = this.canvas.getBoundingClientRect();
    if (!this.current || rect.width < 1 || rect.height < 1) return [];
    const ray = new THREE.Raycaster();
    ray.setFromCamera(
      new THREE.Vector2(
        ((clientX - rect.left) * 2) / rect.width - 1,
        1 - ((clientY - rect.top) * 2) / rect.height,
      ),
      this.camera,
    );
    const targets = this.nativeRover ? [...this.nativeRover.parts.values()] : [this.current];
    return ray.intersectObjects(targets, true).filter((hit) => hit.object instanceof THREE.Mesh);
  }

  /** Pointer positions in the native inspector's horizontal X/Z mounting plane (metres). */
  roverDragPoint(clientX: number, clientY: number, worldHeight: number): THREE.Vector3 | null {
    const rect = this.canvas.getBoundingClientRect();
    if (!this.nativeRover || rect.width < 1 || rect.height < 1 || !Number.isFinite(worldHeight))
      return null;
    const ray = new THREE.Raycaster();
    ray.setFromCamera(
      new THREE.Vector2(
        ((clientX - rect.left) * 2) / rect.width - 1,
        1 - ((clientY - rect.top) * 2) / rect.height,
      ),
      this.camera,
    );
    return ray.ray.intersectPlane(
      new THREE.Plane(new THREE.Vector3(0, 1, 0), -worldHeight),
      new THREE.Vector3(),
    );
  }

  setOrbitTool(enabled: boolean) {
    this.controls.mouseButtons.LEFT = enabled ? THREE.MOUSE.ROTATE : null;
  }

  setRoverDragging(active: boolean) {
    this.controls.enabled = !active;
    if (!active && this.dragPreview) {
      this.dragPreview.node.position.copy(this.dragPreview.start);
      this.dragPreview = undefined;
      if (!(this.renderer instanceof StudioCpuRenderer)) this.renderer.shadowMap.needsUpdate = true;
      this.render();
    }
  }

  previewRoverDrag(slot: string, dx: number, dz: number) {
    const node = this.nativeRover?.parts.get(slot);
    if (!node || this.controls.enabled || !Number.isFinite(dx) || !Number.isFinite(dz)) return;
    if (!this.dragPreview) this.dragPreview = { node, start: node.position.clone() };
    if (this.dragPreview.node !== node) return;
    const { start } = this.dragPreview;
    node.position.set(start.x + dx, start.y, start.z + dz);
    if (!(this.renderer instanceof StudioCpuRenderer)) this.renderer.shadowMap.needsUpdate = true;
    this.render();
  }

  pickSlot(clientX: number, clientY: number): string | null {
    const hit = this.intersections(clientX, clientY)[0];
    const slot: unknown = hit?.object.userData.selection?.id;
    return typeof slot === 'string' ? slot : null;
  }

  rulerSize() {
    return this.bounds.getSize(new THREE.Vector3());
  }

  clearRuler() {
    disposeObject(this.ruler);
    this.ruler.clear();
    this.render();
  }

  showRulerBounds() {
    this.clearRuler();
    if (!this.bounds.isEmpty()) this.ruler.add(new THREE.Box3Helper(this.bounds, 0x46628b));
    this.render();
  }

  showRulerPoints(a: { x: number; y: number; z: number }, b?: { x: number; y: number; z: number }) {
    this.clearRuler();
    const points = [new THREE.Vector3(a.x, a.y, a.z)];
    if (b) points.push(new THREE.Vector3(b.x, b.y, b.z));
    const geometry = new THREE.BufferGeometry().setFromPoints(points);
    const color = 0x46628b;
    const line = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color, depthTest: false }));
    const dots = new THREE.Points(
      geometry,
      new THREE.PointsMaterial({ color, size: 5, sizeAttenuation: false, depthTest: false }),
    );
    line.renderOrder = dots.renderOrder = 51;
    this.ruler.add(line, dots);
    this.render();
  }

  pickPoint(clientX: number, clientY: number): THREE.Vector3 | null {
    return this.intersections(clientX, clientY)[0]?.point ?? null;
  }

  async display(
    id: StudioAssemblyId,
    config: ArmConfig | undefined,
    roverSettings?: StudioRoverSettings,
    selectedSlot?: string,
    centerMass = false,
    ev3S2 = true,
    mounts: readonly StudioRangeMount[] = [],
    rear = 0,
    calibration?: RoboticsWorldDocument['robot'],
  ) {
    if (this.disposed) return;
    const serial = ++this.sequence;
    const displayKey = JSON.stringify([
      id,
      config,
      roverSettings,
      selectedSlot,
      centerMass,
      ev3S2,
      mounts,
      rear,
      calibration,
    ]);
    if (
      this.current &&
      this.preset === id &&
      this.displayKey === displayKey &&
      this.canvas.dataset.assemblyReady === 'true'
    ) {
      this.render();
      return;
    }
    const switching = this.preset !== id;
    const needsFit = switching || !this.current;
    this.preset = id;
    if (switching) {
      this.canvas.dataset.assemblyReady = 'false';
      this.dropCurrent();
      if (!(this.renderer instanceof StudioCpuRenderer)) this.renderer.shadowMap.needsUpdate = true;
      this.render();
    }
    if (isArm(id) && config) {
      const key = [id, config.tool, config.sensors.distance, config.sensors.color].join(':');
      if (this.armKey !== key) {
        this.dropCurrent();
        this.arm = createManipulatorModel({ manipulator: config });
        this.armKey = key;
        this.current = this.arm.group;
        addArmContours(this.arm.group);
        this.scene.add(this.current);
      } else {
        this.arm?.update({ robot: { manipulator: config } });
      }
      this.canvas.dataset.armTool = config.tool;
    } else if (id === 'user' || id === 'round') {
      const { explode = 0, servoAngle, fittings = [], ...construction } = roverSettings ?? {};
      const key = id + JSON.stringify(construction);
      if (this.roverKey !== key) {
        const next = await createStudioRover(id, platformSettings(construction), true);
        if (this.disposed || serial !== this.sequence) {
          disposeObject(next.group);
          return;
        }
        this.dropCurrent();
        this.roverKey = key;
        this.nativeRover = next;
        this.canvas.dataset.chassisRevision = String(
          Number(this.canvas.dataset.chassisRevision ?? 0) + 1,
        );
        this.buildingContours = true;
        const offsets = driveLayout(id, construction);
        this.alignAxles = mountAxles(next.group, offsets);
        const balance = kitBalance(id, construction);
        if (balance) {
          const support = new THREE.Group();
          const base = balance.outline.map((p) => new THREE.Vector3(p.x, 0.0025, p.z));
          const { x, y, z } = balance.center;
          const top = new THREE.Vector3(x, y, z);
          support.add(
            new THREE.LineLoop(
              new THREE.BufferGeometry().setFromPoints(base),
              new THREE.LineBasicMaterial({ color: 0x237c6d, depthTest: false }),
            ),
            new THREE.Line(
              new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(x, 0.0025, z), top]),
              new THREE.LineBasicMaterial({ color: 0xed9b3c, depthTest: false }),
            ),
            new THREE.Points(
              new THREE.BufferGeometry().setFromPoints([top]),
              new THREE.PointsMaterial({
                color: 0xed9b3c,
                size: 8,
                sizeAttenuation: false,
                depthTest: false,
              }),
            ),
          );
          support.children.forEach((object) => (object.renderOrder = 50));
          next.group.add(support);
          this.kitSupport = support;
        }
        this.spinAxles = bindWheelPivots(next.group);
        this.canvas.dataset.axles = String(offsets.length);
        this.current = next.group;
        this.scene.add(next.group);
      }
      if (this.sensors) {
        this.scene.remove(this.sensors);
        disposeObject(this.sensors);
        this.sensors = undefined;
      }
      if (mounts.length || rear) {
        const nominalX = id === 'round' ? 0.043 : 0.0363;
        const nominalZ = id === 'round' ? -0.0085 : -0.01410570562;
        const left = roverSettings?.placements?.motorLeft,
          right = roverSettings?.placements?.motorRight;
        const devices = rangeHardware(mounts, rear, id === 'round');
        devices.quaternion.setFromRotationMatrix(
          new THREE.Matrix4().makeBasis(
            new THREE.Vector3(0, 0, -1),
            new THREE.Vector3(-1, 0, 0),
            new THREE.Vector3(0, 1, 0),
          ),
        );
        devices.position.set(
          ((left?.x ?? -nominalX) + (right?.x ?? nominalX)) / 2,
          0,
          ((left?.z ?? nominalZ) + (right?.z ?? nominalZ)) / 2,
        );
        this.sensors = devices;
        this.scene.add(devices);
      }
      this.undoFitting?.();
      this.undoFitting = undefined;
      const changed = this.nativeRover?.updateFittings(fittings);
      if (changed && this.kitSupport) {
        const balance = kitBalance(id, roverSettings);
        if (balance) {
          const { x, y, z } = balance.center;
          for (const child of this.kitSupport.children) {
            if (child instanceof THREE.LineLoop) continue;
            if (child instanceof THREE.Points || child instanceof THREE.Line) {
              const attr = child.geometry.getAttribute('position');
              attr.setXYZ(attr.count - 1, x, y, z);
              if (attr.count > 1) attr.setXYZ(0, x, 0.0025, z);
              attr.needsUpdate = true;
              child.geometry.computeBoundingSphere();
            }
          }
        }
      }
      this.nativeRover?.update(
        explode,
        selectedSlot,
        centerMass && !this.kitSupport,
        servoAngle ?? 0,
      );
      if (this.kitSupport) this.kitSupport.visible = centerMass && explode < 0.01;
      this.canvas.dataset.supportTriangle = String(
        centerMass && explode < 0.01 && this.nativeRover?.hasSupportTriangle,
      );
      const module = this.nativeRover?.parts.get('warehouse-lift');
      if (module)
        poseWarehouseLift(
          module,
          this.wheelObservation?.drive?.lift?.degrees,
          this.wheelObservation?.drive?.lift?.gapMeters,
        );
      this.alignAxles?.();
      if (this.nativeRover) {
        const { parts, group } = this.nativeRover;
        const left = parts.get('wheelLeft')?.position;
        const right = parts.get('wheelRight')?.position;
        if (calibration && !explode) {
          this.undoFitting = fitRover(
            group,
            {
              version: 1,
              selected: id,
              arms: {},
              ...(roverSettings ? { rovers: { [id]: roverSettings } } : {}),
            },
            calibration,
            {
              x: left && right ? (left.x + right.x) / 2 : 0,
              z: left && right ? (left.z + right.z) / 2 : 0,
            },
          );
        }
        if (left && right && !explode)
          this.canvas.dataset.wheelTrackMeters = String(right.x - left.x);
        else delete this.canvas.dataset.wheelTrackMeters;
      }
      this.spinAxles?.(...this.wheelTravel, this.wheelObservation?.drive?.axles);
      delete this.canvas.dataset.armTool;
    } else if (id === 'ev3' && !this.current) {
      const template = await this.rover(id);
      if (this.disposed || serial !== this.sequence) return;
      this.current = uprightRover(id, template);
      if (id === 'ev3') {
        this.ev3Wheels = wheelNames.flatMap((name) => {
          const object = this.current?.getObjectByName(name);
          return object ? [{ object, rest: object.quaternion.clone() }] : [];
        });
        this.applyEv3Wheels();
        this.rotateEv3Lift(this.liftDegrees);
      }
      this.scene.add(this.current);
      delete this.canvas.dataset.armTool;
    }
    if (!this.current || this.disposed) return;
    if (id === 'ev3') {
      const s2 = this.current.getObjectByName('S2');
      if (s2 && s2.visible !== ev3S2) {
        s2.visible = ev3S2;
        if (!(this.renderer instanceof StudioCpuRenderer))
          this.renderer.shadowMap.needsUpdate = true;
      }
    }
    this.displayKey = displayKey;
    this.canvas.dataset.assemblyPreset = id;
    this.updateModelBounds(needsFit);
    // Complete a new or reactivated model's first frame before exposing it
    // as ready. Further orbit and animation updates remain frame-coalesced.
    if (this.canvas.dataset.assemblyReady !== 'true') {
      if (this.frame) cancelAnimationFrame(this.frame);
      this.drawFrame();
    }
  }

  fit(view = this.view) {
    this.view = view;
    this.fitted = true;
    if (!this.current) return;
    this.changingCamera = true;
    this.viewOffset.set(0, 0);
    this.camera.clearViewOffset();
    this.controls.minPolarAngle = view === 'top' ? 0 : 0.02;
    this.controls.target.copy(placeCamera(this.camera, this.bounds, view, 1));
    this.controls.update();
    this.changingCamera = false;
    this.render();
  }

  zoom(factor: number) {
    if (!this.current) return;
    const offset = this.camera.position.clone().sub(this.controls.target);
    offset.setLength(
      THREE.MathUtils.clamp(
        offset.length() / factor,
        this.controls.minDistance,
        this.controls.maxDistance,
      ),
    );
    this.camera.position.copy(this.controls.target).add(offset);
    this.controls.update();
  }

  async thumbnail(
    id: StudioAssemblyId,
    canvas: HTMLCanvasElement,
    yaw = 0,
    rovers?: StudioAssemblyDocument['rovers'],
  ) {
    if (this.disposed || !canvas.isConnected || !canvas.clientWidth || !canvas.clientHeight) return;
    if (id === 'user' || id === 'round') {
      const construction = { ...rovers?.[id] };
      delete construction.explode;
      const key = Object.keys(construction).length ? JSON.stringify(construction) : undefined;
      const previous = this.savedCards.get(id);
      if (previous?.key !== key) {
        if (previous?.model) disposeObject(previous.model);
        if (key) this.savedCards.set(id, { key, settings: construction });
        else this.savedCards.delete(id);
      }
    }
    const saved = id === 'user' || id === 'round' ? this.savedCards.get(id) : undefined;
    if (saved && (id === 'user' || id === 'round')) {
      if (!saved.model) {
        if (!saved.pending)
          saved.pending = bakeStudioRover(id, platformSettings(saved.settings))
            .then((model) => {
              if (this.disposed || this.savedCards.get(id) !== saved) {
                disposeObject(model);
                return model;
              }
              mountAxles(model, driveLayout(id, saved.settings));
              saved.model = model;
              return model;
            })
            .finally(() => {
              delete saved.pending;
            });
        await saved.pending;
      }
      if (saved.model && this.savedCards.get(id) === saved)
        this.drawThumbnail(saved.model, canvas, yaw, 'perspective', 1.18);
      return;
    }
    let model = this.thumbnails.get(id);
    if (!model) {
      if (isArm(id))
        model = createManipulatorModel(
          { manipulator: createManipulatorConfig(id) },
          {
            decorative: false,
          },
        ).group;
      else {
        const template = await this.rover(id);
        if (this.disposed) return;
        model = this.thumbnails.get(id) ?? uprightRover(id, template);
        if (id === 'ev3') {
          model.traverse((part) => {
            if (part instanceof THREE.LineSegments) part.visible = false;
          });
        }
      }
      this.thumbnails.set(id, model);
    }
    if ((id === 'user' || id === 'round') && this.savedCards.has(id)) return;
    this.drawThumbnail(
      model,
      canvas,
      yaw,
      'perspective',
      id === 'ev3' ? 1.21 : id === 'round' || id === 'user' ? 1.22 : 1.15,
    );
  }

  async partThumbnail(
    id: string,
    canvas: HTMLCanvasElement,
    yaw = 0,
    view: StudioPartView = 'perspective',
    zoom = 1.04,
  ) {
    if (this.disposed || !canvas.isConnected || !canvas.clientWidth) return;
    let model = this.componentThumbs.get(id);
    if (!model) {
      const built = await createStudioPart(id);
      if (!built) return;
      if (this.disposed) {
        disposeObject(built);
        return;
      }
      model = this.componentThumbs.get(id);
      if (model) disposeObject(built);
      else {
        model = built;
        this.componentThumbs.set(id, model);
      }
    }
    this.drawThumbnail(model, canvas, yaw, view, zoom);
  }

  private drawThumbnail(
    model: THREE.Group,
    canvas: HTMLCanvasElement,
    yaw: number,
    view: StudioPartView = 'perspective',
    zoom = 1.04,
  ) {
    if (this.disposed || !canvas.isConnected) return;
    const ratio = Math.min(2.5, Math.max(1.5, window.devicePixelRatio || 1));
    const width = Math.round(canvas.clientWidth * ratio);
    const height = Math.round(canvas.clientHeight * ratio);
    if (width < 1 || height < 1) return;
    if (!this.thumbnailRenderer) {
      this.thumbnailRenderer = studioRenderer(document.createElement('canvas'), {
        software: this.renderer instanceof StudioCpuRenderer,
        alpha: true,
        lowPower: true,
      });
      configureRenderer(this.thumbnailRenderer);
    }
    const renderer = this.thumbnailRenderer;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    if (renderer.domElement.width !== width || renderer.domElement.height !== height)
      renderer.setSize(width, height, false);
    this.thumbnailScene.background = null;
    this.thumbnailScene.add(model);
    const camera = this.thumbnailCamera;
    camera.aspect = width / height;
    let bounds = this.thumbnailBounds.get(model);
    if (!bounds) {
      bounds = new THREE.Box3().setFromObject(model);
      this.thumbnailBounds.set(model, bounds);
    }
    placeCamera(camera, bounds, view, zoom, yaw);
    outlineStudioPart(model, camera);
    renderer.render(this.thumbnailScene, camera);
    const context = canvas.getContext('2d');
    // Replace the complete bitmap, including transparent pixels from the previous angle.
    if (context) context.globalCompositeOperation = 'copy';
    context?.drawImage(renderer.domElement, 0, 0, width, height);
    if (context) context.globalCompositeOperation = 'source-over';
    canvas.dataset.previewYaw = String(yaw);
    this.thumbnailScene.remove(model);
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.resizeObserver.disconnect();
    this.controls.removeEventListener('change', this.cameraChanged);
    this.guide?.dispose();
    this.guide = undefined;
    this.controls.dispose();
    this.dropCurrent();
    for (const [id, model] of this.thumbnails) if (isArm(id)) disposeObject(model);
    for (const model of this.assets) disposeObject(model);
    for (const part of this.componentThumbs.values()) disposeObject(part);
    this.componentThumbs.clear();
    for (const entry of this.savedCards.values()) if (entry.model) disposeObject(entry.model);
    this.savedCards.clear();
    this.thumbnails.clear();
    this.assets.clear();
    this.loaders.clear();
    this.ev3Lease?.release();
    this.ev3Lease = undefined;
    disposeObject(this.floor.group);
    this.lighting.sun.shadow.dispose();
    // The main canvas can be mounted again by React or after switching tabs.
    // Forcing context loss here races the next renderer on that same canvas.
    this.renderer.dispose();
    queueMicrotask(() => {
      if (!this.canvas.isConnected && !(this.renderer instanceof StudioCpuRenderer))
        this.renderer.forceContextLoss?.();
    });
    this.thumbnailRenderer?.dispose();
    if (!(this.thumbnailRenderer instanceof StudioCpuRenderer))
      this.thumbnailRenderer?.forceContextLoss();
  }
}
