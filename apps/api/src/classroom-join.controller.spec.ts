import { describe, expect, it, vi } from 'vitest';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import type { ActiveContextUseCase } from '@asa-lab/identity';
import { ClassroomJoinController } from './classroom-join.controller.js';

function request(address: string): FastifyRequest {
  return {
    raw: { socket: { remoteAddress: '127.0.0.1' } },
    headers: { 'x-forwarded-for': address, 'user-agent': 'test-browser' },
    cookies: {},
  } as unknown as FastifyRequest;
}

function reply(): FastifyReply {
  return { setCookie: vi.fn(), clearCookie: vi.fn(), header: vi.fn() } as unknown as FastifyReply;
}

function seatRequest(): FastifyRequest {
  const value = request('203.0.113.10');
  value.cookies['asa_student_session'] = 'seat-session';
  return value;
}

describe('classroom seat sign-in abuse limits', () => {
  it('counts only failed exact class/candidate checks and limits the sixth invalid attempt', async () => {
    const query = vi.fn(async (sql: string) =>
      sql.includes('classroom_public_resolve_join_code')
        ? { rows: [{ tenant_id: 'tenant-id', classroom_id: 'classroom-id' }] }
        : { rows: [] },
    );
    const controller = new ClassroomJoinController(
      { query } as unknown as pg.Pool,
      {} as ActiveContextUseCase,
    );
    const body = { code: 'ABC DEF 234', studentCode: 'ACD234' };

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(
        controller.signIn(request(`203.0.113.${attempt + 1}`), reply(), body),
      ).rejects.toMatchObject({ status: 401 });
    }
    const sixthReply = reply();
    await expect(
      controller.signIn(request('203.0.113.99'), sixthReply, body),
    ).rejects.toMatchObject({ status: 429 });
    expect(sixthReply.header).toHaveBeenCalledWith('Retry-After', expect.any(String));
  });
});

describe('classroom course progress', () => {
  it('records completion against the seat from the session', async () => {
    const runId = '123e4567-e89b-42d3-a456-426614174010';
    const lessonId = '123e4567-e89b-42d3-a456-426614174011';
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('classroom_student_session_context')) {
        return {
          rows: [
            {
              seat_id: 'seat-id',
              classroom_id: 'classroom-id',
              classroom_title: '7А',
              display_label: 'Алина',
              teacher_display_name: 'Педагог',
              safe_mode: true,
              avatar_key: null,
              expires_at: '2026-08-21T20:00:00.000Z',
            },
          ],
        };
      }
      return {
        rows: [{ result_code: 'ok', completed_at: '2026-08-21T12:30:00.000Z' }],
      };
    });
    const controller = new ClassroomJoinController(
      { query } as unknown as pg.Pool,
      {} as ActiveContextUseCase,
    );

    await expect(
      controller.setCourseLessonProgress(seatRequest(), runId, lessonId, { completed: true }),
    ).resolves.toEqual({ completedAt: '2026-08-21T12:30:00.000Z' });
    expect(query).toHaveBeenLastCalledWith(
      expect.stringContaining('classroom_course_material_progress_set'),
      ['seat-id', runId, lessonId, true],
    );
  });

  it('loads and updates course progress for an account learner', async () => {
    const runId = '123e4567-e89b-42d3-a456-426614174010';
    const lessonId = '123e4567-e89b-42d3-a456-426614174011';
    const query = vi.fn(async (sql: string) => ({
      rows: sql.includes('progress_set_for_account')
        ? [{ result_code: 'ok', completed_at: '2026-08-21T12:30:00.000Z' }]
        : [],
    }));
    const activeContext = {
      resolve: vi.fn(async () => ({ accountId: 'account-id', principalId: 'account-principal' })),
    } as unknown as ActiveContextUseCase;
    const controller = new ClassroomJoinController({ query } as unknown as pg.Pool, activeContext);
    const accountRequest = request('203.0.113.20');
    accountRequest.cookies['asa_session'] = 'account-session';

    await expect(controller.accountCourseRuns(accountRequest)).resolves.toEqual({ items: [] });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('classroom_course_runs_for_account_v2'),
      ['account-id', 'account-principal'],
    );
    await expect(
      controller.setAccountCourseLessonProgress(accountRequest, runId, lessonId, {
        completed: true,
      }),
    ).resolves.toEqual({ completedAt: '2026-08-21T12:30:00.000Z' });
    expect(query).toHaveBeenLastCalledWith(
      expect.stringContaining('classroom_course_material_progress_set_for_account'),
      ['account-id', runId, lessonId, true],
    );
  });
});

