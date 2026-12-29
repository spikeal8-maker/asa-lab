import { driveLayout, platformSettings, driveComponent } from './studio-axles';
import {
  rangeSockets,
  rearLineCount,
  rearProbe,
  studioRobotGeometry,
  type StudioAssemblyDocument,
} from '@asa-lab/robotics/document';
import type { DriveAssembly, MassElement } from '@asa-lab/robotics/runtime';
import { isRoboticsWorldV3, setRoboticsPhysicsMode, type RoboticsWorldDocument } from './world';
import * as studio from './assets/studio-constructor/native.js';

type CatalogueMass = {
  slot: string;
  x: number;
  y: number;
  z: number;
  mass: number;
};
type CatalogueContact = { slot: string; x: number; y: number; z: number };
// Use the very same catalogue entry as the constructor. This also resolves
// the PP3 holder's installed 9 V battery and the N20 long 18650 pack.
export function studioMotorSupply(assembly: StudioAssemblyDocument) {
  const id = assembly.selected;
  if (id !== 'user' && id !== 'round') return undefined;
  const battery = assembly.rovers?.[id]?.parts?.battery;
  const pack = battery === undefined ? studio.robotPresetConfig(id).parts.battery : battery;
  const part = pack ? (studio.PART_CATALOG[pack] as { voltage?: number } | undefined) : undefined;
  return part?.voltage ?? 0;
}

const cache = new WeakMap<StudioAssemblyDocument, DriveAssembly>();
const solids = new Set([
  'chassis',
  'topPlate',
  'motorLeft',
  'motorRight',
  'battery',
  'sensor',
  'driver',
  'controller',
  'breadboard',
  'servo',
  'powerSwitch',
  'auxSwitch',
  'casterRiser',
]);
const underside = (deck: string) => deck === 'underside' || deck === 'underUpper';

