// Physical inputs resolved from the active assembly, never serialized as a
// second copy of the project. Local axes are forward, left, up from the floor
// below the drive axle. Positions and extents are in metres, masses in kg.
export interface LocalPoint {
  x: number;
  y: number;
  z: number;
}
interface ContactVolume extends LocalPoint {
  length: number;
  width: number;
  height: number;
  yaw: number;
  surface?: 'box' | 'disc' | 'barrel' | 'hex';
}
export interface MassElement extends ContactVolume {
  slot: string;
  mass: number;
  // Optional compound geometry in the same axle frame. Mass and inertia
  // are always computed once from the catalogue element, never its shapes.
  contacts?: readonly ContactVolume[];
}
export interface DriveAssembly {
  /** Only simple Studio commands are normalized motor power. Arduino supplies measured RPM. */
  readonly motorSupplyVolt?: number;
  liftKit?: 'gripper';
  model: 'round' | 'user';
  mass: number;
  center: LocalPoint;
  elements: readonly MassElement[];
  caster?: LocalPoint & { radius: number };
  // Longitudinal distances from the original axle, in the same frame as the sensors.
  axleOffsets?: readonly number[];
  wheelInertia: readonly [number, number];
  rangeHeight?: number;
  line: readonly LocalPoint[];
  pusher?: LocalPoint & { yaw: number; sign: number; length: number };
}

// Diagonal approximation of the inertia tensor in the chassis frame.
// Include internal inertia as well as each part's parallel-axis term.
// A weighed assembly rescales the mass distribution uniformly.
export function assemblyInertia(input: DriveAssembly, weighedKg: number) {
  let x = 0,
    y = 0,
    z = 0;
  for (const part of input.elements) {
    const dx = part.x - input.center.x,
      dy = part.y - input.center.y,
      dz = part.z - input.center.z;
    const c = Math.cos(part.yaw) ** 2,
      s = 1 - c;
    const h = part.height ** 2 / 12;
    const l = part.length ** 2 / (part.surface === 'disc' ? 16 : 12);
    const w = part.width ** 2 / (part.surface === 'disc' ? 16 : 12);
    const m = (part.mass * weighedKg) / input.mass;
    x += m * (dy * dy + dz * dz + h + c * w + s * l);
    y += m * (dx * dx + dz * dz + h + c * l + s * w);
    z += m * (dx * dx + dy * dy + l + w);
  }
  return { x, y, z };
}
export const chassisFrameHeight = (radius: number) => Math.max(0.026, radius * 1.25);
