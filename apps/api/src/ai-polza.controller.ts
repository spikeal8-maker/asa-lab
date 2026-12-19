import {
  Body,
  Controller,
  Get,
  Header,
  HttpException,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Req,
  Res,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ActiveContextUseCase } from '@asa-lab/identity';
import type { SeatContextUseCase } from './seat-context.js';
import { SESSION_COOKIE, TOKENS } from './tokens.js';
import { AdminControlPlaneService } from './admin-control-plane.service.js';
import {
  AiAccessService,
  aiRequestActor,
  aiSeatSelector,
  requireAiSameOrigin,
} from './ai-access.service.js';
import { AiPolzaError, AiPolzaService } from './ai-polza.service.js';
import { MediaError } from './ai-polza-media.js';

export const AI_POLZA_SERVICE = 'AI_POLZA_SERVICE';

async function safe<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof AiPolzaError || error instanceof MediaError)
      throw new HttpException(
        { error: { code: error.code, message: error.message } },
        error.status,
      );
    throw error;
  }
}

@Controller('api/admin/v1/ai/polza')
export class AdminPolzaController {
  constructor(
    @Inject(TOKENS.activeContextUseCase) private readonly active: ActiveContextUseCase,
    @Inject(TOKENS.adminControlPlane) private readonly control: AdminControlPlaneService,
    @Inject(AI_POLZA_SERVICE) private readonly polza: AiPolzaService,
  ) {}

  private async actor(request: FastifyRequest): Promise<string> {
    const context = await this.active.resolve(request.cookies[SESSION_COOKIE]);
    if (!context) throw new AiPolzaError('ai_session_required', 401, 'Войдите в аккаунт.');
    const access = await this.control.resolveAccess(context);
    if (
      !access.scopes.some((scope) => scope.kind === 'platform' && scope.role === 'platform_admin')
    )
      throw new AiPolzaError(
        'ai_polza_denied',
        403,
        'Настройки доступны администратору платформы.',
      );
    return context.principalId;
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  get(@Req() request: FastifyRequest) {
    return safe(async () => this.polza.admin(await this.actor(request)));
  }

  @Put()
  @Header('Cache-Control', 'private, no-store')
  save(@Req() request: FastifyRequest, @Body() body: unknown) {
    return safe(async () => {
      requireAiSameOrigin(request);
      return this.polza.save(await this.actor(request), body);
    });
  }

  @Get('models')
  @Header('Cache-Control', 'private, no-store')
  models(@Req() request: FastifyRequest) {
    return safe(async () => this.polza.catalog(await this.actor(request)));
  }
  @Post('models/refresh')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  refreshModels(@Req() request: FastifyRequest) {
    return safe(async () => {
      requireAiSameOrigin(request);
      return this.polza.refreshCatalog(await this.actor(request));
    });
  }
  @Put('models')
  @Header('Cache-Control', 'private, no-store')
  selectModels(@Req() request: FastifyRequest, @Body() body: unknown) {
    return safe(async () => {
      requireAiSameOrigin(request);
      return this.polza.selectModels(await this.actor(request), body);
    });
  }

  @Post('check')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  check(@Req() request: FastifyRequest) {
    return safe(async () => {
      requireAiSameOrigin(request);
      return this.polza.check(await this.actor(request));
    });
  }
}

@Controller('api/ai')
export class AiSttController {
  constructor(
    @Inject(TOKENS.activeContextUseCase) private readonly active: ActiveContextUseCase,
    @Inject(TOKENS.seatContextUseCase) private readonly seats: SeatContextUseCase,
    @Inject(TOKENS.aiAccessService) private readonly access: AiAccessService,
    @Inject(AI_POLZA_SERVICE) private readonly polza: AiPolzaService,
  ) {}

  private async owner(request: FastifyRequest): Promise<{ owner: string; allowed: boolean }> {
    const actor = await aiRequestActor(request, this.active, this.seats);
    const owner = await this.access.owner(actor, aiSeatSelector(request));
    const admission = await this.access.admission(owner);
    return { owner, allowed: admission.canGenerate };
  }

  @Get('media/models')
  @Header('Cache-Control', 'private, no-store')
  mediaModels(@Req() req: FastifyRequest) {
    return safe(async () => ((await this.owner(req)).allowed ? this.polza.mediaModels() : []));
  }
  @Get('threads/:thread/media')
  @Header('Cache-Control', 'private, no-store')
  mediaHistory(@Req() req: FastifyRequest, @Param('thread') thread: string) {
    return safe(async () => this.polza.mediaHistory((await this.owner(req)).owner, thread));
  }
  @Get('threads/:thread/media/:id/recording')
  @Header('Cache-Control', 'private, no-store')
  recording(@Req() req: FastifyRequest, @Param('thread') thread: string, @Param('id') id: string) {
    return safe(async () => this.polza.recording((await this.owner(req)).owner, thread, id));
  }
  @Post('threads/:thread/media')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  mediaCreate(@Req() req: FastifyRequest, @Param('thread') thread: string, @Body() body: unknown) {
    return safe(async () => {
      requireAiSameOrigin(req);
      const { owner, allowed } = await this.owner(req);
      if (!allowed)
        throw new MediaError('media_denied', 403, 'Генерация запрещена для этого профиля.');
      return this.polza.submitMedia(owner, thread, body);
    });
  }
  @Post('threads/:thread/media/:id/status')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  mediaPoll(@Req() req: FastifyRequest, @Param('thread') thread: string, @Param('id') id: string) {
    return safe(async () => {
      requireAiSameOrigin(req);
      return this.polza.pollMedia((await this.owner(req)).owner, thread, id);
    });
  }

  @Get('stt/status')
  @Header('Cache-Control', 'private, no-store')
  status(@Req() request: FastifyRequest) {
    return safe(async () => {
      const access = await this.owner(request);
      const config = await this.polza.status();
      return { ...config, enabled: config.enabled && access.allowed };
    });
  }

  @Post('stt/transcribe')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  transcribe(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Body() body: unknown,
  ) {
    return safe(async () => {
      requireAiSameOrigin(request);
      const access = await this.owner(request);
      if (!access.allowed)
        throw new AiPolzaError('ai_stt_denied', 403, 'Голосовой ввод недоступен в этом чате.');
      const controller = new AbortController();
      const onDisconnect = () => controller.abort();
      reply.raw.once('close', onDisconnect);
      try {
        return await this.polza.transcribe(access.owner, body, controller.signal, async () => {
          // The owner/Seat authorization may have been revoked while waiting.
          const current = await this.owner(request);
          if (!current.allowed || current.owner !== access.owner)
            throw new AiPolzaError('ai_stt_denied', 403, 'Доступ к голосовому вводу изменился.');
        });
      } finally {
        reply.raw.off('close', onDisconnect);
      }
    });
  }
}