describe('exact Course Activity sample route', () => {
  const activityRunId = '123e4567-e89b-42d3-a456-426614174012';

  it('uses the signed-in seat and returns the authorized pinned bytes', async () => {
    const image = Buffer.from('exact-sample');
    const query = vi.fn(async (sql: string) =>
      sql.includes('classroom_student_session_context')
        ? { rows: [{ seat_id: 'seat-id' }] }
        : {
            rows: [
              {
                sample_bytes: image,
                sample_content_type: 'image/png',
                content_hash: 'a'.repeat(64),
              },
            ],
          },
    );
    const controller = new ClassroomJoinController(
      { query } as unknown as pg.Pool,
      {} as ActiveContextUseCase,
    );
    const send = vi.fn();
    const response = { header: vi.fn().mockReturnThis(), type: vi.fn().mockReturnThis(), send };
    await controller.courseActivitySample(
      seatRequest(),
      response as unknown as FastifyReply,
      activityRunId,
    );
    expect(query).toHaveBeenLastCalledWith(
      expect.stringContaining('learning_course_activity_sample_for_viewer'),
      [activityRunId, null, 'seat-id'],
    );
    expect(response.header).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
    expect(response.type).toHaveBeenCalledWith('image/png');
    expect(send).toHaveBeenCalledWith(image);
  });

  it('returns the same safe absence for unauthorized or unavailable media', async () => {
    const query = vi.fn(async (sql: string) =>
      sql.includes('classroom_student_session_context')
        ? { rows: [{ seat_id: 'seat-id' }] }
        : { rows: [] },
    );
    const controller = new ClassroomJoinController(
      { query } as unknown as pg.Pool,
      {} as ActiveContextUseCase,
    );
    await expect(
      controller.courseActivitySample(seatRequest(), reply(), activityRunId),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('uses the authenticated Account identity without accepting a claimed seat', async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const activeContext = {
      resolve: vi.fn(async () => ({ accountId: 'account-id' })),
    } as unknown as ActiveContextUseCase;
    const controller = new ClassroomJoinController({ query } as unknown as pg.Pool, activeContext);
    const accountRequest = request('203.0.113.20');
    accountRequest.cookies['asa_session'] = 'account-session';
    await expect(
      controller.courseActivitySample(accountRequest, reply(), activityRunId),
    ).rejects.toMatchObject({ status: 404 });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('learning_course_activity_sample_for_viewer'),
      [activityRunId, 'account-id', null],
    );
  });
});

describe('exact Course manual material routes', () => {
  const runId = '123e4567-e89b-42d3-a456-426614174010';
  const lessonId = '123e4567-e89b-42d3-a456-426614174011';
  const versionId = '123e4567-e89b-42d3-a456-426614174012';
  const hash = 'a'.repeat(64);

  it('projects only safe published fields and links image/PDF to the course proof', async () => {
    const query = vi.fn(async (sql: string) =>
      sql.includes('classroom_student_session_context')
        ? { rows: [{ seat_id: 'seat-id' }] }
        : {
            rows: [
              {
                version_id: versionId,
                version_number: 1,
                content_digest: 'digest',
                title: 'Manual',
                blocks: [
                  { type: 'paragraph', text: 'Read first' },
                  { type: 'image', alt: 'Figure', contentHash: hash },
                  { type: 'file', name: 'lesson.pdf', contentHash: hash },
                ],
              },
            ],
          },
    );
    const controller = new ClassroomJoinController(
      { query } as unknown as pg.Pool,
      {} as ActiveContextUseCase,
    );
    const result = await controller.courseManualMaterial(seatRequest(), runId, lessonId, 'manual');
    expect(result).toEqual({
      source: { kind: 'published', id: versionId, versionNumber: 1, contentDigest: 'digest' },
      title: 'Manual',
      blocks: [
        { type: 'paragraph', text: 'Read first' },
        {
          type: 'image',
          alt: 'Figure',
          contentHash: hash,
          src: `/api/class-join/course-runs/${runId}/lessons/${lessonId}/materials/manual/image/${hash}`,
        },
        {
          type: 'file',
          name: 'lesson.pdf',
          contentHash: hash,
          src: `/api/class-join/course-runs/${runId}/lessons/${lessonId}/materials/manual/file/${hash}`,
        },
      ],
    });
    expect(query).toHaveBeenLastCalledWith(
      expect.stringContaining('learning_course_manual_material_for_viewer'),
      [runId, lessonId, 'manual', null, 'seat-id'],
    );
  });

  it('requires account identity and a server proof before returning immutable media bytes', async () => {
    const bytes = Buffer.from('%PDF-1.4 exact');
    const query = vi.fn(async () => ({
      rows: [{ media_bytes: bytes, content_type: 'application/pdf', content_hash: hash }],
    }));
    const activeContext = {
      resolve: vi.fn(async () => ({ accountId: 'account-id' })),
    } as unknown as ActiveContextUseCase;
    const controller = new ClassroomJoinController({ query } as unknown as pg.Pool, activeContext);
    const accountRequest = request('203.0.113.20');
    accountRequest.cookies['asa_session'] = 'account-session';
    const send = vi.fn();
    const response = { header: vi.fn().mockReturnThis(), type: vi.fn().mockReturnThis(), send };
    await controller.courseManualMedia(
      accountRequest,
      response as unknown as FastifyReply,
      runId,
      lessonId,
      'manual',
      'file',
      hash,
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('learning_course_manual_media_for_viewer'),
      [runId, lessonId, 'manual', 'account-id', null, 'task-file', hash],
    );
    expect(send).toHaveBeenCalledWith(bytes);
    expect(response.header).toHaveBeenCalledWith('cache-control', 'private, no-store');
    expect(response.header).toHaveBeenCalledWith('x-content-type-options', 'nosniff');
  });
});

describe('immutable classroom submissions', () => {
  it('submits a quiz for the session seat and returns released correctness', async () => {
    const assignmentId = '123e4567-e89b-42d3-a456-426614174020';
    const questionId = '123e4567-e89b-42d3-a456-426614174021';
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('classroom_student_session_context')) {
        return {
          rows: [
            {
              seat_id: 'seat-id',
              classroom_id: 'classroom-id',
              classroom_title: '7А',
              display_label: 'Алина',
              teacher_display_name: 'Педагог',
              safe_mode: true,
              avatar_key: null,
              expires_at: '2026-08-21T20:00:00.000Z',
            },
          ],
        };
      }
      return {
        rows: [
          {
            result_code: 'ok',
            attempt_id: 'attempt-id',
            submission_id: 'submission-id',
            attempt_number: '1',
            raw_points: '2',
            max_points: '3',
            percentage_basis_points: '6666',
            outcome: 'passed',
            late_state: 'on_time',
            question_results: [
              { questionVersionId: questionId, correct: true, points: 2, maxPoints: 2 },
            ],
            reused: false,
          },
        ],
      };
    });
    const controller = new ClassroomJoinController(
      { query } as unknown as pg.Pool,
      {} as ActiveContextUseCase,
    );
    await expect(
      controller.submitQuiz(seatRequest(), assignmentId, {
        answers: [{ questionVersionId: questionId, answer: { value: 'b' } }],
        clientRequestId: 'quiz:test:0001',
      }),
    ).resolves.toMatchObject({
      attemptId: 'attempt-id',
      points: 2,
      maxPoints: 3,
      percentage: 66.66,
      outcome: 'passed',
    });
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining('quiz_submission_create'), [
      'seat-id',
      assignmentId,
      expect.stringContaining(questionId),
      'quiz:test:0001',
    ]);
  });

  it('returns the numbered immutable attempt created for the seat', async () => {
    const assignmentId = '123e4567-e89b-42d3-a456-426614174020';
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('classroom_student_session_context')) {
        return {
          rows: [
            {
              seat_id: 'seat-id',
              classroom_id: 'classroom-id',
              classroom_title: '7А',
              display_label: 'Алина',
              teacher_display_name: 'Педагог',
              safe_mode: true,
              avatar_key: null,
              expires_at: '2026-08-21T20:00:00.000Z',
            },
          ],
        };
      }
      if (sql.includes('learning_direct_assignment_seat_visible')) {
        return { rows: [{ visible: true }] };
      }
      if (sql.includes('learning_course_activity_assignment_is_shared')) {
        return { rows: [{ shared: false }] };
      }
      if (sql.includes('learning_legacy_direct_provenance')) {
        return {
          rows: [{ proof: { legacyDirect: true, startAllowed: false, submitAllowed: true } }],
        };
      }
      if (sql.includes('principal_for_seat')) {
        return { rows: [{ principal_id: 'learner-principal-id' }] };
      }
      return {
        rows: [
          {
            result_code: 'ok',
            participation_id: 'participation-id',
            attempt_id: 'attempt-id',
            submission_id: 'submission-id',
            attempt_number: '1',
            attempt_state: 'submitted',
            project_id: 'project-id',
            project_version_id: 'project-version-id',
            submitted_at: '2026-08-22T12:00:00.000Z',
            late_state: 'on_time',
            reused: false,
          },
        ],
      };
    });
    const controller = new ClassroomJoinController(
      { query } as unknown as pg.Pool,
      {} as ActiveContextUseCase,
    );

    await expect(
      controller.submitAssignment(seatRequest(), assignmentId, {
        submitted: true,
        clientRequestId: 'submit:test:0001',
        expectedRevision: 1,
      }),
    ).resolves.toEqual({
      projectId: 'project-id',
      projectVersionId: 'project-version-id',
      participationId: 'participation-id',
      attemptId: 'attempt-id',
      submissionId: 'submission-id',
      attemptNumber: 1,
      state: 'submitted',
      submittedAt: '2026-08-22T12:00:00.000Z',
      lateState: 'on_time',
      reused: false,
    });
    expect(query).toHaveBeenLastCalledWith(
      expect.stringContaining('learning_direct_project_submission_create'),
      ['learner-principal-id', 'seat-id', assignmentId, 'submit:test:0001', 1],
    );
  });

  it('rejects the old project-link route for a canonical participation', async () => {
    const assignmentId = '123e4567-e89b-42d3-a456-426614174020';
    const projectId = '123e4567-e89b-42d3-a456-426614174021';
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('classroom_student_session_context')) {
        return {
          rows: [
            {
              seat_id: 'seat-id',
              classroom_id: 'classroom-id',
              classroom_title: '7А',
              display_label: 'Алина',
              teacher_display_name: 'Педагог',
              safe_mode: true,
              avatar_key: null,
              expires_at: '2026-08-21T20:00:00.000Z',
            },
          ],
        };
      }
      if (sql.includes('principal_for_seat')) {
        return { rows: [{ principal_id: 'learner-principal-id' }] };
      }
      if (sql.includes('learning_direct_assignment_seat_visible')) {
        return { rows: [{ visible: true }] };
      }
      if (sql.includes('learning_course_activity_assignment_is_shared')) {
        return { rows: [{ shared: false }] };
      }
      if (sql.includes('learning_legacy_direct_provenance')) {
        return {
          rows: [{ proof: { legacyDirect: false, startAllowed: false, submitAllowed: false } }],
        };
      }
      return {
        rows: [
          {
            result_code: 'ok',
            participation_id: 'participation-id',
            attempt_id: 'attempt-id',
            attempt_number: '1',
            attempt_state: 'in_progress',
            project_id: projectId,
            reused: false,
          },
        ],
      };
    });
    const controller = new ClassroomJoinController(
      { query } as unknown as pg.Pool,
      {} as ActiveContextUseCase,
    );

    await expect(
      controller.startAssignment(seatRequest(), assignmentId, { projectId }),
    ).rejects.toMatchObject({ status: 409 });
    expect(
      query.mock.calls.some(([sql]) => sql.includes('learning_direct_project_attempt_start')),
    ).toBe(false);
    expect(query.mock.calls.some(([sql]) => sql.includes('classroom_assignment_work_start'))).toBe(
      false,
    );
  });

  it('continues an exact linked historical Direct Project without a Start write', async () => {
    const assignmentId = '123e4567-e89b-42d3-a456-426614174030';
    const projectId = '123e4567-e89b-42d3-a456-426614174031';
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('classroom_student_session_context'))
        return { rows: [{ seat_id: 'seat-id' }] };
      if (sql.includes('principal_for_seat')) return { rows: [{ principal_id: 'seat-principal' }] };
      if (sql.includes('learning_direct_assignment_seat_visible'))
        return { rows: [{ visible: true }] };
      if (sql.includes('learning_course_activity_assignment_is_shared'))
        return { rows: [{ shared: false }] };
      if (
        sql.includes('learning_legacy_direct_provenance') ||
        sql.includes('learning_legacy_assignment_write_provenance')
      )
        return {
          rows: [{ proof: { legacyDirect: true, startAllowed: false, submitAllowed: true } }],
        };
      if (sql.includes('classroom_assignments_for_seat'))
        return { rows: [{ project_id: projectId, submitted_at: null }] };
      return { rows: [] };
    });
    const controller = new ClassroomJoinController(
      { query, connect: vi.fn(async () => ({ query, release: vi.fn() })) } as unknown as pg.Pool,
      {} as ActiveContextUseCase,
    );
    await expect(
      controller.startAssignment(seatRequest(), assignmentId, { projectId, legacyOnly: true }),
    ).resolves.toMatchObject({ projectId, reused: true, attemptId: null });
    const statements = query.mock.calls.map(([sql]) => sql);
    expect(statements).toContain('BEGIN');
    expect(statements).toContain('COMMIT');
    expect(
      statements.some((sql) => sql.includes('learning_legacy_assignment_write_provenance')),
    ).toBe(true);
    expect(statements.some((sql) => /\b(?:INSERT|UPDATE|DELETE)\b/i.test(sql))).toBe(false);
    expect(statements.some((sql) => sql.includes('classroom_assignment_work_start'))).toBe(false);
  });

  it('does not let the learner mutate a submitted snapshot back into a draft', async () => {
    const controller = new ClassroomJoinController(
      { query: vi.fn() } as unknown as pg.Pool,
      {} as ActiveContextUseCase,
    );
    await expect(
      controller.submitAssignment(seatRequest(), '123e4567-e89b-42d3-a456-426614174020', {
        submitted: false,
      }),
    ).rejects.toMatchObject({ status: 409 });
  });
});

