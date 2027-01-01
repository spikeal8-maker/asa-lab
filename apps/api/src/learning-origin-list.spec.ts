import { describe, expect, it, vi } from 'vitest';
import type { FastifyRequest } from 'fastify';
import type pg from 'pg';
import { OriginLearnerList, readOriginLearnerList } from './learning-origin-list.js';
import type { EvidenceRow } from './learning-canonical-projection.service.js';
import { ProjectsController } from './projects.controller.js';
import { STUDENT_SESSION_COOKIE } from './seat-context.js';
import { SESSION_COOKIE } from './tokens.js';

const seatId = '50000000-0000-4000-8000-000000000001';
const assignmentId = '40000000-0000-4000-8000-000000000001';
const runId = '30000000-0000-4000-8000-000000000001';
const projectId = '70000000-0000-4000-8000-000000000001';
const participationId = '80000000-0000-4000-8000-000000000001';
const asOf = '2026-09-29T12:00:00.000Z';

function evidence(kind: EvidenceRow['kind'], activityRunId = runId): EvidenceRow {
  return {
    tenantId: '10000000-0000-4000-8000-000000000001',
    schoolId: '20000000-0000-4000-8000-000000000001',
    classroomId: '30000000-0000-4000-8000-000000000002',
    classroomAssignmentId: assignmentId,
    kind,
    dueAt: null,
    assignmentStatus: 'open',
    seatId,
    accountId: null,
    principalId: '60000000-0000-4000-8000-000000000001',
    learnerId: '90000000-0000-4000-8000-000000000001',
    identityResolution: 'learner_identity',
    seatStatus: 'active',
    classroomAccess: 'active',
    legacyWork: null,
    courseProgressPresent: kind === 'course_project',
    activityRunId,
    participation: { applicable: true, status: 'active', excused: false },
    attempt: {
      id: 'a0000000-0000-4000-8000-000000000001',
      attemptNumber: 1,
      revisionOfAttemptId: null,
      state: 'in_progress',
      reviewDecision: null,
      startedAt: '2026-09-29T11:00:00.000Z',
      submittedAt: null,
      lateState: null,
    },
    selectedAttemptExists: false,
    resultSelectionSource: 'canonical',
    selectedAttemptId: null,
    selectedResult: null,
    selectionConflict: null,
    validUnselectedResultCount: 0,
    compatibilityGradingUnknown: false,
    reusableAuthoredContent: true,
    projectId,
  };
}

function row(kind: 'direct' | 'course', activityRunId = runId, blockId: string | null = null) {
  return {
    context: {
      projectId,
      seatId,
      classroomAssignmentId: assignmentId,
      activityRunId,
      participationId,
      sourceKind: kind,
      courseBlockId: blockId,
      brief: 'Exact brief',
      goal: 'Exact goal',
      blocks: [{ id: 'exact-block' }],
      blocksSnapshotPresent: true,
      submittedAt: null,
      snapshotRevision: null,
      updatedAt: asOf,
    },
    evidence: evidence(kind === 'direct' ? 'direct_project' : 'course_project', activityRunId),
  };
}

describe('origin learner list adapter', () => {
  it('keeps Direct work and its pre-Start run target exact, with no handout inference', async () => {
    const query = vi.fn(async (sql: string) => ({
      rows: sql.includes('learning_origin_learner_list')
        ? [row('direct')]
        : [{ seat_id: seatId, classroom_assignment_id: assignmentId, activity_run_id: runId }],
    }));
    const list = await readOriginLearnerList({ query } as unknown as pg.Pool, seatId, null);
    expect(list.directWork(seatId, assignmentId)).toMatchObject({
      projectId,
      activityRunId: runId,
      canonicalState: { workflowState: 'in_progress' },
    });
    expect(list.directRunId(seatId, assignmentId)).toBe(runId);
    expect(list.directWork('wrong-seat', assignmentId)).toBeNull();
    const ambiguous = new OriginLearnerList(
      [row('direct'), row('direct', '30000000-0000-4000-8000-000000000099')],
      [
        { seat_id: seatId, classroom_assignment_id: assignmentId, activity_run_id: runId },
        { seat_id: seatId, classroom_assignment_id: assignmentId, activity_run_id: runId },
      ],
      asOf,
    );
    expect(ambiguous.directAmbiguous(seatId, assignmentId)).toBe(true);
    expect(ambiguous.directRunId(seatId, assignmentId)).toBeNull();
    const denied = new OriginLearnerList(
      [],
      [{ seat_id: seatId, classroom_assignment_id: assignmentId, activity_run_id: runId }],
      asOf,
      [
        {
          seat_id: seatId,
          source_kind: 'direct',
          classroom_assignment_id: assignmentId,
          activity_run_id: runId,
          course_block_id: null,
        },
      ],
    );
    expect(denied.directHasOrigin(seatId, assignmentId)).toBe(true);
    expect(denied.directWork(seatId, assignmentId)).toBeNull();
    expect(denied.directRunId(seatId, assignmentId)).toBeNull();
    expect(query).toHaveBeenCalledWith(expect.stringContaining('learning_origin_learner_list'), [
      seatId,
      null,
    ]);
  });

  it('keeps sibling Course blocks separate and treats duplicated exact keys as unavailable', () => {
    const siblingRun = '30000000-0000-4000-8000-000000000003';
    const first = row('course', runId, 'first');
    const second = row('course', siblingRun, 'second');
    second.context.projectId = '70000000-0000-4000-8000-000000000002';
    second.evidence.projectId = second.context.projectId;
    const list = new OriginLearnerList([first, second], [], asOf);
    expect(list.courseWork(seatId, runId, 'first')?.projectId).toBe(projectId);
    expect(list.courseWork(seatId, siblingRun, 'second')?.projectId).toBe(second.context.projectId);
    expect(list.courseWork(seatId, runId, 'second')).toBeNull();
    expect(
      new OriginLearnerList([first, first], [], asOf).courseWork(seatId, runId, 'first'),
    ).toBeNull();
    expect(
      new OriginLearnerList([first, first], [], asOf).courseHasOrigin(seatId, runId, 'first'),
    ).toBe(true);
  });

  it('keeps a null-block Course lesson separate from Activity blocks and suppresses denied origins', () => {
    const lesson = row('course', runId, null);
    const activity = row('course', '30000000-0000-4000-8000-000000000003', 'lesson');
    activity.context.projectId = '70000000-0000-4000-8000-000000000003';
    activity.evidence.projectId = activity.context.projectId;
    const list = new OriginLearnerList([lesson, activity], [], asOf);
    expect(list.courseLessonWork(seatId, runId)?.projectId).toBe(projectId);
    expect(list.courseWork(seatId, runId, 'lesson')).toBeNull();
    expect(list.courseWork(seatId, activity.context.activityRunId, 'lesson')?.projectId).toBe(
      activity.context.projectId,
    );
    const denied = new OriginLearnerList([], [], asOf, [
      {
        seat_id: seatId,
        source_kind: 'course',
        classroom_assignment_id: assignmentId,
        activity_run_id: runId,
        course_block_id: null,
      },
    ]);
    expect(denied.courseLessonHasOrigin(seatId, runId)).toBe(true);
    expect(denied.courseLessonWork(seatId, runId)).toBeNull();
  });
});

