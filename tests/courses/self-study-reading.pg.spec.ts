import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type pg from 'pg';
import { seedTeacher, testAdminPool, testAppPool } from '../portal/helpers';

let admin: pg.Pool;
let app: pg.Pool;
async function user(label: string) {
  const teacher = await seedTeacher(admin, label);
  const row = (
    await admin.query(
      'SELECT principal_id,account_id FROM legacy_user_account_links WHERE tenant_id=$1 AND user_id=$2',
      [teacher.tenantId, teacher.teacherId],
    )
  ).rows[0];
  return {
    principal: row.principal_id as string,
    account: row.account_id as string,
    tenant: teacher.tenantId,
  };
}
type Reader = Awaited<ReturnType<typeof user>>;
let author: Reader, reader: Reader, other: Reader;
const lesson = randomUUID(),
  practice = randomUUID(),
  hidden = randomUUID();
const pdf = Buffer.from('%PDF-1.4\nreader test');
let manual: string, fileHash: string;
beforeAll(async () => {
  admin = testAdminPool();
  app = testAppPool();
  author = await user('study-author');
  reader = await user('study-reader');
  other = await user('study-other');
  const client = await admin.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.tenant_id',$1,true)", [author.tenant]);
    const activity = (
      await client.query(
        "SELECT * FROM learning_activity_create($1,$2,'school','private','manual','Руководство',NULL,'ungraded',NULL,$3::jsonb,NULL,NULL,NULL,NULL,$4)",
        [
          author.principal,
          author.tenant,
          JSON.stringify({
            attemptPolicy: null,
            resultSelectionPolicy: null,
            completionPolicy: null,
            latePolicy: null,
            assessmentPolicy: null,
            feedbackReleasePolicy: null,
          }),
          randomUUID(),
        ],
      )
    ).rows[0];
    expect(activity.result_code).toBe('ok');
    const file = (
      await client.query('SELECT * FROM learning_activity_draft_task_file_set($1,$2,$3,1,$4,$5)', [
        author.principal,
        author.tenant,
        activity.activity_id,
        pdf,
        'guide.pdf',
      ])
    ).rows[0];
    expect(file.result_code).toBe('ok');
    fileHash = file.content_hash;
    const result = (
      await client.query('SELECT * FROM learning_activity_publish($1,$2,$3,2,$4)', [
        author.principal,
        author.tenant,
        activity.activity_id,
        randomUUID(),
      ])
    ).rows[0];
    expect(result.result_code).toBe('ok');
    manual = result.activity_version_id;
    await client.query('COMMIT');
  } finally {
    client.release();
  }
});
afterAll(async () => {
  await Promise.all([app.end(), admin.end()]);
});

