import { afterAll, beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import type pg from 'pg';
import { PgClassroomRepository } from '../../contexts/classroom/index';
import { teacherHomeAttention } from '../../apps/api/src/teacher-home-attention';
import {
  LearningCanonicalProjectionService,
  canonicalProjectionKey,
} from '../../apps/api/src/learning-canonical-projection.service';
import { seedTeacher, testAdminPool, testAppPool, type SeededTeacher } from '../portal/helpers';
import { acquireLearningSubmissionSuiteLock } from './learning-submission-suite-lock';

const policies = {
  attemptPolicy: { maxAttempts: 1 },
  resultSelectionPolicy: { mode: 'latest' },
  completionPolicy: { mode: 'submission' },
  latePolicy: { mode: 'allow_mark_late' },
  assessmentPolicy: { mode: 'manual' },
  feedbackReleasePolicy: { mode: 'after_review' },
};

let admin: pg.Pool;
let app: pg.Pool;
let owner: SeededTeacher;
let teacherPrincipal: string;
let teacherAccount: string;
let sequence = 0;
let releaseSubmissionSuiteLock: (() => Promise<void>) | undefined;

function traceGradedCase(policy: string, teacherHomeDiagnostic = false): (stage: string) => void {
  const started = performance.now();
  let stage = 'setup';
  let stageStarted = started;
  let finished = false;
  const mark = (next: string) => {
    if (teacherHomeDiagnostic && !finished) {
      const now = performance.now();
      console.info(
        `[VS002 timing] ${policy} ${JSON.stringify({
          event: 'stage',
          stage: next,
          previous_stage: stage,
          previous_stage_ms: Math.round(now - stageStarted),
          total_ms: Math.round(now - started),
        })}`,
      );
      stageStarted = now;
    }
    stage = next;
  };
  if (teacherHomeDiagnostic) {
    let probeInFlight = false;
    const probes = [3_500, 30_000, 55_000].map((delay) =>
      setTimeout(() => {
        if (finished) return;
        const requested = performance.now();
        const snapshot = {
          stage,
          total_ms: Math.round(requested - started),
          stage_ms: Math.round(requested - stageStarted),
          app_pool: { total: app.totalCount, idle: app.idleCount, waiting: app.waitingCount },
          previous_probe_pending: probeInFlight,
        };
        // Pool counters remain visible even if the separate admin observer is itself delayed.
        console.info(`[VS002 timing] ${policy} ${JSON.stringify({ event: 'probe', ...snapshot })}`);
        if (probeInFlight) return;
        probeInFlight = true;
        void admin
          .query(
            `SELECT pid, state, wait_event_type, wait_event, pg_blocking_pids(pid) AS blocking_pids,
                    floor(extract(epoch FROM clock_timestamp() - query_start) * 1000)::int AS query_ms,
                    CASE
                      WHEN query LIKE '%learning_direct_project_attempt_start%' THEN 'start'
                      WHEN query LIKE '%learning_direct_project_submission_create%' THEN 'submission'
                      WHEN query LIKE '%learning_attempt_review_v2%' THEN 'review'
                      WHEN query LIKE '%learning_canonical_evidence_for_teacher_account%' THEN 'teacher_account_evidence'
                      WHEN query LIKE '%classroom_gradebook_list%' THEN 'gradebook_metadata'
                      WHEN query LIKE '%learning_canonical_evidence_for_seat%' THEN 'evidence'
                      ELSE 'other'
                    END AS operation
               FROM pg_stat_activity
              WHERE datname = current_database() AND pid <> pg_backend_pid()
                AND (state = 'active' OR wait_event_type = 'Lock')
              ORDER BY query_ms DESC
              LIMIT 12`,
          )
          .then((result) => {
            if (finished) return;
            console.info(
              `[VS002 pg waits] ${policy} ${JSON.stringify({
                ...snapshot,
                probe_ms: Math.round(performance.now() - requested),
                rows: result.rows,
              })}`,
            );
          })
          .catch((error: unknown) => {
            if (finished) return;
            const sqlstate =
              typeof error === 'object' &&
              error !== null &&
              'code' in error &&
              typeof error.code === 'string' &&
              /^[0-9A-Z]{5}$/.test(error.code)
                ? error.code
                : null;
            console.info(
              `[VS002 pg waits] ${policy} ${JSON.stringify({
                ...snapshot,
                probe_ms: Math.round(performance.now() - requested),
                error: 'probe_failed',
                sqlstate,
              })}`,
            );
          })
          .finally(() => {
            probeInFlight = false;
          });
      }, delay),
    );
    onTestFinished(() => {
      finished = true;
      probes.forEach(clearTimeout);
      const now = performance.now();
      console.info(
        `[VS002 timing] ${policy} ${JSON.stringify({
          event: 'test_finished',
          stage,
          stage_ms: Math.round(now - stageStarted),
          total_ms: Math.round(now - started),
          probe_pending: probeInFlight,
        })}`,
      );
    });
    return mark;
  }
  const probe = setTimeout(() => {
    // Healthy cases are quiet; report the stalled stage and DB waits only under CI contention.
    console.info(
      `[VS002 timing] ${policy} slow at ${stage}; total ${Math.round(performance.now() - started)}ms`,
    );
    // A separate admin-pool connection observes waits without touching the transaction under test.
    void admin
      .query(
        `SELECT pid, state, wait_event_type, wait_event, pg_blocking_pids(pid) AS blocking_pids,
                floor(extract(epoch FROM clock_timestamp() - query_start) * 1000)::int AS query_ms,
                CASE
                  WHEN query LIKE '%learning_direct_project_attempt_start%' THEN 'start'
                  WHEN query LIKE '%learning_direct_project_submission_create%' THEN 'submission'
                  WHEN query LIKE '%learning_attempt_review_v2%' THEN 'review'
                  WHEN query LIKE '%learning_canonical_evidence_for_seat%' THEN 'evidence'
                  ELSE 'other'
                END AS operation
           FROM pg_stat_activity
          WHERE datname = current_database() AND pid <> pg_backend_pid()
            AND (state = 'active' OR wait_event_type = 'Lock')
          ORDER BY query_ms DESC
          LIMIT 12`,
      )
      .then((result) => console.info(`[VS002 pg waits] ${policy} ${JSON.stringify(result.rows)}`))
      .catch((error: unknown) =>
        console.info(
          `[VS002 pg waits] ${policy} probe failed: ${error instanceof Error ? error.name : 'unknown'}`,
        ),
      );
  }, 3_500);
  onTestFinished(() => {
    clearTimeout(probe);
  });
  return mark;
}

async function attention() {
  return teacherHomeAttention(
    app,
    teacherAccount,
    await new PgClassroomRepository(app).listForAccount(teacherAccount),
  );
}

async function inTenant<T>(callback: (client: pg.PoolClient) => Promise<T>) {
  const client = await app.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.tenant_id',$1,true)`, [owner.tenantId]);
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function createClass(): Promise<string> {
  const result = await admin.query(
    `INSERT INTO classrooms (tenant_id,school_id,academic_period_id,title,created_by)
     VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [owner.tenantId, owner.schoolId, owner.periodId, `VS002 ${++sequence}`, owner.teacherId],
  );
  const classroomId = result.rows[0].id as string;
  await admin.query(
    `INSERT INTO classroom_memberships
       (tenant_id,classroom_id,user_id,account_id,member_role)
     VALUES ($1,$2,$3,$4,'owner')`,
    [owner.tenantId, classroomId, owner.teacherId, teacherAccount],
  );
  return classroomId;
}

async function createSeat(classroomId: string, label: string): Promise<string> {
  return (
    await admin.query(
      `INSERT INTO classroom_student_seats
         (tenant_id,classroom_id,display_label,login_handle,normalized_login_handle,
          safe_mode,status,created_by)
       VALUES ($1,$2,$3,$4,$4,true,'issued',$5) RETURNING id`,
      [owner.tenantId, classroomId, label, `vs002-${++sequence}`, owner.teacherId],
    )
  ).rows[0].id as string;
}

async function createActivity(
  title: string,
  selection = 'latest',
  graded = false,
  maxAttempts = 1,
): Promise<string> {
  const authored = await admin.query(
    `INSERT INTO teacher_assignments
       (tenant_id,owner_principal_id,title,brief,module_key,visibility)
     VALUES ($1,$2,$3,'Соберите цепь.','electronics','private') RETURNING id`,
    [owner.tenantId, teacherPrincipal, title],
  );
  const created = await inTenant((client) =>
    client.query(
      `SELECT * FROM learning_activity_create(
       $1,$2,'school','private','project',$3,'ignored',$7,$8,
       $4::jsonb,'electronics',NULL,NULL,$5,$6)`,
      [
        teacherPrincipal,
        owner.tenantId,
        title,
        JSON.stringify({
          ...policies,
          attemptPolicy: { maxAttempts },
          resultSelectionPolicy: { mode: selection },
        }),
        authored.rows[0].id,
        `vs002:create:${++sequence}`,
        graded ? 'graded' : 'completion',
        graded ? 10 : null,
      ],
    ),
  );
  const published = await inTenant((client) =>
    client.query(`SELECT * FROM learning_activity_publish($1,$2,$3,1,$4)`, [
      teacherPrincipal,
      owner.tenantId,
      created.rows[0].activity_id,
      `vs002:publish:${++sequence}`,
    ]),
  );
  return published.rows[0].activity_version_id as string;
}

async function assign(
  classroomId: string,
  versionId: string,
  audience: 'whole_class' | 'named_learners',
  seats: string[] = [],
): Promise<string> {
  const result = await inTenant((client) =>
    client.query(
      `SELECT * FROM learning_direct_assignment_create(
       $1,$2,$3,$4,'2027-05-30T20:59:00Z',$5,$6::uuid[],$7)`,
      [
        teacherPrincipal,
        owner.tenantId,
        classroomId,
        versionId,
        audience,
        seats,
        `vs002:assign:${++sequence}`,
      ],
    ),
  );
  expect(result.rows[0].result_code).toBe('ok');
  return result.rows[0].classroom_assignment_id as string;
}

async function activateSeat(seatId: string): Promise<string> {
  await admin.query(`UPDATE classroom_student_seats SET status='active' WHERE id=$1`, [seatId]);
  return (await admin.query(`SELECT principal_id FROM student_seat_principal($1)`, [seatId]))
    .rows[0].principal_id as string;
}

async function createProject(principalId: string, title: string): Promise<string> {
  const project = await admin.query(
    `INSERT INTO projects
       (tenant_id,project_scope,module_key,title,owner_principal_id)
     VALUES ($1,'personal','electronics',$2,$3) RETURNING id`,
    [owner.tenantId, title, principalId],
  );
  await admin.query(
    `INSERT INTO project_drafts
       (tenant_id,project_id,document_json,revision,updated_by_principal_id)
     VALUES ($1,$2,$3::jsonb,1,$4)`,
    [
      owner.tenantId,
      project.rows[0].id,
      JSON.stringify({ schemaVersion: 1, components: [{ id: 'r1', type: 'resistor' }] }),
      principalId,
    ],
  );
  return project.rows[0].id as string;
}

beforeAll(async () => {
  releaseSubmissionSuiteLock = await acquireLearningSubmissionSuiteLock();
  admin = testAdminPool();
  app = testAppPool();
  owner = await seedTeacher(admin, 'learning-vs-002');
  const identity = await admin.query(
    `SELECT account_id,principal_id FROM legacy_user_account_links
      WHERE tenant_id=$1 AND user_id=$2`,
    [owner.tenantId, owner.teacherId],
  );
  teacherAccount = identity.rows[0].account_id as string;
  teacherPrincipal = identity.rows[0].principal_id as string;
}, 90_000);

afterAll(async () => {
  try {
    await Promise.all([admin?.end(), app?.end()]);
  } finally {
    await releaseSubmissionSuiteLock?.();
  }
});

describe('LRN-VS-002 canonical direct project attempt', () => {
  it('keeps a removed learner’s official history readable and serializes new grading with removal', async () => {
    const classroom = await createClass();
    const seat = await createSeat(classroom, 'Оценка до удаления');
    const learner = await activateSeat(seat);
    const version = await createActivity('История результата', 'teacher_selected', true);
    const assignment = await assign(classroom, version, 'whole_class');
    const project = await createProject(learner, 'Зафиксированная работа');
    const attempt = (
      await inTenant((client) =>
        client.query('SELECT * FROM learning_direct_project_attempt_start($1,$2,$3,$4)', [
          learner,
          seat,
          assignment,
          project,
        ]),
      )
    ).rows[0];
    expect(attempt.result_code).toBe('ok');
    const submission = (
      await inTenant((client) =>
        client.query('SELECT * FROM learning_direct_project_submission_create($1,$2,$3,$4,1)', [
          learner,
          seat,
          assignment,
          'removed:submit:' + ++sequence,
        ]),
      )
    ).rows[0];
    expect(submission.result_code).toBe('ok');

    const teacherScope = [teacherAccount, teacherPrincipal, classroom];
    const reviewSql = 'SELECT * FROM learning_attempt_review_v2($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)';
    const originalReview = [
      ...teacherScope,
      attempt.attempt_id,
      'accepted',
      8,
      null,
      null,
      null,
      'removed:review:' + ++sequence,
    ];
    const reviewed = (await app.query(reviewSql, originalReview)).rows[0];
    expect(reviewed.result_code).toBe('ok');
    const selectionSql = 'SELECT learning_teacher_select_attempt($1,$2,$3,$4,$5,$6,$7,$8) AS code';
    const selectionScope = [...teacherScope, attempt.participation_id, attempt.attempt_id];
    const originalSelection = [
      ...selectionScope,
      null,
      'Официальный результат',
      'removed:select:' + ++sequence,
    ];
    expect((await app.query(selectionSql, originalSelection)).rows[0].code).toBe('ok');
    const exactSubmission = () =>
      app.query('SELECT * FROM learning_teacher_exact_submission($1,$2,$3)', [
        teacherAccount,
        classroom,
        attempt.attempt_id,
      ]);
    const frozen = (await exactSubmission()).rows;
    expect(frozen).toHaveLength(1);
    const readAssessmentState = async () =>
      (
        await admin.query(
          `SELECT
             ARRAY(SELECT id FROM learning_evaluations
               WHERE attempt_id=$1 AND evaluator_kind='teacher' ORDER BY id) AS teacher_evaluations,
             ARRAY(SELECT id FROM assessment_results WHERE attempt_id=$1 ORDER BY id) AS results,
             ARRAY(SELECT id FROM audit_events
               WHERE entity_id=$2 AND action='learning.result.selected' ORDER BY id) AS selection_events,
             (SELECT assessment_result_id FROM gradebook_entries
               WHERE classroom_assignment_id=$3 AND seat_id=$4) AS official_result`,
          [attempt.attempt_id, attempt.participation_id, assignment, seat],
        )
      ).rows[0];
    const beforeRemoval = await readAssessmentState();
    expect(beforeRemoval.teacher_evaluations).toHaveLength(1);
    expect(beforeRemoval.selection_events).toHaveLength(1);
    expect(beforeRemoval).toMatchObject({
      results: [reviewed.assessment_result_id],
      official_result: reviewed.assessment_result_id,
    });

    const pendingReview = [
      ...teacherScope,
      attempt.attempt_id,
      'accepted',
      9,
      null,
      'Новая проверка',
      reviewed.assessment_result_id,
      'removed:correction:' + ++sequence,
    ];
    const remover = await app.connect();
    let reviewer: pg.PoolClient | undefined;
    let correction: Promise<unknown> | undefined;
    let removalCommitted = false;
    try {
      reviewer = await app.connect();
      await remover.query('BEGIN');
      await reviewer.query("SET statement_timeout = '20s'");
      const removerPid = (await remover.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      const reviewerPid = (await reviewer.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      expect(
        (
          await remover.query('SELECT classroom_management_remove_seat($1,$2,$3) AS removed', [
            teacherAccount,
            classroom,
            seat,
          ])
        ).rows[0].removed,
      ).toBe(true);
      correction = reviewer.query(reviewSql, pendingReview).then(
        (result) => result.rows[0],
        (error: unknown) => error,
      );
      await expect
        .poll(
          async () =>
            (await admin.query('SELECT pg_blocking_pids($1) AS blockers', [reviewerPid])).rows[0]
              .blockers,
          { timeout: 10_000 },
        )
        .toContain(removerPid);
      await remover.query('COMMIT');
      removalCommitted = true;
      expect(await correction).toMatchObject({ code: 'P5L03' });
    } finally {
      remover.release(!removalCommitted);
      try {
        await correction;
      } finally {
        reviewer?.release(true);
      }
    }

    expect((await app.query(reviewSql, originalReview)).rows[0]).toMatchObject({
      result_code: 'ok',
      assessment_result_id: reviewed.assessment_result_id,
    });
    expect((await app.query(selectionSql, originalSelection)).rows[0].code).toBe('ok');
    await expect(
      app.query(selectionSql, [
        ...selectionScope,
        attempt.attempt_id,
        'Новый выбор',
        'removed:reselect:' + ++sequence,
      ]),
    ).rejects.toMatchObject({ code: 'P5L03' });
    expect((await exactSubmission()).rows).toEqual(frozen);
    expect(await readAssessmentState()).toEqual(beforeRemoval);

    const destination = await createClass();
    for (const nextClass of [destination, classroom]) {
      await admin.query(
        "UPDATE classroom_student_seats SET classroom_id=$2, status='active' WHERE id=$1",
        [seat, nextClass],
      );
      const historySql = 'SELECT classroom_transfer_history($1,$2,$3,0) AS history';
      const history = await app.query(historySql, [teacherPrincipal, nextClass, seat]);
      expect(history.rows[0].history.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: reviewed.assessment_result_id,
            classroom_id: classroom,
            kind: 'result',
          }),
        ]),
      );
      const projectSql = 'SELECT * FROM classroom_transfer_project($1,$2,$3,$4)';
      for (const contextClass of [classroom, nextClass]) {
        const saved = await app.query(projectSql, [
          teacherAccount,
          contextClass,
          seat,
          frozen[0].submission_id,
        ]);
        expect(saved.rows[0]).toMatchObject({
          project_version_id: frozen[0].project_version_id,
          document_json: frozen[0].document_json,
        });
      }
      expect(
        (
          await app.query(projectSql, [
            crypto.randomUUID(),
            nextClass,
            seat,
            frozen[0].submission_id,
          ])
        ).rows,
      ).toEqual([]);
      expect(
        (
          await app.query(projectSql, [
            teacherAccount,
            nextClass,
            crypto.randomUUID(),
            frozen[0].submission_id,
          ])
        ).rows,
      ).toEqual([]);
      if (nextClass === destination) {
        const beforeRename = await app.query(
          'SELECT classroom_departed_students($1,$2,0) AS result',
          [teacherPrincipal, classroom],
        );
        const label = beforeRename.rows[0].result.items.find(
          (p: { seatId: string }) => p.seatId === seat,
        ).label;
        await admin.query('UPDATE classroom_student_seats SET display_label=$2 WHERE id=$1', [
          seat,
          'Имя в новом классе',
        ]);
        const afterRename = await app.query(
          'SELECT classroom_departed_students($1,$2,0) AS result',
          [teacherPrincipal, classroom],
        );
        expect(
          afterRename.rows[0].result.items.find((p: { seatId: string }) => p.seatId === seat).label,
        ).toBe(label);
      }
      const archived = await app.query('SELECT classroom_departed_students($1,$2,0) AS result', [
        teacherPrincipal,
        classroom,
      ]);
      expect(archived.rows[0].result.items.some((p: { seatId: string }) => p.seatId === seat)).toBe(
        nextClass !== classroom,
      );
      const denied = await app.query(historySql, [crypto.randomUUID(), nextClass, seat]);
      expect(denied.rows[0].history).toBeNull();
      await expect(
        app.query(selectionSql, [
          ...selectionScope,
          attempt.attempt_id,
          'Past membership',
          'transfer:reselect:' + ++sequence,
        ]),
      ).rejects.toMatchObject({ code: 'P5L03' });
    }
    const departures = await admin.query(
      'SELECT classroom_id FROM classroom_seat_departures WHERE seat_id=$1 ORDER BY id',
      [seat],
    );
    expect(departures.rows.map((row) => row.classroom_id)).toEqual([classroom, destination]);
    expect(await readAssessmentState()).toEqual(beforeRemoval);
  }, 60_000);

  it('counts only current named Direct Seats and their exact origin attempts', async () => {
    const classroomId = await createClass();
    const namedSeat = await createSeat(classroomId, 'Named learner');
    const outsideSeat = await createSeat(classroomId, 'Outside learner');
    const versionId = await createActivity('Named teacher counters');
    const assignmentId = await assign(classroomId, versionId, 'named_learners', [namedSeat]);
    const namedPrincipal = await activateSeat(namedSeat);
    await activateSeat(outsideSeat);

    const counts = async () =>
      (
        await inTenant((client) =>
          client.query(
            `SELECT * FROM learning_direct_assignment_teacher_counts($1,$2,$3)
              WHERE classroom_assignment_id=$4`,
            [teacherPrincipal, owner.tenantId, classroomId, assignmentId],
          ),
        )
      ).rows[0] as {
        assigned_count: number;
        started_count: number;
        submitted_count: number;
      };
    await expect(counts()).resolves.toMatchObject({
      assigned_count: 1,
      started_count: 0,
      submitted_count: 0,
    });

    const projectId = await createProject(namedPrincipal, 'Named project');
    const started = (
      await inTenant((client) =>
        client.query('SELECT * FROM learning_direct_project_attempt_start($1,$2,$3,$4)', [
          namedPrincipal,
          namedSeat,
          assignmentId,
          projectId,
        ]),
      )
    ).rows[0];
    expect(started.result_code).toBe('ok');
    await expect(counts()).resolves.toMatchObject({
      assigned_count: 1,
      started_count: 1,
      submitted_count: 0,
    });

    const submitted = (
      await inTenant((client) =>
        client.query('SELECT * FROM learning_direct_project_submission_create($1,$2,$3,$4,1)', [
          namedPrincipal,
          namedSeat,
          assignmentId,
          `named:submit:${++sequence}`,
        ]),
      )
    ).rows[0];
    expect(submitted.result_code).toBe('ok');
    await expect(counts()).resolves.toMatchObject({
      assigned_count: 1,
      started_count: 1,
      submitted_count: 1,
    });

    const audience = (
      await admin.query(
        `SELECT audience.id, claim.learner_identity_id
           FROM learning_audience_definitions audience
           JOIN learning_audience_membership_claims claim ON claim.audience_id=audience.id
          WHERE audience.target_activity_run_id=(
            SELECT id FROM activity_runs WHERE source_classroom_assignment_id=$1)`,
        [assignmentId],
      )
    ).rows[0];
    const removed = (
      await inTenant((client) =>
        client.query('SELECT * FROM learning_audience_named_remove($1,$2,$3,$4)', [
          teacherPrincipal,
          audience.id,
          audience.learner_identity_id,
          `named:remove:${++sequence}`,
        ]),
      )
    ).rows[0];
    expect(removed.result_code).toBe('ok');
    await expect(counts()).resolves.toMatchObject({
      assigned_count: 0,
      started_count: 0,
      submitted_count: 0,
    });
  }, 30_000);

  it('Account admission stays pending until exact-class staff approve; late whole-class enrollment is unique', async () => {
    // A multi-stage real PostgreSQL journey, not a single-operation latency
    // benchmark. Keep every permission/idempotency assertion and expose slow
    // stages instead of letting the generic 5s unit-test deadline cut it short.
    const mark = traceGradedCase('account admission');
    const cls = await createClass(),
      foreign = await seedTeacher(admin, 'course01-account-join');
    const identity = (
      await admin.query(
        'SELECT account_id,principal_id FROM legacy_user_account_links WHERE tenant_id=$1 AND user_id=$2',
        [foreign.tenantId, foreign.teacherId],
      )
    ).rows[0];
    const code = 'join-test-' + crypto.randomUUID();
    await admin.query(
      'INSERT INTO classroom_join_codes(tenant_id,classroom_id,token_hash,version) VALUES($1,$2,$3,1)',
      [owner.tenantId, cls, code],
    );
    const version = await createActivity('Поздний Account'),
      assignment = await assign(cls, version, 'whole_class');
    expect(
      (
        await app.query('SELECT * FROM classroom_join_with_account($1,$2)', [
          identity.account_id,
          code,
        ])
      ).rows,
    ).toHaveLength(0);
    expect(
      (await app.query('SELECT * FROM classroom_account_seats($1)', [identity.account_id])).rows,
    ).toHaveLength(0);
    await expect(
      app.query('SELECT * FROM classroom_account_join_materialize_internal($1,$2)', [
        identity.account_id,
        code,
      ]),
    ).rejects.toMatchObject({ code: '42501' });
    const request = (
      await app.query('SELECT * FROM classroom_account_request_join($1,$2)', [
        identity.account_id,
        code,
      ])
    ).rows[0];
    expect(request).toMatchObject({ seat_id: null, status: 'pending', classroom_id: cls });
    mark('pending request attention');
    expect((await attention()).joinRequests).toContainEqual({
      id: request.request_id,
      classroomId: cls,
      classroomTitle: expect.any(String),
      learnerName: expect.any(String),
    });
    expect(
      (
        await app.query('SELECT * FROM classroom_account_request_join($1,$2)', [
          identity.account_id,
          code,
        ])
      ).rows[0].request_id,
    ).toBe(request.request_id);
    expect(
      (await app.query('SELECT * FROM classroom_account_seats($1)', [identity.account_id])).rows,
    ).toHaveLength(0);
    expect(
      (
        await app.query(
          "SELECT classroom_account_join_decide($1,$2,$3,$4,'approved',NULL) AS code",
          [identity.account_id, identity.principal_id, cls, request.request_id],
        )
      ).rows[0].code,
    ).toBe('forbidden');
    const approve = () =>
      app.query("SELECT classroom_account_join_decide($1,$2,$3,$4,'approved',NULL) AS code", [
        teacherAccount,
        teacherPrincipal,
        cls,
        request.request_id,
      ]);
    mark('approval and replay');
    expect((await approve()).rows[0].code).toBe('ok');
    mark('approved request attention');
    expect((await attention()).joinRequests.some((r) => r.id === request.request_id)).toBe(false);
    expect((await approve()).rows[0].code).toBe('ok');
    const seat = (
      await app.query('SELECT * FROM classroom_account_seats($1)', [identity.account_id])
    ).rows[0];
    expect(seat.classroom_id).toBe(cls);
    expect(
      (
        await admin.query(
          'SELECT p.id FROM activity_participations p JOIN activity_runs run ON run.id=p.activity_run_id JOIN learner_identity_links link ON link.learner_identity_id=p.learner_identity_id WHERE run.source_classroom_assignment_id=$1 AND link.seat_id=$2',
          [assignment, seat.seat_id],
        )
      ).rows,
    ).toHaveLength(1);
    expect(
      (
        await app.query('SELECT * FROM classroom_join_with_account($1,$2)', [
          identity.account_id,
          code,
        ])
      ).rows[0],
    ).toMatchObject({ seat_id: seat.seat_id, classroom_id: cls, already_member: true });
    await admin.query("UPDATE classroom_student_seats SET status='suspended' WHERE id=$1", [
      seat.seat_id,
    ]);
    expect(
      (
        await app.query('SELECT * FROM classroom_join_with_account($1,$2)', [
          identity.account_id,
          code,
        ])
      ).rows,
    ).toHaveLength(0);
    expect(
      (
        await app.query('SELECT * FROM classroom_account_request_join($1,$2)', [
          identity.account_id,
          code,
        ])
      ).rows,
    ).toHaveLength(0);
  }, 30_000);
  it('persisted notifications respect own preferences, class overrides, reminder policy and current access', async () => {
    const cls = await createClass(),
      seat = await createSeat(cls, 'Оповещения'),
      excluded = await createSeat(cls, 'Не назначено');
    const learner = await activateSeat(seat),
      other = await activateSeat(excluded),
      version = await createActivity('События без шума');
    const preferences = async (actor: string) =>
      (await app.query('SELECT learning_notification_preferences_get($1) AS x', [actor])).rows[0].x;
    const save = async (actor: string, master: boolean, categories: unknown, rules: unknown) => {
      const previous = await preferences(actor),
        request = 'notify:pref:' + ++sequence;
      const args = [
        actor,
        previous.revision,
        master,
        JSON.stringify(categories),
        JSON.stringify(rules),
        request,
      ];
      const result = await app.query(
        'SELECT learning_notification_preferences_save($1,$2,$3,$4::jsonb,$5::jsonb,$6) AS code',
        args,
      );
      expect(result.rows[0].code).toBe('ok');
      expect(
        (
          await app.query(
            'SELECT learning_notification_preferences_save($1,$2,$3,$4::jsonb,$5::jsonb,$6) AS code',
            args,
          )
        ).rows[0].code,
      ).toBe('ok');
    };
    const inbox = async (actor: string) =>
      (await app.query('SELECT item FROM learning_notifications_list($1)', [actor])).rows.map(
        (r) => r.item,
      );
    const count = async (actor: string) =>
      (await app.query('SELECT learning_notifications_unread($1) AS n', [actor])).rows[0].n;
    const defaults = (await preferences(learner)).categories;
    expect(defaults).toMatchObject({
      NC01: true,
      NC02: true,
      NC03: true,
      NC04: false,
      NC05: false,
      NC06: false,
    });
    const assignment = await assign(cls, version, 'named_learners', [seat]);
    expect((await inbox(learner)).filter((n) => n.assignmentId === assignment)).toHaveLength(1);
    expect((await inbox(other)).filter((n) => n.assignmentId === assignment)).toHaveLength(0);
    expect(await count(learner)).toBe(1);
    await save(learner, false, defaults, { [cls]: { mode: 'custom', categories: { NC01: 'on' } } });
    const muted = await assign(cls, version, 'named_learners', [seat]);
    expect((await inbox(learner)).some((n) => n.assignmentId === muted)).toBe(false);
    expect(await count(learner)).toBe(1); // OFF does not erase already-delivered unread.
    await save(learner, true, defaults, {});
    expect((await inbox(learner)).some((n) => n.assignmentId === muted)).toBe(false); // no replay.
    await save(learner, true, defaults, { [cls]: { mode: 'off' } });
    const classMuted = await assign(cls, version, 'named_learners', [seat]);
    expect((await inbox(learner)).some((n) => n.assignmentId === classMuted)).toBe(false);
    await save(
      learner,
      true,
      { ...defaults, NC01: false, NC04: true, NC05: true },
      { [cls]: { mode: 'custom', categories: { NC01: 'on' } } },
    );
    const override = await assign(cls, version, 'named_learners', [seat]);
    expect((await inbox(learner)).some((n) => n.assignmentId === override)).toBe(true);
    const setDue = async (due: string) => {
      const state = (
        await app.query('SELECT learning_conditions_for_teacher($1,$2,$3,NULL) AS x', [
          teacherAccount,
          cls,
          assignment,
        ])
      ).rows[0].x;
      expect(
        (
          await app.query(
            "SELECT learning_conditions_save($1,$2,$3,$4,NULL,$5,$6::jsonb,'Срок',$7) AS code",
            [
              teacherAccount,
              teacherPrincipal,
              cls,
              assignment,
              state.revision,
              JSON.stringify({ dueAt: due }),
              'notify:due:' + ++sequence,
            ],
          )
        ).rows[0].code,
      ).toBe('ok');
    };
    await setDue(new Date(Date.now() + 3600000).toISOString());
    await app.query('SELECT learning_notification_sweep()');
    expect(
      (await inbox(learner)).filter((n) => n.kind === 'NF13' && n.assignmentId === assignment),
    ).toHaveLength(0); // class OFF
    const conditionsBeforeReminderPolicy = (
      await app.query('SELECT learning_conditions_for_teacher($1,$2,$3,NULL) AS x', [
        teacherAccount,
        cls,
        assignment,
      ])
    ).rows[0].x;
    const gradebookBeforeReminderPolicy = (
      await app.query(
        'SELECT assignment_id,seat_id,attempt_state FROM classroom_gradebook_list($1,$2) WHERE assignment_id=$3 AND seat_id=$4',
        [teacherAccount, cls, assignment, seat],
      )
    ).rows;
    const learnerPrefsBeforeReminderPolicy = await preferences(learner);
    const teacherPrefsBeforeReminderPolicy = await preferences(teacherPrincipal);
    await app.query('SELECT learning_class_reminders($1,$2,1,true,true)', [teacherPrincipal, cls]);
    expect(
      (
        await app.query('SELECT learning_conditions_for_teacher($1,$2,$3,NULL) AS x', [
          teacherAccount,
          cls,
          assignment,
        ])
      ).rows[0].x,
    ).toEqual(conditionsBeforeReminderPolicy);
    expect(
      (
        await app.query(
          'SELECT assignment_id,seat_id,attempt_state FROM classroom_gradebook_list($1,$2) WHERE assignment_id=$3 AND seat_id=$4',
          [teacherAccount, cls, assignment, seat],
        )
      ).rows,
    ).toEqual(gradebookBeforeReminderPolicy);
    expect(await preferences(learner)).toEqual(learnerPrefsBeforeReminderPolicy);
    expect(await preferences(teacherPrincipal)).toEqual(teacherPrefsBeforeReminderPolicy);
    // This suppressed deadline episode is not replayed. An actual changed deadline is a new episode.
    await setDue(new Date(Date.now() + 7200000).toISOString());
    await Promise.all([
      app.query('SELECT learning_notification_sweep()'),
      app.query('SELECT learning_notification_sweep()'),
    ]);
    expect(
      (await inbox(learner)).filter((n) => n.kind === 'NF13' && n.assignmentId === assignment),
    ).toHaveLength(1);
    const project = await createProject(learner, 'Сданное');
    const start = (
      await app.query('SELECT * FROM learning_direct_project_attempt_start($1,$2,$3,$4)', [
        learner,
        seat,
        assignment,
        project,
      ])
    ).rows[0];
    await save(teacherPrincipal, true, { ...defaults, NC02: false }, {});
    const submitted = (
      await app.query('SELECT * FROM learning_direct_project_submission_create($1,$2,$3,$4,1)', [
        learner,
        seat,
        assignment,
        'notify:submit:' + ++sequence,
      ])
    ).rows[0];
    expect(submitted.result_code).toBe('ok');
    expect(
      (await inbox(teacherPrincipal)).filter((n) => n.attemptId === start.attempt_id),
    ).toHaveLength(0);
    expect(
      (
        await app.query('SELECT * FROM classroom_gradebook_list($1,$2)', [teacherAccount, cls])
      ).rows.find((r) => r.assignment_id === assignment && r.seat_id === seat).attempt_state,
    ).toBe('submitted');
    await setDue(new Date(Date.now() - 3600000).toISOString());
    await app.query('SELECT learning_notification_sweep()');
    expect(
      (await inbox(learner)).filter((n) => n.kind === 'NF14' && n.assignmentId === assignment),
    ).toHaveLength(0); // waiting review is not debt
    const own = (await inbox(learner))[0];
    await app.query('SELECT learning_notifications_mark_read($1,$2::uuid[],now())', [
      other,
      [own.id],
    ]);
    expect((await inbox(learner)).find((n) => n.id === own.id).readAt).toBeNull();
    await expect(app.query('SELECT * FROM learning_notifications')).rejects.toMatchObject({
      code: '42501',
    });
    await admin.query("UPDATE classroom_student_seats SET status='suspended' WHERE id=$1", [seat]);
    expect(await inbox(learner)).toHaveLength(0);
    expect(
      (
        await app.query(
          'SELECT learning_notification_preferences_save($1,$2,true,$3::jsonb,$4::jsonb,$5) AS code',
          [
            other,
            (await preferences(other)).revision,
            JSON.stringify(defaults),
            JSON.stringify({ [crypto.randomUUID()]: { mode: 'off' } }),
            'notify:foreign:' + ++sequence,
          ],
        )
      ).rows[0].code,
    ).toBe('forbidden');
  });
  it('operational conditions distinguish inherit/no-limit and enforce the same start/submit boundary', async () => {
    const cls = await createClass();
    const seat = await createSeat(cls, 'Срок');
    const version = await createActivity('Окно сдачи');
    const assignment = await assign(cls, version, 'whole_class');
    const learner = await activateSeat(seat);
    const project = await createProject(learner, 'До срока');
    const settings = async (student: string | null) =>
      (
        await inTenant((c) =>
          c.query('SELECT learning_conditions_for_teacher($1,$2,$3,$4) AS x', [
            teacherAccount,
            cls,
            assignment,
            student,
          ]),
        )
      ).rows[0].x;
    const change = async (
      student: string | null,
      rev: number,
      overrides: unknown,
      request: string,
    ) =>
      (
        await inTenant((c) =>
          c.query(
            "SELECT learning_conditions_save($1,$2,$3,$4,$5,$6,$7::jsonb,'Перенос срока',$8) AS code",
            [
              teacherAccount,
              teacherPrincipal,
              cls,
              assignment,
              student,
              rev,
              JSON.stringify(overrides),
              request,
            ],
          ),
        )
      ).rows[0].code;
    const run = await settings(null);
    expect(
      await change(
        null,
        run.revision,
        { opensAt: '2090-01-01T00:00:00.000Z', dueAt: '2090-02-01T00:00:00.000Z' },
        'conditions:future:' + ++sequence,
      ),
    ).toBe('ok');
    const start = async () =>
      (
        await inTenant((c) =>
          c.query('SELECT * FROM learning_direct_project_attempt_start($1,$2,$3,$4)', [
            learner,
            seat,
            assignment,
            project,
          ]),
        )
      ).rows[0];
    expect((await start()).result_code).toBe('not_available');
    const individual = await settings(seat);
    expect(
      await change(
        seat,
        individual.revision,
        { opensAt: null },
        'conditions:individual:' + ++sequence,
      ),
    ).toBe('ok');
    expect((await settings(seat)).effective).toMatchObject({
      values: { opensAt: null },
      sources: { opensAt: 'participation_override' },
    });
    const a = await start();
    expect(a.result_code).toBe('ok');
    const updated = await settings(null);
    expect(
      await change(
        null,
        updated.revision,
        { opensAt: null, dueAt: '2020-01-01T00:00:00.000Z', latePolicy: 'block_at_due' },
        'conditions:past:' + ++sequence,
      ),
    ).toBe('ok');
    expect(
      (
        await inTenant((c) =>
          c.query('SELECT * FROM learning_direct_project_submission_create($1,$2,$3,$4,1)', [
            learner,
            seat,
            assignment,
            'conditions:submit:' + ++sequence,
          ]),
        )
      ).rows[0].result_code,
    ).toBe('not_available');
    const personal = await settings(seat);
    const request = 'conditions:no-due:' + ++sequence;
    expect(await change(seat, personal.revision, { opensAt: null, dueAt: null }, request)).toBe(
      'ok',
    );
    expect(await change(seat, personal.revision, { opensAt: null, dueAt: null }, request)).toBe(
      'ok',
    );
    expect(await change(seat, personal.revision, {}, 'conditions:stale:' + ++sequence)).toBe(
      'conditions_conflict',
    );
    expect(
      (
        await inTenant((c) =>
          c.query('SELECT * FROM learning_direct_project_submission_create($1,$2,$3,$4,1)', [
            learner,
            seat,
            assignment,
            'conditions:submit:' + ++sequence,
          ]),
        )
      ).rows[0].result_code,
    ).toBe('ok');
    const snap = (
      await admin.query('SELECT effective_conditions_at_start FROM learning_attempts WHERE id=$1', [
        a.attempt_id,
      ])
    ).rows[0].effective_conditions_at_start;
    expect(snap.values.dueAt).toMatch(/^2090-02-01/);
  });
  it('audits individual allowance with CAS, exact replay, no lost review allowance and no cross-class authority', async () => {
    const cls = await createClass(),
      seat = await createSeat(cls, 'Исключение'),
      version = await createActivity('Дополнительная попытка');
    const assignment = await assign(cls, version, 'whole_class');
    const save = async (
      revision: number,
      extra: number,
      key: string,
      excuse = false,
      actor = teacherPrincipal,
    ) =>
      (
        await app.query(
          "SELECT learning_participation_conditions_save($1,$2,$3,$4,$5,$6,$7,true,$8,'Индивидуальная поддержка',$9) AS code",
          [teacherAccount, actor, cls, assignment, seat, revision, extra, excuse, key],
        )
      ).rows[0].code;
    const request = 'allowance:' + ++sequence;
    expect(await save(1, 2, request)).toBe('ok');
    expect(await save(1, 2, request)).toBe('ok');
    expect(await save(1, 3, request)).toBe('request_conflict');
    expect(await save(1, 3, 'allowance:stale:' + ++sequence)).toBe('conditions_conflict');
    expect(await save(2, 1, 'allowance:erase:' + ++sequence)).toBe('invalid_conditions');
    expect(await save(2, 3, 'allowance:foreign:' + ++sequence, false, crypto.randomUUID())).toBe(
      'forbidden',
    );
    expect(await save(2, 2, 'allowance:excuse:' + ++sequence, true)).toBe('ok');
    const settings = (
      await app.query('SELECT learning_conditions_for_teacher($1,$2,$3,$4) AS value', [
        teacherAccount,
        cls,
        assignment,
        seat,
      ])
    ).rows[0].value;
    expect(settings).toMatchObject({
      revision: 3,
      effective: { extraAttempts: 2, teacherUnlocked: true },
    });
    const impact = (
      await app.query('SELECT learning_conditions_impact($1,$2,$3,$4) AS value', [
        teacherAccount,
        cls,
        assignment,
        seat,
      ])
    ).rows[0].value;
    expect(impact).toEqual({
      participants: 1,
      activeAttempts: 0,
      submittedAttempts: 0,
      excused: true,
    });
    const learner = await activateSeat(seat),
      project = await createProject(learner, 'Освобождён');
    expect(
      (
        await inTenant((c) =>
          c.query('SELECT * FROM learning_direct_project_attempt_start($1,$2,$3,$4)', [
            learner,
            seat,
            assignment,
            project,
          ]),
        )
      ).rows[0].result_code,
    ).toBe('forbidden');
  });
  // Each case performs several real submissions and reviews; the shared CI database can pause them.
  for (const policy of ['first', 'latest', 'best', 'latest_accepted', 'teacher_selected'])
    it(
      'selects exact graded revisions: ' + policy,
      async () => {
        const mark = traceGradedCase(policy);
        const cls = await createClass();
        mark('setup: seat');
        const seat = await createSeat(cls, 'Политика ' + policy);
        mark('setup: activity');
        const version = await createActivity('Результаты ' + policy, policy, true, 4);
        mark('setup: assignment');
        const assignment = await assign(cls, version, 'whole_class');
        mark('setup: learner');
        const learner = await activateSeat(seat);
        mark('setup: project');
        const project = await createProject(learner, 'Проверка выбора');
        mark('attempts');
        const attempts: Array<{ id: string; result: string }> = [];
        let part = '';
        for (const points of [6, 8, 8]) {
          mark(`attempt ${attempts.length + 1}: start`);
          const start = (
            await inTenant((c) =>
              c.query('SELECT * FROM learning_direct_project_attempt_start($1,$2,$3,$4)', [
                learner,
                seat,
                assignment,
                project,
              ]),
            )
          ).rows[0];
          expect(start.result_code).toBe('ok');
          part = start.participation_id;
          mark(`attempt ${attempts.length + 1}: submission`);
          const submission = (
            await inTenant((c) =>
              c.query('SELECT * FROM learning_direct_project_submission_create($1,$2,$3,$4,1)', [
                learner,
                seat,
                assignment,
                'selection:submit:' + ++sequence,
              ]),
            )
          ).rows[0];
          expect(submission.result_code).toBe('ok');
          mark(`attempt ${attempts.length + 1}: review`);
          const review = (
            await inTenant((c) =>
              c.query(
                "SELECT * FROM learning_attempt_review_v2($1,$2,$3,$4,'accepted',$5,NULL,NULL,NULL,$6)",
                [
                  teacherAccount,
                  teacherPrincipal,
                  cls,
                  start.attempt_id,
                  points,
                  'selection:review:' + ++sequence,
                ],
              ),
            )
          ).rows[0];
          expect(review.result_code).toBe('ok');
          attempts.push({ id: start.attempt_id, result: review.assessment_result_id });
        }
        mark('selection and evidence');
        if (policy === 'teacher_selected') {
          expect(
            (
              await inTenant((c) =>
                c.query('SELECT * FROM learning_canonical_evidence_for_seat($1)', [seat]),
              )
            ).rows[0].evidence.selectedRevision,
          ).toBeNull();
          expect(
            (
              await inTenant((c) =>
                c.query(
                  "SELECT learning_teacher_select_attempt($1,$2,$3,$4,$5,NULL,'Выбор преподавателя',$6) AS code",
                  [
                    teacherAccount,
                    teacherPrincipal,
                    cls,
                    part,
                    attempts[1]!.id,
                    'selection:explicit:' + ++sequence,
                  ],
                ),
              )
            ).rows[0].code,
          ).toBe('ok');
          const explicitGrade = (
            await admin.query(
              'SELECT accepted_attempt_id,assessment_result_id FROM gradebook_entries WHERE classroom_assignment_id=$1 AND seat_id=$2',
              [assignment, seat],
            )
          ).rows[0];
          expect(explicitGrade).toEqual({
            accepted_attempt_id: attempts[1]!.id,
            assessment_result_id: attempts[1]!.result,
          });
        }
        const evidence = async () =>
          (
            await inTenant((c) =>
              c.query('SELECT * FROM learning_canonical_evidence_for_seat($1)', [seat]),
            )
          ).rows[0].evidence;
        const expected =
          policy === 'first'
            ? attempts[0]!
            : policy === 'teacher_selected'
              ? attempts[1]!
              : attempts[2]!;
        expect(await evidence()).toMatchObject({
          selectedAttemptId: expected.id,
          selectedRevision: { id: expected.result },
        });
        mark('corrected review');
        // A later published correction may change best, never the close-time ordering.
        const corrected = (
          await inTenant((c) =>
            c.query(
              "SELECT * FROM learning_attempt_review_v2($1,$2,$3,$4,'accepted',9,'Точное исправление','Проверка исправлена',$5,$6)",
              [
                teacherAccount,
                teacherPrincipal,
                cls,
                attempts[0]!.id,
                attempts[0]!.result,
                'selection:corrected:' + ++sequence,
              ],
            ),
          )
        ).rows[0];
        expect(corrected.result_code).toBe('ok');
        mark('corrected evidence');
        expect((await evidence()).selectedAttemptId).toBe(
          policy === 'best' ? attempts[0]!.id : expected.id,
        );
        if (policy === 'first' || policy === 'best')
          expect((await evidence()).selectedRevision.id).toBe(corrected.assessment_result_id);
        // Starting the fourth attempt does not erase the selected terminal result.
        mark('fourth start and evidence');
        await inTenant((c) =>
          c.query('SELECT * FROM learning_direct_project_attempt_start($1,$2,$3,$4)', [
            learner,
            seat,
            assignment,
            project,
          ]),
        );
        expect((await evidence()).selectedAttemptId).toBe(
          policy === 'best' ? attempts[0]!.id : expected.id,
        );
        // A revoked explicit key cannot silently pick a different historical result.
        // Fixture-only invalidation exercises existing historical read shapes; no product invalidation command is introduced here.
        const selectedId = (await evidence()).selectedAttemptId;
        mark('invalidation and evidence');
        await admin.query(
          "UPDATE learning_attempts SET state='invalidated',invalidated_at=now() WHERE id=$1",
          [selectedId],
        );
        const afterInvalidation = await evidence();
        if (policy === 'teacher_selected') {
          expect(afterInvalidation.selectedRevision).toBeNull();
        } else {
          expect(afterInvalidation.selectedAttemptId).not.toBe(selectedId);
        }
        // first/latest must retain a terminal record with no final grade instead of substituting an older score.
        if (policy === 'first' || policy === 'latest') {
          mark('incomplete review and evidence');
          const incompleteId = afterInvalidation.selectedAttemptId;
          const incomplete = (
            await inTenant((c) =>
              c.query(
                "SELECT * FROM learning_attempt_review_v2($1,$2,$3,$4,'incomplete',NULL,'Нет итогового балла','Уточнение решения',$5,$6)",
                [
                  teacherAccount,
                  teacherPrincipal,
                  cls,
                  incompleteId,
                  afterInvalidation.selectedRevision.id,
                  'selection:incomplete:' + ++sequence,
                ],
              ),
            )
          ).rows[0];
          expect(incomplete.result_code).toBe('ok');
          expect(await evidence()).toMatchObject({
            selectedAttemptId: incompleteId,
            selectedRevision: { rawPoints: null, percentageBasisPoints: null },
          });
        }
      },
      30_000,
    );
  it('keeps compatibility gradebook pointers synchronized with the canonical selected result', async () => {
    const cls = await createClass();
    const seat = await createSeat(cls, '????????????? ???????');
    const version = await createActivity('????????????? ??????????', 'latest_accepted', true, 1);
    const assignment = await assign(cls, version, 'whole_class');
    const learner = await activateSeat(seat);
    const project = await createProject(learner, '????????????? ??????????');
    const started = (
      await inTenant((client) =>
        client.query('SELECT * FROM learning_direct_project_attempt_start($1,$2,$3,$4)', [
          learner,
          seat,
          assignment,
          project,
        ]),
      )
    ).rows[0];
    expect(started.result_code).toBe('ok');
    const exactRunId = (
      await admin.query('SELECT id FROM activity_runs WHERE source_classroom_assignment_id=$1', [
        assignment,
      ])
    ).rows[0].id as string;
    const contextReadable = async () =>
      (
        await inTenant((client) =>
          client.query(
            'SELECT learning_direct_modern_project_readable($1,$2,$3,$4,$5) AS readable',
            [learner, seat, assignment, exactRunId, project],
          ),
        )
      ).rows[0].readable as boolean;
    expect(await contextReadable()).toBe(true);
    await expect(
      inTenant((client) =>
        client.query('SELECT learning_gradebook_projection_sync_internal($1,$2,NULL,$3)', [
          started.participation_id,
          teacherPrincipal,
          'forbidden direct sync',
        ]),
      ),
    ).rejects.toThrow(/permission denied/);
    const submitted = (
      await inTenant((client) =>
        client.query('SELECT * FROM learning_direct_project_submission_create($1,$2,$3,$4,1)', [
          learner,
          seat,
          assignment,
          `grade-sync:submit:${++sequence}`,
        ]),
      )
    ).rows[0];
    expect(submitted.result_code).toBe('ok');
    const accepted = (
      await inTenant((client) =>
        client.query(
          "SELECT * FROM learning_attempt_review_v2($1,$2,$3,$4,'accepted',8,'???????',NULL,NULL,$5)",
          [
            teacherAccount,
            teacherPrincipal,
            cls,
            started.attempt_id,
            `grade-sync:accepted:${++sequence}`,
          ],
        ),
      )
    ).rows[0];
    expect(accepted.result_code).toBe('ok');
    const initialGrade = (
      await admin.query(
        'SELECT id,accepted_attempt_id,assessment_result_id FROM gradebook_entries WHERE classroom_assignment_id=$1 AND seat_id=$2',
        [assignment, seat],
      )
    ).rows[0];
    expect(initialGrade).toMatchObject({
      accepted_attempt_id: started.attempt_id,
      assessment_result_id: accepted.assessment_result_id,
    });
    expect(
      (
        await admin.query('SELECT reason FROM grade_change_events WHERE gradebook_entry_id=$1', [
          initialGrade.id,
        ])
      ).rows,
    ).toEqual([{ reason: 'Проверка работы' }]);

    await admin.query(
      "UPDATE learner_identity_links SET status='inactive',disabled_at=now() WHERE seat_id=$1",
      [seat],
    );
    expect(await contextReadable()).toBe(false);

    const incomplete = (
      await inTenant((client) =>
        client.query(
          "SELECT * FROM learning_attempt_review_v2($1,$2,$3,$4,'incomplete',NULL,'????? ?????????????','????????? ?????? ?? ??????',$5,$6)",
          [
            teacherAccount,
            teacherPrincipal,
            cls,
            started.attempt_id,
            accepted.assessment_result_id,
            `grade-sync:incomplete:${++sequence}`,
          ],
        ),
      )
    ).rows[0];
    expect(incomplete.result_code).toBe('ok');
    const inactiveLinkGrade = (
      await admin.query(
        'SELECT id,accepted_attempt_id,assessment_result_id FROM gradebook_entries WHERE classroom_assignment_id=$1 AND seat_id=$2',
        [assignment, seat],
      )
    ).rows[0];
    expect(inactiveLinkGrade).toEqual({
      id: initialGrade.id,
      accepted_attempt_id: null,
      assessment_result_id: null,
    });
    await admin.query(
      "UPDATE learner_identity_links SET status='active',disabled_at=NULL WHERE seat_id=$1",
      [seat],
    );
    const clearedEvidence = (
      await inTenant((client) =>
        client.query('SELECT * FROM learning_canonical_evidence_for_seat($1)', [seat]),
      )
    ).rows[0].evidence;
    expect(clearedEvidence.selectedAttemptId).toBeNull();
    expect(clearedEvidence.selectedRevision).toBeNull();
    const clearedGrade = (
      await admin.query(
        'SELECT id,accepted_attempt_id,assessment_result_id FROM gradebook_entries WHERE classroom_assignment_id=$1 AND seat_id=$2',
        [assignment, seat],
      )
    ).rows[0];
    expect(clearedGrade).toEqual({
      id: initialGrade.id,
      accepted_attempt_id: null,
      assessment_result_id: null,
    });
    const clearedEvent = (
      await admin.query(
        'SELECT event_kind,assessment_result_id,snapshot FROM grade_change_events WHERE gradebook_entry_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1',
        [initialGrade.id],
      )
    ).rows[0];
    expect(clearedEvent).toMatchObject({
      event_kind: 'corrected',
      assessment_result_id: incomplete.assessment_result_id,
      snapshot: {
        projectionCleared: true,
        selectedAttemptId: null,
        selectedResultRevisionId: null,
      },
    });

    const restored = (
      await inTenant((client) =>
        client.query(
          "SELECT * FROM learning_attempt_review_v2($1,$2,$3,$4,'accepted',9,'??????? ????? ???????????','????????? ????????',$5,$6)",
          [
            teacherAccount,
            teacherPrincipal,
            cls,
            started.attempt_id,
            incomplete.assessment_result_id,
            `grade-sync:restored:${++sequence}`,
          ],
        ),
      )
    ).rows[0];
    expect(restored.result_code).toBe('ok');
    const restoredGrade = (
      await admin.query(
        'SELECT id,accepted_attempt_id,assessment_result_id FROM gradebook_entries WHERE classroom_assignment_id=$1 AND seat_id=$2',
        [assignment, seat],
      )
    ).rows[0];
    expect(restoredGrade).toEqual({
      id: initialGrade.id,
      accepted_attempt_id: started.attempt_id,
      assessment_result_id: restored.assessment_result_id,
    });
    expect(
      Number(
        (
          await admin.query(
            'SELECT count(*) AS count FROM grade_change_events WHERE gradebook_entry_id=$1',
            [initialGrade.id],
          )
        ).rows[0].count,
      ),
    ).toBe(3);
  });

  // The full lifecycle repeatedly queries Teacher Home and can be delayed by shared CI database load.
  it('Teacher Home follows exact review and resubmission independently of notification read/OFF, preserving correction history', async () => {
    const mark = traceGradedCase('Teacher Home', true);
    mark('setup:create class');
    const cls = await createClass();
    mark('setup:create seat');
    const seat = await createSeat(cls, 'Доработка');
    mark('setup:create activity');
    const version = await createActivity('Без числовой оценки');
    mark('setup:assign');
    const assignment = await assign(cls, version, 'whole_class');
    mark('setup:activate seat');
    const learner = await activateSeat(seat);
    mark('setup:create project');
    const project = await createProject(learner, 'Проект для проверки');
    const start = async () =>
      (
        await inTenant((c) =>
          c.query('SELECT * FROM learning_direct_project_attempt_start($1,$2,$3,$4)', [
            learner,
            seat,
            assignment,
            project,
          ]),
        )
      ).rows[0];
    const submit = async () =>
      (
        await inTenant((c) =>
          c.query('SELECT * FROM learning_direct_project_submission_create($1,$2,$3,$4,1)', [
            learner,
            seat,
            assignment,
            'course01:submit:' + ++sequence,
          ]),
        )
      ).rows[0];
    const review = async (
      attempt: string,
      decision: string,
      request: string,
      prior: string | null = null,
      points: number | null = null,
    ) =>
      (
        await inTenant((c) =>
          c.query('SELECT * FROM learning_attempt_review_v2($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [
            teacherAccount,
            teacherPrincipal,
            cls,
            attempt,
            decision,
            points,
            'Проверьте соединение',
            'Причина проверки',
            prior,
            request,
          ]),
        )
      ).rows[0];
    mark('start:initial');
    const a = await start();
    expect(a.result_code).toBe('ok');
    mark('notifications:read preferences');
    const preferences = (
      await app.query('SELECT learning_notification_preferences_get($1) AS x', [teacherPrincipal])
    ).rows[0].x;
    mark('notifications:enable');
    expect(
      (
        await app.query(
          'SELECT learning_notification_preferences_save($1,$2,true,$3::jsonb,$4::jsonb,$5) AS code',
          [
            teacherPrincipal,
            preferences.revision,
            JSON.stringify({ ...preferences.categories, NC02: true }),
            '{}',
            'home:enable:' + ++sequence,
          ],
        )
      ).rows[0].code,
    ).toBe('ok');
    mark('submit:initial');
    expect((await submit()).result_code).toBe('ok');
    const reviewItems = async () =>
      (await attention()).reviews.filter((r) => r.assignmentId === assignment);
    mark('attention 1:submitted');
    expect(await reviewItems()).toMatchObject([
      { attemptId: a.attempt_id, seatId: seat, classroomId: cls },
    ]);
    mark('attention 1:submitted complete');
    mark('compatibility:insert work');
    // A compatibility row and canonical attempt represent one work, not two.
    await admin.query(
      'INSERT INTO classroom_assignment_work(tenant_id,assignment_id,seat_id,project_id,started_at,submitted_at) VALUES($1,$2,$3,$4,now(),now()) ON CONFLICT DO NOTHING',
      [owner.tenantId, assignment, seat, project],
    );
    mark('attention 2:compatibility row');
    expect(await reviewItems()).toHaveLength(1);
    mark('attention 2:compatibility row complete');
    mark('notifications:list');
    const notifications = (
      await app.query('SELECT item FROM learning_notifications_list($1)', [teacherPrincipal])
    ).rows
      .map((r) => r.item)
      .filter((n) => n.attemptId === a.attempt_id);
    expect(notifications).toHaveLength(1);
    mark('notifications:mark read');
    await app.query('SELECT learning_notifications_mark_read($1,$2::uuid[],now())', [
      teacherPrincipal,
      notifications.map((n) => n.id),
    ]);
    mark('attention 3:notification read');
    expect(await reviewItems()).toHaveLength(1);
    mark('attention 3:notification read complete');
    mark('notifications:reread preferences');
    const currentPrefs = (
      await app.query('SELECT learning_notification_preferences_get($1) AS x', [teacherPrincipal])
    ).rows[0].x;
    mark('notifications:disable');
    expect(
      (
        await app.query(
          'SELECT learning_notification_preferences_save($1,$2,false,$3::jsonb,$4::jsonb,$5) AS code',
          [
            teacherPrincipal,
            currentPrefs.revision,
            JSON.stringify({ ...currentPrefs.categories, NC02: false }),
            '{}',
            'home:off:' + ++sequence,
          ],
        )
      ).rows[0].code,
    ).toBe('ok');
    mark('attention 4:notifications off');
    expect(await reviewItems()).toHaveLength(1);
    mark('attention 4:notifications off complete');
    mark('review:changes requested');
    const returned = await review(
      a.attempt_id,
      'changes_requested',
      'course01:review:' + ++sequence,
    );
    expect(returned).toMatchObject({
      result_code: 'ok',
      attempt_state: 'closed',
      percentage_basis_points: null,
    });
    mark('attention 5:changes requested');
    expect(await reviewItems()).toHaveLength(0);
    mark('attention 5:changes requested complete');
    mark('review:idempotent retry');
    const retry = await review(a.attempt_id, 'changes_requested', 'course01:review:' + sequence);
    expect(retry.assessment_result_id).toBe(returned.assessment_result_id);
    mark('history:returned lifecycle');
    const returnedLifecycle = (
      await admin.query(
        'SELECT attempt.state, result.review_decision FROM learning_attempts attempt JOIN assessment_results result ON result.attempt_id=attempt.id WHERE attempt.id=$1 ORDER BY result.revision_number DESC LIMIT 1',
        [a.attempt_id],
      )
    ).rows[0];
    expect(returnedLifecycle).toMatchObject({
      state: 'closed',
      review_decision: 'changes_requested',
    });
    mark('history:extra attempt grant');
    expect(
      (
        await admin.query('SELECT extra_attempts FROM activity_participations WHERE id=$1', [
          a.participation_id,
        ])
      ).rows[0].extra_attempts,
    ).toBe(1);
    mark('start:revision');
    const b = await start();
    expect(b).toMatchObject({ result_code: 'ok', attempt_number: 2 });
    mark('attention 6:revision started');
    expect(await reviewItems()).toHaveLength(0);
    mark('attention 6:revision started complete');
    expect(b.attempt_id).not.toBe(a.attempt_id);
    mark('history:revision origin');
    expect(
      (
        await admin.query('SELECT revision_of_attempt_id FROM learning_attempts WHERE id=$1', [
          b.attempt_id,
        ])
      ).rows[0].revision_of_attempt_id,
    ).toBe(a.attempt_id);

    mark('evidence:revision');
    const revisionEvidence = (
      await admin.query(
        "SELECT evidence FROM learning_canonical_evidence_internal($1,$2,false) WHERE evidence->>'classroomAssignmentId'=$3",
        [cls, seat, assignment],
      )
    ).rows[0].evidence;
    expect(revisionEvidence.attempt).toMatchObject({
      id: b.attempt_id,
      state: 'in_progress',
      revisionOfAttemptId: a.attempt_id,
    });
    mark('projection:revision');
    const revisionProjection = (
      await new LearningCanonicalProjectionService(app, {}).forSeat(seat)
    ).get(canonicalProjectionKey(seat, assignment));
    expect(revisionProjection?.surface.workflowState).toBe('in_progress');
    expect(revisionProjection?.surface.flags).toContain('revision_in_progress');

    mark('submit:revision');
    expect((await submit()).result_code).toBe('ok');
    mark('attention 7:resubmitted');
    expect(await reviewItems()).toMatchObject([{ attemptId: b.attempt_id }]);
    mark('attention 7:resubmitted complete');
    mark('review:invalid points');
    expect(
      (await review(b.attempt_id, 'accepted', 'course01:bad-points:' + ++sequence, null, 100))
        .result_code,
    ).toBe('invalid_points');
    mark('review:accept');
    const accepted = await review(b.attempt_id, 'accepted', 'course01:accepted:' + ++sequence);
    expect(accepted.result_code).toBe('ok');
    mark('attention 8:accepted');
    expect(await reviewItems()).toHaveLength(0);
    mark('attention 8:accepted complete');
    mark('history:closed timestamp');
    const closed = (
      await admin.query('SELECT evaluated_at FROM learning_attempts WHERE id=$1', [b.attempt_id])
    ).rows[0].evaluated_at;
    mark('review:correction');
    const correction = await review(
      b.attempt_id,
      'accepted',
      'course01:corrected:' + ++sequence,
      accepted.assessment_result_id,
    );
    expect(correction.result_code).toBe('ok');
    mark('review:stale correction');
    expect(
      (
        await review(
          b.attempt_id,
          'accepted',
          'course01:stale:' + ++sequence,
          accepted.assessment_result_id,
        )
      ).result_code,
    ).toBe('result_revision_conflict');
    mark('history:result revisions');
    const rows = (
      await admin.query(
        'SELECT * FROM assessment_results WHERE attempt_id=$1 ORDER BY revision_number',
        [b.attempt_id],
      )
    ).rows;
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({
      supersedes_result_id: rows[0].id,
      max_points: null,
      raw_points: null,
      completion_value: true,
    });
    mark('history:preserved closed timestamp');
    expect(
      (await admin.query('SELECT evaluated_at FROM learning_attempts WHERE id=$1', [b.attempt_id]))
        .rows[0].evaluated_at,
    ).toEqual(closed);
    mark('start:attempt limit');
    expect((await start()).result_code).toBe('attempt_limit_reached');
    mark('compatibility:set prior result');
    await admin.query(
      'UPDATE gradebook_entries SET assessment_result_id=$2 WHERE classroom_assignment_id=$1',
      [assignment, accepted.assessment_result_id],
    );
    mark('evidence:final canonical result');
    const evidence = (
      await inTenant((c) =>
        c.query('SELECT * FROM learning_canonical_evidence_for_seat($1)', [seat]),
      )
    ).rows[0].evidence;
    expect(evidence).toMatchObject({
      resultSelectionSource: 'canonical',
      selectedAttemptId: b.attempt_id,
      selectedRevision: {
        id: correction.assessment_result_id,
        rawPoints: null,
        maxPoints: null,
        completionValue: true,
      },
    });
    mark('complete');
  }, 60_000);
  it('returns an archived accepted original through exact append-only review without duplicate grants', async () => {
    const submittedWork = async (label: string, attachOrigin = true) => {
      const classroomId = await createClass();
      const seatId = await createSeat(classroomId, label);
      const versionId = await createActivity(label);
      const assignmentId = await assign(classroomId, versionId, 'whole_class');
      const learnerPrincipal = await activateSeat(seatId);
      const projectId = await createProject(learnerPrincipal, label);
      const started = (
        await inTenant((c) =>
          c.query('SELECT * FROM learning_direct_project_attempt_start($1,$2,$3,$4)', [
            learnerPrincipal,
            seatId,
            assignmentId,
            projectId,
          ]),
        )
      ).rows[0];
      expect(started.result_code).toBe('ok');
      const submitted = (
        await inTenant((c) =>
          c.query('SELECT * FROM learning_direct_project_submission_create($1,$2,$3,$4,1)', [
            learnerPrincipal,
            seatId,
            assignmentId,
            `v4:submit:${++sequence}`,
          ]),
        )
      ).rows[0];
      expect(submitted.result_code).toBe('ok');
      // The older Direct command lacks an immutable origin. Attach it for
      // canonical archive flows; omit it only for the negative legacy case.
      if (attachOrigin) {
        await admin.query(
          `INSERT INTO learning_project_origins
           (project_id,project_tenant_id,participation_id,school_tenant_id,school_id,
            learner_identity_id,activity_run_id,learning_activity_version_id,source_kind,
            source_course_run_id,source_course_lesson_id,source_course_block_id,owner_principal_id)
         SELECT project.id,project.tenant_id,part.id,part.tenant_id,part.school_id,
                part.learner_identity_id,run.id,run.learning_activity_version_id,run.source_kind,
                run.source_course_run_id,run.source_course_lesson_id,run.source_course_block_id,
                project.owner_principal_id
           FROM activity_participations part
           JOIN activity_runs run ON run.id=part.activity_run_id
           JOIN projects project ON project.id=$1
          WHERE part.id=$2`,
          [projectId, started.participation_id],
        );
      }
      return { classroomId, seatId, assignmentId, learnerPrincipal, projectId, started, submitted };
    };
    const review = async (
      work: Awaited<ReturnType<typeof submittedWork>>,
      decision: 'accepted' | 'changes_requested',
      expected: string | null,
      requestId: string,
      reason: string | null = null,
      accountId = teacherAccount,
    ) =>
      (
        await inTenant((c) =>
          c.query('SELECT * FROM learning_attempt_review_v2($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [
            accountId,
            teacherPrincipal,
            work.classroomId,
            work.started.attempt_id,
            decision,
            null,
            'Exact work review',
            reason,
            expected,
            requestId,
          ]),
        )
      ).rows[0];
    const work = await submittedWork('V4 archived original');
    const accepted = await review(work, 'accepted', null, `v4:accept:${++sequence}`);
    expect(accepted.result_code).toBe('ok');
    const firstSubmission = (
      await admin.query(
        'SELECT id,project_version_id FROM learning_submissions WHERE attempt_id=$1',
        [work.started.attempt_id],
      )
    ).rows[0];
    const bucket = async () =>
      (
        await app.query<{ bucket: string }>(
          'SELECT learning_project_archive_bucket($1,$2) AS bucket',
          [work.learnerPrincipal, work.projectId],
        )
      ).rows[0].bucket;
    expect(await bucket()).toBe('completed');
    expect(
      (
        await app.query('SELECT learning_project_archive_set($1,$2,true) AS state', [
          work.learnerPrincipal,
          work.projectId,
        ])
      ).rows[0].state,
    ).toBe('learning_archive');
    expect(await bucket()).toBe('learning_archive');
    const setRunConditions = async (overrides: Record<string, unknown>) => {
      await admin.query(
        `UPDATE activity_runs SET operational_overrides=$2::jsonb
          WHERE id=(SELECT activity_run_id FROM activity_participations WHERE id=$1)`,
        [work.started.participation_id, JSON.stringify(overrides)],
      );
    };
    const blockedCorrection = async (reason: string) =>
      review(
        work,
        'changes_requested',
        accepted.assessment_result_id,
        `v4:blocked:${++sequence}`,
        reason,
      );
    await setRunConditions({ opensAt: '2090-01-01T00:00:00.000Z' });
    expect((await blockedCorrection('Future opening')).result_code).toBe('invalid_transition');
    await setRunConditions({ closesAt: '2020-01-01T00:00:00.000Z' });
    expect((await blockedCorrection('Closed work')).result_code).toBe('invalid_transition');
    await setRunConditions({ dueAt: '2020-01-01T00:00:00.000Z', latePolicy: 'block_at_due' });
    expect((await blockedCorrection('Past due without unlock')).result_code).toBe(
      'invalid_transition',
    );
    await setRunConditions({});
    const capabilityClient = await admin.connect();
    try {
      await capabilityClient.query('BEGIN');
      await capabilityClient.query(
        `UPDATE module_learning_capabilities
            SET editable_evidence=false,submit_project_version=false
          WHERE module_key='electronics'`,
      );
      expect(
        (
          await capabilityClient.query(
            "SELECT * FROM learning_attempt_review_v2($1,$2,$3,$4,'changes_requested',NULL,'Exact work review','Capability revoked',$5,$6)",
            [
              teacherAccount,
              teacherPrincipal,
              work.classroomId,
              work.started.attempt_id,
              accepted.assessment_result_id,
              `v4:capability:${++sequence}`,
            ],
          )
        ).rows[0].result_code,
      ).toBe('invalid_transition');
    } finally {
      await capabilityClient.query('ROLLBACK');
      capabilityClient.release();
    }
    await setRunConditions({ dueAt: '2020-01-01T00:00:00.000Z', latePolicy: 'block_at_due' });
    expect(await bucket()).toBe('learning_archive');
    expect(
      (
        await admin.query(
          `SELECT (SELECT count(*)::int FROM assessment_results WHERE attempt_id=$1) AS revisions,
                  (SELECT extra_attempts FROM activity_participations WHERE id=$2) AS extra_attempts`,
          [work.started.attempt_id, work.started.participation_id],
        )
      ).rows[0],
    ).toEqual({ revisions: 1, extra_attempts: 0 });
    const unlocked = (
      await app.query(
        `SELECT learning_participation_conditions_save(
          $1,$2,$3,$4,$5,1,0,true,false,'Teacher unlock for correction',$6) AS code`,
        [
          teacherAccount,
          teacherPrincipal,
          work.classroomId,
          work.assignmentId,
          work.seatId,
          `v4:unlock:${++sequence}`,
        ],
      )
    ).rows[0].code;
    expect(unlocked).toBe('ok');
    expect(
      (
        await review(
          work,
          'changes_requested',
          accepted.assessment_result_id,
          `v4:reason:${++sequence}`,
        )
      ).result_code,
    ).toBe('reason_required');
    expect(
      (
        await review(
          work,
          'changes_requested',
          accepted.assessment_result_id,
          `v4:outsider:${++sequence}`,
          'Exact correction',
          crypto.randomUUID(),
        )
      ).result_code,
    ).toBe('forbidden');
    const requestA = `v4:return:${++sequence}`;
    const requestB = `v4:return:${++sequence}`;
    const corrections = await Promise.all([
      review(work, 'changes_requested', accepted.assessment_result_id, requestA, 'Fix the circuit'),
      review(work, 'changes_requested', accepted.assessment_result_id, requestB, 'Fix the circuit'),
    ]);
    expect(corrections.map((item) => item.result_code).sort()).toEqual([
      'ok',
      'result_revision_conflict',
    ]);
    const winner = corrections[0].result_code === 'ok' ? corrections[0] : corrections[1];
    const winnerKey = corrections[0].result_code === 'ok' ? requestA : requestB;
    expect(
      (
        await review(
          work,
          'changes_requested',
          accepted.assessment_result_id,
          winnerKey,
          'Fix the circuit',
        )
      ).assessment_result_id,
    ).toBe(winner.assessment_result_id);
    expect(
      (
        await review(
          work,
          'changes_requested',
          accepted.assessment_result_id,
          winnerKey,
          'Different reason',
        )
      ).result_code,
    ).toBe('request_conflict');
    expect(await bucket()).toBe('active');
    const history = await admin.query(
      `SELECT (SELECT count(*)::int FROM learning_submissions WHERE attempt_id=$1) AS submissions,
              (SELECT project_version_id FROM learning_submissions WHERE id=$2) AS frozen_version,
              (SELECT extra_attempts FROM activity_participations WHERE id=$3) AS extra_attempts,
              (SELECT submitted_at FROM classroom_assignment_work
                WHERE assignment_id=$4 AND seat_id=$5) AS legacy_submitted_at,
              (SELECT accepted_attempt_id FROM gradebook_entries
                WHERE classroom_assignment_id=$4 AND seat_id=$5) AS selected_attempt,
              (SELECT assessment_result_id FROM gradebook_entries
                WHERE classroom_assignment_id=$4 AND seat_id=$5) AS selected_result`,
      [
        work.started.attempt_id,
        firstSubmission.id,
        work.started.participation_id,
        work.assignmentId,
        work.seatId,
      ],
    );
    expect(history.rows[0]).toMatchObject({
      submissions: 1,
      frozen_version: firstSubmission.project_version_id,
      extra_attempts: 1,
      legacy_submitted_at: null,
      selected_attempt: null,
      selected_result: null,
    });
    const gradeEvent = (
      await admin.query(
        `SELECT event_kind,assessment_result_id,reason,snapshot
           FROM grade_change_events
          WHERE gradebook_entry_id=(SELECT id FROM gradebook_entries
            WHERE classroom_assignment_id=$1 AND seat_id=$2)
          ORDER BY created_at DESC,id DESC LIMIT 1`,
        [work.assignmentId, work.seatId],
      )
    ).rows[0];
    expect(gradeEvent).toMatchObject({
      event_kind: 'corrected',
      assessment_result_id: winner.assessment_result_id,
      reason: 'Fix the circuit',
      snapshot: {
        triggerResultRevisionId: winner.assessment_result_id,
        selectedAttemptId: null,
        selectedResultRevisionId: null,
        projectionCleared: true,
      },
    });
    const revisions = (
      await admin.query(
        'SELECT id,revision_number,supersedes_result_id,review_decision FROM assessment_results WHERE attempt_id=$1 ORDER BY revision_number',
        [work.started.attempt_id],
      )
    ).rows;
    expect(revisions).toMatchObject([
      { id: accepted.assessment_result_id, revision_number: 1, review_decision: 'accepted' },
      {
        id: winner.assessment_result_id,
        revision_number: 2,
        supersedes_result_id: accepted.assessment_result_id,
        review_decision: 'changes_requested',
      },
    ]);
    const next = (
      await inTenant((c) =>
        c.query('SELECT * FROM learning_direct_project_attempt_start($1,$2,$3,$4)', [
          work.learnerPrincipal,
          work.seatId,
          work.assignmentId,
          work.projectId,
        ]),
      )
    ).rows[0];
    expect(next).toMatchObject({
      result_code: 'ok',
      attempt_number: 2,
      project_id: work.projectId,
    });
    const reaccepted = await review(
      work,
      'accepted',
      winner.assessment_result_id,
      `v4:reaccept:${++sequence}`,
      'Corrected the official decision',
    );
    expect(reaccepted.result_code).toBe('ok');
    expect(
      (
        await review(
          work,
          'changes_requested',
          reaccepted.assessment_result_id,
          `v4:old-attempt:${++sequence}`,
          'Cannot reopen an older attempt',
        )
      ).result_code,
    ).toBe('invalid_transition');
    expect(
      (
        await admin.query('SELECT extra_attempts FROM activity_participations WHERE id=$1', [
          work.started.participation_id,
        ])
      ).rows[0].extra_attempts,
    ).toBe(1);

    const legacy = await submittedWork('V4 no immutable origin', false);
    const legacyAccepted = await review(legacy, 'accepted', null, `v4:legacy-accept:${++sequence}`);
    expect(legacyAccepted.result_code).toBe('ok');
    expect(
      (
        await review(
          legacy,
          'changes_requested',
          legacyAccepted.assessment_result_id,
          `v4:legacy-return:${++sequence}`,
          'No exact Project origin',
        )
      ).result_code,
    ).toBe('invalid_transition');
    expect(
      (
        await admin.query(
          `SELECT
             (SELECT count(*)::int FROM assessment_results WHERE attempt_id=$1) AS revisions,
             (SELECT id FROM assessment_results WHERE attempt_id=$1) AS result_id,
             (SELECT extra_attempts FROM activity_participations WHERE id=$2) AS extra_attempts`,
          [legacy.started.attempt_id, legacy.started.participation_id],
        )
      ).rows[0],
    ).toEqual({
      revisions: 1,
      result_id: legacyAccepted.assessment_result_id,
      extra_attempts: 0,
    });

    const closed = await submittedWork('V4 closed run');
    await admin.query("UPDATE classroom_student_seats SET status='suspended' WHERE id=$1", [
      closed.seatId,
    ]);
    expect(
      (await review(closed, 'changes_requested', null, `v4:suspended:${++sequence}`, 'Return'))
        .result_code,
    ).toBe('invalid_transition');
    await admin.query("UPDATE classroom_student_seats SET status='active' WHERE id=$1", [
      closed.seatId,
    ]);
    await admin.query(
      `UPDATE activity_runs SET lifecycle_status='closed',closed_at=now()
        WHERE id=(SELECT activity_run_id FROM activity_participations WHERE id=$1)`,
      [closed.started.participation_id],
    );
    expect(
      (await review(closed, 'changes_requested', null, `v4:closed:${++sequence}`, 'Return'))
        .result_code,
    ).toBe('invalid_transition');
    const withdrawn = await submittedWork('V4 withdrawn learner');
    const withdrawnAccepted = await review(
      withdrawn,
      'accepted',
      null,
      `v4:withdrawn-accept:${++sequence}`,
    );
    expect(withdrawnAccepted.result_code).toBe('ok');
    await admin.query(
      `UPDATE activity_participations
          SET status='withdrawn',withdrawn_at=now(),withdrawn_by_principal_id=$2,
              withdrawal_source='teacher_command'
        WHERE id=$1`,
      [withdrawn.started.participation_id, teacherPrincipal],
    );
    expect(
      (
        await review(
          withdrawn,
          'changes_requested',
          withdrawnAccepted.assessment_result_id,
          `v4:withdrawn:${++sequence}`,
          'Return',
        )
      ).result_code,
    ).toBe('invalid_transition');
  }, 90_000);

  it('keeps the pre-E1 four-argument submit contract safe during DB-first rollout', async () => {
    const classroomId = await createClass();
    const seatId = await createSeat(classroomId, 'Rollout learner');
    const versionId = await createActivity('Rollout submission');
    const assignmentId = await assign(classroomId, versionId, 'whole_class');
    const learnerPrincipal = await activateSeat(seatId);
    const projectId = await createProject(learnerPrincipal, 'Rollout project');
    const started = (
      await inTenant((client) =>
        client.query('SELECT * FROM learning_direct_project_attempt_start($1,$2,$3,$4)', [
          learnerPrincipal,
          seatId,
          assignmentId,
          projectId,
        ]),
      )
    ).rows[0];
    expect(started.result_code).toBe('ok');

    await admin.query(
      `UPDATE project_drafts
          SET revision=3,document_json='{"schemaVersion":1,"components":[{"id":"bridge","type":"resistor"}]}'::jsonb
        WHERE project_id=$1`,
      [projectId],
    );
    const stale = (
      await inTenant((client) =>
        client.query('SELECT * FROM learning_direct_project_submission_create($1,$2,$3,$4,$5)', [
          learnerPrincipal,
          seatId,
          assignmentId,
          `rollout:stale:${++sequence}`,
          1,
        ]),
      )
    ).rows[0];
    expect(stale.result_code).toBe('project_revision_conflict');
    expect(
      (
        await admin.query(
          'SELECT count(*)::int AS n FROM learning_submissions WHERE attempt_id=$1',
          [started.attempt_id],
        )
      ).rows[0].n,
    ).toBe(0);

    const bridged = (
      await inTenant((client) =>
        client.query('SELECT * FROM learning_direct_project_submission_create($1,$2,$3,$4)', [
          learnerPrincipal,
          seatId,
          assignmentId,
          `rollout:legacy:${++sequence}`,
        ]),
      )
    ).rows[0];
    expect(bridged).toMatchObject({
      result_code: 'ok',
      attempt_id: started.attempt_id,
      attempt_state: 'submitted',
      project_id: projectId,
      reused: false,
    });
    const evidence = (
      await admin.query(
        `SELECT submission.payload_manifest,version.document_json
           FROM learning_submissions submission
           JOIN project_versions version ON version.id=submission.project_version_id
          WHERE submission.id=$1`,
        [bridged.submission_id],
      )
    ).rows[0];
    expect(evidence.payload_manifest.sourceRevision).toBe(3);
    expect(evidence.document_json).toMatchObject({
      schemaVersion: 1,
      components: [{ id: 'bridge', type: 'resistor' }],
    });
  });

  it('starts once, freezes the exact project, and submits idempotently', async () => {
    const classroomId = await createClass();
    const seatId = await createSeat(classroomId, 'Анна');
    const versionId = await createActivity('Светодиод и резистор');
    const assignmentId = await assign(classroomId, versionId, 'whole_class');
    const learnerPrincipal = await activateSeat(seatId);
    const projectId = await createProject(learnerPrincipal, 'Работа Анны');

    const start = async () =>
      (
        await inTenant((client) =>
          client.query(`SELECT * FROM learning_direct_project_attempt_start($1,$2,$3,$4)`, [
            learnerPrincipal,
            seatId,
            assignmentId,
            projectId,
          ]),
        )
      ).rows[0] as Record<string, unknown>;

    const first = await start();
    const retry = await start();
    expect(first).toMatchObject({ result_code: 'ok', attempt_state: 'in_progress', reused: false });
    expect(retry).toMatchObject({
      result_code: 'ok',
      participation_id: first.participation_id,
      attempt_id: first.attempt_id,
      reused: true,
    });

    const workContext = await inTenant((client) =>
      client.query('SELECT context FROM learning_work_context_for_project($1,$2)', [
        learnerPrincipal,
        projectId,
      ]),
    );
    expect(workContext.rows).toHaveLength(1);
    expect(workContext.rows[0].context).toMatchObject({
      projectId,
      seatId,
      classroomAssignmentId: assignmentId,
      learningActivityVersionId: versionId,
      sourceKind: 'direct',
      participationId: first.participation_id,
      attemptId: first.attempt_id,
    });
    const directRunId = workContext.rows[0].context.activityRunId as string;
    const directProof = async (actor: string, candidateRun = directRunId) =>
      (
        await inTenant((client) =>
          client.query(
            'SELECT learning_direct_modern_project_readable($1,$2,$3,$4,$5) AS readable',
            [actor, seatId, assignmentId, candidateRun, projectId],
          ),
        )
      ).rows[0].readable as boolean;
    expect(await directProof(learnerPrincipal)).toBe(true);
    expect(await directProof(teacherPrincipal)).toBe(false);
    expect(await directProof(learnerPrincipal, '00000000-0000-4000-8000-000000000001')).toBe(false);
    expect(
      (
        await inTenant((client) =>
          client.query('SELECT context FROM learning_work_context_for_project($1,$2)', [
            teacherPrincipal,
            projectId,
          ]),
        )
      ).rows,
    ).toEqual([]);

    const lineage = await admin.query(
      `SELECT attempt.activity_participation_id,attempt.learner_identity_id,
              attempt.state,participation.status,run.source_classroom_assignment_id
         FROM learning_attempts attempt
         JOIN activity_participations participation
           ON participation.id=attempt.activity_participation_id
         JOIN activity_runs run ON run.id=participation.activity_run_id
        WHERE attempt.id=$1`,
      [first.attempt_id],
    );
    expect(lineage.rows[0]).toMatchObject({
      activity_participation_id: first.participation_id,
      state: 'in_progress',
      status: 'active',
      source_classroom_assignment_id: assignmentId,
    });

    const requestId = `vs002:submit:${++sequence}`;
    const submit = async (id: string, revision = 1, actor = learnerPrincipal) =>
      (
        await inTenant((client) =>
          client.query(`SELECT * FROM learning_direct_project_submission_create($1,$2,$3,$4,$5)`, [
            actor,
            seatId,
            assignmentId,
            id,
            revision,
          ]),
        )
      ).rows[0] as Record<string, unknown>;

    expect((await submit(requestId, 0)).result_code).toBe('project_revision_conflict');
    expect(
      (
        await admin.query(
          'SELECT count(*)::int AS n FROM learning_submissions WHERE attempt_id=$1',
          [first.attempt_id],
        )
      ).rows[0].n,
    ).toBe(0);
    const submitted = await submit(requestId);
    await expect(
      admin.query(
        `UPDATE project_drafts SET revision=2,document_json='{"schemaVersion":1,"components":[]}' WHERE project_id=$1`,
        [projectId],
      ),
    ).rejects.toMatchObject({ code: 'P5L02' });
    const submitRetry = await submit(requestId);
    expect((await submit(requestId, 2)).result_code).toBe('request_conflict');
    expect((await submit(requestId, 1, teacherPrincipal)).result_code).toBe('forbidden');
    expect(submitted).toMatchObject({
      result_code: 'ok',
      participation_id: first.participation_id,
      attempt_id: first.attempt_id,
      attempt_state: 'submitted',
      project_id: projectId,
      reused: false,
    });
    expect(submitRetry).toMatchObject({
      result_code: 'ok',
      attempt_id: first.attempt_id,
      submission_id: submitted.submission_id,
      project_version_id: submitted.project_version_id,
      reused: true,
    });

    const frozen = await admin.query(
      `SELECT submission.project_id,submission.project_version_id,
              version.document_json,attempt.state,work.submitted_at
         FROM learning_submissions submission
         JOIN learning_attempts attempt ON attempt.id=submission.attempt_id
         JOIN project_versions version ON version.id=submission.project_version_id
         JOIN classroom_assignment_work work
           ON work.assignment_id=attempt.classroom_assignment_id
          AND work.seat_id=attempt.seat_id
        WHERE submission.id=$1`,
      [submitted.submission_id],
    );
    expect(frozen.rows[0]).toMatchObject({
      project_id: projectId,
      state: 'submitted',
      document_json: { schemaVersion: 1, components: [{ id: 'r1', type: 'resistor' }] },
    });
    expect(frozen.rows[0].submitted_at).not.toBeNull();

    const distinctRetry = await submit(`vs002:submit:${++sequence}`);
    expect(distinctRetry.result_code).toBe('attempt_already_submitted');
    const counts = await admin.query(
      `SELECT
         (SELECT count(*)::int FROM learning_attempts
           WHERE activity_participation_id=$1) AS attempts,
         (SELECT count(*)::int FROM learning_submissions
           WHERE attempt_id=$2) AS submissions`,
      [first.participation_id, first.attempt_id],
    );
    expect(counts.rows[0]).toEqual({ attempts: 1, submissions: 1 });
    await admin.query(`UPDATE classroom_student_seats SET status='suspended' WHERE id=$1`, [
      seatId,
    ]);
    expect((await submit(requestId)).result_code).toBe('forbidden');
    expect(
      (
        await inTenant((client) =>
          client.query('SELECT * FROM learning_direct_project_submission_create($1,$2,$3,$4)', [
            learnerPrincipal,
            seatId,
            assignmentId,
            requestId,
          ]),
        )
      ).rows[0].result_code,
    ).toBe('forbidden');
  });

  it('denies excluded and suspended learners and runtime table CRUD', async () => {
    const classroomId = await createClass();
    const includedSeat = await createSeat(classroomId, 'Борис');
    const excludedSeat = await createSeat(classroomId, 'Вера');
    const versionId = await createActivity('Точная цепь');
    const assignmentId = await assign(classroomId, versionId, 'named_learners', [includedSeat]);
    const excludedPrincipal = await activateSeat(excludedSeat);
    const excludedProject = await createProject(excludedPrincipal, 'Чужая работа');

    const denied = await inTenant((client) =>
      client.query(`SELECT * FROM learning_direct_project_attempt_start($1,$2,$3,$4)`, [
        excludedPrincipal,
        excludedSeat,
        assignmentId,
        excludedProject,
      ]),
    );
    expect(denied.rows[0].result_code).toBe('forbidden');
    expect(
      (
        await admin.query(
          `SELECT count(*)::int AS count FROM learning_attempts
            WHERE classroom_assignment_id=$1 AND seat_id=$2`,
          [assignmentId, excludedSeat],
        )
      ).rows[0].count,
    ).toBe(0);

    const includedPrincipal = await activateSeat(includedSeat);
    const includedProject = await createProject(includedPrincipal, 'Работа Бориса');
    await admin.query(`UPDATE classroom_student_seats SET status='suspended' WHERE id=$1`, [
      includedSeat,
    ]);
    const suspended = await inTenant((client) =>
      client.query(`SELECT * FROM learning_direct_project_attempt_start($1,$2,$3,$4)`, [
        includedPrincipal,
        includedSeat,
        assignmentId,
        includedProject,
      ]),
    );
    expect(suspended.rows[0].result_code).toBe('forbidden');

    await expect(
      inTenant((client) =>
        client.query(
          `INSERT INTO learning_attempts
             (tenant_id,classroom_id,classroom_assignment_id,
              learning_activity_version_id,seat_id,attempt_number)
           VALUES ($1,$2,$3,$4,$5,99)`,
          [owner.tenantId, classroomId, assignmentId, versionId, excludedSeat],
        ),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      inTenant((client) => client.query(`UPDATE learning_submissions SET late_state='late'`)),
    ).rejects.toThrow(/permission denied/);
  });
});
