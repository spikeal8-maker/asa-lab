import { it, expect } from 'vitest';
import { mediaOrder, generationIntent, localOrderSize } from './ai-media-intent';
const image = {
  kind: 'image' as const,
  id: 'nano',
  label: 'Nano Banana 3',
  source: 'prompt',
  options: [
    { key: 'image_resolution', label: 'Размер', values: ['1K', '4K'] },
    { key: 'aspect_ratio', label: 'Форма', values: ['1:1', '16:9'] },
  ],
};
it('uses published settings, retaining a preference but respecting an explicit request', () => {
  const history = [
    {
      model: 'nano',
      status: 'completed',
      settings: { image_resolution: '4K', callback_url: 'bad' },
    },
  ];
  expect(mediaOrder('Создай картинку кота', [image], history, true)?.settings).toEqual({
    image_resolution: '4K',
  });
  expect(
    mediaOrder('Сделай картинку на нано-банана 1К 16:9', [image], history, true)?.settings,
  ).toEqual({ image_resolution: '1K', aspect_ratio: '16:9' });
  expect(mediaOrder('Создай картинку 8K', [image], history, true)).toBeUndefined();
  expect(mediaOrder('Сделай картинку на Flux', [image], history, true)).toBeUndefined();
  expect(mediaOrder('Создай картинку кота', [], history, false)).toBeUndefined();
});
it('maps a local Flux request to an admitted preset or leaves the user in text mode', () => {
  expect(localOrderSize('Сделай картинку на Flux 720 × 1280', [720, 1280], 1280)).toBe(720);
  expect(localOrderSize('Сделай вертикальную картинку на Flux', [768, 1024, 720, 864], 1024)).toBe(
    864,
  );
  expect(localOrderSize('Сделай картинку на Flux 4:3', [720, 1280], 720)).toBeUndefined();
  expect(localOrderSize('Сделай картинку на Flux 4К', [720, 1280], 720)).toBeUndefined();
});
it('never treats questions or software requests as orders', () => {
  for (const text of [
    'Какие модели видео у тебя есть?',
    'Ты можешь сделать 3д игру?',
    'Создай видео?',
    'Создай сайт с видео',
    'Создай 3D-игру',
    'Сделай картинку для сайта',
    'Не создавай видео',
  ])
    expect(generationIntent(text)).toBeUndefined();
  expect(generationIntent('Создай 3D-модель распредвала')).toBe('3d');
  expect(generationIntent('Сгенерируй видео с котом')).toBe('video');
});

it('selects a published image editor for an explicit revision and keeps questions in text', () => {
  const source = {
    kind: 'image',
    model: 'flux',
    status: 'completed',
    url: 'https://example.org/source.png',
    requestId: 'v2',
  };
  const models = [
    { ...image, id: 'flux', label: 'Flux' },
    { ...image, images: true },
  ];
  const request = 'Измени эту картинку на Нано Банана, сделай поезд синим';
  expect(mediaOrder(request, models, [source], true)).toMatchObject({
    model: 'nano',
    editId: 'v2',
  });
  expect(mediaOrder(request, models, [], false)).toBeUndefined();
  expect(mediaOrder(request + '?', models, [source], true)).toBeUndefined();
  expect(mediaOrder('Измени картинку на сайте', models, [source], false)).toBeUndefined();
  expect(mediaOrder('Измени фото на Flux', models, [source], false)).toBeUndefined();
});

it('uses an admin default ahead of the automatic local choice, while keeping explicit and recent selections first', () => {
  const preferred = { ...image, id: 'extra', label: 'Studio', preferred: true };
  const models = [image, preferred];
  expect(mediaOrder('Создай картинку кота', models, [], true)?.model).toBe('extra');
  expect(
    mediaOrder('Создай картинку кота', models, [{ model: 'nano', status: 'completed' }], true)
      ?.model,
  ).toBe('nano');
  expect(mediaOrder('Создай картинку кота на Nano Banana 3', models, [], true)?.model).toBe('nano');
  expect(mediaOrder('Создай картинку на Flux', models, [], true)).toBeUndefined();
});
