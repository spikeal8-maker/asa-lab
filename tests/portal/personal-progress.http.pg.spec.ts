import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi, type MockInstance } from 'vitest';
import type pg from 'pg';
import type { PersonalProgressSummaryV1 } from '@asa-lab/contracts';
import { hashSessionToken } from '../../contexts/identity/dist/index.js';
import { nativeModel } from '../student-progress/personal-rating-fixture';
import { PgProjectRepository } from '../../contexts/projects/infrastructure/pg-project.repository';
import { buildTestApp, WEB_ORIGIN, type NestApp } from './app';
import { seedTeacher, testAdminPool, testAppPool } from './helpers';
import { studentProjectPolicyFixture } from './student-project-policy-fixture';

// app.ts imports the built API. General must build this SHA's API before this
// suite; neither absent PostgreSQL nor a stale dist is a passing HTTP check.
let admin: pg.Pool;
let runtime: pg.Pool;
let app: NestApp | undefined;
let baseUrl: string;
const publishedProjects: string[] = [];
const ACCOUNT_ROUTE = '/api/progress/summary';
const SEAT_ROUTE = '/api/class-join/progress/summary';
const preview = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAGUlEQVR4nGNQCu34TwlmGDVg1IBRA4aLAQDLpv4Q+i0QiwAAAABJRU5ErkJggg==',
  'base64',
);

beforeAll(async () => {
  admin = testAdminPool();
  runtime = testAppPool();
  const role = await runtime.query(
    'SELECT current_user AS name,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user',
  );
  expect(role.rows).toEqual([{ name: 'asalab_app', rolsuper: false, rolbypassrls: false }]);
  app = await buildTestApp(runtime);
  await app.listen(0, '127.0.0.1');
  baseUrl = await app.getUrl();
});

afterAll(async () => {
  try {
    if (admin && publishedProjects.length) {
      await admin.query(
        "UPDATE project_publication_state SET state='revoked',revoked_at=COALESCE(revoked_at,now()) WHERE project_id=ANY($1::uuid[])",
        [publishedProjects],
      );
    }
  } finally {
    try {
      if (app) await app.close();
      else if (runtime) await runtime.end();
    } finally {
      await admin?.end();
    }
  }
});

async function request(path: string, cookies: Record<string, string> = {}) {
  const response = await fetch(baseUrl + path, {
    headers: {
      origin: WEB_ORIGIN,
      cookie: Object.entries(cookies)
        .map(([name, value]) => `${name}=${value}`)
        .join('; '),
      'if-none-match': '*',
    },
  });
  const text = await response.text();
  const body: unknown = JSON.parse(text);
  return { status: response.status, headers: response.headers, body, text };
}

