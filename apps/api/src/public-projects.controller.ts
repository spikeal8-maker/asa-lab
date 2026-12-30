import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import type { ModuleRegistry } from '@asa-lab/module-sdk';
import { isValidProjectTitle } from '@asa-lab/projects';
import { copyPublicProject, readPublicCopyAdmission } from './public-project-copy.js';
import type { ActiveContextUseCase } from '@asa-lab/identity';
import { SESSION_COOKIE, TOKENS } from './tokens.js';
import { hashSessionToken } from '@asa-lab/identity';
import { SeatContextUseCase, STUDENT_SESSION_COOKIE } from './seat-context.js';
import { noteAuthoritativeMutationSession } from './mutation-session-proof.js';
import { checkBodyShape, checkIdempotencyKey } from './validation.js';
import { PublicArtifactService } from './public-project-artifact.js';
import {
  EDIT_PUBLICATION_CARD,
  publicationCardInput,
  publicationInput,
  requireUuid,
  throwPublicationCommandError,
} from './publication-card-input.js';
import { publicationError, throwPublicationError } from './public-projects.errors.js';
import { createStudentPublicationReview } from './student-publication-review.js';
import { sendPublicAvatar, type PublicAvatarSource } from './public-avatar.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function requirePool(pool: pg.Pool | null): pg.Pool {
  if (!pool) throw publicationError('database_unavailable', 'База данных недоступна.', 503);
  return pool;
}

function boundedInteger(value: string | undefined, fallback: number, min: number, max: number) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^\d{1,7}$/.test(value)) {
    throw publicationError('validation_error', 'Некорректная страница каталога.', 400);
  }
  const number = Number(value);
  if (number < min || number > max) {
    throw publicationError('validation_error', 'Некорректная страница каталога.', 400);
  }
  return number;
}

interface PublicProjectRow {
  publication_id: string;
  revision_id: string;
  revision_no: number;
  version_no: number;
  title: string;
  summary: string | null;
  description: string | null;
  tags: string[];
  license: string;
  module_key: string;
  author_label: string;
  author_avatar_url?: string | null;
  published_at: Date | string;
  preview_content_type: string | null;
  preview_width: number | null;
  preview_height: number | null;
  featured: boolean;
  pinned: boolean;
  like_count?: number;
  copy_count?: number | string;
}

/** An explicit allowlist: never spread a database row into a public response. */
function publicProject(row: PublicProjectRow, canCopy: boolean) {
  return {
    publicationId: row.publication_id,
    revisionId: row.revision_id,
    revisionNo: Number(row.revision_no),
    versionNo: Number(row.version_no),
    title: row.title,
    summary: row.summary,
    description: row.description,
    tags: row.tags,
    license: row.license,
    moduleKey: row.module_key,
    authorLabel: row.author_label,
    authorAvatarUrl: row.author_avatar_url ?? null,
    featured: row.featured === true,
    pinned: row.pinned === true,
    likeCount: Number(row.like_count ?? 0),
    copyCount: Number(row.copy_count ?? 0),
    publishedAt:
      row.published_at instanceof Date ? row.published_at.toISOString() : row.published_at,
    preview:
      row.preview_content_type && row.preview_width && row.preview_height
        ? {
            url:
              '/api/public-projects/' + row.publication_id + '/image?revision=' + row.revision_id,
            contentType: row.preview_content_type,
            width: row.preview_width,
            height: row.preview_height,
          }
        : null,
    capabilities: {
      viewer: 'static' as const,
      canCopy,
      downloadFormats: [] as string[],
    },
  };
}

export interface OwnerPublicationStatus {
  acquisition?: { allowed: boolean; version: number } | null;
  moderationReason?: string;
  publication: {
    publicationId: string;
    revisionId: string;
    revisionNo: number;
    versionNo: number;
    state: 'public' | 'revoked' | 'unlisted' | 'draft';
    publishedAt: string;
    publicPath: string | null;
  } | null;
  canPublish: boolean;
  reasonCode: string | null;
}