describe('personal project publication badges', () => {
  const account = { tenantId: 'tenant', principalId: 'account-owner', userId: 'user' };
  const seat = { tenantId: 'tenant', principalId: 'seat-owner', seatId, classroomId: 'class' };
  const personal = { id: projectId, scope: 'personal', status: 'active' };

  function fixture(items: unknown[], studentToken?: string) {
    const activeContext = { resolve: vi.fn(async () => account) };
    const seatContext = {
      resolve: vi.fn(async (token: string) => (token === 'student' ? seat : null)),
    };
    const listUseCase = { execute: vi.fn(async () => ({ ok: true, value: items })) };
    const query = vi.fn();
    const controller = Object.create(ProjectsController.prototype) as ProjectsController;
    Object.assign(controller, { activeContext, seatContext, listUseCase, pool: { query } });
    const cookies = {
      [SESSION_COOKIE]: 'account',
      ...(studentToken ? { [STUDENT_SESSION_COOKIE]: studentToken } : {}),
    };
    const list = () =>
      controller.list(
        { cookies } as unknown as FastifyRequest,
        'personal',
        undefined,
        undefined,
        undefined,
        'active',
        undefined,
        '40',
        undefined,
        undefined,
        undefined,
        'true',
      );
    return { list, query, activeContext, listUseCase };
  }

  it.each([false, true])(
    'reads visible owner projects in one batch (student=%s)',
    async (student) => {
      const hidden = { ...personal, id: 'hidden' };
      const privateCopy = { ...personal, id: 'private-copy' };
      const f = fixture([personal, hidden, privateCopy], student ? 'student' : undefined);
      f.query.mockResolvedValue({
        rows: [
          { project_id: privateCopy.id, published: false },
          { project_id: projectId, published: true },
        ],
      });
      expect(await f.list()).toEqual({
        items: [
          { ...personal, isPublished: true },
          hidden,
          { ...privateCopy, privateClassroomCopy: true },
        ],
        nextCursor: null,
      });
      const ids = [projectId, hidden.id, privateCopy.id];
      expect(f.query).toHaveBeenCalledTimes(1);
      expect(f.query).toHaveBeenCalledWith(
        expect.stringContaining('public.gallery_state($1,requested.project_id)'),
        [student ? seat.principalId : account.principalId, ids, ids],
      );
      if (student) expect(f.activeContext.resolve).not.toHaveBeenCalled();
    },
  );

  it('checks retained trash but never labels archive or classroom rows as public', async () => {
    const archived = { ...personal, id: 'archive', status: 'archived' };
    const trashed = { ...personal, status: 'trashed' };
    const classroom = { ...personal, id: 'shared', scope: 'classroom' };
    const f = fixture([archived, trashed, classroom]);
    f.query.mockResolvedValue({ rows: [{ project_id: projectId, published: true }] });
    expect((await f.list()).items).toEqual([
      archived,
      { ...trashed, isPublished: true },
      classroom,
    ]);
    expect(f.query).toHaveBeenCalledWith(expect.any(String), [
      account.principalId,
      [archived.id, projectId],
      [projectId],
    ]);
  });

  it('never falls back to the account when a student cookie has expired', async () => {
    const f = fixture([personal], 'expired');
    await expect(f.list()).rejects.toMatchObject({ status: 401 });
    expect(f.activeContext.resolve).not.toHaveBeenCalled();
    expect(f.listUseCase.execute).not.toHaveBeenCalled();
    expect(f.query).not.toHaveBeenCalled();
  });
});
