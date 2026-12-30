import { liIonHolders, lithiumGeometry } from './li-ion-holder';
import {
  isLineSensorType,
  lineSensorType,
  LINE_SENSOR_TYPES,
  lineSensorEntry,
} from './line-sensor';
import { switchSelectedTerminal } from '@asa-lab/electronics/rendering';
import type { ComponentKind, SchematicComponent, Terminal } from '../api';
import {
  defaultProductionType,
  ownerCatalogItems,
  productionCatalogEntry,
  type ProductionCatalogItem,
} from './production-manifest-adapter';
import {
  ordinaryLedAsset,
  ordinaryLedState,
  physicalToWorld,
  WORLD_UNITS_PER_MM,
  type OrdinaryLedColour,
  type OrdinaryLedFault,
} from './production-asset-contracts';

export type ComponentCategory =
  | 'basic'
  | 'all'
  | 'power'
  | 'prototyping'
  | 'passives'
  | 'semiconductors'
  | 'input'
  | 'output'
  | 'sensors'
  | 'motors'
  | 'controllers'
  | 'instruments'
  | 'preview';

export type SemanticComponentCategory = Exclude<ComponentCategory, 'basic' | 'all' | 'preview'>;
export type CatalogTier = 'core' | 'supported' | 'preview';
export type CatalogEntry = ProductionCatalogItem;
/** Catalog identity shared by the derived two-contact renderer and hit routing. */
export const SPST_COMPONENT_TYPE = 'switch-spst';
export type ComponentVisualState =
  'default' | 'off' | 'lit' | 'reverse' | 'overcurrent' | 'burned' | 'pressed' | 'on';

const RGB_PIN_LAYOUTS: Readonly<Record<string, readonly string[]>> = {
  RCBG: ['red', 'common', 'blue', 'green'],
  RCGB: ['red', 'common', 'green', 'blue'],
  BRCG: ['blue', 'red', 'common', 'green'],
};

function stableTrig(value: number): number {
  if (Math.abs(value) < 1e-12) return 0;
  if (Math.abs(value - 1) < 1e-12) return 1;
  if (Math.abs(value + 1) < 1e-12) return -1;
  return value;
}

export interface CatalogVariant {
  readonly variantId: string;
  readonly variantLabel: string;
  readonly componentTypeId: string;
  readonly entry: CatalogEntry;
  readonly enabled: boolean;
  readonly blockReason: string | null;
}

export interface ComponentFamily {
  readonly familyId: string;
  readonly familyLabel: string;
  readonly categoryId: SemanticComponentCategory;
  readonly subcategoryId: string;
  readonly catalogTier: CatalogTier;
  readonly catalogOrder: number;
  readonly defaultVariantId: string;
  readonly variants: readonly CatalogVariant[];
  readonly searchAliases: readonly string[];
  readonly simulationStatus: 'supported' | 'not_yet_supported';
  readonly assetProvenance: readonly string[];
  readonly enabled: boolean;
  readonly appearsInBasic: boolean;
  readonly blockReason: string | null;
}

export const CATEGORY_OPTIONS: readonly {
  readonly id: ComponentCategory;
  readonly label: string;
}[] = [
  { id: 'basic', label: 'Основные' },
  { id: 'all', label: 'Все компоненты' },
  { id: 'power', label: 'Питание' },
  { id: 'prototyping', label: 'Макетки и монтаж' },
  { id: 'passives', label: 'Пассивные' },
  { id: 'semiconductors', label: 'Полупроводники' },
  { id: 'input', label: 'Ввод и управление' },
  { id: 'output', label: 'Вывод и индикация' },
  { id: 'sensors', label: 'Датчики' },
  { id: 'motors', label: 'Двигатели и приводы' },
  { id: 'controllers', label: 'Контроллеры' },
  { id: 'instruments', label: 'Приборы' },
  { id: 'preview', label: 'В разработке' },
];