interface PublicationOwnerSession {
  principalId: string;
  seatSessionHash: string | null;
}

type OwnerPublicationStatusResponse = OwnerPublicationStatus & { requiresApproval?: true };

@Controller('api/public-projects')
export class PublicProjectsController {
  private readonly artifactService: PublicArtifactService;
  constructor(
    @Inject(TOKENS.pool) private readonly pool: pg.Pool | null,
    @Inject(TOKENS.activeContextUseCase) private readonly activeContext: ActiveContextUseCase,
    @Inject(TOKENS.moduleRegistry) private readonly registry: ModuleRegistry,
    @Inject(TOKENS.seatContextUseCase) private readonly seats?: SeatContextUseCase,
  ) {
    this.artifactService = new PublicArtifactService(registry);
  }

  private async reactionActor(request: FastifyRequest) {
    if (Object.prototype.hasOwnProperty.call(request.cookies, STUDENT_SESSION_COOKIE)) {
      const token = request.cookies[STUDENT_SESSION_COOKIE];
      const seat = await this.seats?.resolveExisting(token);
      if (!seat || !token) throw publicationError('unauthorized', 'Войдите в класс заново.', 401);
      noteAuthoritativeMutationSession(request, 'seat-existing', token);
      return { principal: seat.principalId, hash: hashSessionToken(token) };
    }
    const token = request.cookies[SESSION_COOKIE];
    const account = await this.activeContext.resolve(token);
    if (!account || !token) throw publicationError('unauthorized', 'Войдите в аккаунт.', 401);
    return { principal: account.principalId, hash: hashSessionToken(token) };
  }

  @Get(':publicationId/like')
  @Header('Cache-Control', 'private, no-store')
  async likeState(@Req() request: FastifyRequest, @Param('publicationId') publicationId: string) {
    requireUuid(publicationId);
    const actor = await this.reactionActor(request);
    try {
      const result = await requirePool(this.pool).query<{ result: unknown }>(
        'SELECT public.publication_like_state($1,$2,$3) AS result',
        [actor.principal, publicationId, actor.hash],
      );
      return result.rows[0].result;
    } catch (cause) {
      throwPublicationError(cause);
    }
  }

  @Put(':publicationId/like')
  @Header('Cache-Control', 'private, no-store')
  async like(
    @Req() request: FastifyRequest,
    @Param('publicationId') publicationId: string,
    @Body() rawBody: unknown,
  ) {
    requireUuid(publicationId);
    const actor = await this.reactionActor(request);
    const shape = checkBodyShape(rawBody, ['revisionId', 'on']);
    if (
      !shape.ok ||
      typeof shape.body['revisionId'] !== 'string' ||
      typeof shape.body['on'] !== 'boolean'
    ) {
      throw publicationError('validation_error', 'Проверьте действие с лайком.', 400);
    }
    requireUuid(shape.body['revisionId']);
    try {
      const result = await requirePool(this.pool).query<{ result: unknown }>(
        'SELECT public.publication_like_write($1,$2,$3,$4,$5) AS result',
        [actor.principal, publicationId, shape.body['revisionId'], shape.body['on'], actor.hash],
      );
      return result.rows[0].result;
    } catch (cause) {
      throwPublicationError(cause);
    }
  }

