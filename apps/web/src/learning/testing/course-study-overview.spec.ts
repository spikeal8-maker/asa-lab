// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi } from 'vitest';
import type { ClassroomCourseRun, ClassroomCourseRunLesson } from '../../api';
import { CourseStudyOverview, courseStudyOverview } from '../../components/CourseStudyOverview';

const lesson: ClassroomCourseRunLesson = {
  id: 'read',
  sourceLessonId: 'original',
  title: 'Материал',
  summary: null,
  content: 'Текст',
  blocks: [],
  kind: 'material',
  estimatedMinutes: 10,
  position: 1,
  classroomAssignmentId: null,
  assignmentTitle: null,
  assignmentGoal: null,
  assignmentBrief: null,
  moduleKey: null,
  sampleImage: null,
  seatCount: 2,
  startedCount: 0,
  submittedCount: 0,
  completedCount: 0,
  canonicalCounts: null,
};
const lessons = [
  lesson,
  {
    ...lesson,
    id: 'mixed',
    title: 'С практикой',
    blocks: [{ id: 'trial', type: 'activity' as const, learningActivityVersionId: 'version' }],
  },
  { ...lesson, kind: 'assignment' as const, id: 'practice', title: 'Практика' },
];
const first = {
  seatId: 'a',
  label: 'Аня',
  lessonId: 'read',
  completedAt: '2026-12-19T21:30:00Z',
  firstOpened: '2026-12-19T20:00:00Z',
};
const rows = [
  first,
  first,
  {
    ...first,
    lessonId: 'mixed',
    completedAt: '2026-12-20T07:00:00Z',
    practices: [{ id: 'trial', title: 'Схема', status: 'changes_requested' as const }],
    help: { status: 'requested' as const },
  },
  {
    ...first,
    lessonId: 'practice',
    completedAt: '2026-12-21T07:00:00Z',
    practices: [{ id: 'other', title: 'Проект', status: 'submitted' as const }],
  },
  {
    ...first,
    seatId: 'b',
    label: 'Антон',
    lessonId: 'practice',
    completedAt: null,
    firstOpened: null,
    practices: [{ id: 'other', title: 'Проект', status: 'excused' as const }],
  },
  { ...first, seatId: 'b', label: 'Антон', lessonId: 'read', completedAt: '2026-12-19T20:30:00Z' },
  { ...first, seatId: 'removed', lessonId: 'outside' },
];

describe('course study overview', () => {
  it('counts participants once, keeps practice and exemptions separate, and buckets only material marks in school time', () => {
    const data = courseStudyOverview(lessons, rows, 'Europe/Moscow');
    expect(data.groups.all.size).toBe(2);
    expect([...data.groups.excused]).toEqual(['b']);
    expect([...data.groups.pending]).toEqual(['a']);
    expect([...data.groups.needsHelp]).toEqual(['a']);
    expect([...data.groups.review]).toEqual(['a']);
    expect(data.groups.readers.size).toBe(2);
    expect(data.days.map(({ key, marks, people }) => [key, marks, people.size])).toEqual([
      ['2026-12-19', 1, 1],
      ['2026-12-20', 2, 1],
    ]);
    expect(data.students[0]?.lessons.get('mixed')?.reasons).toContain('Схема · Нужна доработка');
  });

  it('never treats a missing practice status as acceptance or an open as reading', () => {
    const data = courseStudyOverview(
      lessons,
      [{ ...first, lessonId: 'mixed', completedAt: 'invalid' }],
      'UTC',
    );
    expect(data.days).toHaveLength(0);
    expect(data.groups.opened.size).toBe(1);
    expect(data.groups.pending.size).toBe(0);
    expect(data.students[0]?.lessons.get('mixed')?.title).toBe('Проверьте журнал');
  });

  it('filters the matrix and opens the exact lesson report without a new fetch', async () => {
    const run: ClassroomCourseRun = {
      id: 'run',
      courseId: 'course',
      courseVersionId: 'version',
      versionNumber: 1,
      title: 'Курс',
      summary: null,
      dueAt: null,
      status: 'open',
      publishedAt: first.completedAt,
      startedCount: 0,
      submittedCount: 0,
      sections: [{ id: 'section', title: 'Раздел', summary: null, position: 1, lessons }],
    };
    const select = vi.fn();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(createElement(CourseStudyOverview, { run, rows, onSelectLesson: select })),
      );
      const details = host.querySelector('details')!;
      await act(async () => {
        details.open = true;
        details.dispatchEvent(new Event('toggle'));
      });
      expect(host.querySelectorAll('tbody tr')).toHaveLength(2);
      const group = [
        ...host.querySelectorAll<HTMLButtonElement>('.study-overview-groups button'),
      ].find((button) => button.textContent?.includes('Освобождение'.toLowerCase()))!;
      await act(async () => group.click());
      expect(host.querySelectorAll('tbody tr')).toHaveLength(1);
      expect(host.querySelector('tbody th')?.textContent).toBe('Антон');
      await act(async () =>
        host
          .querySelector<HTMLButtonElement>('tbody td button[aria-label*="Освобождение"]')!
          .click(),
      );
      expect(host.querySelector('aside')?.textContent).toContain('Проект · Освобождение');
      await act(async () => host.querySelector<HTMLButtonElement>('aside button')!.click());
      expect(select).toHaveBeenCalledWith('practice');
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
  });
});
