// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type Classroom } from '../../api';
import { AssignLearningActivityDialog } from '../../components/AssignLearningActivityDialog';
import { AuthoredMaterialsPage } from '../../pages/AuthoredMaterialsPage';
import * as study from '../study-material';
import { blankTask, taskTemplates, validTask } from '../teacher-quick-issue';

const classroom: Classroom = {
  id: 'class-a',
  title: '7Б',
  status: 'active',
  ageBand: '11-12',
  topicKeys: [],
  safeModeDefault: false,
  studentCount: 24,
  joinCodeVersion: null,
  joinCodeStatus: null,
  joinCode: null,
  teacherRole: 'owner',
  workspaceKind: 'organization',
  workspaceTitle: 'Школа',
  createdAt: '2026-10-05T00:00:00.000Z',
  archivedAt: null,
};
const published = {
  ok: true,
  status: 201,
  data: { id: 'v1', versionNumber: 1, contentDigest: 'a'.repeat(64), reused: false },
} as const;
const delivered = {
  ok: true,
  status: 201,
  data: {
    assignmentId: 'assignment',
    activityRunId: 'run',
    audienceId: 'audience',
    assignedCount: 24,
    reused: false,
  },
} as const;
const temporaryFailure = {
  ok: false,
  status: 503,
  error: { code: 'unavailable', message: 'Повторите попытку.' },
} as const;
let root: Root;
let container: HTMLDivElement;

function button(caption: string) {
  const value = Array.from(container.querySelectorAll('button')).find(
    (entry) =>
      entry.textContent?.trim() === caption || entry.getAttribute('aria-label') === caption,
  );
  if (!value) throw new Error('Нет кнопки «' + caption + '»');
  return value;
}

async function click(element: HTMLElement) {
  await act(async () => element.click());
}

