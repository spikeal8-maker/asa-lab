// Display geometry and joint frames from ASA Robotics Studio v29, commit 7dfb8416.
// See assets/studio-assemblies-attribution.txt for source and modifications.
import * as THREE from 'three';
import { STUDIO_ARM_SENSORS, STUDIO_ARM_TOOLS } from '@asa-lab/robotics/document';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
function normalizeManipulatorSensors(sensors) {
  return Object.fromEntries(STUDIO_ARM_SENSORS.map(({ id }) => [id, sensors?.[id] === true]));
}

// Authored teaching mechanisms, not manufacturer CAD or a hardware calibration.
// Serial five-axis arrangement: separate wrist tilt / roll, as in the official
// ReactorX-150 reference. Dimensions and restricted teaching limits are ours.
// https://docs.trossenrobotics.com/interbotix_xsarms_docs/specifications/rx150.html
// Parallel carrier / interchangeable tools: official Dobot Magician references.
// https://www.dobot-robots.com/products/education/magician.html
// https://www.dobot-robots.com/service/faq/337.html
export const MANIPULATOR_PRESETS = Object.freeze([
  {
    id: 'arm-articulated',
    kind: 'articulated',
    profile: 'standard',
    config: { kind: 'articulated', profile: 'standard' },
    label: 'Угловой',
    description: '5 осей · звенья 135 / 147 мм',
  },
  {
    id: 'arm-parallel',
    kind: 'parallel',
    profile: 'standard',
    config: { kind: 'parallel', profile: 'standard' },
    label: 'Плоскопараллельный',
    description: '4 оси · параллелограмм',
  },
  {
    id: 'arm-articulated-long',
    kind: 'articulated',
    profile: 'long-reach',
    config: { kind: 'articulated', profile: 'long-reach' },
    label: 'Угловой · большой',
    description: '5 осей · звенья 180 / 190 мм',
  },
]);
export const MANIPULATOR_LIMITS = Object.freeze([
  [-90, 90],
  [0, 85],
  [-60, 85],
  [-90, 90],
  [-90, 90],
]);
export function manipulatorJointLabels(kind) {
  return kind === 'parallel'
    ? ['Основание', 'Плечо', 'Вылет', 'Вращение кисти']
    : ['Основание', 'Плечо', 'Локоть', 'Наклон кисти', 'Вращение кисти'];
}
export const MANIPULATOR_DIMENSIONS = Object.freeze({
  base: [0.152, 0.04, 0.132],
  shoulderHeight: 0.085,
  upperLength: 0.135,
  foreLength: 0.147,
  parallelSeparation: 0.03,
  wristExtension: 0.024,
});
const LONG_REACH_DIMENSIONS_V21 = Object.freeze({
  ...MANIPULATOR_DIMENSIONS,
  base: [0.18, 0.048, 0.156],
  shoulderHeight: 0.105,
  upperLength: 0.18,
  foreLength: 0.19,
});
/** Both serial configurations retain the same five-joint API. Their actual
 * link lengths, mounting height and base determine different workspaces. */
export function getManipulatorDimensionsV21(input) {
  const arm = input?.manipulator || input;
  return arm?.kind === 'articulated' && arm?.profile === 'long-reach'
    ? LONG_REACH_DIMENSIONS_V21
    : MANIPULATOR_DIMENSIONS;
}
const clamp = (n, a, b) => Math.max(a, Math.min(b, Number.isFinite(+n) ? +n : a));
const radians = (degrees) => (degrees * Math.PI) / 180;
const v = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const axisX = v(1, 0, 0),
  axisY = v(0, 1, 0),
  identity = new THREE.Quaternion();
const toolDefinition = (tool) => STUDIO_ARM_TOOLS.find((t) => t.id === tool) || STUDIO_ARM_TOOLS[0];

export function normalizeManipulator(raw) {
  if (!raw || !['articulated', 'parallel'].includes(raw.kind)) return null;
  const defaults = raw.kind === 'parallel' ? [0, 35, 20, 0] : [0, 35, 70, 0, 0];
  const angles = defaults.map((fallback, i) =>
    clamp(raw.angles?.[i] ?? fallback, ...MANIPULATOR_LIMITS[i]),
  );
  const targets = angles.map((a, i) => clamp(raw.targets?.[i] ?? a, ...MANIPULATOR_LIMITS[i]));
  return {
    kind: raw.kind,
    profile: raw.kind === 'articulated' && raw.profile === 'long-reach' ? 'long-reach' : 'standard',
    angles,
    targets,
    gripper: clamp(raw.gripper ?? 0.65, 0, 1),
    targetGripper: clamp(raw.targetGripper ?? raw.gripper ?? 0.65, 0, 1),
    speed: clamp(raw.speed ?? 60, 5, 120),
    tool: toolDefinition(raw.tool).id,
    toolActive: raw.toolActive === true,
    sensors: normalizeManipulatorSensors(raw.sensors),
  };
}
export function createManipulatorConfig(input) {
  const raw =
    typeof input === 'string'
      ? MANIPULATOR_PRESETS.find((p) => p.id === input)?.config || { kind: input }
      : input?.manipulator || input;
  return normalizeManipulator(raw);
}
/** Robot-local metres / degrees. The parallel carrier follows two closed
 * four-bar linkages, rather than a cosmetic counter-rotation of an open chain. */
