import { GameReadBudget } from '../infrastructure/network-capacity.js';
import type { BotReplay } from '../domain/bot-verification.js';
import { verifyBot } from '../infrastructure/verify-bot.js';
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import type pg from 'pg';
import type {
  ChessNetworkAccess,
  ChessNetworkAction,
  ChessNetworkInvite,
  ChessNetworkLobby,
  ChessNetworkPolicy,
  ChessNetworkScope,
} from '@asa-lab/contracts';
import { createGamesCommandFingerprint } from './command.js';
import {
  applyNetworkChess,
  ChessNetworkError,
  createNetworkChess,
  expireNetworkChess,
  networkMatchView,
  type NetworkMatchRecord,
} from '../domain/chess-network.js';
import {
  PgChessNetworkRepository,
  type ChessNetworkSource,
  type ChessNetworkTransaction,
} from '../infrastructure/pg-chess-network.js';

interface RawCard {
  honors: (
    | 'chess'
    | 'checkers'
    | 'schulte'
    | 'chess-10'
    | 'checkers-10'
    | 'schulte-10'
    | 'memory'
    | 'memory-10'
  )[];
  seed: string;
  face: string | null;
  alias: string;
  rank?: number;
  games: number;
  wins: number;
  me: boolean;
  editable?: boolean;
  avatarOnly: boolean;
  custom: boolean;
  score?: number;
}
function publicCard({ seed, face, ...data }: RawCard) {
  let hash = 2166136261;
  for (const char of seed) hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 16777619);
  const pick = Number(/^asa-avatar-(\d{2})$/.exec(face ?? '')?.[1]);
  const index = pick >= 1 && pick <= 67 ? pick : (Math.abs(hash) % 67) + 1;
  const avatar =
    face && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(face)
      ? face
      : '/assets/avatars/default/avatar-' + String(index).padStart(2, '0') + '.webp';
  return { ...data, avatar };
}
interface PrivateAccess {
  allowed: boolean;
  reason: string;
  rules: { scope: ChessNetworkScope }[];
  affiliations: { classroomId?: string; schoolId?: string | null }[];
}
export interface NetworkInviteInput {
  scope: ChessNetworkScope;
  initialMs: number;
  incrementMs: number;
  colorPreference: 'white' | 'black' | 'random';
}
interface RefResult {
  matchId?: string;
  inviteId?: string;
  replayed?: boolean;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function networkId(value: string): string {
  if (!UUID.test(value))
    throw new ChessNetworkError('INVALID_COMMAND', 'Некорректный идентификатор.', 400);
  return value;
}
function fingerprint(
  kind: string,
  target: string | null,
  version: number | null,
  payload: unknown,
): string {
  return createGamesCommandFingerprint({
    commandKind: kind,
    targetRef: target,
    expectedVersion: version,
    payload,
  });
}
/** Casual invitation vertical. Rated/legacy Chess Live stays a separate boundary. */
export class ChessNetworkService {
  private readonly repository: PgChessNetworkRepository;
  private readonly readBudget = new GameReadBudget();
  private readonly pinBudget = new GameReadBudget(5);
  constructor(
    pool: pg.Pool,
    private readonly now = () => Date.now(),
  ) {
    this.repository = new PgChessNetworkRepository(pool);
  }
  private consumeRead(actor: string) {
    this.readBudget.consume(actor, this.now());
  }
  async trainingAccess(source: ChessNetworkSource, game: 'schulte' | 'memory') {
    return this.repository.perform(source, 'access', async (tx) => {
      this.consumeRead(tx.actorId);
      return tx.query<{ allowed: boolean; scopes: ChessNetworkScope[] }>(
        'SELECT games.training_access($1) data',
        [game],
      );
    });
  }
  async access(
    source: ChessNetworkSource,
    owner?: string,
    game: 'chess' | 'checkers' = 'chess',
  ): Promise<ChessNetworkAccess> {
    return this.repository.perform(source, 'access', async (tx) => {
      this.consumeRead(tx.actorId);
      if (owner !== undefined && tx.owner !== owner)
        throw new ChessNetworkError('UNAUTHORIZED', 'Сменился игрок.', 401);
      const value = await tx.query<{
        player: ChessNetworkAccess['player'];
        editable: boolean;
        access: PrivateAccess;
      }>(
        game === 'checkers'
          ? "SELECT games.checkers_read('access') || jsonb_build_object('editable',games.may_edit_nick()) data"
          : "SELECT games.chess_read('access') || jsonb_build_object('editable',games.may_edit_nick()) data",
      );
      const scopes: ChessNetworkScope[] = ['classroom', 'school', 'platform'];
      return {
        player: value.player,
        editable: value.editable,
        allowed: value.access.allowed,
        reason: value.access.reason,
        scopes: value.access.allowed
          ? scopes.filter(
              (scope) =>
                (scope === 'platform' ||
                  value.access.affiliations.some((a) =>
                    scope === 'school' ? !!a.schoolId : !!a.classroomId,
                  )) &&
                value.access.rules.every(
                  (rule) => scopes.indexOf(scope) <= scopes.indexOf(rule.scope),
                ),
            )
          : [],
      };
    });
  }
  async botWin(source: ChessNetworkSource, replay: BotReplay, owner?: string) {
    const player = await this.access(source, owner, replay.game);
    if (!player.allowed)
      throw new ChessNetworkError('POLICY_DENIED', 'Сетевые игры недоступны.', 403);
    const points = await verifyBot(replay);
    if (!points) return { added: false, points: 0 };
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([replay.first, replay.moves]))
      .digest('hex');
    return this.repository.perform(source, 'bot_win', async (tx) => {
      if (tx.actorId !== player.player.playerId || (owner !== undefined && tx.owner !== owner))
        throw new ChessNetworkError('UNAUTHORIZED', 'Войдите заново.', 401);
      return tx.query('SELECT games.record_bot_win($1,$2,$3,$4) data', [
        replay.game,
        fingerprint,
        replay.bot,
        points,
      ]);
    });
  }
  async namePolicy(source: ChessNetworkSource, id: string, enabled?: boolean, version?: number) {
    networkId(id);
    return this.repository.transaction(source, (tx) =>
      tx.query('SELECT games.nick_policy($1,$2,$3,$4,$5) data', [
        source.kind,
        source.sessionHash,
        id,
        enabled ?? null,
        version ?? null,
      ]),
    );
  }
  async renamePlayer(source: ChessNetworkSource, game: string, nickname: string) {
    return this.repository.transaction(source, (tx) =>
      tx.query('SELECT games.rename_player($1,$2) data', [game, nickname]),
    );
  }
  async matchHonors(source: ChessNetworkSource, game: 'chess' | 'checkers', id: string) {
    networkId(id);
    return this.repository.perform(source, 'match_honors', async (tx) => {
      this.consumeRead(tx.actorId);
      return tx.query<{ white: string[]; black: string[] }>(
        'SELECT games.match_honors($1,$2) data',
        [game, id],
      );
    });
  }
  async avatarHonors(source: ChessNetworkSource, classroom?: string) {
    if (classroom !== undefined) networkId(classroom);
    return this.repository.perform(source, 'awards', async (tx) => {
      this.consumeRead(tx.actorId);
      return tx.query<{
        self: string[];
        seats: Record<string, string[]>;
        teachers: Record<string, string[]>;
      }>('SELECT games.avatar_honors($1) data', [classroom ?? null]);
    });
  }
  async champions(
    source: ChessNetworkSource,
    game: string,
    scope: string,
    size = 5,
    days = 30,
    classroom?: string,
  ) {
    if (classroom !== undefined) networkId(classroom);
    type Board = { self: RawCard; leaders: RawCard[] };
    const board =
      scope === 'platform'
        ? await this.repository.platformStandings<Board>(source, game, size, days, (actor) =>
            this.consumeRead(actor),
          )
        : await this.repository.perform(source, 'standings', async (tx) => {
            this.consumeRead(tx.actorId);
            return tx.query<Board>(
              scope === 'classroom'
                ? 'SELECT games.class_board($1,$2,$3,$4) data'
                : 'SELECT games.champions($1,$2,$3,$4) data',
              scope === 'classroom'
                ? [game, size, days, classroom ?? null]
                : [game, scope, size, days],
            );
          });
    return { ...board, self: publicCard(board.self), leaders: board.leaders.map(publicCard) };
  }
  async memory(source: ChessNetworkSource, scope: string, token?: string, answer?: string) {
    if (token !== undefined) networkId(token);
    return this.repository.perform(source, token ? 'memory_finish' : 'memory_start', async (tx) => {
      this.consumeRead(tx.actorId);
      return tx.query('SELECT games.memory_round($1,$2,$3) data', [
        scope,
        token ?? null,
        answer ?? null,
      ]);
    });
  }
  async schulte(
    source: ChessNetworkSource,
    scope: string,
    token?: string,
    steps?: number[],
    size = 5,
    localMs?: number,
    owner?: string,
  ) {
    return this.repository.perform(
      source,
      token ? 'schulte_finish' : 'schulte_start',
      async (tx) => {
        this.consumeRead(tx.actorId);
        if (owner !== undefined && tx.owner !== owner)
          throw new ChessNetworkError('UNAUTHORIZED', 'Сменился игрок.', 401);
        return tx.query('SELECT games.schulte_round($1,$2,$3,$4,$5) data', [
          scope,
          token ?? null,
          steps ?? null,
          size,
          localMs ?? null,
        ]);
      },
    );
  }
  async notifications(
    source: ChessNetworkSource,
    withCards = false,
  ): Promise<{ playerId: string; incoming: { id: string; expiresAt: number }[] }> {
    return this.repository.inbox(source, {
      game: 'chess',
      withCards,
      consume: (actor) => this.consumeRead(actor),
    });
  }
  async lobby(source: ChessNetworkSource, scope: ChessNetworkScope): Promise<ChessNetworkLobby> {
    if (!['classroom', 'school', 'platform'].includes(scope))
      throw new ChessNetworkError('INVALID_COMMAND', 'Некорректный круг соперников.', 400);
    return this.repository.perform(source, 'lobby', async (tx) => {
      this.consumeRead(tx.actorId);
      const snapshot = await tx.query<ChessNetworkLobby>('SELECT games.chess_lobby($1) data', [
        scope,
      ]);
      const face = (player: ChessNetworkLobby['players'][number], circle: ChessNetworkScope) => ({
        ...player,
        avatarUrl: `/api/games/chess/players/${encodeURIComponent(player.playerId)}/avatar?scope=${circle}&v=${encodeURIComponent(player.avatarRevision ?? 'default')}`,
      });
      return {
        ...snapshot,
        players: snapshot.players.map((player) => face(player, scope)),
        incoming: snapshot.incoming.map((item) => ({
          ...item,
          from: face(item.from, item.invite.scope),
        })),
        outgoing: snapshot.outgoing.map((item) => ({
          ...item,
          to: face(item.to, item.invite.scope),
        })),
      };
    });
  }
  async avatar(source: ChessNetworkSource, target: string, scope: ChessNetworkScope) {
    networkId(target);
    if (!['classroom', 'school', 'platform'].includes(scope))
      throw new ChessNetworkError('INVALID_COMMAND', 'Некорректный круг соперников.', 400);
    return this.repository.perform(source, 'avatar', async (tx) => {
      this.consumeRead(tx.actorId);
      const value = await tx.query<{
        dataUrl: string | null;
        avatarKey: string | null;
        seed: string;
      }>('SELECT games.chess_avatar($1,$2) data', [target, scope]);
      let hash = 2166136261;
      for (const character of value.seed) {
        hash ^= character.codePointAt(0) ?? 0;
        hash = Math.imul(hash, 16777619);
      }
      const chosen = /^asa-avatar-(\d{2})$/.exec(value.avatarKey ?? '');
      const index =
        chosen && Number(chosen[1]) >= 1 && Number(chosen[1]) <= 67
          ? Number(chosen[1])
          : (Math.abs(hash) % 67) + 1;
      return {
        dataUrl: value.dataUrl,
        defaultPath: `/assets/avatars/default/avatar-${String(index).padStart(2, '0')}.webp`,
      };
    });
  }
  async challenge(
    source: ChessNetworkSource,
    command: string,
    target: string,
    input: NetworkInviteInput,
  ) {
    networkId(target);
    createNetworkChess(input.initialMs, input.incrementMs, this.now());
    return this.repository.perform(source, 'invite', async (tx) => {
      this.consumeRead(tx.actorId);
      return this.result(
        tx,
        await tx.query<RefResult>(
          'SELECT games.chess_challenge_create($1,$2,$3,$4,$5,$6,$7,$8,$9) data',
          [
            command,
            fingerprint('challenge', target, null, input),
            randomUUID(),
            randomBytes(12).toString('hex').toUpperCase(),
            target,
            input.scope,
            input.initialMs,
            input.incrementMs,
            input.colorPreference,
          ],
        ),
      );
    });
  }
  async decline(source: ChessNetworkSource, command: string, id: string, version: number) {
    networkId(id);
    return this.repository.perform(source, 'invite', async (tx) => {
      this.consumeRead(tx.actorId);
      const result = await tx.query<{ replayed?: boolean }>(
        'SELECT games.chess_challenge_decline($1,$2,$3,$4) data',
        [command, fingerprint('decline', id, version, {}), id, version],
      );
      return { replayed: result.replayed === true };
    });
  }
  async legacyAllowed(source: ChessNetworkSource): Promise<boolean> {
    return this.repository.transaction(source, async (tx) => {
      const current = await tx.query<{ access: PrivateAccess }>(
        "SELECT games.chess_read('access') data",
      );
      return current.access.rules.length === 0 && current.access.allowed;
    });
  }
  private async match(tx: ChessNetworkTransaction, id: string) {
    const loaded = await tx.query<{ match: NetworkMatchRecord }>(
      "SELECT games.chess_read('match',$1) data",
      [id],
    );
    let record = loaded.match;
    if (record.status === 'active') {
      const expired = expireNetworkChess(record.state, this.now());
      if (expired !== record.state) {
        await tx.query("SELECT games.chess_save(NULL,NULL,$1,$2,'timeout',$3::jsonb) data", [
          id,
          record.version,
          JSON.stringify(expired),
        ]);
        record = (
          await tx.query<{ match: NetworkMatchRecord }>(
            "SELECT games.chess_read('match',$1) data",
            [id],
          )
        ).match;
      }
    }
    return networkMatchView(record, tx.actorId, this.now());
  }
  async getMatch(source: ChessNetworkSource, id: string) {
    networkId(id);
    return this.repository.perform(source, 'state', async (tx) => {
      this.consumeRead(tx.actorId);
      return { match: await this.match(tx, id) };
    });
  }
  async getInvite(source: ChessNetworkSource, code: string) {
    if (!/^[A-F0-9]{24}$/.test(code))
      throw new ChessNetworkError('INVALID_COMMAND', 'Некорректный код приглашения.', 400);
    return this.repository.perform(source, 'state', async (tx) => {
      this.consumeRead(tx.actorId);
      return tx.query<{ invite: ChessNetworkInvite }>("SELECT games.chess_read('invite',$1) data", [
        code,
      ]);
    });
  }
  async history(source: ChessNetworkSource, cursor?: string, limit = 25) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new ChessNetworkError('INVALID_COMMAND', 'Некорректный размер страницы.', 400);
    type HistoryCursor = { updatedAt: number; id: string };
    let decoded: HistoryCursor | null = null;
    if (cursor) {
      try {
        if (cursor.length > 200) throw new Error('cursor');
        decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as HistoryCursor;
        if (!decoded || !Number.isSafeInteger(decoded.updatedAt) || !UUID.test(decoded.id))
          throw new Error('cursor');
      } catch {
        throw new ChessNetworkError('INVALID_COMMAND', 'Некорректная страница истории.', 400);
      }
    }
    return this.repository.perform(source, 'history', async (tx) => {
      this.consumeRead(tx.actorId);
      const result = await tx.query<{
        matches: NetworkMatchRecord[];
        invites: ChessNetworkInvite[];
      }>("SELECT games.chess_read('history',NULL,$1::jsonb,$2) data", [
        decoded && JSON.stringify(decoded),
        limit,
      ]);
      const last = result.matches.at(-1);
      return {
        invites: result.invites,
        matches: result.matches.map((record) => networkMatchView(record, tx.actorId, this.now())),
        nextCursor:
          last && result.matches.length === limit
            ? Buffer.from(JSON.stringify({ id: last.id, updatedAt: last.updatedAt })).toString(
                'base64url',
              )
            : null,
      };
    });
  }
  private async result(tx: ChessNetworkTransaction, result: RefResult) {
    if (result.matchId)
      return { match: await this.match(tx, result.matchId), replayed: result.replayed === true };
    if (!result.inviteId)
      throw new ChessNetworkError('INVALID_STATE', 'Не удалось выполнить команду.');
    const value = await tx.query<{ invite: ChessNetworkInvite }>(
      "SELECT games.chess_read('own-invite',$1) data",
      [result.inviteId],
    );
    return { ...value, replayed: result.replayed === true };
  }
  async create(source: ChessNetworkSource, command: string, input: NetworkInviteInput) {
    createNetworkChess(input.initialMs, input.incrementMs, this.now());
    return this.repository.perform(source, 'invite', async (tx) =>
      this.result(
        tx,
        await tx.query<RefResult>(
          "SELECT games.friend_create('chess',$1,$2,$3,$4,$5,$6,$7,$8) data",
          [
            command,
            fingerprint('create', null, null, input),
            randomUUID(),
            randomBytes(12).toString('hex').toUpperCase(),
            input.scope,
            input.initialMs,
            input.incrementMs,
            input.colorPreference,
          ],
        ),
      ),
    );
  }
  async cancel(source: ChessNetworkSource, command: string, id: string, version: number) {
    networkId(id);
    return this.repository.perform(source, 'invite', async (tx) =>
      this.result(
        tx,
        await tx.query<RefResult>('SELECT games.chess_cancel($1,$2,$3,$4) data', [
          command,
          fingerprint('cancel', id, version, {}),
          id,
          version,
        ]),
      ),
    );
  }
  async accept(source: ChessNetworkSource, command: string, code: string) {
    const byPin = /^\d{4}$/.test(code);
    if (!byPin && !/^[A-F0-9]{24}$/.test(code))
      throw new ChessNetworkError('INVALID_COMMAND', 'Некорректный код приглашения.', 400);
    return this.repository.perform(source, 'accept', async (tx) => {
      const hash = fingerprint('accept', code, null, {});
      const replay = await tx.query<RefResult | null>('SELECT games.command_replay($1,$2) data', [
        command,
        hash,
      ]);
      if (replay) return this.result(tx, replay);
      // A first failed redemption rolls back the newly allocated game player.
      // The authenticated source stays stable across retries and new sessions.
      if (byPin) this.pinBudget.consume(tx.owner, this.now());
      const context = await tx.query<{ invite: ChessNetworkInvite; matchId?: string }>(
        byPin
          ? "SELECT games.friend_context('chess',$1) data"
          : 'SELECT games.chess_redeem_context($1) data',
        [code],
      );
      if (context.matchId) throw new ChessNetworkError('INVALID_STATE', 'Приглашение уже принято.');
      const invite = context.invite;
      const state = createNetworkChess(invite.initialMs, invite.incrementMs, this.now());
      return this.result(
        tx,
        await tx.query<RefResult>('SELECT games.chess_accept($1,$2,$3,$4,$5,$6::jsonb) data', [
          command,
          hash,
          invite.code,
          randomUUID(),
          invite.colorPreference === 'white' ||
            (invite.colorPreference === 'random' && randomInt(2) === 0),
          JSON.stringify(state),
        ]),
      );
    });
  }
  async action(
    source: ChessNetworkSource,
    command: string,
    id: string,
    version: number,
    action: ChessNetworkAction,
    uci?: string,
  ) {
    networkId(id);
    return this.repository.perform(source, 'command', async (tx) => {
      const hash = fingerprint(action, id, version, { uci: uci ?? null });
      const replay = await tx.query<RefResult | null>('SELECT games.command_replay($1,$2) data', [
        command,
        hash,
      ]);
      if (replay) return this.result(tx, replay);
      const loaded = await tx.query<{ match: NetworkMatchRecord }>(
        "SELECT games.chess_read('match',$1) data",
        [id],
      );
      if (loaded.match.status === 'aborted')
        return { match: networkMatchView(loaded.match, tx.actorId, this.now()), replayed: false };
      if (loaded.match.version !== version)
        throw new ChessNetworkError('VERSION_CONFLICT', 'Позиция уже изменилась.');
      if (loaded.match.status === 'finished')
        throw new ChessNetworkError('MATCH_FINISHED', 'Партия завершена.');
      const state = applyNetworkChess(loaded.match, tx.actorId, action, uci, this.now());
      return this.result(
        tx,
        await tx.query<RefResult>('SELECT games.chess_save($1,$2,$3,$4,$5,$6::jsonb) data', [
          command,
          hash,
          id,
          version,
          action,
          JSON.stringify(state),
        ]),
      );
    });
  }
  async policy(
    source: ChessNetworkSource,
    id: string,
    input?: Omit<ChessNetworkPolicy, 'version'> & { expectedVersion: number },
    command?: string,
  ) {
    networkId(id);
    if (input && (!command || !/^[A-Za-z0-9._:-]{1,128}$/.test(command)))
      throw new ChessNetworkError('INVALID_COMMAND', 'Отсутствует идентификатор команды.', 400);
    return this.repository.transaction(source, async (tx) => {
      const value = await tx.query<ChessNetworkPolicy | null>(
        'SELECT games.network_policy($1,$2,$3,$4::jsonb,$5,$6) data',
        [
          source.kind,
          source.sessionHash,
          id,
          input ? JSON.stringify(input) : null,
          input ? command : null,
          input
            ? fingerprint('network-policy', id, input.expectedVersion, {
                enabled: input.enabled,
                scope: input.scope,
              })
            : null,
        ],
      );
      if (!value)
        throw new ChessNetworkError(
          'FORBIDDEN',
          'Управление доступно только учителю этого класса.',
          403,
        );
      return value;
    });
  }
}
