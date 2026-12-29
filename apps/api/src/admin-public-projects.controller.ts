import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import type { ActiveContextUseCase } from '@asa-lab/identity';
import type { AdminControlPlaneService } from './admin-control-plane.service.js';
import { SESSION_COOKIE, TOKENS } from './tokens.js';
import { STUDENT_SESSION_COOKIE } from './seat-context.js';
import {
  EDIT_PUBLICATION_CARD,
  publicationAuditReason,
  publicationCardInput,
} from './publication-card-input.js';
import { checkBodyShape } from './validation.js';
import { PublicScratchPlayerService } from './public-scratch-player.js';
import { noteAuthoritativeMutationSession } from './mutation-session-proof.js';
import {
  decideStudentPublicationReview,
  readStudentPublicationReviewArtifact,
  readStudentPublicationReviewQueue,
  readStudentPublicationReviewRaster,
  sendStudentPublicationReviewRaster,
} from './student-publication-review.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function uuid(value: string) {
  if (typeof value !== 'string' || !UUID.test(value)) throw new BadRequestException();
}

function integer(value: unknown, fallback: number, min: number, max: number) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^\d{1,7}$/.test(value)) throw new BadRequestException();
  const parsed = Number(value);
  if (parsed < min || parsed > max) throw new BadRequestException();
  return parsed;
}

@Controller('api/admin/v1/publications')
export class AdminPublicProjectsController {
  private readonly scratchReview: PublicScratchPlayerService;

  constructor(
    @Inject(TOKENS.activeContextUseCase) private readonly activeContext: ActiveContextUseCase,
    @Inject(TOKENS.adminControlPlane) private readonly adminControlPlane: AdminControlPlaneService,
    @Inject(TOKENS.pool) private readonly pool: pg.Pool | null,
  ) {
    this.scratchReview = new PublicScratchPlayerService(pool);
  }

  private async actor(request: FastifyRequest) {
    if (Object.prototype.hasOwnProperty.call(request.cookies, STUDENT_SESSION_COOKIE)) {
      throw new ForbiddenException();
    }
    const context = await this.activeContext.resolve(request.cookies[SESSION_COOKIE]);
    if (!context) throw new UnauthorizedException();
    const access = await this.adminControlPlane.resolveAccess(context);
    if (
      !access.subject.capabilities.some(
        (entry) => entry.capability === 'platform_admin' && entry.state === 'verified',
      )
    )
      throw new ForbiddenException();
    return context.principalId;
  }

  private async query<T extends pg.QueryResultRow>(sql: string, values: unknown[]) {
    if (!this.pool) throw new ServiceUnavailableException();
    try {
      return await this.pool.query<T>(sql, values);
    } catch (failure) {
      // Closed, typed mappings; never return SQL messages or private identifiers.
      const code = (failure as { code?: string }).code;
      if (code === '42501') throw new ForbiddenException();
      if (code === '22023' || code === '22P02') throw new BadRequestException();
      if (code === 'P5P04') throw new NotFoundException();
      if (code === 'P5M09' || code === '40001') throw new ConflictException();
      throw failure;
    }
  }

  private async publicationReviewer(request: FastifyRequest) {
    const actor = await this.actor(request);
    if (!this.pool) throw new ServiceUnavailableException();
    noteAuthoritativeMutationSession(request, 'account', request.cookies[SESSION_COOKIE]);
    return { pool: this.pool, review: { role: 'platform' as const, actor, classroomId: null } };
  }

  @Get('student-requests')
  @Header('Cache-Control', 'private, no-store')
  async studentRequests(@Req() request: FastifyRequest, @Query('offset') offset?: string) {
    const { pool, review } = await this.publicationReviewer(request);
    return readStudentPublicationReviewQueue(pool, review, 50, integer(offset, 0, 0, 10000));
  }

  @Get('student-requests/:requestId/artifact')
  @Header('Cache-Control', 'private, no-store')
  async studentRequestArtifact(
    @Req() request: FastifyRequest,
    @Param('requestId') requestId: string,
  ) {
    const { pool, review } = await this.publicationReviewer(request);
    return readStudentPublicationReviewArtifact(pool, review, requestId);
  }

  @Get('student-requests/:requestId/cover')
  async studentRequestCover(
    @Req() request: FastifyRequest,
    @Param('requestId') requestId: string,
    @Res() reply: FastifyReply,
  ) {
    const { pool, review } = await this.publicationReviewer(request);
    const raster = await readStudentPublicationReviewRaster(pool, review, requestId);
    return sendStudentPublicationReviewRaster(reply, raster);
  }