export function getManipulatorPose(robot) {
  const arm = normalizeManipulator(robot?.manipulator);
  if (!arm) return null;
  const dimensions = getManipulatorDimensionsV21(arm),
    [yaw, shoulder, elbow, wristAngle, wristRoll = 0] = arm.angles.map(radians),
    { shoulderHeight, upperLength, foreLength, parallelSeparation, wristExtension } = dimensions;
  const rotation = new THREE.Quaternion().setFromAxisAngle(axisY, yaw),
    base = v(0, shoulderHeight, 0);
  const elbowPoint = v(
    0,
    shoulderHeight + upperLength * Math.cos(shoulder),
    -upperLength * Math.sin(shoulder),
  ).applyQuaternion(rotation);
  const foreAngle = arm.kind === 'parallel' ? Math.PI / 2 + elbow : shoulder + elbow;
  const wrist = elbowPoint
    .clone()
    .add(
      v(0, foreLength * Math.cos(foreAngle), -foreLength * Math.sin(foreAngle)).applyQuaternion(
        rotation,
      ),
    );
  const upperRotation = rotation
    .clone()
    .multiply(new THREE.Quaternion().setFromAxisAngle(axisX, -shoulder));
  const foreRotation = rotation
    .clone()
    .multiply(new THREE.Quaternion().setFromAxisAngle(axisX, -foreAngle));
  // J4 is relative to the forearm. The neutral flange has a 90-degree offset;
  // changing J2/J3 really rotates that flange in the serial mechanism.
  const toolPitch = arm.kind === 'parallel' ? 0 : Math.PI / 2 - foreAngle + wristAngle;
  const wristTiltRotation = rotation
    .clone()
    .multiply(new THREE.Quaternion().setFromAxisAngle(axisX, toolPitch));
  const toolRotation = wristTiltRotation
    .clone()
    .multiply(
      new THREE.Quaternion().setFromAxisAngle(
        axisY,
        arm.kind === 'parallel' ? wristAngle : wristRoll,
      ),
    );
  const axis = v(0, -1, 0).applyQuaternion(toolRotation),
    toolMount = wrist.clone().addScaledVector(axis, wristExtension),
    tcp = toolMount.clone().addScaledVector(axis, toolDefinition(arm.tool).length),
    linkages = [];
  if (arm.kind === 'parallel')
    for (const side of [-1, 1])
      for (const [stage, a, b] of [
        ['upper', base, elbowPoint],
        ['fore', elbowPoint, wrist],
      ]) {
        // Separate lateral planes keep the fixed coupler, upper rod and fore rod
        // eyes beside one another on their shared axle, rather than superposed.
        const lateral = v(side * (stage === 'upper' ? 0.0645 : 0.0765), 0, 0).applyQuaternion(
            rotation,
          ),
          offset = v(0, parallelSeparation, 0);
        const A = a.clone().add(lateral),
          B = b.clone().add(lateral),
          C = B.clone().add(offset),
          D = A.clone().add(offset);
        linkages.push({
          id: `${stage}-${side < 0 ? 'left' : 'right'}`,
          stage,
          side,
          points: [A, B, C, D],
        });
      }
  return {
    arm,
    dimensions,
    base,
    elbow: elbowPoint,
    wrist,
    toolMount,
    tcp,
    axis,
    rotation,
    wristTiltRotation,
    toolRotation,
    upperRotation,
    foreRotation,
    upperLength,
    foreLength,
    foreAngle,
    toolPitch,
    linkages,
  };
}

function part(id, center, size, quaternion = identity, style = 'case', extra = {}) {
  return {
    id,
    center: center.isVector3 ? center.toArray() : center,
    size,
    quaternion: quaternion.toArray(),
    style,
    ...extra,
  };
}
function segment(id, a, b, width, depth, quaternion, style = 'link', extra = {}) {
  return part(
    id,
    a.clone().add(b).multiplyScalar(0.5),
    [width, a.distanceTo(b), depth],
    quaternion,
    style,
    extra,
  );
}
function forkLink(id, a, b, width, quaternion) {
  const length = a.distanceTo(b);
  return part(
    id,
    a.clone().add(b).multiplyScalar(0.5),
    [width, length + 0.016, 0.024],
    quaternion,
    'link',
    { span: length },
  );
}
export function getAssemblyParts(robot, pose) {
  const p = pose || getManipulatorPose(robot);
  if (!p) return [];
  const { arm, rotation, toolRotation: q } = p,
    parallel = arm.kind === 'parallel',
    point = (x, y, z) => v(x, y, z).applyQuaternion(q).add(p.toolMount);
  const result = [
    part('arm-base', [0, p.dimensions.base[1] / 2, 0], [...p.dimensions.base], identity, 'base'),
    part(
      'arm-turret',
      [0, p.dimensions.base[1] + 0.0075, 0],
      [0.104, 0.015, 0.104],
      rotation,
      'turret',
    ),
    part(
      'arm-shoulder-mount',
      v(
        0.0082,
        (p.dimensions.base[1] + 0.015 + p.dimensions.shoulderHeight - 0.0224) / 2,
        0,
      ).applyQuaternion(rotation),
      [0.04, p.dimensions.shoulderHeight - 0.0224 - p.dimensions.base[1] - 0.015, 0.034],
      rotation,
      'mount',
    ),
    part('arm-shoulder', p.base, [0.082, 0.056, 0.056], rotation, 'joint', { axis: 'x' }),
    part(
      'arm-axis-shoulder',
      p.base,
      [parallel ? 0.12 : 0.094, 0.008, 0.008],
      rotation,
      'hinge-pin',
    ),
    forkLink('arm-upper', p.base, p.elbow, 0.092, p.upperRotation),
    part(
      'arm-elbow',
      p.elbow,
      [0.068, 0.044, 0.044],
      parallel ? rotation : p.upperRotation,
      'joint',
      { axis: 'x' },
    ),
    part('arm-axis-elbow', p.elbow, [parallel ? 0.12 : 0.094, 0.008, 0.008], rotation, 'hinge-pin'),
    forkLink('arm-fore', p.elbow, p.wrist, 0.078, p.foreRotation),
    part(
      'arm-wrist',
      p.wrist,
      parallel ? [0.046, 0.044, 0.046] : [0.054, 0.036, 0.036],
      parallel ? rotation : p.foreRotation,
      parallel ? 'yaw-wrist' : 'joint',
      { axis: parallel ? 'y' : 'x' },
    ),
    part('arm-axis-wrist', p.wrist, [parallel ? 0.12 : 0.08, 0.008, 0.008], rotation, 'hinge-pin'),
  ];
  if (!parallel) {
    const mounted = (x, y, z) => v(x, y, z).applyQuaternion(p.wristTiltRotation).add(p.wrist);
    for (const side of [-1, 1])
      result.push(
        part(
          'arm-wrist-yoke-' + (side < 0 ? 'left' : 'right'),
          mounted(side * 0.03, -0.014, 0),
          [0.004, 0.044, 0.016],
          p.wristTiltRotation,
          'wrist-yoke',
          { side },
        ),
      );
    result.push(
      part(
        'arm-wrist-yoke-bearing',
        mounted(0, -0.025, 0),
        [0.057, 0.004, 0.057],
        p.wristTiltRotation,
        'roll-bearing',
      ),
    );
    result.push(
      part(
        'arm-wrist-yoke-motor-mount',
        mounted(0.053, 0, 0),
        [0.05, 0.007, 0.007],
        p.wristTiltRotation,
        'hinge-pin',
      ),
    );
    result.push(
      part(
        'arm-wrist-roll',
        mounted(0.06, -0.008, 0),
        [0.034, 0.02, 0.034],
        p.wristTiltRotation,
        'roll-wrist',
      ),
    );
    result.push(
      part(
        'arm-wrist-roll-shaft',
        mounted(0.06, -0.021, 0),
        [0.008, 0.006, 0.008],
        p.wristTiltRotation,
        'roll-shaft',
      ),
    );
    result.push(
      part(
        'arm-wrist-roll-belt',
        mounted(0.0255, -0.024, 0),
        [0.086, 0.0012, 0.035],
        p.wristTiltRotation,
        'roll-belt',
      ),
    );
    result.push(
      part('arm-wrist-output', mounted(0, -0.025, 0), [0.048, 0.002, 0.048], q, 'roll-output'),
    );
  } else {
    result.push(
      part(
        'arm-wrist-output',
        p.toolMount.clone().addScaledVector(p.axis, 0.001),
        [0.034, 0.002, 0.034],
        q,
        'roll-output',
      ),
    );
    result.push(
      part(
        'arm-wrist-output-neck',
        p.toolMount.clone().addScaledVector(p.axis, -0.0015),
        [0.01, 0.003, 0.01],
        q,
        'roll-shaft',
      ),
    );
  }
  for (const loop of p.linkages) {
    const [, , C, D] = loop.points,
      orientation = loop.stage === 'upper' ? p.upperRotation : p.foreRotation;
    const rod = segment('arm-parallel-' + loop.id, D, C, 0.012, 0.012, orientation, 'tie-rod');
    rod.size[1] += 0.012;
    result.push(rod);
  }
  if (parallel)
    for (const [name, pivot] of [
      ['base', p.base],
      ['elbow', p.elbow],
      ['wrist', p.wrist],
    ])
      for (const side of [-1, 1]) {
        const mounted = (x, y, z) => v(x, y, z).applyQuaternion(rotation).add(pivot);
        result.push(
          part(
            'arm-coupler-' + name + '-' + side,
            mounted(side * 0.0525, 0.015, 0),
            [0.008, 0.042, 0.012],
            rotation,
            'coupler',
          ),
        );
        result.push(
          part(
            'arm-coupler-' + name + '-pin-' + side,
            mounted(side * 0.0645, 0.03, 0),
            [0.038, 0.006, 0.006],
            rotation,
            'hinge-pin',
          ),
        );
      }
  if (arm.tool === 'gripper') {
    result.push(part('arm-tool', point(0, -0.021, 0), [0.084, 0.04, 0.042], q, 'gripper-body'));
    const opening = 0.006 + 0.06 * arm.gripper;
    // Long fingers place the working pads below the gearbox and guide beam.
    // A 60 mm sphere at the pad centre has 11 mm of actual housing clearance;
    // the carrier above the pads remains a visible, colliding mechanical part.
    for (const side of [-1, 1])
      result.push(
        part(
          side < 0 ? 'arm-finger-left' : 'arm-finger-right',
          point(side * (opening / 2 + 0.004), -0.067, 0),
          [0.008, 0.058, 0.018],
          q,
          'finger',
          { side },
        ),
      );
  } else if (arm.tool === 'suction') {
    result.push(part('arm-tool', point(0, -0.021, 0), [0.03, 0.04, 0.032], q, 'suction-body'));
    result.push(
      part('arm-suction-neck', point(0, -0.047, 0), [0.009, 0.023, 0.009], q, 'suction-neck'),
    );
    result.push(
      part('arm-suction-cup', point(0, -0.0585, 0), [0.016, 0.015, 0.016], q, 'suction-cup'),
    );
  } else {
    result.push(part('arm-tool', point(0, -0.021, 0), [0.028, 0.04, 0.032], q, 'pen-holder'));
    result.push(part('arm-pen-shaft', point(0, -0.0445, 0), [0.009, 0.063, 0.009], q, 'pen-shaft'));
    result.push(part('arm-pen-tip', point(0, -0.08, 0), [0.002, 0.008, 0.002], q, 'pen-tip'));
  }
  for (const { id, center, size } of STUDIO_ARM_SENSORS)
    if (arm.sensors[id])
      result.push(
        part('arm-sensor-' + id, point(...center), [...size], q, 'optical-module', {
          sensorKind: id,
        }),
      );
  return result;
}

