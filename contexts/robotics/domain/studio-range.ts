import { measureRoboticsDistance, type RoboticsWorldState } from './world.js';
import type { RoboticsWorldDocument, StudioRangeMount } from './world-document.js';
import type { RoboticsProject } from './document.js';
import type { StudioAssemblyDocument } from './studio-assembly.js';
import type { RoboticsDistanceMeasurement } from './world.js';

/** Only the active chassis owns the sensor. An omitted slot inherits HC-SR04. */
export function usesStudioPing(project: Pick<RoboticsProject, 'studioAssembly'>): boolean {
  const assembly = project.studioAssembly;
  const model = assembly?.selected;
  return (
    (model === 'user' || model === 'round') &&
    assembly?.rovers?.[model]?.parts?.sensor === 'sensor-ping3'
  );
}

/** The field ray also serves HC-SR04, whose 4 m range is longer than PING's. */
export function pingRangeError(sample: RoboticsDistanceMeasurement): string | null {
  return sample.status === 'ok' && sample.distanceMeters >= 0.02 && sample.distanceMeters <= 3
    ? null
    : 'PING))) работает в диапазоне 2–300 см. Переместите робот или препятствие.';
}

// The generic field ray extends to 4 m. Do not expose a hit or distance that the
// installed device cannot report, even while dragging a field object.
export function studioRangeReading(
  assembly: StudioAssemblyDocument | undefined,
  sample: RoboticsDistanceMeasurement,
  circuitPing?: boolean,
): RoboticsDistanceMeasurement {
  // Explicit circuit bindings take priority over an inactive assembly, even
  // when the binding says HC-SR04 (false). Omission selects Studio hardware.
  const model = circuitPing === undefined ? assembly?.selected : undefined;
  if (
    (model === 'user' || model === 'round') &&
    assembly?.rovers?.[model]?.parts?.sensor === null
  ) {
    return { status: 'invalid', message: 'Дальномер снят', origin: null, hit: null };
  }
  if (sample.status === 'invalid') return sample;
  const ping = circuitPing ?? (assembly && usesStudioPing({ studioAssembly: assembly }));
  const error = ping && pingRangeError(sample);
  return error
    ? { status: 'out-of-range', message: error, origin: sample.origin, hit: null }
    : sample;
}

const none: readonly StudioRangeMount[] = [];
export function rangeSockets(
  world: Pick<RoboticsWorldDocument, 'rangeMounts'>,
  assembly?: StudioAssemblyDocument,
) {
  const model = assembly?.selected;
  if (!world.rangeMounts || !assembly || (model !== 'round' && model !== 'user')) return none;
  const owner = assembly.garage?.active ?? model;
  return world.rangeMounts.filter((m) => m.owner === owner);
}
export function socketReading(
  world: RoboticsWorldDocument,
  mount: StudioRangeMount,
  state?: Pick<RoboticsWorldState, 'pose' | 'bodies' | 'balls' | 'chassis'>,
): RoboticsDistanceMeasurement {
  if (!mount.enabled)
    return {
      status: 'invalid',
      origin: null,
      hit: null,
      message: 'Дальномер Д' + mount.port + ' отключён.',
    };
  const robot = {
    ...world.robot,
    sensorForwardMeters: mount.forward,
    sensorLateralMeters: mount.left,
    sensorHeadingRadians: mount.angle,
  };
  // Use the full 3D ray even at rest. This does not advance the physics clock.
  const sample = measureRoboticsDistance(
    { ...world, physicsProfile: 'rigid-body-3d-v1', robot },
    state?.pose ?? world.initialPose,
    state?.balls,
    state?.bodies,
    mount.height,
    state?.chassis,
    true,
  );
  return studioRangeReading(undefined, sample, mount.sensor === 'ping');
}

export function rearLineCount(
  world: Pick<RoboticsWorldDocument, 'rearLines'> | undefined,
  assembly?: StudioAssemblyDocument,
) {
  const model = assembly?.selected;
  if (model !== 'user' && model !== 'round') return 0;
  return (
    world?.rearLines?.find((item) => item.owner === (assembly?.garage?.active ?? model))?.count ?? 0
  );
}
// Two independent, downward facing probes on the back rail in the same
// axle frame as the range mounts. A single probe is centred.
export function rearProbe(count: number, index: number, round: boolean) {
  return {
    x: round ? -0.066 : -0.082,
    y: count === 1 ? 0 : index === 3 ? 0.024 : -0.024,
    z: 0.009,
  };
}