// Studio v29 reports metres in a right/up/back frame. Use the same normalized
// placements and catalogue estimates as the balance display in the inspector.
export function driveAssembly(assembly?: StudioAssemblyDocument): DriveAssembly | undefined {
  if (!assembly) return;
  const id = assembly.selected;
  if (id !== 'user' && id !== 'round') return;
  const cached = cache.get(assembly);
  if (cached) return cached;
  const base = studio.robotPresetConfig(id);
  const offsets = driveLayout(id, assembly.rovers?.[id]);
  const settings = platformSettings(assembly.rovers?.[id]);
  const config = studio.normalizeRobot({
    ...base,
    ...settings,
    parts: { ...base.parts, ...settings?.parts },
    placements: { ...settings?.placements },
  });
  const stability = studio.getRobotStability(config);
  // The imported Studio declaration exposes only the inspector's scalar fields.
  const { parts } = stability as typeof stability & { parts: CatalogueMass[] };
  const contacts = stability.contacts as readonly CatalogueContact[];
  const left = contacts.find((p) => p.slot === 'wheelLeft'),
    right = contacts.find((p) => p.slot === 'wheelRight');
  if (
    !left ||
    !right ||
    !config.parts.chassis ||
    !Number.isFinite(stability.totalMass) ||
    stability.totalMass <= 0
  )
    return;
  const ax = (left.x + right.x) / 2,
    az = (left.z + right.z) / 2;
  const local = (p: { x: number; y: number; z: number }) => ({ x: az - p.z, y: ax - p.x, z: p.y });
  const elements: MassElement[] = [];
  const wheelInertia: [number, number] = [0, 0];
  for (const part of parts) {
    const key = config.parts[part.slot];
    const spec = key ? studio.PART_CATALOG[key] : undefined;
    const pose = key ? studio.resolvedPlacement(config, part.slot) : null;
    const length = spec?.depth ?? 0,
      width = spec?.width ?? 0,
      height = spec?.height ?? 0;
    if (part.slot === 'wheelLeft' || part.slot === 'wheelRight')
      wheelInertia[part.slot === 'wheelLeft' ? 0 : 1] = (part.mass * height * height) / 8;
    const plate = part.slot === 'chassis' || part.slot === 'topPlate';
    const solid = solids.has(part.slot) && Math.min(length, width, height) > 0;
    elements.push({
      ...local(part),
      slot: part.slot,
      mass: part.mass,
      length,
      width,
      height,
      yaw: pose?.rotation ?? 0,
      ...(solid ? { surface: id === 'round' && plate ? ('disc' as const) : ('box' as const) } : {}),
    });
  }
  const roller = contacts.find((p) => p.slot === 'caster');
  const sonar = studio.resolvedPlacement(config, 'sensor');
  const pusher = studio.getRobotPusherPose(config, 90);
  const servo = studio.resolvedPlacement(config, 'servo');
  // Front optical packages lie along the board, relative to their mounting
  // holes. The catalogue already resolves deck, mounting shift, yaw and spacing.
  const lineMount = studio.resolvedPlacement(config, 'lineSensor');
  const line = parts
    .filter((p) => /^lineSpacer\d+$/.test(p.slot))
    .map((hole, index, holes) => {
      const side =
        holes.length === 1 || (holes.length === 3 && index === 1) ? 0 : index === 0 ? -1 : 1;
      const wide =
        id === 'round' ? config.roundLineLayout === 'wide' : config.lineSensorLayout === 'wide';
      const tilt = wide
        ? Math.PI / 2
        : id === 'round' && config.roundLineLayout === 'terrain'
          ? (22 * Math.PI) / 180
          : 0;
      const angle = (lineMount?.rotation ?? 0) - side * tilt;
      const qtr = config.parts.lineSensor === 'lineSensor-qtr1a',
        smart = config.parts.lineSensor === 'lineSensor-tcrt5000-analog';
      const offset = qtr ? -0.01415 : smart ? -0.009 : -0.012;
      return local({
        x: hole.x + Math.sin(angle) * offset,
        z: hole.z + Math.cos(angle) * offset,
        y: (lineMount?.y ?? 0) - (qtr ? 0.00254 : smart ? 0.0086 : 0.00805),
      });
    });
  const center = local(stability.center);
  let mass = stability.totalMass;
  if (offsets.length > 1) {
    const kit = elements.filter((e) => driveComponent(e.slot));
    for (const x of offsets.slice(1))
      for (const e of kit) {
        const copy = { ...e, x: e.x + x };
        elements.push(copy);
        mass += e.mass;
        for (const dim of ['x', 'y', 'z'] as const)
          center[dim] += ((copy[dim] - center[dim]) * e.mass) / mass;
      }
  }
  const result: DriveAssembly = {
    model: id,
    mass,
    center,
    ...(offsets.length > 1 ? { axleOffsets: offsets } : {}),
    elements,
    wheelInertia,
    line,
    ...(roller ? { caster: { ...local(roller), radius: id === 'round' ? 0.007 : 0.0105 } } : {}),
    ...(sonar && config.parts.sensor
      ? {
          rangeHeight:
            sonar.y +
            (underside(sonar.deck) ? -1 : 1) *
              (config.parts.sensor === 'sensor-ping3' ? 0.0176 : 0.017),
        }
      : {}),
    ...(pusher.active && servo
      ? {
          pusher: {
            ...local(pusher.pivot),
            z: pusher.arm.center.y,
            yaw: servo.rotation,
            sign: underside(servo.deck) ? -1 : 1,
            length:
              2 *
              Math.hypot(
                pusher.arm.center.x - pusher.pivot.x,
                pusher.arm.center.z - pusher.pivot.z,
              ),
          },
        }
      : {}),
  };
  cache.set(assembly, result);
  return result;
}