// Local solids share the assembly frames, even when the manipulator is tilted.
// Keep only rigid load paths. Screws, unlike the guide rail, are decorative.
const cheekThickness = 0.004;
function braces(w, span) {
  return [-1, 1].map((side) => [
    [w - 0.0004, 0.008, 0.004],
    [0, side * (span / 2 - 0.04), -0.01],
  ]);
}
function gripperHousing(w, h, d) {
  return [
    [[w, 0.01, 0.021], [0, -h / 2 + 0.005, 0], 'lightMetal', 0.002],
    [[0.035, h - 0.0004, 0.034], [0, 0, 0], 'shell', 0.004],
    [[0.026, h * 0.67, d], [0, h * 0.08, 0], 'blue', 0.003],
    ...[-w * 0.37, w * 0.37].map((x) => [[0.008, 0.011, 0.02], [x, -0.009, 0], 'graphite', 0.0012]),
  ];
}
function jointHousing(w, h, d) {
  return [
    [[w * 0.57, h * 0.8, d - 0.0004], [w * 0.1, 0, 0], 'graphite', 0.004],
    [[w * 0.19, h * 0.84, d * 0.82], [-w * 0.28, 0, 0], 'shell', 0.003],
  ];
}
function opticalModule(w, h, d) {
  return [
    [[w, 0.0016, d], [0, h / 2 - 0.0008, 0], 'blue', 0.0005],
    [[0.012, h - 0.0016, 0.006], [0, -0.0008, 0], 'graphite', 0.001],
  ];
}

