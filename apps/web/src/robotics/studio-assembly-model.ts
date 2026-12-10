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
import markings from './assets/studio-inspector-markings.json';

export type StudioAssemblyId = StudioAssemblyDocument['selected'];
export type StudioAssemblyView = 'perspective' | 'top' | 'front';
type RoverPresetId = Exclude<StudioAssemblyId, ArmPresetId>;
const roverUrls: Record<RoverPresetId, string> = { user: userUrl, round: roundUrl, ev3: ev3Url };
const wheelAxis = new THREE.Vector3(0, 1, 0);
const workspaceColor = '#f0f3f7';
const maxCanvasPixels = 1_600_000;
const roverOrientation = new THREE.Quaternion().setFromRotationMatrix(
  new THREE.Matrix4().set(0, -1, 0, 0, 0, 0, 1, 0, -1, 0, 0, 0, 0, 0, 0, 1),
);
const wheelNames = ['Left drive wheel', 'Right drive wheel'].map(
  THREE.PropertyBinding.sanitizeNodeName,
);
export const isArm = (id: StudioAssemblyId): id is ArmPresetId => !Object.hasOwn(roverUrls, id);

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

function configureRenderer(renderer: THREE.WebGLRenderer) {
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

function disposeObject(root: THREE.Object3D) {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  root.traverse((child) => {
    if (!(child instanceof THREE.Mesh || child instanceof THREE.Line)) return;
    if (child instanceof THREE.InstancedMesh) child.dispose();
    geometries.add(child.geometry);
    for (const item of Array.isArray(child.material) ? child.material : [child.material])
      materials.add(item);
  });
  for (const item of geometries) item.dispose();
  for (const item of materials) {
    for (const value of Object.values(item))
      if (value instanceof THREE.Texture) textures.add(value);
    item.dispose();
  }
  for (const texture of textures) {
    const image: unknown = texture.source.data;
    if (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) image.close();
    texture.dispose();
  }
}

function placeCamera(
  camera: THREE.PerspectiveCamera,
  bounds: THREE.Box3,
  view: StudioAssemblyView,
  zoom: number,
  yaw = 0,
) {
  const center = bounds.getCenter(new THREE.Vector3());
  const direction =
    view === 'top'
      ? new THREE.Vector3(0, 1, 0.001)
      : view === 'front'
        ? new THREE.Vector3(0, 0.12, -1)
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
  private readonly camera = new THREE.PerspectiveCamera(34, 1, 0.001, 12);
  private readonly renderer: THREE.WebGLRenderer;
  private readonly controls: OrbitControls;
  private readonly resizeObserver: ResizeObserver;
  private readonly loaders = new Map<RoverPresetId, Promise<THREE.Group>>();
  private readonly assets = new Set<THREE.Group>();
  private readonly thumbnails = new Map<StudioAssemblyId, THREE.Group>();
  private readonly thumbnailScene = litScene().scene;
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
  private readonly center = new THREE.Vector3();
  private readonly viewOffset = new THREE.Vector2();
  private frame = 0;
  private fitted = true;
  private changingCamera = false;
  private view: StudioAssemblyView = 'perspective';

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'low-power',
    });
    configureRenderer(this.renderer);
    this.renderer.shadowMap.enabled = true;
    // Orbiting the camera reuses the map. Only assembly geometry dirties it.
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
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
    this.scene.add(this.floor.group);
    this.controls = new OrbitControls(this.camera, canvas);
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

  private render = () => {
    if (this.disposed || this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.floor.group.visible = this.camera.position.y > this.floor.group.position.y + 0.002;
      this.renderer.render(this.scene, this.camera);
      this.canvas.dataset.orbit = this.camera.position
        .toArray()
        .map((v) => v.toFixed(5))
        .join(',');
    });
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
      1.5,
      Math.sqrt(maxCanvasPixels / (width * height)),
    );
    if (this.renderer.getPixelRatio() !== ratio) this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(width, height, false);
    // Three rounds its viewport and floors the backing size at fractional DPR.
    // Align them so a newly opened canvas frames the same pixels as a resized one.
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
      if (id !== 'ev3') addRoverMarkings(scene, id);
      this.assets.add(scene);
    }
    return scene;
  }

  private dropCurrent() {
    if (this.current) this.scene.remove(this.current);
    if (this.arm) disposeObject(this.arm.group);
    this.current = undefined;
    this.arm = undefined;
    this.armKey = '';
    this.ev3Wheels = [];
    this.floor.contact.visible = false;
    delete this.canvas.dataset.ev3WheelBDegrees;
    delete this.canvas.dataset.ev3WheelCDegrees;
  }

  private updateModelBounds(resetCamera: boolean) {
    if (!this.current) return;
    this.bounds.setFromObject(this.current);
    this.bounds.getCenter(this.center);
    this.renderer.shadowMap.needsUpdate = true;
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

  rotateEv3Wheels(b: number, c: number) {
    if (this.ev3Angles[0] === b && this.ev3Angles[1] === c) return;
    this.ev3Angles = [b, c];
    this.applyEv3Wheels();
    if (this.ev3Wheels.length === 2) {
      this.renderer.shadowMap.needsUpdate = true;
      this.render();
    }
  }

  async display(id: StudioAssemblyId, config: ArmConfig | undefined) {
    if (this.disposed) return;
    const serial = ++this.sequence;
    const switching = this.preset !== id;
    const needsFit = switching || !this.current;
    this.preset = id;
    if (switching) {
      this.canvas.dataset.assemblyReady = 'false';
      this.dropCurrent();
      this.renderer.shadowMap.needsUpdate = true;
      this.render();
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
      if (id !== 'ev3') {
        const { xRadius, zRadius } = markings[id].contact;
        this.floor.contact.scale.set(xRadius, 1, zRadius);
        this.floor.contact.visible = true;
      }
      delete this.canvas.dataset.armTool;
    }
    if (!this.current || this.disposed) return;
    this.canvas.dataset.assemblyPreset = id;
    this.canvas.dataset.assemblyReady = 'true';
    this.updateModelBounds(needsFit);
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
    if (!this.thumbnailRenderer) {
      this.thumbnailRenderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: false,
        powerPreference: 'low-power',
      });
      configureRenderer(this.thumbnailRenderer);
    }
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
    cancelAnimationFrame(this.frame);
    this.resizeObserver.disconnect();
    this.controls.removeEventListener('change', this.cameraChanged);
    this.controls.dispose();
    this.dropCurrent();
    for (const [id, model] of this.thumbnails) if (isArm(id)) disposeObject(model);
    for (const model of this.assets) disposeObject(model);
    this.thumbnails.clear();
    this.assets.clear();
    this.loaders.clear();
    disposeObject(this.floor.group);
    this.lighting.sun.shadow.dispose();
    for (const renderer of [this.renderer, this.thumbnailRenderer]) {
      renderer?.dispose();
      renderer?.forceContextLoss();
    }
  }
}
