import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createThreeDNode } from '@asa-lab/three-d';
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

function convert(
  app: NestApp,
  cookies: Cookies | { asa_student_session: string },
  sourceId: string,
  sourceRevision: number,
) {
  return inject(app, {
    method: 'POST',
    url: '/api/projects/' + sourceId + '/cad-copy',
    cookies,
    headers: { 'idempotency-key': randomUUID() },
    payload: { sourceRevision },
  });
}

async function mappings(app: NestApp, cookies: Cookies | { asa_student_session: string }) {
  const list = await inject(app, {
    method: 'GET',
    url: '/api/projects/cad/legacy-copies',
    cookies,
  });
  expect(list.statusCode).toBe(200);
  expect(list.headers['cache-control']).toBe('private, no-store');
  return list.json().copies;
}

async function personalIds(app: NestApp, cookies: Cookies, filter = '') {
  const list = await inject(app, {
    method: 'GET',
    url: '/api/projects?scope=personal' + filter,
    cookies,
  });
  expect(list.statusCode).toBe(200);
  return list
    .json()
    .items.map((entry: { id: string }) => entry.id)
    .sort();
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
  it('allows free CAD work with the existing classroom and StudentSeat permissions', async () => {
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
    expect(response.statusCode, response.body).toBe(201);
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
        expect.objectContaining({ moduleKey: 'cad', creatable: true }),
        expect.objectContaining({ moduleKey: 'three-d', creatable: true }),
      ]),
    );
    const work = await create(active, student);
    expect(work.statusCode, work.body).toBe(201);
    const id = work.json().project.id;
    const mine = '/api/projects/' + id + '/preview';
    const own = await inject(active, { method: 'GET', url: mine, cookies: student });
    expect(own.statusCode, own.body).toBe(200);
    expect((await inject(active, { method: 'GET', url: mine, cookies })).statusCode).toBe(404);
    const review =
      roomUrl +
      '/observation/learners/' +
      seat.json().student.id +
      '/projects/' +
      id +
      '/free-preview';
    const visible = await inject(active, { method: 'GET', url: review, cookies });
    expect(visible.statusCode, visible.body).toBe(200);
    expect(visible.json()).toMatchObject({
      projectId: id,
      moduleKey: 'cad',
      document: own.json().document,
    });
    const filtered = await inject(active, {
      method: 'GET',
      url: roomUrl + '/observation/projects?module=three-d',
      cookies,
    });
    expect(filtered.json().items).toContainEqual(expect.objectContaining({ id, moduleKey: 'cad' }));
    expect((await create(disabled, student)).statusCode).toBe(400);
    const original = await create(active, student, 'three-d');
    expect(original.statusCode).toBe(201);
    expect((await convert(active, student, original.json().project.id, 1)).statusCode).toBe(404);
    expect(await mappings(active, student)).toEqual([]);
  });

  it.each(['drawing', 'assembly'])('creates, edits and reopens a hosted %s', async (cadKind) => {
    const cookies = await register();
    const key = randomUUID();
    const createDocument = (kind: string) =>
      inject(active, {
        method: 'POST',
        url: '/api/projects',
        cookies,
        headers: { 'idempotency-key': key },
        payload: {
          scope: 'personal',
          module: 'cad',
          automaticTitle: true,
          cadKind: kind,
          cadEditor: 'kompas',
        },
      });
    const created = await createDocument(cadKind);
    expect(created.statusCode, created.body).toBe(201);
    const { id, title } = created.json().project;
    expect(title).toBe((cadKind === 'drawing' ? 'Чертёж' : 'Сборка') + ' 1');
    expect((await createDocument(cadKind)).statusCode).toBe(200);
    expect((await createDocument('part')).statusCode).toBe(409);
    const original = (await open(active, cookies, id)).json().draft.document;
    expect(original).toMatchObject({ kind: cadKind, metadata: { cadEditor: 'kompas' } });
    const next = structuredClone(original);
    if (cadKind === 'drawing') {
      next.sheets[0].entities.push({
        id: 'line',
        type: 'line',
        style: 'main',
        points: [
          [0, 0],
          [40, 50],
        ],
      });
      next.metadata.cadEditor = 'fusion';
    } else {
      const source = (await create(active, cookies)).json().project.id;
      const part = (await open(active, cookies, source)).json().draft.document;
      next.occurrences.push({
        id: 'occ',
        name: 'Фланец',
        part,
        source: { kind: 'part', documentId: part.documentId, projectId: source, revision: 1 },
        fixed: true,
        visible: true,
        suppressed: false,
        transform: { translation: [0, 10, 20], rotationQuaternion: [0, 0, 0, 1] },
      });
    }
    const saved = await put(active, cookies, id, next, 1);
    expect(saved.statusCode, saved.body).toBe(200);
    const preview = await inject(active, {
      method: 'GET',
      url: '/api/projects/' + id + '/preview',
      cookies,
    });
    expect(preview.json()).toMatchObject({
      document: next,
      revision: 2,
      preview: { cadKind, cadEditor: next.metadata.cadEditor },
    });
    const reopened = (await open(active, cookies, id)).json().draft;
    expect(reopened.document).toEqual(next);
    const changed = { ...reopened.document, title: 'Вторая редакция' };
    expect((await put(active, cookies, id, changed, 2)).statusCode).toBe(200);
    expect((await open(active, cookies, id)).json().draft).toMatchObject({
      document: changed,
      revision: 3,
    });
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

  it('links concurrent conversions once and keeps the old draft and history accessible across rollback', async () => {
    const owner = await register();
    const other = await register();
    const source = (await create(disabled, owner, 'three-d')).json().project.id;
    const old = (await open(disabled, owner, source)).json().draft;
    const shape = { ...createThreeDNode('cylinder', 'fixture'), sides: 93 };
    const document = { ...old.document, nodes: [shape] };
    expect((await put(disabled, owner, source, document, 1)).statusCode).toBe(200);
    const checkpoint = await inject(disabled, {
      method: 'POST',
      url: '/api/projects/' + source + '/checkpoints',
      cookies: owner,
      payload: {},
    });
    expect(checkpoint.statusCode).toBe(201);
    const before = (await open(disabled, owner, source)).json();
    expect(before.draft.revision).toBe(2);
    expect(before.versions).toHaveLength(1);
    expect((await convert(disabled, owner, source, 2)).statusCode).toBe(404);
    expect((await convert(active, other, source, 2)).statusCode).toBe(404);
    expect((await convert(active, owner, source, 1)).statusCode).toBe(409);
    expect(await mappings(active, owner)).toEqual([]);

    const requests = await Promise.all([
      convert(active, owner, source, 2),
      convert(active, owner, source, 2),
    ]);
    expect(requests.map((r) => r.statusCode)).toEqual([201, 201]);
    expect(requests.map((r) => r.json().status).sort()).toEqual(['created', 'verified']);
    const target = requests[0].json().cadProjectId;
    expect(target).not.toBe(source);
    expect(requests[1].json().cadProjectId).toBe(target);
    expect(await mappings(active, other)).toEqual([]);
    expect((await open(active, other, target)).statusCode).toBe(404);
    const link = {
      sourceProjectId: source,
      cadProjectId: target,
      sourceRevision: 2,
      currentRevision: 2,
    };
    const both = [source, target].sort();
    for (const app of [active, disabled]) {
      expect(await mappings(app, owner)).toEqual([link]);
      const current = (await open(app, owner, source)).json();
      expect(current.draft).toEqual(before.draft);
      expect(current.versions).toEqual(before.versions);
      const cad = (await open(app, owner, target)).json();
      expect(cad.project.moduleKey).toBe('cad');
      expect(cad.draft.document.features[0].parameters.objects).toHaveLength(1);
      expect(cad.versions).toHaveLength(1);
      expect(await personalIds(app, owner, '&module=three-d')).toEqual([source]);
      for (const filter of ['', '&module=models']) {
        expect(await personalIds(app, owner, filter)).toEqual(app === active ? [target] : both);
      }
    }
    const changed = { ...document, nodes: [{ ...shape, sides: 12 }] };
    expect((await put(disabled, owner, source, changed, 2)).statusCode).toBe(200);
    expect(await mappings(active, owner)).toEqual([{ ...link, currentRevision: 3 }]);
    expect(await personalIds(active, owner, '&module=models')).toEqual(both);
    const retry = await convert(active, owner, source, 3);
    expect(retry.statusCode).toBe(409);
    expect(retry.json().error.code).toBe('cad_copy_conflict');
    expect((await open(active, owner, target)).json().draft.revision).toBe(1);
    expect((await open(active, owner, source)).json().draft.document).toEqual(changed);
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