export const CATEGORY_LABELS: Readonly<Record<ComponentCategory, string>> = Object.fromEntries(
  CATEGORY_OPTIONS.map((category) => [category.id, category.label]),
) as Readonly<Record<ComponentCategory, string>>;

// Tinkercad's Basic drawer is the visual reference for discoverability. Keep
// every confirmed owner family in the same relative order as the reference.
// Reference-only parts without confirmed owner SVGs are not invented here;
// they remain missing until their audited assets enter the owner manifest.
export const TINKERCAD_BASIC_FAMILY_ORDER = [
  'resistor',
  'led',
  'button',
  'potentiometer',
  'capacitor',
  'spdt-switch',
  'spst-switch',
  'battery-9v',
  'battery-3v',
  'battery-holder-aa',
  'breadboard',
  'seven-segment',
  'arduino-uno',
  'vibration-motor',
  'dc-motor',
  'servo',
  'gearmotor',
  'transistor',
  'rgb-led',
  'diode',
  'photoresistor',
  'soil-moisture-sensor',
  'ultrasonic-sensor',
  'pir-sensor',
  'piezo',
  'temperature-sensor',
  'multimeter',
] as const;
const TINKERCAD_BASIC_FAMILY_INDEX = new Map<string, number>(
  TINKERCAD_BASIC_FAMILY_ORDER.map((familyId, index) => [familyId, index]),
);

const TINKERCAD_REFERENCE_PLACEHOLDERS: readonly {
  readonly familyId: string;
  readonly familyLabel: string;
  readonly categoryId: SemanticComponentCategory;
}[] = [
  { familyId: 'gearmotor', familyLabel: 'Мотор-редуктор', categoryId: 'motors' },
  {
    familyId: 'soil-moisture-sensor',
    familyLabel: 'Датчик влажности почвы',
    categoryId: 'sensors',
  },
  {
    familyId: 'ultrasonic-sensor',
    familyLabel: 'Ультразвуковой датчик',
    categoryId: 'sensors',
  },
  {
    familyId: 'pir-sensor',
    familyLabel: 'Пироэлектрический ИК-датчик',
    categoryId: 'sensors',
  },
  {
    familyId: 'temperature-sensor',
    familyLabel: 'Датчик температуры',
    categoryId: 'sensors',
  },
];

function referencePlaceholderItem(
  definition: (typeof TINKERCAD_REFERENCE_PLACEHOLDERS)[number],
): ProductionCatalogItem {
  const catalogOrder = TINKERCAD_BASIC_FAMILY_INDEX.get(definition.familyId) ?? 999;
  const blockReason = 'Ожидается подтверждённый SVG и электрическая модель.';
  return {
    key: definition.familyId,
    familyId: definition.familyId,
    familyLabel: definition.familyLabel,
    variantId: definition.familyId,
    isDefaultVariant: true,
    variantLabel: definition.familyLabel,
    subcategoryId: definition.categoryId,
    catalogOrder,
    catalogTier: 'preview',
    appearsInBasic: true,
    blockReason,
    kind: 'visual',
    label: definition.familyLabel,
    semanticCategory: definition.categoryId,
    category: 'other',
    description: blockReason,
    keywords: [definition.familyId, definition.familyLabel],
    preview: 'visual',
    asset: '',
    stateAssets: {},
    viewBox: { x: 0, y: 0, width: 20, height: 16 },
    physicalSizeMm: { width: 20, height: 16 },
    assetFit: 'meet',
    terminals: {},
    footprint: null,
    defaultValue: 0,
    defaultRotation: 0,
    defaultStateProperties: {},
    unit: '',
    provenance: 'missing_owner_source',
    catalogStatus: 'disabled_missing_svg',
    sourceOwnerPath: '',
    sourceSha256: '',
    runtimePath: '',
    runtimeSha256: '',
    sourceFile: '',
    simulationSupported: false,
    enabled: false,
  };
}

