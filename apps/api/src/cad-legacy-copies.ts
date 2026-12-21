import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { HttpException } from '@nestjs/common';
import type pg from 'pg';
import { withTenantContext } from '@asa-lab/database';
import { previewDigest } from '@asa-lab/module-sdk';
import { cadModule } from './cad-module.js';
import { convertLegacyModel, UnsupportedLegacyModel } from './cad-legacy-converter.js';

export type CopyMode = 'plan' | 'apply' | 'verify';

export interface Mapping {
  sourceProjectId: string;
  cadProjectId: string;
  sourceRevision: number;
  currentRevision: number;
}

interface Source {
  title: string;
  revision: number;
  document_json: unknown;
  digest: Buffer;
}

interface Existing {
  cad_project_id: string;
  source_revision: number;
  source_digest: Buffer;
  checkpoint: Record<string, unknown>;
  document_json: Record<string, unknown> | null;
  revision: number | null;
}

export class CadCopyError extends HttpException {
  constructor(
    readonly reason: string,
    message: string,
    status: number,
  ) {
    super({ error: { code: reason, message } }, status);
  }
}

function conflict(): never {
  throw new CadCopyError(
    'cad_copy_conflict',
    'Не удалось сверить исходную модель и копию. Обновите список проектов. Обе работы сохранены без изменений.',
    409,
  );
}

async function owner(client: pg.PoolClient, principalId: string) {
  const result = await client.query<{ installed: boolean }>(
    `SELECT set_config('app.cad_legacy_owner',$1,true),
            to_regclass('public.cad_active_legacy_copies') IS NOT NULL AS installed`,
    [principalId],
  );
  return result.rows[0].installed;
}

// A stale source is still accessible. Never hide its newer revision behind
// the earlier CAD copy. Archived, trashed or inaccessible targets have no link.
export async function listCadLegacyCopies(
  pool: pg.Pool | null,
  tenantId: string,
  principalId: string,
) {
  if (!pool) return { copies: [] };
  return withTenantContext(pool, tenantId, async (client) => {
    if (!(await owner(client, principalId))) return { copies: [] };
    const result = await client.query<Mapping>(
      `SELECT source_project_id AS "sourceProjectId", cad_project_id AS "cadProjectId",
              source_revision AS "sourceRevision", current_revision AS "currentRevision"
       FROM public.cad_active_legacy_copies
       WHERE tenant_id=$1 AND owner_principal_id=$2
       ORDER BY source_project_id`,
      [tenantId, principalId],
    );
    return { copies: result.rows };
  });
}

async function readCopy(
  client: pg.PoolClient,
  tenantId: string,
  principalId: string,
  sourceId: string,
) {
  const result = await client.query<Existing>(
    `SELECT m.cad_project_id,m.source_revision,m.source_digest,v.document_json AS checkpoint,
            d.revision,d.document_json
       FROM public.cad_legacy_copies m
       JOIN public.project_versions v ON v.tenant_id=m.tenant_id AND v.project_id=m.cad_project_id
        AND v.id=m.cad_version_id
       LEFT JOIN public.projects p ON p.id=m.cad_project_id AND p.tenant_id=m.tenant_id
        AND p.owner_principal_id=$2 AND p.project_scope='personal' AND p.module_key='cad' AND p.status='active'
       LEFT JOIN public.project_drafts d ON d.project_id=p.id AND d.tenant_id=m.tenant_id
      WHERE m.tenant_id=$1 AND m.owner_principal_id=$2 AND m.source_project_id=$3`,
    [tenantId, principalId, sourceId],
  );
  return result.rows[0];
}

