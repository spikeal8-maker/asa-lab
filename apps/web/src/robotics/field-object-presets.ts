import { fieldMaterialMass } from './studio-field-items';
import {
  createRoboticsBall,
  createRoboticsBody,
  createRoboticsWall,
  type RoboticsObjectAppearance,
  type RoboticsObjectMaterial,
  type RoboticsBall,
  type RoboticsBody,
  type RoboticsPoint,
} from '@asa-lab/robotics/world-document';

/** Example educational object sizes; not certified product or competition standards. */
export const BALL_PRESETS = [
  { id: 'pool', label: 'Для сухого бассейна · Ø 7 см', radiusMeters: 0.035, massKg: 0.012 },
  { id: 'tennis', label: 'Теннисный · Ø 6,7 см', radiusMeters: 0.0335, massKg: 0.057 },
  { id: 'practice', label: 'Мягкий игровой · Ø 12 см', radiusMeters: 0.06, massKg: 0.05 },
  { id: 'football', label: 'Большой игровой · Ø 22 см', radiusMeters: 0.11, massKg: 0.43 },
] as const;
export type BallPresetId = (typeof BALL_PRESETS)[number]['id'];

export function applyBallPreset(ball: RoboticsBall, presetId: BallPresetId): RoboticsBall {
  const preset = BALL_PRESETS.find((candidate) => candidate.id === presetId);
  if (!preset) throw new Error('Неизвестный размер мяча.');
  return { ...ball, radiusMeters: preset.radiusMeters, massKg: preset.massKg };
}

export const CAN_PRESETS = [
  {
    id: '250',
    label: 'Узкая банка · 250 мл',
    volumeLiters: 0.25,
    radiusMeters: 0.027,
    heightMeters: 0.113,
    shellKg: 0.018,
  },
  {
    id: '330',
    label: 'Обычная банка · 330 мл',
    volumeLiters: 0.33,
    radiusMeters: 0.033,
    heightMeters: 0.115,
    shellKg: 0.021,
  },
  {
    id: '500',
    label: 'Высокая банка · 500 мл',
    volumeLiters: 0.5,
    radiusMeters: 0.033,
    heightMeters: 0.168,
    shellKg: 0.026,
  },
] as const;
export type CanPresetId = (typeof CAN_PRESETS)[number]['id'];
export const CAN_FILL_PRESETS = [
  { id: 'empty', label: 'Пустая', fraction: 0 },
  { id: 'half', label: 'Наполовину', fraction: 0.5 },
  { id: 'full', label: 'Полная', fraction: 1 },
] as const;
export type CanFillId = (typeof CAN_FILL_PRESETS)[number]['id'];

export function applyCanPreset(
  body: RoboticsBody,
  presetId: CanPresetId,
  fillId: CanFillId,
): RoboticsBody {
  if (body.kind !== 'can') throw new Error('Настройки банки недоступны для этого предмета.');
  const preset = CAN_PRESETS.find((candidate) => candidate.id === presetId);
  const fill = CAN_FILL_PRESETS.find((candidate) => candidate.id === fillId);
  if (!preset || !fill) throw new Error('Неизвестный размер или заполнение банки.');
  // Density of water-like contents ~1kg/l, illustrative only. Physical solver uses massKg.
  const massKg = Math.round((preset.shellKg + preset.volumeLiters * fill.fraction) * 1000) / 1000;
  return { ...body, radiusMeters: preset.radiusMeters, heightMeters: preset.heightMeters, massKg };
}

export const CUBE_PRESETS = [
  { id: 'small', label: 'Малый кубик · 3 × 3 × 3 см', sideMeters: 0.03, massKg: 0.02 },
  { id: 'medium', label: 'Средний кубик · 5 × 5 × 5 см', sideMeters: 0.05, massKg: 0.075 },
  { id: 'large', label: 'Большой кубик · 10 × 10 × 10 см', sideMeters: 0.1, massKg: 0.25 },
] as const;
export type CubePresetId = (typeof CUBE_PRESETS)[number]['id'];

export function applyCubePreset(body: RoboticsBody, presetId: CubePresetId): RoboticsBody {
  if (body.kind !== 'box') throw new Error('Настройки кубика недоступны для этого предмета.');
  const preset = CUBE_PRESETS.find((candidate) => candidate.id === presetId);
  if (!preset) throw new Error('Неизвестный размер кубика.');
  return {
    ...body,
    widthMeters: preset.sideMeters,
    depthMeters: preset.sideMeters,
    heightMeters: preset.sideMeters,
    massKg: preset.massKg,
  };
}