describe('origin Direct learner list', () => {
  it('projects one exact started Project for Seat and Account while retaining legacy fallback', async () => {
    const seatId = '50000000-0000-4000-8000-000000000001';
    const accountId = '51000000-0000-4000-8000-000000000001';
    const assignmentId = '54000000-0000-4000-8000-000000000001';
    const runId = '55000000-0000-4000-8000-000000000001';
    const projectId = '57000000-0000-4000-8000-000000000001';
    const row = {
      id: assignmentId,
      seat_id: seatId,
      classroom_title: '7А',
      title: 'Exact Direct',
      brief: 'Build',
      goal: null,
      module_key: 'electronics',
      due_at: null,
      status: 'open',
      sample_image: null,
      project_id: null,
      submitted_at: null,
      snapshot_revision: null,
      updated_at: null,
      task_blocks: null,
      legacy_provenance: {
        legacyDirect: true,
        legacyProjectReadable: true,
        startAllowed: false,
        submitAllowed: true,
      },
    };
    let origins = [
      {
        context: {
          projectId,
          seatId,
          classroomAssignmentId: assignmentId,
          activityRunId: runId,
          participationId: '58000000-0000-4000-8000-000000000001',
          sourceKind: 'direct',
          courseBlockId: null,
          brief: 'Exact brief',
          goal: 'Exact goal',
          blocks: [{ id: 'exact-block' }],
          blocksSnapshotPresent: true,
          submittedAt: null,
          snapshotRevision: null,
          updatedAt: '2026-09-29T11:00:00.000Z',
        },
        evidence: {
          tenantId: '60000000-0000-4000-8000-000000000001',
          schoolId: '61000000-0000-4000-8000-000000000001',
          classroomId: '62000000-0000-4000-8000-000000000001',
          classroomAssignmentId: assignmentId,
          kind: 'direct_project',
          dueAt: null,
          assignmentStatus: 'open',
          seatId,
          accountId,
          principalId: '63000000-0000-4000-8000-000000000001',
          learnerId: '64000000-0000-4000-8000-000000000001',
          identityResolution: 'learner_identity',
          seatStatus: 'active',
          classroomAccess: 'active',
          legacyWork: null,
          courseProgressPresent: false,
          activityRunId: runId,
          participation: { applicable: true, status: 'active', excused: false },
          attempt: {
            id: '65000000-0000-4000-8000-000000000001',
            attemptNumber: 1,
            revisionOfAttemptId: null,
            state: 'in_progress',
            reviewDecision: null,
            startedAt: '2026-09-29T10:00:00.000Z',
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
        },
      },
    ];
    let presenceRows: Array<Record<string, unknown>> = [];
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('classroom_student_session_context')) return { rows: [{ seat_id: seatId }] };
      if (sql.includes('classroom_assignments_for_')) return { rows: [row] };
      if (sql.includes('learning_direct_assignment_visibility_for_'))
        return {
          rows: [{ seat_id: seatId, classroom_assignment_id: assignmentId, visible: true }],
        };
      if (sql.includes('learning_origin_learner_list')) return { rows: origins };
      if (sql.includes('learning_origin_learner_presence')) return { rows: presenceRows };
      if (sql.includes('learning_direct_learner_runs'))
        return {
          rows: [
            { seat_id: seatId, classroom_assignment_id: assignmentId, activity_run_id: runId },
          ],
        };
      return { rows: [] };
    });
    const activeContext = {
      resolve: vi.fn(async () => ({ accountId })),
    } as unknown as ActiveContextUseCase;
    const controller = new ClassroomJoinController({ query } as unknown as pg.Pool, activeContext);
    const accountRequest = request('203.0.113.40');
    accountRequest.cookies['asa_session'] = 'account-session';
    for (const payload of [
      await controller.assignments(seatRequest()),
      await controller.accountAssignments(accountRequest),
    ]) {
      expect(payload.items[0]).toMatchObject({
        activityRunId: runId,
        projectId,
        brief: 'Exact brief',
        goal: 'Exact goal',
        blocks: [{ id: 'exact-block' }],
        canonicalState: { workflowState: 'in_progress', activityRunId: runId },
      });
    }
    const exactOrigin = origins[0];
    origins = [];
    row.project_id = '57000000-0000-4000-8000-000000000002';
    expect((await controller.assignments(seatRequest())).items[0]).toMatchObject({
      projectId: row.project_id,
      canonicalState: null,
      legacyStartAllowed: false,
      legacySubmitAllowed: true,
    });
    row.legacy_provenance = {
      legacyDirect: true,
      legacyProjectReadable: false,
      startAllowed: false,
      submitAllowed: false,
    };
    for (const payload of [
      await controller.assignments(seatRequest()),
      await controller.accountAssignments(accountRequest),
    ]) {
      expect(payload.items[0]).toMatchObject({
        projectId: null,
        submittedAt: null,
        snapshotRevision: null,
        updatedAt: null,
        canonicalState: null,
        legacyStartAllowed: false,
        legacySubmitAllowed: false,
      });
    }
    presenceRows = [
      {
        seat_id: seatId,
        source_kind: 'direct',
        classroom_assignment_id: assignmentId,
        activity_run_id: runId,
        course_block_id: null,
      },
    ];
    for (const payload of [
      await controller.assignments(seatRequest()),
      await controller.accountAssignments(accountRequest),
    ]) {
      expect(payload.items[0]).toMatchObject({
        activityRunId: null,
        projectId: null,
        submittedAt: null,
        snapshotRevision: null,
        updatedAt: null,
        canonicalState: null,
        legacyStartAllowed: false,
        legacySubmitAllowed: false,
      });
    }
    origins = [exactOrigin, exactOrigin];
    expect((await controller.assignments(seatRequest())).items[0]).toMatchObject({
      activityRunId: null,
      projectId: null,
      canonicalState: null,
    });
  });
});

