import {
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpException,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ActiveContextUseCase } from '@asa-lab/identity';
import type pg from 'pg';
import type { ModuleRegistry } from '@asa-lab/module-sdk';
import { createClassroomFreeElectronicsSimulation } from './public-project-artifact.js';
import { SESSION_COOKIE, TOKENS } from './tokens.js';
import { checkBodyShape, checkIdempotencyKey } from './validation.js';
import { ClassroomObservationService } from './classroom-observation.service.js';
import {
  canCopyClassroomProject,
  copyClassroomProject,
  type ClassroomCopySource,
} from './classroom-private-project-copy.js';
import { noteAuthoritativeMutationSession } from './mutation-session-proof.js';
import { STUDENT_SESSION_COOKIE } from './seat-context.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function fail(code: string, message: string, status: number): never {
  throw new HttpException({ error: { code, message } }, status);
}
function uuid(value: string): string {
  if (!UUID.test(value)) fail('validation_error', 'Некорректный идентификатор.', 400);
  return value;
}
function copySource(body: unknown): ClassroomCopySource {
  const accepted = checkBodyShape(body, [
    'kind',
    'revision',
    'attemptId',
    'submissionId',
    'projectVersionId',
  ]);
  if (!accepted.ok) fail('validation_error', 'Укажите сохранённую версию работы.', 400);
  const { kind, revision, attemptId, submissionId, projectVersionId } = accepted.body;
  if (
    kind === 'free' &&
    Object.keys(accepted.body).length === 2 &&
    typeof revision === 'number' &&
    Number.isInteger(revision) &&
    revision > 0 &&
    revision <= 2_147_483_647
  ) {
    return { kind, revision };
  }
  if (
    kind === 'submission' &&
    Object.keys(accepted.body).length === 4 &&
    typeof attemptId === 'string' &&
    typeof submissionId === 'string' &&
    typeof projectVersionId === 'string'
  ) {
    return {
      kind,
      attemptId: uuid(attemptId),
      submissionId: uuid(submissionId),
      projectVersionId: uuid(projectVersionId),
    };
  }
  fail('validation_error', 'Укажите сохранённую версию работы.', 400);
}
function timestamp(value: string | undefined): string | null {
  if (value === undefined) return null;
  const date = value.slice(0, 10);
  if (
    !/^\d{4}-\d{2}-\d{2}(?:T.*| .*)?$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    date.startsWith('0000') ||
    new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date
  )
    fail('validation_error', 'Некорректная дата.', 400);
  return value;
}
@Controller('api/classrooms')
export class ClassroomObservationController {
  constructor(
    @Inject(TOKENS.activeContextUseCase) private readonly accounts: ActiveContextUseCase,
    @Inject(TOKENS.pool) private readonly pool: pg.Pool | null,
    @Inject(TOKENS.moduleRegistry) private readonly modules: ModuleRegistry,
  ) {}
  private db() {
    if (!this.pool) fail('database_unavailable', 'Сервер данных недоступен.', 503);
    return new ClassroomObservationService(this.pool);
  }
  private async actor(request: FastifyRequest) {
    const actor = await this.accounts.resolve(request.cookies[SESSION_COOKIE]);
    if (!actor) fail('unauthorized', 'Войдите в аккаунт.', 401);
    return actor.principalId;
  }
  private classes(body: unknown): string[] {
    const shape = checkBodyShape(body, ['classroomIds']);
    const ids = shape.ok ? shape.body['classroomIds'] : null;
    if (
      !Array.isArray(ids) ||
      ids.length > 200 ||
      new Set(ids).size !== ids.length ||
      !ids.every((id) => typeof id === 'string' && UUID.test(id))
    )
      fail('validation_error', 'Ожидается до 200 разных классов.', 400);
    return ids as string[];
  }
  /** The existing admission materializer is an explicit operation, separate
   * from the read-only summary/projects/history projections. */
  @Post('observation/prepare')
  async prepare(@Req() request: FastifyRequest, @Body() body: unknown) {
    const actor = await this.actor(request);
    const ids = this.classes(body);
    // Authorize the entire set as teacher before invoking the shared preparer.
    await this.db().read('classroom_observation_summary', [actor, ids]);
    await this.db().read('classroom_participant_prepare', [actor, ids]);
    return { ok: true };
  }
  @Post('observation/summary')
  async summary(@Req() request: FastifyRequest, @Body() body: unknown) {
    return this.db().read('classroom_observation_summary', [
      await this.actor(request),
      this.classes(body),
    ]);
  }
  @Get('observation/projects')
  @Header('Cache-Control', 'private, no-store')
  async gallery(@Req() request: FastifyRequest, @Query() query: Record<string, unknown>) {
    const shape = checkBodyShape(query, [
      'classroom',
      'group',
      'module',
      'search',
      'assignment',
      'archive',
      'sort',
      'offset',
      'limit',
    ]);
    if (!shape.ok || Object.values(shape.body).some((value) => typeof value !== 'string')) {
      fail('validation_error', 'Некорректный фильтр работ.', 400);
    }
    const {
      classroom,
      group = 'all',
      module,
      search,
      assignment,
      archive = 'false',
      sort = 'updated',
      offset = '0',
      limit = '30',
    } = shape.body as Record<string, string>;
    if (
      !['all', 'active', 'archived', 'shared', 'own'].includes(group) ||
      (classroom !== undefined && group !== 'all') ||
      (module !== undefined &&
        !['three-d', 'cad', 'electronics', 'blocks', 'robotics'].includes(module)) ||
      (assignment !== undefined && !['assigned', 'unassigned'].includes(assignment)) ||
      !['true', 'false'].includes(archive) ||
      !['updated', 'created', 'oldest', 'student', 'class', 'title', 'time', 'opens'].includes(
        sort,
      ) ||
      !/^\d{1,7}$/.test(offset) ||
      Number(offset) > 1000000 ||
      !['30', '50'].includes(limit) ||
      (search?.length ?? 0) > 100 ||
      search?.includes('\0')
    )
      fail('validation_error', 'Некорректный фильтр работ.', 400);
    return this.db().read('classroom_project_gallery', [
      await this.actor(request),
      classroom === undefined ? null : uuid(classroom),
      group,
      module ?? null,
      search?.trim() || null,
      assignment ?? null,
      archive === 'true',
      sort,
      Number(offset),
      Number(limit),
    ]);
  }
  @Get(':classroomId/observation/projects')
  async projects(
    @Req() request: FastifyRequest,
    @Param('classroomId') classId: string,
    @Query('module') module?: string,
    @Query('learner') learner?: string,
    @Query('search') search?: string,
    @Query('assignment') assignment?: string,
    @Query('archive') archive?: string,
    @Query('offset') offset?: string,
    @Query('limit') limit?: string,
  ) {
    if (
      (module !== undefined &&
        !['three-d', 'cad', 'electronics', 'blocks', 'robotics'].includes(module)) ||
      (assignment !== undefined && !['assigned', 'unassigned'].includes(assignment)) ||
      (archive !== undefined && !['true', 'false'].includes(archive)) ||
      (offset !== undefined && (!/^\d{1,6}$/.test(offset) || Number(offset) > 100000)) ||
      (limit !== undefined && !['30', '50'].includes(limit)) ||
      (search?.length ?? 0) > 100
    )
      fail('validation_error', 'Некорректный фильтр работ.', 400);
    return this.db().read('classroom_observation_projects', [
      await this.actor(request),
      uuid(classId),
      module ?? null,
      learner ? uuid(learner) : null,
      search?.trim() || null,
      assignment ?? null,
      archive === 'true',
      Number(offset ?? 0),
      Number(limit ?? 30),
    ]);
  }
  @Get(':classroomId/observation/learners/:seatId/projects/:projectId/review')
  async projectReview(
    @Req() request: FastifyRequest,
    @Param('classroomId') classId: string,
    @Param('seatId') seatId: string,
    @Param('projectId') projectId: string,
  ) {
    return this.db().read('classroom_observation_project_review', [
      await this.actor(request),
      uuid(classId),
      uuid(seatId),
      uuid(projectId),
    ]);
  }
  @Get(':classroomId/observation/learners/:seatId/projects/:projectId/free-preview')
  @Header('Cache-Control', 'private, no-store')
  async freeProjectPreview(
    @Req() request: FastifyRequest,
    @Param('classroomId') classId: string,
    @Param('seatId') seatId: string,
    @Param('projectId') projectId: string,
  ) {
    const saved = await this.db().read<{
      projectId: string;
      moduleKey: 'three-d' | 'cad' | 'electronics' | 'robotics';
      revision: number;
      document: unknown;
    }>('classroom_observation_free_project_preview', [
      await this.actor(request),
      uuid(classId),
      uuid(seatId),
      uuid(projectId),
    ]);
    const provider = this.modules.get(saved.moduleKey)?.provider;
    const validated = provider?.validate(saved.document);
    const electronicsSimulation =
      saved.moduleKey === 'electronics'
        ? createClassroomFreeElectronicsSimulation(
            this.modules,
            saved.document,
            saved.projectId,
            saved.revision,
          )
        : null;
    return {
      ...saved,
      preview: validated?.ok ? (provider?.createPreview(validated.payload) ?? null) : null,
      ...(electronicsSimulation ? { electronicsSimulation } : {}),
    };
  }
  @Get(':classroomId/observation/learners/:seatId/projects/:projectId/private-copy')
  @Header('Cache-Control', 'private, no-store')
  async privateCopyCapability(
    @Req() request: FastifyRequest,
    @Param('classroomId') classId: string,
    @Param('seatId') seatId: string,
    @Param('projectId') projectId: string,
    @Query() query: Record<string, unknown>,
  ) {
    if (Object.prototype.hasOwnProperty.call(request.cookies, STUDENT_SESSION_COOKIE)) {
      return { canCopy: false };
    }
    if (!this.pool) fail('database_unavailable', 'Сервер данных недоступен.', 503);
    const source = copySource(
      typeof query.revision === 'string' && /^[1-9][0-9]{0,9}$/.test(query.revision)
        ? { ...query, revision: Number(query.revision) }
        : query,
    );
    const canCopy = await canCopyClassroomProject({
      pool: this.pool,
      registry: this.modules,
      principalId: await this.actor(request),
      origin: {
        classroomId: uuid(classId),
        seatId: uuid(seatId),
        projectId: uuid(projectId),
        source,
      },
    });
    return { canCopy };
  }

