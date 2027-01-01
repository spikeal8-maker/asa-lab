import type { StudioDriveCalibration } from './studio-calibration.js';
import { MOTOR_LIMITS } from './world-document.js';
import { parseStudioArmProgram, type StudioArmProgram } from './studio-arm-program.js';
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
const fastenerTypes = [
  'screw8',
  'screw12',
  'screw16',
  'screw20',
  'screw30',
  'nut',
  'washer',
  'spacer10',
  'spacer20',
  'spacer30',
] as const;
interface StudioFastener {
  readonly id: string;
  readonly type: (typeof fastenerTypes)[number];
  /** Millimetres, relative to the upper face of the chassis. +Y up, -Z forward. */
  readonly x: number;
  readonly y: number;
  readonly z: number;
}
export interface StudioGripCalibration {
  readonly lining: 'studio' | 'poron240' | 'poron320' | 'poron480';
  readonly jawForceN: number;
  readonly cup: 'studio' | 'sga16';
  readonly vacuumKPa: number;
}
function parseGrip(value: unknown): StudioGripCalibration {
  const grip = record(value, ['lining', 'jawForceN', 'cup', 'vacuumKPa']);
  const { lining, cup } = grip;
  if (
    (lining !== 'studio' &&
      lining !== 'poron240' &&
      lining !== 'poron320' &&
      lining !== 'poron480') ||
    (cup !== 'studio' && cup !== 'sga16')
  )
    throw Error('Неизвестный материал захвата или тип присоски.');
  return {
    lining,
    cup,
    jawForceN: numberIn(grip.jawForceN, 0.1, 5),
    vacuumKPa: numberIn(grip.vacuumKPa, 0, 60),
  };
}
function parseDrive(value: unknown): StudioDriveCalibration {
  const o = record(value, ['motor', 'forceLimitN', 'radialNPerMm', 'surfaces']);
  const v = o.motor;
  const pair = typeof v === 'string' ? undefined : record(v, ['freeRpm', 'stallMilliNm']);
  if (!pair && v !== 'kit' && v !== 'studio') throw Error('Неизвестный привод.');
  const surfaces: NonNullable<StudioDriveCalibration['surfaces']> = {};
  if ('surfaces' in o) {
    const all = record(o.surfaces, ['smooth', 'wood', 'carpet']);
    for (const id of ['smooth', 'wood', 'carpet'] as const)
      if (Object.hasOwn(all, id)) {
        const item = record(all[id], ['grip', 'rolling', 'radialNPerMm']);
        if (!Object.keys(item).length) throw Error('Не заданы параметры шин для покрытия.');
        surfaces[id] = {
          ...('grip' in item ? { grip: numberIn(item.grip, 0, 2) } : {}),
          ...('rolling' in item ? { rolling: numberIn(item.rolling, 0, 0.2) } : {}),
          ...('radialNPerMm' in item ? { radialNPerMm: numberIn(item.radialNPerMm, 2, 100) } : {}),
        };
      }
  }
  return {
    motor:
      v === 'kit' || v === 'studio'
        ? v
        : {
            freeRpm: numberIn(pair!.freeRpm, MOTOR_LIMITS.freeRpm.min, MOTOR_LIMITS.freeRpm.max),
            stallMilliNm: numberIn(
              pair!.stallMilliNm,
              MOTOR_LIMITS.stallMilliNm.min,
              MOTOR_LIMITS.stallMilliNm.max,
            ),
          },
    ...('forceLimitN' in o ? { forceLimitN: numberIn(o.forceLimitN, 0.01, 100) } : {}),
    ...('radialNPerMm' in o ? { radialNPerMm: numberIn(o.radialNPerMm, 2, 100) } : {}),
    ...(Object.keys(surfaces).length ? { surfaces } : {}),
  };
}
export interface StudioRoverSettings {
  readonly calibration?: StudioDriveCalibration;
  readonly fittings?: readonly StudioFastener[];
  readonly parts?: Readonly<Record<string, string | null>>;
  readonly placements?: Readonly<Record<string, StudioRoverPlacement>>;
  readonly explode?: number;
  readonly lineSensorCount?: number;
  readonly servoAngle?: number;
  readonly liftKit?: 'gripper';
  readonly servoLevel?: 'lower' | 'upper';
  readonly lineSensorLayout?: 'terrain' | 'front' | 'inset' | 'narrow' | 'wide';
  readonly roundLineLayout?: 'terrain' | 'front' | 'wide' | 'near';
  readonly roundRangeMount?: 'upper' | 'under';
  readonly powerSwitchOn?: boolean;
  readonly accessoryPowerOn?: boolean;
}
interface CustomRover {
  readonly id: string;
  readonly name: string;
  readonly model: StudioRoverPreset;
  readonly settings: StudioRoverSettings;
}
interface StudioGarage {
  readonly entries: readonly CustomRover[];
  readonly active?: string;
  /** Settings of the built-in rover temporarily displaced by the active copy. */
  readonly original?: StudioRoverSettings;
}

