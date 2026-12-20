import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { beforeAll, afterAll, it, expect } from 'vitest';
import { seedTeacher, testAdminPool, testAppPool } from '../portal/helpers';

let admin: pg.Pool, app: pg.Pool;
let account: string,
  classroom: string,
  actor: string,
  other: string,
  project: string,
  run: string,
  attempt: string,
  otherAttempt: string;
const policies = {
  attemptPolicy: { maxAttempts: 1 },
  resultSelectionPolicy: { mode: 'latest_accepted' },
  completionPolicy: { mode: 'accepted' },
  latePolicy: { mode: 'allow_mark_late' },
  assessmentPolicy: { mode: 'manual' },
  feedbackReleasePolicy: { mode: 'after_review' },
};
beforeAll(async () => {
  admin = testAdminPool();
  app = testAppPool();
  const teacher = await seedTeacher(admin, 'robotics-private');
  const { tenantId: tenant, teacherId } = teacher;
  const owner = (
    await admin.query(
      'SELECT principal_id,account_id FROM legacy_user_account_links WHERE tenant_id=$1 AND user_id=$2',
      [tenant, teacherId],
    )
  ).rows[0];
  account = owner.account_id;
  classroom = (
    await admin.query(
      "INSERT INTO classrooms(tenant_id,school_id,academic_period_id,title,created_by) VALUES($1,$2,$3,'Роботы',$4) RETURNING id",
      [tenant, teacher.schoolId, teacher.periodId, teacherId],
    )
  ).rows[0].id;
  await admin.query(
    "INSERT INTO classroom_memberships(tenant_id,classroom_id,user_id,account_id,member_role) VALUES($1,$2,$3,$4,'owner')",
    [tenant, classroom, teacherId, account],
  );
  const seat = async (label: string) => {
    const id = (
      await admin.query(
        "INSERT INTO classroom_student_seats(tenant_id,classroom_id,display_label,login_handle,normalized_login_handle,safe_mode,status,created_by) VALUES($1,$2,$3,$4,$4,true,'active',$5) RETURNING id",
        [tenant, classroom, label, randomUUID().slice(0, 20), teacherId],
      )
    ).rows[0].id;
    return (await admin.query('SELECT principal_id FROM student_seat_principal($1)', [id])).rows[0]
      .principal_id as string;
  };
  actor = await seat('Первый');
  other = await seat('Другой');
  const add = async (author: string, module: string) => {
    const id = (
      await admin.query(
        "INSERT INTO projects(tenant_id,project_scope,module_key,title,owner_principal_id) VALUES($1,'personal',$2,'Марсоход',$3) RETURNING id",
        [tenant, module, author],
      )
    ).rows[0].id;
    await admin.query(
      'INSERT INTO project_drafts(project_id,tenant_id,document_json,updated_by_principal_id) VALUES($1,$2,\'{"revision":1}\',$3)',
      [id, tenant, author],
    );
    return id as string;
  };
  project = await add(actor, 'robotics');
  await add(other, 'robotics');
  await add(actor, 'electronics');
  const client = await admin.connect();
  let version: string;
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
    const activity = (
      await client.query(
        "SELECT * FROM learning_activity_create($1,$2,'school','private','essay','Роботы',$3,'graded',10,$4::jsonb,NULL,NULL,NULL,NULL,$5,NULL::jsonb,NULL::jsonb)",
        [
          owner.principal_id,
          tenant,
          'Остановитесь у метки.\nИнструмент ASA Lab · Робототехника',
          JSON.stringify(policies),
          randomUUID(),
        ],
      )
    ).rows[0];
    expect(activity.result_code).toBe('ok');
    const published = (
      await client.query('SELECT * FROM learning_activity_publish($1,$2,$3,1,$4)', [
        owner.principal_id,
        tenant,
        activity.activity_id,
        randomUUID(),
      ])
    ).rows[0];
    expect(published.result_code).toBe('ok');
    version = published.activity_version_id;
    await client.query('COMMIT');
  } finally {
    client.release();
  }
  const issued = (
    await app.query(
      "SELECT * FROM learning_direct_assignment_create($1,$2,$3,$4,NULL,'whole_class','{}'::uuid[],$5)",
      [owner.principal_id, tenant, classroom, version, randomUUID()],
    )
  ).rows[0];
  expect(issued.result_code).toBe('ok');
  run = issued.activity_run_id;
  const start = async (who: string) => {
    const attempt = (
      await app.query('SELECT learning_essay_attempt_start($1,$2,$3) AS response', [
        who,
        run,
        randomUUID(),
      ])
    ).rows[0].response;
    expect(attempt.resultCode).toBe('ok');
    return attempt.attempt.id as string;
  };
  attempt = await start(actor);
  otherAttempt = await start(other);
});
afterAll(async () => {
  await Promise.all([app.end(), admin.end()]);
});
const source = async (viewer = actor, rev = 1) =>
  (
    await app.query('SELECT * FROM learning_robotics_source($1,$2,$3,$4,$5)', [
      viewer,
      run,
      attempt,
      project,
      rev,
    ])
  ).rows;
