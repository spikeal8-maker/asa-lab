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
import { withWarehouseLift } from './studio-warehouse-lift';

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
function controllerContacts(anchor: Anchor, yaw: number, sign: number, bolts: boolean): Volume[] {
  // Axle-frame measurements of the constructor mesh, expressed in the
  // board frame. The board top is 7.7 mm above the mounting deck.

  const mount = contactAt(anchor, yaw, sign);
  const pin = (
    x: number,
    y: number,
    z: number,
    l: number,
    w: number,
    h: number,
    surface: Volume['surface'] = 'box',
  ) => mount(x, sign * y, z, l, w, h, surface);
  const posts = [
    [-17.15, -24.15],
    [-17.15, 24.15],
    [34.9, 8.85],
    [34.9, -19.05],
  ] as const;
  return [
    pin(3.2, 0, 6.85, 68.6, 53.34, 1.7),
    pin(-24.95, -20.2, 13.43, 15.9, 11.2, 11.06516),
    pin(-29.25, 11.65, 13.15, 16.43, 13.7, 10.9),
    pin(5.8, -24.3, 12.1, 20.4, 2.4, 8.8),
    pin(-12.7, 19.4, 12.1, 7.6, 5, 8.8),
    pin(23.55, 24, 12.1, 20.3, 2.4, 8.8),
    pin(26.1, -24.3, 12.1, 15.2, 2.4, 8.8),
    pin(33.9, 1.1, 12.1, 5, 7.6, 8.8),
    pin(-0.8, 24, 12.1, 25.4, 2.4, 8.8),
    pin(15.25, -10.25, 11.9, 35, 6.3, 8.4),
    pin(-9.05, -16.95, 10.5, 12.7, 6.3, 5.6),
    pin(-24.7, 22.6, 9.4, 9.6, 6.2, 3.4),
    pin(-23.25, -9.45, 8.65, 8.3, 6.5, 1.9),
    ...posts.flatMap(([x, y]) => [
      pin(x, y, 3, 6.35, 5.5, 6, 'hex'),
      ...(bolts
        ? [pin(x, y, -4.25, 5.5, 5.5, 2.9, 'disc'), pin(x, y, -1.4, 2.82, 2.82, 2.8, 'disc')]
        : []),
    ]),
  ];
}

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

// Measured from the L298N CAD mounting plane. Only the heatsink fins reach
// 30.6 mm from the plate. A single box across the board catches low kerbs
// under the connectors. On an inverted mount the two lateral sides swap.
function driverContacts(anchor: Anchor, yaw: number, sign: number, round: boolean, bolts: boolean) {
  const part = contactAt(anchor, yaw, sign);
  const contacts = [
    part(0, 0, 4.8, 43, 43, 1.6),
    part(9.5, 0, 18.1, 16, 23, 25),
    part(-1, 0, 15.95, 5, 20, 10.7),
    part(0.7, 0, 24.55, 1.6, 20, 6.5),
    part(-17.2, 10.38 * sign, 10.6, 7.6, 15.24, 10),
    part(-16.2, -7.1 * sign, 11.35, 3.2, 14.6, 11.5),
  ];
  for (const side of [-1, 1]) {
    contacts.push(
      part(-3.42, 17.2 * side, 10.6, 10.16, 7.6, 10),
      part(-8, 8.5 * side, 11.1, 8, 8, 11, 'disc'),
    );
    for (const x of [-18.5, 18.5]) {
      contacts.push(part(x, side * 18.5, 2, 7, 7, 4, 'hex'));
      if (bolts && round)
        contacts.push(
          part(x, side * 18.5, -5.45, 5.5, 5.5, 2.9, 'hex'),
          part(x, side * 18.5, -8.4, 2.82, 2.82, 3, 'disc'),
        );
    }
  }
  return contacts;
}

// The encoder carrier and the optical pair are attached to the fixed
// wheel mount. They follow each duplicated axle, but never spin with it.
function n20EncoderContacts(element: MassElement, yaw: number, side: number, deck: number) {
  const part = contactAt(element, yaw);
  const mounting = contactAt({ ...element, z: deck }, yaw);
  return [
    part(16, -12.8 * side, -0.3, 12, 1.6, 10),
    part(9, -12 * side, 0, 5.2, 2.5, 7),
    mounting(23.5, -16.5 * side, -0.8, 14, 5, 1.6),
    ...[19.5, 27.5].map((x) => mounting(x, -16.5 * side, -2.4, 4, 4.62, 1.6, 'hex')),
  ];
}

