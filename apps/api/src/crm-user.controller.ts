import { sendPublicAvatar, type PublicAvatarSource } from './public-avatar.js';
import { soundMime } from './ai-polza-media.js';
import {
  Body,
  Controller,
  Get,
  Header,
  HttpException,
  Inject,
  Param,
  Put,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { PublicScratchPlayerService } from './public-scratch-player.js';
import { validFileName } from './ai-working-files.js';
import { aiModelValid, aiPeriodValid } from '@asa-lab/contracts';
import type { ModuleRegistry } from '@asa-lab/module-sdk';
import { createClassroomFreeElectronicsSimulation } from './public-project-artifact.js';
import { AI_IMAGE_SERVICE } from './ai-image.controller.js';
import type { AiImageService } from './ai-image.service.js';
import { randomBytes } from 'node:crypto';
import { AllowUnverifiedAccount } from './account-verification.guard.js';
import { FixedWindowRateLimiter } from './rate-limit.js';
import { clientAddress } from './client-address.js';
import {
  hashPasswordAsync,
  hashSessionToken,
  isValidPassword,
  verifyPasswordAsync,
  type ActiveContextUseCase,
} from '@asa-lab/identity';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { SESSION_COOKIE, TOKENS } from './tokens.js';
import { parseCatalogQuery } from './admin-user-catalog.js';
import { requireAiSameOrigin } from './ai-access.service.js';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
function invalid(): never {
  throw new HttpException(
    { error: { code: 'validation_error', message: 'Проверьте поля запроса.' } },
    400,
  );
}
function id(value: unknown) {
  if (typeof value !== 'string' || !UUID.test(value)) invalid();
  return value;
}
function text(value: unknown, min: number, max: number) {
  if (typeof value !== 'string' || value.trim().length < min || value.length > max) invalid();
  return value;
}
function sameOrigin(request: FastifyRequest): void {
  try {
    requireAiSameOrigin(request);
  } catch {
    throw new HttpException(
      {
        error: {
          code: 'crm_origin_denied',
          message: 'Изменение разрешено только с сайта ASA Lab.',
        },
      },
      403,
    );
  }
}
export function crmIdentity(kind: unknown, target: unknown, classroom: unknown) {
  if (kind !== 'account' && kind !== 'student') invalid();
  return { kind, target: id(target), classroom: classroom === undefined ? null : id(classroom) };
}
export function crmProfileInput(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const body = value as Record<string, unknown>;
  if (
    Object.keys(body).some(
      (key) => !['version', 'name', 'birthDate', 'country', 'bio', 'reason'].includes(key),
    )
  )
    invalid();
  const birth = body['birthDate'];
  if (birth !== null && (typeof birth !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(birth)))
    invalid();
  if (
    body['country'] !== null &&
    (typeof body['country'] !== 'string' || !/^[A-Z]{2}$/.test(body['country']))
  )
    invalid();
  return {
    version: text(body['version'], 64, 64),
    name: text(body['name'], 1, 120),
    birth: birth as string | null,
    country: body['country'] as string | null,
    bio: text(body['bio'], 0, 2000),
    reason: text(body['reason'], 3, 500),
  };
}

function limited(): never {
  throw new HttpException(
    { error: { code: 'rate_limited', message: 'Слишком много попыток. Попробуйте позже.' } },
    429,
  );
}
function fields(raw: unknown, names: string[]) {
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    Object.keys(raw).some((key) => !names.includes(key))
  )
    invalid();
  return raw as Record<string, unknown>;
}
export function requestPage(raw: unknown) {
  const values = fields(raw, ['kind', 'target', 'from', 'to', 'limit', 'model', 'cursor']);
  const subject =
    values['kind'] !== undefined || values['target'] !== undefined
      ? crmIdentity(values['kind'], values['target'], undefined)
      : null;
  if (
    (values['from'] !== undefined || values['to'] !== undefined) &&
    !aiPeriodValid(values['from'], values['to'])
  )
    invalid();
  if (values['model'] !== undefined && !aiModelValid(values['model'])) invalid();
  const limit = values['limit'] ?? '20';
  if (typeof limit !== 'string' || !['20', '50', '100', '150'].includes(limit)) invalid();
  const cursor = values['cursor'];
  if (cursor !== undefined && typeof cursor !== 'string') invalid();
  try {
    const page = parseCatalogQuery({ cursor, limit: '20' });
    return [
      subject?.kind ?? null,
      subject?.target ?? null,
      values['from'] ?? null,
      values['to'] ?? null,
      values['model'] ?? null,
      Number(limit),
      page.cursor ? JSON.stringify(page.cursor) : null,
    ];
  } catch {
    invalid();
  }
}
@Controller('api/crm/v1')
export class CrmUserController {
  private readonly scratch: PublicScratchPlayerService;
  constructor(
    @Inject(TOKENS.activeContextUseCase) private readonly accounts: ActiveContextUseCase,
    @Inject(TOKENS.pool) private readonly pool: pg.Pool,
    @Inject(AI_IMAGE_SERVICE) private readonly images?: AiImageService,
    @Inject(TOKENS.moduleRegistry) private readonly modules?: ModuleRegistry,
  ) {
    this.scratch = new PublicScratchPlayerService(pool);
  }
  private async actor(request: FastifyRequest) {
    const context = await this.accounts.resolve(request.cookies[SESSION_COOKIE]);
    if (!context)
      throw new HttpException(
        { error: { code: 'unauthorized', message: 'Войдите в аккаунт.' } },
        401,
      );
    return context.principalId;
  }
  private async query<T>(sql: string, args: unknown[]): Promise<T> {
    const client = await this.pool.connect();
    let discard = false;
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout = '8s'");
      const result = await client.query<{ value: T }>(sql, args);
      const value = result.rows[0]?.value;
      if (value === undefined || value === null) throw new Error('CRM_UNAVAILABLE');
      await client.query('COMMIT');
      return value;
    } catch (problem) {
      try {
        await client.query('ROLLBACK');
      } catch {
        discard = true;
      }
      const code = (problem as { code?: string }).code;
      if (code === '54000') limited();
      if (code === 'P0350')
        throw new HttpException(
          {
            error: {
              code: 'crm_chat_busy',
              message: 'Дождитесь завершения активного запроса ИИ. Аккаунт не изменён.',
            },
          },
          409,
        );
      if (code === 'P0345')
        throw new HttpException(
          {
            error: {
              code: 'responsibility',
              message:
                'Сначала передайте активные классы и назначьте другого ответственного за организацию.',
            },
          },
          409,
        );
      if (code === '42501')
        throw new HttpException(
          {
            error: {
              code: 'crm_forbidden',
              message: 'Карточка недоступна в вашей области ответственности.',
            },
          },
          403,
        );
      if (code === '40001')
        throw new HttpException(
          { error: { code: 'crm_conflict', message: 'Данные уже изменились. Обновите карточку.' } },
          409,
        );
      if (['22023', '22007', '22008', '23514'].includes(code ?? '')) invalid();
      throw problem;
    } finally {
      client.release(discard ? true : undefined);
    }
  }
  private readonly supportLimit = new FixedWindowRateLimiter({ limit: 8, windowMs: 300000 });
  private readonly resetLimit = new FixedWindowRateLimiter({ limit: 10, windowMs: 300000 });

  @Put('users/account/:target/access')
  async accountAccess(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('target') target: string,
    @Body() raw: unknown,
  ) {
    sameOrigin(request);
    reply.header('Cache-Control', 'private, no-store');
    const body = fields(raw, ['action', 'version', 'reason', 'confirm', 'password']);
    const action = body['action'],
      version = text(body['version'], 64, 64),
      reason = text(body['reason'], 3, 500).trim();
    if (
      typeof action !== 'string' ||
      !['issue', 'close', 'erase', 'cancel'].includes(action) ||
      !/^[a-f0-9]{64}$/.test(version)
    )
      invalid();
    const confirm = action === 'close' || action === 'erase' ? text(body['confirm'], 1, 64) : null;
    const token = request.cookies[SESSION_COOKIE];
    const actor = await this.accounts.resolve(token);
    if (!token || !actor)
      throw new HttpException(
        { error: { code: 'unauthorized', message: 'Войдите в аккаунт.' } },
        401,
      );
    if (actor.accountId === id(target)) invalid();
    const session = hashSessionToken(token);
    if (!this.supportLimit.consume(actor.principalId).allowed) limited();
    if (action !== 'cancel') {
      const password = text(body['password'], 1, 200);
      const row = (
        await this.pool.query<{ password_hash: string | null }>(
          `SELECT password_hash FROM auth_account_password_context($1,$2) WHERE password_configured`,
          [actor.accountId, session],
        )
      ).rows[0];
      if (!row?.password_hash || !(await verifyPasswordAsync(password, row.password_hash)))
        throw new HttpException(
          {
            error: {
              code: 'confirm_password',
              message:
                'Подтвердите пароль администратора. Если вы входите через MAX, сначала задайте собственный пароль в настройках.',
            },
          },
          400,
        );
    }
    if (action === 'erase') {
      return this.query('SELECT crm_account_erase($1,$2,$3,$4,$5,$6,$7) AS value', [
        actor.principalId,
        target,
        session,
        version,
        confirm,
        reason,
        request.id,
      ]);
    }
    const proof = action === 'issue' ? randomBytes(32).toString('base64url') : null;
    const result = await this.query<{ action: string; expiresAt: string | null }>(
      'SELECT crm_account_access($1,$2,$3,$4,$5,$6,$7,$8,$9) AS value',
      [
        actor.principalId,
        target,
        session,
        action,
        version,
        confirm,
        proof ? hashSessionToken(proof) : null,
        reason,
        request.id,
      ],
    );
    return proof ? { ...result, token: proof } : result;
  }

  @AllowUnverifiedAccount()
  @Post('recover')
  async recover(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Body() raw: unknown,
  ) {
    sameOrigin(request);
    reply.header('Cache-Control', 'private, no-store');
    const body = fields(raw, ['token', 'password']);
    const proof = body['token'],
      password = body['password'];
    if (
      typeof proof !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(proof) ||
      !isValidPassword(password)
    )
      invalid();
    if (!this.resetLimit.consume(clientAddress(request)).allowed) limited();
    const done = await this.query<boolean>('SELECT crm_recover_password($1,$2,$3) AS value', [
      hashSessionToken(proof),
      await hashPasswordAsync(password),
      request.id,
    ]);
    if (!done)
      throw new HttpException(
        { error: { code: 'expired', message: 'Ссылка недействительна или уже использована.' } },
        400,
      );
    return { changed: true };
  }

  @Get('requests')
  async requests(
    @Req() request: FastifyRequest,
    @Query() raw: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'private, no-store');
    const actor = await this.actor(request);
    const page = await this.query<{ items: unknown[]; next: object | null }>(
      'SELECT crm_requests($1,$2,$3,$4,$5,$6,$7,$8,$9) AS value',
      [actor, ...requestPage(raw), request.id],
    );
    return {
      ...page,
      next: page.next ? Buffer.from(JSON.stringify(page.next)).toString('base64url') : null,
    };
  }
  @Get('users/:kind/:target/classes')
  async classes(
    @Req() request: FastifyRequest,
    @Param('kind') kind: string,
    @Param('target') target: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'private, no-store');
    const subject = crmIdentity(kind, target, undefined);
    return this.query('SELECT crm_classes($1,$2,$3,$4) AS value', [
      await this.actor(request),
      subject.kind,
      subject.target,
      request.id,
    ]);
  }
  @Get('users/:kind/:target/avatar')
  async avatar(
    @Req() request: FastifyRequest,
    @Param('kind') kind: string,
    @Param('target') target: string,
    @Res() reply: FastifyReply,
  ) {
    const subject = crmIdentity(kind, target, undefined);
    const image = await this.query<PublicAvatarSource>(
      'SELECT public.crm_avatar($1,$2,$3) AS value',
      [await this.actor(request), subject.kind, subject.target],
    );
    if (!image.dataUrl && !image.builtinKey) {
      // Match the portal's stable choice for accounts without a custom image.
      let hash = 2166136261;
      for (const ch of subject.target) hash = Math.imul(hash ^ (ch.codePointAt(0) ?? 0), 16777619);
      image.builtinKey = 'asa-avatar-' + String(1 + (Math.abs(hash) % 67)).padStart(2, '0');
    }
    return sendPublicAvatar(reply, image);
  }
  @Get('users/:kind/:target/requests/:operation/recording')
  async recording(
    @Req() request: FastifyRequest,
    @Param('kind') kind: string,
    @Param('target') target: string,
    @Param('operation') operation: string,
    @Res() reply: FastifyReply,
  ) {
    const subject = crmIdentity(kind, target, undefined);
    const audio = await this.query<Buffer>(
      'SELECT public.crm_ai_recording($1,$2,$3,$4,$5) AS value',
      [await this.actor(request), subject.kind, subject.target, id(operation), request.id],
    );
    const mime = soundMime(audio);
    if (!mime)
      throw new HttpException(
        { error: { code: 'recording_unavailable', message: 'Запись недоступна.' } },
        404,
      );
    return reply
      .header('Cache-Control', 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cross-Origin-Resource-Policy', 'same-origin')
      .type(mime)
      .send(audio);
  }

  @Get('users/:kind/:target/requests/:operation')
  async readRequest(
    @Req() request: FastifyRequest,
    @Param('kind') kind: string,
    @Param('target') target: string,
    @Param('operation') operation: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'private, no-store');
    const subject = crmIdentity(kind, target, undefined);
    return this.query('SELECT crm_request_read($1,$2,$3,$4,false,$5) AS value', [
      await this.actor(request),
      subject.kind,
      subject.target,
      id(operation),
      request.id,
    ]);
  }
  @Get('users/:kind/:target/requests/:operation/file')
  @Header('Cache-Control', 'private, no-store')
  async requestFile(
    @Req() request: FastifyRequest,
    @Param('kind') kind: string,
    @Param('target') target: string,
    @Param('operation') operation: string,
    @Query('name') name: unknown,
    @Query('version') version: unknown,
  ) {
    const subject = crmIdentity(kind, target, undefined);
    if (
      !validFileName(name) ||
      typeof version !== 'string' ||
      !/^(?:[1-9][0-9]?|100)$/.test(version)
    )
      invalid();
    return this.query('SELECT crm_request_file($1,$2,$3,$4,$5,$6,$7) AS value', [
      await this.actor(request),
      subject.kind,
      subject.target,
      id(operation),
      name,
      Number(version),
      request.id,
    ]);
  }

  @Get('users/:kind/:target/requests/:operation/image')
  async image(
    @Req() request: FastifyRequest,
    @Param('kind') kind: string,
    @Param('target') target: string,
    @Param('operation') operation: string,
    @Res() reply: FastifyReply,
  ) {
    const subject = crmIdentity(kind, target, undefined);
    const read = async () =>
      this.query<{ owner?: string; thread?: string; image?: string }>(
        'SELECT crm_request_read($1,$2,$3,$4,true,$5) AS value',
        [await this.actor(request), subject.kind, subject.target, id(operation), request.id],
      );
    const entry = await read(),
      service = this.images;
    const unavailable = () =>
      new HttpException(
        { error: { code: 'image_unavailable', message: 'Изображение недоступно.' } },
        404,
      );
    if (!service || !entry.owner || !entry.thread || !entry.image) throw unavailable();
    const permit = await service.acquireTransfer(entry.owner).catch(() => {
      throw unavailable();
    });
    try {
      const bytes = await service.bytes(entry.owner, entry.thread, entry.image).catch(() => {
        throw unavailable();
      });
      const fresh = await read();
      if (
        fresh.owner !== entry.owner ||
        fresh.thread !== entry.thread ||
        fresh.image !== entry.image
      )
        throw unavailable();
      return reply
        .header('Cache-Control', 'private, no-store')
        .header('X-Content-Type-Options', 'nosniff')
        .header('Cross-Origin-Resource-Policy', 'same-origin')
        .type('image/png')
        .send(bytes);
    } finally {
      await service.releaseTransfer(entry.owner, permit);
    }
  }

  @Get('users/:kind/:target')
  async card(
    @Req() request: FastifyRequest,
    @Param('kind') kind: string,
    @Param('target') target: string,
    @Query('classroomId') classroom: unknown,
  ) {
    const actor = await this.actor(request),
      subject = crmIdentity(kind, target, classroom);
    return this.query('SELECT crm_card($1,$2,$3,$4,$5) AS value', [
      actor,
      subject.kind,
      subject.target,
      subject.classroom,
      request.id,
    ]);
  }
  @Get('users/:kind/:target/dashboard')
  @Header('Cache-Control', 'private, no-store')
  async dashboard(
    @Req() request: FastifyRequest,
    @Param('kind') kind: string,
    @Param('target') target: string,
    @Query('classroomId') classroom: unknown,
    @Query('from') from?: unknown,
    @Query('to') to?: unknown,
  ) {
    const actor = await this.actor(request),
      subject = crmIdentity(kind, target, classroom);
    if (from !== undefined || to !== undefined) {
      if (!aiPeriodValid(from, to)) invalid();
      return this.query('SELECT crm_user_dashboard($1,$2,$3,$4,$5,$6,$7) AS value', [
        actor,
        subject.kind,
        subject.target,
        subject.classroom,
        request.id,
        from,
        to,
      ]);
    }
    return this.query('SELECT crm_user_dashboard($1,$2,$3,$4,$5) AS value', [
      actor,
      subject.kind,
      subject.target,
      subject.classroom,
      request.id,
    ]);
  }
  @Put('users/:kind/:target/profile')
  async update(
    @Req() request: FastifyRequest,
    @Param('kind') kind: string,
    @Param('target') target: string,
    @Body() body: unknown,
  ) {
    sameOrigin(request);
    const actor = await this.actor(request),
      subject = crmIdentity(kind, target, undefined),
      input = crmProfileInput(body);
    return this.query('SELECT crm_profile_update($1,$2,$3,$4,$5,$6::date,$7,$8,$9,$10) AS value', [
      actor,
      subject.kind,
      subject.target,
      input.version,
      input.name,
      input.birth,
      input.country,
      input.bio,
      input.reason,
      request.id,
    ]);
  }
  @Put('users/account/:target/capability')
  async capability(
    @Req() request: FastifyRequest,
    @Param('target') target: string,
    @Body() raw: unknown,
  ) {
    sameOrigin(request);
    const actor = await this.actor(request);
    id(target);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid();
    const body = raw as Record<string, unknown>;
    if (
      Object.keys(body).some((key) => !['version', 'capability', 'state', 'reason'].includes(key))
    )
      invalid();
    const capability = text(body['capability'], 1, 40),
      state = text(body['state'], 1, 16);
    if (
      !['creator', 'educator', 'registered_student', 'guardian'].includes(capability) ||
      !['verified', 'suspended', 'revoked'].includes(state)
    )
      invalid();
    return this.query('SELECT crm_capability_update($1,$2,$3,$4,$5,$6,$7) AS value', [
      actor,
      target,
      text(body['version'], 64, 64),
      capability,
      state,
      text(body['reason'], 3, 500),
      request.id,
    ]);
  }
  @Get('users/:kind/:target/content')
  async content(
    @Req() request: FastifyRequest,
    @Param('kind') kind: string,
    @Param('target') target: string,
    @Query('classroomId') classroom: unknown,
    @Query('category') category: unknown,
    @Query('cursor') cursor: unknown,
    @Query('module') projectModule?: unknown,
  ) {
    if (
      projectModule !== undefined &&
      (category !== 'projects' ||
        typeof projectModule !== 'string' ||
        !/^[a-z0-9_-]{1,64}$/.test(projectModule))
    )
      invalid();
    const actor = await this.actor(request),
      subject = crmIdentity(kind, target, classroom);
    if (
      typeof category !== 'string' ||
      !['messages', 'projects', 'sessions', 'events'].includes(category)
    )
      invalid();
    let page: ReturnType<typeof parseCatalogQuery>;
    try {
      page = parseCatalogQuery({ limit: '25', cursor: cursor as string | undefined });
    } catch {
      invalid();
    }
    const value = await this.query<{ items: unknown[]; next: object | null }>(
      'SELECT crm_content_named($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9) AS value',
      [
        actor,
        subject.kind,
        subject.target,
        subject.classroom,
        category,
        page.limit,
        page.cursor === null ? null : JSON.stringify(page.cursor),
        request.id,
        projectModule ?? null,
      ],
    );
    return {
      ...value,
      next:
        value.next === null ? null : Buffer.from(JSON.stringify(value.next)).toString('base64url'),
    };
  }
  @Get('users/:kind/:target/projects/:project/scratch-player')
  @Header('Cache-Control', 'private, no-store')
  async scratchPlayer(
    @Req() request: FastifyRequest,
    @Param('kind') kind: string,
    @Param('target') target: string,
    @Param('project') rawProject: string,
    @Query('classroomId') classroom: unknown,
    @Query('versionId') versionId: unknown,
    @Query('revision') expected: unknown,
  ) {
    if (
      typeof expected !== 'string' ||
      !/^[1-9][0-9]{0,9}$/.test(expected) ||
      Number(expected) > 2147483647
    )
      invalid();
    const actor = await this.actor(request),
      subject = crmIdentity(kind, target, classroom),
      project = id(rawProject),
      version = versionId === undefined ? null : id(versionId);
    const saved = await this.query<{
      module: string;
      projectId: string;
      revision: number;
      document: unknown;
    }>('SELECT crm_project_read($1,$2,$3,$4,$5,$6,$7) AS value', [
      actor,
      subject.kind,
      subject.target,
      subject.classroom,
      project,
      version,
      request.id,
    ]);
    if (
      saved.module !== 'blocks' ||
      saved.projectId !== project ||
      saved.revision !== Number(expected)
    )
      invalid();
    return this.scratch.issueCrmReview(
      {
        actor,
        kind: subject.kind === 'student' ? 'student' : 'account',
        target: subject.target,
        classroom: subject.classroom,
        project,
        version,
        revision: saved.revision,
      },
      saved.document,
    );
  }

  @Get('users/:kind/:target/projects/:project/snapshot')
  async projectSnapshot(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Param('kind') kind: string,
    @Param('target') target: string,
    @Param('project') project: string,
    @Query('classroomId') classroom: unknown,
    @Query('revision') rawRevision: unknown,
  ) {
    const actor = await this.actor(request);
    const subject = crmIdentity(kind, target, classroom);
    if (typeof rawRevision !== 'string' || !/^[1-9][0-9]{0,9}$/.test(rawRevision)) invalid();
    const revision = Number(rawRevision);
    if (revision > 2_147_483_647) invalid();
    const result = await this.query<{ contentType?: string; image?: string }>(
      'SELECT crm_project_card_snapshot($1,$2,$3,$4,$5,$6,$7) AS value',
      [actor, subject.kind, subject.target, subject.classroom, id(project), revision, request.id],
    );
    if (
      !result.image ||
      (result.contentType !== 'image/png' && result.contentType !== 'image/webp')
    ) {
      throw new HttpException({ error: { code: 'not_found', message: 'Снимок недоступен.' } }, 404);
    }
    reply
      .header('Cache-Control', 'private, no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .header('Cross-Origin-Resource-Policy', 'same-origin')
      .type(result.contentType);
    return Buffer.from(result.image, 'base64');
  }
  @Get('users/:kind/:target/projects/:project')
  @Header('Cache-Control', 'private, no-store')
  async project(
    @Req() request: FastifyRequest,
    @Param('kind') kind: string,
    @Param('target') target: string,
    @Param('project') project: string,
    @Query('classroomId') classroom: unknown,
    @Query('versionId') version: unknown,
  ) {
    const actor = await this.actor(request),
      subject = crmIdentity(kind, target, classroom);
    const saved = await this.query<{
      projectId: string;
      module: string;
      revision: number;
      document: unknown;
    }>('SELECT crm_project_read($1,$2,$3,$4,$5,$6,$7) AS value', [
      actor,
      subject.kind,
      subject.target,
      subject.classroom,
      id(project),
      version === undefined ? null : id(version),
      request.id,
    ]);
    // This single scoped read selects either the draft or the requested version.
    // A second read of the owner's draft could mix revisions or cross a permission boundary.
    if (saved.module !== 'electronics' || !this.modules) return saved;
    const simulation = createClassroomFreeElectronicsSimulation(
      this.modules,
      saved.document,
      saved.projectId,
      saved.revision,
    );
    return simulation ? { ...saved, electronicsSimulation: simulation } : saved;
  }
  @Put('users/student/:target/status')
  async studentStatus(
    @Req() request: FastifyRequest,
    @Param('target') target: string,
    @Body() raw: unknown,
  ) {
    sameOrigin(request);
    const actor = await this.actor(request);
    id(target);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid();
    const body = raw as Record<string, unknown>;
    if (Object.keys(body).some((key) => !['version', 'status', 'reason'].includes(key))) invalid();
    if (body['status'] !== 'active' && body['status'] !== 'suspended') invalid();
    return this.query('SELECT crm_student_status_update($1,$2,$3,$4,$5,$6) AS value', [
      actor,
      target,
      text(body['version'], 64, 64),
      body['status'],
      text(body['reason'], 3, 500),
      request.id,
    ]);
  }
  @Get('users/student/:target/detail')
  async seatDetail(
    @Req() request: FastifyRequest,
    @Param('target') target: string,
    @Query('classroomId') classroom: unknown,
    @Query('category') category: unknown,
    @Query('cursor') cursor: unknown,
  ) {
    const actor = await this.actor(request),
      subject = crmIdentity('student', target, classroom);
    if (
      !subject.classroom ||
      typeof category !== 'string' ||
      !['notes', 'projects', 'publications', 'ai'].includes(category)
    )
      invalid();
    let page: ReturnType<typeof parseCatalogQuery>;
    try {
      page = parseCatalogQuery({ limit: '25', cursor: cursor as string | undefined });
    } catch {
      invalid();
    }
    const continuation = page.cursor === null ? null : JSON.stringify(page.cursor);
    const value = await this.query<{ items: unknown[]; next: object | null }>(
      category === 'notes'
        ? 'SELECT crm_seat_notes_page($1,$2,$3,$4,$5::jsonb,$6) AS value'
        : 'SELECT crm_seat_history($1,$2,$3,$4,$5,$6::jsonb,$7) AS value',
      category === 'notes'
        ? [actor, target, subject.classroom, page.limit, continuation, request.id]
        : [actor, target, subject.classroom, category, page.limit, continuation, request.id],
    );
    return {
      ...value,
      next:
        value.next === null ? null : Buffer.from(JSON.stringify(value.next)).toString('base64url'),
    };
  }
  @Put('users/student/:target/notes')
  async seatNote(
    @Req() request: FastifyRequest,
    @Param('target') target: string,
    @Body() raw: unknown,
  ) {
    sameOrigin(request);
    const actor = await this.actor(request);
    id(target);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid();
    const body = raw as Record<string, unknown>;
    if (
      Object.keys(body).some((key) => !['classroomId', 'version', 'text', 'reason'].includes(key))
    )
      invalid();
    const value = await this.query<{ items: unknown[]; next: object | null }>(
      'SELECT crm_seat_note_add($1,$2,$3,$4,$5,$6,$7) AS value',
      [
        actor,
        target,
        id(body['classroomId']),
        text(body['version'], 64, 64),
        text(body['text'], 1, 2000),
        text(body['reason'], 3, 500),
        request.id,
      ],
    );
    return {
      ...value,
      next:
        value.next === null ? null : Buffer.from(JSON.stringify(value.next)).toString('base64url'),
    };
  }
}
