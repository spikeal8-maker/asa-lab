// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { taskHtmlText } from '../../learning/task-html';
import { ClassroomAssignmentIssuer } from '../ClassroomAssignmentIssuer';
import type { AssignmentDraft } from '../../learning/prepare-assignment';
import * as reading from '../../learning/study-material';
import {
  AssignLearningActivityDialog,
  type AssignmentAudience,
} from '../AssignLearningActivityDialog';

let container: HTMLDivElement;
let root: Root;
const page: AssignmentDraft = {
  id: 'manual',
  revision: 3,
  title: 'Как собрать плату',
  instructions: 'Изучите схему и посмотрите видео.',
  materialOnly: true,
};
const audience: AssignmentAudience = {
  audienceType: 'named_learners',
  selectedSeats: ['seat-9'],
  dueAt: '2027-09-04T12:30',
};
const unavailable = {
  ok: false,
  status: 503,
  error: { code: 'unavailable', message: 'Повторите попытку.' },
} as const;

async function render(prepared: AssignmentDraft | null, current?: AssignmentAudience) {
  const events = { onAssigned: vi.fn(), onCreate: vi.fn(), onClose: vi.fn() };
  await act(async () =>
    root.render(
      createElement(AssignLearningActivityDialog, {
        classroomId: 'class',
        prepared,
        ...(current ? { audience: current } : {}),
        ...events,
      }),
    ),
  );
  return events;
}

function button(caption: string) {
  const target = Array.from(document.querySelectorAll('button')).find(
    (node) => (node.getAttribute('aria-label') ?? node.textContent?.trim()) === caption,
  );
  if (!target) throw new Error('Нет действия «' + caption + '»');
  return target;
}

async function click(element: HTMLElement) {
  await act(async () => element.click());
}

