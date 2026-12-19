import { it, expect } from 'vitest';
import { mediaImageSizes, previewRatio } from './ai-media-size';
it('combines only the published resolutions and ratios in the same size control', () => {
  const options = [
    { key: 'aspect_ratio', label: 'Пропорции', values: ['auto', '1:1', '16:9'], initial: 'auto' },
    {
      key: 'image_resolution',
      label: 'Разрешение',
      values: ['1K', '2K', '4K', '8K'],
      initial: '1K',
    },
    { key: 'output_format', label: 'Формат', values: ['png', 'webp'] },
  ];
  const { choices, value } = mediaImageSizes(options, {});
  expect(choices).toHaveLength(12);
  expect(choices.slice(0, 4).map((o) => o.label)).toEqual(['1K', '2K', '4K', '8K']);
  expect(choices.find((c) => c.value === value)?.label).toBe('1K');
  const wide = choices.find((c) => c.label === '4K · 16:9')!;
  expect(wide.settings).toEqual({ image_resolution: '4K', aspect_ratio: '16:9' });
  expect(mediaImageSizes(options, wide.settings).value).toEqual(wide.value);
  expect(previewRatio('image', wide.settings)).toBe('16 / 9');
});
it('keeps models with only ratios or numeric sizes usable and never fabricates a size', () => {
  const aspect = mediaImageSizes(
    [{ key: 'aspect_ratio', label: 'Пропорции', values: ['1:1', '9:16'] }],
    {},
  );
  expect(aspect.choices.map((c) => c.label)).toEqual(['Авто', '1:1', '9:16']);
  expect(mediaImageSizes([], {}).choices).toEqual([{ value: '0', label: 'Авто', settings: {} }]);
  const numeric = mediaImageSizes(
    [{ key: 'size', label: 'Размер', values: [768, 1024], initial: 1024 }],
    {},
  );
  expect(numeric.choices[1]?.settings).toEqual({ size: 1024 });
  expect(previewRatio('video', {})).toBe('16 / 9');
});