// Convert the simulated centre and support polygon back to Studio CAD axes.
export function kitBalance(
  selected: 'user' | 'round',
  settings?: import('./studio-rover').StudioRoverSettings,
) {
  if (!settings?.parts?.drivePack) return;
  const drive = driveAssembly({ version: 1, selected, arms: {}, rovers: { [selected]: settings } });
  if (!drive?.axleOffsets) return;
  const left = drive.elements.find((e) => e.slot === 'wheelLeft');
  const right = drive.elements.find((e) => e.slot === 'wheelRight');
  const plate = drive.elements.find((e) => e.slot === 'chassis');
  if (!left || !right || !plate) return;
  const origin = studio.resolvedPlacement(
    studio.normalizeRobot({
      ...studio.robotPresetConfig(selected),
      placements: { ...settings.placements },
    }),
    'chassis',
  );
  const ax = (origin?.x ?? 0) + plate.y,
    az = (origin?.z ?? 0) + plate.x;
  const front = Math.max(...drive.axleOffsets),
    back = Math.min(...drive.axleOffsets);
  const { x, y, z } = drive.center;
  const center = { x: ax - y, y: z, z: az - x };
  const margin = Math.min(front - x, x - back, left.y - y, y - right.y);
  const outline = [
    [left.y, front],
    [right.y, front],
    [right.y, back],
    [left.y, back],
  ].map(([across, along]) => ({ x: ax - across!, z: az - along! }));
  return { center, margin, massKg: drive.mass, outline };
}
type Calibration = RoboticsWorldDocument['robot'];
const fitted = new WeakMap<DriveAssembly, WeakMap<Calibration, DriveAssembly>>();

// Mirror fitRover in studio-field-assembly. Arduino projects can calibrate
// wheel track and dimensions independently from the saved construction.
export function fittedDrive(assembly: StudioAssemblyDocument | undefined, robot: Calibration) {
  const build = driveAssembly(assembly);
  if (!build || !assembly) return;
  const known = fitted.get(build) ?? new WeakMap<Calibration, DriveAssembly>();
  const found = known.get(robot);
  if (found) return found;
  fitted.set(build, known);
  const nominal = studioRobotGeometry(assembly);
  if ((Object.keys(nominal) as (keyof Calibration)[]).every((key) => nominal[key] === robot[key])) {
    known.set(robot, build);
    return build;
  }
  const x = robot.bodyLengthMeters / nominal.bodyLengthMeters;
  const y = robot.bodyWidthMeters / nominal.bodyWidthMeters;
  const z = robot.wheelRadiusMeters / nominal.wheelRadiusMeters;
  const scale = <T extends { x: number; y: number; z: number }>(v: T) => ({
    ...v,
    x: v.x * x,
    y: v.y * y,
    z: v.z * z,
  });
  const inner =
    (robot.wheelTrackMeters -
      robot.wheelWidthMeters -
      y * (nominal.wheelTrackMeters - nominal.wheelWidthMeters)) /
    2;
  const yaw = robot.sensorHeadingRadians;
  const elements = build.elements.map((e) => {
    const side = e.slot.endsWith('Left') ? 1 : -1;
    if (e.slot === 'wheelLeft' || e.slot === 'wheelRight')
      return {
        ...e,
        x: e.x * x,
        y: (side * robot.wheelTrackMeters) / 2,
        z: robot.wheelRadiusMeters,
        width: robot.wheelWidthMeters,
        length: 2 * robot.wheelRadiusMeters,
        height: 2 * robot.wheelRadiusMeters,
      };
    if (e.slot === 'sensor')
      return {
        ...e,
        x: robot.sensorForwardMeters - 0.0125 * Math.cos(yaw),
        y: robot.sensorLateralMeters - 0.0125 * Math.sin(yaw),
        z: e.z * z,
        yaw,
      };
    const part = { ...scale(e), length: e.length * x, width: e.width * y, height: e.height * z };
    if (e.slot === 'motorLeft' || e.slot === 'motorRight') part.y += side * inner;
    return part;
  });
  const center = { x: 0, y: 0, z: 0 };
  for (const e of elements) {
    center.x += (e.mass * e.x) / build.mass;
    center.y += (e.mass * e.y) / build.mass;
    center.z += (e.mass * e.z) / build.mass;
  }
  const adjusted: DriveAssembly = {
    ...build,
    ...(build.axleOffsets ? { axleOffsets: build.axleOffsets.map((a) => a * x) } : {}),
    elements,
    center,
    line: build.line.map(scale),
    wheelInertia: [build.wheelInertia[0] * z * z, build.wheelInertia[1] * z * z],
    ...(build.rangeHeight !== undefined ? { rangeHeight: build.rangeHeight * z } : {}),
    ...(build.caster
      ? { caster: { ...scale(build.caster), radius: build.caster.radius * z } }
      : {}),
    ...(build.pusher
      ? { pusher: { ...scale(build.pusher), length: build.pusher.length * x } }
      : {}),
  };
  known.set(robot, adjusted);
  return adjusted;
}

