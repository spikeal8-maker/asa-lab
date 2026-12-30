import type { CalibratedMotor } from '@asa-lab/robotics/world-document';
import {
  parseStudioAssembly,
  type StudioDriveCalibration,
  type StudioAssemblyDocument as Assembly,
} from '@asa-lab/robotics/document';
import { roverInspector, type StudioRoverPreset, type StudioRoverSettings } from './studio-rover';

export function currentCopy(
  value: Assembly,
): NonNullable<Assembly['garage']>['entries'][number] | undefined {
  return value.garage?.entries.find((entry) => entry.id === value.garage?.active);
}

export function bareChassis(model: StudioRoverPreset): StudioRoverSettings {
  const parts: Record<string, string | null> = {};
  for (const slot of roverInspector(model).slots) {
    parts[slot.id] = slot.id === 'chassis' ? slot.installed : null;
  }
  return { parts, calibration: { motor: 'kit' } };
}

export function customName(value: Assembly) {
  let index = 1;
  while (value.garage?.entries.some((entry) => entry.name.toLowerCase() === 'мой робот ' + index))
    index++;
  return 'Мой робот ' + index;
}

// Unmount the copy before changing the project selection. Preserve the regular
// rover exactly, including whether it had any overrides at all.
export function standardAssembly(value: Assembly): Assembly {
  const active = currentCopy(value);
  if (!active || !value.garage) return value;
  const { garage, rovers, ...rest } = value;
  const restored = { ...rovers };
  if (garage.original) restored[active.model] = garage.original;
  else delete restored[active.model];
  return {
    ...rest,
    garage: { entries: garage.entries },
    ...(Object.keys(restored).length ? { rovers: restored } : {}),
  };
}

export function openCopy(value: Assembly, id: string): Assembly {
  const base = standardAssembly(value);
  const entry = base.garage?.entries.find((item) => item.id === id);
  if (!entry || !base.garage) return value;
  const original = base.rovers?.[entry.model];
  return {
    ...base,
    selected: entry.model,
    rovers: { ...base.rovers, [entry.model]: entry.settings },
    garage: { entries: base.garage.entries, active: id, ...(original ? { original } : {}) },
  };
}

export function createCopy(
  value: Assembly,
  name: string,
  model: StudioRoverPreset,
  bare: boolean,
): Assembly {
  const entries = value.garage?.entries ?? [];
  let number = 1;
  while (entries.some((item) => item.id === 'custom-' + number)) number++;
  const settings = bare ? bareChassis(model) : (value.rovers?.[model] ?? {});
  const entry = { id: 'custom-' + number, name: name.trim(), model, settings };
  const base = standardAssembly(value);
  return openCopy({ ...base, garage: { entries: [...entries, entry] } }, entry.id);
}

export function renameCopy(value: Assembly, name: string): Assembly {
  const { garage } = value;
  if (!garage?.active) return value;
  return {
    ...value,
    garage: {
      ...garage,
      entries: garage.entries.map((entry) =>
        entry.id === garage.active ? { ...entry, name: name.trim() } : entry,
      ),
    },
  };
}

export function discardCopy(value: Assembly): Assembly {
  const active = currentCopy(value);
  if (!active) return value;
  const { garage, ...base } = standardAssembly(value);
  const entries = garage?.entries.filter((item) => item.id !== active.id);
  return entries?.length ? { ...base, garage: { entries } } : base;
}

export function updateRover(
  value: Assembly,
  model: StudioRoverPreset,
  settings: StudioRoverSettings,
): Assembly {
  const garage = value.garage;
  return {
    ...value,
    rovers: { ...value.rovers, [model]: settings },
    ...(garage?.active
      ? {
          garage: {
            ...garage,
            entries: garage.entries.map((entry) =>
              entry.id === garage.active && entry.model === model ? { ...entry, settings } : entry,
            ),
          },
        }
      : {}),
  };
}

// Import just one rover. Never adopt a foreign garage, project or program.
export function readRoverFile(text: string) {
  const input: unknown = JSON.parse(text);
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw Error('Ожидается файл сборки ASA Lab.');
  const { format, model, settings } = input as Record<string, unknown>;
  if (format !== 'asa-lab-rover-v1' || (model !== 'user' && model !== 'round'))
    throw Error('Поддерживаются только сборки ASA Lab на TT и N20.');
  const checked = parseStudioAssembly({
    version: 1,
    selected: model,
    arms: {},
    rovers: { [model]: settings },
  });
  const parsed = checked.rovers?.[model];
  if (!parsed) throw Error('В файле отсутствует сборка.');
  return { model: model as StudioRoverPreset, settings: parsed };
}
export function roverFile(model: StudioRoverPreset, settings: StudioRoverSettings = {}) {
  return JSON.stringify({ format: 'asa-lab-rover-v1', model, settings }, null, 2);
}

export function tuneAssembly(
  assembly: Assembly,
  model: CalibratedMotor,
  calibration: StudioDriveCalibration,
) {
  if (model === 'ev3') return { ...assembly, ev3Calibration: calibration };
  return updateRover(assembly, model, { ...assembly.rovers?.[model], calibration });
}