function artifact(revision: number) {
  return {
    schemaVersion: 7,
    status: 'simulation',
    viewerFamily: 'robotics',
    capabilities: { readOnly: true, interactive: true, download: false },
    provenance: { publicationId: project, revisionNumber: revision },
    robotVersion: 3,
    world: {},
    circuit: {},
  };
}
const attach = async (hash: Buffer, revision = 1, payload = artifact(revision)) =>
  (
    await app.query('SELECT * FROM learning_robotics_attach($1,$2,$3,$4,$5,$6,$7::jsonb)', [
      actor,
      run,
      attempt,
      project,
      revision,
      hash,
      JSON.stringify(payload),
    ])
  ).rows;
const review = async (id: string, who = account, room = classroom, submission = attempt) =>
  (
    await app.query('SELECT * FROM learning_robotics_review($1,$2,$3,$4)', [
      who,
      room,
      submission,
      id,
    ])
  ).rows;

it('excludes unrelated projects, attempts, stale revisions and oversized presentations', async () => {
  const projects = (
    await app.query('SELECT * FROM learning_robotics_projects($1,$2,$3)', [actor, run, attempt])
  ).rows;
  expect(projects.map((item) => item.project_id)).toEqual([project]);
  expect(await source(other)).toEqual([]);
  expect(await source(actor, 2)).toEqual([]);
  expect(await attach(Buffer.alloc(32))).toEqual([]);
  const hash = (await source())[0].source_hash;
  expect(await attach(hash, 1, artifact(2))).toEqual([]);
  expect(
    await attach(hash, 1, { ...artifact(1), world: { invalid: 'x'.repeat(8388608) } }),
  ).toEqual([]);
  await expect(app.query('SELECT * FROM learning_robotics_snapshots')).rejects.toMatchObject({
    code: '42501',
  });
});
it('binds a server snapshot to the exact submitted answer and never grades or publishes it', async () => {
  const hash = (await source())[0].source_hash;
  const [first, repeat] = await Promise.all([attach(hash), attach(hash)]);
  expect(first).toHaveLength(1);
  expect(repeat).toEqual(first);
  const id = first[0].snapshot_id;
  expect(await review(id)).toEqual([]);
  const text = 'Робот прошёл до метки.\n[Робот ASA Lab · ' + id + ']';
  async function save(who: string, target: string, revision: number, body: string) {
    const saved = (
      await app.query('SELECT learning_essay_draft_save($1,$2,$3,$4,$5,$6) AS response', [
        who,
        run,
        target,
        revision,
        body,
        randomUUID(),
      ])
    ).rows[0].response;
    expect(saved.resultCode).toBe('ok');
  }
  const submit = async (who: string, target: string, revision: number) =>
    (
      await app.query('SELECT learning_essay_submission_create($1,$2,$3,$4,$5) AS response', [
        who,
        run,
        target,
        revision,
        randomUUID(),
      ])
    ).rows[0].response;
  const pending = async (who: string) =>
    (await app.query('SELECT * FROM learning_robotics_pending($1,$2,$3)', [who, run, attempt]))
      .rows;

  // The second learner cannot borrow the original receipt. A rejected
  // submission leaves both the attempt and the latest draft editable.
  const invalid = [text, '[Робот ASA Lab · ' + randomUUID() + ']', '[Робот ASA Lab · ошибка]'];
  for (const [revision, body] of invalid.entries()) {
    await save(other, otherAttempt, revision, body);
    await expect(submit(other, otherAttempt, revision + 1)).rejects.toMatchObject({
      code: 'P7R01',
    });
    expect(
      (await admin.query('SELECT state FROM learning_attempts WHERE id=$1', [otherAttempt])).rows[0]
        .state,
    ).toBe('in_progress');
    expect(
      (
        await admin.query('SELECT response_text FROM learning_essay_drafts WHERE attempt_id=$1', [
          otherAttempt,
        ])
      ).rows[0].response_text,
    ).toBe(body);
  }
  await save(other, otherAttempt, invalid.length, 'Письменное объяснение без снимка');
  expect((await submit(other, otherAttempt, invalid.length + 1)).resultCode).toBe('ok');
  expect(await review(id, account, classroom, otherAttempt)).toEqual([]);

  // Tab A has not saved its answer. Tab B attaches three later revisions.
  // Filling the limit must not evict A or prevent a retry of B.
  let secondId: string | undefined;
  for (const revision of [2, 3, 4, 5]) {
    await admin.query(
      "UPDATE project_drafts SET revision=$2,document_json=jsonb_build_object('revision',$2::integer) WHERE project_id=$1",
      [project, revision],
    );
    const seal = (await source(actor, revision))[0].source_hash;
    if (revision === 5) {
      await expect(attach(seal, revision)).rejects.toMatchObject({ code: 'P7R02' });
    } else {
      const snapshot = await attach(seal, revision);
      expect(await attach(seal, revision)).toEqual(snapshot);
      if (revision === 2) secondId = snapshot[0].snapshot_id;
    }
  }
  expect(await pending(other)).toEqual([]);
  const pendingIds = (await pending(actor)).map((row) => row.snapshot_id);
  expect(pendingIds).toHaveLength(4);
  expect(pendingIds).toContain(id);
  await save(actor, attempt, 0, text + '\n[Робот ASA Lab · ' + secondId + ']');
  await expect(submit(actor, attempt, 1)).rejects.toMatchObject({ code: 'P7R01' });
  expect(await pending(actor)).toHaveLength(4);
  await save(actor, attempt, 1, text);
  expect((await submit(actor, attempt, 2)).resultCode).toBe('ok');
  expect(await pending(actor)).toEqual([]);
  expect(
    (await admin.query('SELECT id FROM learning_robotics_snapshots WHERE attempt_id=$1', [attempt]))
      .rows,
  ).toEqual([{ id }]);
  expect(await review(id, randomUUID())).toEqual([]);
  expect(await review(id, account, randomUUID())).toEqual([]);
  expect(await attach(hash)).toEqual([]);
  await admin.query(
    'UPDATE project_drafts SET revision=6,document_json=\'{"revision":2}\' WHERE project_id=$1',
    [project],
  );
  expect((await review(id))[0]).toMatchObject({ revision: 1, review_artifact: artifact(1) });
  expect(
    (await admin.query('SELECT state FROM learning_attempts WHERE id=$1', [attempt])).rows[0].state,
  ).toBe('submitted');
  expect(
    (
      await admin.query('SELECT * FROM classroom_publication_requests WHERE project_id=$1', [
        project,
      ])
    ).rows,
  ).toEqual([]);
});
