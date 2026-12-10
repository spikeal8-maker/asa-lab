/** Authored configurations explored in Studio's assembly inspector. Runtime positions,
 * cameras and the simulated robot stay in their own contracts. */
export type StudioArmPreset = 'arm-articulated' | 'arm-parallel' | 'arm-articulated-long';
export type StudioAssemblyPreset = 'user' | 'round' | 'ev3' | StudioArmPreset;
export interface StudioArmSettings {
  readonly angles: readonly number[];
  readonly gripper: number;
  readonly tool: 'gripper' | 'suction' | 'pen';
  readonly toolActive: boolean;
}
export interface StudioAssemblyDocument {
  readonly version: 1;
  readonly selected: StudioAssemblyPreset;
  readonly arms: Readonly<Partial<Record<StudioArmPreset, StudioArmSettings>>>;
}

const presets: readonly StudioArmPreset[] = [
  'arm-articulated',
  'arm-parallel',
  'arm-articulated-long',
];
// Original Studio v29 teaching limits, in degrees. J5 exists on serial arms only.
const limits = [
  [-90, 90],
  [0, 85],
  [-60, 85],
  [-90, 90],
  [-90, 90],
] as const;
function record(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !allowed.includes(key))
  ) {
    throw new Error('Некорректные свойства сборки робота.');
  }
  return value as Record<string, unknown>;
}
function numberIn(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error('Настройка манипулятора выходит за допустимые пределы.');
  }
  return value;
}
export function parseStudioAssembly(value: unknown): StudioAssemblyDocument {
  const source = record(value, ['version', 'selected', 'arms']);
  const { selected, version } = source;
  if (
    version !== 1 ||
    (selected !== 'user' &&
      selected !== 'round' &&
      selected !== 'ev3' &&
      !presets.includes(selected as StudioArmPreset))
  ) {
    throw new Error('Неизвестная модель или версия конфигурации робота.');
  }
  const arms: Partial<Record<StudioArmPreset, StudioArmSettings>> = {};
  const saved = record(source.arms, presets);
  for (const id of presets) {
    if (!Object.hasOwn(saved, id)) continue;
    const arm = record(saved[id], ['angles', 'tool', 'gripper', 'toolActive']);
    if (
      !Array.isArray(arm.angles) ||
      arm.angles.length !== (id === 'arm-parallel' ? 4 : 5) ||
      (arm.tool !== 'gripper' && arm.tool !== 'suction' && arm.tool !== 'pen') ||
      typeof arm.toolActive !== 'boolean'
    ) {
      throw new Error('Некорректный инструмент или число суставов манипулятора.');
    }
    arms[id] = {
      angles: Array.from(arm.angles, (angle, index) => {
        const [min, max] = limits[index]!;
        return numberIn(angle, min, max);
      }),
      tool: arm.tool,
      gripper: numberIn(arm.gripper, 0, 1),
      toolActive: arm.toolActive,
    };
  }
  return { version, selected: selected as StudioAssemblyPreset, arms };
}