const cylinderX = new THREE.Quaternion().setFromAxisAngle(v(0, 0, 1), Math.PI / 2);
const belt = { left: -0.0255, right: 0.0345, large: 0.0175, small: 0.0085, thickness: 0.0012 };
function localContacts(spec, key) {
  const [w, h, d] = spec.size,
    pieces = [];
  function add(size, offset = [0, 0, 0], axis, orientation) {
    pieces.push({
      id: key + ':' + pieces.length,
      size,
      offset,
      round: !!axis,
      orientation: axis === 'x' ? cylinderX : orientation,
    });
  }
  const pin = (diameter, width, offset) => add([diameter, width, diameter], offset, 'x');
  const boxes = (items) => items.forEach(([size, offset]) => add(size, offset));
  switch (spec.style) {
    case 'base': {
      // Rounded rectangular base. A single inscribed cylinder misses the corners
      // and pushes objects away from the straight front and rear edges.
      const r = 0.009;
      add([w - 2 * r, h, d]);
      for (const side of [-1, 1]) {
        add([r, h, d - 2 * r], [(side * (w - r)) / 2, 0, 0]);
        for (const end of [-1, 1])
          add([2 * r, h, 2 * r], [side * (w / 2 - r), 0, end * (d / 2 - r)], 'y');
      }
      break;
    }
    case 'link': {
      const end = spec.span / 2,
        mid = spec.span - 0.08,
        t = cheekThickness;
      for (const side of [-1, 1]) {
        const x = (side * (w - t)) / 2;
        // Cheeks are pierced along the middle. Preserve the through channel
        // and the narrower necks near each pivot.
        for (const sign of [-1, 1]) {
          add([t, mid, 0.007], [x, 0, sign * 0.0085]);
          add([t, 0.009, 0.01], [x, sign * (mid / 2 - 0.0045), 0]);
          add([t, 0.04, 0.008], [x, sign * (end - 0.02), 0]);
          pin(0.016, t, [x, sign * end, 0]);
        }
      }
      boxes(braces(w, spec.span));
      break;
    }
    case 'joint':
      boxes(jointHousing(w, h, d));
      pin(h * 0.3, w);
      for (const x of [-w / 2 + 0.0017, w / 2 - 0.0017]) pin(h, 0.0034, [x, 0, 0]);
      break;
    case 'hinge-pin':
      pin(h, w);
      break;
    case 'tie-rod':
      add([0.006, h - 0.022, 0.009]);
      for (const y of [-(h - 0.012) / 2, (h - 0.012) / 2]) pin(0.012, 0.01, [0, y, 0]);
      break;
    case 'yaw-wrist':
      add([w, h * 0.7, d], [0, h * 0.15, 0]);
      add([w, 0.007, w], [0, -h / 2 + 0.0035, 0], 'y');
      add([w * 0.76, 0.01, w * 0.76], [0, -h / 2 + 0.005, 0], 'y');
      break;
    case 'gripper-body':
      boxes(gripperHousing(w, h, d));
      break;
    case 'pen-holder':
      add([w, h, d * 0.43], [0, 0, d * 0.285]);
      for (const y of [-h * 0.32, h * 0.32]) {
        add([0.0178, 0.0046, 0.0178], [0, y, 0], 'y');
        add([0.011, 0.006, 0.009], [0.0085, y, 0.002]);
      }
      break;
    case 'optical-module':
      boxes(opticalModule(w, h, d));
      break;
    case 'roll-belt': {
      // Both belt strands are tangent to the pulleys. Leave the gap open.
      const { left, right, large, small, thickness } = belt;
      const span = right - left,
        tilt = Math.asin((large - small) / span),
        radius = (large + small - thickness) / 2;
      for (const [x, r] of [
        [left, large],
        [right, small],
      ])
        add([2 * r, h, 2 * r], [x, 0, 0], 'y');
      for (const side of [-1, 1])
        add(
          [span * Math.cos(tilt), h, thickness],
          [(left + right) / 2 + radius * Math.sin(tilt), 0, side * radius * Math.cos(tilt)],
          undefined,
          new THREE.Quaternion().setFromAxisAngle(axisY, side * tilt),
        );
      break;
    }
    case 'turret':
    case 'roll-bearing':
    case 'roll-wrist':
    case 'roll-shaft':
    case 'roll-output':
    case 'suction-neck':
    case 'suction-cup':
    case 'pen-shaft':
    case 'pen-tip':
      add(spec.size, undefined, 'y');
      break;
    default:
      add(spec.size);
  }
  return pieces;
}

// The solver reuses a shape by id. Tool and profile changes must replace it,
// while angles, jaw opening and sensor switches merely move or remove parts.
const contactTemplates = new Map();
export function getManipulatorContacts(robot, pose = getManipulatorPose(robot)) {
  if (!pose) return [];
  const prefix = pose.arm.kind + ':' + pose.arm.profile + ':';
  const contacts = [],
    rotation = new THREE.Quaternion(),
    point = v();
  for (const spec of getAssemblyParts(robot, pose)) {
    const key = spec.id + ':' + prefix + spec.style;
    if (!contactTemplates.has(key)) contactTemplates.set(key, localContacts(spec, key));
    rotation.fromArray(spec.quaternion);
    for (const piece of contactTemplates.get(key)) {
      point.fromArray(piece.offset).applyQuaternion(rotation);
      contacts.push({
        id: piece.id,
        part: spec.id,
        style: spec.style,
        size: piece.size,
        round: piece.round,
        center: [spec.center[0] + point.x, spec.center[1] + point.y, spec.center[2] + point.z],
        quaternion: piece.orientation
          ? rotation.clone().multiply(piece.orientation).toArray()
          : spec.quaternion,
      });
    }
  }
  return contacts;
}
function roundedPlateGeometry(width, height, depth) {
  const shape = new THREE.Shape(),
    w = width / 2 - 0.001,
    d = depth / 2 - 0.001,
    r = 0.009;
  shape.moveTo(-w + r, -d);
  shape.lineTo(w - r, -d);
  shape.quadraticCurveTo(w, -d, w, -d + r);
  shape.lineTo(w, d - r);
  shape.quadraticCurveTo(w, d, w - r, d);
  shape.lineTo(-w + r, d);
  shape.quadraticCurveTo(-w, d, -w, d - r);
  shape.lineTo(-w, -d + r);
  shape.quadraticCurveTo(-w, -d, -w + r, -d);
  for (const x of [-width * 0.38, width * 0.38])
    for (const z of [-depth * 0.36, depth * 0.36]) {
      const hole = new THREE.Path();
      hole.absarc(x, z, 0.0036, 0, Math.PI * 2, true);
      shape.holes.push(hole);
    }
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: height - 0.002,
    steps: 1,
    bevelEnabled: true,
    bevelThickness: 0.001,
    bevelSize: 0.001,
    bevelSegments: 1,
    curveSegments: 5,
  });
  geometry.rotateX(-Math.PI / 2);
  geometry.translate(0, -height / 2 + 0.001, 0);
  return geometry;
}

