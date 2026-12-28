import { expect, it } from 'vitest';
import {
  artifactMutationRequested,
  isCapabilityQuestion,
  imageGenerationRequested,
  imageGenerationForbidden,
} from './ai-native-tools';

it.each([
  'Создай мне сайт про котиков с картинками',
  'Добавь туда картинок из интернета или сгенерируй сам.',
  'Теперь доделай сайт.',
  'Find pictures online and add them to the website',
  'Build a website with beautiful photos',
  'Найди картинку, если не получится, сгенерируй',
])('requires search before generation: %s', (prompt) =>
  expect(imageGenerationRequested(prompt)).toBe(false),
);
it.each([
  'Создай картинку замка',
  'Сгенерируй изображение для сайта',
  'Нарисуй иллюстрацию',
  'Create a picture of a cat',
  'Build a website with a generated illustration',
  'Создай сайт, картинку сгенерируй сам, не используй поиск',
])('admits explicit generation: %s', (prompt) =>
  expect(imageGenerationRequested(prompt)).toBe(true),
);
it.each([
  'Теперь доделай сайт.',
  'Добавь в него картинки',
  'не вижу обновлений',
  'Update the website',
])('requires confirmed mutations: %s', (prompt) =>
  expect(artifactMutationRequested(prompt, true)).toBe(true),
);
it('retains explanation responses without requiring a write', () =>
  expect(artifactMutationRequested('Объясни как работает этот сайт', true)).toBe(false));
it('does not turn an unrelated arithmetic request into a file mutation', () =>
  expect(artifactMutationRequested('Добавь 2 к 3', true)).toBe(false));
it.each([
  'Создай картинку, не нужно генерировать',
  'Создай сайт с картинками без новой генерации',
  'Создай сайт с картинками. Не надо использовать генерацию',
  'Не следует снова генерировать новые изображения',
  'Не генерируй картинки',
  "Create a picture, don't automatically generate it",
  'Do not ever generate new images',
  'Create a site without new image generation',
  'Сделай сайт с картинками. Генерацию не используй',
  'Создай картинку, генерацию не надо',
  'Создай картинку, генерацию не нужно',
  'Создай сайт с изображениями, генерировать запрещено',
  'Создай сайт с изображениями, генерировать новые изображения не нужно',
  'Создай сайт с картинками, генерация запрещена',
  'Создай сайт с картинками, генерация недопустима',
  'Create a picture. Image generation is prohibited',
  'Create a picture. Generating new images is not allowed',
])(
  'vetoes clear generation prohibitions before acquisition and after failed search: %s',
  (prompt) => {
    expect(imageGenerationForbidden(prompt)).toBe(true);
    expect(imageGenerationRequested(prompt)).toBe(false);
  },
);

it.each([
  'Сделай мне змейку',
  'Сделай 3D игру',
  'Сделает 1D-игру в 3D с кристаллами',
  'Сгенерируй 3D модель распредвала',
  'Сделайте дашборд',
  'Создайте сайт',
  'Напишите документацию',
  'Напиши программу на HTML',
  'Create a game',
])('requires a real file for %s', (q) => expect(artifactMutationRequested(q, false)).toBe(true));
it.each([
  'Исправь в ней управление',
  'Добавь паузу в змейку',
  'Поменяй скорость',
  'Добавьте регулятор оборотов',
  'Доделай игру',
  'Отредактируй clicks.html, оставь остальную игру без изменений',
  'Добавь таймер в игру, остальное не меняй',
  'Добавь паузу в игру, не меняй остальное',
])('recognizes follow-up %s', (q) => expect(artifactMutationRequested(q, true)).toBe(true));
it.each([
  'Сделает ли это игру быстрее?',
  'Как исправить управление в игре?',
  'Объясни, как сделать сайт',
  'Не меняй игру',
  'Оставь игру без изменений и объясни как добавить паузу',
  'Не меняй игру, только расскажи как добавить кнопку',
  'Объясни как добавить паузу',
])('allows read-only question %s', (q) => expect(artifactMutationRequested(q, true)).toBe(false));

it('отличает вопрос о возможности от команды', () => {
  const q = 'ты можешь сделать 3д игру?';
  expect(isCapabilityQuestion(q)).toBe(true);
  expect(artifactMutationRequested(q, false)).toBe(false);
  expect(isCapabilityQuestion(q + ' Если да, сделай')).toBe(false);
});
it('сайт с реальными фото требует поиска, а не генерации изображений', () => {
  const q = 'Сгенерируй мне сайт про котиков с картинками реальных котов';
  expect(artifactMutationRequested(q, false)).toBe(true);
  expect(imageGenerationRequested(q)).toBe(false);
  expect(imageGenerationForbidden(q)).toBe(true);
});