async function insertCopy(
  client: pg.PoolClient,
  tenantId: string,
  principalId: string,
  sourceId: string,
  revision: number,
  destinationId: string,
  converted: ReturnType<typeof convertLegacyModel>,
) {
  // The generic duplicate path only permits the same module. Keep this
  // cross-module path private, carrying the same owner and no public grants.
  const pair = [tenantId, principalId, sourceId, destinationId];
  await client.query(
    `INSERT INTO public.projects(id,tenant_id,project_scope,module_key,title,owner_principal_id,created_by,description,tags)
     SELECT $4,tenant_id,'personal','cad',title,owner_principal_id,created_by,description,tags
     FROM public.projects WHERE tenant_id=$1 AND owner_principal_id=$2 AND id=$3`,
    pair,
  );
  const { descriptor, document } = converted;
  await client.query(
    `INSERT INTO public.project_drafts
       (tenant_id,project_id,updated_by_principal_id,updated_by,document_json,preview_json,preview_digest)
     SELECT tenant_id,id,owner_principal_id,created_by,$4::jsonb,$5::jsonb,$6
     FROM public.projects WHERE tenant_id=$1 AND owner_principal_id=$2 AND id=$3`,
    [
      tenantId,
      principalId,
      destinationId,
      JSON.stringify(document),
      JSON.stringify(descriptor),
      previewDigest(descriptor),
    ],
  );
  await client.query(
    `INSERT INTO public.project_versions
       (tenant_id,project_id,version_no,label,created_by_principal_id,created_by,document_json)
     SELECT tenant_id,project_id,1,'Копия исходной 3D-модели',updated_by_principal_id,updated_by,document_json
     FROM public.project_drafts WHERE tenant_id=$1 AND project_id=$2`,
    [tenantId, destinationId],
  );
  await client.query(
    `INSERT INTO public.project_snapshots
       (tenant_id,project_id,image,content_type,width,height,source_revision,captured_by_principal_id,captured_by)
     SELECT s.tenant_id,$4,s.image,s.content_type,s.width,s.height,1,$2,p.created_by
       FROM public.project_snapshots s JOIN public.projects p ON p.tenant_id=s.tenant_id AND p.id=s.project_id
      WHERE s.tenant_id=$1 AND s.project_id=$3 AND s.source_revision=$5`,
    [...pair, revision],
  );
  await client.query('SELECT public.record_cad_legacy_copy($1,$2,$3,$4)', [
    principalId,
    sourceId,
    revision,
    destinationId,
  ]);
  await client.query(
    `INSERT INTO public.audit_events(tenant_id,actor_user_id,entity_type,entity_id,action,payload_json)
     SELECT tenant_id,created_by,'project',id,'project.created',
       jsonb_build_object('title',title,'moduleKey','cad','scope','personal','actorPrincipalId',owner_principal_id,
                          'sourceProjectId',$3::uuid,'sourceRevision',$5::integer)
     FROM public.projects WHERE tenant_id=$1 AND owner_principal_id=$2 AND id=$4`,
    [...pair, revision],
  );
}

