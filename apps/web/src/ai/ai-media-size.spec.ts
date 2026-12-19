import { it, expect } from 'vitest';
import { mediaImageSizes, localImageSizes, previewRatio } from './ai-media-size';
it('keeps size and shape independent without displaying every combination', () => {
  const options = [
    {
      key: 'image_resolution',
      label: 'Разрешение',
      values: ['1K', '2K', '4K', '8K'],
      initial: '1K',
    },
    {
      key: 'aspect_ratio',
      label: 'Форма',
      values: ['auto', '1:1', '4:3', '16:9', '9:16', '2:3', '3:4', '21:9'],
      initial: 'auto',
    },
  ];
  const c = mediaImageSizes(options, {});
  expect(c.choices.map((o) => o.value)).toEqual(['1K', '2K', '4K', '8K']);
  expect(c.formats.map((o) => o.value)).toEqual(['auto', '1:1', '4:3', '16:9', '3:4', '9:16']);
  const wide = mediaImageSizes(options, c.resize('4K')).reshape('16:9');
  expect(wide).toEqual({ image_resolution: '4K', aspect_ratio: '16:9' });
  expect(previewRatio('image', wide)).toBe('16 / 9');
  expect(mediaImageSizes(options, { aspect_ratio: '21:9' }).formats.at(-1)?.value).toBe('21:9');
});
it('offers only published local presets and preserves tier', () => {
  const c = localImageSizes([768, 1024, 1280, 1536, 720], 1024);
  expect(c.choices).toHaveLength(2);
  expect(c.reshape('16:9')).toBe(1536);
  expect(c.reshape('9:16')).toBe(720);
  expect(localImageSizes([768], 1024).formats).toHaveLength(1);
  expect(mediaImageSizes([], {}).formats).toHaveLength(0);
  expect(
    mediaImageSizes([{ key: 'size', label: 'Размер', values: [768, 1024] }], {}).resize('768'),
  ).toEqual({ size: 768 });
  expect(previewRatio('video', {})).toBe('16 / 9');
});