describe('E1-FIX-11D4b learner course Activity occurrences', () => {
  it('projects per-block runtime and canonical state for both Account and StudentSeat reads', async () => {
    const seatId = '50000000-0000-4000-8000-000000000001';
    const accountId = '51000000-0000-4000-8000-000000000001';
    const runId = '52000000-0000-4000-8000-000000000001';
    const lessonId = '53000000-0000-4000-8000-000000000001';
    const assignmentA = '54000000-0000-4000-8000-000000000001';
    const assignmentB = '54000000-0000-4000-8000-000000000002';
    const activityRunA = '55000000-0000-4000-8000-000000000001';
    const activityRunB = '55000000-0000-4000-8000-000000000002';
    const versionA = '56000000-0000-4000-8000-000000000001';
    const versionB = '56000000-0000-4000-8000-000000000002';
    const projectA = '57000000-0000-4000-8000-000000000001';
    const courseRow = {
      viewer_seat_id: seatId,
      run_id: runId,
      course_id: '58000000-0000-4000-8000-000000000001',
      course_version_id: '59000000-0000-4000-8000-000000000001',
      version_number: 1,
      classroom_title: '7А',
      run_title: 'D4b course',
      run_summary: null,
      due_at: null,
      run_status: 'open',
      lesson_id: lessonId,
      source_lesson_id: '5a000000-0000-4000-8000-000000000001',
      section_title: 'Section',
      section_summary: null,
      section_position: 1,
      lesson_title: 'Activity lesson',
      lesson_summary: null,
      lesson_content: null,
      lesson_blocks: [
        { id: 'activity-a', type: 'activity', learningActivityVersionId: versionA },
        { id: 'activity-b', type: 'activity', learningActivityVersionId: versionB },
      ],
      lesson_kind: 'material',
      estimated_minutes: 15,
      lesson_position: 1,
      classroom_assignment_id: null,
      assignment_title: null,
      assignment_goal: null,
      assignment_brief: null,
      module_key: null,
      sample_image: null,
      project_id: null,
      submitted_at: null,
      snapshot_revision: null,
      work_updated_at: null,
      completed_at: null,
    };
    const occurrenceRows = [
      {
        seat_id: seatId,
        run_id: runId,
        lesson_id: lessonId,
        block_id: 'activity-a',
        activity_run_id: activityRunA,
        classroom_assignment_id: assignmentA,
        learning_activity_version_id: versionA,
        title: 'Electronics',
        goal: 'Build the authored circuit',
        task_blocks: { present: true, blocks: [{ id: 'authored-a', type: 'paragraph' }] },
        module_key: 'electronics',
        project_id: projectA,
        submitted_at: null,
        snapshot_revision: 7,
        work_updated_at: '2026-09-20T22:00:00.000Z',
        shared_assignment: false,
        academic_result_visible: true,
        modern_provenance: {
          modernCourseRun: true,
          activityRunId: activityRunA,
          projectReadable: true,
        },
      },
      {
        seat_id: seatId,
        run_id: runId,
        lesson_id: lessonId,
        block_id: 'activity-b',
        activity_run_id: activityRunB,
        classroom_assignment_id: assignmentB,
        learning_activity_version_id: versionB,
        title: '3D',
        goal: 'Build the authored model',
        task_blocks: { present: true, blocks: [{ id: 'authored-b', type: 'paragraph' }] },
        module_key: 'three-d',
        project_id: null,
        submitted_at: null,
        snapshot_revision: null,
        work_updated_at: null,
        shared_assignment: false,
        academic_result_visible: true,
        modern_provenance: {
          modernCourseRun: true,
          activityRunId: activityRunB,
          projectReadable: false,
        },
      },
    ];
    const evidenceBase = {
      tenantId: '60000000-0000-4000-8000-000000000001',
      schoolId: '61000000-0000-4000-8000-000000000001',
      classroomId: '62000000-0000-4000-8000-000000000001',
      kind: 'course_project',
      dueAt: null,
      assignmentStatus: 'open',
      seatId,
      accountId,
      principalId: '63000000-0000-4000-8000-000000000001',
      learnerId: null,
      identityResolution: 'seat_compatibility',
      seatStatus: 'active',
      classroomAccess: 'active',
      courseProgressPresent: false,
      attempt: null,
      selectedAttemptExists: false,
      resultSelectionSource: 'none',
      selectedAttemptId: null,
      selectedResult: null,
      selectionConflict: null,
      validUnselectedResultCount: 0,
      compatibilityGradingUnknown: false,
      reusableAuthoredContent: true,
    };
    const evidenceRows = [
      {
        ...evidenceBase,
        classroomAssignmentId: assignmentA,
        activityRunId: activityRunA,
        participation: { applicable: true, status: 'active', excused: false },
        legacyWork: {
          projectId: projectA,
          startedAt: '2026-09-20T21:00:00.000Z',
          submittedAt: null,
        },
      },
      {
        ...evidenceBase,
        classroomAssignmentId: assignmentB,
        activityRunId: activityRunB,
        participation: { applicable: true, status: 'active', excused: false },
        legacyWork: null,
      },
    ];
    let originRows: Array<{ context: Record<string, unknown>; evidence: Record<string, unknown> }> =
      [];
    let presenceRows: Array<Record<string, unknown>> = [];
    let accountLinkRevoked = false;
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('classroom_student_session_context')) {
        return {
          rows: [
            {
              seat_id: seatId,
              classroom_id: evidenceBase.classroomId,
              classroom_title: '7А',
              display_label: 'Learner',
              teacher_display_name: 'Teacher',
              safe_mode: true,
              avatar_key: null,
              expires_at: '2026-09-21T00:00:00.000Z',
            },
          ],
        };
      }
      if (sql.includes('learning_canonical_evidence_for_')) {
        return { rows: evidenceRows.map((evidence) => ({ evidence })) };
      }
      if (sql.includes('learning_origin_learner_list')) return { rows: originRows };
      if (sql.includes('learning_origin_learner_presence')) return { rows: presenceRows };
      if (sql.includes('classroom_course_activity_occurrences_for_')) {
        if (sql.includes('_for_account') && accountLinkRevoked)
          return {
            rows: occurrenceRows.map((row) => ({
              ...row,
              modern_provenance: { modernCourseRun: false, projectReadable: false },
              academic_result_visible: false,
              not_started_visible: false,
            })),
          };
        return { rows: occurrenceRows };
      }
      if (sql.includes('classroom_course_runs_for_')) {
        if (sql.includes('_for_account') && accountLinkRevoked)
          return {
            rows: [
              {
                ...courseRow,
                modern_provenance: { modernCourseRun: false, projectReadable: false },
              },
            ],
          };
        return { rows: [courseRow] };
      }
      return { rows: [] };
    });
    const activeContext = {
      resolve: vi.fn(async () => ({ accountId, principalId: evidenceBase.principalId })),
    } as unknown as ActiveContextUseCase;
    const controller = new ClassroomJoinController({ query } as unknown as pg.Pool, activeContext);
    const accountRequest = request('203.0.113.40');
    accountRequest.cookies['asa_session'] = 'account-session';

    Object.assign(courseRow, {
      classroom_assignment_id: assignmentA,
      project_id: projectA,
      snapshot_revision: 7,
      work_updated_at: '2026-09-20T22:00:00.000Z',
    });
    const [accountRead, seatRead] = await Promise.all([
      controller.accountCourseRuns(accountRequest),
      controller.courseRuns(seatRequest()),
    ]);

    for (const payload of [accountRead, seatRead]) {
      expect(payload.items[0]?.sections[0]?.lessons[0]?.projectId).toBeNull();
      const occurrences = payload.items[0]?.sections[0]?.lessons[0]?.activityOccurrences;
      expect(occurrences).toHaveLength(2);
      expect(occurrences?.[0]).toMatchObject({
        blockId: 'activity-a',
        activityRunId: activityRunA,
        classroomAssignmentId: assignmentA,
        learningActivityVersionId: versionA,
        moduleKey: 'electronics',
        requirement: 'required',
        projectId: projectA,
        snapshotRevision: 7,
        workOriginAmbiguous: false,
        canonicalState: {
          activityRunId: activityRunA,
          workflowState: 'in_progress',
        },
      });
      expect(occurrences?.[1]).toMatchObject({
        blockId: 'activity-b',
        activityRunId: activityRunB,
        classroomAssignmentId: assignmentB,
        learningActivityVersionId: versionB,
        moduleKey: 'three-d',
        requirement: 'required',
        projectId: null,
        workOriginAmbiguous: false,
        canonicalState: {
          activityRunId: activityRunB,
          workflowState: 'not_started',
        },
      });
    }
    // Pin the exact authorized principal for each SQL reader; duplicate
    // aliases can mask an incorrect Account-side projection.
    const queriedSql = query.mock.calls.map(([statement]) => statement);
    const accountOccurrenceSql = queriedSql.find((statement) =>
      statement.includes('FROM classroom_course_activity_occurrences_for_account($1)'),
    );
    const seatOccurrenceSql = queriedSql.find((statement) =>
      statement.includes('FROM classroom_course_activity_occurrences_for_seat($1)'),
    );
    expect(accountOccurrenceSql?.match(/AS academic_result_visible/g)).toHaveLength(1);
    expect(seatOccurrenceSql?.match(/AS academic_result_visible/g)).toHaveLength(1);
    expect(accountOccurrenceSql).toContain('$2, occurrence.seat_id, occurrence.activity_run_id');
    expect(accountOccurrenceSql).not.toContain(
      'principal_for_seat($1), occurrence.seat_id, occurrence.activity_run_id',
    );
    expect(seatOccurrenceSql).toContain(
      'principal_for_seat($1), occurrence.seat_id, occurrence.activity_run_id',
    );

    // Regression: both frozen Activity occurrences share one compatibility handout,
    // but Electronics is accepted while 3D is still waiting for review. Selected
    // academic results must be scoped to Seat + ActivityRun, never the handout.
    const sharedAttemptA = '66000000-0000-4000-8000-000000000091';
    const sharedAttemptB = '66000000-0000-4000-8000-000000000092';
    const sharedAcceptedResult = (attemptId: string, suffix: string) => ({
      id: `67000000-0000-4000-8000-0000000000${suffix}`,
      attemptId,
      rawPoints: 20,
      maxPoints: 20,
      percentageBasisPoints: 10000,
      displayGrade: '5',
      outcome: 'passed',
      publishedAt: '2026-10-27T09:30:00.000Z',
      completionValue: true,
    });
    const attempt = (
      id: string,
      state: 'submitted' | 'closed',
      reviewDecision: 'accepted' | 'changes_requested' | null,
    ) => ({
      id,
      attemptNumber: 1,
      state,
      reviewDecision,
      startedAt: '2026-10-27T09:00:00.000Z',
      submittedAt: '2026-10-27T09:20:00.000Z',
      lateState: 'on_time',
    });
    Object.assign(occurrenceRows[0], { shared_assignment: true });
    Object.assign(occurrenceRows[1], {
      classroom_assignment_id: assignmentA,
      shared_assignment: true,
      not_started_visible: true,
    });
    Object.assign(evidenceRows[0], {
      attempt: attempt(sharedAttemptA, 'closed', 'accepted'),
      selectedAttemptExists: true,
      resultSelectionSource: 'canonical',
      selectedAttemptId: sharedAttemptA,
      selectedRevision: sharedAcceptedResult(sharedAttemptA, '91'),
    });
    Object.assign(evidenceRows[1], {
      classroomAssignmentId: assignmentA,
      attempt: attempt(sharedAttemptB, 'submitted', null),
      participation: { applicable: true, status: 'active', excused: false },
    });

    for (const payload of [
      await controller.accountCourseRuns(accountRequest),
      await controller.courseRuns(seatRequest()),
    ]) {
      const practices = payload.items[0]?.sections[0]?.lessons[0]?.activityOccurrences;
      expect(practices?.map((item) => item.classroomAssignmentId)).toEqual([
        assignmentA,
        assignmentA,
      ]);
      expect(practices?.map((item) => item.requirement)).toEqual(['required', 'required']);
      expect(practices?.[0]?.canonicalState?.selectedResult?.completionValue).toBe(true);
      expect(practices?.[0]?.canonicalState?.activityRunId).toBe(activityRunA);
      expect(practices?.[1]?.canonicalState).toMatchObject({
        activityRunId: activityRunB,
        workflowState: 'submitted',
        selectedResult: null,
      });
      // Shared assignment metadata cannot grant access to either project's bytes.
      expect(practices?.map((item) => item.projectId)).toEqual([null, null]);
    }

    // On a legacy shared handout SQL cannot prove a unique modern Project.
    // The exact published academic result must survive that independent denial.
    const originalWorkRows = occurrenceRows.map((row) => ({ ...row }));
    for (const row of occurrenceRows) {
      Object.assign(row, {
        modern_provenance: { modernCourseRun: false, projectReadable: false },
        academic_result_visible: true,
        project_id: null,
        not_started_visible: false,
      });
    }
    for (const payload of [
      await controller.accountCourseRuns(accountRequest),
      await controller.courseRuns(seatRequest()),
    ]) {
      const practices = payload.items[0]?.sections[0]?.lessons[0]?.activityOccurrences;
      expect(practices?.[0]?.canonicalState?.selectedResult?.completionValue).toBe(true);
      expect(practices?.[1]?.canonicalState?.selectedResult ?? null).toBeNull();
      expect(practices?.map((practice) => practice.projectId)).toEqual([null, null]);
    }
    for (const [index, row] of occurrenceRows.entries()) {
      Object.assign(row, originalWorkRows[index]);
    }

    // Historical modern lineage does not prove the frozen version or current
    // academic authorization. Respect SQL's denial without Project/origin proof.
    Object.assign(occurrenceRows[0], {
      academic_result_visible: false,
      modern_provenance: {
        modernCourseRun: true,
        activityRunId: activityRunA,
        projectReadable: false,
      },
    });
    for (const payload of [
      await controller.accountCourseRuns(accountRequest),
      await controller.courseRuns(seatRequest()),
    ]) {
      const denied = payload.items[0]?.sections[0]?.lessons[0]?.activityOccurrences?.[0];
      expect(denied?.canonicalState).toBeNull();
      expect(denied?.projectId).toBeNull();
    }
    Object.assign(occurrenceRows[0], originalWorkRows[0]);

    // Another learner's accepted 3D cannot credit this seat even if a
    // compromised upstream list accidentally includes that evidence row.
    const foreignAttemptId = '66000000-0000-4000-8000-000000000093';
    evidenceRows.push({
      ...evidenceBase,
      seatId: '50000000-0000-4000-8000-000000000099',
      classroomAssignmentId: assignmentA,
      activityRunId: activityRunB,
      participation: { applicable: true, status: 'active', excused: false },
      legacyWork: null,
      attempt: attempt(foreignAttemptId, 'closed', 'accepted'),
      selectedAttemptExists: true,
      resultSelectionSource: 'canonical',
      selectedAttemptId: foreignAttemptId,
      selectedRevision: sharedAcceptedResult(foreignAttemptId, '93'),
    });
    for (const payload of [
      await controller.accountCourseRuns(accountRequest),
      await controller.courseRuns(seatRequest()),
    ]) {
      const practices = payload.items[0]?.sections[0]?.lessons[0]?.activityOccurrences;
      expect(practices?.[0]?.canonicalState?.selectedResult?.completionValue).toBe(true);
      expect(practices?.[1]?.canonicalState?.selectedResult).toBeNull();
      expect(practices?.[1]?.projectId).toBeNull();
    }
    evidenceRows.pop();

    Object.assign(evidenceRows[1], {
      attempt: attempt(sharedAttemptB, 'closed', 'changes_requested'),
    });
    for (const payload of [
      await controller.accountCourseRuns(accountRequest),
      await controller.courseRuns(seatRequest()),
    ]) {
      const practices = payload.items[0]?.sections[0]?.lessons[0]?.activityOccurrences;
      expect(practices?.[0]?.canonicalState?.selectedResult?.completionValue).toBe(true);
      expect(practices?.[1]?.canonicalState?.workflowState).toBe('changes_requested');
      expect(practices?.[1]?.canonicalState?.selectedResult).toBeNull();
    }

    Object.assign(evidenceRows[1], {
      attempt: attempt(sharedAttemptB, 'closed', 'accepted'),
      selectedAttemptExists: true,
      resultSelectionSource: 'canonical',
      selectedAttemptId: sharedAttemptB,
      selectedRevision: sharedAcceptedResult(sharedAttemptB, '92'),
    });
    for (const payload of [
      await controller.accountCourseRuns(accountRequest),
      await controller.courseRuns(seatRequest()),
    ]) {
      const practices = payload.items[0]?.sections[0]?.lessons[0]?.activityOccurrences;
      const states = practices?.map((item) => item.canonicalState);
      const completed = states?.map((state) => state?.selectedResult?.completionValue);
      expect(completed).toEqual([true, true]);
    }

    // Withdrawn participation retains published history in PostgreSQL, but
    // cannot complete the pinned practice in SQL 0267 or on the client.
    Object.assign(evidenceRows[1], {
      participation: { applicable: true, status: 'withdrawn', excused: false },
    });
    Object.assign(occurrenceRows[1], {
      academic_result_visible: false,
      not_started_visible: false,
    });
    for (const payload of [
      await controller.accountCourseRuns(accountRequest),
      await controller.courseRuns(seatRequest()),
    ]) {
      expect(payload.items[0]?.sections[0]?.lessons[0]?.activityOccurrences?.[1]).toMatchObject({
        requirement: 'not_assigned',
        canonicalState: null,
      });
    }
    Object.assign(evidenceRows[1], {
      participation: { applicable: true, status: 'active', excused: false },
    });
    occurrenceRows[1]!.academic_result_visible = true;

    Object.assign(occurrenceRows[0], { shared_assignment: false });
    Object.assign(occurrenceRows[1], {
      classroom_assignment_id: assignmentB,
      shared_assignment: false,
      not_started_visible: false,
    });
    Object.assign(evidenceRows[0], {
      attempt: null,
      selectedAttemptExists: false,
      resultSelectionSource: 'none',
      selectedAttemptId: null,
      selectedRevision: null,
    });
    Object.assign(evidenceRows[1], {
      classroomAssignmentId: assignmentB,
      attempt: null,
      selectedAttemptExists: false,
      resultSelectionSource: 'none',
      selectedAttemptId: null,
      selectedRevision: null,
    });

    // A teacher excused 3D BEFORE the student started, so no Project/Attempt
    // or valid modern work origin exists. Both learner surfaces must keep the
    // authoritative participation decision, but never synthesize work access.
    Object.assign(evidenceRows[1], {
      participation: { applicable: true, status: 'active', excused: true },
    });
    Object.assign(occurrenceRows[1], {
      modern_provenance: { modernCourseRun: false, projectReadable: false },
      not_started_visible: false,
    });
    for (const payload of [
      await controller.accountCourseRuns(accountRequest),
      await controller.courseRuns(seatRequest()),
    ]) {
      expect(payload.items[0]?.sections[0]?.lessons[0]?.activityOccurrences?.[1]).toMatchObject({
        blockId: 'activity-b',
        requirement: 'excused',
        canonicalState: null,
        projectId: null,
      });
    }
    Object.assign(evidenceRows[1], {
      participation: { applicable: false, status: 'active', excused: false },
    });
    occurrenceRows[1]!.academic_result_visible = false;
    for (const payload of [
      await controller.accountCourseRuns(accountRequest),
      await controller.courseRuns(seatRequest()),
    ]) {
      expect(payload.items[0]?.sections[0]?.lessons[0]?.activityOccurrences?.[1]).toMatchObject({
        requirement: 'not_assigned',
        canonicalState: null,
      });
    }
    Object.assign(evidenceRows[1], {
      participation: { applicable: true, status: 'active', excused: false },
      activityRunId: activityRunA,
    });
    occurrenceRows[1]!.academic_result_visible = true;
    for (const payload of [
      await controller.accountCourseRuns(accountRequest),
      await controller.courseRuns(seatRequest()),
    ]) {
      expect(payload.items[0]?.sections[0]?.lessons[0]?.activityOccurrences?.[1]).toMatchObject({
        requirement: 'unknown',
        canonicalState: null,
      });
    }
    Object.assign(evidenceRows[1], { activityRunId: activityRunB });
    Object.assign(occurrenceRows[1], {
      modern_provenance: {
        modernCourseRun: true,
        activityRunId: activityRunB,
        projectReadable: false,
      },
      not_started_visible: true,
    });

    // Same handout, two exact Course Activity Runs: handout-keyed projections
    // collapse but run-keyed participation must retain both eligibility states.
    Object.assign(occurrenceRows[1], {
      classroom_assignment_id: assignmentA,
      shared_assignment: true,
    });
    Object.assign(evidenceRows[1], {
      classroomAssignmentId: assignmentA,
      participation: { applicable: true, status: 'active', excused: true },
    });
    for (const payload of [
      await controller.accountCourseRuns(accountRequest),
      await controller.courseRuns(seatRequest()),
    ]) {
      const practices = payload.items[0]?.sections[0]?.lessons[0]?.activityOccurrences;
      expect(practices?.[0]).toMatchObject({
        activityRunId: activityRunA,
        requirement: 'required',
      });
      expect(practices?.[1]).toMatchObject({
        activityRunId: activityRunB,
        requirement: 'excused',
      });
    }
    Object.assign(occurrenceRows[1], {
      classroom_assignment_id: assignmentB,
      shared_assignment: false,
    });
    Object.assign(evidenceRows[1], {
      classroomAssignmentId: assignmentB,
      participation: { applicable: true, status: 'active', excused: false },
    });

    Object.assign(occurrenceRows[1], { task_blocks: { present: true, blocks: null } });
    for (const payload of [
      await controller.accountCourseRuns(accountRequest),
      await controller.courseRuns(seatRequest()),
    ]) {
      expect(payload.items[0]?.sections[0]?.lessons[0]?.activityOccurrences?.[1]).toMatchObject({
        goal: null,
        blocks: null,
      });
    }
    Object.assign(occurrenceRows[1], {
      task_blocks: { present: true, blocks: [{ id: 'authored-b', type: 'paragraph' }] },
    });
    accountLinkRevoked = true;
    const revokedAccount = await controller.accountCourseRuns(accountRequest);
    expect(
      revokedAccount.items[0]?.sections[0]?.lessons[0]?.activityOccurrences?.[0],
    ).toMatchObject({
      goal: 'Build the authored circuit',
      blocks: [{ id: 'authored-a', type: 'paragraph' }],
      projectId: null,
      submittedAt: null,
      snapshotRevision: null,
      updatedAt: null,
      canonicalState: null,
      workOriginAmbiguous: true,
    });
    expect(
      revokedAccount.items[0]?.sections[0]?.lessons[0]?.activityOccurrences?.[1],
    ).toMatchObject({
      goal: 'Build the authored model',
      blocks: [{ id: 'authored-b', type: 'paragraph' }],
      projectId: null,
      canonicalState: null,
    });
    expect(
      (await controller.courseRuns(seatRequest())).items[0]?.sections[0]?.lessons[0]
        ?.activityOccurrences?.[0]?.projectId,
    ).toBe(projectA);
    accountLinkRevoked = false;

    // The lesson's own exact Run can start in one server request. A Course
    // Activity block on its handout does not lend this permission.
    Object.assign(courseRow, {
      lesson_kind: 'assignment',
      project_id: null,
      modern_activity_run_id: activityRunA,
      modern_provenance: {
        modernCourseRun: true,
        activityRunId: activityRunA,
        projectReadable: false,
        startAllowed: true,
      },
    });
    for (const payload of [
      await controller.accountCourseRuns(accountRequest),
      await controller.courseRuns(seatRequest()),
    ]) {
      expect(payload.items[0]?.sections[0]?.lessons[0]).toMatchObject({
        activityRunId: activityRunA,
        courseStartAllowed: true,
        projectId: null,
      });
    }

    // A modern null-block Course lesson keeps its exact work on revisit.
    // An Activity block on the same handout must not lend it a Project.
    const savedOccurrences = occurrenceRows.splice(0);
    Object.assign(courseRow, {
      lesson_kind: 'assignment',
      project_id: projectA,
      modern_activity_run_id: activityRunA,
      modern_provenance: {
        modernCourseRun: true,
        activityRunId: activityRunA,
        projectReadable: true,
        startAllowed: false,
      },
    });
    for (const payload of [
      await controller.accountCourseRuns(accountRequest),
      await controller.courseRuns(seatRequest()),
    ]) {
      expect(payload.items[0]?.sections[0]?.lessons[0]).toMatchObject({
        projectId: projectA,
        snapshotRevision: 7,
        canonicalState: { activityRunId: activityRunA, workflowState: 'in_progress' },
        courseStartAllowed: false,
        legacySubmitAllowed: false,
      });
    }
    presenceRows = [
      {
        seat_id: seatId,
        source_kind: 'course',
        classroom_assignment_id: assignmentA,
        activity_run_id: activityRunA,
        course_block_id: null,
      },
    ];
    for (const payload of [
      await controller.accountCourseRuns(accountRequest),
      await controller.courseRuns(seatRequest()),
    ]) {
      expect(payload.items[0]?.sections[0]?.lessons[0]).toMatchObject({
        projectId: null,
        canonicalState: null,
        courseStartAllowed: false,
      });
    }
    presenceRows = [];
    Object.assign(courseRow, { run_status: 'closed' });
    expect(
      (await controller.accountCourseRuns(accountRequest)).items[0]?.sections[0]?.lessons[0],
    ).toMatchObject({ projectId: projectA, courseStartAllowed: false });
    accountLinkRevoked = true;
    expect(
      (await controller.accountCourseRuns(accountRequest)).items[0]?.sections[0]?.lessons[0],
    ).toMatchObject({
      projectId: null,
      submittedAt: null,
      snapshotRevision: null,
      updatedAt: null,
      canonicalState: null,
      courseStartAllowed: false,
    });
    expect(
      (await controller.courseRuns(seatRequest())).items[0]?.sections[0]?.lessons[0]?.projectId,
    ).toBe(projectA);
    accountLinkRevoked = false;
    Object.assign(courseRow, {
      run_status: 'open',
      modern_activity_run_id: activityRunB,
    });
    expect(
      (await controller.courseRuns(seatRequest())).items[0]?.sections[0]?.lessons[0],
    ).toMatchObject({ projectId: null, canonicalState: null, courseStartAllowed: false });
    Object.assign(courseRow, {
      lesson_kind: 'material',
      modern_activity_run_id: null,
      modern_provenance: null,
    });
    occurrenceRows.push(...savedOccurrences);

    // The same legacy handout can back two exact runs. It proves neither
    // occurrence owns its assignment-level project or canonical work state.
    occurrenceRows[1]!.classroom_assignment_id = assignmentA;
    occurrenceRows[1]!.project_id = projectA;
    occurrenceRows[1]!.snapshot_revision = 7;
    Object.assign(occurrenceRows[0]!, { shared_assignment: true });
    Object.assign(occurrenceRows[1]!, { shared_assignment: true });
    occurrenceRows[0]!.modern_provenance.projectReadable = false;
    occurrenceRows[1]!.modern_provenance.modernCourseRun = false;
    evidenceRows[1]!.classroomAssignmentId = assignmentA;
    const [sharedAccountRead, sharedSeatRead] = await Promise.all([
      controller.accountCourseRuns(accountRequest),
      controller.courseRuns(seatRequest()),
    ]);
    for (const payload of [sharedAccountRead, sharedSeatRead]) {
      expect(payload.items[0]?.sections[0]?.lessons[0]).toMatchObject({
        projectId: null,
        snapshotRevision: null,
        updatedAt: null,
        canonicalState: null,
      });
      const occurrences = payload.items[0]?.sections[0]?.lessons[0]?.activityOccurrences;
      expect(occurrences).toHaveLength(2);
      expect(occurrences?.map((item) => item.workOriginAmbiguous)).toEqual([true, true]);
      expect(
        occurrences?.every(
          (item) =>
            item.projectId === null &&
            item.submittedAt === null &&
            item.snapshotRevision === null &&
            item.updatedAt === null &&
            item.canonicalState === null,
        ),
      ).toBe(true);
    }

    const exactProjects = [
      '57000000-0000-4000-8000-000000000011',
      '57000000-0000-4000-8000-000000000012',
    ];
    originRows = [activityRunA, activityRunB].map((activityRunId, index) => ({
      context: {
        projectId: exactProjects[index],
        seatId,
        classroomAssignmentId: assignmentA,
        activityRunId,
        participationId: `64000000-0000-4000-8000-00000000000${index + 1}`,
        sourceKind: 'course',
        courseBlockId: index === 0 ? 'activity-a' : 'activity-b',
        brief: `Exact brief ${index}`,
        goal: `Exact goal ${index}`,
        blocks: [{ id: `exact-block-${index}` }],
        blocksSnapshotPresent: true,
        submittedAt: null,
        snapshotRevision: null,
        updatedAt: '2026-09-20T23:00:00.000Z',
      },
      evidence: {
        ...evidenceBase,
        classroomAssignmentId: assignmentA,
        activityRunId,
        learnerId: '65000000-0000-4000-8000-000000000001',
        identityResolution: 'learner_identity',
        legacyWork: null,
        courseProgressPresent: true,
        participation: { applicable: true, status: 'active', excused: false },
        attempt: {
          id: `66000000-0000-4000-8000-00000000000${index + 1}`,
          attemptNumber: 1,
          revisionOfAttemptId: null,
          state: 'in_progress',
          reviewDecision: null,
          startedAt: '2026-09-20T21:00:00.000Z',
          submittedAt: null,
          lateState: null,
        },
        projectId: exactProjects[index],
      },
    }));
    const [exactAccountRead, exactSeatRead] = await Promise.all([
      controller.accountCourseRuns(accountRequest),
      controller.courseRuns(seatRequest()),
    ]);
    for (const payload of [exactAccountRead, exactSeatRead]) {
      const occurrences = payload.items[0]?.sections[0]?.lessons[0]?.activityOccurrences;
      expect(occurrences?.map((item) => item.projectId)).toEqual(exactProjects);
      expect(occurrences?.map((item) => item.goal)).toEqual(['Exact goal 0', 'Exact goal 1']);
      expect(occurrences?.map((item) => item.blocks)).toEqual([
        [{ id: 'exact-block-0' }],
        [{ id: 'exact-block-1' }],
      ]);
      expect(occurrences?.map((item) => item.workOriginAmbiguous)).toEqual([false, false]);
      expect(occurrences?.map((item) => item.canonicalState?.workflowState)).toEqual([
        'in_progress',
        'in_progress',
      ]);
    }
    const exactOriginRows = [...originRows];
    // One sibling has exact work, while the untouched sibling shares its old
    // handout. The handout-keyed canonical state belongs to the started Run.
    originRows = [exactOriginRows[0]];
    evidenceRows.splice(1, 1);
    Object.assign(occurrenceRows[0], { project_id: null });
    Object.assign(occurrenceRows[1], { project_id: null, not_started_visible: true });
    for (const payload of [
      await controller.accountCourseRuns(accountRequest),
      await controller.courseRuns(seatRequest()),
    ]) {
      const occurrences = payload.items[0]?.sections[0]?.lessons[0]?.activityOccurrences;
      expect(occurrences?.map((item) => item.projectId)).toEqual([exactProjects[0], null]);
      expect(occurrences?.map((item) => item.canonicalState?.workflowState)).toEqual([
        'in_progress',
        'not_started',
      ]);
      expect(occurrences?.[1]?.canonicalState?.activityRunId).toBe(activityRunB);
    }
    originRows = [];
    accountLinkRevoked = true;
    expect(
      (await controller.accountCourseRuns(accountRequest)).items[0]?.sections[0]?.lessons[0]
        ?.activityOccurrences?.[1]?.canonicalState,
    ).toBeNull();
    accountLinkRevoked = false;
    originRows = [];
    presenceRows = [
      {
        seat_id: seatId,
        source_kind: 'course',
        classroom_assignment_id: assignmentA,
        activity_run_id: activityRunA,
        course_block_id: 'activity-a',
      },
    ];
    occurrenceRows[0].shared_assignment = false;
    Object.assign(courseRow, { submitted_at: '2026-09-20T22:30:00.000Z' });
    Object.assign(occurrenceRows[0], { submitted_at: '2026-09-20T22:30:00.000Z' });
    const [deniedSeat, deniedAccount] = await Promise.all([
      controller.courseRuns(seatRequest()),
      controller.accountCourseRuns(accountRequest),
    ]);
    for (const payload of [deniedSeat, deniedAccount]) {
      const lesson = payload.items[0]?.sections[0]?.lessons[0];
      expect(lesson).toMatchObject({
        projectId: null,
        submittedAt: null,
        snapshotRevision: null,
        updatedAt: null,
        canonicalState: null,
      });
      expect(lesson?.activityOccurrences?.[0]).toMatchObject({
        goal: 'Build the authored circuit',
        blocks: [{ id: 'authored-a', type: 'paragraph' }],
        projectId: null,
        submittedAt: null,
        snapshotRevision: null,
        updatedAt: null,
        canonicalState: null,
        workOriginAmbiguous: true,
      });
      expect(lesson?.activityOccurrences?.[1]).toMatchObject({
        goal: 'Build the authored model',
        blocks: [{ id: 'authored-b', type: 'paragraph' }],
      });
    }
    presenceRows = [];
    originRows = [exactOriginRows[0], exactOriginRows[0], exactOriginRows[1]];
    const duplicate = await controller.courseRuns(seatRequest());
    expect(duplicate.items[0]?.sections[0]?.lessons[0]?.activityOccurrences?.[0]).toMatchObject({
      goal: 'Build the authored circuit',
      projectId: null,
      submittedAt: null,
      snapshotRevision: null,
      updatedAt: null,
      canonicalState: null,
      workOriginAmbiguous: true,
    });
    // Essay proof is independent of Project provenance and cannot fall back
    // to generic task fields when scheduled or when an Account link is denied.
    originRows = [];
    presenceRows = [];
    Object.assign(occurrenceRows[0], {
      activity_kind: 'essay',
      project_id: null,
      shared_assignment: false,
      academic_result_visible: false,
      not_started_visible: false,
      modern_provenance: { modernCourseRun: false, projectReadable: false },
      goal: 'Скрытая цель из общего адаптера',
      task_blocks: { present: true, blocks: [{ type: 'paragraph', text: 'Скрытая инструкция' }] },
      essay_context: {
        resultCode: 'ok',
        activityRunId: activityRunA,
        activityVersionId: versionA,
        goal: null,
        blocks: null,
        attempt: null,
      },
    });
    for (const payload of [
      await controller.courseRuns(seatRequest()),
      await controller.accountCourseRuns(accountRequest),
    ]) {
      expect(payload.items[0]?.sections[0]?.lessons[0]?.activityOccurrences[0]).toMatchObject({
        activityKind: 'essay',
        moduleKey: null,
        goal: null,
        blocks: null,
        projectId: null,
      });
    }
    for (const proof of [
      { resultCode: 'forbidden' },
      {
        resultCode: 'ok',
        activityRunId: activityRunB,
        activityVersionId: versionA,
        goal: 'Неверный Run',
        blocks: [{ type: 'paragraph', text: 'Неверный Run' }],
        attempt: null,
      },
    ]) {
      Object.assign(occurrenceRows[0], { essay_context: proof });
      for (const payload of [
        await controller.courseRuns(seatRequest()),
        await controller.accountCourseRuns(accountRequest),
      ]) {
        expect(payload.items[0]?.sections[0]?.lessons[0]?.activityOccurrences[0]).toMatchObject({
          activityKind: 'essay',
          moduleKey: null,
          goal: null,
          blocks: null,
          canonicalState: null,
        });
      }
    }
  });

  it('rejects legacy shared Course Activity start and submit before either mutation', async () => {
    const assignmentId = '54000000-0000-4000-8000-000000000001';
    const projectId = '57000000-0000-4000-8000-000000000001';
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('classroom_student_session_context')) {
        return {
          rows: [
            {
              seat_id: 'seat-id',
              classroom_id: 'classroom-id',
              classroom_title: '7А',
              display_label: 'Learner',
              teacher_display_name: 'Teacher',
              safe_mode: true,
              avatar_key: null,
              expires_at: '2026-09-21T00:00:00.000Z',
            },
          ],
        };
      }
      if (sql.includes('principal_for_seat')) {
        return { rows: [{ principal_id: 'learner-principal-id' }] };
      }
      if (sql.includes('learning_direct_assignment_seat_visible')) {
        return { rows: [{ visible: true }] };
      }
      if (sql.includes('learning_course_activity_assignment_is_shared')) {
        return { rows: [{ shared: true }] };
      }
      return { rows: [] };
    });
    const controller = new ClassroomJoinController(
      { query } as unknown as pg.Pool,
      {} as ActiveContextUseCase,
    );
    await expect(
      controller.startAssignment(seatRequest(), assignmentId, { projectId }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      controller.submitAssignment(seatRequest(), assignmentId, {
        submitted: true,
        clientRequestId: 'shared:submit:001',
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(
      query.mock.calls.some(([sql]) => sql.includes('learning_direct_project_attempt_start')),
    ).toBe(false);
    expect(
      query.mock.calls.some(([sql]) => sql.includes('learning_direct_project_submission_create')),
    ).toBe(false);
  });

  it('continues only already linked Course lesson work and preserves its Submit', async () => {
    const assignmentId = '54000000-0000-4000-8000-000000000010';
    const projectId = '57000000-0000-4000-8000-000000000010';
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('classroom_student_session_context'))
        return { rows: [{ seat_id: 'seat-id' }] };
      if (sql.includes('principal_for_seat'))
        return { rows: [{ principal_id: 'learner-principal-id' }] };
      if (sql.includes('learning_direct_assignment_seat_visible'))
        return { rows: [{ visible: true }] };
      if (sql.includes('learning_course_activity_assignment_is_shared'))
        return { rows: [{ shared: false }] };
      if (
        sql.includes('learning_legacy_direct_provenance') ||
        sql.includes('learning_legacy_assignment_write_provenance')
      )
        return {
          rows: [
            {
              proof: {
                legacyDirect: false,
                legacyCourseLesson: true,
                startAllowed: false,
                submitAllowed: true,
              },
            },
          ],
        };
      if (
        sql.includes('learning_direct_project_attempt_start') ||
        sql.includes('learning_direct_project_submission_create')
      )
        return { rows: [{ result_code: 'not_canonical' }] };
      if (sql.includes('classroom_assignment_work_start'))
        return { rows: [{ project_id: projectId, submitted_at: null }] };
      if (sql.includes('classroom_course_runs_for_seat_v2'))
        return { rows: [{ project_id: projectId, submitted_at: null }] };
      if (sql.includes('learning_project_submission_create'))
        return {
          rows: [
            {
              result_code: 'ok',
              project_id: projectId,
              project_version_id: 'version-id',
              attempt_id: 'attempt-id',
              submission_id: 'submission-id',
              attempt_number: 1,
              attempt_state: 'submitted',
              submitted_at: '2026-09-30T10:00:00Z',
              late_state: 'on_time',
              reused: false,
            },
          ],
        };
      return { rows: [] };
    });
    const controller = new ClassroomJoinController(
      { query, connect: vi.fn(async () => ({ query, release: vi.fn() })) } as unknown as pg.Pool,
      {} as ActiveContextUseCase,
    );
    await expect(
      controller.startAssignment(seatRequest(), assignmentId, { projectId }),
    ).resolves.toMatchObject({
      projectId,
      reused: true,
    });
    await expect(
      controller.startAssignment(seatRequest(), assignmentId, {
        projectId: '57000000-0000-4000-8000-000000000099',
      }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      controller.submitAssignment(seatRequest(), assignmentId, {
        submitted: true,
        legacyOnly: true,
        clientRequestId: 'course:legacy:submit:001',
        expectedRevision: 1,
      }),
    ).resolves.toMatchObject({ projectId, submissionId: 'submission-id' });
    expect(query.mock.calls.some(([sql]) => sql.includes('classroom_assignment_work_start'))).toBe(
      false,
    );
    expect(
      query.mock.calls.some(([sql]) => sql.includes('classroom_course_runs_for_seat_v2')),
    ).toBe(true);
    expect(
      query.mock.calls.some(([sql]) => sql.includes('learning_direct_project_attempt_start')),
    ).toBe(false);
    expect(
      query.mock.calls.some(([sql]) => sql.includes('learning_project_submission_create')),
    ).toBe(true);
    const statements = query.mock.calls.map(([sql]) => sql);
    expect(statements).toContain('BEGIN');
    expect(statements).toContain('COMMIT');
    expect(
      statements.some((sql) => sql.includes('learning_legacy_assignment_write_provenance')),
    ).toBe(true);
  });

  it('shows historical Course lesson work and submit proof only to its authorized Seat or Account', async () => {
    const seatId = '53000000-0000-4000-8000-000000000021';
    const assignmentId = '54000000-0000-4000-8000-000000000021';
    const projectId = '57000000-0000-4000-8000-000000000021';
    const courseRow = {
      run_id: '58000000-0000-4000-8000-000000000021',
      course_id: '59000000-0000-4000-8000-000000000021',
      course_version_id: '5a000000-0000-4000-8000-000000000021',
      version_number: 1,
      classroom_title: '7А',
      run_title: 'Old course',
      run_summary: null,
      due_at: null,
      run_status: 'open',
      lesson_id: '5b000000-0000-4000-8000-000000000021',
      source_lesson_id: '5c000000-0000-4000-8000-000000000021',
      section_title: 'Section',
      section_summary: null,
      section_position: 1,
      lesson_title: 'Old lesson',
      lesson_summary: null,
      lesson_content: null,
      lesson_blocks: [],
      lesson_kind: 'assignment',
      estimated_minutes: null,
      lesson_position: 1,
      classroom_assignment_id: assignmentId,
      assignment_title: 'Old assignment',
      assignment_goal: null,
      assignment_brief: 'Build it',
      module_key: 'electronics',
      sample_image: null,
      project_id: projectId,
      submitted_at: null,
      snapshot_revision: 2,
      work_updated_at: '2026-09-20T22:00:00Z',
      completed_at: null,
      legacy_provenance: {
        legacyCourseLesson: true,
        legacyProjectReadable: true,
        submitAllowed: true,
      },
    };
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('classroom_student_session_context')) return { rows: [{ seat_id: seatId }] };
      if (sql.includes('classroom_course_runs_for_')) return { rows: [courseRow] };
      return { rows: [] };
    });
    const activeContext = {
      resolve: vi.fn(async () => ({ accountId: 'account-id', principalId: 'account-principal' })),
    } as unknown as ActiveContextUseCase;
    const controller = new ClassroomJoinController({ query } as unknown as pg.Pool, activeContext);
    const accountRequest = request('203.0.113.40');
    accountRequest.cookies['asa_session'] = 'account-session';
    for (const read of [
      () => controller.courseRuns(seatRequest()),
      () => controller.accountCourseRuns(accountRequest),
    ]) {
      const lesson = (await read()).items[0]?.sections[0]?.lessons[0];
      expect(lesson).toMatchObject({
        projectId,
        snapshotRevision: 2,
        legacySubmitAllowed: true,
      });
    }
    expect(
      query.mock.calls.some(
        ([sql, parameters]) =>
          sql.includes('classroom_course_runs_for_account_v2') &&
          sql.includes('learning_legacy_direct_provenance') &&
          parameters?.[1] === 'account-principal',
      ),
    ).toBe(true);
    courseRow.legacy_provenance = {
      legacyCourseLesson: true,
      legacyProjectReadable: false,
      submitAllowed: false,
    };
    for (const read of [
      () => controller.courseRuns(seatRequest()),
      () => controller.accountCourseRuns(accountRequest),
    ]) {
      const lesson = (await read()).items[0]?.sections[0]?.lessons[0];
      expect(lesson).toMatchObject({
        projectId: null,
        submittedAt: null,
        snapshotRevision: null,
        updatedAt: null,
        canonicalState: null,
        legacySubmitAllowed: false,
      });
    }
  });

  it('rejects stale historical Direct proof before attaching or submitting work', async () => {
    const assignmentId = '54000000-0000-4000-8000-000000000011';
    const projectId = '57000000-0000-4000-8000-000000000011';
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('classroom_student_session_context'))
        return { rows: [{ seat_id: 'seat-id' }] };
      if (sql.includes('principal_for_seat'))
        return { rows: [{ principal_id: 'learner-principal-id' }] };
      if (sql.includes('learning_direct_assignment_seat_visible'))
        return { rows: [{ visible: true }] };
      if (sql.includes('learning_course_activity_assignment_is_shared'))
        return { rows: [{ shared: false }] };
      if (
        sql.includes('learning_legacy_direct_provenance') ||
        sql.includes('learning_legacy_assignment_write_provenance')
      )
        return {
          rows: [{ proof: { legacyDirect: true, startAllowed: false, submitAllowed: false } }],
        };
      return { rows: [] };
    });
    const controller = new ClassroomJoinController(
      { query, connect: vi.fn(async () => ({ query, release: vi.fn() })) } as unknown as pg.Pool,
      {} as ActiveContextUseCase,
    );
    await expect(
      controller.startAssignment(seatRequest(), assignmentId, {
        projectId,
        legacyOnly: true,
      }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      controller.submitAssignment(seatRequest(), assignmentId, {
        submitted: true,
        legacyOnly: true,
        clientRequestId: 'legacy:denied:001',
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect(query.mock.calls.some(([sql]) => sql.includes('classroom_assignment_work_start'))).toBe(
      false,
    );
    expect(
      query.mock.calls.some(([sql]) => sql.includes('learning_project_submission_create')),
    ).toBe(false);
  });

  it('rejects a newly created unbound Project even with old Direct proof', async () => {
    const assignmentId = '54000000-0000-4000-8000-000000000012';
    const projectId = '57000000-0000-4000-8000-000000000012';
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('classroom_student_session_context'))
        return { rows: [{ seat_id: 'seat-id' }] };
      if (sql.includes('principal_for_seat'))
        return { rows: [{ principal_id: 'learner-principal-id' }] };
      if (sql.includes('learning_direct_assignment_seat_visible'))
        return { rows: [{ visible: true }] };
      if (sql.includes('learning_course_activity_assignment_is_shared'))
        return { rows: [{ shared: false }] };
      if (
        sql.includes('learning_legacy_direct_provenance') ||
        sql.includes('learning_legacy_assignment_write_provenance')
      )
        return {
          rows: [{ proof: { legacyDirect: true, startAllowed: true, submitAllowed: false } }],
        };
      if (sql.includes('classroom_assignment_work_start'))
        return { rows: [{ project_id: projectId, submitted_at: null }] };
      return { rows: [] };
    });
    const controller = new ClassroomJoinController(
      { query, connect: vi.fn(async () => ({ query, release: vi.fn() })) } as unknown as pg.Pool,
      {} as ActiveContextUseCase,
    );
    await expect(
      controller.startAssignment(seatRequest(), assignmentId, {
        projectId,
        legacyOnly: true,
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(
      query.mock.calls.some(([sql]) => sql.includes('learning_direct_project_attempt_start')),
    ).toBe(false);
    expect(query.mock.calls.some(([sql]) => sql.includes('classroom_assignment_work_start'))).toBe(
      false,
    );
  });

  it('denies an unflagged LAV-backed Direct fallback with no Run before old adapters', async () => {
    const assignmentId = '54000000-0000-4000-8000-000000000013';
    const projectId = '57000000-0000-4000-8000-000000000013';
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('classroom_student_session_context'))
        return { rows: [{ seat_id: 'seat-id' }] };
      if (sql.includes('principal_for_seat')) return { rows: [{ principal_id: 'seat-principal' }] };
      if (sql.includes('learning_direct_assignment_seat_visible'))
        return { rows: [{ visible: true }] };
      if (sql.includes('learning_course_activity_assignment_is_shared'))
        return { rows: [{ shared: false }] };
      if (sql.includes('learning_legacy_direct_provenance'))
        return { rows: [{ proof: { legacyDirect: false, legacyCourseLesson: false } }] };
      if (
        sql.includes('learning_direct_project_attempt_start') ||
        sql.includes('learning_direct_project_submission_create')
      )
        return { rows: [{ result_code: 'not_canonical' }] };
      return { rows: [] };
    });
    const controller = new ClassroomJoinController(
      { query } as unknown as pg.Pool,
      {} as ActiveContextUseCase,
    );
    await expect(
      controller.startAssignment(seatRequest(), assignmentId, { projectId }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      controller.submitAssignment(seatRequest(), assignmentId, {
        submitted: true,
        clientRequestId: 'missing:run:submit:001',
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect(query.mock.calls.some(([sql]) => sql.includes('classroom_assignment_work_start'))).toBe(
      false,
    );
    expect(
      query.mock.calls.some(([sql]) => sql.includes('learning_project_submission_create')),
    ).toBe(false);
  });

  it('rolls back when old Project proof is withdrawn before locked Continue', async () => {
    const assignmentId = '54000000-0000-4000-8000-000000000015';
    const projectId = '57000000-0000-4000-8000-000000000015';
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('classroom_student_session_context'))
        return { rows: [{ seat_id: 'seat-id' }] };
      if (sql.includes('principal_for_seat')) return { rows: [{ principal_id: 'seat-principal' }] };
      if (sql.includes('learning_direct_assignment_seat_visible'))
        return { rows: [{ visible: true }] };
      if (sql.includes('learning_course_activity_assignment_is_shared'))
        return { rows: [{ shared: false }] };
      if (sql.includes('learning_legacy_direct_provenance'))
        return { rows: [{ proof: { legacyDirect: true, submitAllowed: true } }] };
      if (sql.includes('learning_legacy_assignment_write_provenance'))
        return { rows: [{ proof: { legacyDirect: true, startAllowed: false } }] };
      if (sql.includes('learning_direct_project_attempt_start'))
        return { rows: [{ result_code: 'not_canonical' }] };
      return { rows: [] };
    });
    const pool = {
      query,
      connect: vi.fn(async () => ({ query, release: vi.fn() })),
    } as unknown as pg.Pool;
    const controller = new ClassroomJoinController(pool, {} as ActiveContextUseCase);
    await expect(
      controller.startAssignment(seatRequest(), assignmentId, { projectId }),
    ).rejects.toMatchObject({ status: 409 });
    expect(query.mock.calls.map(([sql]) => sql)).toContain('BEGIN');
    expect(query.mock.calls.map(([sql]) => sql)).toContain('ROLLBACK');
    expect(query.mock.calls.some(([sql]) => sql.includes('classroom_assignment_work_start'))).toBe(
      false,
    );
  });

  it('denies historical Direct Account Start before an old adapter can link its generic Project', async () => {
    const assignmentId = '54000000-0000-4000-8000-000000000014';
    const projectId = '57000000-0000-4000-8000-000000000014';
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('classroom_seat_for_account_assignment'))
        return { rows: [{ id: 'seat-id' }] };
      if (sql.includes('learning_direct_assignment_seat_visible'))
        return { rows: [{ visible: true }] };
      if (sql.includes('learning_course_activity_assignment_is_shared'))
        return { rows: [{ shared: false }] };
      if (sql.includes('learning_legacy_direct_provenance'))
        return { rows: [{ proof: { legacyDirect: true, startAllowed: false } }] };
      if (sql.includes('learning_direct_project_attempt_start'))
        return { rows: [{ result_code: 'not_canonical' }] };
      return { rows: [] };
    });
    const activeContext = {
      resolve: vi.fn(async () => ({ accountId: 'account-id', principalId: 'account-principal' })),
    } as unknown as ActiveContextUseCase;
    const controller = new ClassroomJoinController({ query } as unknown as pg.Pool, activeContext);
    const accountRequest = request('203.0.113.41');
    accountRequest.cookies['asa_session'] = 'account-session';
    await expect(
      controller.startAssignment(accountRequest, assignmentId, { projectId }),
    ).rejects.toMatchObject({ status: 409 });
    expect(query.mock.calls.some(([sql]) => sql.includes('classroom_assignment_work_start'))).toBe(
      false,
    );
  });
});