export function workbenchCatalog(): readonly ComponentFamily[] {
  const manifestItems = ownerCatalogItems();
  const divider = productionCatalogEntry('potentiometer');
  const manifestFamilyIds = new Set(manifestItems.map((item) => item.familyId));
  const ownerItems = [
    ...manifestItems,
    ...(divider?.enabled
      ? LINE_SENSOR_TYPES.filter((type) => !manifestFamilyIds.has(type)).map((type) =>
          lineSensorEntry(divider, type),
        )
      : []),
    ...TINKERCAD_REFERENCE_PLACEHOLDERS.filter(
      (definition) => !manifestFamilyIds.has(definition.familyId),
    ).map(referencePlaceholderItem),
  ];
  const familiesWithOwnerArt = new Set(
    ownerItems.filter((item) => item.asset).map((item) => item.familyId),
  );
  const grouped = new Map<string, ProductionCatalogItem[]>();
  for (const item of ownerItems) {
    // A missing variant must not pollute a family that already has confirmed owner artwork.
    // Standalone missing families remain visible in the disabled preview category.
    if (!item.asset && familiesWithOwnerArt.has(item.familyId)) continue;
    grouped.set(item.familyId, [...(grouped.get(item.familyId) ?? []), item]);
  }
  return [...grouped.values()]
    .map((items): ComponentFamily => {
      const ordered = [...items].sort(
        (left, right) =>
          left.catalogOrder - right.catalogOrder || left.variantId.localeCompare(right.variantId),
      );
      const first = ordered[0] as ProductionCatalogItem;
      const enabled = ordered.some((item) => item.enabled);
      const defaultItem =
        ordered.find((item) => item.isDefaultVariant && item.enabled) ??
        ordered.find((item) => item.enabled) ??
        ordered.find((item) => item.isDefaultVariant) ??
        first;
      const blockReasons = [
        ...new Set(ordered.flatMap((item) => (item.blockReason ? [item.blockReason] : []))),
      ];
      return {
        familyId: first.familyId,
        familyLabel: first.familyLabel,
        categoryId: first.semanticCategory as SemanticComponentCategory,
        subcategoryId: first.subcategoryId,
        catalogTier: enabled ? 'core' : 'preview',
        catalogOrder: first.catalogOrder,
        defaultVariantId: defaultItem.variantId,
        variants: ordered.map((item) => ({
          variantId: item.variantId,
          variantLabel: item.variantLabel,
          componentTypeId: isLineSensorType(item.familyId) ? item.familyId : item.key,
          entry: item,
          enabled: item.enabled,
          blockReason: item.blockReason,
        })),
        searchAliases: [...new Set(ordered.flatMap((item) => item.keywords))],
        simulationStatus: ordered.some((item) => item.simulationSupported)
          ? 'supported'
          : 'not_yet_supported',
        assetProvenance: [...new Set(ordered.map((item) => item.provenance))],
        enabled,
        appearsInBasic: ordered.some((item) => item.appearsInBasic),
        blockReason: enabled ? null : blockReasons.join('; '),
      };
    })
    .sort((left, right) => {
      const leftReferenceOrder = TINKERCAD_BASIC_FAMILY_INDEX.get(left.familyId);
      const rightReferenceOrder = TINKERCAD_BASIC_FAMILY_INDEX.get(right.familyId);
      if (leftReferenceOrder !== undefined || rightReferenceOrder !== undefined) {
        return (
          (leftReferenceOrder ?? Number.MAX_SAFE_INTEGER) -
          (rightReferenceOrder ?? Number.MAX_SAFE_INTEGER)
        );
      }
      return (
        left.catalogOrder - right.catalogOrder ||
        left.familyLabel.localeCompare(right.familyLabel, 'ru')
      );
    });
}

export function familyById(familyId: string): ComponentFamily | null {
  return workbenchCatalog().find((family) => family.familyId === familyId) ?? null;
}

