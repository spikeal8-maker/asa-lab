import { describe, it, expect } from 'vitest';
import type { GradebookEntry } from '../../api';
import {
  courseJournalCsv,
  courseJournalXlsx,
  practiceSummary,
  reviewNeighbours,
} from '../course-journal';

function row(seatId: string, state: GradebookEntry['state'] = 'waiting_review'): GradebookEntry {
  return {
    seatId,
    displayLabel: seatId,
    state,
    courseRunId: 'run',
    courseTitle: 'Первый',
    assignmentId: 'same',
    assignmentTitle: 'Домашнее задание',
    attemptId: 'a',
    attemptNumber: 1,
    submittedAt: null,
    points: null,
    maxPoints: 10,
    percentage: null,
    displayGrade: null,
    outcome: null,
    feedback: null,
    publishedAt: null,
    canonicalState: null,
    compatibilityDiagnostic: null,
  };
}
describe('course practice queue', () => {
  it('preserves the next pupil in the same occurrence after the teacher grades the current one', () => {
    const current = row('B', 'completed');
    const entries = [
      row('A'),
      current,
      { ...row('C'), assignmentId: 'other' },
      { ...row('D'), courseRunId: 'other' },
      { ...row('E'), removedFromClass: true },
      row('F'),
    ];
    const list = reviewNeighbours(entries, current, 'waiting', '');
    expect(list.filtered.map((item) => item.seatId)).toEqual(['A', 'F']);
    expect(list.next?.seatId).toBe('F');
    expect(list.previous?.seatId).toBe('A');
    expect(reviewNeighbours(entries, current, 'checked', '').filtered).toEqual([current]);
    expect(reviewNeighbours(entries, current, 'waiting', 'a').next?.seatId).toBe('A');
  });
  it('does not navigate to absent participation', () => {
    const current = row('A');
    const items = [
      current,
      row('B', 'not_applicable'),
      row('C', 'changes_requested'),
      row('D', 'in_progress'),
    ];
    expect(reviewNeighbours(items, current, 'all', '').filtered).toHaveLength(3);
    expect(reviewNeighbours(items, current, 'returned', '').next?.seatId).toBe('C');
    expect(reviewNeighbours(items, current, 'started', '').next?.seatId).toBe('D');
  });
  it('counts exact selected completions without counting excused or hidden assignments', () => {
    const cells = new Map<string, GradebookEntry>([
      [
        'a:1',
        {
          ...row('a', 'completed'),
          canonicalState: {
            flags: [],
            workflowState: 'completed',
            learnerMessageCode: null,
            selectedResult: {
              completionValue: true,
              attemptId: 'attempt',
              resultRevisionId: null,
              compatibilityAssessmentResultId: null,
              rawPoints: null,
              maxPoints: null,
              percentageBasisPoints: null,
              displayGrade: null,
              outcome: 'passed',
              publishedAt: '2026-12-15T00:00:00Z',
            },
          },
        },
      ],
      ['a:2', row('a', 'completed')],
      ['a:3', { ...row('a'), outcome: 'excused' as const }],
      ['a:4', row('a', 'waiting_review')],
      ['a:5', row('a', 'changes_requested')],
      ['a:6', row('a')],
      ['b:1', { ...row('b'), courseRunId: 'other' }],
    ]);
    const result = practiceSummary(
      'run',
      [
        ['a', 'Иван'],
        ['b', 'Пётр'],
      ],
      ['1', '2', '3', '4', '5'].map((id) => [id, id]),
      cells,
    );
    expect(result).toEqual([
      { name: 'Иван', seat: 'a', assigned: 4, completed: 1, waiting: 1, returned: 1, excused: 1 },
    ]);
  });

  it('writes an Excel workbook with literal text, a numeric zero, a missing score and no private feedback', async () => {
    const { unzipSync, strFromU8 } = await import('three/addons/libs/fflate.module.js');
    const blob = await courseJournalXlsx(
      [['a', '=2+2']],
      [['same', '<Свет> & ток']],
      new Map([['a:same', { ...row('a'), points: 0, feedback: 'Личный отзыв' }]]),
      () => 'Принято',
    );
    const zip = unzipSync(new Uint8Array(await blob.arrayBuffer()));
    const sheet = strFromU8(zip['xl/worksheets/sheet1.xml']!);
    expect(sheet).toContain('&lt;Свет&gt; &amp; ток');
    expect(sheet).toContain('=2+2</t>');
    expect(sheet).toContain('<c r="E2"><v>0</v></c>');
    expect(sheet).not.toMatch(/<f>|Личный отзыв|r="G2"/);
    expect(strFromU8(zip['xl/workbook.xml']!)).toContain('Журнал');
  });
  it('exports only the visible subset, quotes separators and protects spreadsheet formulas without losing zeros', () => {
    const entry = {
      ...row('a'),
      assignmentTitle: '"Раздел";тема',
      points: 0,
      feedback: 'Личный отзыв',
    };
    const cells = new Map<string, GradebookEntry>([
      ['a:same', entry],
      ['b:same', { ...row('b'), removedFromClass: true }],
      ['a:extra', { ...entry, assignmentTitle: 'Скрытое' }],
    ]);
    const csv = courseJournalCsv(
      [
        ['a', '  =2+2'],
        ['b', 'Удалён'],
      ],
      [['same', entry.assignmentTitle]],
      cells,
      () => 'Принято',
    );
    expect(csv).toContain("'  =2+2");
    expect(csv).toContain('"""Раздел"";тема"');
    expect(csv).toContain('"0";"10";""');
    expect(csv).not.toMatch(/Удалён|Скрытое|Личный отзыв/);
  });
});