export type FieldObjectKind = 'wall' | 'ball' | 'can' | 'box';

export type FieldCatalogItem = {
  kind: FieldObjectKind;
  id: string;
  label: string;
  detail: string;
  ball?: BallPresetId;
  can?: CanPresetId;
  fill?: CanFillId;
  box?: CubePresetId;
  /** Counter-clockwise field yaw of an unplaced variant, never written to the catalogue. */
  headingRadians?: number;
  /** Exact centre in field coordinates from the expanded card. */
  center?: RoboticsPoint;
  tiltXRadians?: number;
  tiltYRadians?: number;
  baseHeightMeters?: number;
  editLocked?: boolean;
  fixed?: boolean;
  studio?: StudioFieldObject;
};

type StudioFieldObject = { massKg: number; appearance: RoboticsObjectAppearance } & (
  | { kind: 'ball'; diameterMm: number }
  | { kind: 'can'; diameterMm: number; heightMm: number }
  | { kind: 'box' | 'wall'; widthMm: number; depthMm: number; heightMm: number }
);

// Studio v29 field-catalog-v9, field-properties-v10 and field-palette-v12.
// Values are the placed object's resolved mass and finish; the fixed board has
// a nominal 400 g reference but its 600 kg/m³ wood profile computes 388.8 g.
const materials = {
  pvc: { friction: 0.4, restitution: 0.12, rolling: 0.005 },
  ceramic: { friction: 0.4, restitution: 0.08, rolling: 0.003 },
  plastic: { friction: 0.3, restitution: 0.5, rolling: 0.0025 },
  felt: { friction: 0.65, restitution: 0.67, rolling: 0.018 },
  rubber: { friction: 0.85, restitution: 0.72, rolling: 0.012 },
  aluminium: { friction: 0.28, restitution: 0.12, rolling: 0.002 },
  foam: { friction: 0.72, restitution: 0.12, rolling: 0.02 },
  wood: { friction: 0.48, restitution: 0.12, rolling: 0.006 },
  clay: { friction: 0.6, restitution: 0.04, rolling: 0.01 },
  paper: { friction: 0.55, restitution: 0.04, rolling: 0.008 },
} as const;

