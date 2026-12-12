import { describe, expect, it } from 'vitest';
import {
  initialImageRecipe,
  isImageRecipe,
  publishedImageProfiles,
  requestsImageCreation,
  selectedImageProfile,
} from './image-generation-intent';
import type { AiImageGenerationStatus } from '@asa-lab/contracts';
import { imageModelLabel } from './image-model-label';

describe('explicit image creation in Auto mode', () => {
  it('recognizes direct creation requests', () => {
    for (const prompt of [
      'Нарисуй кота',
      'Хочу изображение гор',
      'Мне нужна картинка с роботом',
      'Сгенерируй мне изображение робота',
      'Создай картинку леса',
      'Please generate an image of a robot',
    ])
      expect(requestsImageCreation(prompt), prompt).toBe(true);
  });
  it('does not run a GPU job for discussion, negation or ordinary chat', () => {
    for (const prompt of [
      'Как нарисовать кота?',
      'Не создавай картинку',
      'Объясни команду «создай картинку»',
      'Какая погода в Москве?',
    ])
      expect(requestsImageCreation(prompt), prompt).toBe(false);
  });
});

describe('published image profile selection', () => {
  const status: AiImageGenerationStatus = {
    enabled: true,
    ready: false,
    reason: 'Default weights unavailable',
    recipe: 'flux2-klein-4b-v1',
    sizes: [],
    dailyLimit: 10,
    remainingToday: 9,
    profiles: [
      {
        recipe: 'flux2-klein-4b-v1',
        name: 'FLUX FP4',
        architecture: 'flux',
        sizes: [],
        ready: false,
        reason: 'Missing encoder',
      },
      {
        recipe: 'sdxl-classroom@2',
        name: 'SDXL classroom',
        architecture: 'sdxl',
        sizes: [768],
        ready: true,
        reason: null,
      },
    ],
  };
  it('offers a ready published profile when the default is incompatible', () => {
    expect(initialImageRecipe(status)).toBe('sdxl-classroom@2');
    expect(selectedImageProfile(status, 'sdxl-classroom@2')?.sizes).toEqual([768]);
    expect(selectedImageProfile(status)?.ready).toBe(false);
  });
  it('never replaces an unavailable explicit version during refresh', () => {
    expect(selectedImageProfile(status, 'sdxl-classroom@1')).toBeNull();
    expect(selectedImageProfile({ ...status, profiles: [] }, 'sdxl-classroom@2')).toBeNull();
    expect(initialImageRecipe({ ...status, profiles: [] })).toBeNull();
  });
  it('treats an older API as one advertised default and never invents SDXL support', () => {
    const legacy: AiImageGenerationStatus = {
      enabled: true,
      ready: true,
      reason: null,
      recipe: 'flux2-klein-4b-v1',
      sizes: [768],
      dailyLimit: 10,
      remainingToday: 9,
    };
    const entries = publishedImageProfiles(legacy);
    expect(entries.map((entry) => entry.recipe)).toEqual(['flux2-klein-4b-v1']);
    expect(selectedImageProfile(legacy, 'sdxl-classroom@2')).toBeNull();
  });
  it('narrows versioned keys without admitting mode names or invalid version syntax', () => {
    for (const key of ['sdxl-classroom@2', 'flux2-klein-4b-v1', 'flux2-klein-4b-fp8-izo-v1'])
      expect(isImageRecipe(key), key).toBe(true);
    for (const key of ['auto', 'off', 'sdxl@0', 'sdxl@1000000', 'sdxl@1/extra', null])
      expect(isImageRecipe(key)).toBe(false);
  });
  it('labels immutable named receipts, legacy recipes and unknown old receipts distinctly', () => {
    expect(imageModelLabel('sdxl-classroom@2', 'Урок — сохранённая версия')).toBe(
      'Урок — сохранённая версия',
    );
    expect(imageModelLabel('flux2-klein-4b-fp8-izo-v1')).toBe('FLUX.2 Klein 4B · FP8');
    expect(imageModelLabel('unknown@1')).toBe('Модель не указана');
  });
});
