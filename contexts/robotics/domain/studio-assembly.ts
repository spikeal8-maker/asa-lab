import { roverSlots } from './studio-rover-slots.js';

/** Authored configurations explored in Studio's assembly inspector. Runtime positions,
 * cameras and the simulated robot stay in their own contracts. */
export type StudioArmPreset = 'arm-articulated' | 'arm-parallel' | 'arm-articulated-long';
// The Studio CAD is in metres. The Lab origin is on the drive axle, 8.5 mm
// ahead of the centre of the round deck.
export const STUDIO_N20_ROBOT = {
  bodyLengthMeters: 0.16,
  bodyWidthMeters: 0.16,
  wheelRadiusMeters: 0.021,
  wheelWidthMeters: 0.019,
  wheelTrackMeters: 0.114,
  sensorForwardMeters: 0.069,
  sensorLateralMeters: 0,
  sensorHeadingRadians: 0,
} as const;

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
export type StudioRoverPreset = 'user' | 'round';
export interface StudioRoverPlacement {
  readonly x?: number;
  readonly y?: number;
  readonly z?: number;
  readonly rotation?: number;
  readonly deck?: string;
}
export interface StudioRoverSettings {
  readonly parts?: Readonly<Record<string, string | null>>;
  readonly placements?: Readonly<Record<string, StudioRoverPlacement>>;
  readonly explode?: number;
  readonly lineSensorCount?: number;
  readonly servoAngle?: number;
  readonly servoLevel?: 'lower' | 'upper';
  readonly lineSensorLayout?: 'terrain' | 'front' | 'inset' | 'narrow' | 'wide';
  readonly roundLineLayout?: 'terrain' | 'front' | 'wide' | 'near';
  readonly roundRangeMount?: 'upper' | 'under';
  readonly powerSwitchOn?: boolean;
  readonly accessoryPowerOn?: boolean;
}
export interface StudioAssemblyDocument {
  readonly rovers?: Readonly<Partial<Record<StudioRoverPreset, StudioRoverSettings>>>;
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
    throw new Error('Настройка сборки выходит за допустимые пределы.');
  }
  return value;
}
export function parseStudioAssembly(value: unknown): StudioAssemblyDocument {
  const source = record(value, ['version', 'selected', 'arms', 'rovers']);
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
  const rovers: Partial<Record<StudioRoverPreset, StudioRoverSettings>> = {};
  if ('rovers' in source) {
    const savedRovers = record(source.rovers, ['user', 'round']);
    for (const id of ['user', 'round'] as const)
      if (Object.hasOwn(savedRovers, id)) rovers[id] = parseStudioRover(id, savedRovers[id]);
  }
  return {
    version,
    selected: selected as StudioAssemblyPreset,
    arms,
    ...(Object.keys(rovers).length ? { rovers } : {}),
  };
}

function parseStudioRover(id: StudioRoverPreset, value: unknown): StudioRoverSettings {
  const layouts = {
    servoLevel: ['upper', 'lower'],
    lineSensorLayout: ['terrain', 'front', 'inset', 'narrow', 'wide'],
    roundLineLayout: ['terrain', 'front', 'wide', 'near'],
    roundRangeMount: ['upper', 'under'],
  };
  const flags = ['powerSwitchOn', 'accessoryPowerOn'] as const;
  const source = record(value, [
    'parts',
    'placements',
    'explode',
    'lineSensorCount',
    'servoAngle',
    ...Object.keys(layouts),
    ...flags,
  ]);
  const slots = roverSlots[id];
  const parts: Record<string, string | null> = {};
  if ('parts' in source)
    for (const [slot, part] of Object.entries(record(source.parts, Object.keys(slots)))) {
      if (part !== null && (typeof part !== 'string' || !slots[slot]?.includes(part)))
        throw new Error('Деталь несовместима с выбранной платформой.');
      parts[slot] = part;
    }
  const placements: Record<string, StudioRoverPlacement> = {};
  if ('placements' in source)
    for (const [slot, raw] of Object.entries(record(source.placements, Object.keys(slots)))) {
      const pose = record(raw, ['x', 'y', 'z', 'rotation', 'deck']);
      for (const axis of ['x', 'y', 'z']) if (axis in pose) numberIn(pose[axis], -0.25, 0.25);
      if ('rotation' in pose) numberIn(pose.rotation, -Math.PI * 2, Math.PI * 2);
      if (
        'deck' in pose &&
        (typeof pose.deck !== 'string' ||
          !['mount', 'base', 'upper', 'underUpper', 'underside'].includes(pose.deck))
      )
        throw new Error('Неизвестный ярус крепления.');
      placements[slot] = { ...pose };
    }
  if ('explode' in source) numberIn(source.explode, 0, 1);
  if ('servoAngle' in source) numberIn(source.servoAngle, 0, 180);
  if (
    'lineSensorCount' in source &&
    (typeof source.lineSensorCount !== 'number' || ![1, 2, 3].includes(source.lineSensorCount))
  )
    throw new Error('Недопустимое число датчиков.');
  for (const flag of flags)
    if (flag in source && typeof source[flag] !== 'boolean')
      throw new Error('Некорректное положение выключателя.');
  for (const [key, allowed] of Object.entries(layouts))
    if (key in source && (typeof source[key] !== 'string' || !allowed.includes(source[key])))
      throw new Error('Неизвестная компоновка робота.');
  return {
    ...source,
    ...('parts' in source ? { parts } : {}),
    ...('placements' in source ? { placements } : {}),
  } as StudioRoverSettings;
}
