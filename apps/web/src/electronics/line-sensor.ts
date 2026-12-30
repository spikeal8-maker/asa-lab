import type { SchematicComponent } from '../api';
import type { ProductionCatalogItem } from './production-manifest-adapter';
import type { HelpSection } from './component-information';

// An educational, rail-referenced AO equivalent, not a calibrated optical model.
// The existing 10 kΩ divider solves the voltage and load together, so no input
// is injected into an unconnected ADC and the two probes are independent.
export const LINE_SENSOR = 'line-sensor';
const profile = 'reflectance-v1';
export function isLineSensor(component: SchematicComponent | undefined | null) {
  return (
    component?.kind === 'potentiometer' && component.stateProperties?.['lineSensor'] === profile
  );
}

export function lineSensorPosition(reflectance: number) {
  return (900 - Math.max(0, Math.min(100, reflectance)) * 8) / 1000;
}

export function lineReflectance(position = 0.1) {
  return Math.round(Math.max(0, Math.min(100, (900 - position * 1000) / 8)));
}

export const lineSensorHelp: readonly HelpSection[] = [
  {
    id: 'description',
    title: 'Датчик линии',
    text: 'Чем темнее поверхность, тем меньше отражение и выше напряжение на выходе AO.',
  },
  {
    id: 'connection',
    title: 'Подключение',
    text: 'Соедините GND с землёй Arduino, +5V с питанием 5 В, AO с аналоговым входом. Для двух датчиков используйте отдельные входы A0 и A1.',
  },
  {
    id: 'usage',
    title: 'Проверка',
    text: 'Запустите моделирование и меняйте отражение. При питании 5 В без дополнительной нагрузки analogRead даёт около 102 на белом и 921 на чёрном. Для тёмной линии подойдёт условие analogRead(A0) > 512.',
  },
  {
    id: 'principle',
    title: 'Модель',
    text: 'Выход моделирует делитель 10 кОм. Сопротивление нагрузки влияет на показания. Расстояние до покрытия и ток ИК-излучателя отдельно не рассчитываются.',
  },
];

// Original ASA artwork for a generic reflective module. Dimensions match the
// 12 × 43 mm analogue footprint used by Robotics Studio, with a 2.54 mm header.
const artwork = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 43">
 <defs>
  <linearGradient id="pin"><stop stop-color="#805d24"/><stop offset=".35" stop-color="#fff5c3"/><stop offset="1" stop-color="#aa7725"/></linearGradient>
  <linearGradient id="pcb" x2="1" y2=".3"><stop stop-color="#16858a"/><stop offset="1" stop-color="#074f65"/></linearGradient>
  <radialGradient id="lens" cx=".35" cy=".27" r=".72"><stop stop-color="#e0fcff"/><stop offset=".25" stop-color="#5a9ec5"/><stop offset="1" stop-color="#17335a"/></radialGradient>
 </defs>
 <g fill="url(#pin)"><rect x="3.1" width=".72" height="5"/><rect x="5.64" width=".72" height="5"/><rect x="8.18" width=".72" height="5"/></g>
 <rect x=".1" y="4" width="11.8" height="34.5" rx="1" fill="url(#pcb)" stroke="#084455" stroke-width=".2"/>
 <path d="M3.46 8v7l-2 2v13M8.54 9v7l2 2v13M6 9v4l2 2v13" stroke="#159198" stroke-width=".35" fill="none"/>
 <rect x="2.15" y="3.05" width="7.7" height="2.3" rx=".35" fill="#192534"/>
 <g fill="#e1cf9e" stroke="#98adb0" stroke-width=".24"><circle cx="3.46" cy="6.4" r=".69"/><circle cx="6" cy="6.4" r=".69"/><circle cx="8.54" cy="6.4" r=".69"/></g>
 <g font-family="Arial,sans-serif" fill="#eaffff" text-anchor="middle" font-weight="bold">
 <g font-size="1.44"><text x="3.46" y="9.35">−</text><text x="6" y="9.35">+</text><text x="8.54" y="9.35">AO</text></g>
 <text x="6" y="13.35" font-size="1.7">LINE</text>
 </g>
 <circle cx="6" cy="18.2" r="2" fill="#b9bb9a"/><circle cx="6" cy="18.2" r="1.55" fill="#293d4d"/>
 <g fill="#c6cede"><rect x="2.25" y="22.2" width="3" height="1.56"/><rect x="6.75" y="22.2" width="3" height="1.56"/></g>
 <path d="M2.83 22.2h1.83v1.56H2.83zM7.33 22.2h1.83v1.56H7.33z" fill="#283042"/>
 <rect x=".9" y="26" width="10.2" height="10.8" rx="1.45" fill="#14202c" stroke="#7ea7ac" stroke-width=".2"/>
 <circle cx="3.78" cy="31.28" r="2.13" fill="url(#lens)"/>
 <circle cx="8.22" cy="31.28" r="2.13" fill="#040912" stroke="#425367" stroke-width=".23"/>
 <ellipse cx="7.64" cy="30.6" rx=".65" ry=".44" fill="#66687f"/>
</svg>`;
const asset = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(artwork);
const cache = new WeakMap<ProductionCatalogItem, ProductionCatalogItem>();

export function lineSensorEntry(base: ProductionCatalogItem) {
  const cached = cache.get(base);
  if (cached) return cached;
  const label = 'Датчик линии';
  const size = { width: 12, height: 43 };
  const terminals = Object.fromEntries(
    (
      [
        ['terminal-1', 'GND'],
        ['terminal-2', '+5V'],
        ['wiper', 'AO'],
      ] as const
    ).map(([id, label], i) => [
      id,
      {
        id,
        label,
        electricalRole: i === 2 ? 'analog-output' : i === 1 ? 'power' : 'ground',
        xMm: 3.46 + i * 2.54,
        yMm: 0.36,
        toleranceMm: 0.25,
      },
    ]),
  );
  const entry: ProductionCatalogItem = {
    ...base,
    familyId: LINE_SENSOR,
    familyLabel: label,
    variantId: LINE_SENSOR,
    variantLabel: label,
    subcategoryId: 'sensors',
    semanticCategory: 'sensors',
    category: 'other',
    appearsInBasic: false,
    label,
    description: lineSensorHelp[0]!.text,
    keywords: [
      'линия',
      'линии',
      'отражение',
      'датчик',
      'робот',
      'аналоговый',
      'line',
      'sensor',
      'AO',
      'ИК',
    ],
    asset,
    stateAssets: {},
    physicalSizeMm: size,
    viewBox: { x: 0, y: 0, ...size },
    terminals,
    footprint: {
      kind: 'inline',
      pitchMm: 2.54,
      pinOffsetsMm: [
        [0, 0],
        [2.54, 0],
        [5.08, 0],
      ],
    },
    defaultValue: 10000,
    defaultRotation: 0,
    defaultWiperPosition: lineSensorPosition(100),
    defaultStateProperties: { ...base.defaultStateProperties, lineSensor: profile },
    provenance: 'asa-original',
    sourceOwnerPath: '',
    sourceSha256: '',
    runtimePath: '',
    runtimeSha256: '',
    sourceFile: 'line-sensor.ts',
  };
  cache.set(base, entry);
  return entry;
}
