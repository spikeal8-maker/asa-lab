import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import { expect, it } from 'vitest';
import { planMigrations } from '../../tools/migrate.mjs';
import { applyIsolatedTestPlan } from '../migration/isolated-postgres-plan';
import { seedTeacher } from '../portal/helpers';
import { LearningMediaBackfillService } from '../../apps/api/src/learning-media-backfill.service.js';
import { mediaRef, resolveMedia, sendMaterial } from '../../apps/api/src/learning-media-objects.js';

const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const policies = {
  attemptPolicy: { maxAttempts: 1 },
  resultSelectionPolicy: { mode: 'latest_accepted' },
  completionPolicy: { mode: 'accepted' },
  latePolicy: { mode: 'allow_until_close' },
  assessmentPolicy: { mode: 'manual' },
  feedbackReleasePolicy: { mode: 'immediate' },
};
function sample(image: boolean) {
  return execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=1280x720:rate=24:duration=2',
      ...(image
        ? ['-frames:v', '1', '-c:v', 'png', '-threads', '1', '-f', 'image2pipe']
        : [
            '-c:v',
            'libx264',
            '-threads',
            '2',
            '-crf',
            '8',
            '-movflags',
            'frag_keyframe+empty_moov',
            '-f',
            'mp4',
          ]),
      'pipe:1',
    ],
    { maxBuffer: 8000000, windowsHide: true },
  );
}