export async function runCadLegacyCopy(
  pool: pg.Pool,
  tenantId: string,
  principalId: string,
  sourceId: string,
  mode: CopyMode,
  expectedRevision?: number,
) {
  return withTenantContext(
    pool,
    tenantId,
    async (client) => {
      if (!(await owner(client, principalId)))
        throw new CadCopyError('dependency_unavailable', 'Перенос моделей ещё не установлен.', 503);
      // Match the Project -> Draft lock order. Concurrent retries wait for
      // the first transaction to expose its immutable link before deciding.
      const project = await client.query(
        `SELECT id FROM public.projects
         WHERE tenant_id=$1 AND owner_principal_id=$2 AND id=$3
           AND project_scope='personal' AND classroom_id IS NULL AND status='active'
           AND module_key='three-d' AND copied_from_project_id IS NULL AND copied_from_publication_id IS NULL
         ${mode === 'apply' ? 'FOR UPDATE' : ''}`,
        [tenantId, principalId, sourceId],
      );
      if (!project.rows.length)
        throw new CadCopyError('project_not_found', 'Личная 3D-модель недоступна.', 404);
      const data = await client.query<Source>(
        `SELECT p.title,d.revision,d.document_json,sha256(convert_to(d.document_json::text,'UTF8')) AS digest
         FROM public.projects p JOIN public.project_drafts d ON d.tenant_id=p.tenant_id AND d.project_id=p.id
        WHERE p.tenant_id=$1 AND p.owner_principal_id=$2 AND p.id=$3
          AND public.learning_original_project_duplicate_allowed($2,$3)
          AND NOT EXISTS (SELECT 1 FROM public.project_private_classroom_copies($2,ARRAY[$3::uuid]))
         ${mode === 'apply' ? 'FOR SHARE OF d' : ''}`,
        [tenantId, principalId, sourceId],
      );
      const source = data.rows[0];
      if (!source)
        throw new CadCopyError('project_not_found', 'Исходную работу нельзя копировать.', 404);
      if (expectedRevision !== undefined && source.revision !== expectedRevision)
        throw new CadCopyError(
          'project_revision_conflict',
          'Исходная модель изменилась. Откройте её заново.',
          409,
        );
      const previous = await readCopy(client, tenantId, principalId, sourceId);
      if (
        previous &&
        (previous.source_revision !== source.revision ||
          !isDeepStrictEqual(previous.source_digest, source.digest))
      )
        conflict();
      // An archived or trashed project keeps its immutable conversion link.
      // Leave the project where the owner put it, even on a repeated import.
      if (previous && previous.document_json === null)
        throw new CadCopyError(
          'cad_copy_conflict',
          'Копия уже создавалась. Проверьте «Архив» и «Корзину» в «Моих проектах». Восстановите копию и откройте исходную модель снова.',
          409,
        );
      const cadProjectId = previous?.cad_project_id ?? randomUUID();
      // Renaming a project does not rewrite its draft or first checkpoint.
      const title = previous?.checkpoint.title ?? source.title;
      if (typeof title !== 'string') conflict();
      let converted;
      try {
        const metadata = previous?.checkpoint.metadata as Record<string, unknown> | undefined;
        converted = convertLegacyModel(
          source.document_json,
          title,
          cadProjectId,
          previous && metadata?.legacyGeometry === undefined ? 1 : 2,
        );
      } catch (error) {
        if (error instanceof UnsupportedLegacyModel)
          throw new CadCopyError('cad_copy_unsupported', error.message, 422);
        throw error;
      }
      const info = {
        sourceProjectId: sourceId,
        sourceRevision: source.revision,
        currentRevision: source.revision,
        notes: converted.notes,
      };
      if (!previous) {
        if (mode === 'plan') return { ...info, status: 'ready' as const };
        if (mode === 'verify')
          throw new CadCopyError('cad_copy_missing', 'Копия ещё не создана.', 409);
        await insertCopy(
          client,
          tenantId,
          principalId,
          sourceId,
          source.revision,
          cadProjectId,
          converted,
        );
      }
      // Check the actual bytes after the JSONB round trip, not the object we
      // just handed to the driver. Any failure aborts the entire transaction.
      const copy = previous ?? (await readCopy(client, tenantId, principalId, sourceId));
      const expected = JSON.parse(JSON.stringify(converted.document));
      if (
        !copy ||
        !copy.document_json ||
        !copy.revision ||
        copy.cad_project_id !== cadProjectId ||
        copy.source_revision !== source.revision ||
        !isDeepStrictEqual(copy.source_digest, source.digest) ||
        !isDeepStrictEqual(copy.checkpoint, expected) ||
        copy.document_json.documentId !== expected.documentId ||
        !cadModule(true).provider!.validate(copy.document_json).ok ||
        ((copy.revision === 1 || !previous) && !isDeepStrictEqual(copy.document_json, expected))
      )
        conflict();
      return {
        ...info,
        cadProjectId,
        status: !previous ? 'created' : copy.revision === 1 ? 'verified' : 'edited',
      };
    },
    mode === 'apply' ? {} : { isolationLevel: 'repeatable read' },
  );
}

export async function createCadLegacyCopy(
  pool: pg.Pool | null,
  tenantId: string,
  principalId: string,
  sourceId: string,
  sourceRevision: unknown,
) {
  if (!pool)
    throw new CadCopyError('dependency_unavailable', 'Хранилище проектов недоступно.', 503);
  if (
    typeof sourceRevision !== 'number' ||
    !Number.isSafeInteger(sourceRevision) ||
    sourceRevision < 1
  )
    throw new CadCopyError('validation_error', 'Укажите ревизию исходной модели.', 400);
  return runCadLegacyCopy(pool, tenantId, principalId, sourceId, 'apply', sourceRevision);
}
