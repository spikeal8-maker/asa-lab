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

// A screw can enter a nut or spacer bore. Two screw shafts cannot
// occupy the same interval. Touching faces are valid for stacked parts.
export function fittingConflict(
  fittings: readonly Fitting[],
  { x, y, z, type }: Omit<Fitting, 'id'>,
  exceptId?: string,
): Fitting | undefined {
  const current = fittingDimensions[type];
  return fittings.find((item) => {
    if (item.id === exceptId || item.x !== x || item.z !== z) return false;
    const other = fittingDimensions[item.type];
    const bothScrews = current.shaft && other.shaft;
    const bottom = Math.max(
      y - (bothScrews ? current.shaft : 0),
      item.y - (bothScrews ? other.shaft : 0),
    );
    const top = Math.min(y + current.height, item.y + other.height);
    return top - bottom > 1e-9;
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
  return (type === 'spacer30' && available.find((mount) => mount.spacer)) || available[0];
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