  @Post(':classroomId/observation/learners/:seatId/projects/:projectId/private-copy')
  @Header('Cache-Control', 'private, no-store')
  async privateCopy(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('classroomId') classId: string,
    @Param('seatId') seatId: string,
    @Param('projectId') projectId: string,
    @Headers('idempotency-key') rawKey: string | undefined,
    @Body() body: unknown,
  ) {
    if (Object.prototype.hasOwnProperty.call(request.cookies, STUDENT_SESSION_COOKIE)) {
      fail('account_required', 'Копирование доступно в аккаунте преподавателя.', 403);
    }
    const principalId = await this.actor(request);
    noteAuthoritativeMutationSession(request, 'account', request.cookies[SESSION_COOKIE]);
    const key = checkIdempotencyKey(rawKey);
    if (!key.ok || key.key.startsWith('learning:')) {
      fail('invalid_idempotency_key', 'Укажите допустимый Idempotency-Key.', 400);
    }
    if (!this.pool) fail('database_unavailable', 'Сервер данных недоступен.', 503);
    const copied = await copyClassroomProject({
      pool: this.pool,
      registry: this.modules,
      principalId,
      idempotencyKey: key.key,
      origin: {
        classroomId: uuid(classId),
        seatId: uuid(seatId),
        projectId: uuid(projectId),
        source: copySource(body),
      },
    });
    reply.code(copied.created ? 201 : 200);
    return copied;
  }
  @Get(':classroomId/observation/history')
  async history(
    @Req() request: FastifyRequest,
    @Param('classroomId') classId: string,
    @Query('learner') learner?: string,
    @Query('category') category?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('cursor') cursor?: string,
  ) {
    if (category !== undefined && !['all', 'access', 'projects'].includes(category))
      fail('validation_error', 'Некорректный фильтр истории.', 400);
    const [before, id, extra] = cursor?.split('|') ?? [];
    if (
      cursor !== undefined &&
      (!before ||
        !id ||
        extra !== undefined ||
        !/^(?:(?:class|submission|activation):[0-9a-f-]{36}|(?:auth|edit):\d{1,20})$/.test(id))
    )
      fail('validation_error', 'Некорректная страница истории.', 400);
    if (from && to && Date.parse(from) >= Date.parse(to))
      fail('validation_error', 'Некорректный диапазон дат.', 400);
    return this.db().read('classroom_observation_history', [
      await this.actor(request),
      uuid(classId),
      learner ? uuid(learner) : null,
      category ?? 'all',
      timestamp(from),
      timestamp(to),
      timestamp(before),
      id ?? null,
    ]);
  }
}
