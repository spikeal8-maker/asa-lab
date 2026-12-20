import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CAD_DRAFT_MEDIA_TYPE } from '../../apps/api/src/cad-draft-transport.js';
import { buildTestApp, inject, type NestApp } from './app.js';
import { seedTeacher, testAdminPool, testAppPool } from './helpers.js';

let active: NestApp;
let disabled: NestApp;

beforeAll(async () => {
  try {
    vi.stubEnv('ASA_CAD_ENABLED', '1');
    active = await buildTestApp(testAppPool());
    vi.stubEnv('ASA_CAD_ENABLED', '0');
    disabled = await buildTestApp(testAppPool());
  } finally {
    vi.unstubAllEnvs();
  }
}, 60_000);

afterAll(async () => {
  await Promise.all([active?.close(), disabled?.close()]);
});

async function register() {
  const username = 'cad_' + randomUUID().replaceAll('-', '').slice(0, 18);
  const response = await inject(active, {
    method: 'POST',
    url: '/api/auth/register',
    payload: {
      email: username + '@cad.test',
      username,
      password: 'Safe-' + randomUUID() + '-Test',
      displayName: 'Автор модели',
      birthDate: '1990-01-01',
      country: 'RU',
    },
  });
  expect(response.statusCode, response.body).toBe(201);
  const token = response.cookies.find((item) => item.name === 'asa_session')?.value;
  if (!token) throw Error('Failed to register a personal session');
  return { asa_session: token };
}

type Cookies = Awaited<ReturnType<typeof register>>;

function create(
  app: NestApp,
  cookies: Cookies | { asa_student_session: string },
  module = 'cad',
  key: string = randomUUID(),
) {
  return inject(app, {
    method: 'POST',
    url: '/api/projects',
    cookies,
    headers: { 'idempotency-key': key },
    payload: { scope: 'personal', module, automaticTitle: true },
  });
}

function open(app: NestApp, cookies: Cookies, id: string) {
  return inject(app, { method: 'GET', url: '/api/projects/' + id, cookies });
}

function copy(app: NestApp, cookies: Cookies, id: string) {
  return inject(app, {
    method: 'POST',
    url: '/api/projects/' + id + '/duplicate',
    cookies,
    headers: { 'idempotency-key': randomUUID() },
    payload: { title: 'Копия' },
  });
}

function put(
  app: NestApp,
  cookies: Cookies,
  id: string,
  document: unknown,
  baseRevision: number,
  mutationId: string = randomUUID(),
  media = 'application/json',
) {
  return inject(app, {
    method: 'PUT',
    url: '/api/projects/' + id + '/draft',
    cookies,
    headers: { 'content-type': media },
    payload: JSON.stringify({ document, baseRevision, mutationId }),
  });
}

