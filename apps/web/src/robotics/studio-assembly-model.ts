import * as THREE from 'three';
import type { StudioAssemblyDocument } from '@asa-lab/robotics/document';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import {
  createManipulatorConfig,
  createManipulatorModel,
  type ArmConfig,
  type ArmPresetId,
} from './studio-arm-model.js';
import userUrl from './assets/studio-tt.glb?url';
import roundUrl from './assets/studio-round.glb?url';
import ev3Url from './assets/studio-ev3.glb?url';

export type StudioAssemblyId = StudioAssemblyDocument['selected'];
export type StudioAssemblyView = 'perspective' | 'top' | 'front';
type RoverPresetId = Exclude<StudioAssemblyId, ArmPresetId>;
const roverUrls: Record<RoverPresetId, string> = { user: userUrl, round: roundUrl, ev3: ev3Url };
const wheelAxis = new THREE.Vector3(0, 1, 0);
const wheelNames = ['Left drive wheel', 'Right drive wheel'].map(
  THREE.PropertyBinding.sanitizeNodeName,
);
export const isArm = (id: StudioAssemblyId): id is ArmPresetId => !Object.hasOwn(roverUrls, id);

function litScene() {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xeceff4);
  scene.add(new THREE.HemisphereLight(0xffffff, 0xb6c4d6, 2));
  const lamp = new THREE.DirectionalLight(0xffffff, 2.2);
  lamp.position.set(2, 4, 3);
  scene.add(lamp);
  return scene;
}

function disposeObject(root: THREE.Object3D) {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  root.traverse((child) => {
    if (!(child instanceof THREE.Mesh || child instanceof THREE.Line)) return;
    if (child instanceof THREE.InstancedMesh) child.dispose();
    geometries.add(child.geometry);
    for (const item of Array.isArray(child.material) ? child.material : [child.material])
      materials.add(item);
  });
  for (const item of geometries) item.dispose();
  for (const item of materials) item.dispose();
}

function placeCamera(
  camera: THREE.PerspectiveCamera,
  bounds: THREE.Box3,
  view: StudioAssemblyView,
  zoom: number,
  yaw = 0,
) {
  const sphere = bounds.getBoundingSphere(new THREE.Sphere());
  const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);
  const distance =
    (sphere.radius * 1.12) /
    Math.sin(Math.min(halfFov, Math.atan(Math.tan(halfFov) * camera.aspect))) /
    zoom;
  const direction =
    view === 'top'
      ? new THREE.Vector3(0, 1, 0.00001)
      : view === 'front'
        ? new THREE.Vector3(0, 0.03, -1)
        : new THREE.Vector3(-1, 0.68, -1.15);
  direction.applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw).normalize();
  camera.position.copy(sphere.center).addScaledVector(direction, distance);
  camera.lookAt(sphere.center);
  camera.updateProjectionMatrix();
  return sphere.center;
}

// The inspector uses Y up and −Z forward. The EV3 model is Y up and +Z forward.
function uprightRover(id: RoverPresetId, source: THREE.Group) {
  if (id === 'ev3') return source.clone(true).rotateY(Math.PI);
  const group = new THREE.Group();
  group.rotation.setFromRotationMatrix(
    new THREE.Matrix4().set(0, -1, 0, 0, 0, 0, 1, 0, -1, 0, 0, 0, 0, 0, 0, 1),
  );
  group.add(source.clone(true));
  return group;
}

