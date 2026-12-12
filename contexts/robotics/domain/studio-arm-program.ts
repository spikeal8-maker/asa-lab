import type {
  StudioArmPreset,
  StudioArmSettings,
  StudioAssemblyDocument,
} from './studio-assembly.js';

interface ArmPose {
  readonly angles: readonly number[];
  readonly gripper: number;
  readonly toolActive: boolean;
  readonly durationMs: number;
}

/** Joint-space trajectories stay with their own mechanism, even while a rover is selected. */
export type StudioArmProgram = Readonly<Partial<Record<StudioArmPreset, readonly ArmPose[]>>>;

const models: readonly StudioArmPreset[] = [
  'arm-articulated',
  'arm-parallel',
  'arm-articulated-long',
];
const limits = [
  [-90, 90],
  [0, 85],
  [-60, 85],
  [-90, 90],
  [-90, 90],
] as const;

function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !keys.includes(key))
  )
    throw new Error('Проверьте состав программы манипулятора.');
  return value as Record<string, unknown>;
}

function bounded(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
    throw new Error('Параметр позы манипулятора вне допустимых пределов.');
  return value;
}

function readStep(raw: unknown, id: StudioArmPreset): ArmPose {
  const step = object(raw, ['angles', 'gripper', 'toolActive', 'durationMs']);
  if (
    !Array.isArray(step.angles) ||
    step.angles.length !== (id === 'arm-parallel' ? 4 : 5) ||
    typeof step.toolActive !== 'boolean' ||
    !Number.isInteger(step.durationMs)
  )
    throw new Error('Проверьте число осей, состояние инструмента и длительность шага.');
  return {
    angles: Array.from(step.angles, (angle: unknown, index) => {
      const [min, max] = limits[index]!;
      return bounded(angle, min, max);
    }),
    gripper: bounded(step.gripper, 0, 1),
    toolActive: step.toolActive,
    durationMs: bounded(step.durationMs, 100, 10000),
  };
}

export function parseStudioArmProgram(value: unknown): StudioArmProgram {
  const source = object(value, models);
  const tracks: Partial<Record<StudioArmPreset, readonly ArmPose[]>> = {};
  for (const id of models) {
    if (!Object.hasOwn(source, id)) continue;
    const steps = source[id];
    if (!Array.isArray(steps) || steps.length > 40)
      throw new Error('Программа допускает до 40 поз на модель.');
    const track = Array.from(steps, (raw: unknown) => readStep(raw, id));
    if (track.reduce((sum, pose) => sum + pose.durationMs, 0) > 40000)
      throw new Error('Общая длительность программы превышает 40 секунд.');
    tracks[id] = track;
  }
  return tracks;
}

/** Sample by absolute simulation time. Never accumulate wall-clock deltas or write live poses to the saved document. */
export function createStudioArmPlayback(
  assembly: StudioAssemblyDocument,
): (elapsedSeconds: number) => { assembly: StudioAssemblyDocument; finished: boolean } {
  const id = assembly.selected;
  if (id !== 'arm-parallel' && id !== 'arm-articulated' && id !== 'arm-articulated-long')
    throw new Error('Выберите манипулятор для выполнения программы поз.');
  const track = parseStudioArmProgram(assembly.armProgram ?? {})[id];
  if (!track?.length) throw new Error('Во вкладке «Код» добавьте хотя бы одну позу манипулятора.');
  const initial: StudioArmSettings = assembly.arms[id] ?? {
    angles: id === 'arm-parallel' ? [0, 35, 20, 0] : [0, 35, 70, 0, 0],
    gripper: 0.65,
    tool: 'gripper',
    toolActive: false,
  };
  const origin = readStep(
    {
      angles: initial.angles,
      gripper: initial.gripper,
      toolActive: initial.toolActive,
      durationMs: 100,
    },
    id,
  );
  return (elapsedSeconds: number) => {
    if (!Number.isFinite(elapsedSeconds) || elapsedSeconds < 0)
      throw new Error('Некорректное время программы манипулятора.');
    let time = Math.min(elapsedSeconds, 40) * 1000;
    let from = origin;
    for (const to of track) {
      if (time >= to.durationMs) {
        time -= to.durationMs;
        from = to;
        continue;
      }
      // Smoothstep starts and stops with zero angular velocity at each taught pose.
      const t = time / to.durationMs;
      const weight = t * t * (3 - 2 * t);
      const mix = (a: number, b: number) => a + (b - a) * weight;
      const pose: StudioArmSettings = {
        ...initial,
        angles: from.angles.map((a, i) => mix(a, to.angles[i]!)),
        gripper: mix(from.gripper, to.gripper),
        toolActive: from.toolActive,
      };
      return { assembly: { ...assembly, arms: { ...assembly.arms, [id]: pose } }, finished: false };
    }
    const pose: StudioArmSettings = {
      ...initial,
      angles: from.angles,
      gripper: from.gripper,
      toolActive: from.toolActive,
    };
    return { assembly: { ...assembly, arms: { ...assembly.arms, [id]: pose } }, finished: true };
  };
}
