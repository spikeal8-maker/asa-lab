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

import { fittingDimensions, roverBalance } from './studio-fittings';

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

type Volume = NonNullable<MassElement['contacts']>[number];
type Anchor = Pick<Volume, 'x' | 'y' | 'z'>;

// The constructor's subassemblies are dimensioned in millimetres. Rotate each
// offset around its actual mounting point before converting to the axle frame.
function contactAt(anchor: Anchor, yaw: number, sign = 1) {
  const c = Math.cos(yaw),
    s = Math.sin(yaw);
  return (
    forward: number,
    left: number,
    up: number,
    length: number,
    width: number,
    height: number,
    surface: Volume['surface'] = 'box',
  ): Volume => ({
    x: anchor.x + (forward * c - left * s) / 1000,
    y: anchor.y + (forward * s + left * c) / 1000,
    z: anchor.z + (sign * up) / 1000,
    length: length / 1000,
    width: width / 1000,
    height: height / 1000,
    yaw,
    surface,
  });
}

// Keep the gap between the two ultrasonic cans, also when the bracket is
// inverted. The face is 12.5 mm ahead of the PCB. The guard mesh adds 0.15 mm.
function sonarContacts(anchor: Anchor, yaw: number, sign: number, ping: boolean) {
  const part = contactAt(anchor, yaw, sign);
  const height = ping ? 21.34 : 20;
  const spacing = ping ? 12.7 : 13;
  return [
    part(-0.8, 0, 7 + height / 2, 1.6, ping ? 45.72 : 45, height),
    part(-9.35, 0, 1.5, 25.3, 52, 3),
    ...[-1, 1].map((side) =>
      part(6.325, side * spacing, ping ? 17.6 : 17, 12.65, 16.3, 16.3, 'barrel'),
    ),
  ];
}

// The 148 mm width is reached only at the TT front shoulders. The long
// section between the wheels is 90 mm wide. Use adjacent strips for the
// rounded nose, leaving both side recesses clear.
function deckContacts(element: MassElement) {
  const part = contactAt(element, element.yaw);
  return [
    part(-25, 0, 0, 150, 90, 4),
    part(61.5, 0, 0, 23, 148, 4),
    part(77, 0, 0, 8, 128, 4),
    part(86, 0, 0, 10, 104, 4),
    part(95.5, 0, 0, 9, 64, 4),
  ];
}