describe('direct assignment media', () => {
  it.each(['essay', 'file'] as const)(
    'returns only authorized %s run media for account and seat, preserving hidden blocks',
    async (kind) => {
      const runId = '11111111-1111-4111-8111-111111111111';
      const image = { type: 'image', alt: 'Схема', contentHash: 'a'.repeat(64) };
      const text = { type: 'paragraph', text: 'Посмотрите видео' };
      const file = { type: 'file', name: 'Урок.mp4', contentHash: 'b'.repeat(64) };
      const response = { activityRunId: runId };
      const assignment = {
        id: 'assignment-id',
        seat_id: 'seat-id',
        [kind + '_assignment']: response,
        task_blocks: { present: true, blocks: [image, text, file] },
      };
      const query = vi.fn(async (sql: string) => {
        if (sql.includes('classroom_student_session_context'))
          return { rows: [{ seat_id: 'seat-id' }] };
        if (sql.includes('classroom_assignments_for_'))
          return {
            rows: [
              assignment,
              { ...assignment, id: 'locked', task_blocks: { present: true, blocks: null } },
              {
                ...assignment,
                id: 'ambiguous',
                essay_assignment: response,
                file_assignment: response,
              },
              { ...assignment, id: 'denied', [kind + '_assignment']: {} },
            ],
          };
        return { rows: [] };
      });
      const activeContext = {
        resolve: vi.fn(async () => ({ accountId: 'account-id', principalId: 'account-principal' })),
      } as unknown as ActiveContextUseCase;
      const controller = new ClassroomJoinController(
        { query } as unknown as pg.Pool,
        activeContext,
      );
      const account = request('203.0.113.40');
      account.cookies['asa_session'] = 'account-session';
      const base = `/api/learning/${kind}/runs/${runId}/media`;
      for (const result of [
        await controller.assignments(seatRequest()),
        await controller.accountAssignments(account),
      ]) {
        expect(result.items).toMatchObject([
          {
            id: assignment.id,
            activityKind: kind,
            blocks: [
              { ...image, src: base + '/image/' + image.contentHash },
              text,
              { ...file, src: base + '/file/' + file.contentHash },
            ],
          },
          { id: 'locked', blocks: null },
        ]);
      }
    },
  );
});