const format = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 });
function studioBall(
  id: string,
  label: string,
  diameterMm: number,
  massG: number,
  color: string,
  material: RoboticsObjectMaterial,
): FieldCatalogItem {
  return {
    kind: 'ball',
    id,
    label,
    detail: `Ø ${format.format(diameterMm)} мм · ${format.format(massG)} г`,
    studio: {
      kind: 'ball',
      diameterMm,
      massKg: massG / 1000,
      appearance: { variantId: id, material, color },
    },
  };
}
function studioCan(volume: 330 | 500, full: boolean, color: string): FieldCatalogItem {
  const id = `can-${volume}-${full ? 'full' : 'empty'}`;
  const [diameterMm, heightMm, shellG] =
    volume === 330 ? ([66.3, 115.2, 13] as const) : ([66.2, 168, 17] as const);
  const massG = shellG + (full ? volume : 0);
  return {
    kind: 'can',
    id,
    label: `Банка ${volume} мл · ${full ? 'полная' : 'пустая'}`,
    detail: `Ø ${format.format(diameterMm)} мм · ${format.format(heightMm)} мм · ${massG} г`,
    studio: {
      kind: 'can',
      diameterMm,
      heightMm,
      massKg: massG / 1000,
      appearance: { variantId: id, color, material: 'aluminium' },
    },
  };
}
function studioRect(
  kind: 'box' | 'wall',
  id: string,
  label: string,
  widthMm: number,
  depthMm: number,
  heightMm: number,
  massG: number,
  color: string,
  material: RoboticsObjectMaterial,
): FieldCatalogItem {
  const hollow = material === 'pvc' || id === 'pedestal-10';
  const appearance: RoboticsObjectAppearance = {
    variantId: id,
    material,
    color,
    ...(hollow ? { massMode: 'auto', shellMm: 2 } : {}),
  };
  const massKg = hollow
    ? fieldMaterialMass(appearance, widthMm / 1000, depthMm / 1000, heightMm / 1000)
    : massG / 1000;
  return {
    kind,
    id,
    label,
    detail: `${widthMm} × ${depthMm} × ${heightMm} мм · ${format.format(massKg * 1000)} г`,
    studio: {
      kind,
      widthMm,
      depthMm,
      heightMm,
      massKg,
      appearance,
    },
  };
}
const STUDIO_FIELD_CATALOG: readonly FieldCatalogItem[] = [
  studioBall('ball-pool-50', 'Мяч для бассейна · 50 мм', 50, 6, '#f48d7c', 'plastic'),
  studioBall('ball-pool-70', 'Мяч для бассейна · 70 мм', 70, 9, '#69aeda', 'plastic'),
  studioBall('ball-table-tennis', 'Настольный теннис · 40 мм', 40, 2.7, '#f7f5e9', 'plastic'),
  studioBall('ball-tennis', 'Теннисный мяч · 67 мм', 67, 58, '#d5e84b', 'felt'),
  studioBall('ball-basketball-7', 'Баскетбольный мяч · № 7', 242, 600, '#c77639', 'rubber'),
  studioBall('ball-football-5', 'Футбольный мяч · № 5', 220, 430, '#eeeee7', 'rubber'),
  studioRect('box', 'foam-20', 'Лёгкий кубик · 2 см', 20, 20, 20, 0.28, '#e4ad98', 'foam'),
  studioRect('box', 'foam-30', 'Лёгкий кубик · 3 см', 30, 30, 30, 0.945, '#8cbcd9', 'foam'),
  studioRect('box', 'foam-50', 'Лёгкий кубик · 5 см', 50, 50, 50, 4.375, '#abd8cf', 'foam'),
  studioRect('box', 'block-wood', 'Деревянный брусок', 120, 60, 120, 518.4, '#c8a981', 'wood'),
  studioRect('wall', 'wall-board', 'Стенка · доска', 300, 18, 120, 388.8, '#d5dbe4', 'wood'),
  studioCan(330, false, '#8ec6d0'),
  studioCan(330, true, '#e5b56c'),
  studioCan(500, false, '#9dbacf'),
  studioCan(500, true, '#dd9d84'),
  studioRect('wall', 'ramp-30', 'Заезд / съезд · 30 см', 300, 300, 30, 400, '#f4f4ee', 'pvc'),
  studioRect('wall', 'platform-30', 'Подиум · 30 × 30 см', 300, 300, 30, 500, '#f4f4ee', 'pvc'),
  studioRect('wall', 'pedestal-10', 'Коробка · 10 × 10 см', 100, 100, 60, 180, '#d6c3a0', 'paper'),
  studioRect('wall', 'hill-30', 'Подъём и спуск · 30 см', 300, 300, 20, 400, '#f4f4ee', 'pvc'),
  studioRect('wall', 'arch-garage', 'Арка · въезд в гараж', 300, 120, 200, 500, '#f4f4ee', 'pvc'),
  studioRect(
    'box',
    'cup-inverted',
    'Кофейная чашка · вверх дном',
    102,
    72,
    55,
    116.77, // Hollow ceramic cup including its handle and foot.
    '#d9d9ce',
    'ceramic',
  ),
  studioRect('box', 'brick-solid', 'Керамический кирпич', 250, 120, 65, 3510, '#b56f54', 'clay'),
  studioRect('box', 'book-a4', 'Альбом · A4', 210, 297, 12, 320, '#af806e', 'paper'),
  studioRect('box', 'book-pocket', 'Карманная книга', 105, 165, 26, 220, '#768c77', 'paper'),
  studioRect('box', 'book-ozhegov', 'Словарь Ожегова', 130, 205, 60, 850, '#4e6384', 'paper'),
  studioRect('box', 'book-a5', 'Учебник · A5', 148, 210, 18, 350, '#79a2a0', 'paper'),
];

// Existing Lab samples remain available with their original authored calibrations.
export const FIELD_CATALOG: readonly FieldCatalogItem[] = [
  ...STUDIO_FIELD_CATALOG,
  { kind: 'ball', id: 'ball', label: 'Мяч', detail: 'Ø 120 мм' },
  { kind: 'ball', id: 'pool', label: 'Сухой бассейн', detail: 'Ø 70 мм', ball: 'pool' },
  { kind: 'ball', id: 'tennis', label: 'Теннисный', detail: 'Ø 67 мм', ball: 'tennis' },
  { kind: 'ball', id: 'football', label: 'Футбольный', detail: 'Ø 220 мм', ball: 'football' },
  { kind: 'can', id: 'can', label: 'Банка', detail: '330 мл · 40 г' },
  {
    kind: 'can',
    id: 'can-250',
    label: 'Узкая банка',
    detail: '250 мл · пустая',
    can: '250',
    fill: 'empty',
  },
  {
    kind: 'can',
    id: 'can-full',
    label: 'Полная банка',
    detail: '330 мл · полная',
    can: '330',
    fill: 'full',
  },
  {
    kind: 'can',
    id: 'can-500',
    label: 'Высокая банка',
    detail: '500 мл · пустая',
    can: '500',
    fill: 'empty',
  },
  { kind: 'wall', id: 'wall', label: 'Стена', detail: '300 × 50 мм' },
  { kind: 'box', id: 'box', label: 'Брусок', detail: '30 × 30 × 30 мм' },
  {
    kind: 'box',
    id: 'box-medium',
    label: 'Средний кубик',
    detail: '50 × 50 × 50 мм',
    box: 'medium',
  },
  {
    kind: 'box',
    id: 'box-large',
    label: 'Большой кубик',
    detail: '100 × 100 × 100 мм',
    box: 'large',
  },
];

