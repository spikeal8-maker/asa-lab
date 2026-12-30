import { changed, readOnChange, readInbox, observeGame, resolveGameSeat } from './game-change';
import {
  Body,
  Catch,
  Controller,
  Get,
  Header,
  Headers,
  HttpException,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseFilters,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { hashSessionToken, type ActiveContextUseCase } from '@asa-lab/identity';
import {
  ChessNetworkError,
  ChessNetworkService,
  type ChessNetworkSource,
  type NetworkInviteInput,
} from '@asa-lab/games';
import type { ChessNetworkAction, ChessNetworkScope } from '@asa-lab/contracts';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { SeatContextUseCase, STUDENT_SESSION_COOKIE } from './seat-context.js';
import { SESSION_COOKIE, TOKENS } from './tokens.js';
import { checkBodyShape, checkIdempotencyKey } from './validation.js';
import { noteAuthoritativeMutationSession } from './mutation-session-proof.js';

function reject(status: number, code: string, message: string): never {
  throw new HttpException({ error: { code, message } }, status);
}
function body(value: unknown, keys: string[]): Record<string, unknown> {
  const checked = checkBodyShape(value, keys);
  if (!checked.ok) reject(400, 'INVALID_COMMAND', 'Некорректный запрос.');
  return checked.body;
}
function version(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
    reject(400, 'INVALID_COMMAND', 'Некорректная версия.');
  return value;
}
function key(value: unknown): string {
  const checked = checkIdempotencyKey(value);
  if (!checked.ok) reject(400, 'INVALID_COMMAND', 'Отсутствует идентификатор команды.');
  return checked.key;
}
const scopes: readonly string[] = ['classroom', 'school', 'platform'];
const actions: readonly string[] = ['move', 'resign', 'draw-offer', 'draw-accept', 'draw-decline'];

/** Public Games projection only; the legacy Chess Live protocol stays unchanged. */
@Catch(HttpException)
export class ChessNetworkErrorFilter implements ExceptionFilter {
  catch(exception: HttpException, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const request = http.getRequest<FastifyRequest>();
    const reply = http.getResponse<FastifyReply>();
    const raw = exception.getResponse() as { error?: { code?: string; message?: string } };
    const internal = raw.error?.code;
    const aliases: Record<string, [string, number]> = {
      INVALID_COMMAND: ['VALIDATION_FAILED', 400],
      ILLEGAL_MOVE: ['GAME_COMMAND_REJECTED', 422],
      NOT_YOUR_TURN: ['GAME_COMMAND_REJECTED', 422],
      INVALID_STATE: ['STATE_CONFLICT', 409],
      session_conflict: ['STATE_CONFLICT', 409],
      POLICY_DENIED: ['FORBIDDEN', 403],
      INVITE_EXPIRED: ['INVITE_EXPIRED', 410],
    };
    const publicCodes = new Set([
      'UNAUTHORIZED',
      'FORBIDDEN',
      'NOT_FOUND',
      'VALIDATION_FAILED',
      'IDEMPOTENCY_CONFLICT',
      'VERSION_CONFLICT',
      'STATE_CONFLICT',
      'MATCH_FINISHED',
      'INVITE_EXPIRED',
      'GAME_COMMAND_REJECTED',
      'ADMISSION_DISABLED',
      'RATE_LIMITED',
      'UNAVAILABLE',
    ]);
    const httpStatus = exception.getStatus();
    const fallback =
      httpStatus === 401
        ? 'UNAUTHORIZED'
        : httpStatus === 403
          ? 'FORBIDDEN'
          : httpStatus === 404
            ? 'NOT_FOUND'
            : httpStatus === 429
              ? 'RATE_LIMITED'
              : httpStatus >= 500
                ? 'UNAVAILABLE'
                : httpStatus === 409
                  ? 'STATE_CONFLICT'
                  : 'VALIDATION_FAILED';
    const [code, status] = aliases[internal ?? ''] ?? [
      internal && publicCodes.has(internal) ? internal : fallback,
      httpStatus,
    ];
    // All Games rate windows are one minute; this is a conservative known bound.
    if (code === 'RATE_LIMITED') reply.header('Retry-After', '60');
    reply.status(status).send({
      error: { code, message: raw.error?.message ?? 'Запрос отклонён.', requestId: request.id },
    });
  }
}

@Controller('api/games')
@UseFilters(ChessNetworkErrorFilter)
export class ChessNetworkController {
  private readonly service: ChessNetworkService | null;
  constructor(
    @Inject(TOKENS.activeContextUseCase) private readonly accounts: ActiveContextUseCase,
    @Inject(TOKENS.seatContextUseCase) private readonly seats: SeatContextUseCase,
    @Inject(TOKENS.pool) pool: pg.Pool | null,
  ) {
    this.service = pool ? new ChessNetworkService(pool) : null;
  }

  private async source(request: FastifyRequest, inbox = false): Promise<ChessNetworkSource> {
    if (!this.service) reject(503, 'UNAVAILABLE', 'Сервер сетевых шахмат недоступен.');
    const hasSeat = Object.prototype.hasOwnProperty.call(request.cookies, STUDENT_SESSION_COOKIE);
    if (hasSeat && request.cookies[SESSION_COOKIE])
      reject(409, 'session_conflict', 'Обнаружены два входа. Войдите заново.');
    if (hasSeat) {
      const token = request.cookies[STUDENT_SESSION_COOKIE];
      const sessionHash = token
        ? await resolveGameSeat(this.seats, token, inbox ? 'chess' : undefined)
        : null;
      if (!token || !sessionHash) reject(401, 'UNAUTHORIZED', 'Войдите в класс заново.');
      noteAuthoritativeMutationSession(request, 'seat-legacy', token);
      return {
        kind: 'student_seat',
        sessionHash,
        observe: observeGame(request),
      };
    }
    const token = request.cookies[SESSION_COOKIE];
    if (!token || !(await this.accounts.resolve(token)))
      reject(401, 'UNAUTHORIZED', 'Войдите в ASA.');
    noteAuthoritativeMutationSession(request, 'account', token);
    return { kind: 'account', sessionHash: hashSessionToken(token), observe: observeGame(request) };
  }
  private async run<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof ChessNetworkError) reject(error.status, error.code, error.message);
      throw error;
    }
  }
  @Post('bot-win')
  @Header('Cache-Control', 'private, no-store')
  async botWin(@Req() request: FastifyRequest, @Body() raw: unknown) {
    const source = await this.source(request);
    const { game, bot, first, moves, owner } = body(raw, [
      'game',
      'bot',
      'first',
      'moves',
      'owner',
    ]);
    if (
      (owner !== undefined && typeof owner !== 'string') ||
      (game !== 'chess' && game !== 'checkers') ||
      typeof bot !== 'string' ||
      bot.length > 60 ||
      typeof first !== 'boolean' ||
      !Array.isArray(moves) ||
      moves.length < 3 ||
      moves.length > 512 ||
      moves.some(
        (move) =>
          typeof move !== 'string' ||
          !(
            game === 'chess' ? /^[a-h][1-8][a-h][1-8][qrbn]?$/ : /^[a-h][1-8](?:-[a-h][1-8]){1,12}$/
          ).test(move),
      )
    )
      reject(400, 'INVALID_COMMAND', 'Неверная запись партии.');
    return this.run(() => this.service!.botWin(source, { game, bot, first, moves }, owner));
  }

  @Get('name-policy/:id')
  @Header('Cache-Control', 'private, no-store')
  async namePolicy(@Req() request: FastifyRequest, @Param('id') id: string) {
    const source = await this.source(request);
    return this.run(() => this.service!.namePolicy(source, id));
  }
  @Put('name-policy/:id')
  async saveNamePolicy(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Body() raw: unknown,
  ) {
    const source = await this.source(request);
    const { enabled, version } = body(raw, ['enabled', 'version']);
    if (
      typeof enabled !== 'boolean' ||
      typeof version !== 'number' ||
      !Number.isSafeInteger(version) ||
      version < 0
    )
      reject(400, 'INVALID_COMMAND', 'Проверьте настройки.');
    return this.run(() => this.service!.namePolicy(source, id, enabled, version));
  }
  @Put('profile/:game')
  async renamePlayer(
    @Req() request: FastifyRequest,
    @Param('game') game: string,
    @Body() raw: unknown,
  ) {
    const source = await this.source(request);
    const { nickname } = body(raw, ['nickname']);
    if (
      !['chess', 'checkers', 'schulte', 'memory'].includes(game) ||
      typeof nickname !== 'string' ||
      (nickname !== '' && !/^[а-яёa-z0-9_-]{2,20}$/iu.test(nickname))
    )
      reject(400, 'INVALID_COMMAND', 'Проверьте ник.');
    return this.run(() => this.service!.renamePlayer(source, game, nickname));
  }
  @Get('match-honors/:game/:id')
  @Header('Cache-Control', 'private, no-store')
  async matchHonors(
    @Req() request: FastifyRequest,
    @Param('game') game: string,
    @Param('id') id: string,
  ) {
    const source = await this.source(request);
    if (game !== 'chess' && game !== 'checkers') reject(400, 'INVALID_COMMAND', 'Проверьте игру.');
    return this.run(() => this.service!.matchHonors(source, game, id));
  }
  @Get('avatar-honors')
  @Header('Cache-Control', 'private, no-store')
  async avatarHonors(@Req() request: FastifyRequest, @Query('classroom') classroom?: string) {
    const source = await this.source(request);
    return this.run(() => this.service!.avatarHonors(source, classroom));
  }
  @Get('champions/:game')
  @Header('Cache-Control', 'private, no-store')
  async champions(
    @Req() request: FastifyRequest,
    @Param('game') game: string,
    @Query('scope') scope: string,
    @Query('size') rawSize?: string,
    @Query('days') rawDays?: string,
    @Query('classroom') classroom?: string,
  ) {
    const source = await this.source(request);
    const size = Number(rawSize ?? 5);
    const days = Number(rawDays ?? 30);
    if (days !== 7 && days !== 30) reject(400, 'INVALID_COMMAND', 'Некорректный период.');
    if (
      (game === 'memory' && size !== 5) ||
      !(game === 'schulte' ? [3, 4, 5, 6, 7, 8] : [3, 4, 5, 6]).includes(size) ||
      !['chess', 'checkers', 'schulte', 'memory', 'chess-bots', 'checkers-bots'].includes(game) ||
      !scopes.includes(scope)
    )
      reject(400, 'INVALID_COMMAND', 'Проверьте игру и круг игроков.');
    return this.run(() => this.service!.champions(source, game, scope, size, days, classroom));
  }

  @Post('memory/round')
  @Header('Cache-Control', 'private, no-store')
  async memory(@Req() request: FastifyRequest, @Body() raw: unknown) {
    const source = await this.source(request);
    const { scope, token, answer } = body(raw, ['scope', 'token', 'answer']);
    if (typeof scope !== 'string' || !scopes.includes(scope))
      reject(400, 'INVALID_COMMAND', 'Проверьте круг игроков.');
    if (token === undefined && answer === undefined)
      return this.run(() => this.service!.memory(source, scope));
    if (typeof token !== 'string' || typeof answer !== 'string' || !/^[0-9]{3,18}$/.test(answer))
      reject(400, 'INVALID_COMMAND', 'Проверьте ответ.');
    return this.run(() => this.service!.memory(source, scope, token, answer));
  }

  @Post('schulte/round')
  @Header('Cache-Control', 'private, no-store')
  async schulte(@Req() request: FastifyRequest, @Body() raw: unknown) {
    const source = await this.source(request);
    const input = body(raw, ['scope', 'token', 'steps', 'size', 'localMs', 'owner']);
    const { scope, token, steps, size = 5, localMs, owner } = input;
    if (owner !== undefined && typeof owner !== 'string')
      reject(400, 'INVALID_COMMAND', 'Проверьте игрока.');
    if (typeof size !== 'number' || ![3, 4, 5, 6, 7, 8].includes(size))
      reject(400, 'INVALID_COMMAND', 'Неверный размер поля.');
    if (typeof scope !== 'string' || !scopes.includes(scope))
      reject(400, 'INVALID_COMMAND', 'Проверьте круг игроков.');
    if (
      localMs !== undefined &&
      (typeof localMs !== 'number' ||
        !Number.isInteger(localMs) ||
        localMs < 0 ||
        localMs > 2147483647)
    )
      reject(400, 'INVALID_COMMAND', 'Проверьте время.');
    if (token === undefined && steps === undefined && localMs === undefined)
      return this.run(() => this.service!.schulte(source, scope, undefined, undefined, size));
    if (
      typeof token !== 'string' ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(token) ||
      !Array.isArray(steps) ||
      steps.length !== size * size ||
      steps.some((i) => !Number.isInteger(i) || i < 0 || i >= size * size)
    )
      reject(400, 'INVALID_COMMAND', 'Проверьте результат.');
    return this.run(() => this.service!.schulte(source, scope, token, steps, size, localMs, owner));
  }

  @Get('schulte/access')
  @Header('Cache-Control', 'private, no-store')
  async schulteAccess(@Req() request: FastifyRequest) {
    const source = await this.source(request);
    return this.run(() => this.service!.trainingAccess(source, 'schulte'));
  }
  @Get('memory/access')
  @Header('Cache-Control', 'private, no-store')
  async memoryAccess(@Req() request: FastifyRequest) {
    const source = await this.source(request);
    return this.run(() => this.service!.trainingAccess(source, 'memory'));
  }

  @Get('chess/access')
  @Header('Cache-Control', 'private, no-store')
  async access(@Req() request: FastifyRequest) {
    const source = await this.source(request);
    return this.run(() => this.service!.access(source));
  }
  @Get('chess/notifications')
  @Header('Cache-Control', 'private, no-store')
  async notifications(@Req() request: FastifyRequest) {
    // This authenticated read refreshes only ephemeral last-seen metadata. A custom
    // header prevents cross-origin tags/navigation from publishing presence.
    const site = request.headers['sec-fetch-site'];
    if (
      request.headers['x-game-presence'] !== '1' ||
      (site && site !== 'same-origin' && site !== 'none')
    )
      reject(403, 'FORBIDDEN', 'Откройте уведомления на странице ASA Lab.');
    body(request.query ?? {}, []);
    const source = await this.source(request, true);
    if (request.headers['x-game-cards'] === 'wait')
      return this.run(() => readInbox('chess', () => this.service!.notifications(source, true)));
    return this.run(() =>
      request.headers['x-game-cards'] === '1'
        ? this.service!.notifications(source, true)
        : this.service!.notifications(source),
    );
  }
  @Post('chess/lobby')
  @Header('Cache-Control', 'private, no-store')
  async lobby(@Req() request: FastifyRequest, @Body() raw: unknown) {
    const source = await this.source(request);
    const input = body(raw, ['scope']);
    if (typeof input['scope'] !== 'string' || !scopes.includes(input['scope']))
      reject(400, 'INVALID_COMMAND', 'Некорректный круг соперников.');
    return this.run(() => this.service!.lobby(source, input['scope'] as ChessNetworkScope));
  }
  @Get('chess/players/:playerId/avatar')
  async avatar(
    @Req() request: FastifyRequest,
    @Param('playerId') id: string,
    @Query('scope') scope: string,
    @Res() reply: FastifyReply,
  ) {
    reply.header('Cache-Control', 'private, no-store').header('X-Content-Type-Options', 'nosniff');
    const source = await this.source(request);
    if (!scopes.includes(scope)) reject(400, 'INVALID_COMMAND', 'Некорректный круг соперников.');
    const value = await this.run(() =>
      this.service!.avatar(source, id, scope as ChessNetworkScope),
    );
    const image = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(
      value.dataUrl ?? '',
    );
    if (image && value.dataUrl!.length <= 300000) {
      const bytes = Buffer.from(image[2]!, 'base64');
      const raster =
        image[1] === 'png'
          ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
          : image[1] === 'jpeg'
            ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
            : bytes.subarray(0, 4).toString() === 'RIFF' &&
              bytes.subarray(8, 12).toString() === 'WEBP';
      if (raster) return reply.type(`image/${image[1]}`).send(bytes);
    }
    return reply.header('Location', value.defaultPath).status(302).send();
  }
  @Post('chess/players/:playerId/challenge')
  async challenge(
    @Req() request: FastifyRequest,
    @Param('playerId') target: string,
    @Headers('idempotency-key') command: unknown,
    @Body() raw: unknown,
  ) {
    const source = await this.source(request);
    const input = body(raw, ['scope', 'initialMs', 'incrementMs', 'colorPreference']);
    if (
      typeof input['scope'] !== 'string' ||
      !scopes.includes(input['scope']) ||
      typeof input['colorPreference'] !== 'string' ||
      !['white', 'black', 'random'].includes(input['colorPreference']) ||
      typeof input['initialMs'] !== 'number' ||
      typeof input['incrementMs'] !== 'number'
    )
      reject(400, 'INVALID_COMMAND', 'Некорректный вызов.');
    const result = await this.run(() =>
      this.service!.challenge(source, key(command), target, input as unknown as NetworkInviteInput),
    );
    changed('chess:player:' + target);
    return result;
  }
  @Post('chess/challenges/:inviteId/decline')
  async decline(
    @Req() request: FastifyRequest,
    @Param('inviteId') id: string,
    @Headers('idempotency-key') command: unknown,
    @Body() raw: unknown,
  ) {
    const source = await this.source(request);
    const input = body(raw, ['expectedVersion']);
    const result = await this.run(() =>
      this.service!.decline(source, key(command), id, version(input['expectedVersion'])),
    );
    changed('chess:invitation:' + id);
    return result;
  }
  @Get('chess/policy/:classroomId')
  @Header('Cache-Control', 'private, no-store')
  async policy(@Req() request: FastifyRequest, @Param('classroomId') id: string) {
    const source = await this.source(request);
    return this.run(() => this.service!.policy(source, id));
  }
  @Put('chess/policy/:classroomId')
  async writePolicy(
    @Req() request: FastifyRequest,
    @Param('classroomId') id: string,
    @Body() raw: unknown,
    @Headers('idempotency-key') command: unknown,
  ) {
    const source = await this.source(request);
    const input = body(raw, ['enabled', 'scope', 'expectedVersion']);
    if (
      typeof input['enabled'] !== 'boolean' ||
      typeof input['scope'] !== 'string' ||
      !scopes.includes(input['scope']) ||
      typeof input['expectedVersion'] !== 'number' ||
      !Number.isSafeInteger(input['expectedVersion']) ||
      input['expectedVersion'] < 0
    )
      reject(400, 'INVALID_COMMAND', 'Некорректные настройки сети.');
    return this.run(() =>
      this.service!.policy(
        source,
        id,
        {
          enabled: input['enabled'] as boolean,
          scope: input['scope'] as ChessNetworkScope,
          expectedVersion: input['expectedVersion'] as number,
        },
        key(command),
      ),
    );
  }
  @Post('chess/invites')
  async create(
    @Req() request: FastifyRequest,
    @Headers('idempotency-key') command: unknown,
    @Body() raw: unknown,
  ) {
    const source = await this.source(request);
    const input = body(raw, ['scope', 'initialMs', 'incrementMs', 'colorPreference']);
    if (
      typeof input['scope'] !== 'string' ||
      !scopes.includes(input['scope']) ||
      typeof input['colorPreference'] !== 'string' ||
      !['white', 'black', 'random'].includes(input['colorPreference']) ||
      typeof input['initialMs'] !== 'number' ||
      typeof input['incrementMs'] !== 'number'
    )
      reject(400, 'INVALID_COMMAND', 'Некорректное приглашение.');
    return this.run(() =>
      this.service!.create(source, key(command), input as unknown as NetworkInviteInput),
    );
  }
  @Get('chess/invites/:code')
  @Header('Cache-Control', 'private, no-store')
  async invite(@Req() request: FastifyRequest, @Param('code') code: string) {
    const source = await this.source(request);
    const read = () => this.service!.getInvite(source, code);
    if (request.headers?.['x-game-after'] !== 'open') return this.run(read);
    return this.run(() =>
      readOnChange(
        'chess:invitation:' + code,
        read,
        ({ invite }) =>
          invite.status === 'open' ? Math.min(10000, invite.expiresAt - Date.now()) : 0,
        ({ invite }) =>
          [invite.id, invite.pin].filter(Boolean).map((value) => 'chess:invitation:' + value),
      ),
    );
  }
  @Post('chess/invites/:code/accept')
  async accept(
    @Req() request: FastifyRequest,
    @Param('code') code: string,
    @Headers('idempotency-key') command: unknown,
    @Body() raw: unknown,
  ) {
    const source = await this.source(request);
    body(raw, []);
    const result = await this.run(() => this.service!.accept(source, key(command), code));
    changed('chess:invitation:' + code);
    return result;
  }
  @Post('chess/invites/:id/cancel')
  async cancel(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') command: unknown,
    @Body() raw: unknown,
  ) {
    const source = await this.source(request);
    const input = body(raw, ['expectedVersion']);
    return this.run(() =>
      this.service!.cancel(source, key(command), id, version(input['expectedVersion'])),
    );
  }
  @Get('chess/matches/:id')
  @Header('Cache-Control', 'private, no-store')
  async match(@Req() request: FastifyRequest, @Param('id') id: string) {
    const source = await this.source(request);
    const read = () => this.service!.getMatch(source, id);
    const after = request.headers?.['x-game-after'];
    if (!after) return this.run(read);
    return this.run(() =>
      readOnChange('chess:match:' + id, read, ({ match }) => {
        if (match.status !== 'active' || String(match.version) !== after) return 0;
        const left =
          match.activeColor === 'white' ? match.whiteRemainingMs : match.blackRemainingMs;
        return Math.max(100, Math.min(3500, left + 30));
      }),
    );
  }
  @Post('chess/matches/:id/commands')
  async action(
    @Req() request: FastifyRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') command: unknown,
    @Body() raw: unknown,
  ) {
    const source = await this.source(request);
    const input = body(raw, ['expectedVersion', 'action', 'uci']);
    if (
      typeof input['action'] !== 'string' ||
      !actions.includes(input['action']) ||
      (input['action'] === 'move' ? typeof input['uci'] !== 'string' : input['uci'] !== undefined)
    )
      reject(400, 'INVALID_COMMAND', 'Некорректная команда.');
    const result = await this.run(() =>
      this.service!.action(
        source,
        key(command),
        id,
        version(input['expectedVersion']),
        input['action'] as ChessNetworkAction,
        input['uci'] as string | undefined,
      ),
    );
    changed('chess:match:' + id);
    return result;
  }
  @Get('chess/history')
  @Header('Cache-Control', 'private, no-store')
  async history(@Req() request: FastifyRequest, @Query() query: Record<string, unknown>) {
    const source = await this.source(request);
    if (
      Object.keys(query).some((name) => !['cursor', 'limit'].includes(name)) ||
      (query['cursor'] !== undefined && typeof query['cursor'] !== 'string') ||
      (query['limit'] !== undefined &&
        (typeof query['limit'] !== 'string' || !/^\d{1,3}$/.test(query['limit'])))
    )
      reject(400, 'INVALID_COMMAND', 'Некорректная страница.');
    return this.run(() =>
      this.service!.history(
        source,
        query['cursor'] as string | undefined,
        query['limit'] === undefined ? 25 : Number(query['limit']),
      ),
    );
  }
}
