import { ev3Outlines } from './studio-ev3-edges';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { disposeStudioModel } from './studio-model-resources';
import ev3Url from './assets/studio-ev3.glb?url';
import { studioRobotColors } from './assets/studio-constructor/native.js';

export { ev3Url };
export const ev3WheelNames = ['Left drive wheel', 'Right drive wheel'].map(
  THREE.PropertyBinding.sanitizeNodeName,
);

export async function styleStudioEv3(scene: THREE.Group): Promise<void> {
  // Share one time budget across the lift, drivetrain and all other meshes.
  // Never publish the shared template until every outline is ready.
  let deadline = performance.now() + 10;
  async function checkpoint() {
    if (performance.now() < deadline || typeof window === 'undefined') return;
    const scheduler = (window as Window & { scheduler?: { yield?: () => Promise<void> } })
      .scheduler;
    if (scheduler?.yield) await scheduler.yield();
    else await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    deadline = performance.now() + 10;
  }
  const material = new THREE.LineBasicMaterial({
    color: studioRobotColors.outline,
    transparent: true,
    opacity: 0.56,
    toneMapped: false,
  });
  const black = new THREE.Color(studioRobotColors.black);
  const rubber = new THREE.Color(studioRobotColors.rubber);
  const edgeTint = new THREE.LineBasicMaterial({
    color: studioRobotColors.metal,
    transparent: true,
    opacity: 0.3,
    toneMapped: false,
  });
  const outlines = new Map<
    THREE.BufferGeometry,
    { dark: THREE.BufferGeometry; light: THREE.BufferGeometry }
  >();
  const meshes: THREE.Mesh[] = [];
  scene.traverse((child) => {
    if (child instanceof THREE.Mesh) meshes.push(child);
  });
  // The GLB reuses its ABS material on the tyres and cables. Clone only
  // these surfaces and keep shared buffers, node transforms and edge colours.
  const finishes = new Map<THREE.Material, Map<string, THREE.MeshStandardMaterial>>();
  function finish(base: THREE.Material, part: string) {
    if (
      !(base instanceof THREE.MeshStandardMaterial) ||
      base.transparent ||
      base.name.includes('Translucent')
    )
      return base;
    let variants = finishes.get(base);
    if (!variants) {
      variants = new Map();
      finishes.set(base, variants);
    }
    const cached = variants.get(part);
    if (cached) return cached;
    const material = base.clone();
    material.roughness = part === 'tire' ? 0.89 : 0.71;
    material.metalness = 0.02;
    variants.set(part, material);
    return material;
  }
  const routing = THREE.PropertyBinding.sanitizeNodeName('EV3 cable routing');
  for (const child of meshes) {
    const wheel = ev3WheelNames.some((name) => child.name === name || child.parent?.name === name);
    const cable =
      child.name === routing ||
      child.parent?.name === routing ||
      child.parent?.name === 'S2_wiring';
    if (
      (wheel || cable) &&
      !Array.isArray(child.material) &&
      !child.material.name.includes('metal')
    ) {
      child.material = finish(child.material, wheel ? 'tire' : 'cable');
    }
    let edges = outlines.get(child.geometry);
    if (!edges) {
      edges = await ev3Outlines(child.geometry, wheel ? rubber : black, checkpoint);
      outlines.set(child.geometry, edges);
    }
    child.add(
      new THREE.LineSegments(edges.light, material),
      new THREE.LineSegments(edges.dark, edgeTint),
    );
  }
}

export function poseStudioEv3Lift(model: THREE.Object3D, degrees: number): void {
  const fork = model.getObjectByName(
    THREE.PropertyBinding.sanitizeNodeName('Medium motor lift fork pivot'),
  );
  const output = model.getObjectByName(
    THREE.PropertyBinding.sanitizeNodeName('Medium motor A output'),
  );
  const radians = THREE.MathUtils.degToRad(degrees);
  if (fork) fork.rotation.y = -radians;
  if (output) output.rotation.x = radians;
}

type Ev3Entry = {
  ready: Promise<THREE.Group>;
  users: number;
  timer?: ReturnType<typeof setTimeout>;
};
let shared: Ev3Entry | undefined;

async function loadEv3Template() {
  const { scene } = await new GLTFLoader().loadAsync(ev3Url);
  try {
    scene.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });
    await styleStudioEv3(scene);
    return scene;
  } catch (error) {
    disposeStudioModel(scene);
    throw error;
  }
}

/** The field and inspector share the styled GPU resources. Both clone the
 * hierarchy before changing its orientation, lift or wheel transforms. */
export function acquireStudioEv3() {
  if (!shared) {
    const entry: Ev3Entry = { ready: loadEv3Template(), users: 0 };
    shared = entry;
    void entry.ready.catch(() => {
      if (shared === entry) shared = undefined;
    });
  }
  const entry = shared;
  if (entry.timer !== undefined) {
    clearTimeout(entry.timer);
    delete entry.timer;
  }
  entry.users++;
  let released = false;
  return {
    ready: entry.ready,
    release() {
      if (released) return;
      released = true;
      if (--entry.users !== 0 || entry !== shared) return;
      // Switching tabs can unmount a view before the lazy destination has loaded.
      entry.timer = setTimeout(() => {
        if (entry.users !== 0 || shared !== entry) return;
        shared = undefined;
        void entry.ready.then(disposeStudioModel, () => {});
      }, 2000);
    },
  };
}