describe('Personal CAD projects use the existing Project Core under the application role', () => {
  it('keeps CAD creation out of classroom projects and the StudentSeat session', async () => {
    const admin = testAdminPool();
    const teacher = await seedTeacher(admin, 'cad-boundary').finally(() => admin.end());
    const login = await inject(active, {
      method: 'POST',
      url: '/api/auth/login',
      payload: { workspace: teacher.workspace, email: teacher.email, password: teacher.password },
    });
    const session = login.cookies.find((cookie) => cookie.name === 'asa_session')?.value;
    if (!session) throw Error('Teacher did not get a session');
    const cookies = { asa_session: session };
    const classroom = await inject(active, {
      method: 'POST',
      url: '/api/classrooms',
      cookies,
      headers: { 'idempotency-key': randomUUID() },
      payload: { title: 'Тест кабинета' },
    });
    expect(classroom.statusCode, classroom.body).toBe(201);
    const classroomId = classroom.json().classroom.id;
    const response = await inject(active, {
      method: 'POST',
      url: '/api/projects',
      cookies,
      headers: { 'idempotency-key': randomUUID() },
      payload: { scope: 'classroom', classroomId, module: 'cad', automaticTitle: true },
    });
    expect(response.statusCode, response.body).toBe(403);
    const roomUrl = '/api/classrooms/' + classroomId;
    const seat = await inject(active, {
      method: 'POST',
      url: roomUrl + '/seats',
      cookies,
      payload: { displayLabel: 'Ученик CAD', safeMode: true },
    });
    expect(seat.statusCode, seat.body).toBe(201);
    const room = await inject(active, { method: 'GET', url: roomUrl, cookies });
    const join = await inject(active, {
      method: 'POST',
      url: '/api/class-join/studentseat',
      payload: {
        code: room.json().classroom.joinCode,
        studentCode: seat.json().student.studentCode,
      },
    });
    expect(join.statusCode, join.body).toBe(200);
    const learner = join.cookies.find((cookie) => cookie.name === 'asa_student_session')?.value;
    if (!learner) throw Error('Learner did not get a session');
    // The global session guard must reject simultaneous Account and Seat sessions.
    const student = { asa_student_session: learner };
    const ambiguous = await create(active, { ...cookies, ...student });
    expect(ambiguous.statusCode, ambiguous.body).toBe(409);
    expect(ambiguous.json().error.code).toBe('session_conflict');
    const modules = await inject(active, { method: 'GET', url: '/api/modules', cookies: student });
    expect(modules.statusCode, modules.body).toBe(200);
    expect(modules.json().items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ moduleKey: 'cad', creatable: false }),
        expect.objectContaining({ moduleKey: 'three-d', creatable: true }),
      ]),
    );
    expect((await create(active, student)).statusCode).toBe(403);
    expect((await create(active, student, 'three-d')).statusCode).toBe(201);
  });

  it('preserves the original project and reader, lists both types and keeps drafts editable after rollback', async () => {
    const cookies = await register();
    const old = await create(disabled, cookies, 'three-d');
    expect(old.statusCode, old.body).toBe(201);
    const oldId = old.json().project.id;
    const original = (await open(disabled, cookies, oldId)).json().draft;
    expect(original.document.schemaVersion).toBe(1);

    expect((await create(disabled, cookies)).statusCode).toBe(400);
    const key = randomUUID();
    const created = await create(active, cookies, 'cad', key);
    expect(created.statusCode, created.body).toBe(201);
    const id = created.json().project.id;
    const replay = await create(active, cookies, 'cad', key);
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toMatchObject({ project: { id, moduleKey: 'cad' }, created: false });
    const initial = await open(active, cookies, id);
    expect(initial.json()).toMatchObject({
      project: { id, moduleKey: 'cad', scope: 'personal' },
      draft: {
        revision: 1,
        projectId: id,
        document: { kind: 'part', schemaVersion: 4, units: 'mm', features: [] },
      },
    });
    const part = { ...initial.json().draft.document, variables: { width: 80 } };
    const mutation = randomUUID();
    for (let i = 0; i < 2; i++) {
      const saved = await put(active, cookies, id, part, 1, mutation);
      expect(saved.statusCode, saved.body).toBe(200);
      expect(saved.json().draft).toMatchObject({ revision: 2, document: part, projectId: id });
    }
    for (const nextId of [mutation, randomUUID()]) {
      const stale = await put(
        active,
        cookies,
        id,
        { ...part, variables: { width: 50 } },
        1,
        nextId,
      );
      expect(stale.statusCode, stale.body).toBe(409);
      expect(stale.json().error.code).toBe('project_revision_conflict');
    }

    const copied = await copy(active, cookies, id);
    expect(copied.statusCode, copied.body).toBe(201);
    const copiedId = copied.json().project.id;
    expect(copiedId).not.toBe(id);
    expect((await copy(disabled, cookies, id)).statusCode).toBe(403);
    const updated = { ...part, variables: { width: 90 } };
    const resaved = await put(disabled, cookies, id, updated, 2);
    expect(resaved.statusCode, resaved.body).toBe(200);
    expect((await open(active, cookies, id)).json().draft).toMatchObject({
      revision: 3,
      document: updated,
    });
    expect((await open(disabled, cookies, copiedId)).json().draft.document).toEqual(part);
    expect((await put(active, cookies, oldId, part, 1)).statusCode).toBe(400);
    expect((await open(active, cookies, oldId)).json().draft).toEqual(original);

    const seen: string[] = [];
    let cursor = '';
    for (let i = 0; i < 4; i++) {
      const page = await inject(disabled, {
        method: 'GET',
        url: '/api/projects?scope=personal&module=models&limit=1' + cursor,
        cookies,
      });
      expect(page.statusCode, page.body).toBe(200);
      const items = page.json().items;
      if (!items.length) break;
      seen.push(items[0].id);
      if (!page.json().nextCursor) break;
      cursor = '&cursor=' + encodeURIComponent(page.json().nextCursor);
    }
    expect(seen).toEqual([id, copiedId, oldId]);
    const byTitle = await inject(active, {
      method: 'GET',
      url: '/api/projects?scope=personal&module=models&sort=title',
      cookies,
    });
    expect(byTitle.json().items.map((item: { id: string }) => item.id)).toEqual([
      oldId,
      id,
      copiedId,
    ]);
    const onlyOld = await inject(active, {
      method: 'GET',
      url: '/api/projects?scope=personal&module=three-d',
      cookies,
    });
    expect(onlyOld.json().items).toEqual([
      expect.objectContaining({ id: oldId, moduleKey: 'three-d' }),
    ]);
  });

  it('stores a revision-bound snapshot, creates a checkpoint and restores it after rollback', async () => {
    const cookies = await register();
    const id = (await create(active, cookies)).json().project.id;
    const document = (await open(active, cookies, id)).json().draft.document;
    const url = '/api/projects/' + id;
    const checkpoint = await inject(active, {
      method: 'POST',
      url: url + '/checkpoints',
      cookies,
      payload: { label: 'Первая деталь' },
    });
    expect(checkpoint.statusCode, checkpoint.body).toBe(201);
    const saved = await put(active, cookies, id, { ...document, title: 'Вторая деталь' }, 1);
    expect(saved.statusCode, saved.body).toBe(200);
    // The real 32×32 PNG supplied by ASA-CAD spec/integration/m3x/v1/snapshots.json.
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAMElEQVR4nGO48ekXTRHDqAWjFoxaMGrBqAVDwgLLup00RaMWjFowasGoBaMWDAkLAP1raHm6TbBqAAAAAElFTkSuQmCC';
    const snapshot = (sourceRevision: number) =>
      inject(active, {
        method: 'PUT',
        url: url + '/snapshot',
        cookies,
        payload: { imageDataUrl: 'data:image/png;base64,' + png, sourceRevision },
      });
    expect((await snapshot(1)).statusCode).toBe(409);
    expect((await snapshot(2)).statusCode).toBe(200);
    const picture = await inject(disabled, {
      method: 'GET',
      url: url + '/snapshot?rev=2',
      cookies,
    });
    expect(picture.statusCode).toBe(200);
    expect(picture.rawPayload.toString('base64')).toBe(png);
    const restored = await inject(disabled, {
      method: 'POST',
      url: url + '/versions/' + checkpoint.json().version.id + '/restore',
      cookies,
    });
    expect(restored.statusCode, restored.body).toBe(201);
    expect((await open(active, cookies, id)).json().draft).toMatchObject({ revision: 3, document });
  });

  it('rejects foreign writers and data that would replace another or future document', async () => {
    const cookies = await register(),
      other = await register();
    const id = (await create(active, cookies)).json().project.id;
    const initial = (await open(active, cookies, id)).json().draft;
    expect((await inject(active, { method: 'GET', url: '/api/projects/' + id })).statusCode).toBe(
      401,
    );
    expect((await open(active, other, id)).statusCode).toBe(404);
    expect((await put(active, other, id, initial.document, 1)).statusCode).toBe(404);
    for (const patch of [
      { documentId: 'doc_' + randomUUID() },
      { features: [{}] },
      {
        features: [
          {
            id: 'bad-round',
            type: 'fillet',
            name: 'Скругление',
            suppressed: false,
            parameters: { radius: 0 },
            inputReferences: [],
          },
        ],
      },
      { kind: 'drawing' },
      { schemaVersion: 5 },
    ]) {
      expect(
        (await put(active, cookies, id, { ...initial.document, ...patch }, 1)).statusCode,
      ).toBe(400);
    }
    expect((await open(active, cookies, id)).json().draft).toEqual(initial);
  });

  it('accepts a large CAD envelope without relaxing the ordinary draft limit', async () => {
    const cookies = await register();
    const id = (await create(active, cookies)).json().project.id;
    const document = (await open(active, cookies, id)).json().draft.document;
    const large = { ...document, metadata: { comment: 'м'.repeat(540000) } };
    expect((await put(active, cookies, id, large, 1)).statusCode).toBe(413);
    const response = await put(active, cookies, id, large, 1, randomUUID(), CAD_DRAFT_MEDIA_TYPE);
    expect(response.statusCode, response.body.slice(0, 250)).toBe(200);
    expect((await open(disabled, cookies, id)).json().draft.document).toEqual(large);
    const oldId = (await create(active, cookies, 'three-d')).json().project.id;
    const old = (await open(active, cookies, oldId)).json().draft;
    expect(
      (await put(active, cookies, oldId, old.document, 1, randomUUID(), CAD_DRAFT_MEDIA_TYPE))
        .statusCode,
    ).toBe(400);
    expect((await open(active, cookies, oldId)).json().draft).toEqual(old);
  });
});
