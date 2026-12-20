import { describe, expect, it } from 'vitest';
import type { GradebookEntry } from '../../api';
import { transferStatus } from '../../components/JournalReconciliation';

describe('Сверка отметок с внешним журналом', () => {
  const grade: GradebookEntry = {
    seatId: 'seat',
    displayLabel: 'Ирина',
    assignmentId: 'a',
    assignmentTitle: 'Практика',
    attemptId: 'b',
    attemptNumber: 1,
    state: 'completed',
    submittedAt: null,
    points: 9,
    maxPoints: 10,
    percentage: 90,
    displayGrade: '5',
    outcome: 'passed',
    feedback: null,
    publishedAt: '2026-12-20T08:30:00Z',
    canonicalState: null,
    compatibilityDiagnostic: null,
  };
  it('включает только опубликованную оценку', () => {
    expect(transferStatus(grade)).toBe('К сверке');
    expect(transferStatus({ ...grade, publishedAt: null })).not.toBe('К сверке');
    expect(transferStatus({ ...grade, displayGrade: null })).not.toBe('К сверке');
  });
  it('не предлагает старую оценку при возврате, ожидании проверки и освобождении', () => {
    expect(transferStatus({ ...grade, state: 'changes_requested' })).toBe('На доработке');
    expect(transferStatus({ ...grade, state: 'submitted' })).toBe('На проверке');
    expect(transferStatus({ ...grade, outcome: 'excused' })).toBe('Освобождение');
  });
});
