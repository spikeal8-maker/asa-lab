import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { hashSessionToken } from '../../contexts/identity/domain/session-token';
import {
  createEmptyThreeDDocument,
  createThreeDNode,
} from '../../contexts/three-d/domain/document';
import { seedTeacher } from '../portal/helpers';

export async function nativeModel(db: pg.Pool, tenant: string, principal: string, size: number) {
  const id = randomUUID();
  const node = createThreeDNode('box', randomUUID());
  const doc = {
    ...createEmptyThreeDDocument(),
    nodes: [{ ...node, dimensions: { ...node.dimensions, width: size } }],
  };
  await db.query(
    "INSERT INTO projects(id,tenant_id,project_scope,module_key,title,status,owner_principal_id) VALUES($1,$2,'personal','three-d','Model','active',$3)",
    [id, tenant, principal],
  );
  await db.query(
    "INSERT INTO project_writer_evidence(project_id,writer_operation,writer_lineage_coverage) VALUES($1,'native','v1')",
    [id],
  );
  await db.query(
    'INSERT INTO project_drafts(project_id,tenant_id,revision,document_json,updated_by_principal_id) VALUES($1,$2,2,$3,$4)',
    [id, tenant, JSON.stringify(doc), principal],
  );
  return id;
}
export async function ratingActor(db: pg.Pool) {
  const teacher = await seedTeacher(db, 'rating-' + randomUUID().slice(0, 8));
  const owner = (
    await db.query('SELECT * FROM auth_account_for_user($1,$2)', [
      teacher.tenantId,
      teacher.teacherId,
    ])
  ).rows[0];
  const hash = hashSessionToken(randomUUID());
  await db.query(
    "INSERT INTO sessions_v2(principal_id,active_workspace_id,token_hash,expires_at) VALUES($1,$2,$3,now()+interval '1 hour')",
    [owner.principal_id, owner.workspace_id, hash],
  );
  const args = ['account', owner.account_id, owner.principal_id, hash];
  const model = (size: number) => nativeModel(db, teacher.tenantId, owner.principal_id, size);
  const read = async (
    client: Pick<pg.Pool, 'query'> | pg.PoolClient,
    params = args,
    before: string | null = null,
    head: string | null = null,
  ) =>
    (
      await client.query('SELECT personal_rating_read($1,$2,$3,$4,$5,$6) AS result', [
        ...params,
        before,
        head,
      ])
    ).rows[0].result;
  return { teacher, owner, args, model, read };
}