async function post(
  path: string,
  body: unknown,
  cookies: Record<string, string> = {},
  headers: Record<string, string> = {},
) {
  const response = await fetch(baseUrl + path, {
    method: 'POST',
    headers: {
      ...headers,
      origin: WEB_ORIGIN,
      'content-type': 'application/json',
      cookie: Object.entries(cookies)
        .map(([name, value]) => `${name}=${value}`)
        .join('; '),
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return {
    status: response.status,
    headers: response.headers,
    body: JSON.parse(text) as unknown,
    text,
  };
}

function successful(result: Awaited<ReturnType<typeof request>>): PersonalProgressSummaryV1 {
  expect(result.status, result.text).toBe(200);
  expect(result.headers.get('cache-control')).toBe('private, no-store');
  expect(result.body).toBeTypeOf('object');
  const value = result.body as PersonalProgressSummaryV1;
  expect(Object.keys(value).sort()).toEqual(
    ['scope', 'asOf', 'availability', 'metrics', 'coverage', 'personalRating', 'groups'].sort(),
  );
  expect(Number.isFinite(Date.parse(value.asOf ?? ''))).toBe(true);
  expect(value.personalRating).toEqual({ availability: 'not_enabled', value: null });
  const metricNames = [
    'everPublishedWorks',
    'currentLikes',
    'createdCopies',
    'activePublicWorks',
  ] as const;
  expect(Object.keys(value.metrics).sort()).toEqual([...metricNames].sort());
  expect(Object.keys(value.coverage).sort()).toEqual([...metricNames].sort());
  for (const metric of metricNames) {
    expect(Object.keys(value.metrics[metric]).sort()).toEqual(['availability', 'value']);
    expect(value.metrics[metric].availability).toBe('available');
    expect(Number.isSafeInteger(value.metrics[metric].value)).toBe(true);
    expect(value.metrics[metric].value).toBeGreaterThanOrEqual(0);
    expect(Object.keys(value.coverage[metric]).sort()).toEqual(
      ['basis', 'completeness', 'knownSince', 'limitations'].sort(),
    );
    expect(value.coverage[metric].knownSince).toBeNull();
  }
  expect(Object.keys(value.groups).sort()).toEqual(
    ['availability', 'items', 'hasMore', 'nextCursor'].sort(),
  );
  expect(value.groups.items).not.toBeNull();
  for (const group of value.groups.items ?? []) {
    expect(Object.keys(group).sort()).toEqual(['groupId', 'title', 'periodDays', 'own'].sort());
    expect([7, 30, 90]).toContain(group.periodDays);
    expect(Object.keys(group.own).sort()).toEqual(
      (group.own.availability === 'available'
        ? ['availability', 'score', 'rank']
        : ['availability', 'score', 'rank', 'reason']
      ).sort(),
    );
  }
  expect(result.text).not.toMatch(
    /"(?:principalId|tenantId|email|displayName|studentCode|loginHandle|lastActiveAt|grades|factors|sources|avatarUrl|totalMembers|nextGroupId)"\s*:/,
  );
  return value;
}

function values(summary: PersonalProgressSummaryV1) {
  return Object.fromEntries(
    Object.entries(summary.metrics).map(([name, metric]) => [name, metric.value]),
  );
}

async function identity(verified = true) {
  const teacher = await seedTeacher(admin, `progress-http-${randomUUID().slice(0, 8)}`);
  const identityRow = (
    await admin.query<{ account_id: string; principal_id: string; workspace_id: string }>(
      `SELECT link.account_id,link.principal_id,membership.workspace_id
       FROM legacy_user_account_links link
       JOIN workspace_memberships membership ON membership.account_id=link.account_id
       WHERE link.tenant_id=$1 AND link.user_id=$2`,
      [teacher.tenantId, teacher.teacherId],
    )
  ).rows[0]!;
  const accountId = identityRow.account_id;
  const principalId = identityRow.principal_id;
  await admin.query('UPDATE accounts SET email_verification_state=$2 WHERE id=$1', [
    accountId,
    verified ? 'verified' : 'unverified',
  ]);
  const modernToken = randomUUID();
  const legacyToken = randomUUID();
  const modernHash = hashSessionToken(modernToken);
  const legacyHash = hashSessionToken(legacyToken);
  await admin.query(
    "INSERT INTO sessions_v2(principal_id,active_workspace_id,token_hash,expires_at) VALUES($1,$2,$3,now()+interval '1 hour')",
    [principalId, identityRow.workspace_id, modernHash],
  );
  await admin.query(
    "INSERT INTO sessions(tenant_id,user_id,token_hash,expires_at) VALUES($1,$2,$3,now()+interval '1 hour')",
    [teacher.tenantId, teacher.teacherId, legacyHash],
  );
  return {
    teacher,
    accountId,
    principalId,
    modernHash,
    legacyHash,
    modern: { asa_session: modernToken },
    legacy: { asa_session: legacyToken },
  };
}

type Identity = Awaited<ReturnType<typeof identity>>;

async function publishAccount(owner: Identity) {
  const repo = new PgProjectRepository(runtime);
  const actor = { principalId: owner.principalId, userId: owner.teacher.teacherId };
  const created = await repo.createWithDraft({
    tenantId: owner.teacher.tenantId,
    scope: 'personal',
    classroomId: null,
    actor,
    moduleKey: 'electronics',
    title: `PRIVATE_PROGRESS_WORK_${randomUUID()}`,
    idempotencyKey: randomUUID(),
    requestFingerprint: randomUUID().replaceAll('-', '').repeat(2),
    initialDocument: { schemaVersion: 1, components: [], connections: [] },
    initialPreview: null,
  });
  if (created.kind !== 'created') throw new Error('Progress fixture project was not created');
  const projectId = created.project.id;
  publishedProjects.push(projectId);
  expect(
    await repo.saveSnapshot({
      tenantId: owner.teacher.tenantId,
      actor,
      projectId,
      sourceRevision: 1,
      image: { bytes: preview, contentType: 'image/png', width: 16, height: 16 },
    }),
  ).not.toBeNull();
  await runtime.query('SELECT project_publication_publish($1,$2,$3::jsonb)', [
    owner.principalId,
    projectId,
    JSON.stringify({ title: 'Progress HTTP publication', license: 'reserved' }),
  ]);
  return projectId;
}

async function seatIdentity(materialized = true) {
  const owner = await identity();
  const classroomId = randomUUID();
  await admin.query(
    "INSERT INTO classrooms(id,tenant_id,school_id,academic_period_id,title,created_by) VALUES($1,$2,$3,$4,'Progress HTTP class',$5)",
    [
      classroomId,
      owner.teacher.tenantId,
      owner.teacher.schoolId,
      owner.teacher.periodId,
      owner.teacher.teacherId,
    ],
  );
  await admin.query(
    "INSERT INTO classroom_memberships(tenant_id,classroom_id,user_id,account_id,member_role) VALUES($1,$2,$3,$4,'owner')",
    [owner.teacher.tenantId, classroomId, owner.teacher.teacherId, owner.accountId],
  );
  let seatId: string;
  if (materialized) {
    seatId = (
      await admin.query<{ id: string }>(
        "SELECT id FROM classroom_management_add_seat($1,$2,'PRIVATE_PROGRESS_SEAT',$3,true)",
        [owner.accountId, classroomId, randomUUID().slice(0, 8)],
      )
    ).rows[0]!.id;
    await admin.query("UPDATE classroom_student_seats SET status='active' WHERE id=$1", [seatId]);
  } else {
    // Historical missing-owner state is created directly. No existing
    // principal/link is deleted, and no constructor is called to repair it.
    seatId = randomUUID();
    await admin.query(
      `INSERT INTO classroom_student_seats
       (id,tenant_id,classroom_id,display_label,login_handle,normalized_login_handle,status,created_by)
       VALUES($1,$2,$3,'PRIVATE_MISSING_OWNER','missing-owner','missing-owner','active',$4)`,
      [seatId, owner.teacher.tenantId, classroomId, owner.teacher.teacherId],
    );
  }
  const token = randomUUID();
  const hash = hashSessionToken(token);
  await admin.query(
    `INSERT INTO classroom_seat_credentials(seat_id,credential_hash,version,last_request_id,issued_by_account_id)
     VALUES($1,$2,1,$3,$4)`,
    [seatId, hash, randomUUID(), owner.accountId],
  );
  await admin.query(
    "INSERT INTO classroom_student_sessions(seat_id,token_hash,expires_at,credential_version) VALUES($1,$2,now()+interval '1 hour',1)",
    [seatId, hash],
  );
  return { owner, classroomId, seatId, hash, cookies: { asa_student_session: token } };
}

async function measuredRead(path: string, cookies: Record<string, string>, label: string) {
  // pg-pool emits acquire before handing the client to either pool.query or
  // explicit connect callers. Observe this API pool's client SQL during one
  // real HTTP read, including guards/resolvers, without counting a query twice.
  // Call-through spies retain both callback and Promise overloads unchanged.
  const spies = new Map<pg.PoolClient, MockInstance<pg.PoolClient['query']>>();
  const observeClient = (client: pg.PoolClient) => {
    if (!spies.has(client)) spies.set(client, vi.spyOn(client, 'query'));
  };
  runtime.on('acquire', observeClient);
  try {
    const result = await request(path, cookies);
    const statements = [...spies.values()].flatMap((spy) =>
      spy.mock.calls.map(([query]) => {
        const argument: unknown = query;
        return typeof argument === 'string'
          ? argument
          : typeof argument === 'object' && argument !== null && 'text' in argument
            ? String(argument.text)
            : '';
      }),
    );
    const summaryReads = statements.filter((sql) =>
      sql.includes('personal_progress_summary'),
    ).length;
    const accountResolutions = statements.filter((sql) =>
      sql.includes('session_v2_context'),
    ).length;
    const seatResolutions = statements.filter((sql) =>
      sql.includes('classroom_student_session_context'),
    ).length;
    console.info('personal-progress HTTP query observation', {
      label,
      httpRequests: 1,
      sqlRoundtrips: statements.length,
      summaryReads,
      accountResolutions,
      seatResolutions,
    });
    return { result, summaryReads, accountResolutions, seatResolutions };
  } finally {
    runtime.removeListener('acquire', observeClient);
    for (const spy of spies.values()) spy.mockRestore();
  }
}

async function addOwnGroups(owner: Identity, count: number) {
  const items = Array.from({ length: count }, (_, index) => ({
    classroom: randomUUID(),
    seat: randomUUID(),
    title: `Progress group ${index + 1}`,
  }));
  await admin.query(
    `INSERT INTO classrooms(id,tenant_id,school_id,academic_period_id,title,created_by)
     SELECT row.classroom,$1,$2,$3,row.title,$4
     FROM jsonb_to_recordset($5::jsonb) AS row(classroom uuid,title text)`,
    [
      owner.teacher.tenantId,
      owner.teacher.schoolId,
      owner.teacher.periodId,
      owner.teacher.teacherId,
      JSON.stringify(items),
    ],
  );
  await admin.query(
    `INSERT INTO classroom_student_seats
     (id,tenant_id,classroom_id,display_label,login_handle,normalized_login_handle,status,created_by,account_id)
     SELECT row.seat,$1,row.classroom,'PRIVATE_GROUP_LEARNER','owner','owner','active',$2,$3
     FROM jsonb_to_recordset($4::jsonb) AS row(classroom uuid,seat uuid)`,
    [owner.teacher.tenantId, owner.teacher.teacherId, owner.accountId, JSON.stringify(items)],
  );
  const learner = randomUUID();
  await admin.query('INSERT INTO learner_identities(id,tenant_id,school_id) VALUES($1,$2,$3)', [
    learner,
    owner.teacher.tenantId,
    owner.teacher.schoolId,
  ]);
  await admin.query(
    `INSERT INTO learner_identity_links(id,tenant_id,school_id,learner_identity_id,link_kind,seat_id)
     SELECT gen_random_uuid(),$1,$2,$3,'student_seat',row.seat
     FROM jsonb_to_recordset($4::jsonb) AS row(seat uuid)`,
    [owner.teacher.tenantId, owner.teacher.schoolId, learner, JSON.stringify(items)],
  );
  await admin.query(
    `INSERT INTO learner_identity_links(id,tenant_id,school_id,learner_identity_id,link_kind,account_id)
     VALUES($1,$2,$3,$4,'account',$5)`,
    [randomUUID(), owner.teacher.tenantId, owner.teacher.schoolId, learner, owner.accountId],
  );
  return items.map((item) => item.classroom).sort();
}

describe('personal progress genuine HTTP with restricted PostgreSQL', () => {
  it('shows an ordinary Account group only after authorized approval in a class without an audience', async () => {
    const owner = await identity();
    const foreignTeacher = await identity();
    const unique = randomUUID().replaceAll('-', '');
    const registered = await post('/api/auth/register', {
      email: `progress-join-${unique}@isolated.test`,
      username: `progress_${unique.slice(0, 20)}`,
      displayName: 'Обычный участник',
      password: `Progress-${unique}-Password`,
      birthDate: '1990-01-01',
      country: 'RU',
    });
    expect(registered.status, registered.text).toBe(201);
    const sessionCookie = registered.headers
      .getSetCookie()
      .find((value) => value.startsWith('asa_session='));
    const sessionToken = sessionCookie?.match(/^asa_session=([^;]+)/)?.[1];
    if (!sessionToken) throw new Error('Ordinary registration returned no Account session');
    const cookies = { asa_session: decodeURIComponent(sessionToken) };
    const account = (
      await admin.query<{ account_id: string; principal_id: string; workspace_kind: string }>(
        `SELECT principal.account_id,principal.id principal_id,workspace.kind workspace_kind
         FROM sessions_v2 session JOIN principals principal ON principal.id=session.principal_id
         JOIN workspaces workspace ON workspace.id=session.active_workspace_id
         WHERE session.token_hash=$1`,
        [hashSessionToken(cookies.asa_session)],
      )
    ).rows[0]!;
    expect(account.workspace_kind).toBe('personal');
    const classrooms: { id: string; code: string }[] = [];
    for (const title of ['Approved empty group', 'Rejected empty group']) {
      const id = randomUUID();
      await admin.query(
        `INSERT INTO classrooms(id,tenant_id,school_id,academic_period_id,title,created_by)
         VALUES($1,$2,$3,$4,$5,$6)`,
        [
          id,
          owner.teacher.tenantId,
          owner.teacher.schoolId,
          owner.teacher.periodId,
          title,
          owner.teacher.teacherId,
        ],
      );
      await admin.query(
        `INSERT INTO classroom_memberships(tenant_id,classroom_id,user_id,account_id,member_role)
         VALUES($1,$2,$3,$4,'owner')`,
        [owner.teacher.tenantId, id, owner.teacher.teacherId, owner.accountId],
      );
      const rotated = await post(`/api/classrooms/${id}/join-code/rotate`, {}, owner.modern);
      expect(rotated.status, rotated.text).toBe(201);
      const code = (rotated.body as { classroom: { joinCode: string } }).classroom.joinCode;
      expect(code).toBeTypeOf('string');
      expect(code.length).toBeGreaterThan(0);
      classrooms.push({ id, code });
    }
    expect(
      (
        await admin.query(
          'SELECT id FROM learning_audience_definitions WHERE classroom_id=ANY($1::uuid[])',
          [classrooms.map((row) => row.id)],
        )
      ).rows,
    ).toEqual([]);
    expect(successful(await request(ACCOUNT_ROUTE, cookies)).groups.items).toEqual([]);

    const acceptedGroup = classrooms[0]!;
    const pending = await post('/api/class-join/account', { code: acceptedGroup.code }, cookies);
    expect(pending.status, pending.text).toBe(200);
    const pendingBody = pending.body as {
      status: string;
      requestId: string;
      seatId: string | null;
    };
    expect(pendingBody).toMatchObject({ status: 'pending', seatId: null });
    const decisionRoute = `/api/class-join/requests/${acceptedGroup.id}/${pendingBody.requestId}/decision`;
    for (const unauthorized of [cookies, foreignTeacher.modern]) {
      expect((await post(decisionRoute, { decision: 'approved' }, unauthorized)).status).toBe(409);
    }
    expect(successful(await request(ACCOUNT_ROUTE, cookies)).groups.items).toEqual([]);
    expect(
      (
        await admin.query(
          'SELECT status,seat_id FROM classroom_account_join_requests WHERE id=$1',
          [pendingBody.requestId],
        )
      ).rows,
    ).toEqual([{ status: 'pending', seat_id: null }]);
    expect(
      (
        await admin.query('SELECT id FROM classroom_student_seats WHERE account_id=$1', [
          account.account_id,
        ])
      ).rows,
    ).toEqual([]);

    const approved = await post(decisionRoute, { decision: 'approved' }, owner.modern);
    expect(approved.status, approved.text).toBe(201);
    const summary = successful(await request(ACCOUNT_ROUTE, cookies));
    expect(summary.groups.items?.map((row) => row.groupId)).toEqual([acceptedGroup.id]);
    const seat = (
      await admin.query<{ id: string }>(
        "SELECT id FROM classroom_student_seats WHERE classroom_id=$1 AND account_id=$2 AND status='active'",
        [acceptedGroup.id, account.account_id],
      )
    ).rows[0]!;
    expect(
      (await admin.query('SELECT id FROM classroom_participant_principals($1)', [seat.id])).rows,
    ).toContainEqual({ id: account.principal_id });
    expect(
      (
        await admin.query(
          'SELECT id FROM classroom_memberships WHERE classroom_id=$1 AND account_id=$2',
          [acceptedGroup.id, account.account_id],
        )
      ).rows,
    ).toEqual([]);
    expect((await post(decisionRoute, { decision: 'approved' }, owner.modern)).status).toBe(201);
    expect(
      (
        await admin.query(
          "SELECT id FROM audit_events WHERE entity_id=$1 AND action='classroom.join.decided'",
          [pendingBody.requestId],
        )
      ).rows,
    ).toHaveLength(1);

    const rejectedGroup = classrooms[1]!;
    const otherPending = await post(
      '/api/class-join/account',
      { code: rejectedGroup.code },
      cookies,
    );
    expect(otherPending.status, otherPending.text).toBe(200);
    const otherRequest = (otherPending.body as { requestId: string }).requestId;
    const rejectRoute = `/api/class-join/requests/${rejectedGroup.id}/${otherRequest}/decision`;
    expect((await post(rejectRoute, { decision: 'rejected' }, owner.modern)).status).toBe(201);
    expect((await post(rejectRoute, { decision: 'approved' }, owner.modern)).status).toBe(409);
    expect(
      successful(await request(ACCOUNT_ROUTE, cookies)).groups.items?.map((row) => row.groupId),
    ).toEqual([acceptedGroup.id]);
    expect(
      (
        await admin.query(
          'SELECT id FROM classroom_student_seats WHERE classroom_id=$1 AND account_id=$2',
          [rejectedGroup.id, account.account_id],
        )
      ).rows,
    ).toEqual([]);
  }, 30_000);

  it('approves an ordinary Account in native independent teaching without a school row and keeps the summary mapping on replay', async () => {
    const register = async () => {
      const unique = randomUUID().replaceAll('-', '');
      const result = await post('/api/auth/register', {
        email: `independent-progress-${unique}@isolated.test`,
        username: `independent_${unique.slice(0, 18)}`,
        displayName: 'Участник самостоятельного обучения',
        password: `Independent-${unique}-Password`,
        birthDate: '1990-01-01',
        country: 'RU',
      });
      expect(result.status, result.text).toBe(201);
      const token = result.headers
        .getSetCookie()
        .find((value) => value.startsWith('asa_session='))
        ?.match(/^asa_session=([^;]+)/)?.[1];
      if (!token) throw new Error('Native registration returned no Account session');
      const cookies = { asa_session: decodeURIComponent(token) };
      const persisted = (
        await admin.query<{
          account_id: string;
          principal_id: string;
          tenant_id: string;
          workspace_kind: string;
        }>(
          `SELECT principal.account_id,principal.id principal_id,workspace.tenant_id,
             workspace.kind workspace_kind
           FROM sessions_v2 session JOIN principals principal ON principal.id=session.principal_id
           JOIN workspaces workspace ON workspace.id=session.active_workspace_id
           WHERE session.token_hash=$1`,
          [hashSessionToken(cookies.asa_session)],
        )
      ).rows[0]!;
      expect(persisted.workspace_kind).toBe('personal');
      return { ...persisted, cookies };
    };
    const owner = await register();
    const attested = await post('/api/capabilities/educator/self-attest', {}, owner.cookies);
    expect(attested.status, attested.text).toBe(201);
    const created = await post(
      '/api/classrooms',
      { title: 'Native independent group', ageBand: 'mixed', topicKeys: [], safeModeDefault: true },
      owner.cookies,
      { 'idempotency-key': randomUUID() },
    );
    expect(created.status, created.text).toBe(201);
    const classId = (created.body as { classroom: { id: string } }).classroom.id;
    const detail = await request(`/api/classrooms/${classId}`, owner.cookies);
    expect(detail.status, detail.text).toBe(200);
    const classroom = (
      detail.body as {
        classroom: {
          joinCode: string;
          learningContext: { id: string; kind: string; schoolId: string | null };
        };
      }
    ).classroom;
    expect(classroom.learningContext).toMatchObject({
      kind: 'independent_teaching',
      schoolId: null,
    });
    expect(
      (
        await admin.query(
          `SELECT context.id,context.tenant_id,context.kind,school.id AS school_row_id
           FROM classrooms classroom JOIN learning_contexts context
             ON context.id=classroom.school_id AND context.tenant_id=classroom.tenant_id
           LEFT JOIN schools school ON school.id=context.id WHERE classroom.id=$1`,
          [classId],
        )
      ).rows,
    ).toEqual([
      {
        id: classroom.learningContext.id,
        tenant_id: owner.tenant_id,
        kind: 'independent_teaching',
        school_row_id: null,
      },
    ]);
    expect(
      (
        await admin.query('SELECT id FROM learning_audience_definitions WHERE classroom_id=$1', [
          classId,
        ])
      ).rows,
    ).toEqual([]);
    const pupil = await register();
    expect(successful(await request(ACCOUNT_ROUTE, pupil.cookies)).groups.items).toEqual([]);
    const pending = await post(
      '/api/class-join/account',
      { code: classroom.joinCode },
      pupil.cookies,
    );
    expect(pending.status, pending.text).toBe(200);
    expect(pending.body).toMatchObject({ status: 'pending', seatId: null });
    const requestId = (pending.body as { requestId: string }).requestId;
    expect(requestId).toBeTypeOf('string');
    expect(successful(await request(ACCOUNT_ROUTE, pupil.cookies)).groups.items).toEqual([]);
    const route = `/api/class-join/requests/${classId}/${requestId}/decision`;
    const approved = await post(route, { decision: 'approved' }, owner.cookies);
    expect(approved.status, approved.text).toBe(201);
    expect(
      successful(await request(ACCOUNT_ROUTE, pupil.cookies)).groups.items?.map(
        (item) => item.groupId,
      ),
    ).toEqual([classId]);
    const mapping = async () =>
      (
        await admin.query(
          `SELECT seat.id AS seat_id,seat.tenant_id,sl.id AS seat_link_id,al.id AS account_link_id,
             sl.school_id,sl.learner_identity_id
           FROM classroom_student_seats seat
           JOIN learner_identity_links sl ON sl.seat_id=seat.id AND sl.status='active'
           JOIN learner_identity_links al ON al.account_id=seat.account_id AND al.status='active'
             AND al.tenant_id=sl.tenant_id AND al.school_id=sl.school_id
             AND al.learner_identity_id=sl.learner_identity_id
           WHERE seat.classroom_id=$1 AND seat.account_id=$2 AND seat.status='active'`,
          [classId, pupil.account_id],
        )
      ).rows;
    const beforeReplay = await mapping();
    expect(beforeReplay).toHaveLength(1);
    expect(beforeReplay[0]).toMatchObject({
      tenant_id: owner.tenant_id,
      school_id: classroom.learningContext.id,
    });
    expect(
      (
        await admin.query('SELECT id FROM classroom_participant_principals($1)', [
          beforeReplay[0]!.seat_id,
        ])
      ).rows,
    ).toContainEqual({ id: pupil.principal_id });
    expect((await post(route, { decision: 'approved' }, owner.cookies)).status).toBe(201);
    expect(await mapping()).toEqual(beforeReplay);
    expect(
      successful(await request(ACCOUNT_ROUTE, pupil.cookies)).groups.items?.map(
        (item) => item.groupId,
      ),
    ).toEqual([classId]);
    expect(
      (
        await admin.query(
          "SELECT id FROM audit_events WHERE entity_id=$1 AND action='classroom.join.decided'",
          [requestId],
        )
      ).rows,
    ).toHaveLength(1);
    expect(
      (await admin.query('SELECT id FROM schools WHERE id=$1', [classroom.learningContext.id]))
        .rows,
    ).toEqual([]);
  }, 30_000);

  it('serves only the current rating and rejects client adjustments, mixed cookies and missing authority', async () => {
    const actor = await identity(),
      seat = await seatIdentity();
    const url = '/api/progress/rating',
      joined = '/api/class-join/progress/rating';
    const project = await nativeModel(admin, actor.teacher.tenantId, actor.principalId, 24);
    const first = await post(url, {}, actor.modern);
    expect(first.status, first.text).toBe(200);
    expect(first.headers.get('cache-control')).toBe('private, no-store');
    expect(first.body).toMatchObject({
      version: 'v2',
      scope: { kind: 'account', accountId: actor.accountId },
      value: 10,
      history: [{ category: 'projects', delta: 10 }],
    });
    expect(first.text).not.toContain(project);
    expect(first.text).not.toContain(actor.principalId);
    expect((await post(url, {}, actor.legacy)).body).toEqual(first.body);
    expect((await post(url, { delta: 1000 }, actor.modern)).status).toBe(400);
    expect((await post(joined, {}, seat.cookies)).body).toMatchObject({
      scope: { kind: 'seat', seatId: seat.seatId, classroomId: seat.classroomId },
      value: 0,
    });
    expect((await post(url, {}, seat.cookies)).status).toBe(401);
    expect((await post(joined, {}, actor.modern)).status).toBe(401);
    for (const route of [url, joined])
      expect((await post(route, {}, { ...actor.modern, ...seat.cookies })).status).toBe(409);
  });

  it('limits pages to ten changes and refuses stale and foreign cursors', async () => {
    const actor = await identity(),
      url = '/api/progress/rating';
    const models: string[] = [];
    for (let i = 0; i < 10; i++)
      models.push(await nativeModel(admin, actor.teacher.tenantId, actor.principalId, 30 + i));
    const read = () => post(url, {}, actor.modern);
    expect((await read()).body).toMatchObject({ value: 100, nextCursor: null });
    const withdraw = (index: number) =>
      admin.query(
        "UPDATE project_drafts SET revision=revision+1,document_json='{}' WHERE project_id=$1",
        [models[index]],
      );
    await withdraw(0);
    const page = (await read()).body as { history: unknown[]; nextCursor: string; value: number };
    expect(page.value).toBe(90);
    expect(page.history).toHaveLength(10);
    expect(page.nextCursor).toBeTruthy();
    const cursor = { cursor: page.nextCursor };
    expect((await post(url, cursor, actor.legacy)).status).toBe(400);
    expect((await post(url, cursor, actor.modern)).body).toMatchObject({
      value: 90,
      history: [{ delta: 10 }],
      nextCursor: null,
    });
    await withdraw(1);
    expect((await post(url, cursor, actor.modern)).status).toBe(409);
    expect((await read()).body).toMatchObject({ value: 80 });
  });

  it('accepts persisted modern and verified legacy Account sessions, with honest zero/coverage and real query observations', async () => {
    const owner = await identity();
    const measured = await measuredRead(ACCOUNT_ROUTE, owner.modern, 'modern empty Account');
    const modern = successful(measured.result);
    const legacy = successful(await request(ACCOUNT_ROUTE, owner.legacy));
    expect(measured.summaryReads).toBe(1);
    expect(measured.accountResolutions).toBeGreaterThanOrEqual(1);
    expect(measured.seatResolutions).toBe(0);
    expect(modern.scope).toEqual({ kind: 'account', accountId: owner.accountId });
    expect(legacy.scope).toEqual(modern.scope);
    expect(legacy.metrics).toEqual(modern.metrics);
    expect(values(modern)).toEqual({
      everPublishedWorks: 0,
      currentLikes: 0,
      createdCopies: 0,
      activePublicWorks: 0,
    });
    expect(modern.availability).toBe('available');
    expect(modern.groups).toEqual({
      availability: 'available',
      items: [],
      hasMore: false,
      nextCursor: null,
    });
    expect(modern.coverage.everPublishedWorks.completeness).toBe('unknown');
    expect(modern.coverage.createdCopies.limitations).toContain(
      'copies_not_supported_by_all_modules',
    );
  });

  it('returns real own publication totals to both session generations without leaking private records or a foreign author', async () => {
    const owner = await identity();
    const foreign = await identity();
    const projectId = await publishAccount(owner);
    const response = await request(ACCOUNT_ROUTE, owner.modern);
    const summary = successful(response);
    expect(values(summary)).toEqual({
      everPublishedWorks: 1,
      currentLikes: 0,
      createdCopies: 0,
      activePublicWorks: 1,
    });
    expect(successful(await request(ACCOUNT_ROUTE, owner.legacy)).metrics).toEqual(summary.metrics);
    expect(values(successful(await request(ACCOUNT_ROUTE, foreign.modern)))).toEqual({
      everPublishedWorks: 0,
      currentLikes: 0,
      createdCopies: 0,
      activePublicWorks: 0,
    });
    for (const secret of [
      owner.teacher.email,
      owner.principalId,
      projectId,
      'PRIVATE_PROGRESS_WORK_',
    ]) {
      expect(response.text).not.toContain(secret);
    }
  });

  it('keeps a standalone Seat own scope after Account linking and freshly removes revoked Account history proof', async () => {
    const seat = await studentProjectPolicyFixture(admin, runtime);
    publishedProjects.push(seat.projectId);
    await seat.write({ publish: true, download: false, expectedVersion: 0 });
    await seat.publish();
    const cookies = { asa_student_session: seat.token };
    const measured = await measuredRead(SEAT_ROUTE, cookies, 'standalone Seat');
    const standalone = successful(measured.result);
    expect(measured.summaryReads).toBe(1);
    expect(measured.seatResolutions).toBe(1);
    expect(measured.accountResolutions).toBe(0);
    expect(standalone.scope).toEqual({
      kind: 'seat',
      seatId: seat.seatId,
      classroomId: seat.classroomId,
    });
    expect(standalone.groups.items?.map((group) => group.groupId)).toEqual([seat.classroomId]);
    expect(values(standalone)).toEqual({
      everPublishedWorks: 1,
      currentLikes: 0,
      createdCopies: 0,
      activePublicWorks: 1,
    });

    const account = await identity();
    const privateAccountProject = await publishAccount(account);
    const learner = (
      await admin.query<{ learner_identity_id: string; tenant_id: string; school_id: string }>(
        "SELECT learner_identity_id,tenant_id,school_id FROM learner_identity_links WHERE seat_id=$1 AND status='active'",
        [seat.seatId],
      )
    ).rows[0]!;
    await admin.query('UPDATE classroom_student_seats SET account_id=$2 WHERE id=$1', [
      seat.seatId,
      account.accountId,
    ]);
    const linkId = randomUUID();
    await admin.query(
      "INSERT INTO learner_identity_links(id,tenant_id,school_id,learner_identity_id,link_kind,account_id) VALUES($1,$2,$3,$4,'account',$5)",
      [
        linkId,
        learner.tenant_id,
        learner.school_id,
        learner.learner_identity_id,
        account.accountId,
      ],
    );
    const sid = (await admin.query('SELECT id FROM principals WHERE seat_id=$1', [seat.seatId]))
      .rows[0].id;
    await nativeModel(admin, learner.tenant_id, sid, 31);
    await nativeModel(admin, account.teacher.tenantId, account.principalId, 32);
    const personal = () => post('/api/progress/rating', {}, account.modern);
    const seatRating = () => post('/api/class-join/progress/rating', {}, cookies);
    expect((await personal()).body).toMatchObject({ points: { projects: 20 } });
    expect((await seatRating()).body).toMatchObject({ points: { projects: 10 } });
    const linkedAccount = successful(await request(ACCOUNT_ROUTE, account.modern));
    expect(linkedAccount.metrics.everPublishedWorks.value).toBe(2);
    expect(linkedAccount.groups.items?.map((group) => group.groupId)).toEqual([seat.classroomId]);
    const seatResponse = await request(SEAT_ROUTE, cookies);
    expect(successful(seatResponse).metrics).toEqual(standalone.metrics);
    expect(seatResponse.text).not.toContain(account.accountId);
    expect(seatResponse.text).not.toContain(privateAccountProject);
    await admin.query(
      "UPDATE learner_identity_links SET status='inactive',disabled_at=now() WHERE id=$1",
      [linkId],
    );
    expect((await personal()).body).toMatchObject({ points: { projects: 10 } });
    expect((await seatRating()).body).toMatchObject({ points: { projects: 10 } });
    const revoked = successful(await request(ACCOUNT_ROUTE, account.modern));
    expect(revoked.metrics.everPublishedWorks.value).toBe(1);
    expect(revoked.groups.items).toEqual([]);
    expect(successful(await request(SEAT_ROUTE, cookies)).metrics).toEqual(standalone.metrics);
  });

  it('uses the existing early mixed-cookie 409 even with an unverified Account and never falls back between actor routes', async () => {
    const account = await identity(false);
    const seat = await seatIdentity();
    for (const path of [ACCOUNT_ROUTE, SEAT_ROUTE]) {
      const conflict = await request(path, { ...account.modern, ...seat.cookies });
      expect(conflict.status, conflict.text).toBe(409);
      expect(conflict.body).toMatchObject({ error: { code: 'session_conflict' } });
      expect((await request(path)).status).toBe(401);
    }
    expect((await request(SEAT_ROUTE, account.modern)).status).toBe(401);
    expect((await request(ACCOUNT_ROUTE, seat.cookies)).status).toBe(401);
    expect((await request(SEAT_ROUTE, { asa_student_session: randomUUID() })).status).toBe(401);
    expect((await request(ACCOUNT_ROUTE, { asa_session: randomUUID() })).status).toBe(401);
    expect(
      (await request(SEAT_ROUTE, { ...account.modern, asa_student_session: 'fabricated' })).status,
    ).toBe(409);
  });

  it('returns 403 for a valid historical Seat with no owner and never materializes or refreshes an Account', async () => {
    const seat = await seatIdentity(false);
    const counts = async () =>
      (
        await admin.query<{ principals: number; links: number }>(
          `SELECT (SELECT count(*)::int FROM principals WHERE seat_id=$1) principals,
         (SELECT count(*)::int FROM learner_identity_links WHERE seat_id=$1) links`,
          [seat.seatId],
        )
      ).rows[0]!;
    expect(await counts()).toEqual({ principals: 0, links: 0 });
    const measured = await measuredRead(SEAT_ROUTE, seat.cookies, 'valid Seat without owner');
    expect(measured.result.status, measured.result.text).toBe(403);
    expect(measured.result.body).toMatchObject({ error: { code: 'progress_owner_unavailable' } });
    expect(measured.accountResolutions).toBe(0);
    expect(measured.seatResolutions).toBe(1);
    expect(measured.summaryReads).toBe(0);
    expect(
      measured.result.headers
        .getSetCookie()
        .some((cookie) => /^(asa_session|asa_refresh)=/.test(cookie)),
    ).toBe(false);
    expect(await counts()).toEqual({ principals: 0, links: 0 });
  });

  it.each(['expired', 'revoked', 'credential_version', 'idle'] as const)(
    'rejects a %s Seat session over real HTTP',
    async (kind) => {
      const seat = await seatIdentity();
      expect((await request(SEAT_ROUTE, seat.cookies)).status).toBe(200);
      if (kind === 'credential_version') {
        await admin.query(
          'UPDATE classroom_seat_credentials SET version=version+1 WHERE seat_id=$1',
          [seat.seatId],
        );
      } else if (kind === 'expired') {
        await admin.query(
          "UPDATE classroom_student_sessions SET expires_at=now()-interval '1 minute' WHERE token_hash=$1",
          [seat.hash],
        );
      } else if (kind === 'revoked') {
        await admin.query(
          'UPDATE classroom_student_sessions SET revoked_at=now() WHERE token_hash=$1',
          [seat.hash],
        );
      } else {
        await admin.query(
          "UPDATE classroom_student_sessions SET last_seen_at=now()-interval '61 minutes' WHERE token_hash=$1",
          [seat.hash],
        );
      }
      const response = await request(SEAT_ROUTE, seat.cookies);
      expect(response.status, response.text).toBe(401);
      expect(response.body).toMatchObject({ error: { code: 'unauthorized' } });
    },
  );

  it.each(['modern_revoked', 'modern_expired', 'legacy_revoked', 'legacy_link_retired'] as const)(
    'freshly rejects %s Account authority',
    async (kind) => {
      const owner = await identity();
      const cookies = kind.startsWith('modern') ? owner.modern : owner.legacy;
      expect((await request(ACCOUNT_ROUTE, cookies)).status).toBe(200);
      if (kind === 'modern_revoked') {
        await admin.query('UPDATE sessions_v2 SET revoked_at=now() WHERE token_hash=$1', [
          owner.modernHash,
        ]);
      } else if (kind === 'modern_expired') {
        await admin.query(
          "UPDATE sessions_v2 SET expires_at=now()-interval '1 minute' WHERE token_hash=$1",
          [owner.modernHash],
        );
      } else if (kind === 'legacy_revoked') {
        await admin.query('UPDATE sessions SET revoked_at=now() WHERE token_hash=$1', [
          owner.legacyHash,
        ]);
      } else {
        await admin.query(
          "UPDATE legacy_user_account_links SET migration_state='retired' WHERE tenant_id=$1 AND user_id=$2",
          [owner.teacher.tenantId, owner.teacher.teacherId],
        );
      }
      const response = await request(ACCOUNT_ROUTE, cookies);
      expect(response.status, response.text).toBe(401);
      expect(response.body).toMatchObject({ error: { code: 'unauthorized' } });
    },
  );

  it('paginates a real bounded own group set without changing totals and rejects cross-actor cursors or forged ownership queries', async () => {
    const owner = await identity();
    const foreign = await identity();
    await publishAccount(owner);
    const groupIds = await addOwnGroups(owner, 21);
    const first = successful(await request(ACCOUNT_ROUTE, owner.modern));
    expect(first.groups.items?.map((group) => group.groupId)).toEqual(groupIds.slice(0, 20));
    expect(first.groups.hasMore).toBe(true);
    expect(first.groups.nextCursor).toBeTypeOf('string');
    if (!first.groups.nextCursor) throw new Error('Expected a genuine server-issued continuation');
    const path = `${ACCOUNT_ROUTE}?cursor=${encodeURIComponent(first.groups.nextCursor)}`;
    const second = successful(await request(path, owner.modern));
    expect(second.groups.items?.map((group) => group.groupId)).toEqual(groupIds.slice(20));
    expect(second.groups.hasMore).toBe(false);
    expect(second.groups.nextCursor).toBeNull();
    expect(second.metrics).toEqual(first.metrics);
    expect(first.metrics.everPublishedWorks.value).toBe(1);
    const crossActor = await request(path, foreign.modern);
    expect(crossActor.status, crossActor.text).toBe(400);
    expect(crossActor.body).toMatchObject({ error: { code: 'validation_error' } });
    for (const query of [
      `accountId=${foreign.accountId}`,
      `principalId=${foreign.principalId}`,
      `classroomId=${groupIds[0]}`,
      'periodDays=90',
    ]) {
      const forged = await request(`${ACCOUNT_ROUTE}?${query}`, owner.modern);
      expect(forged.status, forged.text).toBe(400);
      expect(forged.body).toMatchObject({ error: { code: 'validation_error' } });
    }
  });
});

describe('SP-04 real HTTP learner-safe group rating and image authorisation', () => {
  const accountRating = (id: string, suffix = 'view=preview&limit=5') =>
    `/api/progress/groups/${id}/rating?${suffix}`;
  const accountAvatars = (id: string) => `/api/progress/groups/${id}/avatars`;
  const seatRating = (id: string) =>
    `/api/class-join/progress/groups/${id}/rating?view=preview&limit=5`;

  async function addPeer(owner: Identity, groupId: string) {
    const loginHandle = randomUUID().replaceAll('-', '').slice(0, 8);
    const result = await admin.query<{ id: string }>(
      `INSERT INTO classroom_student_seats
       (tenant_id,classroom_id,display_label,login_handle,normalized_login_handle,
         safe_mode,status,created_by)
       VALUES($1,$2,'SP04 never visible teacher roster',$3,$3,true,'active',$4)
       RETURNING id`,
      [owner.teacher.tenantId, groupId, loginHandle, owner.teacher.teacherId],
    );
    const seatId = result.rows[0]!.id;
    const learner = await admin.query<{ learner: string }>(
      'SELECT learning_audience_ensure_seat_identity($1) AS learner',
      [seatId],
    );
    expect(learner.rows[0]!.learner).toBeTypeOf('string');
    expect(
      (await admin.query('SELECT principal_id FROM student_seat_principal($1)', [seatId])).rows,
    ).toHaveLength(1);
    return seatId;
  }

  it('denies unauthenticated and foreign Account/Seat reads, preserves own null and true zero', async () => {
    const owner = await identity();
    const foreign = await identity();
    const groupId = (await addOwnGroups(owner, 1))[0]!;
    const valid = await request(accountRating(groupId), owner.modern);
    expect(valid.status, valid.text).toBe(200);
    expect(valid.headers.get('cache-control')).toBe('private, no-store');
    const data = valid.body as {
      groupId: string;
      periodDays: number;
      own: { isSelf: boolean; availability: string; score: number | null; rank: number | null };
      peers: unknown[];
      version: string;
      hasMore: boolean;
      nextCursor: string | null;
    };
    expect(Object.keys(data).sort()).toEqual(
      ['groupId', 'periodDays', 'own', 'peers', 'version', 'asOf', 'hasMore', 'nextCursor'].sort(),
    );
    expect(data).toMatchObject({
      groupId,
      periodDays: 30,
      own: { availability: 'available', isSelf: true },
      peers: [],
      hasMore: false,
      nextCursor: null,
    });
    expect(data.own.rank).toBe(1);
    expect(data.own.score).toBe(0);
    expect(valid.text).not.toMatch(
      /"(?:seatId|avatarId|accountId|principalId|tenantId|studentCode|displayName|displayLabel|loginHandle|lastActiveAt|grades|sources|teacherRoster)"\s*:/,
    );
    expect((await request(accountRating(groupId))).status).toBe(401);
    expect((await request(accountRating(groupId), foreign.modern)).status).toBe(403);
    expect(
      (await request(accountRating(groupId, 'view=preview&limit=40'), owner.modern)).status,
    ).toBe(400);
    expect((await request(accountRating(groupId, 'view=all&limit=10'), owner.modern)).status).toBe(
      400,
    );
    expect(
      (await request(accountRating(groupId, 'principalId=' + foreign.principalId), owner.modern))
        .status,
    ).toBe(400);

    const seat = await seatIdentity();
    const validSeat = await request(seatRating(seat.classroomId), seat.cookies);
    expect(validSeat.status, validSeat.text).toBe(200);
    expect(validSeat.headers.get('cache-control')).toBe('private, no-store');
    expect(validSeat.body).toMatchObject({
      groupId: seat.classroomId,
      own: { availability: 'available', score: 0, rank: 1, isSelf: true },
      peers: [],
      nextCursor: null,
    });
    expect((await request(seatRating(seat.classroomId), owner.modern)).status).toBe(401);
    await admin.query(
      'UPDATE classroom_student_sessions SET revoked_at=now() WHERE token_hash=$1',
      [seat.hash],
    );
    expect((await request(seatRating(seat.classroomId), seat.cookies)).status).toBe(401);
  });

  it('serves only granted PNG through encrypted tickets and invalidates them on revocation or rating OFF', async () => {
    const owner = await identity();
    const groupId = (await addOwnGroups(owner, 1))[0]!;
    const seatId = await addPeer(owner, groupId);
    const image = (
      await admin.query<{ id: string }>(
        `INSERT INTO classroom_custom_avatars(classroom_id,title,data_url,secret,created_by)
       VALUES($1,'SP04 protected test image',$2,true,$3) RETURNING id`,
        [groupId, 'data:image/png;base64,' + preview.toString('base64'), owner.principalId],
      )
    ).rows[0]!.id;
    await admin.query(
      'INSERT INTO classroom_custom_avatar_choices(seat_id,avatar_id) VALUES($1,$2)',
      [seatId, image],
    );
    const initial = await request(accountRating(groupId), owner.modern);
    expect(initial.status, initial.text).toBe(200);
    const first = initial.body as {
      version: string;
      peers: Array<{ avatarTicket: string | null }>;
    };
    expect(first.peers).toHaveLength(1);
    expect(first.peers[0]!.avatarTicket).toBeNull();
    await admin.query(
      'INSERT INTO classroom_custom_avatar_grants(seat_id,avatar_id) VALUES($1,$2)',
      [seatId, image],
    );
    const allowed = await request(accountRating(groupId), owner.modern);
    expect(allowed.status, allowed.text).toBe(200);
    const page = allowed.body as { version: string; peers: Array<{ avatarTicket: string | null }> };
    expect(page.version).not.toBe(first.version);
    const ticket = page.peers[0]!.avatarTicket;
    expect(ticket).toMatch(/^[A-Za-z0-9_-]+$/);
    if (!ticket) throw new Error('No authorised opaque avatar ticket');
    expect(ticket).not.toContain(seatId);
    const payload = { tickets: [ticket] };
    const pixels = await post(accountAvatars(groupId), payload, owner.modern);
    expect(pixels.status, pixels.text).toBe(201);
    expect(pixels.headers.get('cache-control')).toBe('private, no-store');
    expect(pixels.body).toEqual({
      items: [{ ticket, dataUrl: 'data:image/png;base64,' + preview.toString('base64') }],
    });
    expect(pixels.text).not.toContain(seatId);
    const forgery = await post(accountAvatars(groupId), { tickets: ['Zm9yZ2Vk'] }, owner.modern);
    expect(forgery.status).toBe(400);
    const crossSession = await post(accountAvatars(groupId), payload, (await identity()).modern);
    expect(crossSession.status).toBe(400);
    await admin.query(
      'DELETE FROM classroom_custom_avatar_grants WHERE seat_id=$1 AND avatar_id=$2',
      [seatId, image],
    );
    const revoked = await post(accountAvatars(groupId), payload, owner.modern);
    expect(revoked.status, revoked.text).toBe(201);
    expect(revoked.body).toEqual({ items: [] });
    await admin.query(
      'INSERT INTO classroom_custom_avatar_grants(seat_id,avatar_id) VALUES($1,$2)',
      [seatId, image],
    );
    await admin.query(
      `INSERT INTO classroom_participant_settings(classroom_id,period_days,factors,revision)
       VALUES($1,30,$2::jsonb,1)
       ON CONFLICT(classroom_id) DO UPDATE SET factors=EXCLUDED.factors,
         revision=classroom_participant_settings.revision+1`,
      [
        groupId,
        JSON.stringify({ projects: false, logins: false, days: false, time: false, grades: false }),
      ],
    );
    const disabled = await request(accountRating(groupId), owner.modern);
    expect(disabled.status, disabled.text).toBe(200);
    expect(disabled.body).toMatchObject({
      own: {
        availability: 'unavailable',
        score: null,
        rank: null,
        reason: 'rating_disabled',
        isSelf: true,
      },
      peers: [],
    });
    const blockedPixels = await post(accountAvatars(groupId), payload, owner.modern);
    expect(blockedPixels.status, blockedPixels.text).toBe(201);
    expect(blockedPixels.body).toEqual({ items: [] });
    await admin.query('UPDATE sessions_v2 SET revoked_at=now() WHERE token_hash=$1', [
      owner.modernHash,
    ]);
    expect((await post(accountAvatars(groupId), payload, owner.modern)).status).toBe(401);
  });

  it('paginates tied scores without duplicate peers and rejects a stale or cross-session cursor', async () => {
    const owner = await identity();
    const foreign = await identity();
    const groupId = (await addOwnGroups(owner, 1))[0]!;
    for (let index = 0; index < 23; index++) await addPeer(owner, groupId);
    const firstRead = await request(accountRating(groupId, 'view=all'), owner.modern);
    expect(firstRead.status, firstRead.text).toBe(200);
    const first = firstRead.body as {
      version: string;
      peers: Array<{ peerKey: string; score: number | null; rank: number | null }>;
      hasMore: boolean;
      nextCursor: string | null;
    };
    expect(first.peers).toHaveLength(20);
    expect(first.hasMore).toBe(true);
    expect(first.peers.every((peer) => peer.score === 0 && peer.rank === 1)).toBe(true);
    expect(first.nextCursor).toMatch(/^[A-Za-z0-9_-]+$/);
    if (!first.nextCursor) throw new Error('Missing 20-peer page continuation');
    const path = accountRating(groupId, 'view=all&cursor=' + encodeURIComponent(first.nextCursor));
    const secondRead = await request(path, owner.modern);
    expect(secondRead.status, secondRead.text).toBe(200);
    const second = secondRead.body as {
      version: string;
      peers: Array<{ peerKey: string }>;
      hasMore: boolean;
      nextCursor: string | null;
    };
    expect(second.peers).toHaveLength(3);
    expect(second.version).toBe(first.version);
    expect(second.hasMore).toBe(false);
    expect(new Set([...first.peers, ...second.peers].map((peer) => peer.peerKey)).size).toBe(23);
    expect((await request(path, foreign.modern)).status).toBe(400);
    await addPeer(owner, groupId);
    const stale = await request(path, owner.modern);
    expect(stale.status, stale.text).toBe(409);
    expect(stale.body).toMatchObject({ error: { code: 'progress_rating_stale' } });
  });
});