  @Post(':publicationId/copy')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async copy(
    @Req() request: FastifyRequest,
    @Param('publicationId') publicationId: string,
    @Headers('idempotency-key') idempotencyKey: unknown,
    @Body() rawBody: unknown,
  ) {
    let principalId: string;
    let seatSessionHash: string | undefined;
    if (Object.prototype.hasOwnProperty.call(request.cookies, STUDENT_SESSION_COOKIE)) {
      const seat = await this.seats?.resolveExisting(request.cookies[STUDENT_SESSION_COOKIE]);
      if (!seat) throw publicationError('unauthorized', 'Войдите в класс заново.', 401);
      noteAuthoritativeMutationSession(
        request,
        'seat-existing',
        request.cookies[STUDENT_SESSION_COOKIE],
      );
      principalId = seat.principalId;
      seatSessionHash = hashSessionToken(request.cookies[STUDENT_SESSION_COOKIE]!);
    } else {
      const account = await this.activeContext.resolve(request.cookies[SESSION_COOKIE]);
      if (!account) throw publicationError('unauthorized', 'Войдите в аккаунт.', 401);
      principalId = account.principalId;
    }
    requireUuid(publicationId);
    const key = checkIdempotencyKey(idempotencyKey);
    if (!key.ok || key.key.startsWith('learning:')) {
      throw publicationError('invalid_idempotency_key', 'Укажите допустимый Idempotency-Key.', 400);
    }
    const shape = checkBodyShape(rawBody, ['revisionId', 'title']);
    if (!shape.ok) throw publicationError('validation_error', shape.message, 400);
    const revisionId = shape.body['revisionId'];
    if (typeof revisionId !== 'string') {
      throw publicationError('validation_error', 'Укажите опубликованную версию.', 400);
    }
    requireUuid(revisionId);
    const title = shape.body['title'];
    if ('title' in shape.body && !isValidProjectTitle(title)) {
      throw publicationError('validation_error', 'Название должно содержать 1–255 знаков.', 400);
    }
    try {
      return await copyPublicProject({
        pool: requirePool(this.pool),
        registry: this.registry,
        principalId,
        ...(seatSessionHash ? { seatSessionHash } : {}),
        publicationId,
        revisionId,
        ...(typeof title === 'string' ? { title: title.trim() } : {}),
        idempotencyKey: key.key,
      });
    } catch (cause) {
      throwPublicationError(cause);
    }
  }