export interface StudioAssemblyDocument {
  readonly ev3S2?: boolean;
  readonly ev3Calibration?: StudioDriveCalibration;
  readonly gripCalibration?: StudioGripCalibration;
  readonly garage?: StudioGarage;
  readonly armProgram?: StudioArmProgram;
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
function parseGarage(
  raw: unknown,
  selected: unknown,
  rovers: StudioAssemblyDocument['rovers'],
): StudioGarage {
  const value = record(raw, ['entries', 'active', 'original']);
  const invalid = () => new Error('Проверьте список своих роботов и выбранную сборку.');
  if (!Array.isArray(value.entries) || !value.entries.length || value.entries.length > 32)
    throw invalid();
  const ids = new Set<string>();
  const names = new Set<string>();
  const entries = Array.from(value.entries, (item): CustomRover => {
    const { id, name, model, settings } = record(item, ['id', 'name', 'model', 'settings']);
    if (
      typeof id !== 'string' ||
      !/^custom-[a-z0-9-]{1,48}$/.test(id) ||
      ids.has(id) ||
      typeof name !== 'string' ||
      !name.trim() ||
      name.length > 48 ||
      name.trim() !== name ||
      Array.from(name).some((char) => char.charCodeAt(0) < 32) ||
      names.has(name.toLowerCase()) ||
      (model !== 'user' && model !== 'round')
    )
      throw invalid();
    ids.add(id);
    names.add(name.toLowerCase());
    const parsed = parseStudioRover(model, settings);
    // The active settings are already materialized for the renderer and engine.
    return {
      id,
      name,
      model,
      settings: id === value.active ? (rovers?.[model] ?? parsed) : parsed,
    };
  });
  if (!('active' in value)) {
    if ('original' in value) throw invalid();
    return { entries };
  }
  const active = entries.find((entry) => entry.id === value.active);
  if (!active || active.model !== selected || !rovers?.[active.model]) throw invalid();
  return {
    entries,
    active: active.id,
    ...('original' in value ? { original: parseStudioRover(active.model, value.original) } : {}),
  };
}

export function parseStudioAssembly(value: unknown): StudioAssemblyDocument {
  const source = record(value, [
    'version',
    'selected',
    'arms',
    'rovers',
    'garage',
    'armProgram',
    'ev3S2',
    'ev3Calibration',
    'gripCalibration',
  ]);
  const { selected, version } = source;
  if ('ev3S2' in source && typeof source.ev3S2 !== 'boolean')
    throw new Error('Неверная настройка датчика S2.');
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
    ...('ev3Calibration' in source ? { ev3Calibration: parseDrive(source.ev3Calibration) } : {}),
    ...('gripCalibration' in source ? { gripCalibration: parseGrip(source.gripCalibration) } : {}),
    ...(typeof source.ev3S2 === 'boolean' ? { ev3S2: source.ev3S2 } : {}),
    arms,
    ...(Object.keys(rovers).length ? { rovers } : {}),
    ...('armProgram' in source ? { armProgram: parseStudioArmProgram(source.armProgram) } : {}),
    ...('garage' in source ? { garage: parseGarage(source.garage, selected, rovers) } : {}),
  };
}

function parseFasteners(id: StudioRoverPreset, value: unknown): StudioFastener[] {
  if (!Array.isArray(value) || value.length > 64)
    throw new Error('В сборке допускается до 64 элементов крепежа.');
  const ids = new Set<string>();
  return Array.from(value, (item) => {
    const source = record(item, ['id', 'type', 'x', 'y', 'z']);
    const { id: partId } = source;
    if (typeof partId !== 'string' || !/^m3-[1-9][0-9]{0,2}$/.test(partId) || ids.has(partId))
      throw new Error('Некорректный номер крепежа.');
    const type = fastenerTypes.find((name) => name === source.type);
    if (!type) throw new Error('Неизвестный тип крепежа.');
    ids.add(partId);
    const x = numberIn(source.x, -100, 100);
    const y = numberIn(source.y, -100, 200);
    const z = numberIn(source.z, -100, 100);
    if (id === 'round' ? Math.hypot(x, z) > 76 : Math.abs(x) > 70 || Math.abs(z) > 96)
      throw new Error('Крепёж выходит за границы шасси.');
    return { id: partId, type, x, y, z };
  });
}
function parseStudioRover(id: StudioRoverPreset, value: unknown): StudioRoverSettings {
  const layouts = {
    liftKit: ['gripper'],
    servoLevel: ['upper', 'lower'],
    lineSensorLayout: ['terrain', 'front', 'inset', 'narrow', 'wide'],
    roundLineLayout: ['terrain', 'front', 'wide', 'near'],
    roundRangeMount: ['upper', 'under'],
  };
  const flags = ['powerSwitchOn', 'accessoryPowerOn'] as const;
  const source = record(value, [
    'parts',
    'placements',
    'fittings',
    'calibration',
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
    ...('calibration' in source ? { calibration: parseDrive(source.calibration) } : {}),
    ...('fittings' in source ? { fittings: parseFasteners(id, source.fittings) } : {}),
  } as StudioRoverSettings;
}
