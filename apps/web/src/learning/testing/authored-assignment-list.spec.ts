// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type AuthoredActivityDraft, type Classroom, type ModuleSummary } from '../../api';
import { AuthoredMaterialsPage } from '../../pages/AuthoredMaterialsPage';
import * as study from '../study-material';

const reactTestGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean };
const draftId = '11111111-1111-4111-8111-111111111111';
const publishedId = '22222222-2222-4222-8222-222222222222';

const draft: AuthoredActivityDraft = {
  title: 'Автоматический ночник',
  goal: 'Собрать схему',
  instructions: 'Соберите автоматический ночник.',
  moduleKey: 'electronics',
  resultMode: 'completion',
  maxPoints: null,
  policies: {
    attemptPolicy: { maxAttempts: 1 },
    resultSelectionPolicy: { mode: 'latest_accepted' },
    completionPolicy: { mode: 'accepted' },
    latePolicy: { mode: 'allow_until_close' },
    assessmentPolicy: { mode: 'manual' },
    feedbackReleasePolicy: { mode: 'immediate' },
  },
};

function classroom(): Classroom {
  return {
    id: '44444444-4444-4444-8444-444444444444',
    title: '10А',
    status: 'active',
    ageBand: '16-18',
    topicKeys: ['electronics'],
    safeModeDefault: false,
    studentCount: 2,
    joinCodeVersion: null,
    joinCodeStatus: null,
    joinCode: null,
    teacherRole: 'owner',
    workspaceKind: 'organization',
    workspaceTitle: 'Школа',
    createdAt: '2026-10-05T00:00:00.000Z',
    archivedAt: null,
  };
}