async function fixture(hideManual = false, pinnedManual = manual) {
  const course = (
    await admin.query(
      "INSERT INTO courses(tenant_id,owner_principal_id,title,visibility) VALUES($1,$2,'Чтение','public') RETURNING id",
      [author.tenant, author.principal],
    )
  ).rows[0].id as string;
  const publish = async (number: number) => {
    const outline = {
      sections: [
        {
          title: 'Введение',
          lessons: [
            {
              sourceLessonId: lesson,
              title: 'Обзор',
              kind: 'material',
              content: 'secret',
              blocks: [
                { type: 'paragraph', text: 'secret', hidden: true },
                { type: 'paragraph', text: 'Введение' },
                {
                  id: 'manual',
                  type: 'manual-material',
                  learningActivityVersionId: pinnedManual,
                  hidden: hideManual,
                },
              ],
            },
            {
              sourceLessonId: practice,
              title: 'Задача',
              kind: 'assignment',
              assignment: { answerKey: 'secret' },
            },
            {
              sourceLessonId: hidden,
              title: 'secret',
              kind: 'material',
              content: 'secret',
              hidden: true,
            },
          ],
        },
      ],
    };
    return (
      await admin.query(
        `INSERT INTO course_versions(tenant_id,course_id,version_number,title,outline,content_hash,published_by_principal_id)
       VALUES($1,$2,$3,'Курс',$4::jsonb,md5(($4::jsonb)::text),$5) RETURNING id`,
        [author.tenant, course, number, JSON.stringify(outline), author.principal],
      )
    ).rows[0].id as string;
  };
  const version = await publish(1);
  const save = async (
    id: string | null = null,
    read = false,
    as = reader,
    target = version,
    from: string | null = null,
  ) =>
    (
      await app.query('SELECT * FROM knowledge_save($1,$2,$3,$4,$5,$6,$7)', [
        as.principal,
        as.account,
        course,
        target,
        id,
        read,
        from,
      ])
    ).rows;
  const view = async (actor = reader) =>
    (await app.query('SELECT * FROM knowledge_course($1,$2)', [course, actor.principal])).rows;
  const list = async (actor = reader) =>
    (
      await app.query('SELECT * FROM knowledge_list($1,$2) WHERE course_id=$3', [
        actor.principal,
        actor.account,
        course,
      ])
    ).rows;
  const media = async (target = version, hash = fileHash) =>
    (
      await app.query("SELECT * FROM knowledge_media($1,$2,$3,$4,'task-file',$5)", [
        course,
        reader.principal,
        target,
        manual,
        hash,
      ])
    ).rows;
  return { course, version, publish, save, view, list, media };
}
it('allows exactly one personal bookmark, never an assignment acknowledgement or another reader’s progress', async () => {
  const { save, view, list } = await fixture();
  expect((await view(author))[0]).toMatchObject({ enrolled: false, read_lesson_ids: [] });
  expect(await save(null, false, author)).toEqual([]);
  expect(await save(null, false, { ...reader, account: other.account })).toEqual([]);
  expect(await save(lesson, true)).toEqual([]);
  await Promise.all([save(), save()]);
  expect(await list()).toHaveLength(1);
  expect(await save(practice, true)).toEqual([]);
  expect(await save(hidden)).toEqual([]);
  expect(await save(randomUUID())).toEqual([]);
  await Promise.all([save(lesson, true), save(lesson, true)]);
  await save(practice);
  expect(await save()).toEqual([{ last_lesson_id: practice, read_lesson_ids: [lesson] }]);
  expect((await list())[0]).toMatchObject({
    last_title: 'Задача',
    read_count: 1,
    material_count: 1,
  });
  expect(await list(other)).toEqual([]);
  expect((await view(other))[0]).toMatchObject({ enrolled: false, read_lesson_ids: [] });
  await expect(app.query('SELECT * FROM knowledge_readings')).rejects.toMatchObject({
    code: '42501',
  });
});
it('pins the advertised edition and only switches after explicit consent, retaining the prior reading', async () => {
  const { version, publish, save, view, list, course, media } = await fixture();
  await save();
  await save(lesson, true);
  const latest = await publish(2);
  expect((await view())[0]).toMatchObject({
    version_id: version,
    latest_id: latest,
    read_lesson_ids: [lesson],
  });
  expect(await save(null, false, reader, latest)).toEqual([]);
  expect(await save(null, false, other, version)).toEqual([]);
  expect(await save(null, false, reader, latest, version)).toHaveLength(1);
  expect(await save(null, false, reader, latest, version)).toHaveLength(1);
  expect(await save(lesson, true)).toEqual([]);
  expect(await media(version)).toEqual([]);
  expect(await list()).toHaveLength(1);
  expect((await view())[0]).toMatchObject({ version_id: latest, read_lesson_ids: [] });
  expect(
    (
      await admin.query(
        'SELECT read_lesson_ids FROM knowledge_readings WHERE course_id=$1 AND NOT active',
        [course],
      )
    ).rows,
  ).toEqual([{ read_lesson_ids: [lesson] }]);
});
it('serves only attached public bytes and strips hidden blocks, answer keys and flattened legacy content', async () => {
  const { view, media } = await fixture();
  const snapshot = (await view())[0];
  expect(snapshot.pins[0]).toMatchObject({ title: 'Руководство', version_id: manual });
  expect(JSON.stringify(snapshot)).not.toContain('secret');
  expect((await media())[0].media_bytes).toEqual(pdf);
  expect(await media(randomUUID())).toEqual([]);
  expect(await media(undefined, '0'.repeat(64))).toEqual([]);
  const hiddenPin = await fixture(true);
  expect((await hiddenPin.view())[0].pins).toEqual([]);
  expect(await hiddenPin.media()).toEqual([]);
});
it.each(["visibility='private'", 'archived_at=now()'])(
  'immediately revokes a hidden course, bookmark and media after %s',
  async (change) => {
    const { course, view, save, list, media } = await fixture();
    await save();
    await admin.query(`UPDATE courses SET ${change} WHERE id=$1`, [course]);
    expect(await view()).toEqual([]);
    expect(await media()).toEqual([]);
    expect(await list()).toEqual([]);
    expect(await save(lesson, true)).toEqual([]);
  },
);