export class StudioAssemblyViewport {
  private readonly scene = litScene();
  private readonly camera = new THREE.PerspectiveCamera(34, 1, 0.001, 12);
  private readonly renderer: THREE.WebGLRenderer;
  private readonly controls: OrbitControls;
  private readonly resizeObserver: ResizeObserver;
  private readonly loaders = new Map<RoverPresetId, Promise<THREE.Group>>();
  private readonly assets = new Set<THREE.Group>();
  private readonly thumbnails = new Map<StudioAssemblyId, THREE.Group>();
  private readonly thumbnailScene = litScene();
  private readonly thumbnailCamera = new THREE.PerspectiveCamera(32, 1, 0.001, 12);
  private readonly thumbnailBounds = new WeakMap<THREE.Group, THREE.Box3>();
  private thumbnailRenderer: THREE.WebGLRenderer | undefined;
  private current: THREE.Group | undefined;
  private arm: ReturnType<typeof createManipulatorModel> | undefined;
  private armKey = '';
  private preset: StudioAssemblyId | undefined;
  private ev3Angles: readonly [number, number] = [0, 0];
  private ev3Wheels: { object: THREE.Object3D; rest: THREE.Quaternion }[] = [];
  private sequence = 0;
  private disposed = false;
  private bounds = new THREE.Box3();
  private fitted = true;
  private changingCamera = false;
  private view: StudioAssemblyView = 'perspective';

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enablePan = true;
    this.controls.minDistance = 0.025;
    this.controls.maxDistance = 3;
    this.controls.addEventListener('change', this.cameraChanged);
    this.resizeObserver = new ResizeObserver(this.resize);
    this.resizeObserver.observe(canvas);
    this.resize();
  }

  private render = () => {
    if (this.disposed) return;
    this.renderer.render(this.scene, this.camera);
    this.canvas.dataset.orbit = this.camera.position
      .toArray()
      .map((v) => v.toFixed(5))
      .join(',');
  };

  private cameraChanged = () => {
    if (!this.changingCamera) this.fitted = false;
    this.render();
  };

  private resize = () => {
    const { width, height } = this.canvas.getBoundingClientRect();
    if (width < 1 || height < 1) return;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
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
    const loader = new GLTFLoader();
    const { scene } = await loader.loadAsync(roverUrls[id]);
    if (this.disposed) disposeObject(scene);
    else this.assets.add(scene);
    return scene;
  }

  private dropCurrent() {
    if (this.current) this.scene.remove(this.current);
    if (this.arm) disposeObject(this.arm.group);
    this.current = undefined;
    this.arm = undefined;
    this.armKey = '';
    this.ev3Wheels = [];
    delete this.canvas.dataset.ev3WheelBDegrees;
    delete this.canvas.dataset.ev3WheelCDegrees;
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

  rotateEv3Wheels(b: number, c: number) {
    this.ev3Angles = [b, c];
    this.applyEv3Wheels();
    if (this.ev3Wheels.length === 2) this.render();
  }

  async display(id: StudioAssemblyId, config: ArmConfig | undefined) {
    const serial = ++this.sequence;
    const switching = this.preset !== id;
    const needsFit = switching || !this.current;
    this.preset = id;
    if (switching) {
      this.canvas.dataset.assemblyReady = 'false';
      this.dropCurrent();
    }
    if (isArm(id) && config) {
      const key = [id, config.tool, config.sensors.distance, config.sensors.color].join(':');
      if (this.armKey !== key) {
        this.dropCurrent();
        this.arm = createManipulatorModel({ manipulator: config });
        this.armKey = key;
        this.current = this.arm.group;
        this.scene.add(this.current);
      } else {
        this.arm?.update({ robot: { manipulator: config } });
      }
      this.canvas.dataset.armTool = config.tool;
    } else if (!isArm(id) && !this.current) {
      const template = await this.rover(id);
      if (this.disposed || serial !== this.sequence) return;
      this.current = uprightRover(id, template);
      if (id === 'ev3') {
        this.ev3Wheels = wheelNames.flatMap((name) => {
          const object = this.current?.getObjectByName(name);
          return object ? [{ object, rest: object.quaternion.clone() }] : [];
        });
        this.applyEv3Wheels();
      }
      this.scene.add(this.current);
      delete this.canvas.dataset.armTool;
    }
    if (!this.current || this.disposed) return;
    this.canvas.dataset.assemblyPreset = id;
    this.canvas.dataset.assemblyReady = 'true';
    this.bounds.setFromObject(this.current);
    if (needsFit) this.fit();
    else this.render();
  }

  fit(view = this.view) {
    this.view = view;
    this.fitted = true;
    if (!this.current) return;
    this.changingCamera = true;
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

  async thumbnail(id: StudioAssemblyId, canvas: HTMLCanvasElement, yaw = 0) {
    if (this.disposed || !canvas.isConnected || !canvas.clientWidth || !canvas.clientHeight) return;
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
      }
      this.thumbnails.set(id, model);
    }
    if (this.disposed || !canvas.isConnected) return;
    const width = Math.round(canvas.clientWidth * 1.5);
    const height = Math.round(canvas.clientHeight * 1.5);
    if (width < 1 || height < 1) return;
    this.thumbnailRenderer ??= new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'low-power',
    });
    const renderer = this.thumbnailRenderer;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    if (renderer.domElement.width !== width || renderer.domElement.height !== height)
      renderer.setSize(width, height, false);
    this.thumbnailScene.add(model);
    const camera = this.thumbnailCamera;
    camera.aspect = width / height;
    let bounds = this.thumbnailBounds.get(model);
    if (!bounds) {
      bounds = new THREE.Box3().setFromObject(model);
      this.thumbnailBounds.set(model, bounds);
    }
    placeCamera(camera, bounds, 'perspective', 1.04, yaw);
    renderer.render(this.thumbnailScene, camera);
    canvas.getContext('2d')?.drawImage(renderer.domElement, 0, 0);
    this.thumbnailScene.remove(model);
  }

  dispose() {
    this.disposed = true;
    this.resizeObserver.disconnect();
    this.controls.removeEventListener('change', this.cameraChanged);
    this.controls.dispose();
    this.dropCurrent();
    for (const [id, model] of this.thumbnails) if (isArm(id)) disposeObject(model);
    for (const model of this.assets) disposeObject(model);
    for (const renderer of [this.renderer, this.thumbnailRenderer]) {
      renderer?.dispose();
      renderer?.forceContextLoss();
    }
  }
}