  // Match the Seat-first identity of the copy command. The source and actor
  // are independently rechecked under lock when the copy is actually made.
  private async copyAdmission(rows: PublicProjectRow[], request?: FastifyRequest) {
    const pool = requirePool(this.pool);
    if (rows.length && request && Object.hasOwn(request.cookies, STUDENT_SESSION_COOKIE)) {
      const token = request.cookies[STUDENT_SESSION_COOKIE];
      if (!token) return new Set<string>();
      const allowed = await pool.query<{ allowed: boolean }>(
        'SELECT public.classroom_public_copy_allowed($1) AS allowed',
        [hashSessionToken(token)],
      );
      if (allowed.rows[0]?.allowed !== true) return new Set<string>();
    }
    return readPublicCopyAdmission(pool, this.registry, rows);
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(
    @Query('q') query?: string,
    @Query('module') moduleKey?: string,
    @Query('offset') offset?: string,
    @Query('limit') limit?: string,
    @Query('catalog') catalog?: string,
    @Query('sort') sort?: string,
    @Req() request?: FastifyRequest,
  ) {
    if (query !== undefined && (typeof query !== 'string' || query.length > 120)) {
      throw publicationError('validation_error', 'Поисковый запрос слишком длинный.', 400);
    }
    if (moduleKey !== undefined && !/^[a-z0-9-]{1,64}$/.test(moduleKey)) {
      throw publicationError('validation_error', 'Некорректный тип проекта.', 400);
    }
    const skip = boundedInteger(offset, 0, 0, 1000000);
    const take = boundedInteger(limit, 24, 1, 48);
    if (catalog !== undefined && catalog !== 'projects')
      throw publicationError('validation_error', 'Некорректный каталог.', 400);
    if (
      sort !== undefined &&
      (catalog !== 'projects' || !['newest', 'oldest', 'likes', 'copies'].includes(sort))
    )
      throw publicationError('validation_error', 'Некорректная сортировка.', 400);
    const readFunction =
      catalog === 'projects'
        ? 'public.public_projects_catalog_read'
        : 'public.public_projects_read';
    const result = await requirePool(this.pool).query<PublicProjectRow>(
      `SELECT entry.*, public.project_publication_author_avatar(entry.publication_id,false)->>'url' AS author_avatar_url, public.publication_like_count(entry.publication_id) AS like_count, public.publication_copy_count(entry.publication_id) AS copy_count, public.project_publication_featured(entry.publication_id, entry.revision_id) AS featured, public.project_publication_pinned(entry.publication_id, entry.revision_id) AS pinned FROM ${readFunction}($1, $2, $3, $4, $5${catalog === 'projects' ? ', $6' : ''}) entry`,
      [
        null,
        query?.trim() || null,
        moduleKey ?? null,
        take + 1,
        skip,
        ...(catalog === 'projects' ? [sort ?? 'newest'] : []),
      ],
    );
    const page = result.rows.slice(0, take);
    const admitted = await this.copyAdmission(page, request);
    return {
      items: page.map((row) => publicProject(row, admitted.has(row.publication_id))),
      nextOffset: result.rows.length > take ? skip + take : null,
    };
  }

  @Get('mine')
  @Header('Cache-Control', 'private, no-store')
  async mine(
    @Req() request: FastifyRequest,
    @Query('offset') offset?: string,
    @Query('limit') limit?: string,
  ) {
    const actor = await this.reactionActor(request);
    const skip = boundedInteger(offset, 0, 0, 1000000);
    const take = boundedInteger(limit, 25, 1, 50);
    try {
      const result = await requirePool(this.pool).query<{ result: unknown }>(
        'SELECT public.project_publication_mine($1,$2,$3) AS result',
        [actor.principal, skip, take],
      );
      const page = result.rows[0]?.result;
      if (!page) throw publicationError('not_available', 'Публикации недоступны.', 404);
      return page;
    } catch (cause) {
      throwPublicationCommandError(cause);
    }
  }

  @Put(':publicationId/card')
  @Header('Cache-Control', 'private, no-store')
  async card(
    @Req() request: FastifyRequest,
    @Param('publicationId') publicationId: string,
    @Body() rawBody: unknown,
  ) {
    if (Object.prototype.hasOwnProperty.call(request.cookies, STUDENT_SESSION_COOKIE))
      throw publicationError(
        'publication_forbidden',
        'Изменения ученической работы требуют согласования.',
        403,
      );
    const actor = await this.reactionActor(request);
    noteAuthoritativeMutationSession(request, 'account', request.cookies[SESSION_COOKIE]);
    requireUuid(publicationId);
    const input = publicationCardInput(rawBody, request.id, 'owner');
    try {
      const result = await requirePool(this.pool).query<{ result: { revisionId: string } | null }>(
        EDIT_PUBLICATION_CARD,
        [
          actor.principal,
          publicationId,
          input.revision,
          input.version,
          JSON.stringify(input.metadata),
          false,
          null,
          request.id,
        ],
      );
      const card = result.rows[0]?.result;
      if (!card) throw publicationError('not_available', 'Публикация недоступна.', 404);
      return card;
    } catch (cause) {
      throwPublicationCommandError(cause);
    }
  }

  @Get(':publicationId')
  @Header('Cache-Control', 'no-store')
  async detail(@Param('publicationId') publicationId: string, @Req() request?: FastifyRequest) {
    requireUuid(publicationId);
    const result = await requirePool(this.pool).query<PublicProjectRow>(
      "SELECT entry.*, public.project_publication_author_avatar(entry.publication_id,false)->>'url' AS author_avatar_url, public.publication_like_count(entry.publication_id) AS like_count, public.publication_copy_count(entry.publication_id) AS copy_count, public.project_publication_featured(entry.publication_id, entry.revision_id) AS featured, public.project_publication_pinned(entry.publication_id, entry.revision_id) AS pinned FROM public.public_projects_read($1, $2, $3, $4, $5) entry",
      [publicationId, null, null, 1, 0],
    );
    const row = result.rows[0];
    if (!row) throw publicationError('not_available', 'Публикация недоступна.', 404);
    const admitted = await this.copyAdmission([row], request);
    return { publication: publicProject(row, admitted.has(row.publication_id)) };
  }

  @Get(':publicationId/editor')
  @Header('Cache-Control', 'private, no-store')
  async editor(@Req() request: FastifyRequest, @Param('publicationId') publicationId: string) {
    requireUuid(publicationId);
    const actor = await this.reactionActor(request);
    const result = await requirePool(this.pool).query<{
      editor: {
        projectId: string;
        moduleKey: string;
        canEdit: boolean;
        moderationVersion: number;
        sourceStatus: string;
      } | null;
    }>('SELECT public.project_publication_owner_editor($1, $2) AS editor', [
      actor.principal,
      publicationId,
    ]);
    return { editor: result.rows[0]?.editor ?? null };
  }

  @Get(':publicationId/artifact')
  @Header('Cache-Control', 'no-store')
  async artifact(
    @Param('publicationId') publicationId: string,
    @Query('revisionId') revisionId: string | undefined,
  ) {
    requireUuid(publicationId);
    if (typeof revisionId !== 'string')
      throw publicationError('validation_error', 'Укажите опубликованную версию.', 400);
    requireUuid(revisionId);
    return {
      artifact: await this.artifactService.read(requirePool(this.pool), publicationId, revisionId),
    };
  }

  @Get(':publicationId/author-avatar')
  async authorAvatar(@Param('publicationId') id: string, @Res() reply: FastifyReply) {
    requireUuid(id);
    const result = await requirePool(this.pool).query<{ source: PublicAvatarSource | null }>(
      'SELECT public.project_publication_author_avatar($1,true) AS source',
      [id],
    );
    return sendPublicAvatar(reply, result.rows[0]?.source);
  }

  @Get(':publicationId/image')
  async image(
    @Param('publicationId') publicationId: string,
    @Query('revision') revisionId: string | undefined,
    @Res({ passthrough: false }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'no-store');
    requireUuid(publicationId);
    if (revisionId !== undefined) requireUuid(revisionId);
    // Read the current permission and the frozen bytes in one SQL statement,
    // even when the request carries If-None-Match/If-Modified-Since.
    const result = await requirePool(this.pool).query<{
      image: Buffer;
      content_type: string;
    }>('SELECT image, content_type FROM public_project_image($1, $2)', [
      publicationId,
      revisionId ?? null,
    ]);
    const row = result.rows[0];
    if (!row) throw publicationError('not_available', 'Публикация недоступна.', 404);
    return reply
      .header('content-type', row.content_type)
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'; sandbox")
      .header('cross-origin-resource-policy', 'same-origin')
      .send(row.image);
  }
}

@Controller('api/projects/:projectId/publication')
export class ProjectPublicationController {
  constructor(
    @Inject(TOKENS.activeContextUseCase) private readonly activeContext: ActiveContextUseCase,
    @Inject(TOKENS.pool) private readonly pool: pg.Pool | null,
    @Inject(TOKENS.seatContextUseCase) private readonly seats?: SeatContextUseCase,
    @Inject(TOKENS.moduleRegistry) private readonly reviewModules?: ModuleRegistry,
  ) {}