  @Get('student-requests/:requestId/scratch-player')
  @Header('Cache-Control', 'private, no-store')
  async studentRequestScratchPlayer(
    @Req() request: FastifyRequest,
    @Param('requestId') requestId: string,
  ) {
    const { review } = await this.publicationReviewer(request);
    return this.scratchReview.issueStudentReview(review, requestId);
  }

  @Post('student-requests/:requestId/decision')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async studentRequestDecision(
    @Req() request: FastifyRequest,
    @Param('requestId') requestId: string,
    @Body() raw: unknown,
  ) {
    const { pool, review } = await this.publicationReviewer(request);
    return decideStudentPublicationReview(pool, review, requestId, raw);
  }

  @Get('acquisition')
  @Header('Cache-Control', 'no-store')
  async acquisition(@Req() request: FastifyRequest) {
    const actor = await this.actor(request);
    return (
      await this.query<{ result: unknown }>(
        'SELECT admin_publication_acquisition_read($1) AS result',
        [actor],
      )
    ).rows[0].result;
  }

  @Post('acquisition')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async setAcquisition(@Req() request: FastifyRequest, @Body() body: unknown) {
    const actor = await this.actor(request);
    const shape = checkBodyShape(body, ['enabled', 'expectedVersion', 'reason']);
    if (
      !shape.ok ||
      typeof shape.body['enabled'] !== 'boolean' ||
      !Number.isInteger(shape.body['expectedVersion']) ||
      Number(shape.body['expectedVersion']) < 0 ||
      Number(shape.body['expectedVersion']) > 2147483646 ||
      typeof request.id !== 'string' ||
      !request.id.trim() ||
      request.id.length > 128
    )
      throw new BadRequestException();
    return (
      await this.query<{ result: unknown }>(
        'SELECT admin_publication_acquisition_write($1,$2,$3,$4,$5) AS result',
        [
          actor,
          shape.body['enabled'],
          shape.body['expectedVersion'],
          publicationAuditReason(
            shape.body['reason'],
            shape.body['enabled']
              ? 'Получение публичных проектов разрешено'
              : 'Получение публичных проектов запрещено',
          ),
          request.id,
        ],
      )
    ).rows[0].result;
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(
    @Req() request: FastifyRequest,
    @Query('offset') offset?: string,
    @Query('limit') limit?: string,
    @Query('q') query?: string,
    @Query('filter') filter?: string,
  ) {
    const actor = await this.actor(request);
    if (
      (query !== undefined && (typeof query !== 'string' || query.length > 120)) ||
      (filter !== undefined &&
        !['all', 'visible', 'hidden', 'unavailable', 'removed'].includes(filter))
    )
      throw new BadRequestException();
    const page = [actor, integer(offset, 0, 0, 1000000), integer(limit, 25, 1, 50)];
    const filtered = query !== undefined || filter !== undefined;
    const result = await this.query<{ result: unknown }>(
      filtered
        ? 'SELECT public.admin_publications_filtered($1,$2,$3,$4,$5) AS result'
        : 'SELECT public.admin_publications_with_reactions($1,$2,$3) AS result',
      filtered ? [...page, query?.trim() ?? '', filter ?? 'all'] : page,
    );
    const publications = result.rows[0]?.result;
    if (!publications) throw new NotFoundException();
    return publications;
  }

  @Put(':publicationId/card')
  @Header('Cache-Control', 'private, no-store')
  async card(
    @Req() request: FastifyRequest,
    @Param('publicationId') publicationId: string,
    @Body() body: unknown,
  ) {
    const actor = await this.actor(request);
    noteAuthoritativeMutationSession(request, 'account', request.cookies[SESSION_COOKIE]);
    uuid(publicationId);
    const input = publicationCardInput(body, request.id, 'admin');
    const result = await this.query<{ result: { revisionId: string } | null }>(
      EDIT_PUBLICATION_CARD,
      [
        actor,
        publicationId,
        input.revision,
        input.version,
        JSON.stringify(input.metadata),
        true,
        input.reason,
        request.id,
      ],
    );
    const card = result.rows[0]?.result;
    if (!card) throw new NotFoundException();
    return card;
  }

  @Post(':publicationId/remove')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async remove(
    @Req() request: FastifyRequest,
    @Param('publicationId') publicationId: string,
    @Body() body: unknown,
  ) {
    const actor = await this.actor(request);
    noteAuthoritativeMutationSession(request, 'account', request.cookies[SESSION_COOKIE]);
    uuid(publicationId);
    const input = publicationCardInput(body, request.id, 'remove');
    const result = await this.query<{ result: unknown }>(
      'SELECT public.admin_publication_remove($1,$2,$3,$4,$5,$6) AS result',
      [actor, publicationId, input.revision, input.version, input.reason, request.id],
    );
    const removed = result.rows[0]?.result;
    if (!removed) throw new NotFoundException();
    return removed;
  }

  @Post(':publicationId/reactions')
  @Header('Cache-Control', 'private, no-store')
  async reactions(
    @Req() request: FastifyRequest,
    @Param('publicationId') publicationId: string,
    @Body() body: unknown,
  ) {
    const actor = await this.actor(request);
    uuid(publicationId);
    const shape = checkBodyShape(body, [
      'enabled',
      'reason',
      'expectedVersion',
      'expectedRevisionId',
    ]);
    if (!shape.ok) throw new BadRequestException();
    const { enabled, reason, expectedVersion, expectedRevisionId } = shape.body;
    if (
      typeof enabled !== 'boolean' ||
      typeof expectedVersion !== 'number' ||
      !Number.isInteger(expectedVersion) ||
      expectedVersion < 0 ||
      expectedVersion > 2147483646 ||
      typeof expectedRevisionId !== 'string' ||
      typeof request.id !== 'string' ||
      !request.id.trim() ||
      request.id.length > 128
    ) {
      throw new BadRequestException();
    }
    uuid(expectedRevisionId);
    const result = await this.query<{ result: unknown }>(
      'SELECT public.admin_publication_reactions_write($1,$2,$3,$4,$5,$6,$7) AS result',
      [
        actor,
        publicationId,
        enabled,
        expectedVersion,
        expectedRevisionId,
        publicationAuditReason(reason, enabled ? 'Реакции разрешены' : 'Реакции запрещены'),
        request.id,
      ],
    );
    return result.rows[0].result;
  }

  @Get(':publicationId/image')
  @Header('Cache-Control', 'no-store')
  async image(
    @Req() request: FastifyRequest,
    @Param('publicationId') publicationId: string,
    @Res({ passthrough: false }) reply: FastifyReply,
  ) {
    const actor = await this.actor(request);
    uuid(publicationId);
    const result = await this.query<{ image: Buffer; content_type: string }>(
      'SELECT * FROM public.admin_publication_image($1,$2)',
      [actor, publicationId],
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException();
    return reply
      .header('Cache-Control', 'no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .type(row.content_type)
      .send(row.image);
  }

  private async transition(
    request: FastifyRequest,
    publicationId: string,
    body: unknown,
    hidden: boolean,
  ) {
    const actor = await this.actor(request);
    uuid(publicationId);
    const shape = checkBodyShape(body, ['reason', 'expectedVersion', 'expectedRevisionId']);
    if (!shape.ok) throw new BadRequestException();
    const reason = publicationAuditReason(
      shape.body['reason'],
      hidden ? 'Публикация скрыта администратором' : 'Публикация восстановлена администратором',
    );
    const expectedVersion = shape.body['expectedVersion'];
    if (
      typeof expectedVersion !== 'number' ||
      !Number.isInteger(expectedVersion) ||
      expectedVersion < 0 ||
      expectedVersion > 2147483646
    ) {
      throw new BadRequestException();
    }
    const expectedRevisionId = shape.body['expectedRevisionId'];
    if (typeof expectedRevisionId !== 'string') throw new BadRequestException();
    uuid(expectedRevisionId);
    if (typeof request.id !== 'string' || !request.id.trim() || request.id.length > 128) {
      throw new BadRequestException();
    }
    const result = await this.query<{ result: unknown }>(
      'SELECT public.admin_publication_transition($1,$2,$3,$4,$5,$6,$7) AS result',
      [actor, publicationId, hidden, reason, request.id, expectedVersion, expectedRevisionId],
    );
    return result.rows[0].result;
  }

  @Post(':publicationId/featured')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async featured(
    @Req() request: FastifyRequest,
    @Param('publicationId') publicationId: string,
    @Body() body: unknown,
  ) {
    const actor = await this.actor(request);
    uuid(publicationId);
    const shape = checkBodyShape(body, [
      'featured',
      'expectedVersion',
      'expectedRevisionId',
      'expectedModerationVersion',
      'expectedLifecycleVersion',
    ]);
    if (!shape.ok || typeof shape.body['featured'] !== 'boolean') {
      throw new BadRequestException();
    }
    const expectedVersion = shape.body['expectedVersion'];
    const expectedModerationVersion = shape.body['expectedModerationVersion'];
    const expectedLifecycleVersion = shape.body['expectedLifecycleVersion'];
    if (
      typeof expectedVersion !== 'number' ||
      !Number.isInteger(expectedVersion) ||
      expectedVersion < 0 ||
      expectedVersion > 2147483646 ||
      typeof expectedModerationVersion !== 'number' ||
      !Number.isInteger(expectedModerationVersion) ||
      expectedModerationVersion < 0 ||
      expectedModerationVersion > 2147483646 ||
      typeof expectedLifecycleVersion !== 'number' ||
      !Number.isInteger(expectedLifecycleVersion) ||
      expectedLifecycleVersion < 0 ||
      expectedLifecycleVersion > 2147483646
    ) {
      throw new BadRequestException();
    }
    const expectedRevisionId = shape.body['expectedRevisionId'];
    if (typeof expectedRevisionId !== 'string') throw new BadRequestException();
    uuid(expectedRevisionId);
    if (typeof request.id !== 'string' || !request.id.trim() || request.id.length > 128) {
      throw new BadRequestException();
    }
    const result = await this.query<{ result: unknown }>(
      'SELECT public.admin_publication_feature_set($1,$2,$3,$4,$5,$6,$7,$8) AS result',
      [
        actor,
        publicationId,
        shape.body['featured'],
        request.id,
        expectedVersion,
        expectedRevisionId,
        expectedModerationVersion,
        expectedLifecycleVersion,
      ],
    );
    return result.rows[0].result;
  }

  @Post(':publicationId/pin')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async pin(
    @Req() request: FastifyRequest,
    @Param('publicationId') publicationId: string,
    @Body() body: unknown,
  ) {
    const actor = await this.actor(request);
    uuid(publicationId);
    const shape = checkBodyShape(body, [
      'pinned',
      'expectedVersion',
      'expectedRevisionId',
      'expectedModerationVersion',
      'expectedLifecycleVersion',
    ]);
    if (!shape.ok || typeof shape.body['pinned'] !== 'boolean') {
      throw new BadRequestException();
    }
    const expectedVersion = shape.body['expectedVersion'];
    const expectedModerationVersion = shape.body['expectedModerationVersion'];
    const expectedLifecycleVersion = shape.body['expectedLifecycleVersion'];
    if (
      typeof expectedVersion !== 'number' ||
      !Number.isInteger(expectedVersion) ||
      expectedVersion < 0 ||
      expectedVersion > 2147483646 ||
      typeof expectedModerationVersion !== 'number' ||
      !Number.isInteger(expectedModerationVersion) ||
      expectedModerationVersion < 0 ||
      expectedModerationVersion > 2147483646 ||
      typeof expectedLifecycleVersion !== 'number' ||
      !Number.isInteger(expectedLifecycleVersion) ||
      expectedLifecycleVersion < 0 ||
      expectedLifecycleVersion > 2147483646
    ) {
      throw new BadRequestException();
    }
    const expectedRevisionId = shape.body['expectedRevisionId'];
    if (typeof expectedRevisionId !== 'string') throw new BadRequestException();
    uuid(expectedRevisionId);
    if (typeof request.id !== 'string' || !request.id.trim() || request.id.length > 128) {
      throw new BadRequestException();
    }
    const result = await this.query<{ result: unknown }>(
      'SELECT public.admin_publication_pin_set($1,$2,$3,$4,$5,$6,$7,$8) AS result',
      [
        actor,
        publicationId,
        shape.body['pinned'],
        request.id,
        expectedVersion,
        expectedRevisionId,
        expectedModerationVersion,
        expectedLifecycleVersion,
      ],
    );
    return result.rows[0].result;
  }

  @Post(':publicationId/hide')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async hide(
    @Req() request: FastifyRequest,
    @Param('publicationId') id: string,
    @Body() body: unknown,
  ) {
    return this.transition(request, id, body, true);
  }

  @Post(':publicationId/restore')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async restore(
    @Req() request: FastifyRequest,
    @Param('publicationId') id: string,
    @Body() body: unknown,
  ) {
    return this.transition(request, id, body, false);
  }
}