export function familyForVariant(
  variantOrTypeId: string | null | undefined,
): ComponentFamily | null {
  if (!variantOrTypeId) return null;
  const families = workbenchCatalog();
  return (
    families.find((family) =>
      family.variants.some((variant) => variant.variantId === variantOrTypeId),
    ) ??
    families.find((family) =>
      family.variants.some(
        (variant) => variant.enabled && variant.componentTypeId === variantOrTypeId,
      ),
    ) ??
    null
  );
}

export function selectedFamilyVariant(
  family: ComponentFamily,
  variantId: string | null | undefined,
): CatalogVariant {
  return (
    family.variants.find((variant) => variant.variantId === variantId && variant.enabled) ??
    family.variants.find(
      (variant) => variant.variantId === family.defaultVariantId && variant.enabled,
    ) ??
    family.variants.find((variant) => variant.enabled) ??
    (family.variants[0] as CatalogVariant)
  );
}

export function familyMatchesCategory(
  family: ComponentFamily,
  category: ComponentCategory,
): boolean {
  // Basic is a stable Tinkercad-parity shelf, not an alias for the whole
  // manifest. Extra owner components remain available under All and their
  // semantic category without continuously reshuffling the reference shelf.
  if (category === 'basic') return TINKERCAD_BASIC_FAMILY_INDEX.has(family.familyId);
  if (category === 'all') return true;
  if (category === 'preview') return !family.enabled;
  return family.categoryId === category;
}

export function familySearchText(family: ComponentFamily): string {
  return [
    family.familyId,
    family.familyLabel,
    ...family.searchAliases,
    ...family.variants.flatMap((variant) => [
      variant.variantId,
      variant.variantLabel,
      VARIANT_TEXT[variant.variantId]?.label,
      variant.entry.label,
      variant.entry.description,
      ...variant.entry.keywords,
    ]),
  ]
    .join(' ')
    .toLocaleLowerCase('ru');
}

// Classroom names that do not appear in the model numbers or the manifest.
const CATALOG_ALIASES: Readonly<Record<string, string>> = {
  'arduino-uno': 'ардуино уно',
  'battery-9v': 'крона',
  'battery-3v': 'таблетка CR2032',
  'battery-holder-aa': 'батарейки батарейка пальчиковые',
  breadboard: 'макетка',
  'dc-motor': 'мотор',
  gearmotor: 'двигатель жёлтый мотор редуктор',
  servo: 'сервопривод серводвигатель',
  'seven-segment': '7 сегментный дисплей',
  'pir-sensor': 'датчик движения',
  'ultrasonic-sensor': 'дальномер',
  piezo: 'пищалка',
};

function normalizeCatalogText(text: string): string {
  return text
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/(\d)\s*[×хx]\s*18650/gu, '$1 18650')
    .replace(/(\d)(?:\s*[×хx])?\s*[аa]{2}(?!\p{L})/gu, '$1 aa')
    .replace(/(^|\s)аа(?=\s|$)/gu, '$1aa')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function filterCatalog(
  families: readonly ComponentFamily[],
  category: ComponentCategory,
  query: string,
): readonly ComponentFamily[] {
  if (!query.trim()) return families.filter((family) => familyMatchesCategory(family, category));
  const search = normalizeCatalogText(query);
  if (!search) return [];
  const tokens = search.split(' ');
  // While the search field replaces the selector, search across all categories.
  // Keep the catalogue order within a rank and return one card per family.
  const byName: ComponentFamily[] = [];
  const byDetails: ComponentFamily[] = [];
  for (const family of families) {
    const name = normalizeCatalogText(family.familyLabel);
    if (name.startsWith(search)) {
      byName.push(family);
      continue;
    }
    const text = normalizeCatalogText(
      [
        familySearchText(family),
        CATALOG_ALIASES[family.familyId],
        CATEGORY_LABELS[family.categoryId],
      ].join(' '),
    );
    // Accept compact model numbers (HC-SR04 → hcsr04) without joining unrelated words.
    const models = family.variants
      .map(({ variantId, variantLabel }) =>
        [variantId, variantLabel].map((v) => normalizeCatalogText(v).replaceAll(' ', '')).join(' '),
      )
      .join(' ');
    // Internal category names can be searched by prefix. A substring in
    // "prototyping" must not put breadboards in a PING model search.
    if (
      tokens.every(
        (token) =>
          text.includes(token) ||
          models.includes(token) ||
          family.categoryId.startsWith(token) ||
          family.subcategoryId.startsWith(token),
      )
    ) {
      byDetails.push(family);
    }
  }
  return [...byName, ...byDetails];
}

