// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { KnowledgeReader, SelfStudyCourses } from '../components/SelfStudyCourses';
import { selfStudy, type ReadingPreview } from './self-study';
import { KnowledgePage } from '../pages/KnowledgePage';
import { api } from '../api';

const course: ReadingPreview = {
  versionId: 'v1',
  title: 'Основы',
  summary: null,
  versionNumber: 1,
  publishedAt: '2026-01-01',
  sections: [
    {
      id: 's',
      title: 'Тема',
      summary: null,
      position: 1,
      lessons: [
        {
          id: 'a',
          title: 'Первый',
          kind: 'material',
          summary: null,
          content: null,
          estimatedMinutes: 5,
          position: 1,
          blocks: [{ id: 'manual', type: 'manual-material', learningActivityVersionId: 'm' }],
        },
        {
          id: 'b',
          title: 'Второй',
          kind: 'assignment',
          summary: null,
          content: null,
          estimatedMinutes: 10,
          position: 2,
          learningActivityVersionId: 'p',
          blocks: [],
        },
      ],
    },
  ],
  pinnedItems: {
    m: {
      versionId: 'm',
      versionNumber: 1,
      title: 'Справочник',
      goal: null,
      brief: null,
      moduleKey: null,
      sampleImage: null,
      blocks: [{ type: 'paragraph', text: 'Изучите схему' }],
    },
    p: {
      versionId: 'p',
      versionNumber: 1,
      title: 'Первая практика',
      goal: null,
      brief: 'Соберите схему',
      moduleKey: 'electronics',
      sampleImage: null,
      blocks: [],
    },
  },
  study: {
    canEnroll: true,
    enrolled: false,
    latestId: 'v1',
    latestNumber: 1,
    readableIds: ['a'],
    readLessonIds: [],
    lastLessonId: null,
  },
};
let host: HTMLDivElement, root: Root;
const onReload = vi.fn();
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function render(view: ReadingPreview = course) {
  await act(async () =>
    root.render(createElement(KnowledgeReader, { course: view, courseId: 'c', onReload })),
  );
}
function button(label: string) {
  return [...host.querySelectorAll('button')].find((b) => b.textContent === label);
}
async function click(label: string) {
  const target = button(label);
  expect(target).toBeTruthy();
  await act(async () => target!.click());
}
const item = {
  id: 'c',
  title: 'Основы',
  summary: 'Соберите пульт',
  authorName: 'Автор',
  lessonCount: 2,
  enrollmentOpen: true,
  publishedAt: course.publishedAt,
};
async function catalogue() {
  const onOpen = vi.fn();
  vi.spyOn(api, 'publicKnowledge').mockResolvedValue({
    ok: true,
    status: 200,
    data: {
      items: [item, { ...item, id: 'next', title: 'Звук', lessonCount: 11, enrollmentOpen: false }],
      nextOffset: null,
    },
  });
  await act(async () => root.render(createElement(KnowledgePage, { onOpen, onBack: vi.fn() })));
  return onOpen;
}
it('features one preview, uses a reader-scoped illustration and keeps real course links', async () => {
  const contentHash = 'b'.repeat(64);
  const src = '/api/gallery/knowledge/c/versions/v1/pins/m/image/' + contentHash;
  const preview = vi.spyOn(api, 'publicKnowledgeCourse').mockResolvedValue({
    ok: true,
    status: 200,
    data: {
      ...course,
      summary: item.summary,
      pinnedItems: {
        m: {
          ...course.pinnedItems!.m!,
          blocks: [
            { type: 'image', src: 'https://example.org/private', contentHash, alt: 'remote' },
            { type: 'image', src, contentHash, alt: 'Схема' },
          ],
        },
      },
    },
  });
  const open = await catalogue();
  expect(preview).toHaveBeenCalledTimes(1);
  expect(preview).toHaveBeenCalledWith('c');
  expect(host.querySelector('img')?.getAttribute('src')).toBe(src);
  expect(host.textContent).not.toContain('Выберите курс.');
  for (const label of [
    'Соберите пульт',
    '2 урока',
    'Около 15 мин',
    'Бесплатно',
    '11 уроков',
    'Только просмотр',
  ])
    expect(host.textContent).toContain(label);
  await act(async () => host.querySelector<HTMLAnchorElement>('a[href="/#/knowledge/c"]')!.click());
  expect(open).toHaveBeenCalledWith('c');
  expect(host.querySelector('a[href="/#/learning?view=self"]')).toBeTruthy();
});
it('keeps the catalogue usable without the featured preview', async () => {
  vi.spyOn(api, 'publicKnowledgeCourse').mockResolvedValue({
    ok: false,
    status: 404,
    error: { code: 'not_available', message: 'Нет доступа' },
  });
  await catalogue();
  expect(host.querySelector('img')).toBeNull();
  expect(host.textContent).toContain(item.summary);
  expect(host.querySelectorAll('li')).toHaveLength(2);
});
it('collapses the mobile programme when opening another lesson', async () => {
  await render();
  const toggle = host.querySelector<HTMLButtonElement>('[aria-controls="study-course-outline"]')!;
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  await act(async () => toggle.click());
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  await act(async () => host.querySelectorAll<HTMLButtonElement>('nav button')[1]!.click());
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(host.querySelector('article h2')?.textContent).toBe('Второй');
});
it('opens the preview, records the material and shows the real practice without a completion button', async () => {
  const start = vi
    .spyOn(selfStudy, 'start')
    .mockResolvedValue({ ok: true, status: 201, data: { lastLessonId: 'a', readLessonIds: [] } });
  const bookmark = vi
    .spyOn(selfStudy, 'bookmark')
    .mockImplementation(async (_c, _v, lastLessonId) => ({
      ok: true,
      status: 200,
      data: { lastLessonId, readLessonIds: ['a'] },
    }));
  await render();
  expect(host.textContent).toContain('Изучите схему');
  expect(button('Материал изучен')).toBeUndefined();
  expect(start).not.toHaveBeenCalled();
  await click('Начать курс');
  expect(start).toHaveBeenCalledWith('c', 'v1');
  await click('Материал изучен');
  expect(bookmark).toHaveBeenCalledWith('c', 'v1', 'a', true);
  expect(host.querySelector('progress')?.value).toBe(1);
  await click('Следующий урок →');
  expect(bookmark).toHaveBeenCalledWith('c', 'v1', 'b', false);
  expect(host.textContent).toContain('Соберите схему');
  expect(button('Материал изучен')).toBeUndefined();
  expect(host.textContent).toContain('Практика не оценивалась');
});
it('resumes the last lesson and requires a separate confirmation before changing versions', async () => {
  const start = vi
    .spyOn(selfStudy, 'start')
    .mockResolvedValue({ ok: true, status: 201, data: { lastLessonId: 'a', readLessonIds: [] } });
  await render({
    ...course,
    study: { ...course.study!, enrolled: true, lastLessonId: 'b', latestId: 'v2', latestNumber: 2 },
  });
  expect(host.textContent).toContain('Соберите схему');
  await click('Сменить версию');
  expect(start).not.toHaveBeenCalled();
  await click('Перейти и начать заново');
  expect(start).toHaveBeenCalledWith('c', 'v2', 'v1');
  expect(onReload).toHaveBeenCalled();
});
it('keeps seats in preview and avoids all mutations', async () => {
  const save = vi.spyOn(selfStudy, 'bookmark');
  await render({ ...course, study: { ...course.study!, canEnroll: false } });
  expect(button('Начать курс')).toBeUndefined();
  await click('Следующий урок →');
  expect(save).not.toHaveBeenCalled();
});
it('does not announce success after a failed save', async () => {
  vi.spyOn(selfStudy, 'bookmark').mockResolvedValue({
    ok: false,
    status: 409,
    error: { code: 'study_conflict', message: 'Версия изменилась' },
  });
  await render({ ...course, study: { ...course.study!, enrolled: true } });
  await click('Материал изучен');
  expect(host.querySelector('[role=alert]')?.textContent).toContain('Версия изменилась');
  expect(host.querySelector('progress')?.value).toBe(0);
});
it('links directly to the learner’s edition from My learning', async () => {
  vi.spyOn(selfStudy, 'list').mockResolvedValue({
    ok: true,
    status: 200,
    data: {
      items: [
        {
          courseId: 'c',
          title: 'Открытый курс',
          versionNumber: 1,
          lastTitle: 'Продолжение',
          readCount: 1,
          materialCount: 2,
          updatedAt: '2026-12-15',
        },
      ],
    },
  });
  await act(async () => root.render(createElement(SelfStudyCourses)));
  expect(host.querySelector('a[href="/#/knowledge/c"]')?.textContent).toContain('Продолжение');
  expect(host.querySelector('progress')?.value).toBe(1);
});

it.each([true, false])(
  'explains %s author preview or closed enrollment without an account prompt',
  async (isAuthor) => {
    const start = vi.spyOn(selfStudy, 'start');
    await render({
      ...course,
      study: { ...course.study!, canEnroll: false, isAuthor, enrollmentOpen: false },
    });
    expect(host.textContent).toContain(
      isAuthor ? 'Ваш курс в «Знаниях»' : 'Материалы доступны для просмотра',
    );
    expect(host.textContent).not.toContain('войдите в личный аккаунт');
    expect(button('Начать курс')).toBeUndefined();
    await click('Следующий урок →');
    expect(start).not.toHaveBeenCalled();
    expect(host.querySelector('a[href="/#/home"]')?.getAttribute('target')).toBe('_blank');
  },
);
