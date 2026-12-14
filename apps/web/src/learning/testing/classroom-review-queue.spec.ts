// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { api, type GradebookEntry } from '../../api';
import { ClassroomGradebook } from '../../components/ClassroomGradebook';

vi.mock('../../components/AssignLearningActivityDialog', () => ({
  AssignLearningActivityDialog: ({
    onAssigned,
  }: {
    onAssigned: (title: string, count: number, wholeClass: boolean) => void;
  }) =>
    createElement(
      'div',
      { role: 'dialog' },
      createElement(
        'button',
        {
          onClick: () => onAssigned('Первая работа', 12, true),
        },
        'Подтвердить выдачу',
      ),
    ),
}));

it('shows only waiting work in the review queue and restores the full gradebook', async () => {
  const teacher = vi.spyOn(api, 'me').mockResolvedValue({
    ok: true,
    status: 200,
    data: { authenticated: true, account: { id: 'teacher-1' } },
  } as Awaited<ReturnType<typeof api.me>>);
  const preferenceKey = 'asa-journal-columns:v1:teacher-1:class-1';
  const otherTeacherKey = 'asa-journal-columns:v1:teacher-2:class-1';
  localStorage.setItem(preferenceKey, JSON.stringify(['Готово']));
  localStorage.setItem(otherTeacherKey, JSON.stringify(['На проверку']));
  const entry = (id: string, state: GradebookEntry['state']): GradebookEntry => ({
    seatId: 'learner',
    displayLabel: 'Анна',
    assignmentId: id,
    assignmentTitle: id,
    state,
    attemptId: null,
    attemptNumber: null,
    submittedAt: null,
    points: null,
    maxPoints: null,
    percentage: null,
    displayGrade: null,
    outcome: null,
    feedback: null,
    publishedAt: null,
    canonicalState: null,
    compatibilityDiagnostic: null,
  });
  const gradebook = vi.spyOn(api, 'classroomGradebook').mockResolvedValue({
    ok: true,
    status: 200,
    data: {
      scheme: null,
      items: [entry('На проверку', 'submitted'), entry('Готово', 'completed')],
    },
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const environment = globalThis as typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
  };
  const previous = environment.IS_REACT_ACT_ENVIRONMENT;
  const hash = window.location.hash;
  environment.IS_REACT_ACT_ENVIRONMENT = true;
  window.location.hash = '#/classrooms/class-1?assignment=pending';
  try {
    await act(async () =>
      root.render(createElement(ClassroomGradebook, { classroomId: 'class-1', canAssign: false })),
    );
    const button = (label: string) =>
      [...host.querySelectorAll('button')].find((element) => element.textContent === label)!;
    expect(button('Выдать задание')).toBeUndefined();
    expect(host.querySelector('table')?.textContent).not.toContain('Готово');
    expect(host.querySelector('table')?.textContent).toContain('На проверку');
    await act(async () => button('Ждут проверки: 1').click());
    expect(host.querySelector('table')).toBeNull();
    const queue = host.querySelector('[aria-label="Работы на проверку"]');
    expect(queue?.textContent).toContain('На проверку');
    expect(queue?.textContent).not.toContain('Готово');
    expect(queue?.querySelector('button')?.getAttribute('aria-label')).toBe(
      'Проверить: На проверку · Анна',
    );
    await act(async () => button('К таблице оценок').click());
    await act(async () => button('Показать все столбцы').click());
    expect(host.querySelector('table')?.textContent).toContain('Готово');
    expect(localStorage.getItem(preferenceKey)).toBeNull();
    await act(async () =>
      host.querySelector<HTMLInputElement>('[aria-label="Показывать столбец: Готово"]')!.click(),
    );
    expect(localStorage.getItem(preferenceKey)).toBe(JSON.stringify(['Готово']));
    expect(localStorage.getItem(otherTeacherKey)).toBe(JSON.stringify(['На проверку']));
  } finally {
    await act(async () => root.unmount());
    host.remove();
    window.location.hash = hash;
    environment.IS_REACT_ACT_ENVIRONMENT = previous;
    gradebook.mockRestore();
    teacher.mockRestore();
    localStorage.removeItem(preferenceKey);
    localStorage.removeItem(otherTeacherKey);
  }
});

it.each([
  ['run-1', '&courseRun=run-1&lesson=lesson-2', 'courseRun=run-1&lesson=lesson-2'],
  ['run-1', '&courseRun=other&lesson=lesson-2', 'courseRun=run-1'],
  [null, '', 'classwork=task-1'],
] as const)(
  'opens the authorized journal row and returns to its source %s %s',
  async (courseRunId, query, expected) => {
    const previous = window.location.hash;
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const item: GradebookEntry = {
      seatId: 'seat-1',
      displayLabel: 'Анна',
      assignmentId: 'task-1',
      assignmentTitle: 'Расчёт',
      courseRunId,
      courseTitle: courseRunId ? 'Физика' : null,
      state: 'submitted',
      canonicalState: {
        activityRunId: 'activity',
        workflowState: 'waiting_review',
        flags: [],
        selectedResult: null,
        learnerMessageCode: null,
      },
      attemptId: 'attempt',
      attemptNumber: 1,
      submittedAt: '2026-11-30T12:00:00Z',
      points: null,
      maxPoints: null,
      percentage: null,
      displayGrade: null,
      outcome: null,
      feedback: null,
      publishedAt: null,
      compatibilityDiagnostic: null,
    };
    vi.spyOn(api, 'me').mockResolvedValue({
      ok: true,
      status: 200,
      data: { authenticated: false },
    });
    vi.spyOn(api, 'classroomGradebook').mockResolvedValue({
      ok: true,
      status: 200,
      data: { scheme: null, items: [item] },
    });
    const read = vi.spyOn(api, 'learningReviewContext').mockResolvedValue({
      ok: false,
      status: 503,
      error: { message: 'История недоступна', code: 'unavailable' },
    });
    window.location.hash = '#/classrooms/class-1?assignment=task-1&learner=seat-1' + query;
    try {
      await act(async () =>
        root.render(
          createElement(ClassroomGradebook, { classroomId: 'class-1', canAssign: false }),
        ),
      );
      expect(read).toHaveBeenCalledWith('class-1', 'task-1', 'seat-1', undefined);
      expect(host.querySelector<HTMLSelectElement>('.gradebook-panel > label select')?.value).toBe(
        courseRunId ?? 'direct',
      );
      expect(host.querySelector('.gradebook-detail-target a')?.getAttribute('href')).toBe(
        '#/classrooms/class-1?' + expected,
      );
      const retry = host.querySelector<HTMLButtonElement>('.gradebook-detail [role=alert] button');
      await act(async () => retry!.click());
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      await act(async () => root.unmount());
      host.remove();
      window.location.hash = previous;
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  },
);

it('coalesces slow passive reads, pauses while hidden and cancels work on leaving the journal', async () => {
  const hash = window.location.hash;
  window.location.hash = '#/classrooms/class-1?assignment=pending';
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(api, 'me').mockResolvedValue({ ok: true, status: 200, data: { authenticated: false } });
  const classroom = vi.spyOn(api, 'getClassroom');
  const empty = { ok: true as const, status: 200, data: { scheme: null, items: [] } };
  let release!: () => void;
  const slow = new Promise<typeof empty>((resolve) => {
    release = () => resolve(empty);
  });
  const load = vi
    .spyOn(api, 'classroomGradebook')
    .mockReturnValueOnce(slow)
    .mockResolvedValue(empty);
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () =>
      root.render(createElement(ClassroomGradebook, { classroomId: 'class-1', canAssign: true })),
    );
    await act(async () => {
      for (let i = 0; i < 8; i++) window.dispatchEvent(new Event('focus'));
      vi.advanceTimersByTime(30_000);
    });
    expect(load).toHaveBeenCalledTimes(1);
    expect(classroom).not.toHaveBeenCalled();
    await act(async () => release());
    await act(async () => {
      visibility.mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(60_000);
      window.dispatchEvent(new Event('focus'));
    });
    expect(load).toHaveBeenCalledTimes(1);
    await act(async () => {
      visibility.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    });
    expect(load).toHaveBeenCalledTimes(2);
    load.mockImplementationOnce(() => new Promise(() => undefined));
    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });
    expect(load).toHaveBeenCalledTimes(3);
    const signal = load.mock.calls[2]![1];
    expect(signal?.aborted).toBe(false);
    await act(async () => root.render(null));
    expect(signal?.aborted).toBe(true);
    window.dispatchEvent(new Event('focus'));
    vi.advanceTimersByTime(60_000);
    expect(load).toHaveBeenCalledTimes(3);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.location.hash = hash;
  }
});