// The overview shelves keep the established family order. A parts shelf, in
// contrast, lets the user pick the actual device without editing it after drop.
export interface CatalogCard {
  readonly family: ComponentFamily;
  readonly variant: CatalogVariant;
  readonly label: string;
  readonly caption: string;
  readonly description: string;
}

const COMPACT_FAMILY_LABELS: Readonly<Record<string, string>> = {
  'spdt-switch': 'Ползунковый SPDT',
  'battery-holder-aa': 'Отсек AA',
  'seven-segment': '7-сегментный индикатор',
  'dc-motor': 'Двигатель DC',
  'ultrasonic-sensor': 'Датчик расстояния',
  'pir-sensor': 'Датчик движения',
  'soil-moisture-sensor': 'Влажность почвы',
  'regulated-power-supply': 'Источник питания',
  'l298n-motor-driver': 'Драйвер L298N',
};

const VARIANT_TEXT: Readonly<
  Record<string, { label?: string; caption?: string; description?: string }>
> = {
  'ultrasonic-sensor': {
    label: 'Датчик расстояния PING · 3 вывода',
    caption: 'PING\n3 вывода',
    description: 'Питание, земля и один общий вывод SIG для запуска и приёма эха.',
  },
  'ultrasonic-hc-sr04': {
    label: 'Датчик расстояния HC-SR04 · 4 вывода',
    caption: 'HC-SR04\n4 вывода',
    description: 'Питание, земля и отдельные выводы TRIG для запуска и ECHO для приёма эха.',
  },
  'transistor-npn': {
    caption: 'Транзистор\nNPN',
    description: 'Биполярный транзистор NPN. Выводы — коллектор, база и эмиттер.',
  },
  'transistor-pnp': {
    caption: 'Транзистор\nPNP',
    description: 'Биполярный транзистор PNP. Выводы — коллектор, база и эмиттер.',
  },
  'transistor-fet': {
    caption: 'Полевой\nN-MOSFET',
    description: 'Полевой транзистор с N-каналом. Выводы — сток, затвор и исток.',
  },
  'piezo-passive-buzzer': {
    label: 'Пьезозуммер',
    description: 'Пассивный излучатель в корпусе. Для звука подайте переменный сигнал.',
  },
};

function shelfVariants(family: ComponentFamily): readonly CatalogVariant[] {
  const variants = family.variants.filter((variant) => variant.enabled);
  if (family.familyId !== 'battery-holder-aa') return variants;
  const lithium = liIonHolders.flatMap((pack) => {
    const base = variants.find((variant) => variant.componentTypeId === pack.holder);
    if (!base) return [];
    return [
      { ...base, variantId: pack.id, variantLabel: pack.label, entry: lithiumGeometry(base.entry) },
    ];
  });
  return [...variants, ...lithium];
}

function variantCard(family: ComponentFamily, variant: CatalogVariant): CatalogCard {
  const { entry } = variant;
  const text = VARIANT_TEXT[variant.variantId];
  const label = text?.label ?? entry.label;
  const caption =
    family.familyId === 'battery-holder-aa'
      ? 'Отсек ' + variant.variantLabel.split(' · ')[0]!.replaceAll(' ', '\u00a0')
      : family.familyId === 'breadboard'
        ? 'Макетка ' + variant.variantLabel.replace(' ', '\u00a0')
        : (text?.caption ?? label);
  const description =
    family.familyId === 'battery-holder-aa'
      ? 'Номинальное напряжение ' + entry.defaultValue.toLocaleString('ru-RU') + ' В.'
      : (text?.description ?? entry.description);
  return { family, variant, label, caption, description };
}

