import type {
  RoboticsObjectAppearance,
  RoboticsObjectMaterial,
} from '@asa-lab/robotics/world-document';
import type { FieldCatalogItem } from './field-object-presets';

// Studio v29 material colours and solid densities (kg/m³). Contact
// coefficients come from the same Lab builders as palette placement.
export const finishes = {
  pvc: ['#f4f4ee', 1400],
  ceramic: ['#d9d9ce', 2300],
  plastic: ['#8eabc9', 1240],
  felt: ['#91a56c', 220],
  rubber: ['#63717d', 1100],
  foam: ['#abd8cf', 35],
  wood: ['#c9a474', 600],
  aluminium: ['#b8c7d3', 2700],
  clay: ['#b56f54', 1800],
  paper: ['#d6c3a0', 700],
} as const satisfies Record<RoboticsObjectMaterial, readonly [string, number]>;

// Inputs are outside dimensions in metres. Infill occupies only the cavity.
export function fieldMaterialMass(
  appearance: RoboticsObjectAppearance,
  w: number,
  d: number,
  h: number,
) {
  const { material, variantId } = appearance;
  const t = Math.min((appearance.shellMm ?? 2) / 1000, w / 2, d / 2, h / 2);
  const inside = (x: number, y: number, z: number) =>
    Math.max(0, x - 2 * t) * Math.max(0, y - 2 * t) * Math.max(0, z - 2 * t);
  let volume = w * d * h,
    inner = inside(w, d, h);
  if (variantId === 'arch-garage') {
    const leg = Math.min(0.035, w * 0.2);
    volume = 2 * leg * d * h * 0.78 + w * d * h * 0.22;
    inner = 2 * inside(leg, d, h * 0.78) + inside(w, d, h * 0.22);
  } else if (variantId === 'ramp-30' || variantId === 'hill-30') {
    const perimeter =
      variantId === 'hill-30' ? d + 2 * Math.hypot(h, d / 2) : d + h + Math.hypot(h, d);
    volume /= 2;
    inner =
      ((Math.max(0, w - 2 * t) * d * h) / 2) * Math.max(0, 1 - (t * perimeter) / (d * h)) ** 2;
  }
  const fill =
    material === 'plastic'
      ? (appearance.infillPercent ?? 20) / 100
      : material === 'paper' || material === 'pvc'
        ? 0
        : 1;
  return Number(
    ((volume - Math.min(volume, inner) * (1 - fill)) * finishes[material][1]).toFixed(9),
  );
}

const families = {
  ball: 'Мяч катится и отскакивает. Сравните, как меняется путь после толчка у мячей разной массы и диаметра.',
  can: 'Пустая банка легче опрокидывается. У полной к массе оболочки прибавляется один грамм на каждый миллилитр воды.',
  block:
    'Лёгкие кубики имеют готовые размеры. У деревянного бруска можно менять все три размера маркерами на поле.',
  wall: 'Неподвижная доска для ограждений. Измените длину, ширину или высоту, затем поверните вокруг центра.',
  cup: 'Перевёрнутая кофейная чашка. В расчёте массы учитываются полые стенки, кольцевая ножка и ручка.',
  platform:
    'Горизонтальная опора. Согласуйте её высоту с верхней точкой заезда. Толщина стенок влияет на расчёт массы.',
  ramp: 'Крутизна заезда зависит от высоты и длины. Поверните заезд в сторону движения робота.',
  hill: 'Вершина расположена посередине, поэтому на подъём и спуск приходится по половине длины.',
  arch: 'Увеличьте глубину арки, чтобы сделать тоннель. Проверьте высоту и ширину проёма для робота.',
  book: 'Размеры и масса заданы по образцу. Положите книгу плашмя или поверните на ребро, чтобы сделать перегородку.',
  brick: 'Полнотелый кирпич. Расчётная масса зависит от плотности выбранного материала.',
};
export const itemFamilies = Object.keys(families);
export function itemFamily(id: string): keyof typeof families {
  if (id.startsWith('foam-')) return 'block';
  if (id === 'pedestal-10') return 'platform';
  const prefix = id.split('-')[0]!;
  return Object.prototype.hasOwnProperty.call(families, prefix)
    ? (prefix as keyof typeof families)
    : 'block';
}
export const fieldItemNote = (id: string) => families[itemFamily(id)];

// Keep the explanation tied to the same choices as the mass editor. A saved
// sample without a mass mode may have been weighed before it was imported.
export function fieldMassNote(id: string, finish: RoboticsObjectAppearance, editable: boolean) {
  if (finish.massMode === 'manual')
    return 'Масса задана вручную. При изменении размера она сохранится. Смена материала вернёт автоматический расчёт.';
  if (id.startsWith('can-')) {
    const fill = id.endsWith('-full') ? (id.startsWith('can-330') ? 330 : 500) : 0;
    return fill
      ? `Масса оболочки зависит от материала. Вода добавляет ${fill} г.`
      : 'Пустая банка. Учитывается только масса оболочки.';
  }
  if (!editable)
    return 'За основу взята масса образца. При смене материала она пересчитывается по отношению плотностей.';
  if (!finish.massMode)
    return 'Используется масса образца. При изменении размеров сохраняется средняя плотность.';
  const shell = (finish.shellMm ?? 2).toLocaleString('ru-RU');
  if (finish.material === 'plastic')
    return `Толщина оболочки до ${shell} мм. Заполнение внутреннего объёма — ${(finish.infillPercent ?? 20).toLocaleString('ru-RU')} %.`;
  if (finish.material === 'paper' || finish.material === 'pvc')
    return `Внутри полость. В расчёт входят стенки толщиной до ${shell} мм.`;
  return 'Масса рассчитана по объёму детали и плотности материала.';
}

export function slopeDegrees(id: string, depth: number, height: number) {
  if (id !== 'ramp-30' && id !== 'hill-30') return undefined;
  return (Math.atan2(height, id === 'hill-30' ? depth / 2 : depth) * 180) / Math.PI;
}

// v29 uses the reference sample for balls and books, and changes only the
// shell density for cans. Repeated finish changes never compound rounding.
export function sampleMass(item: FieldCatalogItem, material: RoboticsObjectMaterial) {
  const sample = item.studio!;
  const water = item.id.endsWith('-full') ? (item.id.startsWith('can-330') ? 0.33 : 0.5) : 0;
  const ratio = finishes[material][1] / finishes[sample.appearance.material][1];
  return Math.max(
    material === 'foam' ? 0.0001 : 0.001,
    Number(((sample.massKg - water) * ratio + water).toFixed(9)),
  );
}