function forkCheekGeometry(span, thickness) {
  const end = span / 2,
    r = 0.008,
    neck = 0.004,
    halfDepth = 0.012,
    shape = new THREE.Shape();
  shape.moveTo(-r, -end);
  shape.absarc(0, -end, r, Math.PI, Math.PI * 2, false);
  shape.lineTo(neck, -end + 0.008);
  shape.lineTo(neck, -end + 0.03);
  shape.lineTo(halfDepth, -end + 0.04);
  shape.lineTo(halfDepth, end - 0.04);
  shape.lineTo(neck, end - 0.03);
  shape.lineTo(neck, end - 0.008);
  shape.lineTo(r, end);
  shape.absarc(0, end, r, 0, Math.PI, false);
  shape.lineTo(-neck, end - 0.008);
  shape.lineTo(-neck, end - 0.03);
  shape.lineTo(-halfDepth, end - 0.04);
  shape.lineTo(-halfDepth, -end + 0.04);
  shape.lineTo(-neck, -end + 0.03);
  shape.lineTo(-neck, -end + 0.008);
  shape.closePath();
  for (const y of [-end, end]) {
    const hole = new THREE.Path();
    hole.absarc(0, y, 0.00425, 0, Math.PI * 2, true);
    shape.holes.push(hole);
  }
  const lightening = new THREE.Path();
  lightening.absellipse(
    0,
    0,
    0.005,
    Math.max(0.005, (span - 0.08) / 2 - 0.009),
    0,
    Math.PI * 2,
    true,
  );
  shape.holes.push(lightening);
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    steps: 1,
    bevelEnabled: false,
    curveSegments: 8,
  });
  geometry.rotateY(Math.PI / 2);
  geometry.translate(-thickness / 2, 0, 0);
  return geometry;
}
function boredStrapGeometry(length, thickness, radius, lowerBore, upperBore = lowerBore) {
  const shape = new THREE.Shape(),
    span = length / 2,
    r = radius;
  shape.moveTo(-r, -span);
  shape.absarc(0, -span, r, Math.PI, Math.PI * 2, false);
  shape.lineTo(r, span);
  shape.absarc(0, span, r, 0, Math.PI, false);
  shape.closePath();
  for (const [y, bore] of [
    [-span, lowerBore],
    [span, upperBore],
  ]) {
    const hole = new THREE.Path();
    hole.absarc(0, y, bore, 0, Math.PI * 2, true);
    shape.holes.push(hole);
  }
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    steps: 1,
    bevelEnabled: false,
    curveSegments: 8,
  });
  geometry.rotateY(Math.PI / 2);
  geometry.translate(-thickness / 2, 0, 0);
  return geometry;
}
function flatRingGeometry(outer, inner, height) {
  const shape = new THREE.Shape();
  shape.absarc(0, 0, outer, 0, Math.PI * 2, false);
  const hole = new THREE.Path();
  hole.absarc(0, 0, inner, 0, Math.PI * 2, true);
  shape.holes.push(hole);
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: height,
    steps: 1,
    bevelEnabled: false,
    curveSegments: 16,
  });
  geometry.rotateX(Math.PI / 2);
  geometry.translate(0, height / 2, 0);
  return geometry;
}
function wristBeltGeometry() {
  const { left, right, large, small, thickness } = belt,
    alpha = Math.acos((large - small) / (right - left)),
    shape = new THREE.Shape();
  shape.moveTo(left + large * Math.cos(alpha), large * Math.sin(alpha));
  shape.lineTo(right + small * Math.cos(alpha), small * Math.sin(alpha));
  shape.absarc(right, 0, small, alpha, -alpha, true);
  shape.lineTo(left + large * Math.cos(alpha), -large * Math.sin(alpha));
  shape.absarc(left, 0, large, -alpha, alpha, true);
  shape.closePath();
  const hole = new THREE.Path(),
    a = large - thickness,
    b = small - thickness;
  hole.moveTo(left + a * Math.cos(alpha), a * Math.sin(alpha));
  hole.absarc(left, 0, a, alpha, Math.PI * 2 - alpha, false);
  hole.lineTo(right + b * Math.cos(alpha), -b * Math.sin(alpha));
  hole.absarc(right, 0, b, -alpha, alpha, false);
  hole.closePath();
  shape.holes.push(hole);
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: 0.0012,
    steps: 1,
    bevelEnabled: false,
    curveSegments: 12,
  });
  geometry.rotateX(Math.PI / 2);
  geometry.translate(0, 0.0006, 0);
  return geometry;
}

/** Real mesh geometry shares frames and envelopes with collision geometry.
 * Fasteners and housings remain bounded; only the flexible cable is cosmetic. */
