import { Vector3 } from 'three';
import { STUDIO_ARM_SENSORS, type StudioArmSensor } from '@asa-lab/robotics/document';
import { getManipulatorPose, type ArmConfig } from './studio-arm-model.js';
import { spatialEcho, staticEcho, type RoboticsWorldState } from './world';
import { sampleEv3Floor } from './studio-ev3-preview';
import type { RoboticsProject } from './robotics-project';

// The optical ports face local -Y. Use the same tool frame as the rendered
// modules and the same Z-up field coordinates as the contact solver.
export function readArmSensor(
  world: RoboticsProject['world'],
  state: RoboticsWorldState,
  arm: ArmConfig,
  id: StudioArmSensor,
) {
  if (!arm.sensors[id]) throw Error('Датчик манипулятора отключён.');
  const part = STUDIO_ARM_SENSORS.find((sensor) => sensor.id === id)!;
  const pose = getManipulatorPose({ manipulator: arm });
  const p = new Vector3(...part.center);
  p.y -= part.size[1] / 2;
  p.applyQuaternion(pose.toolRotation).add(pose.toolMount);
  const dir = new Vector3(0, -1, 0).applyQuaternion(pose.toolRotation);
  const c = Math.cos(state.pose.headingRadians),
    s = Math.sin(state.pose.headingRadians);
  const x = state.pose.xMeters - p.z * c + p.x * s,
    y = state.pose.yMeters - p.z * s - p.x * c;
  const dx = -dir.z * c + dir.x * s,
    dy = -dir.z * s - dir.x * c,
    dz = dir.y,
    z = p.y;
  const ray = { x, y, z, dx, dy, dz },
    origin = { xMeters: x, yMeters: y };
  const { field } = world;
  let nearest = dz < -1e-9 && z >= 0 ? -z / dz : Infinity;
  const floor = Number.isFinite(nearest)
    ? sampleEv3Floor(field, { xMeters: x + dx * nearest, yMeters: y + dy * nearest })
    : undefined;
  if (!floor || floor.kind === 'outside') nearest = Infinity;
  let color = floor && floor.kind !== 'outside' ? floor.color : '#000000';
  function hit(distance: number | null, tint?: string) {
    if (distance !== null && distance >= 0 && distance < nearest) {
      nearest = distance;
      color = tint ?? '#808080';
    }
  }
  for (const obstacle of field.obstacles) {
    const echo = staticEcho(ray, [obstacle]);
    // staticEcho also includes an infinite ground plane. Only the actual field has a colour.
    if (dz >= -1e-12 || (echo !== null && echo < -z / dz)) hit(echo, obstacle.appearance?.color);
  }
  for (const ball of field.balls) {
    const position = state.balls.find((v) => v.id === ball.id);
    if (position)
      hit(
        spatialEcho(world, origin, dx, dy, z, ball, position, position.spatial, dz),
        ball.appearance?.color,
      );
  }
  for (const body of field.bodies ?? []) {
    const position = state.bodies?.find((v) => v.id === body.id);
    if (!position) continue;
    // Without a spatial snapshot the arm table reports the bottom of the load.
    // Follow the rendered pose, including the terrain at its current location.
    const target = position.spatial
      ? body
      : {
          ...body,
          xMeters: position.xMeters,
          yMeters: position.yMeters,
          ...(position.elevationMeters !== undefined
            ? { baseHeightMeters: position.elevationMeters }
            : {}),
        };
    hit(
      spatialEcho(world, origin, dx, dy, z, target, position, position.spatial, dz),
      body.appearance?.color,
    );
  }
  const value = Number.parseInt(color.slice(1), 16);
  return {
    cm: Number.isFinite(nearest) ? nearest * 100 : 999,
    rgb: [(value >> 16) & 255, (value >> 8) & 255, value & 255] as const,
    color,
    ray,
  };
}