describe('direct File assignment list', () => {
  it('uses the exact File Run projection for both learner identities without inventing a project', async () => {
    const seatId = 'seat-id';
    const assignmentId = 'assignment-id';
    const submittedAt = '2026-09-29T11:00:00.000Z';
    const runId = 'authorized-file-run';
    const row = {
      id: assignmentId,
      seat_id: seatId,
      status: 'closed',
      project_id: 'unrelated-project',
      file_assignment: { activityRunId: runId, submittedAt } as Record<string, unknown>,
      legacy_provenance: { legacyDirect: true, legacyProjectReadable: true, submitAllowed: true },
    };
    const evidence = {
      tenantId: 'tenant-id',
      schoolId: 'school-id',
      classroomId: 'class-id',
      classroomAssignmentId: assignmentId,
      kind: 'file',
      dueAt: null,
      assignmentStatus: 'closed',
      seatId,
      accountId: 'account-id',
      principalId: 'principal-id',
      learnerId: 'learner-id',
      identityResolution: 'learner_identity',
      seatStatus: 'active',
      classroomAccess: 'active',
      legacyWork: null,
      courseProgressPresent: false,
      activityRunId: runId,
      participation: { applicable: true, status: 'active', excused: false },
      attempt: {
        id: 'attempt-id',
        attemptNumber: 1,
        revisionOfAttemptId: null,
        state: 'submitted',
        reviewDecision: null as string | null,
        startedAt: '2026-09-29T10:00:00.000Z',
        submittedAt,
        lateState: 'on_time',
      },
      selectedAttemptExists: false,
      resultSelectionSource: 'canonical',
      selectedAttemptId: null,
      selectedResult: null,
      selectionConflict: null,
      validUnselectedResultCount: 0,
    };
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('classroom_student_session_context')) return { rows: [{ seat_id: seatId }] };
      if (sql.includes('classroom_assignments_for_')) return { rows: [row] };
      if (sql.includes('learning_canonical_evidence_for_')) {
        // Keep a sibling last to detect accidental handout-keyed lookup.
        return {
          rows: [
            { evidence },
            { evidence: { ...evidence, activityRunId: 'other-run', attempt: null } },
          ],
        };
      }
      return { rows: [] };
    });
    const activeContext = {
      resolve: vi.fn(async () => ({ accountId: 'account-id', principalId: 'account-principal' })),
    } as unknown as ActiveContextUseCase;
    const controller = new ClassroomJoinController({ query } as unknown as pg.Pool, activeContext);
    const accountRequest = request('203.0.113.40');
    accountRequest.cookies['asa_session'] = 'account-session';
    const reads = [
      () => controller.assignments(seatRequest()),
      () => controller.accountAssignments(accountRequest),
    ];
    for (const [state, decision, workflowState] of [
      ['submitted', null, 'submitted'],
      ['closed', 'changes_requested', 'changes_requested'],
      ['closed', 'accepted', 'completed'],
    ] as const) {
      evidence.attempt.state = state;
      evidence.attempt.reviewDecision = decision;
      for (const read of reads) {
        expect((await read()).items[0]).toMatchObject({
          activityKind: 'file',
          activityRunId: runId,
          submittedAt,
          projectId: null,
          legacySubmitAllowed: false,
          canonicalState: { activityRunId: runId, workflowState },
        });
      }
    }
    row.file_assignment = {};
    for (const read of reads) expect((await read()).items).toEqual([]);
  });
});
