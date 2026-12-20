// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, type SeatAssignment, type SeatCourseRun } from '../../api';
import { SeatCourses } from '../SeatCourses';
import { StudentAssignmentList } from '../StudentAssignmentList';
import * as apiCall from '../../api-call';
import {
  nextCourseAction,
  actionReason,
  learningActionHref,
} from '../../learning/learner-next-action';

const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean };
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  env.IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  env.IS_REACT_ACT_ENVIRONMENT = false;
});

const title = 'Освещённость рабочего стола';
const instructions = 'Сравните показания датчика.';
function reading(): SeatCourseRun {
  return {
    id: 'run',
    courseId: 'course',
    courseVersionId: 'course-version',
    versionNumber: 1,
    classroomTitle: '7 А',
    title,
    summary: null,
    dueAt: null,
    status: 'open',
    sections: [
      {
        id: 'section',
        title: 'Раздел',
        summary: null,
        position: 1,
        lessons: [
          {
            id: 'lesson',
            sourceLessonId: 'source',
            kind: 'material',
            title,
            position: 1,
            summary: null,
            content: null,
            blocks: [
              { type: 'manual-material', id: 'reading', learningActivityVersionId: 'page-v1' },
            ],
            estimatedMinutes: null,
            classroomAssignmentId: null,
            assignmentTitle: null,
            assignmentGoal: null,
            assignmentBrief: null,
            moduleKey: null,
            sampleImage: null,
            activityOccurrences: [],
            projectId: null,
            submittedAt: null,
            snapshotRevision: null,
            updatedAt: null,
            completedAt: null,
            canonicalState: null,
            canonicalCounts: null,
          },
        ],
      },
    ],
  };
}

describe('Student reading page', () => {
  it('links directly to a reading without repeating course counters or title', () => {
    const action = nextCourseAction(reading(), null, Date.now())!;
    expect(action).toMatchObject({ title, reading: true, progress: null, courseTitle: null });
    expect(actionReason(action, Date.now())).toBe('Материал от преподавателя');
    const query = new URLSearchParams(
      learningActionHref(action, '#/learning?learner=s1').split('?')[1],
    );
    expect(query.get('learner')).toBe('s1');
    expect(query.get('courseRun')).toBe('run');
    expect(query.get('lesson')).toBe('lesson');
  });
  it.each(['seat', 'account'] as const)(
    'opens the single %s material directly and only marks an available version',
    async (source) => {
      const track = vi.spyOn(apiCall, 'call').mockResolvedValue({
        ok: true,
        status: 200,
        data: { positions: {}, writable: true, status: 'none', revision: 1 },
      });
      const run = reading();
      const receive = vi
        .spyOn(api, source === 'seat' ? 'seatCourseRuns' : 'accountCourseRuns')
        .mockImplementation(async () => ({
          ok: true,
          status: 200,
          data: { items: [structuredClone(run)] },
        }));
      const mark = vi
        .spyOn(
          api,
          source === 'seat' ? 'setSeatCourseLessonProgress' : 'setAccountCourseLessonProgress',
        )
        .mockImplementation(async () => {
          const completedAt = '2026-12-20T11:23:00Z';
          run.sections[0]!.lessons[0]!.completedAt = completedAt;
          return { ok: true, status: 200, data: { completedAt } };
        });
      const read = vi
        .spyOn(api, 'courseManualMaterial')
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          data: {
            source: {
              kind: 'published',
              id: 'page-v2',
              versionNumber: 2,
              contentDigest: 'digest-2',
            },
            title: 'Новая версия',
            blocks: [{ type: 'paragraph', text: 'Не показывать' }],
          },
        })
        .mockResolvedValue({
          ok: true,
          status: 200,
          data: {
            source: { kind: 'published', id: 'page-v1', versionNumber: 1, contentDigest: 'digest' },
            title,
            blocks: [
              { type: 'paragraph', text: instructions },
              { type: 'heading', text: 'Порядок действий' },
            ],
          },
        });
      await act(async () =>
        root.render(createElement(SeatCourses, { source, onOpenProject: vi.fn() })),
      );
      expect(read).not.toHaveBeenCalled();
      const open = host.querySelector<HTMLButtonElement>('[data-testid="seat-courses"] button')!;
      expect(open.textContent).toContain('Открыть материал');
      await act(async () => open.click());
      expect(read).toHaveBeenCalledWith('run', 'lesson', 'reading');
      expect(host.querySelector('.seat-course-layout > aside')).toBeNull();
      expect(host.querySelector('.course-results-summary')).toBeNull();
      expect(host.textContent).not.toContain('Не показывать');
      const toggle = host.querySelector<HTMLButtonElement>('.seat-course-actions button')!;
      expect(toggle.disabled).toBe(true);
      await act(async () => {
        await new Promise((resolve) => window.setTimeout(resolve, 10));
      });
      expect(track.mock.calls.some(([path]) => path.endsWith('/study'))).toBe(false);
      await act(async () =>
        host.querySelector<HTMLButtonElement>('.seat-material-error button')!.click(),
      );
      expect(host.querySelector('article')!.textContent!.split(title)).toHaveLength(2);
      expect(host.querySelector('.task-block-paragraph')?.textContent).toBe(instructions);
      expect(host.querySelector('.task-block-heading')?.textContent).toBe('Порядок действий');
      expect(host.querySelector('.student-response')).toBeNull();
      expect(toggle.disabled).toBe(false);
      await act(async () => {
        await new Promise((resolve) => window.setTimeout(resolve, 10));
      });
      expect(track.mock.calls.some(([path]) => path.endsWith('/study'))).toBe(true);
      expect(mark).not.toHaveBeenCalled();
      await act(async () => toggle.click());
      expect(mark).toHaveBeenCalledExactlyOnceWith('run', 'lesson', true);
      expect(receive).toHaveBeenCalledTimes(2);
      expect(toggle.textContent).toBe('Снять отметку о прочтении');
    },
  );

  it.each(['seat', 'account'] as const)(
    'keeps the %s page open while reading, with the brief displayed only once',
    async (source) => {
      const item: SeatAssignment = {
        id: 'direct',
        title,
        brief: instructions,
        goal: null,
        blocks: [
          { type: 'paragraph', text: instructions },
          { type: 'list', items: ['Окно', 'Стена'] },
        ],
        moduleKey: 'electronics',
        dueAt: null,
        status: 'open',
        sampleImage: null,
        projectId: null,
        submittedAt: null,
        snapshotRevision: null,
        updatedAt: null,
        canonicalState: null,
      };
      await act(async () =>
        root.render(
          createElement(StudentAssignmentList, {
            source,
            items: [item],
            onOpenProject: vi.fn(),
            reload: vi.fn(),
          }),
        ),
      );
      const open = host.querySelector<HTMLButtonElement>('.seat-assignment-open')!;
      await act(async () => open.click());
      const article = host.querySelector<HTMLElement>('.assignment-view')!;
      expect(article.textContent!.split(instructions)).toHaveLength(2);
      expect(article.classList.contains('is-compact')).toBe(true);
      await act(async () => article.querySelector<HTMLElement>('li')!.click());
      expect(host.querySelector('.assignment-view')).toBe(article);
      expect(open.getAttribute('aria-expanded')).toBe('true');
      await act(async () => open.click());
      expect(host.querySelector('.assignment-view')).toBeNull();
    },
  );
});
