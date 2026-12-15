// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  api,
  type ClassroomAssignment,
  type ClassroomAssignmentProgress,
  type ClassroomStudentSeat,
  type Course,
  type SeatCourseRun,
  type SeatCourseRunLesson,
} from '../api';
import { ClassroomAssignments } from '../components/ClassroomAssignments';
import { ClassroomCourses } from '../components/ClassroomCourses';
import { courseDestination, materialStatus, reviewTarget } from './classroom-delivery';

const state = {
  activityRunId: 'activity',
  workflowState: 'waiting_review' as const,
  flags: [],
  selectedResult: null,
  learnerMessageCode: null,
};
const file: ClassroomAssignmentProgress = {
  seatId: 'seat',
  displayLabel: 'Ученик',
  projectId: null,
  snapshotRevision: null,
  startedAt: null,
  submittedAt: null,
  badge: null,
  avatarKey: null,
  canonicalState: state,
};
const lesson: SeatCourseRunLesson = {
  sourceLessonId: 'source',
  title: 'Урок',
  summary: null,
  content: null,
  estimatedMinutes: null,
  position: 1,
  assignmentTitle: null,
  assignmentGoal: null,
  assignmentBrief: null,
  moduleKey: null,
  sampleImage: null,
  canonicalCounts: null,
  projectId: null,
  submittedAt: null,
  snapshotRevision: null,
  updatedAt: null,
  canonicalState: null,
  id: 'lesson',
  kind: 'material',
  completedAt: '2026-01-01',
  classroomAssignmentId: null,
  blocks: ['a', 'b'].map((id) => ({ id, type: 'activity', learningActivityVersionId: 'v' })),
  activityOccurrences: ['a', 'b'].map((blockId) => ({
    blockId,
    title: 'Одинаковое название',
    goal: null,
    moduleKey: null,
    sampleImage: null,
    projectId: null,
    submittedAt: null,
    snapshotRevision: null,
    updatedAt: null,
    workOriginAmbiguous: false,
    activityRunId: blockId,
    classroomAssignmentId: 'task-' + blockId,
    learningActivityVersionId: 'v',
    canonicalState: state,
    requirement: 'required',
  })),
};
const runs = [{ id: 'run', sections: [{ lessons: [lesson] }] }] as SeatCourseRun[];