function matchesVariant(card: CatalogCard, tokens: readonly string[]): boolean {
  const { family, label, caption, variant } = card;
  const { entry } = variant;
  const isHolder = family.familyId === 'battery-holder-aa';
  const lithium = entry.defaultStateProperties['cellFormat'] === '18650';
  const common = [
    family.familyId,
    family.familyLabel,
    CATALOG_ALIASES[family.familyId],
    CATEGORY_LABELS[family.categoryId],
  ];
  const text = normalizeCatalogText(
    [
      ...(lithium ? ['батарейный отсек li-ion аккумулятор питание'] : common),
      label,
      caption,
      variant.variantId,
      variant.variantLabel,
      ...(isHolder ? [] : entry.keywords),
    ].join(' '),
  );
  const models = [variant.variantId, variant.variantLabel].map((value) =>
    normalizeCatalogText(value).replaceAll(' ', ''),
  );
  return tokens.every(
    (token) => text.includes(token) || models.some((model) => model.includes(token)),
  );
}

export function catalogCards(
  families: readonly ComponentFamily[],
  category: ComponentCategory,
  query: string,
): readonly CatalogCard[] {
  const search = normalizeCatalogText(query);
  const expanded = category !== 'all' && category !== 'basic' && category !== 'preview';
  const matches = filterCatalog(families, category, query);
  // Start the sensor shelf with both rangefinders. Group AA and lithium
  // holders after the individual power sources, without changing search rank.
  const ordered =
    !search && (category === 'sensors' || category === 'power')
      ? [...matches].sort((a, b) => {
          const rank = (f: ComponentFamily) =>
            f.familyId === 'ultrasonic-sensor' ? -1 : f.familyId === 'battery-holder-aa' ? 1 : 0;
          return rank(a) - rank(b);
        })
      : matches;
  return ordered.flatMap((family) => {
    const variant = selectedFamilyVariant(family, null);
    const grouped: CatalogCard = {
      family,
      variant,
      label: family.familyLabel,
      caption: COMPACT_FAMILY_LABELS[family.familyId] ?? family.familyLabel,
      description:
        family.familyId === 'pir-sensor'
          ? 'ИК-датчик движения. При обнаружении движения на выходе появляется высокий уровень.'
          : family.familyId === 'ultrasonic-sensor'
            ? 'Выберите PING с общим выводом SIG или HC-SR04 с отдельными TRIG и ECHO.'
            : variant.entry.description,
    };
    if (!family.enabled || family.variants.length < 2) return [grouped];
    if (!expanded && (!search || search === normalizeCatalogText(family.familyLabel)))
      return [grouped];
    const cards = shelfVariants(family).map((item) => variantCard(family, item));
    if (!search) return cards;
    const tokens = search.split(' ');
    const holderRequest =
      family.familyId === 'battery-holder-aa' && search.match(/(?:^| )(\d+ (?:aa|18650))(?: |$)/u);
    // Compare the cell count as a unit. The '1' in '18650' is not a request for one cell.
    if (holderRequest)
      return cards.filter(
        (card) =>
          normalizeCatalogText(card.variant.variantLabel).split(' ').slice(0, 2).join(' ') ===
            holderRequest[1] && matchesVariant(card, tokens),
      );
    const hits = cards.filter((card) => matchesVariant(card, tokens));
    return hits.length ? hits : expanded ? cards : [grouped];
  });
}