export function createManipulatorModel(config, { decorative = true } = {}) {
  const group = new THREE.Group(),
    parts = new Map(),
    nodes = new Map(),
    geometries = new Map();
  const mat = (color, metalness = 0.1, roughness = 0.53) =>
    new THREE.MeshStandardMaterial({ color, roughness, metalness });
  const mats = {
    shell: mat('#ced8df', 0.2, 0.47),
    white: mat('#e6e9e7', 0.08, 0.58),
    blue: mat('#406eac', 0.28, 0.4),
    blueDark: mat('#304d77', 0.24, 0.43),
    metal: mat('#a6b0bd', 0.55, 0.33),
    lightMetal: mat('#c4ccd0', 0.46, 0.39),
    graphite: mat('#444f5c', 0.16, 0.64),
    rubber: mat('#333e47', 0.02, 0.9),
    wire: mat('#45535d', 0.04, 0.7),
    ink: mat('#4264d5'),
    brass: mat('#c3b181', 0.48),
    led: mat('#9bb1ca'),
  };
  function cached(key, make) {
    if (!geometries.has(key)) geometries.set(key, make());
    return geometries.get(key);
  }
  function mesh(parent, geometry, material, position = [0, 0, 0], edge = false, name = '') {
    const node = new THREE.Mesh(geometry, material);
    node.position.fromArray(position);
    node.name = name;
    node.castShadow = true;
    node.receiveShadow = true;
    node.userData.selection = { kind: 'robot' };
    parent.add(node);
    // The shared normal-aware feature-edge pass owns outlines. A second
    // EdgesGeometry layer here doubled lines and exposed round tessellation.
    node.userData.noFeatureEdges = !edge;
    return node;
  }
  function box(parent, w, h, d, material, position = [0, 0, 0], edge = true, r = 0.002) {
    return mesh(
      parent,
      cached(
        `b:${w}:${h}:${d}:${r}`,
        () => new RoundedBoxGeometry(w, h, d, 1, Math.min(r, w / 4, h / 4, d / 4)),
      ),
      material,
      position,
      edge,
    );
  }
  function cylinder(
    parent,
    r,
    h,
    material,
    position = [0, 0, 0],
    axis = 'y',
    edge = false,
    segments = 20,
  ) {
    const node = mesh(
      parent,
      cached(`c:${r}:${h}:${segments}`, () => new THREE.CylinderGeometry(r, r, h, segments)),
      material,
      position,
      edge,
    );
    if (axis === 'x') node.rotation.z = Math.PI / 2;
    if (axis === 'z') node.rotation.x = Math.PI / 2;
    return node;
  }
  function screw(parent, position, axis = 'x', radius = 0.0017) {
    const head = cylinder(parent, radius, 0.0012, mats.metal, position, axis, false, 6);
    head.name = 'fastener-head';
    return head;
  }
  function screwGroup(parent, positions, axis = 'x', radius = 0.0017) {
    const key = 'fasteners:' + axis + ':' + radius + ':' + positions.flat().join(',');
    const geometry = cached(key, () => {
      const pieces = positions.map((position) => {
        const g = new THREE.CylinderGeometry(radius, radius, 0.0012, 6);
        if (axis === 'x') g.rotateZ(Math.PI / 2);
        if (axis === 'z') g.rotateX(Math.PI / 2);
        g.translate(...position);
        return g;
      });
      const merged = mergeGeometries(pieces);
      for (const piece of pieces) piece.dispose();
      return merged;
    });
    return mesh(parent, geometry, mats.metal, [0, 0, 0], false, 'fastener-heads');
  }
  function flange(parent, radius, x, diameter) {
    cylinder(parent, radius, 0.003, mats.lightMetal, [x, 0, 0], 'x', true);
    cylinder(parent, radius * 0.64, 0.0032, mats.graphite, [x, 0, 0], 'x');
    cylinder(parent, radius * 0.48, 0.0034, mats.brass, [x, 0, 0], 'x', true);
    screwGroup(
      parent,
      Array.from({ length: 4 }, (_, i) => {
        const angle = Math.PI / 4 + (i * Math.PI) / 2;
        return [x + Math.sign(x) * 0.0011, Math.cos(angle) * diameter, Math.sin(angle) * diameter];
      }),
    );
  }
  const ledNodes = [];
  function housing(frame, items) {
    for (const [size, position, material, radius] of items)
      box(frame, ...size, mats[material], position, true, radius);
  }
  function buildPart(spec) {
    const frame = new THREE.Group();
    frame.name = spec.id;
    frame.userData.collisionId = spec.id;
    frame.userData.contactEnvelope = [...spec.size];
    frame.userData.selection = { kind: 'robot' };
    const [w, h, d] = spec.size;
    group.add(frame);
    nodes.set(spec.id, frame);
    parts.set(spec.id, frame);
    if (spec.style === 'base') {
      mesh(
        frame,
        cached('base-plate:' + w + ':' + h + ':' + d, () => roundedPlateGeometry(w, h - 0.0004, d)),
        mats.shell,
        [0, 0, 0],
        true,
      );
      box(frame, w * 0.72, 0.002, d * 0.73, mats.white, [0, h / 2 - 0.001, 0], true, 0.001);
      for (const x of [-w * 0.38, w * 0.38])
        for (const z of [-d * 0.36, d * 0.36]) {
          const washer = mesh(
            frame,
            cached('base-washer', () => new THREE.RingGeometry(0.0036, 0.0051, 12)),
            mats.metal,
            [x, h / 2, z],
          );
          washer.rotation.x = -Math.PI / 2;
        }
      box(
        frame,
        0.027,
        0.009,
        0.001,
        mats.graphite,
        [0.031, -0.002, d / 2 - 0.0006],
        false,
        0.0004,
      );
      box(frame, 0.011, 0.009, 0.001, mats.blue, [-0.029, -0.002, d / 2 - 0.0006], false, 0.0004);
      for (let i = 0; i < 5; i++)
        box(
          frame,
          0.001,
          0.007,
          0.011,
          mats.graphite,
          [-w / 2 + 0.0006, 0.001, (i - 2) * 0.014],
          false,
          0.0004,
        );
      parts.set('chassis', frame);
    } else if (spec.style === 'turret') {
      cylinder(frame, w / 2, h - 0.0004, mats.shell, [0, 0, 0], 'y', true, 32);
      cylinder(frame, w * 0.46, 0.005, mats.graphite, [0, -h / 2 + 0.0025, 0], 'y', true, 32);
      cylinder(frame, w * 0.4, 0.004, mats.white, [0, h / 2 - 0.002, 0], 'y', true, 24);
      for (const side of [-1, 1])
        box(frame, 0.011, h * 0.7, 0.043, mats.white, [side * 0.031, 0, 0]);
    } else if (spec.style === 'mount') {
      box(frame, w, h, d, mats.lightMetal, [0, 0, 0], true, 0.001);
    } else if (spec.style === 'hinge-pin') {
      cylinder(frame, h / 2, w, mats.lightMetal, [0, 0, 0], 'x', true, 16);
    } else if (spec.style === 'joint') {
      housing(frame, jointHousing(w, h, d));
      cylinder(frame, h * 0.15, w, mats.metal, [0, 0, 0], 'x', false, 16);
      flange(frame, h * 0.5, -w / 2 + 0.0017, h * 0.3);
      flange(frame, h * 0.5, w / 2 - 0.0017, h * 0.3);
      box(
        frame,
        w * 0.3,
        h * 0.18,
        0.0012,
        mats.blue,
        [w * 0.12, h * 0.18, d / 2 - 0.0006],
        false,
        0.0004,
      );
      for (const y of [-h * 0.24, h * 0.24]) screw(frame, [w * 0.23, y, -d / 2 + 0.0006], 'z');
    } else if (spec.style === 'link') {
      const thickness = cheekThickness,
        length = spec.span;
      for (const side of [-1, 1])
        mesh(
          frame,
          cached('fork-cheek:' + length, () => forkCheekGeometry(length, thickness)),
          side < 0 ? mats.shell : mats.blue,
          [side * (w / 2 - thickness / 2), 0, 0],
          true,
          'open-link-side',
        );
      for (const [size, position] of braces(w, length)) {
        box(frame, ...size, mats.lightMetal, position, true, 0.001);
        screwGroup(
          frame,
          [-1, 1].map((side) => [side * (w / 2 - 0.0006), position[1], position[2]]),
          'x',
          0.0017,
        );
      }
    } else if (spec.style === 'tie-rod') {
      const length = h - 0.012;
      box(frame, 0.006, length - 0.01, 0.009, mats.lightMetal, [0, 0, 0], true, 0.002);
      for (const y of [-length / 2, length / 2])
        mesh(
          frame,
          cached('parallel-rod-eye', () =>
            flatRingGeometry(0.006, 0.00325, 0.01).rotateZ(Math.PI / 2),
          ),
          mats.lightMetal,
          [0, y, 0],
          true,
          'parallel-rod-eye',
        );
    } else if (spec.style === 'coupler') {
      mesh(
        frame,
        cached('parallel-coupler', () => boredStrapGeometry(0.03, 0.008, 0.006, 0.00425, 0.00325)),
        mats.shell,
        [0, 0, 0],
        true,
        'parallel-bearing-carrier',
      );
    } else if (spec.style === 'yaw-wrist') {
      box(frame, w, h * 0.7, d, mats.shell, [0, h * 0.15, 0], true, 0.003);
      cylinder(frame, w / 2, 0.007, mats.graphite, [0, -h / 2 + 0.0035, 0], 'y', true, 24);
      cylinder(frame, w * 0.38, 0.01, mats.blue, [0, -h / 2 + 0.005, 0], 'y', true, 24);
      for (const side of [-1, 1]) flange(frame, 0.011, side * (w / 2 - 0.0018), 0.0065);
      for (const x of [-0.012, 0.012]) screw(frame, [x, h / 2 - 0.0007, 0.012], 'y');
    } else if (spec.style === 'wrist-yoke') {
      mesh(
        frame,
        cached('wrist-yoke-plate', () => boredStrapGeometry(0.028, 0.004, 0.008, 0.00425)),
        mats.lightMetal,
        [0, 0, 0],
        true,
        'tilting-wrist-yoke',
      );
    } else if (spec.style === 'roll-bearing') {
      mesh(
        frame,
        cached('wrist-output-bearing', () => flatRingGeometry(0.0285, 0.0243, 0.004)),
        mats.lightMetal,
        [0, 0, 0],
        true,
        'wrist-output-bearing',
      );
    } else if (spec.style === 'roll-wrist') {
      cylinder(frame, w / 2, h - 0.0004, mats.shell, [0, 0, 0], 'y', true, 24);
      cylinder(frame, w * 0.49, 0.004, mats.blue, [0, -h / 2 + 0.0022, 0], 'y', true, 24);
      for (let i = 0; i < 4; i++) {
        const angle = Math.PI / 4 + (i * Math.PI) / 2;
        screw(
          frame,
          [Math.sin(angle) * 0.012, h / 2 - 0.0006, Math.cos(angle) * 0.012],
          'y',
          0.0015,
        );
      }
      box(frame, 0.004, 0.005, 0.0006, mats.graphite, [0, 0.001, d / 2 - 0.0004], false, 0.0002);
    } else if (spec.style === 'roll-shaft') {
      cylinder(frame, w / 2, h, mats.metal, [0, 0, 0], 'y', true, 16);
    } else if (spec.style === 'roll-belt') {
      mesh(
        frame,
        cached('wrist-drive-belt', wristBeltGeometry),
        mats.rubber,
        [0, 0, 0],
        true,
        'wrist-drive-belt',
      );
      cylinder(frame, 0.0162, h, mats.blue, [-0.0255, 0, 0], 'y', true, 24);
      cylinder(frame, 0.0072, h, mats.blue, [0.0345, 0, 0], 'y', true, 16);
    } else if (spec.style === 'roll-output') {
      cylinder(frame, w / 2, h - 0.0004, mats.lightMetal, [0, 0, 0], 'y', true, 24);
      for (let i = 0; i < 4; i++) {
        const angle = (i * Math.PI) / 2;
        screw(frame, [Math.sin(angle) * 0.01, h / 2 - 0.0006, Math.cos(angle) * 0.01], 'y', 0.0014);
      }
      box(frame, 0.006, 0.0006, 0.004, mats.blue, [0.01, -h / 2 + 0.0003, 0], false, 0.0002);
    } else if (spec.style === 'gripper-body') {
      housing(frame, gripperHousing(w, h, d));
      cylinder(frame, 0.016, 0.004, mats.metal, [0, h / 2 - 0.002, 0], 'y', true, 20);
      for (const x of [-w * 0.39, w * 0.39]) screw(frame, [x, -h / 2 + 0.004, 0.01], 'z', 0.0014);
      for (let i = 0; i < 9; i++)
        box(
          frame,
          0.001,
          0.003,
          0.003,
          mats.graphite,
          [(i - 4) * 0.007, -h / 2 + 0.007, 0.011],
          false,
          0.0003,
        );
      // Two exposed linear guides explain how the jaws stay parallel. Their
      // bearings and drive housing lie inside the same contact envelope.
      for (const z of [-0.008, 0.008])
        cylinder(frame, 0.0018, w * 0.88, mats.lightMetal, [0, -0.012, z], 'x', false, 12).name =
          'gripper-linear-guide';
      ledNodes.push(
        box(frame, 0.006, 0.003, 0.001, mats.led, [0, 0.006, d / 2 - 0.0005], false, 0.0003),
      );
    } else if (spec.style === 'finger') {
      box(frame, w - 0.0008, h, d, mats.lightMetal, [0, 0, 0], true, 0.002);
      box(
        frame,
        0.0013,
        0.028,
        d * 0.86,
        mats.rubber,
        [-spec.side * (w / 2 - 0.0008), -0.015, 0],
        true,
        0.0006,
      );
      for (const y of [-0.023, -0.019, -0.015, -0.011, -0.007])
        box(
          frame,
          0.0015,
          0.0006,
          d * 0.8,
          mats.graphite,
          [-spec.side * (w / 2 - 0.00075), y, 0],
          false,
          0.0002,
        );
      screw(frame, [spec.side * (w / 2 - 0.00065), 0.022, 0], 'x', 0.0016);
    } else if (spec.style === 'suction-body') {
      box(frame, w, h - 0.0004, d, mats.white, [0, 0, 0], true, 0.004);
      cylinder(frame, 0.01, 0.012, mats.blue, [0, -h / 2 + 0.006, 0], 'y', true, 16);
      cylinder(frame, 0.006, 0.007, mats.brass, [w / 2 - 0.0035, 0.004, 0], 'x', true, 12);
      ledNodes.push(
        box(frame, 0.006, 0.004, 0.001, mats.led, [0, 0.003, d / 2 - 0.0005], false, 0.0003),
      );
      for (const x of [-0.009, 0.009]) screw(frame, [x, h / 2 - 0.0007, 0.007], 'y');
    } else if (spec.style === 'suction-neck') {
      cylinder(frame, w / 2 - 0.0002, h, mats.brass, [0, 0, 0], 'y', true, 16);
      cylinder(frame, w / 2, h * 0.18, mats.lightMetal, [0, h * 0.28, 0], 'y', true, 12);
    } else if (spec.style === 'suction-cup') {
      const profile = [
        [0.01, -0.0075],
        [0.012, -0.0065],
        [0.01, -0.004],
        [0.007, -0.002],
        [0.01, 0.0005],
        [0.006, 0.003],
        [0.005, 0.0075],
        [0.0035, 0.0075],
        [0.004, 0.003],
        [0.006, -0.002],
        [0.009, -0.0045],
        [0.01, -0.0055],
        [0.01, -0.0075],
      ].map(([x, y]) => new THREE.Vector2((x * 2) / 3, y));
      mesh(
        frame,
        cached('bellows-cup', () => new THREE.LatheGeometry(profile, 20)),
        mats.blue,
        [0, 0, 0],
        true,
      );
    } else if (spec.style === 'pen-holder') {
      box(frame, w, h, d * 0.43, mats.shell, [0, 0, d * 0.285], true, 0.003);
      for (const y of [-h * 0.32, h * 0.32]) {
        const ring = mesh(
          frame,
          cached('pen-clamp', () => new THREE.TorusGeometry(0.0066, 0.0023, 6, 16)),
          mats.lightMetal,
          [0, y, 0],
          true,
        );
        ring.rotation.x = Math.PI / 2;
        box(frame, 0.011, 0.006, 0.009, mats.blue, [0.0085, y, 0.002], true, 0.001);
        screw(frame, [w / 2 - 0.0007, y, 0.002], 'x', 0.0018);
      }
      ledNodes.push(
        box(frame, 0.005, 0.003, 0.001, mats.led, [0, 0.005, d / 2 - 0.0005], false, 0.0003),
      );
    } else if (spec.style === 'pen-shaft') {
      cylinder(frame, w / 2 - 0.00015, h, mats.ink, [0, 0, 0], 'y', true, 12);
      cylinder(frame, w / 2, 0.009, mats.white, [0, h / 2 - 0.0045, 0], 'y', false, 12);
      cylinder(frame, w / 2, 0.006, mats.lightMetal, [0, -h / 2 + 0.003, 0], 'y', true, 12);
    } else if (spec.style === 'pen-tip')
      mesh(
        frame,
        cached('pen-nib', () => new THREE.CylinderGeometry(0.001, 0.0001, 0.008, 12)),
        mats.graphite,
        [0, 0, 0],
        false,
      );
    else if (spec.style === 'optical-module') {
      housing(frame, opticalModule(w, h, d));
      for (const x of [-0.003, 0.003])
        cylinder(
          frame,
          0.0018,
          0.0003,
          spec.sensorKind === 'color' ? mats.white : mats.led,
          [x, -h / 2 + 0.00015, 0],
          'y',
          false,
          12,
        ).name = 'arm-' + spec.sensorKind + '-optical-port';
      for (const x of [-w * 0.4, w * 0.4]) screw(frame, [x, h / 2 - 0.0006, 0], 'y', 0.0013);
      frame.userData.sensorKind = spec.sensorKind;
    }
    return frame;
  }
  const cableGroup = new THREE.Group();
  cableGroup.name = 'arm-cable-harness';
  cableGroup.userData.decorative = true;
  group.add(cableGroup);
  const cable = decorative
    ? new THREE.InstancedMesh(new THREE.CylinderGeometry(0.0021, 0.0021, 1, 6), mats.wire, 16)
    : null;
  const segment = new THREE.Object3D();
  const start = new THREE.Vector3(),
    end = new THREE.Vector3(),
    direction = new THREE.Vector3();
  if (cable) {
    cable.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    cable.castShadow = cable.receiveShadow = true;
    cable.userData.decorative = cable.userData.noFeatureEdges = true;
    cableGroup.add(cable);
  }
  let modelKey = '';
  function update(state) {
    const robot = state?.robot || config,
      p = getManipulatorPose(robot);
    if (!p) return;
    const specs = getAssemblyParts(robot, p),
      key =
        p.arm.kind +
        ':' +
        p.arm.profile +
        ':' +
        p.arm.tool +
        ':' +
        p.arm.sensors.distance +
        ':' +
        p.arm.sensors.color;
    if (key !== modelKey) {
      for (const node of nodes.values()) group.remove(node);
      nodes.clear();
      parts.clear();
      ledNodes.length = 0;
      for (const spec of specs) buildPart(spec);
      modelKey = key;
    }
    for (const spec of specs) {
      const frame = nodes.get(spec.id);
      frame.position.fromArray(spec.center);
      frame.quaternion.fromArray(spec.quaternion);
    }
    const off = (point, x, y, z) => point.clone().add(v(x, y, z).applyQuaternion(p.rotation));
    const spans = decorative
      ? [
          [off(p.base, -0.042, 0.012, 0.017), off(p.elbow, -0.041, 0.012, 0.016)],
          [off(p.elbow, -0.04, 0.01, 0.017), off(p.wrist, -0.03, 0.016, 0.018)],
        ]
      : [];
    spans.forEach(([a, b], index) => {
      const bend = v(-0.009, 0.026, 0.013).applyQuaternion(p.rotation),
        curve = new THREE.CubicBezierCurve3(
          a,
          a.clone().lerp(b, 0.25).add(bend),
          a.clone().lerp(b, 0.75).add(bend),
          b,
        );
      curve.getPoint(0, start);
      for (let i = 0; i < 8; i++) {
        curve.getPoint((i + 1) / 8, end);
        segment.position.copy(start).lerp(end, 0.5);
        direction.subVectors(end, start);
        segment.scale.y = direction.length();
        segment.quaternion.setFromUnitVectors(axisY, direction.normalize());
        segment.updateMatrix();
        cable.setMatrixAt(index * 8 + i, segment.matrix);
        start.copy(end);
      }
    });
    if (cable) {
      cable.instanceMatrix.needsUpdate = true;
      cable.computeBoundingBox();
      cable.computeBoundingSphere();
    }
    const engaged = p.arm.tool === 'gripper' ? p.arm.targetGripper < 0.15 : p.arm.toolActive;
    mats.led.color.set(engaged ? '#54ac9a' : '#9bb1ca');

    group.name = 'stationary-' + p.arm.kind + '-' + p.arm.profile;
    group.userData.manipulator = true;
    group.userData.manipulatorTool = p.arm.tool;
    group.userData.manipulatorProfile = p.arm.profile;
  }
  update({ robot: config, sim: {} });
  return {
    group,
    parts,
    update,
    layout: { baseY: 0, topY: 0.41, track: 0.152, wheelZ: 0 },
    manipulator: true,
  };
}