  private async requireOwnerSession(request: FastifyRequest): Promise<PublicationOwnerSession> {
    if (Object.prototype.hasOwnProperty.call(request.cookies, STUDENT_SESSION_COOKIE)) {
      const token = request.cookies[STUDENT_SESSION_COOKIE];
      const seat = await this.seats?.resolveExisting(token);
      if (!seat || !token) throw publicationError('unauthorized', 'Войдите в класс заново.', 401);
      noteAuthoritativeMutationSession(request, 'seat-existing', token);
      return { principalId: seat.principalId, seatSessionHash: hashSessionToken(token) };
    }
    const context = await this.activeContext.resolve(request.cookies[SESSION_COOKIE]);
    if (context) return { principalId: context.principalId, seatSessionHash: null };
    throw publicationError('unauthorized', 'Войдите в аккаунт.', 401);
  }

  private ownerStatusResponse(
    status: OwnerPublicationStatus,
    session: PublicationOwnerSession,
  ): OwnerPublicationStatusResponse {
    return session.seatSessionHash ? { ...status, requiresApproval: true } : status;
  }

  private async ownerStatus(session: PublicationOwnerSession, projectId: string) {
    const result = await requirePool(this.pool).query<{
      result: OwnerPublicationStatus | null;
    }>('SELECT project_publication_status($1, $2) AS result', [session.principalId, projectId]);
    const status = result.rows[0]?.result;
    if (!status) throw publicationError('not_available', 'Проект недоступен.', 404);
    return this.ownerStatusResponse(status, session);
  }