it('issues a first assignment from an empty gradebook and reloads after confirmation', async () => {
  const teacher = vi.spyOn(api, 'me').mockResolvedValue({
    ok: true,
    status: 200,
    data: { authenticated: false },
  });
  const gradebook = vi.spyOn(api, 'classroomGradebook').mockResolvedValue({
    ok: true,
    status: 200,
    data: { scheme: null, items: [] },
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const environment = globalThis as typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
  };
  const previous = environment.IS_REACT_ACT_ENVIRONMENT;
  const hash = window.location.hash;
  environment.IS_REACT_ACT_ENVIRONMENT = true;
  window.location.hash = '#/classrooms/class-1?assignment=pending';
  try {
    await act(async () =>
      root.render(createElement(ClassroomGradebook, { classroomId: 'class-1', canAssign: true })),
    );
    expect(gradebook).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain('Здесь появятся работы и оценки.');
    let late!: () => void;
    gradebook.mockReturnValueOnce(
      new Promise((resolve) => {
        late = () =>
          resolve({
            ok: false,
            status: 503,
            error: { code: 'unavailable', message: 'Устаревший ответ' },
          });
      }),
    );
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    const pending = gradebook.mock.calls[1]?.[1];
    expect(pending?.aborted).toBe(false);
    const issue = [...host.querySelectorAll('button')].find(
      (element) => element.textContent === 'Выдать задание',
    );
    expect(issue).toBeDefined();
    await act(async () => issue!.click());
    const confirmation = document.body.querySelector<HTMLButtonElement>('[role="dialog"] button');
    expect(confirmation?.textContent).toBe('Подтвердить выдачу');
    await act(async () => confirmation!.click());
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(host.textContent).toContain('Первая работа');
    expect(gradebook).toHaveBeenCalledTimes(3);
    expect(pending?.aborted).toBe(true);
    await act(async () => late());
    expect(host.textContent).not.toContain('Устаревший ответ');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    window.location.hash = hash;
    environment.IS_REACT_ACT_ENVIRONMENT = previous;
    gradebook.mockRestore();
    teacher.mockRestore();
  }
});