async function enter(selector: string, value: string) {
  const field = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
  if (!field) throw new Error('Нет поля ' + selector);
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

async function openLibrary() {
  await act(async () =>
    root.render(createElement(AuthoredMaterialsPage, { embedded: true, quickIssue: true })),
  );
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(api, 'authoredActivities').mockResolvedValue({
    ok: true,
    status: 200,
    data: { items: [] },
  });
  vi.spyOn(api, 'listClassrooms').mockResolvedValue({
    ok: true,
    status: 200,
    data: { items: [classroom, { ...classroom, id: 'class-b', title: '7В' }], meta: { total: 2 } },
  });
  vi.spyOn(api, 'listClassroomRoster').mockResolvedValue({
    ok: true,
    status: 200,
    data: {
      items: [
        {
          id: 'seat-a',
          displayLabel: 'Алексей',
          studentCode: null,
          loginMethod: 'account',
          loginHandle: null,
          safeMode: true,
          status: 'active',
          avatarKey: null,
          lastActiveAt: null,
          createdAt: classroom.createdAt,
        },
      ],
    },
  });
  vi.spyOn(api, 'listAssignableLearningActivities').mockResolvedValue({
    ok: true,
    status: 200,
    data: { items: [] },
  });
  vi.spyOn(api, 'createActivityDraft').mockResolvedValue({
    ok: true,
    status: 201,
    data: { id: 'task', draftRevision: 2 },
  });
  vi.spyOn(api, 'publishAuthoredActivity').mockResolvedValue(published);
  vi.spyOn(api, 'assignLearningActivity').mockResolvedValue(delivered);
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

describe('direct teacher assignment', () => {
  it('issues a written response without picking a module and only retries the missing class', async () => {
    const modules = vi.spyOn(api, 'listModules');
    const send = vi
      .mocked(api.assignLearningActivity)
      .mockResolvedValueOnce(delivered)
      .mockResolvedValueOnce(temporaryFailure);
    await openLibrary();
    expect(button('Письменный ответ').getAttribute('aria-pressed')).toBe('true');
    await enter('.issue-compose input', 'Почему тускнеет светодиод?');
    await enter('.issue-compose textarea', 'Объясните в двух предложениях.');
    const choices = container.querySelectorAll<HTMLInputElement>(
      '.teacher-class-choice input[type=checkbox]',
    );
    await click(choices[0]!);
    await click(choices[1]!);
    expect(container.querySelector('.issue-summary')?.textContent).toContain('48');
    expect(api.createActivityDraft).not.toHaveBeenCalled();
    await click(button('Опубликовать и назначить'));
    expect(api.createActivityDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'essay',
        title: 'Почему тускнеет светодиод?',
        moduleKey: null,
        resultMode: 'completion',
        maxPoints: null,
      }),
      expect.any(String),
    );
    expect(api.publishAuthoredActivity).toHaveBeenCalledWith('task', 2, 'publish:task:2');
    expect(choices[0]?.disabled).toBe(true);
    await click(button('Повторить выдачу'));
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls[2]).toEqual(send.mock.calls[1]);
    expect(send.mock.calls[2]?.[0]).toBe('class-b');
    expect(api.createActivityDraft).toHaveBeenCalledTimes(1);
    expect(modules).not.toHaveBeenCalled();
    expect(container.querySelectorAll('a[href*="?assignment="]')).toHaveLength(2);
  });

  it('issues a single study lesson to the chosen seats and reuses its receipt on retry', async () => {
    const issue = vi
      .spyOn(study, 'publishStudyMaterial')
      .mockResolvedValueOnce(temporaryFailure)
      .mockResolvedValueOnce({ ok: true, status: 201, data: { courseId: 'course', runId: 'run' } });
    await openLibrary();
    await click(button('Только изучить'));
    await enter('.issue-compose input', 'Сила тока');
    await enter('.issue-compose textarea', 'Текст урока');
    await click(container.querySelector<HTMLInputElement>('.teacher-class-choice input')!);
    await click(
      container.querySelectorAll<HTMLInputElement>('.teacher-class-recipients input')[1]!,
    );
    expect(button('Выдать материал').disabled).toBe(true);
    await click(container.querySelector<HTMLInputElement>('.teacher-recipient-list input')!);
    await click(button('Выдать материал'));
    expect(issue).toHaveBeenCalledWith(
      expect.objectContaining({
        classroomId: 'class-a',
        title: 'Сила тока',
        instructions: 'Текст урока',
        learnerIds: ['seat-a'],
        requestKey: expect.any(String),
      }),
    );
    await click(button('Повторить выдачу'));
    expect(issue.mock.calls[1]).toEqual(issue.mock.calls[0]);
    expect(api.createActivityDraft).not.toHaveBeenCalled();
    expect(container.querySelector('a[href="#/classrooms/class-a"]')?.textContent).toContain('7Б');
  });

  it('uses the current classroom and the chosen template and points', async () => {
    const assigned = vi.fn();
    await act(async () =>
      root.render(
        createElement(AssignLearningActivityDialog, {
          classroomId: 'class-a',
          prepared: null,
          onCreate: vi.fn(),
          onAssigned: assigned,
          onClose: vi.fn(),
        }),
      ),
    );
    await click(button('Scratch'));
    await enter('.issue-compose input[type=number]', '10');
    await click(button('Выдать классу'));
    expect(api.listClassrooms).not.toHaveBeenCalled();
    expect(api.createActivityDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'file',
        resultMode: 'graded',
        maxPoints: 10,
        instructions: expect.stringContaining('.sb3'),
      }),
      expect.any(String),
    );
    expect(api.assignLearningActivity).toHaveBeenCalledWith(
      'class-a',
      expect.objectContaining({
        audienceType: 'whole_class',
        seatIds: [],
        dueAt: null,
        activityVersionId: 'v1',
      }),
    );
    expect(assigned).toHaveBeenCalledWith(expect.stringContaining('Scratch'), 24, true);
  });

  it('reuses the same draft request after connection loss before publication', async () => {
    vi.mocked(api.createActivityDraft).mockResolvedValueOnce(temporaryFailure);
    await openLibrary();
    await click(button('Python'));
    await click(container.querySelector<HTMLInputElement>('.teacher-class-choice input')!);
    await click(button('Опубликовать и назначить'));
    expect(api.publishAuthoredActivity).not.toHaveBeenCalled();
    await click(button('Опубликовать и назначить'));
    const attempts = vi.mocked(api.createActivityDraft).mock.calls;
    expect(attempts[1]).toEqual(attempts[0]);
    expect(api.assignLearningActivity).toHaveBeenCalledTimes(1);
  });

  it('validates the response-specific boundaries before any write', () => {
    const task = { ...blankTask, title: 'Урок', instructions: 'Текст' };
    expect(taskTemplates.every((template) => validTask({ ...blankTask, ...template }))).toBe(true);
    expect(validTask({ ...task, maxPoints: '0' })).toBe(false);
    expect(validTask({ ...task, maxPoints: '1.5' })).toBe(false);
    expect(validTask({ ...task, kind: 'study', title: 'а'.repeat(161) })).toBe(false);
    expect(validTask({ ...task, kind: 'study', instructions: 'а'.repeat(6001) })).toBe(false);
  });
});
