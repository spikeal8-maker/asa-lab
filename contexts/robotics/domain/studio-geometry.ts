import type {
  StudioAssemblyDocument,
  StudioRoverSettings,
  StudioRoverPreset,
} from './studio-assembly.js';
import { STUDIO_N20_ROBOT } from './studio-assembly.js';
import { createRoboticsWorldDocument, type RoboticsWorldDocument } from './world-document.js';

// 45544 Driving Base in the field frame, origin midway between the drive shafts.
// S4 is the ranging face. The downward-facing S3 uses the separate colour probe.
export const STUDIO_EV3_ROBOT: RoboticsWorldDocument['robot'] = {
  bodyLengthMeters: 0.236559,
  bodyWidthMeters: 0.1632,
  wheelRadiusMeters: 0.028,
  wheelWidthMeters: 0.03,
  wheelTrackMeters: 0.1312,
  sensorForwardMeters: 0.060615,
  sensorLateralMeters: 0,
  sensorHeadingRadians: 0,
};

const nominalAxleZ = { user: -0.01410570562, round: -0.0085 } as const;
function drivePositions(model: StudioRoverPreset, settings: StudioRoverSettings) {
  const left = settings.placements?.motorLeft;
  const right = settings.placements?.motorRight;
  const leftZ = left?.z ?? nominalAxleZ[model];
  const rightZ = right?.z ?? nominalAxleZ[model];
  return { left, right, leftZ, rightZ, axleZ: (leftZ + rightZ) / 2 };
}

// The field solves planar differential drive. The native CAD stores X and Z in
// metres relative to the chassis but Y as an offset above the wheel radius.
export function studioAxleError(
  model: StudioRoverPreset,
  settings?: StudioRoverSettings,
): string | null {
  if (!settings?.placements) return null;
  const { left, right, leftZ, rightZ } = drivePositions(model, settings);
  const tolerance = 1e-8;
  if (
    ['motorLeft', 'motorRight', 'wheelLeft', 'wheelRight'].some(
      (slot) => settings.parts?.[slot] === null,
    )
  )
    return null;
  for (const [part, label] of [
    [left, 'Левое'],
    [right, 'Правое'],
  ] as const) {
    const y = part?.y ?? 0;
    if (Math.abs(y) > tolerance)
      return (
        label +
        ' колесо ' +
        (y > 0 ? 'над полем' : 'ниже поверхности поля') +
        '. Задайте мотору Y = 0 мм или выровняйте приводы.'
      );
    const angle = part?.rotation ?? 0;
    if (Math.abs(Math.atan2(Math.sin(angle), Math.cos(angle))) > tolerance)
      return 'Развёрнут ведущий мотор. Выровняйте приводы в разделе «Робот».';
  }
  return Math.abs(leftZ - rightZ) > tolerance
    ? 'Колёса смещены вдоль шасси. Задайте моторам одинаковую координату Z или выровняйте приводы.'
    : null;
}

// Preserve the user's track and axle midpoint, hence also the sonar offset.
export function alignStudioAxle(
  model: StudioRoverPreset,
  settings: StudioRoverSettings,
): StudioRoverSettings {
  if (!studioAxleError(model, settings)) return settings;
  const { left, right, axleZ } = drivePositions(model, settings);
  return {
    ...settings,
    placements: {
      ...settings.placements,
      motorLeft: { ...left, y: 0, rotation: 0, z: axleZ },
      motorRight: { ...right, y: 0, rotation: 0, z: axleZ },
    },
  };
}

export function studioRobotGeometry(
  assembly: StudioAssemblyDocument,
  previous?: RoboticsWorldDocument['robot'],
): RoboticsWorldDocument['robot'] {
  const id = assembly.selected;
  if (id === 'ev3') return { ...STUDIO_EV3_ROBOT };
  const base = id === 'round' ? STUDIO_N20_ROBOT : createRoboticsWorldDocument().robot;
  // A fixed arm has no drive axle. Retain the authored world calibration for its base.
  if (id !== 'user' && id !== 'round') return previous ?? base;
  // The preset GLB and the editable assembly have the same axle, even when a switch changes.
  const settings = assembly.rovers?.[id] ?? {};
  const round = id === 'round';
  const nominalX = round ? 0.043 : 0.0363;
  const { left, right, axleZ } = drivePositions(id, settings);
  const axleX = ((left?.x ?? -nominalX) + (right?.x ?? nominalX)) / 2;
  const sensor = settings.placements?.sensor;
  const theta = sensor?.rotation ?? 0;
  const track =
    (round ? 0.114 : 0.1252) + ((right?.x ?? nominalX) - (left?.x ?? -nominalX) - 2 * nominalX);
  if (track < 0.05 || track > 0.5)
    throw new Error('Проверьте расстояние между левым и правым приводами.');
  return {
    ...base,
    bodyWidthMeters: round ? 0.16 : 0.148110762,
    wheelTrackMeters: track,
    sensorForwardMeters:
      axleZ - (sensor?.z ?? (round ? -0.065 : -0.079)) + 0.0125 * Math.cos(theta),
    sensorLateralMeters: axleX - (sensor?.x ?? 0) + 0.0125 * Math.sin(theta),
    sensorHeadingRadians: Math.atan2(Math.sin(theta), Math.cos(theta)),
  };
}