function lineContacts(
  anchor: Anchor,
  yaw: number,
  qtr: boolean,
  smart: boolean,
): [Volume, Volume, Volume] {
  const part = contactAt(anchor, yaw);
  // From the mounting hole to the PCB and the downward-facing optical pair.
  // The AO header is lower than the pair, but only at the rear of the board.
  if (qtr)
    return [
      part(16, 0, -0.51, 12.7, 7.62, 1.02),
      part(14.15, 0, -1.78, 3, 4, 1.52),
      part(10.1, 0, 1.23, 26.7, 6.5, 2.46),
    ];
  if (smart)
    return [
      part(-5, 0, -0.8, 43, 12, 1.6),
      part(9, 0, -5.1, 5.8, 10.2, 7),
      part(-22, 0, -5.8, 0.64, 5.72, 8.4),
    ];
  return [
    part(-5, 0, -0.65, 42, 11, 1.3),
    part(12, 0, -4.675, 6.5, 10.2, 6.75),
    part(-13.5, 0, -3.8, 6.3, 6, 4.9),
  ];
}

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
  const { stability, fittings } = roverBalance(config, settings?.fittings);
  const { parts } = stability;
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
    const element: MassElement = {
      ...local(part),
      slot: part.slot,
      mass: part.mass,
      length,
      width,
      height,
      yaw: pose?.rotation ?? 0,
      ...(solid ? { surface: id === 'round' && plate ? ('disc' as const) : ('box' as const) } : {}),
    };
    if (plate && id === 'user') element.contacts = deckContacts(element);
    if (pose && part.slot === 'sensor')
      element.contacts = sonarContacts(
        local(pose),
        pose.rotation,
        underside(pose.deck) ? -1 : 1,
        key === 'sensor-ping3',
      );
    if (pose && part.slot === 'standoffs') {
      const mount = contactAt(local(pose), pose.rotation);
      const h = height * 1000;
      // Centres of the four M3 spacers in the constructor mounting frame.
      const round = id === 'round';
      element.contacts = [-1, 1].flatMap((side) => [
        mount(round ? 49 : 52, (round ? 44 : 40) * side, h / 2, 6.35, 5.5, h),
        mount(round ? -49 : -86, (round ? 44 : 39) * side, h / 2, 6.35, 5.5, h),
      ]);
    }
    if (pose && part.slot === 'motorMounts') {
      const mount = contactAt(local(pose), pose.rotation);
      element.contacts = [-1, 1].flatMap((side) => {
        const motor = studio.resolvedPlacement(config, side === 1 ? 'motorLeft' : 'motorRight');
        if (!motor) return [];
        const x = -1000 * motor.z,
          y = -1000 * motor.x;
        return id === 'round'
          ? [mount(x, y - 5.26 * side, 20.2, 30, 12.52, 12)]
          : [
              mount(x - 20.6, y - 12.8 * side, 35.5, 17, 3, 31),
              mount(x - 20.6, y + 10.8 * side, 35.5, 17, 3, 31),
            ];
      });
    }
    elements.push(element);
  }
  for (const fitting of fittings) {
    const p = fittingDimensions[fitting.type];
    const anchor = { ...local(fitting), z: fitting.mount };
    const part = contactAt(anchor, 0);
    const diameter = p.radius * 2;
    const length = p.shape === 'hex' ? p.radius * Math.sqrt(3) : diameter;
    // The smallest field solid is wider than an M3 bore. Only the outer
    // envelope interacts externally. Internal assembly uses fittingConflict.
    const surface = p.shape === 'hex' ? 'hex' : 'disc';
    const contacts = [part(0, 0, p.height / 2, length, diameter, p.height, surface)];
    if (p.shaft)
      contacts.push(
        part(0, 0, -p.shaft / 2, p.shaftRadius * 2, p.shaftRadius * 2, p.shaft, 'disc'),
      );
    elements.push({
      ...local(fitting),
      slot: fitting.slot,
      mass: fitting.mass,
      surface,
      contacts,
      length: length / 1000,
      width: diameter / 1000,
      height: (p.height + p.shaft) / 1000,
      yaw: 0,
    });
  }
  const roller = contacts.find((p) => p.slot === 'caster');
  const sonar = studio.resolvedPlacement(config, 'sensor');
  const pusher = studio.getRobotPusherPose(config, 90);
  const servo = studio.resolvedPlacement(config, 'servo');
  // Front optical packages lie along the board, relative to their mounting
  // holes. The catalogue already resolves deck, mounting shift, yaw and spacing.
  const lineMount = studio.resolvedPlacement(config, 'lineSensor');
  const boards: Volume[] = [];
  const line = !lineMount
    ? []
    : parts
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
          const angle = lineMount.rotation - side * tilt;
          const qtr = config.parts.lineSensor === 'lineSensor-qtr1a',
            smart = config.parts.lineSensor === 'lineSensor-tcrt5000-analog';
          const anchor = { ...local(hole), z: lineMount.y };
          const [pcb, optical, connector] = lineContacts(anchor, angle, qtr, smart);
          boards.push(pcb, optical, connector);
          const gap = 2 * (hole.y - lineMount.y);
          if (gap > 0)
            boards.push({
              ...anchor,
              z: hole.y,
              yaw: angle,
              surface: 'disc',
              length: 0.0055,
              width: 0.0055,
              height: gap,
            });
          // Read the floor at the centre of the same optical package that makes contact.
          return { x: optical.x, y: optical.y, z: optical.z - optical.height / 2 };
        });
  const sensor = elements.find((e) => e.slot === 'lineSensor');
  if (sensor && boards.length) sensor.contacts = boards;
  const center = local(stability.center);
  let mass = stability.totalMass;
  if (offsets.length > 1) {
    const kit = elements.filter((e) => driveComponent(e.slot));
    for (const x of offsets.slice(1))
      for (const e of kit) {
        const copy = { ...e, x: e.x + x };
        if (e.contacts) copy.contacts = e.contacts.map((p) => ({ ...p, x: p.x + x }));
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
  const fit = <T extends Volume>(v: T) => ({
    ...scale(v),
    length: v.length * x,
    width: v.width * y,
    height: v.height * z,
  });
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
    if (e.slot === 'sensor') {
      const part = {
        ...e,
        x: robot.sensorForwardMeters - 0.0125 * Math.cos(yaw),
        y: robot.sensorLateralMeters - 0.0125 * Math.sin(yaw),
        z: e.z * z,
        yaw,
      };
      // Resolve the installed direction even if the preset supplies the deck
      // (e.g. the downward bracket on a stock N20).
      const settings = assembly.rovers?.[build.model];
      const sign = (build.rangeHeight ?? e.z) < e.z ? -1 : 1;
      const ping = settings?.parts?.sensor === 'sensor-ping3';
      const pivot = {
        ...part,
        z: ((build.rangeHeight ?? e.z) - sign * (ping ? 0.0176 : 0.017)) * z,
      };
      part.contacts = sonarContacts(pivot, yaw, sign, ping);
      return part;
    }
    const part = fit(e);
    if (e.contacts) part.contacts = e.contacts.map(fit);
    if (e.slot === 'motorLeft' || e.slot === 'motorRight') part.y += side * inner;
    return part;
  });
  const center = { x: 0, y: 0, z: 0 };
  for (const e of elements) {
    center.x += (e.mass * e.x) / build.mass;
    center.y += (e.mass * e.y) / build.mass;
    center.z += (e.mass * e.z) / build.mass;
  }
  // Only the bracket placement scales with the wheels. The cans keep their
  // physical offset from the bracket, including on an inverted mount.
  const rangeHeight = elements
    .find((e) => e.slot === 'sensor')
    ?.contacts?.find((c) => c.surface === 'barrel')?.z;
  const adjusted: DriveAssembly = {
    ...build,
    ...(build.axleOffsets ? { axleOffsets: build.axleOffsets.map((a) => a * x) } : {}),
    elements,
    center,
    line: build.line.map(scale),
    wheelInertia: [build.wheelInertia[0] * z * z, build.wheelInertia[1] * z * z],
    ...(rangeHeight !== undefined ? { rangeHeight } : {}),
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