export function worldForDrivePack(world: RoboticsWorldDocument, assembly?: StudioAssemblyDocument) {
  const id = assembly?.selected;
  if (
    (id !== 'user' && id !== 'round') ||
    !assembly?.rovers?.[id]?.parts?.drivePack ||
    world.physicsProfile === 'rigid-body-3d-v1'
  )
    return world;
  if (!isRoboticsWorldV3(world))
    throw Error('Сначала включите расширенное поле для многоосного шасси.');
  return setRoboticsPhysicsMode(world, 'spatial');
}

const builds = new WeakMap<RoboticsWorldDocument, WeakMap<DriveAssembly, DriveAssembly>>();
function instrumented(world: RoboticsWorldDocument, assembly?: StudioAssemblyDocument) {
  const drive = driveAssembly(assembly);
  const rear = rearLineCount(world, assembly);
  if (!drive || (!world.rangeMounts?.length && !rear)) return drive;
  let variants = builds.get(world);
  if (!variants) {
    variants = new WeakMap();
    builds.set(world, variants);
  }
  const cached = variants.get(drive);
  if (cached) return cached;
  const elements = [...drive.elements],
    center = { ...drive.center };
  let mass = drive.mass;
  function mount(sensor: MassElement) {
    elements.push(sensor);
    mass += sensor.mass;
    for (const dim of ['x', 'y', 'z'] as const)
      center[dim] += ((sensor[dim] - center[dim]) * sensor.mass) / mass;
  }
  for (let i = 0; i < rear; i++) {
    const m = rearProbe(rear, 3 + i, assembly?.selected === 'round');
    mount({
      slot: 'line-rear-' + (i + 1),
      x: m.x + 0.008,
      y: m.y,
      z: m.z + 0.003,
      length: 0.027,
      width: 0.014,
      height: 0.007,
      yaw: 0,
      surface: 'box',
      mass: 0.004,
    });
  }
  for (const m of rangeSockets(world, assembly)) {
    const sensor: MassElement = {
      slot: 'range-' + m.port,
      x: m.forward - 0.007 * Math.cos(m.angle),
      y: m.left - 0.007 * Math.sin(m.angle),
      z: m.height,
      length: 0.014,
      width: 0.045,
      height: 0.02,
      yaw: m.angle,
      surface: 'box',
      mass: 0.009,
    };
    mount(sensor);
  }
  const next = { ...drive, elements, mass, center };
  variants.set(drive, next);
  return next;
}
export function projectDrive(project: {
  world: RoboticsWorldDocument;
  studioDrive?: { active: boolean } | undefined;
  studioAssembly?: StudioAssemblyDocument | undefined;
}) {
  if (project.world.physicsProfile !== 'rigid-body-3d-v1') return;
  if (project.studioDrive?.active) return instrumented(project.world, project.studioAssembly);
  if (project.studioAssembly?.selected === 'user')
    return fittedDrive(project.studioAssembly, project.world.robot);
  return undefined;
}

export function rangeMount(assembly: StudioAssemblyDocument | undefined, build?: DriveAssembly) {
  return assembly?.selected === 'ev3' ? 0.029749 : build?.rangeHeight;
}
