import {
  PART_CATALOG,
  SLOT_LABELS,
  robotPresetConfig,
} from './assets/studio-constructor/native.js';
import { driveLayout, driveComponent, platformSettings } from './studio-axles';
import { fittingLabels } from './studio-fittings';
import type { StudioRoverPreset, StudioRoverSettings } from './studio-rover';

interface AssemblyItem {
  code: string;
  label: string;
  quantity: number;
  unit: 'шт.' | 'компл.';
}

export function assemblyItems(model: StudioRoverPreset, settings?: StudioRoverSettings) {
  const preset = robotPresetConfig(model);
  const parts = { ...preset.parts, ...platformSettings(settings)?.parts };
  const count = driveLayout(model, settings).length;
  const rows = new Map<string, AssemblyItem>();
  function add(code: string, label: string, quantity: number, unit: AssemblyItem['unit'] = 'шт.') {
    const row = rows.get(code);
    if (row) row.quantity += quantity;
    else rows.set(code, { code, label, quantity, unit });
  }

  // Match Studio's slot quantities. Battery cell count and mesh children are
  // properties of an assembly, not separate installed catalogue items.
  for (const slot of Object.keys(SLOT_LABELS)) {
    const code = parts[slot];
    if (!code) continue;
    const part = PART_CATALOG[code];
    if (!part?.slots.includes(slot)) continue;
    const quantity =
      slot === 'lineSensor'
        ? (settings?.lineSensorCount ?? preset.lineSensorCount ?? 2)
        : 'quantity' in part && typeof part.quantity === 'number'
          ? part.quantity
          : 1;
    add(
      code,
      part.label,
      quantity * (driveComponent(slot) ? count : 1),
      slot === 'fasteners' ? 'компл.' : 'шт.',
    );
  }

  // attachFittings needs a chassis. The factory kit has no itemised quantities.
  if (parts.chassis && rows.has(parts.chassis)) {
    for (const { type } of settings?.fittings ?? []) add(type, fittingLabels[type], 1);
  }
  return Array.from(rows.values());
}

function csvCell(value: string | number) {
  const text = String(value).replace(/[\r\n]+/gu, ' ');
  const escaped = text.replace(/"/gu, '""');
  // Excel interprets formulas even inside quoted CSV fields.
  const unsafe = /^[\s\p{Cc}\p{Cf}]*[=+@\-＝＋＠－]/u.test(text);
  return '"' + (unsafe ? "'" : '') + escaped + '"';
}

export function assemblyCsv(name: string, rows: readonly AssemblyItem[]) {
  const cells = [
    ['Робот', 'Код в ASA Lab', 'Деталь', 'Количество', 'Единица'],
    ...rows.map(({ code, label, quantity, unit }) => [name, code, label, quantity, unit]),
  ];
  return '\uFEFF' + cells.map((row) => row.map(csvCell).join(';')).join('\r\n') + '\r\n';
}
