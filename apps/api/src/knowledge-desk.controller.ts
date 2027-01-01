import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { readKnowledgeMedia, uploadKnowledgeMedia } from './knowledge-media.js';
import { communityRead, communityWrite } from './knowledge-community.js';
import type pg from 'pg';
import type { ActiveContextUseCase } from '@asa-lab/identity';
import { TOKENS, SESSION_COOKIE } from './tokens.js';
import { SeatContextUseCase, STUDENT_SESSION_COOKIE } from './seat-context.js';
import { noteAuthoritativeMutationSession } from './mutation-session-proof.js';
import { publicationError } from './public-projects.errors.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function invalid(): never {
  throw publicationError('validation_error', 'Проверьте данные публикации.', 400);
}
function forbidden(): never {
  throw publicationError('forbidden', 'Действие недоступно.', 403);
}
const feedback: Readonly<Record<string, string>> = {
  rating: 'Для публикации статьи пока не хватает баллов. Ранее сохранённая версия не изменилась.',
  draft_empty: 'Добавьте в черновик заголовок, описание, текст или обложку.',
  publication_incomplete: 'Для публикации нужны заголовок от 3 знаков и текст от 10 знаков.',
  summary_required: 'Для публикации заполните краткое описание.',
  cover_required: 'Для публикации выберите обложку или добавьте изображение в текст.',
  summary_cover_required:
    'Заполните краткое описание и выберите обложку. Вместо отдельной обложки можно добавить изображение в текст.',
};