describe('classroom delivery', () => {
  it('opens the exact practice and refuses ambiguous, hidden or stale pins', () => {
    const hint = { courseRun: 'run', lesson: 'lesson', assignment: 'task-b' };
    expect(courseDestination(runs, hint)).toEqual({
      runId: 'run',
      lessonId: 'lesson',
      blockId: 'b',
    });
    expect(courseDestination(runs, { ...hint, courseRun: 'other' })).toBeNull();
    const copy = structuredClone(runs);
    const target = copy[0]!.sections[0]!.lessons[0]!;
    target.blocks[1]!.hidden = true;
    expect(courseDestination(copy, hint)).toBeNull();
    target.blocks[1]!.hidden = false;
    target.activityOccurrences[1]!.learningActivityVersionId = 'older';
    expect(courseDestination(copy, hint)).toBeNull();
    target.activityOccurrences[1]!.learningActivityVersionId = 'v';
    target.activityOccurrences[0]!.classroomAssignmentId = 'task-b';
    expect(courseDestination(copy, hint)).toBeNull();
  });
  it('separates reading from results and identifies submissions without a project', () => {
    expect(materialStatus(lesson)).toBe('Материал прочитан · Практики: 0 из 2 · На проверке: 2');
    expect(reviewTarget(file)).toBe('journal');
    expect(
      reviewTarget({ ...file, canonicalState: { ...state, workflowState: 'not_started' } }),
    ).toBeNull();
    expect(reviewTarget({ ...file, canonicalState: null, projectId: 'old' })).toBe('preview');
  });

  let root: ReturnType<typeof createRoot> | undefined;
  afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const setup = () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    root = createRoot(host);
    const click = async (name: string) => {
      const button = Array.from(host.querySelectorAll('button')).find(
        (b) => b.textContent === name,
      );
      expect(button).toBeDefined();
      await act(async () => {
        button!.click();
      });
    };
    const props = {
      classroomId: 'class',
      archived: false,
      onOpenProject: vi.fn(),
      onReview: vi.fn(),
      onChanged: vi.fn(),
    };
    return { host, click, props };
  };
  const failure = {
    ok: false as const,
    status: 503,
    error: { message: 'Загрузка прервана', code: 'unavailable' },
  };
  it('retries list and progress reads, shows failed mutations and opens a file answer in the journal', async () => {
    const { host, click, props } = setup();
    vi.spyOn(api, 'listProjectModules').mockResolvedValue({
      ok: true,
      status: 200,
      data: { items: [] },
    });
    vi.spyOn(api, 'listClassroomAssignments')
      .mockResolvedValueOnce(failure)
      .mockResolvedValue({
        ok: true,
        status: 200,
        data: {
          items: [
            {
              id: 'task',
              title: 'Расчёт',
              moduleKey: 'file',
              status: 'open',
              brief: 'Решение',
              goal: null,
              sampleImage: null,
            } as ClassroomAssignment,
          ],
        },
      });
    vi.spyOn(api, 'setClassroomAssignmentStatus').mockResolvedValue(failure);
    vi.spyOn(api, 'classroomAssignmentProgress')
      .mockResolvedValueOnce(failure)
      .mockResolvedValue({ ok: true, status: 200, data: { items: [file] } });
    await act(async () => root!.render(createElement(ClassroomAssignments, props)));
    expect(host.textContent).not.toContain('Заданий пока нет');
    await click('Повторить');
    await click('Закрыть');
    expect(host.querySelector('[role=alert]')?.textContent).toContain('Загрузка прервана');
    expect(props.onChanged).not.toHaveBeenCalled();
    await click('Расчёт');
    await click('Повторить');
    await click('Посмотреть работу');
    expect(props.onReview).toHaveBeenCalledWith('task', 'seat');
    await act(async () =>
      root!.render(
        createElement(ClassroomAssignments, { ...props, key: 'return', focusAssignmentId: 'task' }),
      ),
    );
    expect(host.querySelector('.assignment-detail-heading h2')?.textContent).toBe('Расчёт');
    expect(api.classroomAssignmentProgress).toHaveBeenLastCalledWith('class', 'task');
    await act(async () =>
      root!.render(
        createElement(ClassroomAssignments, {
          ...props,
          key: 'other',
          focusAssignmentId: 'foreign',
        }),
      ),
    );
    expect(host.querySelector('.assignment-detail-heading')).toBeNull();
    expect(props.onOpenProject).not.toHaveBeenCalled();
  });
  it('does not tell a teacher to publish a course when the library failed', async () => {
    const { host, click, props } = setup();
    vi.spyOn(api, 'listCourses')
      .mockResolvedValueOnce(failure)
      .mockResolvedValue({ ok: true, status: 200, data: { items: [] } });
    vi.spyOn(api, 'listClassroomRoster').mockResolvedValue({
      ok: true,
      status: 200,
      data: { items: [] },
    });
    vi.spyOn(api, 'listClassroomCourseRuns').mockResolvedValue({
      ok: true,
      status: 200,
      data: { items: [] },
    });
    await act(async () => root!.render(createElement(ClassroomCourses, props)));
    expect(host.textContent).not.toContain('Опубликуйте');
    await click('Повторить');
    expect(host.textContent).toContain('Опубликуйте первый курс');
  });

  it('only reads the roster for named delivery and retries the exact sent audience', async () => {
    const { host, click, props } = setup();
    const library = vi.spyOn(api, 'listCourses').mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        items: [{ id: 'course', title: 'Свет', publishedVersion: 3, archivedAt: null } as Course],
      },
    });
    const roster = vi
      .spyOn(api, 'listClassroomRoster')
      .mockResolvedValueOnce(failure)
      .mockResolvedValue({
        ok: true,
        status: 200,
        data: {
          items: [
            { id: 'b', displayLabel: 'Юра', status: 'issued' },
            { id: 'a', displayLabel: 'Лена', status: 'active' },
            { id: 'out', displayLabel: 'Ушёл', status: 'suspended' },
          ] as ClassroomStudentSeat[],
        },
      });
    vi.spyOn(api, 'listClassroomCourseRuns').mockResolvedValue({
      ok: true,
      status: 200,
      data: { items: [] },
    });
    const assign = vi.spyOn(api, 'assignCourseToClassroom').mockResolvedValue(failure);
    await act(async () => root!.render(createElement(ClassroomCourses, props)));
    const select = async (label: string) => {
      const input = [...host.querySelectorAll('label')]
        .find((item) => item.textContent?.trim() === label)
        ?.querySelector('input');
      expect(input).toBeDefined();
      await act(async () => input!.click());
    };
    await click('Назначить курс');
    expect(roster).not.toHaveBeenCalled();
    await select('Выбранные ученики');
    expect(host.textContent).toContain('Загрузка прервана');
    await click('Назначить курс');
    expect(assign).toHaveBeenCalledTimes(1);
    await click('Повторить');
    expect(library).toHaveBeenCalledTimes(1);
    expect(roster).toHaveBeenCalledTimes(2);
    expect(host.textContent).not.toContain('Ушёл');
    await select('Юра');
    await select('Весь класс, включая новых учеников');
    await click('Назначить курс');
    expect(assign.mock.calls[1]).toEqual(assign.mock.calls[0]);
    expect(assign.mock.calls[0]?.[3]).toMatchObject({
      audienceType: 'whole_class',
      seatIds: [],
      requestId: expect.any(String),
    });
    await select('Выбранные ученики');
    await select('Лена');
    await click('Назначить курс');
    expect(assign.mock.calls[2]?.[3]?.seatIds).toEqual(['a', 'b']);
    expect(assign.mock.calls[2]?.[3]?.requestId).not.toEqual(assign.mock.calls[0]?.[3]?.requestId);
    await select('Юра');
    await select('Юра');
    await click('Назначить курс');
    expect(assign.mock.calls[3]).toEqual(assign.mock.calls[2]);
    expect(props.onChanged).not.toHaveBeenCalled();
  });
});