export function catalogEntry(
  componentOrType: SchematicComponent | ComponentKind | string,
): CatalogEntry | null {
  if (typeof componentOrType === 'object') {
    const variant = componentOrType.variantId
      ? productionCatalogEntry(componentOrType.variantId)
      : null;
    const componentTypeId =
      componentOrType.componentTypeId ?? defaultProductionType(componentOrType.kind);
    const entry = variant ?? (componentTypeId ? productionCatalogEntry(componentTypeId) : null);
    const probe = lineSensorType(componentOrType);
    if (entry?.key === 'potentiometer' && probe) return lineSensorEntry(entry, probe);
    return entry && componentOrType.stateProperties?.['cellFormat'] === '18650'
      ? lithiumGeometry(entry)
      : entry;
  }
  const exact = productionCatalogEntry(componentOrType);
  if (exact) return exact;
  if (isLineSensorType(componentOrType)) {
    const divider = productionCatalogEntry('potentiometer');
    return divider?.enabled ? lineSensorEntry(divider, componentOrType) : null;
  }
  const fallbackType = defaultProductionType(componentOrType as ComponentKind);
  return fallbackType ? productionCatalogEntry(fallbackType) : null;
}

export function visualAsset(
  entry: CatalogEntry,
  component?: SchematicComponent,
  visualState: ComponentVisualState = 'default',
): string {
  if (!component) return entry.asset;
  if (entry.key === 'led-5mm') {
    const colour = (component.stateProperties?.['ledColour'] ?? 'red') as OrdinaryLedColour;
    const brightness = Math.min(
      100,
      Math.max(0, Math.round(Number(component.stateProperties?.['ledBrightness'] ?? 0))),
    );
    const explicitFault = (component.stateProperties?.['ledFault'] ?? 'none') as OrdinaryLedFault;
    // Tinkercad keeps the selected LED colour visible while the current is
    // above the recommended 20 mA and presents the warning separately. Do not
    // replace the emitting bulb with the orange audit asset in that state.
    const fault: OrdinaryLedFault =
      visualState === 'reverse' || visualState === 'burned' ? visualState : explicitFault;
    // A stopped or electrically-off LED must use the exact 0% owner state. The package
    // still keeps its selected body colour, but no light is emitted until the solver
    // reports current through the LED.
    const normalizedBrightness =
      visualState === 'default' || visualState === 'off' || visualState === 'reverse'
        ? 0
        : brightness;
    return ordinaryLedAsset(ordinaryLedState(colour, normalizedBrightness, fault));
  }
  if (entry.key === 'button-tactile-6mm')
    return entry.stateAssets[component.state ? 'pressed' : 'released'] ?? entry.asset;
  if (entry.kind === 'switch')
    return entry.stateAssets[component.state ? 'right' : 'left'] ?? entry.asset;
  if (entry.key === 'incandescent-lamp') {
    const level = String(
      component.stateProperties?.['lampLevel'] ?? (visualState === 'lit' ? 'on' : 'off'),
    );
    return entry.stateAssets[level] ?? entry.asset;
  }
  return entry.asset;
}

export function componentPointPosition(
  componentOrType: SchematicComponent | ComponentKind | string,
  origin: { x: number; y: number },
  pointMm: { xMm: number; yMm: number },
  rotation = 0,
): { x: number; y: number } | null {
  const entry = catalogEntry(componentOrType);
  if (!entry) return null;
  const component = typeof componentOrType === 'object' ? componentOrType : null;
  const { width: baseWidth, height: baseHeight } = physicalToWorld(entry.physicalSizeMm);
  const originalPx = pointMm.xMm * WORLD_UNITS_PER_MM;
  const originalPy = pointMm.yMm * WORLD_UNITS_PER_MM;
  const px = component?.stateProperties?.['mirrorX'] === true ? baseWidth - originalPx : originalPx;
  const py =
    component?.stateProperties?.['mirrorY'] === true ? baseHeight - originalPy : originalPy;
  const normalized = ((rotation % 360) + 360) % 360;
  const radians = (normalized * Math.PI) / 180;
  const cos = stableTrig(Math.cos(radians));
  const sin = stableTrig(Math.sin(radians));
  const rendered = renderedSize(entry, normalized);
  const relativeX = px - baseWidth / 2;
  const relativeY = py - baseHeight / 2;
  return {
    x: origin.x + rendered.width / 2 + relativeX * cos - relativeY * sin,
    y: origin.y + rendered.height / 2 + relativeX * sin + relativeY * cos,
  };
}