@Controller('api/knowledge-desk')
export class KnowledgeDeskController {
  constructor(
    @Inject(TOKENS.pool) private readonly pool: pg.Pool | null,
    @Inject(TOKENS.activeContextUseCase) private readonly account: ActiveContextUseCase,
    @Inject(TOKENS.seatContextUseCase) private readonly seats: SeatContextUseCase,
  ) {}
  private async identity(request: FastifyRequest, admin: boolean, mutation: boolean) {
    const seat = Object.prototype.hasOwnProperty.call(request.cookies, STUDENT_SESSION_COOKIE);
    if (seat && admin) forbidden();
    const token = request.cookies[seat ? STUDENT_SESSION_COOKIE : SESSION_COOKIE];
    const context = seat
      ? await this.seats.resolveExisting(token)
      : await this.account.resolve(token);
    if (!context || !token)
      throw publicationError('unauthorized', 'Войдите в аккаунт или класс.', 401);
    if (mutation)
      noteAuthoritativeMutationSession(request, seat ? 'seat-existing' : 'account', token);
    return { id: context.principalId, token };
  }
  private async actor(request: FastifyRequest, admin: boolean, mutation: boolean) {
    return (await this.identity(request, admin, mutation)).id;
  }
  @Get('community/:id')
  @Header('Cache-Control', 'private, no-store')
  async community(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Query() q: Record<string, unknown>,
  ) {
    return communityRead(this.pool, await this.identity(req, id === 'reports', false), id, q);
  }
  @Post('community/:id')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async changeCommunity(
    @Req() req: FastifyRequest,
    @Param('id') id: string,
    @Body() data: unknown,
  ) {
    return communityWrite(this.pool, await this.identity(req, false, true), id, req.query, data);
  }
  private async query(sql: string, params: unknown[], publicItem = false) {
    if (!this.pool) throw publicationError('database_unavailable', 'База данных недоступна.', 503);
    const data = (await this.pool.query<{ result: { error?: string } | null }>(sql, params)).rows[0]
      ?.result;
    if (!data && publicItem) throw publicationError('not_available', 'Публикация недоступна.', 404);
    if (!data) forbidden();
    if (data.error === 'conflict')
      throw publicationError(
        'conflict',
        'Публикация или жалобы изменились. Обновите список и проверьте материал снова.',
        409,
      );
    if (data.error && Object.hasOwn(feedback, data.error))
      throw publicationError(data.error, feedback[data.error]!, 422);
    if (data.error) invalid();
    return data;
  }
  @Post('media/:kind')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async upload(@Req() req: FastifyRequest, @Param('kind') kind: string) {
    if (kind !== 'image' && kind !== 'html' && kind !== 'video') invalid();
    const actor = await this.actor(req, true, true);
    if (!this.pool) throw publicationError('database_unavailable', 'База данных недоступна.', 503);
    return uploadKnowledgeMedia(this.pool, actor, kind, req);
  }
  @Get('media/:id')
  async media(@Req() req: FastifyRequest, @Param('id') id: string, @Res() res: FastifyReply) {
    if (!uuid.test(id)) invalid();
    const actor = await this.actor(req, false, false);
    if (!this.pool) throw publicationError('database_unavailable', 'База данных недоступна.', 503);
    return readKnowledgeMedia(this.pool, actor, id, req, res);
  }
  @Get(':mode')
  @Header('Cache-Control', 'private, no-store')
  async read(
    @Req() req: FastifyRequest,
    @Param('mode') mode: string,
    @Query() q: Record<string, string>,
  ) {
    if (
      !['desk', 'detail', 'mine', 'own', 'status', 'item', 'feed', 'messages', 'settings'].includes(
        mode,
      )
    )
      invalid();
    if (['detail', 'own', 'status', 'item'].includes(mode) && !q.id) invalid();
    if (q.id !== undefined && (typeof q.id !== 'string' || !uuid.test(q.id))) invalid();
    if (q.skip !== undefined && (typeof q.skip !== 'string' || !/^\d{1,7}$/.test(q.skip)))
      invalid();
    if (
      typeof (q.filter ?? '') !== 'string' ||
      typeof (q.search ?? '') !== 'string' ||
      (q.search?.length ?? 0) > 160 ||
      (q.filter?.length ?? 0) > 20
    )
      invalid();
    const actor = await this.actor(
      req,
      ['desk', 'detail', 'mine', 'own', 'settings'].includes(mode),
      false,
    );
    return this.query(
      'SELECT public.knowledge_desk($1,$2,$3,$4,$5,$6) AS result',
      [actor, mode, q.id ?? null, q.filter ?? 'all', q.search?.trim() ?? '', Number(q.skip ?? 0)],
      mode === 'item',
    );
  }
  @Post(':action')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async write(
    @Req() req: FastifyRequest,
    @Param('action') action: string,
    @Body() data: Record<string, unknown>,
  ) {
    if (
      ![
        'create',
        'edit',
        'publish',
        'confirm',
        'withdraw',
        'describe',
        'hide',
        'block',
        'unblock',
        'remove',
        'restore',
        'return',
        'feature',
        'unfeature',
        'report',
        'dismiss',
        'threshold',
        'requirements',
        'appoint',
        'revoke',
      ].includes(action)
    )
      invalid();
    if (!data || typeof data !== 'object' || Array.isArray(data)) invalid();
    if (['threshold', 'requirements', 'appoint', 'revoke'].includes(action)) {
      if (Object.keys(data).length !== (action === 'requirements' ? 2 : 1)) invalid();
      if (action === 'requirements') {
        if (typeof data.requireSummary !== 'boolean' || typeof data.requireCover !== 'boolean')
          invalid();
      } else if (action === 'threshold') {
        if (
          typeof data.threshold !== 'number' ||
          !Number.isSafeInteger(data.threshold) ||
          data.threshold < 0 ||
          data.threshold > 1000000
        )
          invalid();
      } else if (typeof data.id !== 'string' || !uuid.test(data.id)) invalid();
      const actor = await this.actor(req, true, true);
      return this.query('SELECT public.knowledge_command($1,$2,$3,$4,$5) AS result', [
        actor,
        action,
        data.id ?? null,
        null,
        JSON.stringify(data),
      ]);
    }
    const fields = ['id', 'title', 'summary', 'body', 'reason', 'kind', 'cover'];
    if (action === 'create') {
      if (
        data.draftKey !== undefined &&
        (typeof data.draftKey !== 'string' || !/^[0-9a-f]{32}$/.test(data.draftKey))
      )
        invalid();
      fields.push('draftKey');
    }
    if (
      data.cover !== undefined &&
      (!['create', 'describe', 'edit'].includes(action) ||
        typeof data.cover !== 'string' ||
        (data.cover !== '' && !uuid.test(data.cover)))
    )
      invalid();
    if (
      Object.entries(data).some(
        ([k, v]) =>
          k !== 'revision' && (!fields.includes(k) || typeof v !== 'string' || v.includes('\0')),
      )
    )
      invalid();
    if (action !== 'create' && (typeof data.id !== 'string' || !uuid.test(data.id))) invalid();
    if (
      !['create', 'report'].includes(action) &&
      (typeof data.revision !== 'number' ||
        !Number.isInteger(data.revision) ||
        data.revision < 1 ||
        data.revision > 2147483647)
    )
      invalid();
    const actor = await this.actor(req, action !== 'report', true);
    return this.query('SELECT public.knowledge_command($1,$2,$3,$4,$5) AS result', [
      actor,
      action,
      action === 'create' ? null : data.id,
      action === 'create' || action === 'report' ? null : data.revision,
      JSON.stringify(data),
    ]);
  }
}