function ttEncoderContacts(element: MassElement, yaw: number, side: number, deck: number) {
  const part = contactAt(element, yaw);
  const mounting = contactAt({ ...element, z: deck }, yaw);
  const disk = part(0, -40.8 * side, 0, 1, 22, 22, 'barrel');
  disk.yaw += Math.PI / 2;
  return [
    disk,
    part(8.36, -40.8 * side, 0, 6, 5.4, 5),
    part(13.2, -40.8 * side, 3.2, 3, 5.4, 11.4),
    mounting(14.15, -40.8 * side, -0.8, 5.5, 5.5, 1.6),
    mounting(17.65, -46.6 * side, -0.8, 12.5, 6, 1.6),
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
  const deck = parts.find((p) => p.slot === 'chassis');
  if (!deck) return;
  const deckBottom = deck.y - 0.002;
  const round = id === 'round';
  const bolts = !!config.parts.fasteners;
  const postCenters = [-1, 1].flatMap((side) => [
    [round ? 49 : 52, (round ? 44 : 40) * side] as const,
    [round ? -49 : -86, (round ? 44 : 39) * side] as const,
  ]);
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
    if (pose && key === 'controller-uno')
      element.contacts = controllerContacts(
        local(pose),
        pose.rotation,
        underside(pose.deck) ? -1 : 1,
        bolts,
      );
    if (pose && key === 'driver-l298n')
      element.contacts = driverContacts(
        local(pose),
        pose.rotation,
        underside(pose.deck) ? -1 : 1,
        round,
        bolts,
      );
    if (pose && key === 'caster-swivel-21') {
      const mount = contactAt(local(pose), pose.rotation);
      element.contacts = [
        mount(0, 0, 32.4, 32, 38, 1.2),
        mount(0, 0, 28.8, 20, 20, 6, 'disc'),
        ...[-1, 1].map((side) => mount(-2.5, 8.5 * side, 17.25, 16, 2, 21.5)),
      ];
    }
    if (pose && key === 'caster-riser-user') {
      const mount = contactAt(local(pose), pose.rotation);
      element.contacts = [-15, 15].flatMap((side) =>
        [-11.5, 11.5].map((x) => mount(x, side, 5, 6.9, 7.96744, 10, 'hex')),
      );
    }
    if (pose && part.slot === 'battery' && round && bolts) {
      const long = key === 'battery-2x18650-longmount';
      const mount = contactAt(local(pose), pose.rotation, underside(pose.deck) ? -1 : 1);
      element.contacts = [
        { ...element },
        ...[-1, 1].flatMap((side) => {
          const x = (long ? 27.625 : 18) * side;
          const z = long ? 3.43 : 0;
          return [
            mount(
              x,
              0,
              z - (long ? 5.45 : 5.05),
              long ? 5.5 : 4,
              long ? 6.35 : 4.62,
              long ? 2.9 : 2.1,
              'hex',
            ),
            mount(
              x,
              0,
              z - (long ? 7.3 : 7.15),
              long ? 2.82 : 1.88,
              long ? 2.82 : 1.88,
              long ? 0.8 : 2.1,
              'disc',
            ),
          ];
        }),
      ];
    }
    if (part.slot === 'encoderLeft' || part.slot === 'encoderRight') {
      const side = part.slot === 'encoderLeft' ? 1 : -1;
      const motor = studio.resolvedPlacement(config, side === 1 ? 'motorLeft' : 'motorRight');
      const reader = round ? n20EncoderContacts : ttEncoderContacts;
      element.contacts = reader(element, motor?.rotation ?? 0, side, deckBottom);
    }
    if (pose && key === 'motor-tt') {
      const mount = contactAt(local(pose), pose.rotation);
      const side = part.slot === 'motorLeft' ? 1 : -1;
      // The 36.6 mm catalogue width is the shaft, not the gear housing.
      element.contacts = [
        mount(-14.9, 0, 0, 43.8, 18.6, 22.4),
        mount(9, 0, 0, 4, 18.6, 20.4),
        mount(-44.7, 0.6 * side, 0, 15.8, 9.5, 19.9),
        ...[-1, 1].map((s) => mount(-44.7, 0.6 * side + 6.125 * s, 0, 15.8, 2.75, 16)),
        mount(-53.6, 0, 0, 2, 2, 2),
        mount(13.5, 0, 0, 5, 3, 5),
        ...[-1, 1].map((s) => mount(0, s * 13.8, 0, 5.4, 9, 5.4)),
      ];
    }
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
      element.contacts = postCenters.map(([x, y]) => mount(x, y, h / 2, 6.35, 5.5, h));
    }
    if (part.slot === 'fasteners') {
      const posts = studio.resolvedPlacement(config, 'standoffs');
      const mount = contactAt(
        posts ? local(posts) : { ...local(deck), z: deckBottom + 0.004 },
        posts?.rotation ?? 0,
      );
      const upper = parts.find((p) => p.slot === 'topPlate');
      element.contacts = postCenters.flatMap(([x, y]) => {
        const lower = mount(x, y, -5.4, 5.5, 5.5, 2.8, 'disc');
        return upper
          ? [lower, mount(x, y, (upper.y - deck.y) * 1000 + 1.4, 5.5, 5.5, 2.8, 'disc')]
          : [lower];
      });
      if (!round && config.parts.motorMounts) {
        const fixed = studio.resolvedPlacement(config, 'motorMounts');
        if (fixed) {
          const plate = contactAt(local(fixed), fixed.rotation);
          const hardware = [-1, 1].flatMap((side) => {
            const motor = studio.resolvedPlacement(config, side === 1 ? 'motorLeft' : 'motorRight');
            if (!motor) return [];
            const pivot = plate(-1000 * motor.z, -1000 * motor.x, 1000 * motor.y, 0, 0, 0);
            const screw = contactAt(pivot, fixed.rotation + motor.rotation);
            return [-8.8, 8.8].flatMap((z) => [
              screw(-20.6, -16 * side, z, 6.35, 2.4, 5.5),
              screw(-20.6, 13.7 * side, z, 5.5, 2.8, 5.5),
            ]);
          });
          element.contacts = [...element.contacts, ...hardware];
        }
      }
    }
    if (pose && part.slot === 'motorMounts') {
      const mount = contactAt(local(pose), pose.rotation);
      element.contacts = [-1, 1].flatMap((side) => {
        const motor = studio.resolvedPlacement(config, side === 1 ? 'motorLeft' : 'motorRight');
        if (!motor) return [];
        const pivot = mount(-1000 * motor.z, -1000 * motor.x, 1000 * motor.y, 0, 0, 0);
        const bracket = contactAt(pivot, pose.rotation + motor.rotation);
        if (round) {
          // The two screw flanges are only 1.8 mm thick. The closed
          // bottom of the clamp extends down to 14.2 mm in the middle.
          return [
            bracket(0, -5.26 * side, -1.7, 16, 12.52, 10.2),
            bracket(0, -5.26 * side, 4.3, 30, 12.52, 1.8),
          ];
        }
        return [
          bracket(-20.6, -12.8 * side, 3, 17, 3, 31),
          bracket(-20.6, 10.8 * side, 3, 17, 3, 31),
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
          if (smart) {
            const clip = contactAt(anchor, angle);
            boards.push(
              clip(-5, 0, 0.6, 18, 15.2, 1.2),
              ...[-1, 1].map((s) => clip(-5, 6.6 * s, -1.175, 14, 1.2, 2.35)),
            );
          }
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
  const build = settings?.liftKit === 'gripper' ? withWarehouseLift(result) : result;
  cache.set(assembly, build);
  return build;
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
    // The rack is a fixed-size accessory in the axle frame. Scaling it
    // would move the frame away from the solver's carriage and jaw pads.
    if (build.liftKit && e.slot.startsWith('gripper-')) return e;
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
    if (e.slot === 'encoderLeft' || e.slot === 'encoderRight') {
      // The reader is a child of the wheel mount in fitRover, so its
      // offsets follow the tyre dimensions, not the chassis scale.
      const width = robot.wheelWidthMeters / nominal.wheelWidthMeters;
      part.y = (side * robot.wheelTrackMeters) / 2;
      if (e.contacts)
        part.contacts = e.contacts.map((c) => ({
          ...c,
          x: part.x + (c.x - e.x) * z,
          y: part.y + (c.y - e.y) * width,
          z: c.z * z,
          length: c.length * (c.surface === 'barrel' ? width : z),
          width: c.width * (c.surface === 'barrel' ? z : width),
          height: c.height * z,
        }));
    }
    if (e.slot === 'motorLeft' || e.slot === 'motorRight') {
      part.y += side * inner;
      if (part.contacts)
        part.contacts = part.contacts.map((p) => ({ ...p, y: p.y + side * inner }));
    }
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
    (!assembly?.rovers?.[id]?.parts?.drivePack && !assembly?.rovers?.[id]?.liftKit) ||
    world.physicsProfile === 'rigid-body-3d-v1'
  )
    return world;
  if (!isRoboticsWorldV3(world))
    throw Error('Сначала включите расширенное поле для многоосного шасси или подъёмника.');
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
  if (project.studioAssembly?.selected === 'user' || project.studioAssembly?.selected === 'round')
    return fittedDrive(project.studioAssembly, project.world.robot);
  return undefined;
}

export function rangeMount(assembly: StudioAssemblyDocument | undefined, build?: DriveAssembly) {
  return assembly?.selected === 'ev3' ? 0.029749 : build?.rangeHeight;
}