async function enter(selector: string, value: string) {
  const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(api, 'authoredActivities').mockResolvedValue({
    ok: true,
    status: 200,
    data: {
      items: [
        {
          id: page.id,
          title: page.title,
          kind: 'manual',
          draftRevision: page.revision,
          currentPublishedVersionId: null,
        },
      ],
    },
  });
  vi.spyOn(api, 'listAssignableLearningActivities').mockResolvedValue({
    ok: true,
    status: 200,
    data: { items: [] },
  });
  vi.spyOn(api, 'listClassroomRoster').mockResolvedValue({
    ok: true,
    status: 200,
    data: {
      items: Array.from({ length: 10 }, (_, i) => ({
        id: 'seat-' + i,
        displayLabel: i === 9 ? 'Фёдор' : 'Участник ' + i,
        status: 'active' as const,
        studentCode: null,
        loginMethod: 'account' as const,
        loginHandle: null,
        safeMode: true,
        avatarKey: null,
        lastActiveAt: null,
        createdAt: '2026-10-05T00:00:00.000Z',
      })),
    },
  });
  vi.spyOn(api, 'publishAuthoredActivity').mockResolvedValue({
    ok: true,
    status: 201,
    data: { id: 'snapshot', versionNumber: 1, contentDigest: 'a'.repeat(64), reused: false },
  });
  vi.spyOn(api, 'assignLearningActivity').mockResolvedValue(unavailable);
  vi.spyOn(reading, 'publishStudyMaterial').mockResolvedValue({
    ok: true,
    status: 201,
    data: { courseId: 'course', runId: 'run' },
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('opens a page for reading from the class with the typed text, named recipients and date', async () => {
  const { onCreate } = await render(null);
  expect(button('Создать материал').disabled).toBe(false);
  await click(button('Только изучить'));
  await enter('.issue-compose input', page.title);
  await enter('.issue-compose textarea', page.instructions!);
  await click(container.querySelectorAll<HTMLInputElement>('input[name=audience]')[1]!);
  await enter('input[type=search]', 'ФЁ');
  const matches = container.querySelectorAll<HTMLInputElement>('.learning-learner-picker input');
  expect(matches.length).toBe(1);
  await click(matches[0]!);
  await enter('input[type=datetime-local]', audience.dueAt);
  await click(button('Оформить материал'));
  expect(onCreate).toHaveBeenCalledWith(
    undefined,
    expect.objectContaining({
      title: page.title,
      instructions: page.instructions,
      kind: 'manual',
      moduleKey: null,
      maxPoints: null,
    }),
    audience,
  );
  expect(api.publishAuthoredActivity).not.toHaveBeenCalled();
  expect(reading.publishStudyMaterial).not.toHaveBeenCalled();
});

it('retains the assignment response type and grade while switching to the page editor', async () => {
  const { onCreate } = await render(null, audience);
  await click(button('Файл'));
  await enter('.issue-compose input', page.title);
  await enter('.issue-compose textarea', page.instructions!);
  await enter('.issue-compose input[type=number]', '12');
  await click(button('Оформить задание'));
  expect(onCreate).toHaveBeenCalledWith(
    undefined,
    expect.objectContaining({
      title: page.title,
      instructions: page.instructions,
      kind: 'file',
      maxPoints: 12,
      resultMode: 'graded',
    }),
    audience,
  );
});

it('opens a saved material draft and returns to the editor without publishing', async () => {
  const picker = await render(null, audience);
  await enter('select[aria-label="Черновик"]', page.id);
  await click(button('Открыть черновик'));
  expect(picker.onCreate).toHaveBeenCalledWith(page.id, undefined, audience);
  const confirm = await render(page, audience);
  await click(button('К редактору'));
  expect(confirm.onClose).toHaveBeenCalledWith(audience);
  expect(api.publishAuthoredActivity).not.toHaveBeenCalled();
  expect(reading.publishStudyMaterial).not.toHaveBeenCalled();
});

it('delivers the immutable material once, without a duplicate instruction or an answer request', async () => {
  const issue = vi.mocked(reading.publishStudyMaterial).mockResolvedValueOnce(unavailable);
  const { onAssigned } = await render({ ...page, title: '  ' + page.title + '  ' }, audience);
  await click(button('Выдать материал'));
  expect(onAssigned).not.toHaveBeenCalled();
  expect(container.querySelector<HTMLInputElement>('input[type=datetime-local]')?.disabled).toBe(
    true,
  );
  await click(button('Повторить выдачу'));
  expect(api.publishAuthoredActivity).toHaveBeenCalledExactlyOnceWith(
    page.id,
    page.revision,
    'publish:manual:3',
  );
  expect(issue).toHaveBeenCalledTimes(2);
  expect(issue.mock.calls[0]).toEqual([
    {
      classroomId: 'class',
      title: page.title,
      materialVersionId: 'snapshot',
      requestKey: expect.any(String),
      learnerIds: audience.selectedSeats,
      dueAt: new Date(audience.dueAt).toISOString(),
    },
  ]);
  expect(issue.mock.calls[1]).toEqual(issue.mock.calls[0]);
  expect(api.assignLearningActivity).not.toHaveBeenCalled();
  expect(onAssigned).toHaveBeenCalledExactlyOnceWith(page.title, 1, false, true);
});

it('carries a whole HTML page from the class through the actual editor and confirmation', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn(() => 1),
  );
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const dialog = HTMLDialogElement.prototype;
  const onAssigned = vi.fn();
  const show = Object.getOwnPropertyDescriptor(dialog, 'show');
  if (!show)
    Object.defineProperty(dialog, 'show', {
      configurable: true,
      value: function (this: HTMLDialogElement) {
        this.setAttribute('open', '');
      },
    });
  const close = Object.getOwnPropertyDescriptor(dialog, 'close');
  if (!close)
    Object.defineProperty(dialog, 'close', {
      configurable: true,
      value: function (this: HTMLDialogElement) {
        this.removeAttribute('open');
      },
    });
  const create = vi.spyOn(api, 'createActivityDraft').mockResolvedValue({
    ok: true,
    status: 201,
    data: { id: page.id, draftRevision: page.revision },
  });
  vi.spyOn(api, 'listModules').mockResolvedValue({ ok: true, status: 200, data: { items: [] } });
  try {
    await act(async () =>
      root.render(
        createElement(ClassroomAssignmentIssuer, {
          classroomId: 'class',
          archived: false,
          onAssigned,
        }),
      ),
    );
    await click(button('Выдать задание'));
    await enter('input[type=datetime-local]', audience.dueAt);
    await click(button('Создать материал'));
    await enter('[aria-label="Название материала"]', page.title);
    await click(button('+ Добавить содержимое'));
    await click(button('HTML'));
    const html = '<h2>Работа с платой</h2>';
    await enter('textarea[aria-label="HTML-код блока 1"]', html);
    await click(button('К выдаче'));
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      kind: 'manual',
      title: page.title,
      blocks: [{ type: 'paragraph', text: taskHtmlText(html) }],
    });
    expect(api.publishAuthoredActivity).not.toHaveBeenCalled();
    expect(document.querySelector<HTMLInputElement>('input[type=datetime-local]')?.value).toBe(
      audience.dueAt,
    );
    await click(button('Выдать материал'));
    expect(reading.publishStudyMaterial).toHaveBeenCalledExactlyOnceWith({
      classroomId: 'class',
      title: page.title,
      materialVersionId: 'snapshot',
      requestKey: expect.any(String),
      dueAt: new Date(audience.dueAt).toISOString(),
    });
    expect(onAssigned).toHaveBeenCalledExactlyOnceWith('courses');
    expect(document.querySelector('[role=dialog]')).toBeNull();
  } finally {
    await act(async () => root.render(null));
    if (!show) Reflect.deleteProperty(dialog, 'show');
    if (!close) Reflect.deleteProperty(dialog, 'close');
  }
});