export function renderedSize(entry: CatalogEntry, rotation = 0): { width: number; height: number } {
  const original = physicalToWorld(entry.physicalSizeMm);
  const radians = ((((rotation % 360) + 360) % 360) * Math.PI) / 180;
  const cos = Math.abs(stableTrig(Math.cos(radians)));
  const sin = Math.abs(stableTrig(Math.sin(radians)));
  return {
    width: original.width * cos + original.height * sin,
    height: original.width * sin + original.height * cos,
  };
}

/**
 * With ENA/ENB shunts removed, their input-side header pads are real external
 * PWM terminals. Coordinates are from the owner's contacts.json, not guessed
 * from the rendered SVG. The other four jumper contacts stay configuration-only.
 */
export function l298nExternalEnablePad(
  component: SchematicComponent,
  terminal: string,
): { readonly xMm: number; readonly yMm: number } | null {
  if (component.componentTypeId !== 'l298n-motor-driver') return null;
  if (terminal === 'ENA' && component.stateProperties?.['enaJumperInstalled'] === false)
    return { xMm: 5.63, yMm: 22.32 };
  if (terminal === 'ENB' && component.stateProperties?.['enbJumperInstalled'] === false)
    return { xMm: 5.64, yMm: 34.96 };
  return null;
}

export function terminalPosition(
  componentOrType: SchematicComponent | ComponentKind | string,
  origin: { x: number; y: number },
  terminal: Terminal,
  rotation = 0,
): { x: number; y: number } | null {
  const entry = catalogEntry(componentOrType);
  const component = typeof componentOrType === 'object' ? componentOrType : null;
  const aliases: Readonly<Partial<Record<ComponentKind, Readonly<Record<string, string>>>>> = {
    source: {
      a: entry?.terminals['BAT+'] ? 'BAT+' : 'positive',
      b: entry?.terminals['BAT-'] ? 'BAT-' : 'negative',
    },
    resistor: { a: 'lead-1', b: 'lead-2' },
    led: { a: 'anode', b: 'cathode' },
    button: { a: 'SW-A1', b: 'SW-B1' },
    switch: {
      a: 'common',
      b: switchSelectedTerminal(component),
    },
    potentiometer: { a: 'terminal-1', b: 'terminal-2', wiper: 'wiper' },
    diode: { a: 'anode', b: 'cathode' },
    piezo: { a: 'positive', b: 'negative' },
    lamp: { a: 'L1', b: 'L2' },
  };
  const resolved = entry?.terminals[terminal]
    ? terminal
    : component
      ? (aliases[component.kind]?.[terminal] ?? terminal)
      : terminal;
  let spec =
    entry?.terminals[resolved] ??
    (component ? (l298nExternalEnablePad(component, resolved) ?? undefined) : undefined);
  if (entry && component?.kind === 'rgb-led') {
    const layout = RGB_PIN_LAYOUTS[String(component.stateProperties?.['pinLayout'] ?? 'RCBG')];
    const slot = layout?.indexOf(resolved) ?? -1;
    const physicalPins = Object.values(entry.terminals)
      .filter((pin) => ['red', 'common', 'green', 'blue'].includes(pin.id))
      .sort((left, right) => left.xMm - right.xMm);
    if (slot >= 0 && physicalPins[slot]) spec = physicalPins[slot];
  }
  if (!entry || !spec) return null;
  return componentPointPosition(componentOrType, origin, spec, rotation);
}

export function physicalTerminalOrder(component: SchematicComponent): readonly string[] {
  const entry = catalogEntry(component);
  if (!entry) return component.pinIds ?? [];
  if (component.kind !== 'rgb-led') return component.pinIds ?? Object.keys(entry.terminals);
  return (
    RGB_PIN_LAYOUTS[String(component.stateProperties?.['pinLayout'] ?? 'RCBG')] ??
    RGB_PIN_LAYOUTS['RCBG']!
  ).filter((terminal) => entry.terminals[terminal]);
}
