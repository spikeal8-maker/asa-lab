import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import type pg from 'pg';
import { expect, it } from 'vitest';
import { createEmptyThreeDDocument, createThreeDNode } from '@asa-lab/three-d';
import { applyPlan, planMigrations } from '../../tools/migrate.mjs';
import { createCadLegacyCopy } from '../../apps/api/src/cad-legacy-copies';
import { emptyCadDocument } from '../../apps/api/src/cad-document';
import { seedTeacher } from '../portal/helpers';

it('counts free CAD work and active publications, but never awards a second project for conversion', async () => {
  const db = new PGlite();
  const client = {
    async query(sql: string, params?: unknown[]) {
      if (params?.length) return db.query(sql, params);
      const results = await db.exec(sql);
      return { rows: results.at(-1)?.rows ?? [], command: sql.split(' ')[0] };
    },
    release() {},
  };
  const pool = { ...client, connect: async () => client } as unknown as pg.Pool;
  async function app<T>(fn: () => Promise<T>) {
    await db.exec('SET ROLE asalab_app');
    try {
      return await fn();
    } finally {
      await db.exec('RESET ROLE');
    }
  }
  async function person(label: string) {
    const user = await seedTeacher(pool, label);
    const {
      rows: [identity],
    } = await db.query<{ account_id: string; principal_id: string; workspace_id: string }>(
      'SELECT * FROM auth_account_for_user($1,$2)',
      [user.tenantId, user.teacherId],
    );
    return { ...user, ...identity };
  }
  async function project(tenant: string, owner: string, kind: 'cad' | 'three-d' = 'cad') {
    const id = randomUUID();
    const doc =
      kind === 'cad'
        ? emptyCadDocument('part', 'vassalite')
        : { ...createEmptyThreeDDocument(), nodes: [createThreeDNode('box', 'box-1')] };
    await db.query(
      `INSERT INTO projects(id,tenant_id,module_key,project_scope,title,owner_principal_id,created_at)
      VALUES($1,$2,$3::varchar,'personal','Деталь',$4,CASE WHEN $3::varchar='three-d' THEN now()-interval '45 days' ELSE now() END)`,
      [id, tenant, kind, owner],
    );
    await db.query(
      `INSERT INTO project_drafts(project_id,tenant_id,document_json,revision,updated_by_principal_id)
      VALUES($1,$2,$3,1,$4)`,
      [id, tenant, JSON.stringify(doc), owner],
    );
    return id;
  }
  try {
    const plan = planMigrations('migrations');
    await applyPlan(
      client,
      plan.filter((m) => m.version < '0379'),
    );
    const teacher = await person('cad-class');
    const learner = await person('cad-learner');
    const room = randomUUID(),
      seat = randomUUID();
    await db.query(
      `INSERT INTO classrooms(id,tenant_id,school_id,academic_period_id,title,created_by)
      VALUES($1,$2,$3,$4,'Черчение',$5)`,
      [room, teacher.tenantId, teacher.schoolId, teacher.periodId, teacher.teacherId],
    );
    await db.query(
      `INSERT INTO classroom_memberships(tenant_id,classroom_id,user_id,account_id,member_role)
      VALUES($1,$2,$3,$4,'owner')`,
      [teacher.tenantId, room, teacher.teacherId, teacher.account_id],
    );
    await db.query(
      `INSERT INTO classroom_student_seats(id,tenant_id,classroom_id,display_label,login_handle,normalized_login_handle,safe_mode,status,created_by,account_id)
      VALUES($1,$2,$3,'Ученик','student1','student1',true,'active',$4,$5)`,
      [seat, teacher.tenantId, room, teacher.teacherId, learner.account_id],
    );
    await db.query('SELECT learning_audience_ensure_seat_identity($1)', [seat]);
    const {
      rows: [student],
    } = await db.query<{ principal_id: string }>(
      'SELECT principal_id FROM student_seat_principal($1)',
      [seat],
    );
    const counts = () =>
      app(
        async () =>
          (
            await db.query(
              `SELECT
      classroom_participant_profile($1,$2,$3)->'metrics' profile,
      classroom_participant_summary($1,ARRAY[$2::uuid])->'totalWorks' overall,
      classroom_observation_summary($1,ARRAY[$2::uuid])#>'{totals,works}' observed`,
              [teacher.principal_id, room, seat],
            )
          ).rows[0],
      );
    await project(teacher.tenantId, student.principal_id);
    expect(await counts()).toMatchObject({ profile: { totalWorks: 0 }, overall: 1, observed: 1 });
    await applyPlan(
      client,
      plan.filter((m) => m.version <= '0379'),
    );
    expect(await counts()).toMatchObject({
      profile: { totalWorks: 1, sources: { projects: 1 } },
      overall: 1,
      observed: 1,
    });
    const origin = await project(learner.tenantId, learner.principal_id, 'three-d');
    const before = await counts();
    expect(before).toMatchObject({
      profile: { totalWorks: 2, sources: { projects: 1 } },
      overall: 2,
      observed: 2,
    });
    const result = await app(() =>
      createCadLegacyCopy(pool, learner.tenantId, learner.principal_id, origin, 1),
    );
    if (!('cadProjectId' in result)) throw new Error('No verified CAD copy');
    expect(await counts()).toEqual(before);
    await db.query(
      `UPDATE project_drafts SET revision=2,document_json=jsonb_set(document_json,'{title}','"Новая деталь"') WHERE project_id=$1`,
      [result.cadProjectId],
    );
    expect(await counts()).toMatchObject({
      profile: { totalWorks: 2, sources: { projects: 1, days: 1 } },
      overall: 2,
      observed: 2,
    });
    await db.query('UPDATE project_drafts SET revision=revision+1 WHERE project_id=$1', [origin]);
    expect(await counts()).toMatchObject({ profile: { totalWorks: 3 }, overall: 3, observed: 3 });

    const published = await project(teacher.tenantId, teacher.principal_id);
    await db.query(`UPDATE accounts SET email_verification_state='verified' WHERE id=$1`, [
      teacher.account_id,
    ]);
    await db.query(
      `INSERT INTO project_snapshots(project_id,tenant_id,image,content_type,width,height,source_revision,captured_by_principal_id)
      VALUES($1,$2,decode(repeat('42',64),'hex'),'image/png',100,100,1,$3)`,
      [published, teacher.tenantId, teacher.principal_id],
    );
    const publication = await app(() =>
      db.query(
        `SELECT project_publication_publish($1,$2,'{"title":"Деталь","license":"public-domain"}'::jsonb) result`,
        [teacher.principal_id, published],
      ),
    );
    expect(publication.rows[0]).toHaveProperty('result.publication');
    const token = randomUUID().replaceAll('-', '').repeat(2);
    await db.query(
      `INSERT INTO sessions_v2(principal_id,active_workspace_id,token_hash,expires_at)
      VALUES($1,$2,$3,now()+interval '1 hour')`,
      [teacher.principal_id, teacher.workspace_id, token],
    );
    const progress = () =>
      app(
        async () =>
          (
            await db.query(
              `SELECT personal_progress_summary('account',$1,$2,$3,NULL)#>'{metrics,activePublicWorks,value}' active`,
              [teacher.account_id, teacher.principal_id, token],
            )
          ).rows[0],
      );
    expect(await progress()).toEqual({ active: 1 });
    await db.query(
      "UPDATE project_publication_state SET state='revoked',revoked_at=now() WHERE project_id=$1",
      [published],
    );
    expect(await progress()).toEqual({ active: 0 });
    await expect(
      app(() => db.query('SELECT * FROM classroom_participant_metrics($1)', [room])),
    ).rejects.toMatchObject({ code: '42501' });
  } finally {
    await db.close();
  }
}, 60000);
