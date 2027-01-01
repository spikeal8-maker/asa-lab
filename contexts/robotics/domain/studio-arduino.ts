import { parseStudioAssembly, type StudioAssemblyDocument as Assembly } from './studio-assembly.js';
import { decodeRobotCalibration, type RoboticsWorldDocument } from './world-document.js';

type Geometry = RoboticsWorldDocument['robot'];
export interface ArduinoState {
  /** While the Uno is open the user can change rovers independently of Studio. */
  readonly studioReturn?: { selected: Assembly['selected']; custom?: string; robot: Geometry };
  /** Resume a different Uno chassis only when returning from the same Studio build. */
  readonly arduinoSelection?: { from: string; selected: 'user' | 'round'; custom?: string };
  readonly arduinoCalibrations?: Readonly<Record<string, Geometry>>;
  /** Recipe only. The editor must compare the actual circuit before replacing it. */
  readonly arduinoPreset?: Assembly;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('Проверьте сохранённые настройки шасси Arduino.');
  return value as Record<string, unknown>;
}

export function parseArduinoState(
  source: Record<string, unknown>,
  assembly?: Assembly,
  simple?: boolean,
): ArduinoState {
  const entries = assembly?.garage?.entries;
  const calibrations: Record<string, Geometry> = {};
  if (source.arduinoCalibrations !== undefined) {
    for (const [id, raw] of Object.entries(object(source.arduinoCalibrations))) {
      if (id === 'user' || id === 'round' || entries?.some((entry) => entry.id === id))
        calibrations[id] = decodeRobotCalibration(raw);
    }
  }
  let arduinoSelection: ArduinoState['arduinoSelection'];
  if (simple && assembly && source.arduinoSelection !== undefined) {
    const { from, selected, custom } = object(source.arduinoSelection);
    if (
      from === (assembly.garage?.active ?? assembly.selected) &&
      (selected === 'user' || selected === 'round')
    ) {
      if (custom === undefined) arduinoSelection = { from, selected };
      else if (
        typeof custom === 'string' &&
        entries?.some((entry) => entry.id === custom && entry.model === selected)
      )
        arduinoSelection = { from, selected, custom };
    }
  }
  let studioReturn: ArduinoState['studioReturn'];
  if (simple === false && source.studioReturn !== undefined) {
    const saved = object(source.studioReturn);
    const { selected } = parseStudioAssembly({ version: 1, selected: saved.selected, arms: {} });
    const custom = entries?.find((entry) => entry.id === saved.custom && entry.model === selected);
    studioReturn = {
      selected,
      ...(custom ? { custom: custom.id } : {}),
      robot: decodeRobotCalibration(saved.robot),
    };
  }
  let arduinoPreset: Assembly | undefined;
  if (source.arduinoPreset !== undefined) {
    const preset = parseStudioAssembly(source.arduinoPreset);
    const { selected } = preset;
    if (selected !== 'user' && selected !== 'round') throw Error('Неизвестное шасси Arduino.');
    const rover = preset.rovers?.[selected];
    arduinoPreset = {
      version: 1,
      selected,
      arms: {},
      rovers: {
        [selected]: { parts: rover?.parts ?? {}, powerSwitchOn: rover?.powerSwitchOn !== false },
      },
    };
  }
  return {
    ...(arduinoSelection ? { arduinoSelection } : {}),
    ...(studioReturn ? { studioReturn } : {}),
    ...(arduinoPreset ? { arduinoPreset } : {}),
    ...(Object.keys(calibrations).length ? { arduinoCalibrations: calibrations } : {}),
  };
}
