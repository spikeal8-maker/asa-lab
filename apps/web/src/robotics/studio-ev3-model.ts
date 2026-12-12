import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { disposeStudioModel } from './studio-model-resources';
import ev3Url from './assets/studio-ev3.glb?url';
import { studioRobotColors } from './assets/studio-constructor/native.js';

export { ev3Url };
export const ev3WheelNames = ['Left drive wheel', 'Right drive wheel'].map(
  THREE.PropertyBinding.sanitizeNodeName,
);

function matchEv3Black(geometry: THREE.BufferGeometry, color: THREE.Color) {
  const darkVertices = new Set<string>();
  const colors = geometry.getAttribute('color');
  if (!colors) return darkVertices;
  const positions = geometry.getAttribute('position');
  const hash = (x: number, y: number, z: number) =>
    [x, y, z].map((v) => Math.round(v * 1e5)).join(',');

  for (let vertex = 0; vertex < colors.count; vertex += 1) {
    const red = colors.getX(vertex);
    const green = colors.getY(vertex);
    const blue = colors.getZ(vertex);
    const lightest = Math.max(red, green, blue);
    const darkest = Math.min(red, green, blue);
    // The EV3 GLB stores LDraw's plastic and rubber colors in linear vertex colors.
    // Lift dark neutral colors without changing bright bricks or saturated accents.
    if (lightest > 0.065 || lightest - darkest > 0.03) continue;
    colors.setXYZ(vertex, color.r, color.g, color.b);
    darkVertices.add(hash(positions.getX(vertex), positions.getY(vertex), positions.getZ(vertex)));
  }
  colors.needsUpdate = true;
  return darkVertices;
}

export function styleStudioEv3(scene: THREE.Group): void {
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
  const hash = (x: number, y: number, z: number) =>
    [x, y, z].map((v) => Math.round(v * 1e5)).join(',');
  scene.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    let edges = outlines.get(child.geometry);
    if (!edges) {
      const wheel = ev3WheelNames.some(
        (name) => child.name === name || child.parent?.name === name,
      );
      const blackVertices = matchEv3Black(child.geometry, wheel ? rubber : black);
      const outline = new THREE.EdgesGeometry(child.geometry, 37);
      const positions = outline.getAttribute('position');
      const dark: number[] = [];
      const light: number[] = [];
      for (let i = 0; i < positions.count; i += 2) {
        const x = positions.getX(i),
          y = positions.getY(i),
          z = positions.getZ(i);
        const x2 = positions.getX(i + 1),
          y2 = positions.getY(i + 1),
          z2 = positions.getZ(i + 1);
        const target =
          blackVertices.has(hash(x, y, z)) && blackVertices.has(hash(x2, y2, z2)) ? dark : light;
        target.push(x, y, z, x2, y2, z2);
      }
      outline.dispose();
      edges = {
        dark: new THREE.BufferGeometry().setAttribute(
          'position',
          new THREE.Float32BufferAttribute(dark, 3),
        ),
        light: new THREE.BufferGeometry().setAttribute(
          'position',
          new THREE.Float32BufferAttribute(light, 3),
        ),
      };
      outlines.set(child.geometry, edges);
    }
    child.add(
      new THREE.LineSegments(edges.light, material),
      new THREE.LineSegments(edges.dark, edgeTint),
    );
  });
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
    styleStudioEv3(scene);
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
