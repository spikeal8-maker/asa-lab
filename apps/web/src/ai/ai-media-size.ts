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
// Keep the model's wire values intact. 1K and an aspect ratio do not imply exact pixel dimensions.
export function mediaImageSizes(options: readonly MediaOption[], settings: MediaSettingsMap) {
  const resolution = options.find((o) => resolutionKeys.includes(o.key));
  const aspect = options.find((o) => o.key === 'aspect_ratio');
  const sizes = resolution?.values ?? [undefined];
  const ratios = [...(aspect?.values ?? [undefined])].sort(
    (a, b) => Number(b === 'auto') - Number(a === 'auto'),
  );
  const selected = (o?: MediaOption) =>
    o ? (settings[o.key] ?? o.initial ?? o.values.find((v) => v === 'auto')) : undefined;
  const current = [selected(resolution), selected(aspect)];
  const choices: { value: string; label: string; settings: MediaSettingsMap }[] = [];
  let value = '';
  for (const ratio of ratios) {
    for (const size of sizes) {
      const choice = { ...settings };
      for (const key of [...resolutionKeys, 'aspect_ratio']) delete choice[key];
      if (resolution && size !== undefined) choice[resolution.key] = size;
      if (aspect && ratio !== undefined) choice[aspect.key] = ratio;
      const id = String(choices.length);
      if (current[0] === size && current[1] === ratio) value = id;
      const label =
        [size, ratio].filter((v) => v !== undefined && v !== 'auto').join(' · ') || 'Авто';
      choices.push({ value: id, label, settings: choice });
    }
  }
  if (!value) {
    const automatic = { ...settings };
    for (const key of [...resolutionKeys, 'aspect_ratio']) delete automatic[key];
    choices.unshift({ value: '', label: 'Авто', settings: automatic });
  }
  return { value, choices };
}

export function previewRatio(kind: string, settings: MediaSettingsMap) {
  const ratio = String(settings.aspect_ratio ?? settings.size ?? '').match(
    /^(\d{1,5})[:x×](\d{1,5})$/i,
  );
  if (ratio && Number(ratio[1]) > 0 && Number(ratio[2]) > 0) return ratio[1] + ' / ' + ratio[2];
  return kind === 'video' ? '16 / 9' : kind === 'audio' ? '3 / 1' : '1 / 1';
}
