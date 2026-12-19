import { AI_IMAGE_PRESETS } from '@asa-lab/contracts';
export type MediaValue = string | number | boolean;
export type MediaSettingsMap = Record<string, MediaValue>;
export type MediaOption = {
  key: string;
  label: string;
  values: MediaValue[];
  initial?: MediaValue;
  labels?: string[];
};

const resolutionKeys = ['image_resolution', 'resolution', 'size'];

const shapes = [
  ['auto', 'Авто'],
  ['1:1', 'Квадрат'],
  ['4:3', 'Альбом'],
  ['3:2', 'Альбом'],
  ['16:9', 'Широкое'],
  ['3:4', 'Портрет'],
  ['2:3', 'Портрет'],
  ['9:16', 'Высокое'],
] as const;
function shapeOptions(values: readonly string[], current: string) {
  const result: { value: string; label: string }[] = [];
  for (const [value, name] of shapes) {
    if (!values.includes(value) || result.some((o) => o.label.startsWith(name))) continue;
    result.push({ value, label: value === 'auto' ? name : name + ' ' + value });
  }
  // Never lose an older, unusual aspect on a repeat or on a specialist model.
  if (!result.length) for (const value of values.slice(0, 5)) result.push({ value, label: value });
  if (current && !result.some((o) => o.value === current) && values.includes(current))
    result.push({ value: current, label: current });
  return result;
}
export function mediaImageSizes(options: readonly MediaOption[], settings: MediaSettingsMap) {
  const resolution = options.find((o) => resolutionKeys.includes(o.key));
  const aspect = options.find((o) => o.key === 'aspect_ratio');
  const selected = (o?: MediaOption) =>
    o ? String(settings[o.key] ?? o.initial ?? o.values.find((v) => v === 'auto') ?? '') : '';
  const size = selected(resolution),
    ratio = selected(aspect);
  const choices = (resolution?.values ?? []).map((v) => ({
    value: String(v),
    label: v === 'auto' ? 'Авто' : String(v).replace('x', '×'),
  }));
  if (!size) choices.unshift({ value: '', label: 'Авто' });
  const formats = shapeOptions(aspect?.values.map(String) ?? [], ratio);
  if (aspect && !ratio) formats.unshift({ value: '', label: 'Авто' });
  const change = (o: MediaOption | undefined, id: string) => {
    const next = { ...settings };
    if (o) {
      const match = o.values.find((v) => String(v) === id);
      if (match === undefined) delete next[o.key];
      else next[o.key] = match;
    }
    return next;
  };
  return {
    choices,
    value: size,
    formats,
    ratio,
    resize: (id: string) => change(resolution, id),
    reshape: (id: string) => change(aspect, id),
  };
}
export function localImageSizes(sizes: readonly number[], value: number) {
  const presets = AI_IMAGE_PRESETS.filter((p) => sizes.includes(p.id));
  const current = presets.find((p) => p.id === value) ?? presets[0];
  const ratio = current?.aspect ?? '';
  const group = presets.filter((p) => p.aspect === ratio);
  return {
    choices: group.map((p) => ({ value: String(p.id), label: p.width + '×' + p.height })),
    value: String(current?.id ?? ''),
    ratio,
    formats: shapeOptions(
      presets.map((p) => p.aspect),
      ratio,
    ),
    reshape: (aspect: string) => {
      const target = presets.filter((p) => p.aspect === aspect);
      return (
        target[
          Math.max(
            0,
            group.findIndex((p) => p.id === value),
          )
        ]?.id ??
        target[0]?.id ??
        current?.id
      );
    },
  };
}
export function previewRatio(kind: string, settings: MediaSettingsMap) {
  const ratio = String(settings.aspect_ratio ?? settings.size ?? '').match(
    /^(\d{1,5})[:x×](\d{1,5})$/i,
  );
  if (ratio && Number(ratio[1]) > 0 && Number(ratio[2]) > 0) return ratio[1] + ' / ' + ratio[2];
  return kind === 'video' ? '16 / 9' : kind === 'audio' ? '3 / 1' : '1 / 1';
}
