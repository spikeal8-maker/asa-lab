import {
  Body,
  Controller,
  Get,
  Header,
  HttpException,
  Inject,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type pg from 'pg';
import type { AccountDirectoryPort, ActiveContextUseCase } from '@asa-lab/identity';
import type { ModuleRegistry } from '@asa-lab/module-sdk';
import { validateStudentPublicationReviewArtifact } from '@asa-lab/contracts';
import { SESSION_COOKIE, TOKENS } from './tokens.js';
import { STUDENT_SESSION_COOKIE, SeatContextUseCase } from './seat-context.js';
import { checkBodyShape } from './validation.js';
import { createStudentPublicationReviewArtifact } from './student-publication-review.js';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
function fail(status: number, message = 'Снимок недоступен.'): never {
  throw new HttpException({ error: { code: 'robotics_evidence_unavailable', message } }, status);
}
function checkIds(...ids: string[]) {
  if (ids.some((id) => !UUID.test(id))) fail(400);
}

@Controller('api/learning/robotics')
export class RoboticsEvidenceController {
  constructor(
    @Inject(TOKENS.pool) private readonly pool: pg.Pool | null,
    @Inject(TOKENS.activeContextUseCase) private readonly activeContext: ActiveContextUseCase,
    @Inject(TOKENS.seatContextUseCase) private readonly seatContext: SeatContextUseCase,
    @Inject(TOKENS.accountDirectory) private readonly accounts: AccountDirectoryPort,
    @Inject(TOKENS.moduleRegistry) private readonly registry: ModuleRegistry,
  ) {}

  private async learner(request: FastifyRequest, run: string, attempt: string) {
    checkIds(run, attempt);
    const actor =
      (await this.seatContext.resolve(request.cookies[STUDENT_SESSION_COOKIE])) ??
      (await this.activeContext.resolve(request.cookies[SESSION_COOKIE]));
    if (!actor) fail(401);
    if (!this.pool) fail(503);
    return { pool: this.pool, ids: [actor.principalId, run, attempt] };
  }

  @Get('runs/:run/attempts/:attempt/projects')
  @Header('Cache-Control', 'private, no-store')
  async projects(
    @Req() request: FastifyRequest,
    @Param('run') run: string,
    @Param('attempt') attempt: string,
  ) {
    const { pool, ids } = await this.learner(request, run, attempt);
    const result = await pool.query<{
      project_id: string;
      title: string;
      revision: number;
      updated_at: Date;
    }>('SELECT * FROM learning_robotics_projects($1,$2,$3)', ids);
    const saved = await pool.query<{ snapshot_id: string; title: string; revision: number }>(
      'SELECT * FROM learning_robotics_pending($1,$2,$3)',
      ids,
    );
    return {
      snapshots: saved.rows.map((row) => ({
        snapshotId: row.snapshot_id,
        title: row.title,
        revision: row.revision,
      })),
      items: result.rows.map((item) => ({
        id: item.project_id,
        title: item.title,
        revision: item.revision,
        updatedAt: item.updated_at,
      })),
    };
  }

  @Post('runs/:run/attempts/:attempt/snapshot')
  async attach(
    @Req() request: FastifyRequest,
    @Param('run') run: string,
    @Param('attempt') attempt: string,
    @Body() raw: unknown,
  ) {
    const { pool, ids } = await this.learner(request, run, attempt);
    const input = checkBodyShape(raw, ['projectId', 'revision']);
    const project = input.ok ? input.body['projectId'] : null;
    const revision = input.ok ? input.body['revision'] : null;
    if (
      typeof project !== 'string' ||
      typeof revision !== 'number' ||
      !Number.isSafeInteger(revision) ||
      revision < 1 ||
      revision > 2147483647
    )
      fail(400);
    checkIds(project);
    const source = (
      await pool.query<{ document_json: unknown; source_hash: Buffer }>(
        'SELECT * FROM learning_robotics_source($1,$2,$3,$4,$5)',
        [...ids, project, revision],
      )
    ).rows[0];
    if (!source) fail(409, 'Проверьте доступ к работе и обновите список сохранённых проектов.');
    // Only the validated, read-only presentation of the exact server-side
    // revision may cross from the project into the private written response.
    const artifact = createStudentPublicationReviewArtifact(
      this.registry,
      'robotics',
      source.document_json,
      project,
      revision,
    );
    if (artifact?.schemaVersion !== 7)
      fail(
        409,
        'Для этой модели нельзя создать точный просмотр. Сохраните проект и проверьте конфигурацию робота.',
      );
    const result = (
      await pool
        .query<{ snapshot_id: string; title: string; revision: number }>(
          'SELECT * FROM learning_robotics_attach($1,$2,$3,$4,$5,$6,$7::jsonb)',
          [...ids, project, revision, source.source_hash, JSON.stringify(artifact)],
        )
        .catch((problem: unknown) => {
          if (
            problem &&
            typeof problem === 'object' &&
            'code' in problem &&
            problem.code === 'P7R02'
          ) {
            fail(
              409,
              'В этой попытке уже сохранены четыре снимка. Обновите список и выберите один из них.',
            );
          }
          throw problem;
        })
    ).rows[0];
    if (!result)
      fail(409, 'Снимок не сохранён. Обновите список и проверьте, что попытка ещё открыта.');
    return { snapshotId: result.snapshot_id, title: result.title, revision: result.revision };
  }

  @Get('classes/:classroom/attempts/:attempt/snapshots/:snapshot')
  @Header('Cache-Control', 'private, no-store')
  async review(
    @Req() request: FastifyRequest,
    @Param('classroom') classroom: string,
    @Param('attempt') attempt: string,
    @Param('snapshot') snapshot: string,
  ) {
    checkIds(classroom, attempt, snapshot);
    const context = await this.activeContext.resolve(request.cookies[SESSION_COOKIE]);
    if (!context) fail(401);
    const grants = await this.accounts.capabilities(context.accountId);
    if (
      !grants.some(
        (g) => g.capability === 'educator' && (g.state === 'verified' || g.state === 'provisional'),
      )
    )
      fail(403);
    if (!this.pool) fail(503);
    const data = (
      await this.pool.query<{
        title: string;
        revision: number;
        created_at: Date;
        review_artifact: unknown;
      }>('SELECT * FROM learning_robotics_review($1,$2,$3,$4)', [
        context.accountId,
        classroom,
        attempt,
        snapshot,
      ])
    ).rows[0];
    const artifact = validateStudentPublicationReviewArtifact(data?.review_artifact);
    if (
      !data ||
      artifact?.schemaVersion !== 7 ||
      artifact.provenance.revisionNumber !== data.revision
    )
      fail(404);
    return { title: data.title, revision: data.revision, createdAt: data.created_at, artifact };
  }
}