it.runIf(process.env['ASA_TEST_LEGACY_MEDIA'] === '1')(
  'upgrades a populated 0385 school through private MinIO and preserves immutable history',
  async () => {
    const source = new URL(process.env['TEST_DATABASE_URL']!);
    const runtime = new URL(process.env['APP_TEST_DATABASE_URL']!);
    if (
      !source.pathname.endsWith('_test') ||
      runtime.pathname !== source.pathname ||
      runtime.host !== source.host ||
      process.env['GITHUB_ACTIONS'] !== 'true' ||
      process.env['ASA_OBJECT_STORAGE_ENDPOINT'] !== 'http://127.0.0.1:19000' ||
      process.env['ASA_OBJECT_STORAGE_BUCKET'] !== 'learning-files-' + process.env['GITHUB_RUN_ID']
    )
      throw new Error('Isolated Learning runner required');
    const db = 'asa_backfill_' + randomUUID().replaceAll('-', '') + '_test';
    const owner = new pg.Client({ connectionString: source.href });
    await owner.connect();
    let created = false;
    source.pathname = '/' + db;
    runtime.pathname = source.pathname;
    const admin = new pg.Pool({ connectionString: source.href, max: 3 });
    const app = new pg.Pool({ connectionString: runtime.href, max: 2 });
    const upgrade = async (limit: number) => {
      const client = await admin.connect();
      try {
        return await applyIsolatedTestPlan(
          client,
          planMigrations().filter((m) => Number(m.version) <= limit),
        );
      } finally {
        client.release();
      }
    };
    try {
      await owner.query('CREATE DATABASE "' + db + '"');
      created = true;
      await upgrade(385);
      const school = await seedTeacher(admin, 'media-upgrade');
      const tenant = school.tenantId;
      const principal = (
        await admin.query(
          'SELECT principal_id FROM legacy_user_account_links WHERE tenant_id=$1 AND user_id=$2',
          [tenant, school.teacherId],
        )
      ).rows[0].principal_id;
      const activity = (
        await admin.query(
          "SELECT * FROM learning_activity_create($1,$2,'school','private','project','Old lesson','Experiment','completion',NULL,$3::jsonb,'electronics',NULL,NULL,NULL,$4)",
          [principal, tenant, JSON.stringify(policies), randomUUID()],
        )
      ).rows[0].activity_id;
      const args = [principal, tenant, activity];
      const image = sample(true),
        video = sample(false);
      const setSample = (revision: number, bytes: Buffer) =>
        admin.query(
          "SELECT * FROM learning_activity_draft_sample_set($1,$2,$3,$4,$5,'image/png')",
          [...args, revision, bytes],
        );
      expect((await setSample(1, image)).rows[0].result_code).toBe('ok');
      expect(
        (
          await admin.query(
            "SELECT * FROM learning_activity_draft_task_file_set($1,$2,$3,2,$4,'lab.mp4','video/mp4')",
            [...args, video],
          )
        ).rows[0].result_code,
      ).toBe('ok');
      const published = (
        await admin.query('SELECT * FROM learning_activity_publish($1,$2,$3,3,$4)', [
          ...args,
          randomUUID(),
        ])
      ).rows[0];
      expect(published.result_code).toBe('ok');
      const version = published.activity_version_id;
      const snapshot = async () =>
        (
          await admin.query(
            'SELECT content_digest,blocks,version_number FROM learning_activity_versions WHERE id=$1',
            [version],
          )
        ).rows;
      const task = (
        await admin.query(
          "INSERT INTO teacher_assignments(tenant_id,owner_principal_id,title,brief,module_key,sample_bytes,sample_content_type,visibility) VALUES($1,$2,'Old task','Experiment','electronics',$3,'image/png','private') RETURNING id",
          [tenant, principal, image],
        )
      ).rows[0].id;
      const diagram = (
        await admin.query(
          "INSERT INTO teacher_assignment_images(tenant_id,assignment_id,bytes,content_type) VALUES($1,$2,$3,'image/png') RETURNING id",
          [tenant, task, image],
        )
      ).rows[0].id;
      const course = (
        await admin.query(
          "SELECT * FROM course_save_v2($1,$2,NULL,'Old practical course',NULL,NULL,'private',NULL,$3)",
          [principal, tenant, randomUUID()],
        )
      ).rows[0].id;
      const section = (
        await admin.query(
          'SELECT id FROM course_sections WHERE course_id=$1 ORDER BY position,id LIMIT 1',
          [course],
        )
      ).rows[0].id;
      await admin.query(
        "SELECT course_lesson_save_v3($1,$2,$3,NULL,'Practical',NULL,$4::jsonb,'assignment',$5,15,NULL)",
        [
          principal,
          course,
          section,
          JSON.stringify([{ id: 'legacy-media', type: 'paragraph', text: 'Exercise' }]),
          task,
        ],
      );
      const courseRelease = (
        await admin.query('SELECT * FROM course_publish($1,$2)', [principal, course])
      ).rows[0];
      expect(courseRelease.result_code).toBe('ok');
      const outline = async () =>
        (
          await admin.query(
            'SELECT draft_revision,updated_at,course_snapshot_build(id) AS snapshot FROM courses WHERE id=$1',
            [course],
          )
        ).rows;
      const oldOutline = await outline();
      const before = await snapshot();
      expect(before).toHaveLength(1);
      expect(await upgrade(386)).toBe(1);
      expect(await upgrade(386)).toBe(0);
      const count = async () =>
        Number((await admin.query('SELECT count(*) FROM learning_media_backfill')).rows[0].count);
      expect(await count()).toBe(7);
      await expect(app.query('SELECT * FROM learning_media_backfill')).rejects.toThrow(
        /permission denied/,
      );
      const claim = async () => (await app.query('SELECT * FROM learning_media_claim()')).rows[0];
      const finish = async (token: string, ref: Buffer | null) =>
        (await app.query('SELECT learning_media_finish($1,$2) AS moved', [token, ref])).rows[0]
          .moved;
      // Lose a lease, then edit the draft while its replacement worker uploads.
      await admin.query(
        "UPDATE learning_media_backfill SET available_at=now()+interval '1 hour' WHERE is_version OR role<>'sample'",
      );
      const old = await claim();
      expect(old.payload.equals(image)).toBe(true);
      expect(await claim()).toBeUndefined();
      await admin.query(
        "UPDATE learning_media_backfill SET available_at=now()-interval '1 second' WHERE lease=$1",
        [old.token],
      );
      const current = await claim();
      expect(current.token).not.toBe(old.token);
      expect(await finish(old.token, mediaRef(tenant, image))).toBe(false);
      await expect(finish(current.token, mediaRef(randomUUID(), image))).rejects.toThrow(
        /Invalid media handoff/,
      );
      const replacement = Buffer.concat([image, Buffer.from('different')]);
      expect((await setSample(3, replacement)).rows[0].result_code).toBe('ok');
      expect(await finish(current.token, mediaRef(tenant, image))).toBe(false);
      const retry = await claim();
      expect(await finish(retry.token, null)).toBe(false);
      expect(await claim()).toBeUndefined();
      const draft = async () =>
        (
          await admin.query(
            "SELECT bytes FROM learning_activity_draft_media WHERE activity_id=$1 AND role='sample'",
            [activity],
          )
        ).rows[0].bytes as Buffer;
      expect((await draft()).equals(replacement)).toBe(true);
      // Restore a valid image with a different identity using an ordinary edit.
      const next = execFileSync('ffmpeg', [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=blue:s=640x480',
        '-frames:v',
        '1',
        '-c:v',
        'png',
        '-threads',
        '1',
        '-f',
        'image2pipe',
        'pipe:1',
      ]);
      expect((await setSample(4, next)).rows[0].result_code).toBe('ok');
      await admin.query(
        "UPDATE learning_media_backfill SET available_at=now()-interval '1 second'",
      );
      const worker = new LearningMediaBackfillService(app);
      for (let i = 0; i < 10 && (await worker.processNext()); i++) {
        /* bounded drain */
      }
      expect(await count()).toBe(0);
      expect(await worker.processNext()).toBe(false);
      expect((await resolveMedia(await draft(), hash(next))).bytes.equals(next)).toBe(true);
      expect(await outline()).toEqual(oldOutline);
      const linked = await admin.query(
        'SELECT sample_bytes AS bytes FROM teacher_assignments WHERE id=$1 UNION ALL SELECT bytes FROM teacher_assignment_images WHERE id=$2 UNION ALL SELECT sample_bytes FROM course_version_media WHERE version_id=$3',
        [task, diagram, courseRelease.version_id],
      );
      expect(linked.rows).toHaveLength(3);
      for (const row of linked.rows) {
        expect(row.bytes.length).toBe(74);
        expect((await resolveMedia(row.bytes)).bytes.equals(image)).toBe(true);
      }
      expect(await snapshot()).toEqual(before);
      expect(
        (
          await admin.query('SELECT draft_revision FROM learning_activities WHERE id=$1', [
            activity,
          ])
        ).rows[0].draft_revision,
      ).toBe(5);
      const rows = (
        await admin.query(
          'SELECT * FROM learning_activity_version_media WHERE activity_version_id=$1',
          [version],
        )
      ).rows;
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(row.bytes.length).toBe(58);
        const original = row.role === 'sample' ? image : video;
        expect(row.content_hash).toBe(hash(original));
        expect((await resolveMedia(row.bytes, row.content_hash)).bytes.equals(original)).toBe(true);
        if (row.role === 'sample') {
          expect((await resolveMedia(row.bytes, row.content_hash, 640)).preview).toBe(true);
        } else {
          const reply = {
            removeHeader: () => {},
            type: () => reply,
            send: (info: unknown) => info,
          };
          expect(
            await sendMaterial(
              { query: { rendition: 'info' } } as never,
              reply as never,
              row.bytes,
              row.content_type,
              row.content_hash,
            ),
          ).toMatchObject({ state: 'ready', poster: true, qualities: [360, 480, 720] });
        }
      }
      await expect(
        admin.query(
          "UPDATE learning_activity_version_media SET bytes=$2 WHERE activity_version_id=$1 AND role='sample'",
          [version, image],
        ),
      ).rejects.toThrow(/immutable/);
      await expect(
        admin.query('DELETE FROM learning_activity_version_media WHERE activity_version_id=$1', [
          version,
        ]),
      ).rejects.toThrow(/immutable/);
    } finally {
      await app.end();
      await admin.end();
      if (created) await owner.query('DROP DATABASE "' + db + '"');
      await owner.end();
    }
  },
  180000,
);