  private async seatReviewSession(request: FastifyRequest, projectId: string) {
    requireUuid(projectId);
    const token = request.cookies[STUDENT_SESSION_COOKIE];
    if (!token) throw publicationError('publication_forbidden', 'Войдите как ученик класса.', 403);
    const session = await this.requireOwnerSession(request);
    return { actor: session.principalId, hash: session.seatSessionHash! };
  }

  @Get('approval')
  @Header('Cache-Control', 'private, no-store')
  async publicationApproval(@Req() request: FastifyRequest, @Param('projectId') projectId: string) {
    const { actor, hash } = await this.seatReviewSession(request, projectId);
    const result = await requirePool(this.pool).query<{ data: unknown }>(
      'SELECT public.classroom_publication_request_owner($1,$2,$3) AS data',
      [actor, projectId, hash],
    );
    return { request: result.rows[0]?.data ?? null };
  }

  @Post('approval')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async requestPublicationApproval(
    @Req() request: FastifyRequest,
    @Param('projectId') projectId: string,
    @Headers('idempotency-key') key: string,
    @Body() raw: unknown,
  ) {
    const { actor, hash } = await this.seatReviewSession(request, projectId);
    const shape = checkBodyShape(raw, ['sourceRevision', 'metadata']);
    if (
      !shape.ok ||
      !Number.isInteger(shape.body['sourceRevision']) ||
      Number(shape.body['sourceRevision']) < 1 ||
      Number(shape.body['sourceRevision']) > 2147483647 ||
      typeof key !== 'string' ||
      !UUID.test(key)
    )
      throw publicationError(
        'validation_error',
        'Проверьте сохранённую версию и ключ заявки.',
        400,
      );
    if (!this.reviewModules)
      throw publicationError('database_unavailable', 'Проверка временно недоступна.', 503);
    try {
      return await createStudentPublicationReview(
        requirePool(this.pool),
        this.reviewModules,
        actor,
        projectId,
        hash,
        Number(shape.body['sourceRevision']),
        shape.body['metadata'] ?? {},
        key,
      );
    } catch (cause) {
      throwPublicationError(cause);
    }
  }

