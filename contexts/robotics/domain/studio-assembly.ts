/** Authored configurations explored in Studio's assembly inspector. Runtime positions,
 * cameras and the simulated robot stay in their own contracts. */
export type StudioArmPreset = 'arm-articulated' | 'arm-parallel' | 'arm-articulated-long';
export type StudioAssemblyPreset = 'user' | 'round' | 'ev3' | StudioArmPreset;

export const STUDIO_ARM_TOOLS = [
  { id: 'gripper', label: 'Захват', length: 0.096, maxMass: 0.18 },
  { id: 'suction', label: 'Присоска', length: 0.066, maxMass: 0.12 },
  { id: 'pen', label: 'Ручка', length: 0.084, maxMass: 0 },
] as const;
export type StudioArmTool = (typeof STUDIO_ARM_TOOLS)[number]['id'];

export const STUDIO_ARM_SENSORS = [
  {
    id: 'distance',
    label: 'Датчик расстояния',
    center: [-0.012, -0.027, 0.027],
    size: [0.02, 0.012, 0.008],
  },
  {
    id: 'color',
    label: 'Датчик цвета',
    center: [0.012, -0.027, 0.027],
    size: [0.02, 0.012, 0.008],
  },
] as const;
export type StudioArmSensor = (typeof STUDIO_ARM_SENSORS)[number]['id'];

const roverElectronics = [
  'Arduino Uno R3',
  'Драйвер L298N',
  'Держатель 2 × 18650',
  'Дальномер HC-SR04',
  'Аналоговый датчик линии Smart TCRT5000',
  'Макетная плата на 170 контактов',
];
const serialArm = [
  'Неподвижное основание и поворотный привод J1',
  'Шарнир и привод плеча J2',
  'Шарнир и привод локтя J3',
  'Поворотно-наклонная кисть с приводом наклона J4',
  'Привод вращения фланца J5 с ременной передачей',
];

/** Fixed parts visible in the six authored presets. Interchangeable parts are stored separately. */
export const STUDIO_ASSEMBLY_PARTS: Readonly<Record<StudioAssemblyPreset, readonly string[]>> = {
  user: [
    'Основание авторской платформы',
    'Верхний ярус и межъярусные стойки 30 мм',
    '2 мотор-редуктора TT',
    '2 колеса Ø65 мм',
    '2 оптических энкодера с дисками на валах TT',
    'Задняя поворотная опора со стойкой',
    'Крепления моторов и крепёж M3',
    ...roverElectronics,
    'Сервопривод толкателя SG90',
    'Выключатели питания и сервопривода',
  ],
  round: [
    'Круглое основание Ø160 мм',
    'Верхний ярус и межъярусные стойки 35 мм',
    '2 мотор-редуктора N20',
    '2 колеса Ø42 мм',
    '2 оптических считывателя прорезей в колёсах',
    'Задняя шаровая опора со стойкой',
    'Крепления моторов и крепёж M3',
    ...roverElectronics,
    'Выключатель питания',
  ],
  ev3: [
    'Шасси Driving Base 45544 и блок EV3',
    '2 больших мотора B/C с ведущими колёсами',
    'Задняя опора',
    'Средний мотор A с П-образной вилкой',
    'Гироскоп S2',
    'Датчик цвета S3',
    'Ультразвуковой датчик S4',
    'Кабели моторов и датчиков',
  ],
  'arm-articulated': [...serialArm, 'Плечо и предплечье 135 / 147 мм'],
  'arm-articulated-long': [...serialArm, 'Плечо и предплечье 180 / 190 мм'],
  'arm-parallel': [
    'Неподвижное основание и поворотный привод J1',
    'Привод подъёма плеча J2',
    'Привод изменения вылета J3',
    'Два параллелограмма с боковыми тягами и соединительными рычагами',
    'Поворотный фланец с приводом J4',
  ],
};

export interface StudioArmSettings {
  readonly angles: readonly number[];
  readonly gripper: number;
  readonly tool: StudioArmTool;
  readonly toolActive: boolean;
  readonly sensors?: Readonly<Partial<Record<StudioArmSensor, boolean>>>;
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
    const arm = record(saved[id], ['angles', 'tool', 'gripper', 'toolActive', 'sensors']);
    const tool = STUDIO_ARM_TOOLS.find(({ id }) => id === arm.tool);
    if (
      !Array.isArray(arm.angles) ||
      arm.angles.length !== (id === 'arm-parallel' ? 4 : 5) ||
      !tool ||
      typeof arm.toolActive !== 'boolean'
    ) {
      throw new Error('Некорректный инструмент или число суставов манипулятора.');
    }
    const sensors: Partial<Record<StudioArmSensor, boolean>> = {};
    if (Object.hasOwn(arm, 'sensors')) {
      const modules = record(
        arm.sensors,
        STUDIO_ARM_SENSORS.map(({ id }) => id),
      );
      for (const { id } of STUDIO_ARM_SENSORS) {
        if (!Object.hasOwn(modules, id)) continue;
        const installed = modules[id];
        if (typeof installed !== 'boolean') throw new Error('Некорректная настройка датчика.');
        sensors[id] = installed;
      }
    }
    arms[id] = {
      angles: Array.from(arm.angles, (angle, index) => {
        const [min, max] = limits[index]!;
        return numberIn(angle, min, max);
      }),
      tool: tool.id,
      gripper: numberIn(arm.gripper, 0, 1),
      toolActive: arm.toolActive,
      ...(Object.keys(sensors).length ? { sensors } : {}),
    };
  }
  return { version, selected: selected as StudioAssemblyPreset, arms };
}
