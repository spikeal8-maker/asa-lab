import type { SchematicComponent } from '../api';
import type { ProductionCatalogItem } from './production-manifest-adapter';
import type { HelpSection } from './component-information';

// Both probes keep the same physical header and model identity when switching
// their output. The solver sees the actual load on the output and supply.
export const LINE_SENSOR = 'line-sensor';
export const LINE_SENSOR_DIGITAL = 'line-sensor-digital';
export const LINE_SENSOR_TYPES = [LINE_SENSOR, LINE_SENSOR_DIGITAL] as const;
type LineSensorType = (typeof LINE_SENSOR_TYPES)[number];
export const ANALOG_PROFILE = 'reflectance-v1';
export const DIGITAL_PROFILE = 'digital-v1';
export function isLineSensorType(id: string): id is LineSensorType {
  return id === LINE_SENSOR || id === LINE_SENSOR_DIGITAL;
}
export function lineSensorType(component: SchematicComponent | undefined | null) {
  if (component?.kind !== 'potentiometer') return undefined;
  const profile = component.stateProperties?.['lineSensor'];
  return profile === DIGITAL_PROFILE
    ? LINE_SENSOR_DIGITAL
    : profile === ANALOG_PROFILE
      ? LINE_SENSOR
      : undefined;
}
export function isLineSensor(component: SchematicComponent | undefined | null) {
  return lineSensorType(component) !== undefined;
}
export function lineThresholdPercent(component: SchematicComponent) {
  const threshold = component.stateProperties?.['lineThresholdPercent'];
  return typeof threshold === 'number' &&
    Number.isInteger(threshold) &&
    threshold >= 1 &&
    threshold <= 99
    ? threshold
    : 50;
}

export function lineSensorPosition(reflectance: number) {
  return (900 - Math.max(0, Math.min(100, reflectance)) * 8) / 1000;
}

export function lineReflectance(position = 0.5) {
  return Math.round(Math.max(0, Math.min(100, (900 - position * 1000) / 8)));
}

// Show the loaded, ground-referenced output. A disconnected input must not
// light the indicator just because the slider is set to a dark surface.
export function lineSensorReading(
  voltages: Readonly<Record<string, number | undefined>> | undefined,
) {
  const ground = voltages?.['terminal-1'];
  const output = voltages?.['wiper'];
  const supply = voltages?.['terminal-2'];
  const voltage = output !== undefined && ground !== undefined ? output - ground : undefined;
  const power = supply !== undefined && ground !== undefined ? supply - ground : undefined;
  const logic =
    voltage != null && power != null && power > 0.1 ? (voltage > power / 2 ? 'HIGH' : 'LOW') : '—';
  return { power, voltage, logic };
}