  @Post('approval/:requestId/publish')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async publishApprovedRevision(
    @Req() request: FastifyRequest,
    @Param('projectId') projectId: string,
    @Param('requestId') requestId: string,
    @Body() raw: unknown,
  ) {
    const { actor, hash } = await this.seatReviewSession(request, projectId);
    requireUuid(requestId);
    if (!checkBodyShape(raw ?? {}, []).ok)
      throw publicationError('validation_error', 'Публикуется согласованная версия заявки.', 400);
    try {
      const result = await requirePool(this.pool).query<{ data: unknown }>(
        'SELECT public.classroom_publication_request_publish($1,$2,$3,$4) AS data',
        [actor, projectId, hash, requestId],
      );
      return result.rows[0].data;
    } catch (cause) {
      throwPublicationError(cause);
    }
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  async status(@Req() request: FastifyRequest, @Param('projectId') projectId: string) {
    const session = await this.requireOwnerSession(request);
    requireUuid(projectId);
    return this.ownerStatus(session, projectId);
  }

  @Post('acquisition')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async acquisition(
    @Req() request: FastifyRequest,
    @Param('projectId') projectId: string,
    @Body() body: unknown,
  ) {
    const session = await this.requireOwnerSession(request);
    requireUuid(projectId);
    const shape = checkBodyShape(body, ['allowed', 'expectedVersion', 'expectedRevisionId']);
    if (
      !shape.ok ||
      typeof shape.body['allowed'] !== 'boolean' ||
      !Number.isInteger(shape.body['expectedVersion']) ||
      Number(shape.body['expectedVersion']) < 0 ||
      Number(shape.body['expectedVersion']) > 2147483646 ||
      typeof shape.body['expectedRevisionId'] !== 'string'
    ) {
      throw publicationError('validation_error', 'Проверьте разрешение получения.', 400);
    }
    requireUuid(shape.body['expectedRevisionId']);
    try {
      const result = await requirePool(this.pool).query<{ result: OwnerPublicationStatus }>(
        'SELECT project_publication_acquisition_write($1,$2,$3,$4,$5,$6) AS result',
        [
          session.principalId,
          projectId,
          shape.body['allowed'],
          shape.body['expectedVersion'],
          shape.body['expectedRevisionId'],
          session.seatSessionHash,
        ],
      );
      return this.ownerStatusResponse(result.rows[0].result, session);
    } catch (cause) {
      throwPublicationError(cause);
    }
  }

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async publish(
    @Req() request: FastifyRequest,
    @Param('projectId') projectId: string,
    @Body() rawBody: unknown,
  ) {
    const session = await this.requireOwnerSession(request);
    requireUuid(projectId);
    const { metadata, revision } = publicationInput(rawBody);
    try {
      const checked = revision !== undefined;
      const result = await requirePool(this.pool).query<{
        result: OwnerPublicationStatus | null;
      }>(
        checked
          ? 'SELECT public.project_publication_publish_checked($1,$2,$3::jsonb,$4,$5) AS result'
          : session.seatSessionHash
            ? 'SELECT project_publication_publish_seat($1, $2, $3::jsonb, $4) AS result'
            : 'SELECT project_publication_publish($1, $2, $3::jsonb) AS result',
        [
          session.principalId,
          projectId,
          JSON.stringify(metadata),
          ...(checked
            ? [revision, session.seatSessionHash]
            : session.seatSessionHash
              ? [session.seatSessionHash]
              : []),
        ],
      );
      const status = result.rows[0]?.result;
      if (!status) throw publicationError('not_available', 'Проект недоступен.', 404);
      return this.ownerStatusResponse(status, session);
    } catch (cause) {
      throwPublicationCommandError(cause);
    }
  }

  @Delete()
  @Header('Cache-Control', 'no-store')
  async revoke(
    @Req() request: FastifyRequest,
    @Param('projectId') projectId: string,
    @Query('expectedRevisionId') revision?: string,
  ) {
    const session = await this.requireOwnerSession(request);
    requireUuid(projectId);
    const checked = revision !== undefined;
    if (checked) requireUuid(revision);
    try {
      const result = await requirePool(this.pool).query<{ ok: boolean | null }>(
        checked
          ? 'SELECT public.project_publication_revoke_checked($1,$2,$3,$4) AS ok'
          : session.seatSessionHash
            ? 'SELECT project_publication_revoke_seat($1, $2, $3) AS ok'
            : 'SELECT project_publication_revoke($1, $2) AS ok',
        [
          session.principalId,
          projectId,
          ...(checked
            ? [revision, session.seatSessionHash]
            : session.seatSessionHash
              ? [session.seatSessionHash]
              : []),
        ],
      );
      if (result.rows[0]?.ok !== true) {
        throw publicationError('not_available', 'Проект недоступен.', 404);
      }
      return await this.ownerStatus(session, projectId);
    } catch (cause) {
      throwPublicationCommandError(cause);
    }
  }
}
