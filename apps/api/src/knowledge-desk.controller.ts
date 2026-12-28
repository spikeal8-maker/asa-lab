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
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import type pg from 'pg';
import type { ActiveContextUseCase } from '@asa-lab/identity';
import { TOKENS, SESSION_COOKIE } from './tokens.js';
import { SeatContextUseCase, STUDENT_SESSION_COOKIE } from './seat-context.js';
import { noteAuthoritativeMutationSession } from './mutation-session-proof.js';
import { publicationError } from './public-projects.errors.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function invalid(): never {
  throw publicationError('validation_error', 'Проверьте поля публикации и причину решения.', 400);
}
function forbidden(): never {
  throw publicationError('forbidden', 'Действие недоступно.', 403);
}

@Controller('api/knowledge-desk')
export class KnowledgeDeskController {
  constructor(
    @Inject(TOKENS.pool) private readonly pool: pg.Pool | null,
    @Inject(TOKENS.activeContextUseCase) private readonly account: ActiveContextUseCase,
    @Inject(TOKENS.seatContextUseCase) private readonly seats: SeatContextUseCase,
  ) {}
  private async actor(request: FastifyRequest, admin: boolean, mutation: boolean) {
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
    return context.principalId;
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
    if (data.error) invalid();
    return data;
  }
  @Get(':mode')
  @Header('Cache-Control', 'private, no-store')
  async read(
    @Req() req: FastifyRequest,
    @Param('mode') mode: string,
    @Query() q: Record<string, string>,
  ) {
    if (!['desk', 'detail', 'mine', 'own', 'status', 'item', 'feed', 'messages'].includes(mode))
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
    const actor = await this.actor(req, ['desk', 'detail', 'mine', 'own'].includes(mode), false);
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
      ].includes(action)
    )
      invalid();
    if (!data || typeof data !== 'object' || Array.isArray(data)) invalid();
    const fields = ['id', 'title', 'summary', 'body', 'reason', 'kind'];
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