function electronicsModule(): ModuleSummary {
  return {
    moduleKey: 'electronics',
    moduleVersion: '1.0.0',
    displayName: 'Электроника',
    shortDescription: 'Электроника',
    defaultProjectTitlePrefix: 'Проект',
    projectType: 'electronics',
    schemaVersion: 1,
    editorRoute: '/projects/:projectId/electronics',
    viewerRoute: '/view/projects/:versionId/electronics',
    safeModeSupported: true,
    availability: 'active',
    previewKind: 'summary',
    iconKey: 'electronics',
    categories: ['electronics'],
    creatable: true,
    learningCapabilities: {
      assignable: true,
      editableEvidence: true,
      submitProjectVersion: true,
      preview: 'summary',
    },
  };
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function flush() {
  await Promise.resolve();
  await Promise.resolve();
}

function findButton(text: string): HTMLButtonElement | undefined {
  return [...(container?.querySelectorAll('button') ?? [])].find((button) =>
    button.textContent?.includes(text),
  );
}

async function writeField(label: string, value: string) {
  const field = container?.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`);
  expect(field, label).toBeTruthy();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      field,
      value,
    );
    field?.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function answerType(name: string) {
  return container?.querySelector<HTMLButtonElement>(
    `[role="group"][aria-label="Тип задания"] button[aria-label="${name}"]`,
  );
}

async function chooseMaterial() {
  const button = [
    ...(container?.querySelectorAll<HTMLButtonElement>('.compose-mode button') ?? []),
  ].find((item) => item.textContent?.trim() === 'Материал');
  expect(button?.textContent?.trim()).toBe('Материал');
  await act(async () => button?.click());
  expect(button?.getAttribute('aria-pressed')).toBe('true');
  expect(container?.textContent).toContain('Только изучить');
  expect(container?.querySelector('[aria-label="Среда задания"]')).toBeNull();
}

beforeAll(() => {
  reactTestGlobal.IS_REACT_ACT_ENVIRONMENT = true;
});

afterAll(() => {
  reactTestGlobal.IS_REACT_ACT_ENVIRONMENT = false;
});

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('V-UX2A authored assignment list', () => {
  it('lets an author explicitly save a material without a project medium, confirmation or recipients', async () => {
    vi.spyOn(api, 'authoredActivities').mockResolvedValue({
      ok: true,
      status: 200,
      data: { items: [] },
    });
    vi.spyOn(api, 'listModules').mockResolvedValue({
      ok: true,
      status: 200,
      data: { items: [electronicsModule()] },
    });
    const classes = vi.spyOn(api, 'listClassrooms');
    const roster = vi.spyOn(api, 'listClassroomRoster');
    const create = vi
      .spyOn(api, 'createActivityDraft')
      .mockResolvedValue({ ok: true, status: 201, data: { id: draftId, draftRevision: 1 } });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(AuthoredMaterialsPage, { embedded: true, canTeach: false }));
      await flush();
    });
    await act(async () => findButton('Новое задание')?.click());
    expect(answerType('Письменный ответ')?.getAttribute('aria-pressed')).toBe('true');
    await chooseMaterial();
    await writeField('Название материала', 'Материал автора');
    await writeField('Содержание', 'Проверьте напряжение.');
    expect(findButton('Выбрать класс')).toBeUndefined();
    expect(create).not.toHaveBeenCalled();
    await act(async () => findButton('Сохранить черновик')?.click());
    expect(window.confirm).not.toHaveBeenCalled();
    expect(create.mock.calls[0]?.[0].kind).toBe('manual');
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]?.[0].moduleKey).toBeNull();
    expect(findButton('Опубликовать')?.disabled).toBe(false);
    expect(findButton('Выбрать класс')).toBeUndefined();
    expect(classes).not.toHaveBeenCalled();
    expect(roster).not.toHaveBeenCalled();
  });

  it('keeps ordinary material without a medium unsaved until the server confirms it, then reopens it', async () => {
    const manual = { ...draft, title: 'Краткая теория', moduleKey: null };
    vi.spyOn(api, 'listModules').mockResolvedValue({
      ok: true,
      status: 200,
      data: { items: [electronicsModule()] },
    });
    vi.spyOn(api, 'authoredActivities')
      .mockResolvedValueOnce({ ok: true, status: 200, data: { items: [] } })
      .mockResolvedValue({
        ok: true,
        status: 200,
        data: {
          items: [
            {
              id: draftId,
              title: manual.title,
              kind: 'manual',
              draftRevision: 1,
              currentPublishedVersionId: null,
            },
          ],
        },
      });
    vi.spyOn(api, 'authoredActivity').mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        id: draftId,
        title: manual.title,
        kind: 'manual',
        draftRevision: 1,
        draftSampleImage: null,
        currentPublishedVersionId: null,
        draft: manual,
        inheritedGoal: null,
      },
    });
    let complete!: (result: Awaited<ReturnType<typeof api.createActivityDraft>>) => void;
    const create = vi
      .spyOn(api, 'createActivityDraft')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            complete = resolve;
          }),
      )
      .mockResolvedValue({ ok: true, status: 201, data: { id: draftId, draftRevision: 1 } });

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(AuthoredMaterialsPage, { embedded: true }));
      await flush();
    });
    await act(async () => findButton('Создать задание')?.click());
    await chooseMaterial();
    await writeField('Название материала', manual.title);
    await act(async () => findButton('Выбрать класс')?.click());
    expect(container.textContent).toContain('Добавьте текст или блок материала.');
    expect(create).not.toHaveBeenCalled();
    await act(async () => findButton('Сохранить черновик')?.click());
    expect(container.textContent).toContain('Сохраняем…');
    expect(container.textContent).not.toContain('Сохранено');
    await act(async () => {
      complete({
        ok: false,
        status: 503,
        error: { code: 'unavailable', message: 'Сервер недоступен.' },
      });
      await flush();
    });
    expect(container.textContent).toContain('Сервер недоступен.');
    expect(container.textContent).not.toContain('Сохранено');
    await act(async () => {
      findButton('Сохранить черновик')?.click();
      await flush();
    });
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[0]?.[1]).toBe(create.mock.calls[1]?.[1]);
    expect(create.mock.calls[1]?.[0].moduleKey).toBeNull();
    expect(container.textContent).toContain('Сохранено');
    await act(async () => findButton('← Задания')?.click());
    await act(async () => {
      findButton(manual.title)?.click();
      await flush();
    });
    expect(
      container.querySelector<HTMLTextAreaElement>('[aria-label="Название материала"]')?.value,
    ).toBe(manual.title);
    expect(findButton('Выбрать класс')?.disabled).toBe(false);
  });

  it('publishes the HTML material only on confirmation and delivers the same version to both classes', async () => {
    vi.spyOn(api, 'authoredActivities').mockResolvedValue({
      ok: true,
      status: 200,
      data: { items: [] },
    });
    vi.spyOn(api, 'listModules').mockResolvedValue({ ok: true, status: 200, data: { items: [] } });
    const second = { ...classroom(), id: '88888888-8888-4888-8888-888888888888', title: '10Б' };
    const classes = vi.spyOn(api, 'listClassrooms').mockResolvedValue({
      ok: true,
      status: 200,
      data: { items: [classroom(), second], meta: { total: 2 } },
    });
    const create = vi.spyOn(api, 'createActivityDraft').mockResolvedValue({
      ok: true,
      status: 201,
      data: { id: draftId, draftRevision: 1 },
    });
    const publish = vi.spyOn(api, 'publishAuthoredActivity').mockResolvedValue({
      ok: true,
      status: 201,
      data: { id: publishedId, versionNumber: 1, contentDigest: 'c'.repeat(64), reused: false },
    });
    const assign = vi.spyOn(api, 'assignLearningActivity');
    const success = { ok: true, status: 201, data: { courseId: 'course', runId: 'run' } } as const;
    const deliver = vi
      .spyOn(study, 'publishStudyMaterial')
      .mockResolvedValueOnce(success)
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        error: { code: 'unavailable', message: 'Сбой связи.' },
      })
      .mockResolvedValueOnce(success);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root?.render(createElement(AuthoredMaterialsPage, { embedded: true })));
    await act(async () =>
      container?.querySelector<HTMLButtonElement>('button[aria-label="Выдать материал"]')?.click(),
    );
    expect(container.querySelector('[aria-label="Тип задания"]')).toBeNull();
    expect(container.querySelector('[aria-label="Среда задания"]')).toBeNull();
    const title = 'Как работает датчик';
    await writeField('Название материала', title);
    await act(async () => findButton('+ Добавить содержимое')?.click());
    await act(async () => findButton('HTML')?.click());
    await act(async () => findButton('Выбрать класс')?.click());
    expect(container.textContent).toContain('Проверьте блок №1.');
    expect(create).not.toHaveBeenCalled();
    const html = '<h1>Датчик света</h1><p>Найдите контакт питания.</p>';
    await writeField('HTML-код блока 1', html);
    expect(classes).not.toHaveBeenCalled();
    await act(async () => findButton('Выбрать класс')?.click());
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      title,
      kind: 'manual',
      moduleKey: null,
      blocks: [{ type: 'paragraph', text: '```html\n' + html + '\n```' }],
    });
    expect(publish).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
    await act(async () => findButton('Отмена')?.click());
    expect(container.querySelector('.teacher-assign-dialog')).toBeNull();
    expect(publish).not.toHaveBeenCalled();
    await act(async () => findButton('Выбрать класс')?.click());
    const recipients = container.querySelectorAll<HTMLInputElement>(
      '.teacher-assign-dialog input[type="checkbox"]',
    );
    expect(recipients).toHaveLength(2);
    expect(findButton('Выдать материал')?.disabled).toBe(true);
    for (const input of recipients) await act(async () => input.click());
    expect(create).toHaveBeenCalledTimes(1);
    expect(publish).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
    await act(async () => findButton('Выдать материал')?.click());
    expect(publish).toHaveBeenCalledWith(draftId, 1, `publish:${draftId}:1`);
    expect(deliver).toHaveBeenCalledTimes(2);
    for (const [index, room] of [classroom(), second].entries()) {
      expect(deliver.mock.calls[index]?.[0]).toEqual({
        classroomId: room.id,
        title,
        materialVersionId: publishedId,
        requestKey: expect.any(String),
      });
    }
    expect(deliver.mock.calls[0]?.[0].requestKey).not.toBe(deliver.mock.calls[1]?.[0].requestKey);
    expect(container.textContent).toContain('Сбой связи.');
    await act(async () => findButton('Повторить выдачу')?.click());
    expect(publish).toHaveBeenCalledTimes(1);
    expect(deliver).toHaveBeenCalledTimes(3);
    expect(deliver.mock.calls[2]).toEqual(deliver.mock.calls[1]);
    expect(assign).not.toHaveBeenCalled();
    expect(container.querySelector('.teacher-assign-dialog')).toBeNull();
    expect(container.textContent).toContain('Материал выдан. Получателей сейчас · 4.');
  });

  it('does not show saved after the text succeeds but the draft sample upload fails', async () => {
    vi.spyOn(api, 'authoredActivities').mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        items: [
          {
            id: draftId,
            title: draft.title,
            kind: 'project',
            draftRevision: 3,
            currentPublishedVersionId: null,
          },
        ],
      },
    });
    vi.spyOn(api, 'authoredActivity').mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        id: draftId,
        title: draft.title,
        kind: 'project',
        draftRevision: 3,
        draftSampleImage: null,
        currentPublishedVersionId: null,
        draft,
        inheritedGoal: null,
      },
    });
    vi.spyOn(api, 'listModules').mockResolvedValue({
      ok: true,
      status: 200,
      data: { items: [electronicsModule()] },
    });
    vi.spyOn(api, 'saveAuthoredActivity').mockResolvedValue({
      ok: true,
      status: 200,
      data: { id: draftId, draftRevision: 4 },
    });
    const sample = vi
      .spyOn(api, 'saveAuthoredActivityDraftSample')
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        error: { code: 'unavailable', message: 'Образец не загрузился.' },
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        data: { draftRevision: 5, contentHash: 'a'.repeat(64), url: '/sample.png' },
      });

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(AuthoredMaterialsPage, { embedded: true }));
      await flush();
    });
    await act(async () => {
      findButton(draft.title)?.click();
      await flush();
    });
    const title = container.querySelector<HTMLTextAreaElement>('[aria-label="Название задания"]');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        title,
        'Новая редакция',
      );
      title?.dispatchEvent(new Event('input', { bubbles: true }));
      findButton('+ Добавить содержимое')?.click();
    });
    const file = container.querySelector<HTMLInputElement>(
      '[aria-label="Файл схемы или изображения"]',
    );
    await act(async () => {
      Object.defineProperty(file, 'files', {
        configurable: true,
        value: [new File(['image'], 'sample.png', { type: 'image/png' })],
      });
      file?.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 10));
      await flush();
    });
    await act(async () => {
      findButton('Сохранить')?.click();
      await flush();
    });
    expect(sample).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('Образец не загрузился.');
    expect(container.textContent).not.toContain('Сохранено');
    await act(async () => {
      findButton('Сохранить')?.click();
      await flush();
    });
    expect(sample).toHaveBeenCalledTimes(2);
    expect(sample.mock.calls[1]?.[1]).toBe(4);
    expect(container.textContent).toContain('Сохранено');
  });

  it('offers direct delivery of materials and assignments only to teachers, with lazy recipient loading', async () => {
    const source = {
      id: draftId,
      title: 'Теория',
      kind: 'manual',
      draftRevision: 5,
      currentPublishedVersionId: publishedId,
    };
    vi.spyOn(api, 'authoredActivities').mockResolvedValue({
      ok: true,
      status: 200,
      data: { items: [source, { ...source, id: 'practice', kind: 'essay', title: 'Текст' }] },
    });
    const classes = vi.spyOn(api, 'listClassrooms');
    const onAddToCourse = vi.fn();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () =>
      root?.render(
        createElement(AuthoredMaterialsPage, { embedded: true, canTeach: false, onAddToCourse }),
      ),
    );
    expect(findButton('Назначить классу')).toBeUndefined();
    expect(findButton('Добавить в курс')).toBeDefined();
    await act(async () =>
      root?.render(
        createElement(AuthoredMaterialsPage, { embedded: true, canTeach: true, onAddToCourse }),
      ),
    );
    const rows = container.querySelectorAll('.authored-assignment-rows > li');
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row.textContent).toContain('Назначить классу');
    expect(classes).not.toHaveBeenCalled();
  });

  it('shows the reading page, without a legacy task goal, before issuing a published material', async () => {
    vi.spyOn(api, 'authoredActivities').mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        items: [
          {
            id: draftId,
            title: 'Свет',
            kind: 'manual',
            draftRevision: 2,
            currentPublishedVersionId: publishedId,
          },
        ],
      },
    });
    vi.spyOn(api, 'listClassrooms').mockResolvedValue({
      ok: true,
      status: 200,
      data: { items: [classroom()], meta: { total: 1 } },
    });
    vi.spyOn(api, 'previewAuthoredActivityVersion').mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        kind: 'manual',
        source: {
          kind: 'published',
          id: publishedId,
          draftRevision: null,
          versionNumber: 1,
          contentDigest: 'v1',
        },
        assignment: {
          title: 'Свет',
          brief: 'Сравните показания датчика.',
          blocks: [],
          goal: 'Архивная цель',
          sampleImage: null,
        },
        moduleKey: null,
        resultMode: 'completion',
        maxPoints: null,
        policies: {},
        learnerRuntime: false,
      },
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () =>
      root?.render(createElement(AuthoredMaterialsPage, { embedded: true, canTeach: true })),
    );
    await act(async () => findButton('Назначить классу')?.click());
    const details = document.querySelector('details.author-version');
    expect(details?.textContent).toContain('Посмотреть материал');
    expect(details?.textContent).toContain('Сравните показания датчика.');
    expect(details?.textContent).not.toContain('Архивная цель');
  });

  it('rejects a mismatched preview before showing recipients or handing a publication to the lesson editor', async () => {
    vi.spyOn(api, 'authoredActivities').mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        items: [
          {
            id: draftId,
            title: 'Обновлённый черновик',
            kind: 'essay',
            draftRevision: 5,
            currentPublishedVersionId: publishedId,
          },
        ],
      },
    });
    const preview = vi.spyOn(api, 'previewAuthoredActivityVersion').mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        kind: 'essay',
        source: {
          kind: 'published',
          id: 'other',
          draftRevision: null,
          versionNumber: 1,
          contentDigest: 'v1',
        },
        assignment: {
          title: 'Старая версия',
          brief: null,
          blocks: [],
          goal: null,
          sampleImage: null,
        },
        moduleKey: null,
        resultMode: 'completion',
        maxPoints: null,
        policies: {},
        learnerRuntime: false,
      },
    });
    const classes = vi.spyOn(api, 'listClassrooms');
    const publish = vi.spyOn(api, 'publishAuthoredActivity');
    const onAddToCourse = vi.fn();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () =>
      root?.render(
        createElement(AuthoredMaterialsPage, { embedded: true, canTeach: true, onAddToCourse }),
      ),
    );
    expect(preview).not.toHaveBeenCalled();
    await act(async () => findButton('Назначить классу')?.click());
    expect(preview).toHaveBeenCalledWith(draftId, publishedId);
    expect(container.querySelector('[role=alert]')?.textContent).toContain(
      'подтвердить опубликованную версию',
    );
    await act(async () => findButton('Добавить в курс')?.click());
    expect(preview).toHaveBeenCalledTimes(2);
    expect(onAddToCourse).not.toHaveBeenCalled();
    expect(classes).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it('shows a compact list first and filters only by canonical list data', async () => {
    const listModules = vi.spyOn(api, 'listModules');
    vi.spyOn(api, 'authoredActivities').mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        items: [
          {
            id: draftId,
            title: 'Автоматический ночник',
            kind: 'project',
            draftRevision: 3,
            currentPublishedVersionId: null,
          },
          {
            id: publishedId,
            title: 'Светофор',
            kind: 'project',
            draftRevision: 7,
            currentPublishedVersionId: '33333333-3333-4333-8333-333333333333',
          },
        ],
      },
    });

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(AuthoredMaterialsPage, { embedded: true }));
      await flush();
    });

    expect(container.querySelector('form')).toBeNull();
    expect(findButton('Создать задание')).toBeDefined();
    expect(container.textContent).toContain('Автоматический ночник');
    expect(container.textContent).toContain('Светофор');
    expect(container.textContent).toContain('Черновик');
    expect(container.textContent).toContain('Опубликовано');
    expect(listModules).not.toHaveBeenCalled();

    const publishedFilter = findButton('Опубликованные');
    expect(publishedFilter).toBeDefined();
    expect(publishedFilter?.getAttribute('aria-pressed')).toBe('false');
    await act(async () => {
      publishedFilter?.click();
    });

    expect(publishedFilter?.getAttribute('aria-pressed')).toBe('true');
    expect(container.textContent).not.toContain('Автоматический ночник');
    expect(container.textContent).toContain('Светофор');

    const search = container.querySelector<HTMLInputElement>('input[type="search"]');
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(search, 'нет такого задания');
      search?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(container.textContent).toContain('Ничего не найдено');
  });

  it('opens the existing editor as a separate state and returns to the list', async () => {
    vi.spyOn(api, 'authoredActivities').mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        items: [
          {
            id: draftId,
            title: draft.title,
            kind: 'project',
            draftRevision: 3,
            currentPublishedVersionId: null,
          },
        ],
      },
    });
    vi.spyOn(api, 'authoredActivity').mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        id: draftId,
        title: draft.title,
        draftRevision: 3,
        draftSampleImage: null,
        currentPublishedVersionId: null,
        draft,
        inheritedGoal: null,
      },
    });
    vi.spyOn(api, 'listModules').mockResolvedValue({
      ok: true,
      status: 200,
      data: { items: [electronicsModule()] },
    });
    vi.spyOn(api, 'authorVersions').mockResolvedValue({
      ok: true,
      status: 200,
      data: { items: [] },
    });

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(AuthoredMaterialsPage, { embedded: true }));
      await flush();
    });

    await act(async () => {
      findButton('Автоматический ночник')?.click();
      await flush();
    });

    expect(container.querySelector('form.assignment-document-form')).not.toBeNull();
    expect(container.querySelector('.compose-paper')).not.toBeNull();
    expect(container.querySelector('aside[aria-label="Библиотека материалов"]')).toBeNull();
    expect(container.querySelector('input[aria-label="Поиск материалов"]')).toBeNull();
    expect(findButton('Новый материал')).toBeUndefined();
    expect(container.querySelector('[aria-label="Название задания"]')).not.toBeNull();
    expect(findButton('Предпросмотр')).toBeDefined();
    expect(findButton('Настройки')).toBeDefined();
    expect(findButton('← Задания')).toBeDefined();
    const actions = container.querySelector('[aria-label="Действия задания"]')!;
    for (const label of ['Сохранить', 'Как видит ученик', 'Выбрать класс']) {
      expect(actions.contains(findButton(label)!)).toBe(true);
    }
    expect(answerType('Проект')?.disabled).toBe(true);
    expect(findButton('Опубликовать')).toBeDefined();
    expect(findButton('История версий')).toBeDefined();
    expect(
      container.querySelector<HTMLTextAreaElement>('[aria-label="Название задания"]')?.rows,
    ).toBe(1);
    expect(container.querySelector<HTMLTextAreaElement>('[aria-label="Содержание"]')?.rows).toBe(1);

    await act(async () => {
      findButton('← Задания')?.click();
      await flush();
    });

    expect(container.querySelector('form')).toBeNull();
    expect(container.textContent).toContain('Автоматический ночник');
  });

  it('guards dirty authoring when the parent route or a local tab would unmount it', async () => {
    vi.spyOn(api, 'authoredActivities').mockResolvedValue({
      ok: true,
      status: 200,
      data: { items: [] },
    });
    vi.spyOn(api, 'listModules').mockResolvedValue({
      ok: true,
      status: 200,
      data: { items: [electronicsModule()] },
    });
    let leaveGuard: (() => boolean) | null = null;
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(
        createElement(AuthoredMaterialsPage, {
          embedded: true,
          onRegisterLeaveGuard: (guard) => {
            leaveGuard = guard;
          },
        }),
      );
      await flush();
    });
    await act(async () => findButton('Создать задание')?.click());
    const title = container.querySelector<HTMLTextAreaElement>('[aria-label="Название задания"]');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        title,
        'Несохранённый урок',
      );
      title?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(container.textContent).toContain('Не сохранено');
    const confirm = vi.mocked(window.confirm).mockReturnValue(false);
    expect((leaveGuard as unknown as () => boolean)()).toBe(false);
    await act(async () => findButton('← Задания')?.click());
    expect(title?.value).toBe('Несохранённый урок');
    expect(container.querySelector('form.assignment-document-form')).not.toBeNull();
    expect(confirm).toHaveBeenCalled();
    confirm.mockReturnValue(true);
    await act(async () => findButton('← Задания')?.click());
    expect(container.querySelector('form.assignment-document-form')).toBeNull();
  });

  it('queues image and PDF before medium choice and creates one project with both media', async () => {
    vi.spyOn(api, 'authoredActivities').mockResolvedValue({
      ok: true,
      status: 200,
      data: { items: [] },
    });
    vi.spyOn(api, 'listModules').mockResolvedValue({
      ok: true,
      status: 200,
      data: { items: [electronicsModule()] },
    });
    const create = vi.spyOn(api, 'createActivityDraft').mockResolvedValue({
      ok: true,
      status: 201,
      data: { id: draftId, draftRevision: 1 },
    });
    const image = vi.spyOn(api, 'saveAuthoredActivityTaskImage').mockResolvedValue({
      ok: true,
      status: 200,
      data: { draftRevision: 2, contentHash: 'a'.repeat(64), url: '/image.png' },
    });
    const pdf = vi.spyOn(api, 'saveAuthoredActivityTaskFile').mockResolvedValue({
      ok: true,
      status: 200,
      data: { draftRevision: 3, contentHash: 'b'.repeat(64), url: '/file.pdf' },
    });
    const publish = vi.spyOn(api, 'publishAuthoredActivity').mockResolvedValue({
      ok: true,
      status: 200,
      data: { id: publishedId, versionNumber: 1, contentDigest: 'c'.repeat(64), reused: false },
    });
    vi.spyOn(api, 'listClassrooms').mockResolvedValue({
      ok: true,
      status: 200,
      data: { items: [classroom()], meta: { total: 1 } },
    });
    const seat = {
      id: 'pupil-1',
      displayLabel: 'Аня',
      status: 'active' as const,
      studentCode: null,
      loginHandle: null,
      loginMethod: 'account' as const,
      safeMode: false,
      avatarKey: null,
      lastActiveAt: null,
      createdAt: classroom().createdAt,
    };
    const roster = vi
      .spyOn(api, 'listClassroomRoster')
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        error: { code: 'unavailable', message: 'Список временно недоступен' },
      })
      .mockResolvedValue({
        ok: true,
        status: 200,
        data: {
          items: [seat, { ...seat, id: 'pupil-2', displayLabel: 'Иван', status: 'suspended' }],
        },
      });
    const assign = vi.spyOn(api, 'assignLearningActivity').mockResolvedValue({
      ok: true,
      status: 201,
      data: {
        assignmentId: 'a',
        activityRunId: 'b',
        audienceId: 'c',
        assignedCount: 1,
        reused: false,
      },
    });

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(AuthoredMaterialsPage, { embedded: true }));
      await flush();
    });
    await act(async () => findButton('Создать задание')?.click());
    expect(answerType('Письменный ответ')?.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('[aria-label="Среда задания"]')).toBeNull();
    await act(async () => findButton('Выбрать класс')?.click());
    expect(container.textContent).toContain('Добавьте название в начале страницы.');
    expect(create).not.toHaveBeenCalled();
    await act(async () => answerType('Файл')?.click());
    expect(answerType('Файл')?.getAttribute('aria-pressed')).toBe('true');
    expect(answerType('Тест')).toBeTruthy();
    await act(async () => answerType('Проект')?.click());
    expect(answerType('Проект')?.getAttribute('aria-pressed')).toBe('true');
    const title = container.querySelector<HTMLTextAreaElement>('[aria-label="Название задания"]');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        title,
        'Практика с файлами',
      );
      title?.dispatchEvent(new Event('input', { bubbles: true }));
      findButton('+ Добавить содержимое')?.click();
    });
    const setFile = async (label: string, file: File) => {
      const input = container?.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
      await act(async () => {
        Object.defineProperty(input, 'files', { configurable: true, value: [file] });
        input?.dispatchEvent(new Event('change', { bubbles: true }));
        await flush();
      });
    };
    await setFile(
      'Файл блока изображения',
      new File(['image'], 'scheme.png', { type: 'image/png' }),
    );
    await act(async () => findButton('+ Добавить содержимое')?.click());
    await setFile(
      'PDF файл задания',
      new File(['%PDF-1.4 test'], 'task.pdf', { type: 'application/pdf' }),
    );
    expect(create).not.toHaveBeenCalled();
    expect(container.textContent).toContain('scheme.png · ожидает сохранения');
    expect(container.textContent).toContain('task.pdf · ожидает сохранения');
    for (const action of ['Выбрать класс', 'Сохранить черновик']) {
      await act(async () => findButton(action)?.click());
      expect(container.textContent).toContain('Выберите среду для проекта.');
      expect(container.querySelector('.teacher-assign-dialog')).toBeNull();
    }
    expect(create).not.toHaveBeenCalled();
    expect(container.textContent).toContain('task.pdf · ожидает сохранения');

    const medium = container.querySelector<HTMLSelectElement>('[aria-label="Среда задания"]');
    expect(medium).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(
        medium,
        'electronics',
      );
      medium?.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => {
      findButton('Выбрать класс')?.click();
      // Saving reads both files in order. Microtasks alone do not wait for FileReader.
      await vi.waitFor(() => expect(pdf).toHaveBeenCalledTimes(1));
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]?.[0].moduleKey).toBe('electronics');
    expect(image).toHaveBeenCalledWith(
      draftId,
      1,
      expect.stringMatching(/^data:image\/png;base64,/),
      -1,
    );
    expect(pdf).toHaveBeenCalledWith(
      draftId,
      2,
      'task.pdf',
      expect.stringMatching(/^data:application\/pdf;base64,/),
      -1,
    );
    expect(publish).not.toHaveBeenCalled();
    await act(async () => findButton('Отмена')?.click());
    expect(container.querySelector('.teacher-assign-dialog')).toBeNull();
    expect(publish).not.toHaveBeenCalled();
    await act(async () => {
      findButton('Выбрать класс')?.click();
      await flush();
    });
    const modal = container.querySelector<HTMLElement>('.teacher-assign-dialog')!;
    await act(async () => modal.querySelector<HTMLInputElement>('input[type=checkbox]')?.click());
    expect(roster).not.toHaveBeenCalled();
    await act(async () => {
      modal.querySelectorAll<HTMLInputElement>('input[type=radio]')[1]?.click();
      await flush();
    });
    expect(modal.textContent).toContain('Список временно недоступен');
    expect(findButton('Выдать задание')?.disabled).toBe(true);
    await act(async () => {
      findButton('Повторить')?.click();
      await flush();
    });
    expect(modal.textContent).toContain('Аня');
    expect(modal.textContent).not.toContain('Иван');
    expect(publish).not.toHaveBeenCalled();
    expect(findButton('Выдать задание')?.disabled).toBe(true);
    await act(async () =>
      modal.querySelector<HTMLInputElement>('.teacher-recipient-list input')?.click(),
    );
    await act(async () => {
      findButton('Выдать задание')?.click();
      await flush();
    });
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(draftId, 3, `publish:${draftId}:3`);
    expect(assign).toHaveBeenCalledWith(
      classroom().id,
      expect.objectContaining({
        activityVersionId: publishedId,
        seatIds: ['pupil-1'],
        audienceType: 'named_learners',
        dueAt: null,
      }),
    );
    expect(container.querySelector('.teacher-assign-dialog')).toBeNull();
  });

  it('retries only the failed classroom after partial assignment', async () => {
    const activityVersionId = '33333333-3333-4333-8333-333333333333';
    vi.spyOn(api, 'authoredActivities').mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        items: [
          {
            id: draftId,
            title: draft.title,
            kind: 'project',
            draftRevision: 3,
            currentPublishedVersionId: activityVersionId,
          },
        ],
      },
    });
    vi.spyOn(api, 'authoredActivity').mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        id: draftId,
        title: draft.title,
        draftRevision: 3,
        draftSampleImage: null,
        currentPublishedVersionId: activityVersionId,
        draft,
        inheritedGoal: null,
      },
    });
    vi.spyOn(api, 'listModules').mockResolvedValue({
      ok: true,
      status: 200,
      data: { items: [electronicsModule()] },
    });
    vi.spyOn(api, 'authorVersions').mockResolvedValue({
      ok: true,
      status: 200,
      data: { items: [] },
    });
    vi.spyOn(api, 'listClassrooms').mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        items: [
          classroom(),
          { ...classroom(), id: '88888888-8888-4888-8888-888888888888', title: '10Б' },
        ],
        meta: { total: 2 },
      },
    });
    const publish = vi.spyOn(api, 'publishAuthoredActivity').mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        id: activityVersionId,
        versionNumber: 1,
        contentDigest: 'c'.repeat(64),
        reused: true,
      },
    });
    const success = {
      ok: true,
      status: 201,
      data: {
        assignmentId: '55555555-5555-4555-8555-555555555555',
        activityRunId: '66666666-6666-4666-8666-666666666666',
        audienceId: '77777777-7777-4777-8777-777777777777',
        assignedCount: 2,
        reused: false,
      },
    } as const;
    const assign = vi
      .spyOn(api, 'assignLearningActivity')
      .mockResolvedValueOnce(success)
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        error: { code: 'temporarily_unavailable', message: 'Повторите попытку.' },
      })
      .mockResolvedValueOnce(success);

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(AuthoredMaterialsPage, { embedded: true }));
      await flush();
    });

    await act(async () => {
      findButton('Автоматический ночник')?.click();
      await flush();
    });

    await act(async () => {
      findButton('Выбрать класс')?.click();
      await flush();
      await flush();
    });

    const modal = container.querySelector<HTMLElement>('.teacher-assign-dialog');
    expect(modal).not.toBeNull();
    expect(modal?.textContent).toContain('10А');
    expect(modal?.textContent).toContain('10Б');
    expect(modal?.textContent).toContain('2 учеников');

    const classroomCheckboxes = modal?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(classroomCheckboxes?.length).toBe(2);
    await act(async () => {
      const date = modal?.querySelector<HTMLInputElement>('input[type="datetime-local"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        date,
        '2026-10-15T18:00',
      );
      date?.dispatchEvent(new Event('input', { bubbles: true }));
      date?.dispatchEvent(new Event('change', { bubbles: true }));
      classroomCheckboxes?.[0]?.click();
      classroomCheckboxes?.[1]?.click();
      await flush();
    });

    const modalAssign = [...(modal?.querySelectorAll('button') ?? [])].find(
      (button) => button.textContent?.trim() === 'Выдать задание',
    );
    expect(modalAssign).toBeDefined();
    await act(async () => {
      modalAssign?.click();
      await flush();
      await flush();
    });

    expect(assign).toHaveBeenCalledWith(
      classroom().id,
      expect.objectContaining({
        activityVersionId,
        audienceType: 'whole_class',
        seatIds: [],
        dueAt: new Date('2026-10-15T18:00').toISOString(),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        requestId: expect.any(String),
      }),
    );
    expect(container.querySelector('.teacher-assign-dialog')).not.toBeNull();
    expect(modal?.textContent).toContain('Назначено в 1 из 2 классов');
    expect(classroomCheckboxes?.[0]?.disabled).toBe(true);
    expect(modal?.querySelector<HTMLInputElement>('input[type="datetime-local"]')?.disabled).toBe(
      true,
    );
    await act(async () => {
      modal?.querySelector<HTMLButtonElement>('[aria-label="Закрыть"]')?.click();
      findButton('Выбрать класс')?.click();
      await flush();
    });
    const reopened = container.querySelector<HTMLElement>('.teacher-assign-dialog');
    expect(reopened?.textContent).toContain('Назначено');
    expect(
      reopened?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[0]?.disabled,
    ).toBe(true);
    expect(
      reopened?.querySelector<HTMLInputElement>('input[type="datetime-local"]')?.disabled,
    ).toBe(true);
    await act(async () => {
      [...(reopened?.querySelectorAll('button') ?? [])]
        .find((button) => button.textContent?.trim() === 'Повторить выдачу')
        ?.click();
      await flush();
      await flush();
    });
    expect(publish).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledTimes(3);
    expect(assign.mock.calls[2]).toEqual(assign.mock.calls[1]);
    expect(assign.mock.calls[2]?.[0]).toBe('88888888-8888-4888-8888-888888888888');
    expect(assign.mock.calls[2]?.[1].requestId).toBe(assign.mock.calls[1]?.[1].requestId);
    expect(assign.mock.calls[2]?.[1].dueAt).toBe(assign.mock.calls[1]?.[1].dueAt);
    expect(container.querySelector('.teacher-assign-dialog')).toBeNull();
    expect(container.textContent).toContain('Задание назначено в классы: 2. Учеников: 4.');
    const journals = [...container.querySelectorAll('a[href*="?assignment="]')];
    expect(journals).toHaveLength(2);
    expect(journals[1]?.getAttribute('href')).toContain(
      '#/classrooms/88888888-8888-4888-8888-888888888888?assignment=',
    );
  });
});
