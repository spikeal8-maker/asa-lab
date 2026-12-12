import { robotPresetConfig, wheelPlateMounts } from './assets/studio-constructor/native.js';
import { fittingDimensions, type Fitting } from './studio-fittings';
import type { StudioRoverPreset, StudioRoverSettings } from './studio-rover';

const labels: Record<string, string> = {
  L298N: 'L298N',
  UNO: 'Arduino Uno',
  FRAME_STANDOFF: 'Стойка',
  LINE_INSET: 'Датчик линии',
  LINE_FRONT: 'Датчик линии спереди',
  RANGE_UNDER: 'Дальномер снизу',
  'M3 deck spacer': 'Стойка',
  'M3 L298N': 'L298N',
  'M3 2x18650 end mount (Keystone 1047 drawing 55.25 mm)': 'Батарейный отсек',
  'M3 range bracket': 'Дальномер',
  'M3 KY-033 front': 'KY-033 спереди',
  'M3 KY-033 near': 'KY-033 ближний',
  'M3 KY-033 wide': 'KY-033 по краям',
  'M3 terrain line module': 'Датчик линии',
  'M3 terrain centre line module': 'Центральный датчик линии',
  'M3 Uno nominal': 'Arduino Uno',
  'M3 Uno usb-opposite': 'Uno развёрнутая',
  'M3 Uno forward': 'Uno впереди',
  'M3 Uno rearward': 'Uno сзади',
  'M3 Uno left': 'Uno слева',
  'M3 Uno right': 'Uno справа',
};

export type FittingMount = Readonly<{
  x: number;
  z: number;
  label: string;
  spacer: boolean;
}>;
const mountsByPlate = new Map<string, readonly FittingMount[]>();
const mm = (value: number) => Number((value * 1000).toFixed(6));

// Both plates use 3.3 mm vertical through holes for M3. Larger locating
// clearances and the smaller encoder mounts are not fastener guides.
export function fittingMounts(
  model: StudioRoverPreset,
  settings?: StudioRoverSettings,
): readonly FittingMount[] {
  const chassis = settings?.parts?.chassis;
  const id = chassis === undefined ? robotPresetConfig(model).parts.chassis : chassis;
  if (!id) return [];
  const cached = mountsByPlate.get(id);
  if (cached) return cached;
  const mounts = wheelPlateMounts(id)
    .filter((hole) => hole.through && hole.axis === 'Y' && hole.diameter === 0.0033)
    .map(({ center, role, purpose }) => {
      const key = role ?? purpose ?? '';
      return {
        x: mm(center[0]),
        z: mm(center[2]),
        label: labels[key] ?? 'Шасси',
        spacer: key === 'FRAME_STANDOFF' || key === 'M3 deck spacer',
      };
    });
  mountsByPlate.set(id, mounts);
  return mounts;
}

const tolerance = 1e-9; // millimetres, to allow touching faces
const cos30 = Math.sqrt(3) / 2;
type Profile = (typeof fittingDimensions)[Fitting['type']];
type Section = Pick<Profile, 'shape' | 'radius' | 'bore'>;

function sectionAtTop(part: Profile, topAboveMount: number): Section {
  if (part.shaft && topAboveMount <= tolerance)
    return { shape: 'circle', radius: part.shaftRadius, bore: 0 };
  return part;
}

// The rendered hexagons share an orientation, with a corner along X. In the
// first quadrant the closest face normal is either vertical or at 30 degrees.
function intersects(a: Section, b: Section, x: number, z: number) {
  const distance = Math.hypot(x, z);
  const span = a.radius + b.radius;
  if (distance >= span - tolerance) return false;
  // Only a shaft can fit inside one of the standard M3 bores.
  if (distance + a.radius <= b.bore + tolerance || distance + b.radius <= a.bore + tolerance)
    return false;
  if (a.shape === 'circle' && b.shape === 'circle') return true;
  const slope = cos30 * x + z / 2;
  const normal = Math.max(slope, z);
  if (a.shape === 'hex' && b.shape === 'hex') return normal < cos30 * span - tolerance;

  // Circle against a hexagon. Beyond a face's endpoint, measure to its corner.
  const hex = a.shape === 'hex' ? a : b;
  const circle = a.shape === 'circle' ? a : b;
  const tangent = slope > z ? Math.abs(cos30 * z - x / 2) : x;
  const outside = Math.max(0, normal - cos30 * hex.radius);
  const overhang = Math.max(0, tangent - hex.radius / 2);
  return Math.hypot(outside, overhang) < circle.radius - tolerance;
}

export function fittingConflict(
  fittings: readonly Fitting[],
  { x, y, z, type }: Omit<Fitting, 'id'>,
  exceptId?: string,
): Fitting | undefined {
  const current = fittingDimensions[type];
  return fittings.find((item) => {
    if (item.id === exceptId) return false;
    const other = fittingDimensions[item.type];
    const bottom = Math.max(y - current.shaft, item.y - other.shaft);
    const top = Math.min(y + current.height, item.y + other.height);
    if (top - bottom <= tolerance) return false;
    // All parts are vertical. Nuts, spacers and washers have a constant
    // cross-section, and screws only widen towards the head. The highest
    // shared slice therefore covers all possible interference below it.
    return intersects(
      sectionAtTop(current, top - y),
      sectionAtTop(other, top - item.y),
      Math.abs(item.x - x),
      Math.abs(item.z - z),
    );
  });
}

export function availableMounts(
  mounts: readonly FittingMount[],
  fittings: readonly Fitting[],
  type: Fitting['type'],
  y: number,
  exceptId?: string,
) {
  return mounts.filter(({ x, z }) => !fittingConflict(fittings, { x, y, z, type }, exceptId));
}

export function nextMount(
  mounts: readonly FittingMount[],
  fittings: readonly Fitting[],
  type: Fitting['type'],
): FittingMount | undefined {
  const available = availableMounts(mounts, fittings, type, 0);
  return (
    (fittingDimensions[type].kind === 'spacer' && available.find((mount) => mount.spacer)) ||
    available[0]
  );
}

export function nearestMount(mounts: readonly FittingMount[], x: number, z: number) {
  let nearest: FittingMount | undefined;
  let distance = Infinity;
  for (const mount of mounts) {
    const next = Math.hypot(mount.x - x, mount.z - z);
    if (next < distance) {
      nearest = mount;
      distance = next;
    }
  }
  return nearest;
}
