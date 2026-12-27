import type { RoboticsWorldDocument } from '@asa-lab/robotics/world-document';
import { rearProbe, type StudioAssemblyDocument } from '@asa-lab/robotics/document';
import { floorProbe, type RoboticsWorldState } from './world';
import { driveAssembly } from './studio-dynamics';
import { ev3SensorPoint } from './studio-ev3-preview';

// Both the program and field overlay use the physical probe. An absent
// socket is undefined, a mounted sensor outside its working gap is null.
export function studioLineProbe(
  assembly: StudioAssemblyDocument,
  pose: RoboticsWorldState['pose'],
  field: Pick<RoboticsWorldDocument['field'], 'obstacles'>,
  index: number,
  chassis?: RoboticsWorldState['chassis'],
  rear = 0,
) {
  const model = assembly.selected;
  if (model === 'ev3') {
    if (index > 0 && (index !== 1 || assembly.ev3S2 === false)) return;
    if (!chassis) return ev3SensorPoint(pose, index);
    const mount = ev3SensorPoint({ xMeters: 0, yMeters: 0, headingRadians: 0 }, index);
    const point = floorProbe(pose, chassis, 0.028, field.obstacles, {
      x: mount.xMeters,
      y: mount.yMeters,
      z: 0.01,
    });
    return point ?? null;
  }
  if (model !== 'user' && model !== 'round') return;
  const rover = assembly.rovers?.[model],
    count = rover?.lineSensorCount ?? 2;
  if (index >= 3) {
    if (index >= 3 + rear) return;
    const point = floorProbe(
      pose,
      chassis,
      model === 'round' ? 0.021 : 0.0325,
      field.obstacles,
      rearProbe(rear, index, model === 'round'),
    );
    return point ?? null;
  }
  if (index >= count || rover?.parts?.lineSensor === null) return;
  const mount = driveAssembly(assembly)?.line[index];
  if (mount) {
    const point = floorProbe(
      pose,
      chassis,
      model === 'round' ? 0.021 : 0.0325,
      field.obstacles,
      mount,
    );
    return point ?? null;
  }
  const a = pose.headingRadians;
  const forward = model === 'round' ? 0.066 : 0.082;
  const side = (count - 1 - 2 * index) * 0.012;
  return {
    xMeters: pose.xMeters + Math.cos(a) * forward - Math.sin(a) * side,
    yMeters: pose.yMeters + Math.sin(a) * forward + Math.cos(a) * side,
  };
}