it('blocks forged acknowledgements of a missing publication without losing other lessons', async () => {
  const { save, view, media } = await fixture(false, 'invalid-historical-pointer');
  expect((await view())[0].pins).toEqual([]);
  expect(await media()).toEqual([]);
  expect(await save()).toHaveLength(1);
  expect(await save(lesson, true)).toEqual([]);
  expect(await save(practice)).toHaveLength(1);
});

it('shows only a published edition to its owner and lets the owner close new enrollments without erasing progress', async () => {
  const { course, version, save, view, list } = await fixture();
  const cards = async (actor: Reader) =>
    (await app.query('SELECT * FROM knowledge_catalogue($1,$2)', [actor.principal, course])).rows;
  const setOpen = async (actor: Reader, open: boolean) =>
    (
      await app.query('SELECT knowledge_publish_access($1,$2,$3) AS ok', [
        actor.principal,
        course,
        open,
      ])
    ).rows[0].ok;
  expect(await cards(author)).toMatchObject([
    { title: 'Курс', is_author: true, enrollment_open: true, item_count: 2 },
  ]);
  expect((await view(author))[0].version_id).toBe(version);
  expect(JSON.stringify(await view(author))).not.toContain('secret');
  expect(await save(null, false, author)).toEqual([]);
  expect(await setOpen(other, false)).toBe(false);
  expect(await save()).toHaveLength(1);
  expect(await setOpen(author, false)).toBe(true);
  expect(await cards(other)).toMatchObject([{ is_author: false, enrollment_open: false }]);
  expect(await view(other)).toHaveLength(1);
  expect(await save(null, false, other)).toEqual([]);
  expect(await save(lesson, true)).toHaveLength(1);
  expect((await list())[0].read_count).toBe(1);
  expect(
    (await app.query('SELECT * FROM knowledge_access($1,$2)', [other.principal, course])).rows,
  ).toEqual([]);
  expect(
    (await app.query('SELECT * FROM knowledge_access($1,$2)', [author.principal, course])).rows,
  ).toEqual([{ enrollment_open: false, published: true }]);
  expect(await setOpen(author, true)).toBe(true);
  expect(await save(null, false, other)).toHaveLength(1);
  for (const level of ['teachers', 'school', 'private']) {
    await app.query('SELECT course_visibility_set($1,$2,$3)', [author.principal, course, level]);
    expect(await cards(author)).toEqual([]);
    expect(await cards(reader)).toEqual([]);
    expect(await view(author)).toEqual([]);
    expect(await save(lesson, true)).toEqual([]);
  }
});

it('withdraws the public listing and attached bytes without erasing a bookmark', async () => {
  const { course, view, save, media, list } = await fixture();
  await save();
  await save(lesson, true);
  const act = async (action: string, revision: number) =>
    (
      await app.query("SELECT knowledge_command($1,$2,$3,$4,'{}'::jsonb) AS result", [
        author.principal,
        action,
        course,
        revision,
      ])
    ).rows[0].result;
  expect(await act('withdraw', 1)).toMatchObject({ revision: 2 });
  expect(await view()).toEqual([]);
  expect(await media()).toEqual([]);
  expect(await list()).toEqual([]);
  expect(await act('publish', 2)).toMatchObject({ revision: 3 });
  expect((await view())[0].read_lesson_ids).toEqual([lesson]);
  expect((await media())[0].media_bytes).toEqual(pdf);
});