export type FieldItemCategory = 'ball' | 'props' | 'structures' | 'books' | 'lab';
export function fieldItemCategory(item: FieldCatalogItem): FieldItemCategory {
  if (!item.studio) return 'lab';
  if (item.kind === 'ball') return 'ball';
  if (item.kind === 'wall') return 'structures';
  return item.id.startsWith('book-') ? 'books' : 'props';
}

export function buildCatalogWall(id: string, position: RoboticsPoint, variant?: FieldCatalogItem) {
  const wall = createRoboticsWall(id, position);
  const spec = variant?.studio;
  if (!variant || spec?.kind !== 'wall') return wall;
  return {
    ...wall,
    ...(variant.headingRadians !== undefined && { headingRadians: variant.headingRadians }),
    ...(variant.editLocked && { editLocked: true }),
    ...(variant.baseHeightMeters !== undefined && { baseHeightMeters: variant.baseHeightMeters }),
    label: variant.label,
    widthMeters: spec.widthMm / 1000,
    heightMeters: spec.depthMm / 1000,
    verticalHeightMeters: spec.heightMm / 1000,
    massKg: spec.massKg,
    appearance: spec.appearance,
  };
}

export function buildCatalogBall(id: string, position: RoboticsPoint, variant?: FieldCatalogItem) {
  const ball = createRoboticsBall(id, position);
  const spec = variant?.studio;
  if (variant && spec?.kind === 'ball') {
    const material = materials[spec.appearance.material];
    return {
      ...ball,
      ...(variant.editLocked && { editLocked: true }),
      ...(variant.baseHeightMeters !== undefined && { baseHeightMeters: variant.baseHeightMeters }),
      label: variant.label,
      appearance: spec.appearance,
      radiusMeters: spec.diameterMm / 2000,
      massKg: spec.massKg,
      frictionCoefficient: material.rolling,
      rollingResistanceCoefficient: material.rolling,
      restitution: material.restitution,
      contactFrictionCoefficient: material.friction,
    };
  }
  return variant?.ball ? { ...applyBallPreset(ball, variant.ball), label: variant.label } : ball;
}

export function buildCatalogBody(
  kind: 'can' | 'box',
  id: string,
  position: RoboticsPoint,
  variant?: FieldCatalogItem,
) {
  const body = createRoboticsBody(kind, id, position);
  const spec = variant?.studio;
  if (variant && spec && (spec.kind === 'box' || spec.kind === 'can') && spec.kind === kind) {
    const material = materials[spec.appearance.material];
    const common = {
      ...body,
      ...(variant.tiltXRadians !== undefined && { tiltXRadians: variant.tiltXRadians }),
      ...(variant.tiltYRadians !== undefined && { tiltYRadians: variant.tiltYRadians }),
      ...(variant.headingRadians !== undefined && { headingRadians: variant.headingRadians }),
      ...(variant.editLocked && { editLocked: true }),
      ...(variant.baseHeightMeters !== undefined && { baseHeightMeters: variant.baseHeightMeters }),
      label: variant.label,
      appearance: spec.appearance,
      heightMeters: spec.heightMm / 1000,
      massKg: spec.massKg,
      restitution: material.restitution,
      slidingFrictionCoefficient: material.friction,
      contactFrictionCoefficient: material.friction,
    };
    if (spec.kind === 'can')
      return { ...common, kind: 'can' as const, radiusMeters: spec.diameterMm / 2000 };
    return {
      ...common,
      kind: 'box' as const,
      ...(variant.fixed && { fixed: true }),
      widthMeters: spec.widthMm / 1000,
      depthMeters: spec.depthMm / 1000,
    };
  }
  if (kind === 'box' && variant?.box)
    return { ...applyCubePreset(body, variant.box), label: variant.label };
  if (kind === 'can' && variant?.can && variant.fill)
    return { ...applyCanPreset(body, variant.can, variant.fill), label: variant.label };
  return body;
}