const analogHelp: readonly HelpSection[] = [
  {
    id: 'description',
    title: 'Датчик линии AO',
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

const digitalHelp: readonly HelpSection[] = [
  {
    id: 'description',
    title: 'Датчик линии DO',
    text: 'Если отражение ниже порога, на выходе DO высокий уровень (HIGH). При равном или большем отражении уровень низкий (LOW).',
  },
  {
    id: 'connection',
    title: 'Подключение',
    text: 'Соедините GND с землёй Arduino, +5V с питанием 5 В, DO с цифровым входом и используйте digitalRead. В сборке робота оставьте A0 и A1. Условие analogRead(A0) > 512 работает для обоих вариантов.',
  },
  {
    id: 'usage',
    title: 'Проверка',
    text: 'До запуска задайте порог от 1 до 99 %. В моделировании нажимайте «Линия» и «Фон» или меняйте отражение ползунком. При пороге 50 % проверьте переход от 49 % к 50 %.',
  },
  {
    id: 'principle',
    title: 'Модель',
    text: 'Учебная модель компаратора переключает две ветви 50 Ом и 9950 Ом. При питании 5 В без нагрузки выход даёт около 0,025 В или 4,975 В. Нагрузка меняет напряжение. Расстояние до покрытия и ток ИК-излучателя отдельно не рассчитываются.',
  },
];

export function lineSensorHelp(type: string) {
  return type === LINE_SENSOR_DIGITAL ? digitalHelp : analogHelp;
}

// Original ASA artwork for reflective modules. Dimensions match the
// 12 × 43 mm analogue footprint used by Robotics Studio, with a 2.54 mm header.
function artwork(digital: boolean) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 43">
 <defs>
  <linearGradient id="pin"><stop stop-color="#805d24"/><stop offset=".35" stop-color="#fff5c3"/><stop offset="1" stop-color="#aa7725"/></linearGradient>
  <linearGradient id="pcb" x2="1" y2=".3"><stop stop-color="${digital ? '#4566ca' : '#16858a'}"/><stop offset="1" stop-color="${digital ? '#182e67' : '#074f65'}"/></linearGradient>
  <radialGradient id="lens" cx=".35" cy=".27" r=".72"><stop stop-color="#e0fcff"/><stop offset=".25" stop-color="#5a9ec5"/><stop offset="1" stop-color="#17335a"/></radialGradient>
 </defs>
 <g fill="url(#pin)"><rect x="3.1" width=".72" height="5"/><rect x="5.64" width=".72" height="5"/><rect x="8.18" width=".72" height="5"/></g>
 <rect x=".1" y="4" width="11.8" height="34.5" rx="1" fill="url(#pcb)" stroke="#084455" stroke-width=".2"/>
 <path d="M3.46 8v7l-2 2v13M8.54 9v7l2 2v13M6 9v4l2 2v13" stroke="#159198" stroke-width=".35" fill="none"/>
 <rect x="2.15" y="3.05" width="7.7" height="2.3" rx=".35" fill="#192534"/>
 <g fill="#e1cf9e" stroke="#98adb0" stroke-width=".24"><circle cx="3.46" cy="6.4" r=".69"/><circle cx="6" cy="6.4" r=".69"/><circle cx="8.54" cy="6.4" r=".69"/></g>
 <g font-family="Arial,sans-serif" fill="#eaffff" text-anchor="middle" font-weight="bold">
 <g font-size="1.44"><text x="3.46" y="9.35">−</text><text x="6" y="9.35">+</text><text x="8.54" y="9.35">${digital ? 'DO' : 'AO'}</text></g>
 <text x="6" y="12.7" font-size="2.1">${digital ? 'DO' : 'AO'}</text>
 </g>
 ${
   digital
     ? `
 <rect x="1.3" y="14" width="6.1" height="6.1" rx=".45" fill="#1482c5" stroke="#77bded" stroke-width=".2"/>
 <circle cx="4.35" cy="17.05" r="2.24" fill="#d3d9d3"/>
 <rect x="8.2" y="15.94" width="2.78" height="2.2" rx=".3" fill="#d7e3de"/>
 <rect x="8.53" y="16.2" width="2.1" height="1.68" rx=".18" fill="#213e4c"/>
 <path d="M3.3 20.86v4.22m1.8-4.22v4.22m1.8-4.22v4.22m1.8-4.22v4.22" stroke="#bfced4" stroke-width=".9"/>
 <rect x="2.21" y="21.52" width="7.58" height="2.9" rx=".29" fill="#141d32"/>
 <circle cx="3.1" cy="22.28" r=".29" fill="#9ba8b5"/>`
     : `
 <circle cx="6" cy="18.2" r="2" fill="#b9bb9a"/><circle cx="6" cy="18.2" r="1.55" fill="#293d4d"/>
 <g fill="#c6cede"><rect x="2.25" y="22.2" width="3" height="1.56"/><rect x="6.75" y="22.2" width="3" height="1.56"/></g>
 <path d="M2.83 22.2h1.83v1.56H2.83zM7.33 22.2h1.83v1.56H7.33z" fill="#283042"/>
 `
 }
 <rect x=".9" y="26" width="10.2" height="10.8" rx="1.45" fill="#14202c" stroke="#7ea7ac" stroke-width=".2"/>
 <circle cx="3.78" cy="31.28" r="2.13" fill="url(#lens)"/>
 <circle cx="8.22" cy="31.28" r="2.13" fill="#040912" stroke="#425367" stroke-width=".23"/>
 <ellipse cx="7.64" cy="30.6" rx=".65" ry=".44" fill="#66687f"/>
</svg>`;
}
const caches = {
  [LINE_SENSOR]: new WeakMap<ProductionCatalogItem, ProductionCatalogItem>(),
  [LINE_SENSOR_DIGITAL]: new WeakMap<ProductionCatalogItem, ProductionCatalogItem>(),
};

export function lineSensorEntry(base: ProductionCatalogItem, type: LineSensorType) {
  const cache = caches[type];
  const cached = cache.get(base);
  if (cached) return cached;
  const digital = type === LINE_SENSOR_DIGITAL;
  const output = digital ? 'DO' : 'AO';
  const label = 'Датчик линии';
  const familyLabel = label + ' ' + output;
  const size = { width: 12, height: 43 };
  const terminals = Object.fromEntries(
    (
      [
        ['terminal-1', 'GND'],
        ['terminal-2', '+5V'],
        ['wiper', output],
      ] as const
    ).map(([id, label], i) => [
      id,
      {
        id,
        label,
        electricalRole:
          i === 2 ? (digital ? 'digital-output' : 'analog-output') : i === 1 ? 'power' : 'ground',
        xMm: 3.46 + i * 2.54,
        yMm: 0.36,
        toleranceMm: 0.25,
      },
    ]),
  );
  const entry: ProductionCatalogItem = {
    ...base,
    familyId: type,
    familyLabel,
    variantId: type,
    variantLabel: familyLabel,
    subcategoryId: 'sensors',
    semanticCategory: 'sensors',
    category: 'other',
    appearsInBasic: false,
    label,
    description: lineSensorHelp(type)[0]!.text,
    keywords: [
      'линия',
      'линии',
      'отражение',
      'датчик',
      'робот',
      ...(digital ? ['цифровой', 'порог', 'digital'] : ['аналоговый', 'analog']),
      'line',
      'sensor',
      output,
      'ИК',
    ],
    asset: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(artwork(digital)),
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
    defaultStateProperties: {
      ...base.defaultStateProperties,
      lineSensor: digital ? DIGITAL_PROFILE : ANALOG_PROFILE,
      ...(digital ? { lineThresholdPercent: 50 } : {}),
    },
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
