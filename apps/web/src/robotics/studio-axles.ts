import type { StudioRoverSettings, StudioRoverPreset } from './studio-rover';
import type { RoboticsWorldState } from './world';
import type { Group, Object3D } from 'three';

export type AxleSamples = NonNullable<RoboticsWorldState['drive']>['axles'];

// Shaft centres in metres from the stock axle. Keep track and wheel bore
// tied to the original motor mounts. Wheels on neighbouring axles must clear.
export function driveLayout(id: StudioRoverPreset, settings?: StudioRoverSettings) {
  const distance = id === 'round' ? 0.05 : 0.074;
  const kit = settings?.parts?.drivePack;
  return kit?.endsWith('-6wd')
    ? [0, -distance, distance]
    : kit?.endsWith('-4wd')
      ? [0, -distance]
      : [0];
}

// Studio's original single axle CAD does not know the ASA drive kit. Keep
// the user's caster choice in the document for a reversible conversion.
export function platformSettings(settings?: StudioRoverSettings) {
  if (!settings?.parts?.drivePack && !settings?.liftKit) return settings;
  const parts = { ...settings.parts };
  // The rack replaces the front pusher. Restore the original arm on removal.
  if (settings.liftKit) parts.servo = null;
  if (parts.drivePack) {
    delete parts.drivePack;
    parts.caster = parts.casterRiser = null;
  }
  return { ...settings, parts };
}

export const driveComponent = (slot: string) =>
  /^(?:(?:motor|wheel|encoder)(?:Left|Right)|motorMounts)$/.test(slot);

export function mountAxles(root: Group, offsets: readonly number[]) {
  const extra: { source: Object3D; copy: Object3D; offset: number }[] = [];
  if (offsets.length > 1)
    for (const source of [...root.children]) {
      const slot = source.userData.slot;
      if (!driveComponent(slot)) continue;
      for (let i = 1; i < offsets.length; i++) {
        const copy = source.clone(true);
        copy.userData.axle = i;
        root.add(copy);
        extra.push({ source, copy, offset: offsets[i]! });
      }
    }
  const align = () => {
    for (const { source, copy, offset } of extra) {
      copy.position.copy(source.position);
      copy.position.z -= offset;
      copy.quaternion.copy(source.quaternion);
      copy.visible = source.visible;
      copy.updateMatrix();
    }
  };
  align();
  return align;
}

export function bindWheelPivots(root: Group) {
  const pivots = root.children.flatMap((part) => {
    const slot = part.userData.slot;
    if (slot !== 'wheelLeft' && slot !== 'wheelRight') return [];
    const spin = part.getObjectByName('spin');
    const axle: number = part.userData.axle ?? 0;
    return spin ? [{ spin, axle, left: slot === 'wheelLeft' }] : [];
  });
  return (left: number, right: number, samples?: AxleSamples) => {
    for (const pivot of pivots) {
      const shaft = samples?.[pivot.axle]?.[pivot.left ? 'left' : 'right'];
      pivot.spin.rotation.x = -(shaft ? shaft.turns * 2 * Math.PI : pivot.left ? left : right);
    }
  };
}
