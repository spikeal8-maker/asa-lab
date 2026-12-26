import { playerName } from './player-name';
import { resolveCall, useGameInvitations } from './game-notifications';
import { takeMatch } from './invitation-route';
import { NicknameForm, Champions, HonorRings, useMatchHonors, honorLabel } from './Champions';
import type { ApiResult } from '../api-call';
import type { ChessNetworkMatch, CheckersNetworkPosition } from '@asa-lab/contracts';
export type NetworkMove = string | readonly string[];
export interface NetworkGameMatch extends Omit<ChessNetworkMatch, 'currentFen' | 'moves'> {
  currentFen?: string;
  position?: CheckersNetworkPosition;
  moves: { uci?: string; san?: string; path?: readonly string[]; notation?: string }[];
}
export interface NetworkCommandResult {
  invite?: ChessNetworkInvite;
  match?: NetworkGameMatch;
  replayed: boolean;
}
export interface NetworkGameApi {
  access(): Promise<ApiResult<ChessNetworkAccess>>;
  lobby(scope: ChessNetworkScope): Promise<ApiResult<LobbySnapshot>>;
  history(cursor?: string): Promise<
    ApiResult<{
      matches: NetworkGameMatch[];
      invites: ChessNetworkInvite[];
      nextCursor: string | null;
    }>
  >;
  match(id: string, after?: number): Promise<ApiResult<{ match: NetworkGameMatch }>>;
  invite(code: string, after?: 'open'): Promise<ApiResult<{ invite: ChessNetworkInvite }>>;
  create(input: {
    scope: ChessNetworkScope;
    initialMs: number;
    incrementMs: number;
    colorPreference: 'white' | 'black' | 'random';
  }): Promise<ApiResult<NetworkCommandResult>>;
  challenge(
    id: string,
    input: {
      scope: ChessNetworkScope;
      initialMs: number;
      incrementMs: number;
      colorPreference: 'white' | 'black' | 'random';
    },
  ): Promise<ApiResult<NetworkCommandResult>>;
  accept(code: string): Promise<ApiResult<NetworkCommandResult>>;
  cancel(id: string, version: number): Promise<ApiResult<NetworkCommandResult>>;
  decline(id: string, version: number): Promise<ApiResult<NetworkCommandResult>>;
  action(
    id: string,
    version: number,
    action: ChessNetworkAction,
    move?: NetworkMove,
  ): Promise<ApiResult<NetworkCommandResult>>;
}
import type {
  ChessNetworkAccess,
  ChessNetworkAction,
  ChessNetworkInvite,
  ChessNetworkLobby as LobbySnapshot,
  ChessNetworkScope,
} from '@asa-lab/contracts';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { PublicUser } from '../api';
import { formatChessClock, resultLabel } from '../chess/chess-ui';
import { startLivePoll } from '../chess/live-poll';
import { defaultAvatarForAccount } from '../creator-portal/default-avatars';
import '../chess/chess-online.css';
import '../chess/chess-network.css';
import '../chess/chess-theme.css';
import './game-hub.css';

const SCOPE_LABEL: Record<ChessNetworkScope, string> = {
  classroom: 'Мой класс',
  school: 'Моя школа',
  platform: 'Вся платформа',
};
const TIMES = [
  { label: '3+2', initialMs: 180000, incrementMs: 2000 },
  { label: '5+0', initialMs: 300000, incrementMs: 0 },
  { label: '10+5', initialMs: 600000, incrementMs: 5000 },
];

function LobbyAvatar({
  player,
}: {
  player: Pick<LobbySnapshot['players'][number], 'playerId' | 'displayAlias' | 'avatarUrl'>;
}) {
  return (
    <img
      className="asa-network-avatar"
      src={player.avatarUrl || defaultAvatarForAccount(player.playerId).src}
      alt={`Аватар ${playerName(player.displayAlias)}`}
      width={44}
      height={44}
      loading="lazy"
      onError={(event) => {
        if (event.currentTarget.dataset['fallback'] !== 'true') {
          event.currentTarget.dataset['fallback'] = 'true';
          event.currentTarget.src = defaultAvatarForAccount(player.playerId).src;
        }
      }}
    />
  );
}

/** Only the server's terminal result and current opaque viewer identity establish an outcome. */
export function networkResultPresentation(match: NetworkGameMatch, viewerPlayerId?: string) {
  if (match.status === 'aborted')
    return {
      kind: 'aborted',
      title: 'Партия остановлена',
      detail: 'Доступ или круг соперников изменился. Результат не засчитан.',
    } as const;
  if (match.status === 'active')
    return {
      kind: 'active',
      title: 'Партия продолжается',
      detail: match.activeColor === match.viewerColor ? 'Ваш ход' : 'Ход соперника',
    } as const;
  const detail = resultLabel(match.result, match.termination);
  if (match.result === '1/2-1/2') return { kind: 'draw', title: 'Ничья', detail } as const;
  if (match.result === '*')
    return {
      kind: 'finished',
      title: 'Партия завершена',
      detail: 'Итог партии пока недоступен.',
    } as const;
  if (!viewerPlayerId || match[match.viewerColor].playerId !== viewerPlayerId)
    return { kind: 'finished', title: 'Партия завершена', detail } as const;
  const won = (match.result === '1-0') === (match.viewerColor === 'white');
  return {
    kind: won ? 'win' : 'loss',
    title: won ? 'Вы победили' : 'Вы проиграли',
    detail,
  } as const;
}

export function isNewNetworkVictory(
  previous: NetworkGameMatch | null,
  incoming: NetworkGameMatch,
  viewerPlayerId?: string,
): boolean {
  return (
    previous?.id === incoming.id &&
    previous.status === 'active' &&
    incoming.version > previous.version &&
    incoming.sequence > previous.sequence &&
    networkResultPresentation(incoming, viewerPlayerId).kind === 'win'
  );
}

function PlayerClock({
  match,
  color,
  receivedAt,
}: {
  match: NetworkGameMatch;
  color: 'white' | 'black';
  receivedAt: number;
}) {
  const running = match.status === 'active' && match.activeColor === color;
  const [, tick] = useState(0);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => tick((v) => v + 1), 250);
    return () => window.clearInterval(timer);
  }, [running]);
  const remaining = Math.max(
    0,
    (color === 'white' ? match.whiteRemainingMs : match.blackRemainingMs) -
      (running ? Math.max(0, performance.now() - receivedAt) : 0),
  );
  return (
    <time aria-label={color === 'white' ? 'Время белых' : 'Время чёрных'}>
      {formatChessClock(remaining)}
    </time>
  );
}

export function CasualNetworkLobby({
  user,
  onExit,
  onHome,
  api,
  gameLabel,
  title,
  renderBoard,
  renderMatchHeader,
}: {
  user: PublicUser;
  onExit(): void;
  onHome(): void;
  api: NetworkGameApi;
  gameLabel: string;
  title: string;
  renderBoard(props: {
    match: NetworkGameMatch;
    disabled: boolean;
    onMove(move: NetworkMove): Promise<void>;
  }): ReactNode;
  renderMatchHeader?(props: {
    title: string;
    loading: boolean;
    connected: boolean;
    onExit(): void;
    onHome(): void;
  }): ReactNode;
}) {
  const gameKey = gameLabel === 'Шахматы' ? 'chess' : 'checkers';
  const hints = useGameInvitations();
  const [editing, setEditing] = useState(false);
  const [access, setAccess] = useState<ChessNetworkAccess | null>(null);
  const [history, setHistory] = useState<NetworkGameMatch[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [retryAccess, setRetryAccess] = useState(0);
  const [historyError, setHistoryError] = useState(false);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [match, setMatch] = useState<NetworkGameMatch | null>(null);
  const [invite, setInvite] = useState<ChessNetworkInvite | null>(null);
  const [lobby, setLobby] = useState<LobbySnapshot | null>(null);
  const [lobbyError, setLobbyError] = useState(false);
  const [lobbyRevision, setLobbyRevision] = useState(0);
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<ChessNetworkScope>('platform');
  const [time, setTime] = useState(2);
  const [color, setColor] = useState<'white' | 'black' | 'random'>('random');
  const [code, setCode] = useState('');
  const [friendOpen, setFriendOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(false);
  const [loading, setLoading] = useState(true);

  const [victoryEffect, setVictoryEffect] = useState<string | null>(null);
  const observedMatch = useRef<NetworkGameMatch | null>(null);
  const celebrated = useRef(new Set<string>());
  const currentMatch = useRef(match);
  currentMatch.current = match;
  const commandPending = useRef(false);
  const receivedAt = useRef(performance.now());
  const mounted = useRef(true);
  const historyFailed = useRef(true);
  const historyGeneration = useRef(0);
  const historyPending = useRef(false);
  const bootstrapPending = useRef(true);
  const navigation = useRef(0);
  const activeMatch = useRef<string | null>(null);
  activeMatch.current = match?.id ?? null;
  const adopt = useCallback((incoming: NetworkGameMatch) => {
    setMatch((current) => {
      if (
        current?.id === incoming.id &&
        (current.version > incoming.version ||
          current.sequence > incoming.sequence ||
          (current.version === incoming.version && current.serverNowMs > incoming.serverNowMs))
      )
        return current;
      receivedAt.current = performance.now();
      return incoming;
    });
  }, []);
  const refreshHistory = useCallback(
    async (cursor?: string, recoverStart = false) => {
      if (historyPending.current) return;
      historyPending.current = true;
      const generation = ++historyGeneration.current;
      const navigationAtStart = navigation.current;
      setHistoryBusy(true);
      try {
        const saved = await api.history(cursor);
        if (!mounted.current || generation !== historyGeneration.current) return;
        historyFailed.current = !saved.ok;
        setHistoryError(!saved.ok);
        if (!saved.ok) {
          setConnected(false);
          return;
        }
        setHistory((current) =>
          Array.from(
            new Map(
              [...(cursor ? current : []), ...saved.data.matches].map((item) => [item.id, item]),
            ).values(),
          ),
        );
        setNextCursor(saved.data.nextCursor);
        if (bootstrapPending.current || recoverStart) {
          bootstrapPending.current = false;
          if (
            navigation.current === navigationAtStart &&
            (navigation.current === 0 || recoverStart)
          ) {
            setInvite(saved.data.invites[0] ?? null);
            const active = saved.data.matches.find((item) => item.status === 'active');
            if (active) {
              adopt(active);
              setNotice('Партия восстановлена. Ходы и часы синхронизируются.');
            }
          }
        }
      } finally {
        if (generation === historyGeneration.current) {
          historyPending.current = false;
          if (mounted.current) setHistoryBusy(false);
        }
      }
    },
    [adopt],
  );
  useEffect(() => {
    mounted.current = true;
    const stop = startLivePoll(
      async (isCurrent) => {
        const result = await api.access();
        if (!isCurrent()) return;
        if (result.ok) {
          setAccess(result.data);
          if (result.data.allowed && bootstrapPending.current && !activeMatch.current) {
            const ready = takeMatch(gameKey, result.data.player.playerId);
            if (ready) {
              bootstrapPending.current = false;
              adopt(ready);
              setConnected(true);
              setLoading(false);
              historyFailed.current = false;
            }
          }
          setScope((current) =>
            result.data.scopes.includes(current) ? current : (result.data.scopes[0] ?? 'classroom'),
          );
        } else setNotice(result.error.message);
        if (historyFailed.current) await refreshHistory();
        if (!isCurrent()) return;
        if (!activeMatch.current) setConnected(result.ok && !historyFailed.current);
        setLoading(false);
        return result.ok && !historyFailed.current;
      },
      30_000,
      () => {
        setConnected(false);
        setLoading(false);
      },
      true,
    );
    return () => {
      stop();
      mounted.current = false;
      historyGeneration.current++;
      historyPending.current = false;
    };
  }, [refreshHistory, retryAccess, gameKey, adopt]);
  const matchId = match?.id;
  const honors = useMatchHonors(gameKey, match?.status === 'active' ? matchId : undefined);
  const matchStatus = match?.status;
  const viewerPlayerId = access?.player.playerId;
  useEffect(() => {
    const previous = observedMatch.current;
    observedMatch.current = match;
    if (
      match &&
      isNewNetworkVictory(previous, match, viewerPlayerId) &&
      !celebrated.current.has(match.id)
    ) {
      celebrated.current.add(match.id);
      window.dispatchEvent(new Event('network-victory'));
      if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches)
        setVictoryEffect(match.id);
    } else if (!match || networkResultPresentation(match, viewerPlayerId).kind !== 'win') {
      setVictoryEffect(null);
    }
  }, [match, viewerPlayerId]);
  useEffect(() => {
    if (!victoryEffect) return;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const cancelMotion = () => {
      if (reducedMotion.matches) setVictoryEffect(null);
    };
    reducedMotion.addEventListener('change', cancelMotion);
    const timer = window.setTimeout(() => setVictoryEffect(null), 900);
    return () => {
      window.clearTimeout(timer);
      reducedMotion.removeEventListener('change', cancelMotion);
    };
  }, [victoryEffect]);
  useEffect(() => {
    if (!matchId || matchStatus !== 'active') return;
    return startLivePoll(
      async (isCurrent) => {
        const previous = currentMatch.current;
        const result = await api.match(matchId, previous?.version);
        if (!isCurrent()) return;
        if (!result.ok && (commandPending.current || currentMatch.current !== previous))
          return false;
        setConnected(result.ok);
        if (result.ok) adopt(result.data.match);
        return result.ok;
      },
      800,
      () => setConnected(false),
      true,
      true,
    );
  }, [matchId, matchStatus, adopt]);
  const inviteCode = invite?.code;
  const inviteStatus = invite?.status;
  useEffect(() => {
    if (!inviteCode || inviteStatus !== 'open' || matchId) return;
    return startLivePoll(
      async (isCurrent) => {
        const result = await api.invite(inviteCode, 'open');
        if (!isCurrent()) return;
        setConnected(result.ok);
        if (!result.ok) return false;
        if (result.data.invite.matchId) {
          setFriendOpen(false);
          setCode('');
          const started = await api.match(result.data.invite.matchId);
          if (!isCurrent()) return;
          if (!started.ok) {
            setConnected(false);
            return false;
          }
          adopt(started.data.match);
        }
        setInvite(result.data.invite.status === 'open' ? result.data.invite : null);
        if (result.data.invite.status !== 'open' && !result.data.invite.matchId) {
          setNotice(
            result.data.invite.status === 'expired'
              ? 'Время приглашения истекло.'
              : 'Приглашение закрыто.',
          );
          setLobbyRevision((n) => n + 1);
        }
        return true;
      },
      10000,
      () => setConnected(false),
      true,
      true,
    );
  }, [inviteCode, inviteStatus, matchId, adopt]);
  useEffect(() => {
    if (matchStatus && matchStatus !== 'active') void refreshHistory();
  }, [matchId, matchStatus, refreshHistory]);
  useEffect(() => {
    setQuery('');
    setLobby(null);
    setLobbyError(false);
    if (!access?.allowed || !access.scopes.includes(scope) || matchId) return;
    return startLivePoll(
      async (isCurrent) => {
        if (document.visibilityState === 'hidden') return;
        const result = await api.lobby(scope);
        if (!isCurrent()) return;
        const valid =
          result.ok &&
          Array.isArray(result.data.players) &&
          Array.isArray(result.data.incoming) &&
          Array.isArray(result.data.outgoing);
        setLobby(valid && result.ok ? result.data : null);
        setLobbyError(!valid);
        return valid;
      },
      30_000,
      () => {
        setLobby(null);
        setLobbyError(true);
      },
      true,
    );
  }, [scope, access?.allowed, access?.scopes?.join(','), matchId, user.id, lobbyRevision]);
  const incoming = Array.from(
    new Map(
      [
        ...hints.incoming.filter((x) => x.game === gameKey && x.card).map((x) => x.card!),
        ...(lobby?.incoming ?? []),
      ].map((item) => [item.invite.id, item]),
    ).values(),
  );
  const ownName = access
    ? playerName(
        access.player.displayAlias,
        user.identityKind === 'student' ? undefined : user.displayName,
      )
    : 'Вы';
  const labelFor = (p: { playerId: string; displayAlias: string }) =>
    p.playerId === viewerPlayerId ? ownName : playerName(p.displayAlias);
  const waiting = invite?.status === 'open' || !!lobby?.outgoing.length;
  const search = query.trim().toLocaleLowerCase('ru').replaceAll('ё', 'е');
  const peers =
    lobby?.players.filter(
      (player) =>
        !incoming.some((item) => item.from.playerId === player.playerId) &&
        playerName(player.displayAlias)
          .toLocaleLowerCase('ru')
          .replaceAll('ё', 'е')
          .includes(search),
    ) ?? [];
  const canMove = Boolean(
    access?.allowed &&
    match &&
    match.status === 'active' &&
    match.activeColor === match.viewerColor &&
    connected &&
    !busy,
  );

  async function command(
    operation: () => Promise<ApiResult<NetworkCommandResult>>,
    joining = false,
  ): Promise<void> {
    if (commandPending.current) {
      setNotice('Предыдущее действие ещё выполняется.');
      return;
    }
    navigation.current++;
    commandPending.current = true;
    setBusy(true);
    setNotice(
      joining
        ? 'Принимаем приглашение…'
        : matchId
          ? 'Ждём подтверждения сервера…'
          : 'Отправляем запрос…',
    );
    try {
      const result = await operation();
      if (!mounted.current) return;
      if (result.ok) {
        if (result.data.invite) {
          const updated = result.data.invite;
          setInvite((previous) =>
            updated.status === 'open' ? updated : previous?.id === updated.id ? null : previous,
          );
          if (updated.status === 'open') setFriendOpen(false);
        }
        if (result.data.match) {
          setInvite(null);
          setCode('');
          setFriendOpen(false);
          adopt(result.data.match);
        }
        setConnected(true);
        setNotice(
          result.data.match
            ? 'Партия обновлена.'
            : result.data.invite?.status === 'open'
              ? ''
              : 'Приглашение закрыто.',
        );
      } else {
        setNotice(
          joining && code.length === 4 && result.status === 404
            ? 'Код не найден или срок приглашения истёк.'
            : result.error.message,
        );
        // A rejected input did not change state. Avoid another full network deadline.
        if ([400, 422, 429].includes(result.status)) return;
        if (matchId) {
          setNotice(result.error.message + ' Сверяем позицию…');
          const current = await api.match(matchId);
          if (!mounted.current || activeMatch.current !== matchId) return;
          if (current.ok) {
            adopt(current.data.match);
            setConnected(true);
            setNotice(
              current.data.match.version > (match?.version ?? 0)
                ? 'Позиция обновлена с сервера.'
                : result.error.message,
            );
          } else if (currentMatch.current?.version === match?.version) {
            setConnected(false);
          }
        } else {
          // Only a lost acceptance can navigate from the lobby to a recovered match.
          await refreshHistory(undefined, joining && (!result.status || result.status >= 500));
        }
      }
    } finally {
      commandPending.current = false;
      if (mounted.current) {
        setBusy(false);
        if (!matchId && !activeMatch.current) setLobbyRevision((value) => value + 1);
      }
    }
  }
  async function play(move: NetworkMove): Promise<void> {
    if (
      !canMove ||
      !match ||
      currentMatch.current?.id !== match.id ||
      currentMatch.current.status !== 'active' ||
      currentMatch.current.version !== match.version
    ) {
      setNotice(
        !access?.allowed
          ? 'Сетевая игра недоступна.'
          : busy
            ? 'Дождитесь подтверждения хода.'
            : 'Позиция изменилась. Проверьте очередь хода.',
      );
      return;
    }
    await command(() => api.action(match.id, match.version, 'move', move));
  }
  function control(action: ChessNetworkAction): void {
    if (
      match?.status === 'active' &&
      currentMatch.current?.id === match.id &&
      currentMatch.current.status === 'active' &&
      connected &&
      !busy
    )
      void command(() => api.action(match.id, match.version, action));
  }
  function player(color: 'white' | 'black') {
    if (!match) return null;
    const sports = honors?.[color] ?? [];
    return (
      <div
        className={`asa-live-player ${match.activeColor === color && match.status === 'active' ? 'active' : ''}`}
      >
        <span
          className={`asa-live-avatar honor-face ${color}`}
          data-count={sports.length}
          aria-hidden="true"
        >
          <LobbyAvatar
            key={match.id + color}
            player={{
              ...match[color],
              avatarUrl:
                '/api/games/' +
                gameKey +
                '/players/' +
                encodeURIComponent(match[color].playerId) +
                '/avatar?scope=' +
                match.scope,
            }}
          />
          <HonorRings sports={sports} />
        </span>
        <span>
          <strong>
            {labelFor(match[color])}
            {color === match.viewerColor ? ' · Вы' : ''}
          </strong>
          <small>{color === 'white' ? 'Белые' : 'Чёрные'}</small>
          {sports.length > 0 && (
            <span className="live-honor-label" title="В десятке лидеров за 30 дней">
              <svg
                width="13"
                height="13"
                viewBox="0 0 20 20"
                fill="currentColor"
                aria-hidden="true"
              >
                <path d="M4 2h12v2h4v2q0 5-6 6a6 6 0 0 1-3 2v2h4v2H5v-2h4v-2a6 6 0 0 1-3-2Q0 11 0 6V4h4ZM4 6H2q0 3 3 4Zm12 0-1 4q3-1 3-4Z" />
              </svg>
              {honorLabel(sports)}
            </span>
          )}
        </span>
        <PlayerClock match={match} color={color} receivedAt={receivedAt.current} />
      </div>
    );
  }
  const heading = match ? 'Сетевая партия' : title;
  const outcome = match ? networkResultPresentation(match, viewerPlayerId) : null;
  return (
    <main className="asa-online-shell asa-network-shell">
      {match && renderMatchHeader ? (
        renderMatchHeader({
          title: heading,
          loading,
          connected: connected && !historyError,
          onExit,
          onHome,
        })
      ) : (
        <header className="asa-network-setup-heading">
          <button type="button" onClick={onHome}>
            ← {gameLabel}
          </button>
          <h1>{heading}</h1>
        </header>
      )}
      {historyError && (
        <section className="asa-online-card">
          <p role="alert">Приглашения и история не загружены.</p>
          <button
            type="button"
            disabled={historyBusy || loading}
            onClick={() => {
              setNotice('');
              setLoading(true);
              setRetryAccess((n) => n + 1);
            }}
          >
            Повторить загрузку
          </button>
        </section>
      )}
      {match ? (
        <div className="asa-online-game-layout" data-match-status={match.status}>
          <section className="asa-online-board-column" aria-label="Доска сетевой партии">
            {player(match.viewerColor === 'white' ? 'black' : 'white')}
            {renderBoard({ match, disabled: !canMove, onMove: play })}
            {player(match.viewerColor)}
          </section>
          <aside className="asa-online-game-panel">
            <section
              className="asa-online-result asa-network-result"
              aria-live="polite"
              aria-atomic="true"
              data-outcome={outcome?.kind}
              data-victory-effect={
                outcome?.kind === 'win' && victoryEffect === match.id ? 'active' : undefined
              }
            >
              <strong>{outcome?.title}</strong>
              <span>
                {busy
                  ? notice
                  : match.status === 'active' && !access?.allowed
                    ? 'Сетевая игра недоступна.'
                    : outcome?.detail}
              </span>
              {match.status === 'finished' && match.result !== '*' && (
                <span>Результат сохранён.</span>
              )}
            </section>
            {match.drawOfferedBy && match.status === 'active' && (
              <section className="asa-online-draw-offer">
                {match.drawOfferedBy === match[match.viewerColor].playerId ? (
                  'Вы предложили ничью.'
                ) : (
                  <>
                    <strong>Соперник предлагает ничью</strong>
                    <div>
                      <button
                        type="button"
                        disabled={busy || !connected}
                        onClick={() => control('draw-accept')}
                      >
                        Принять ничью
                      </button>
                      <button
                        type="button"
                        disabled={busy || !connected}
                        onClick={() => control('draw-decline')}
                      >
                        Отклонить ничью
                      </button>
                    </div>
                  </>
                )}
              </section>
            )}
            {match.moves.length ? (
              <ol className="asa-online-moves" aria-label="Ходы сетевой партии">
                {Array.from({ length: Math.ceil(match.moves.length / 2) }, (_, index) => (
                  <li key={index}>
                    <span>{index + 1}.</span>
                    <strong>
                      {match.moves[index * 2]?.san ?? match.moves[index * 2]?.notation}
                    </strong>
                    <strong>
                      {match.moves[index * 2 + 1]?.san ?? match.moves[index * 2 + 1]?.notation}
                    </strong>
                  </li>
                ))}
              </ol>
            ) : (
              <div className="asa-online-empty">Белые делают первый ход.</div>
            )}
            <div className="asa-online-controls">
              <button
                type="button"
                disabled={
                  busy || match.status !== 'active' || !connected || Boolean(match.drawOfferedBy)
                }
                onClick={() => control('draw-offer')}
              >
                Предложить ничью
              </button>
              <button
                type="button"
                className="danger"
                disabled={busy || match.status !== 'active' || !connected}
                onClick={() => {
                  navigation.current++;
                  if (window.confirm('Сдаться в этой партии?')) control('resign');
                }}
              >
                Сдаться
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setMatch(null);
                  setInvite(null);
                  void refreshHistory();
                }}
              >
                К приглашениям
              </button>
            </div>
            <p className="asa-network-notice" role="status">
              {connected
                ? busy
                  ? ''
                  : notice
                : 'Нет связи с сервером. Подключение восстановится автоматически.'}
            </p>
          </aside>
        </div>
      ) : (
        <div className="asa-network-lobby">
          {access?.allowed && (incoming.length > 0 || !!lobby?.outgoing.length) && (
            <div className="network-calls">
              {incoming.length > 0 && (
                <section className="asa-network-incoming" aria-label="Входящие вызовы">
                  <h3>Вас приглашают</h3>
                  {incoming.map((item) => (
                    <article key={item.invite.id} data-invite-id={item.invite.id}>
                      <LobbyAvatar player={item.from} />
                      <strong>{playerName(item.from.displayAlias)}</strong>
                      <small>
                        {SCOPE_LABEL[item.invite.scope]} · {item.invite.initialMs / 60000}+
                        {item.invite.incrementMs / 1000}
                      </small>
                      <div>
                        <button
                          type="button"
                          disabled={busy || lobby?.available === false}
                          onClick={() =>
                            void command(async () => {
                              const result = await api.accept(item.invite.code);
                              if (result.ok) resolveCall(gameKey, item.invite.id);
                              return result;
                            }, true)
                          }
                        >
                          Принять вызов
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void command(async () => {
                              const result = await api.decline(item.invite.id, item.invite.version);
                              if (result.ok) resolveCall(gameKey, item.invite.id);
                              return result;
                            })
                          }
                        >
                          Отклонить
                        </button>
                      </div>
                    </article>
                  ))}
                </section>
              )}
              {!!lobby?.outgoing.length && (
                <section className="asa-network-incoming" aria-label="Отправленные вызовы">
                  <h3>Ожидаем ответа</h3>
                  {lobby.outgoing.map((item) => (
                    <article key={item.invite.id}>
                      <LobbyAvatar player={item.to} />
                      <strong>{playerName(item.to.displayAlias)}</strong>
                      <small>{SCOPE_LABEL[item.invite.scope]}</small>
                      <div>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void command(() => api.cancel(item.invite.id, item.invite.version))
                          }
                        >
                          Отменить вызов
                        </button>
                      </div>
                    </article>
                  ))}
                </section>
              )}
            </div>
          )}
          {access?.allowed &&
            invite?.status === 'open' &&
            !lobby?.outgoing.some((item) => item.invite.id === invite.id) && (
              <section className="asa-online-card network-waiting">
                <strong>Ожидаем соперника</strong>
                {invite.pin && (
                  <>
                    <output className="asa-network-code" aria-label="Ваш код приглашения">
                      {invite.pin}
                    </output>
                    <span>
                      Код для друга · до{' '}
                      {new Date(invite.expiresAt).toLocaleTimeString('ru-RU', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        void navigator.clipboard
                          ?.writeText(invite.pin!)
                          .then(() => setNotice('Код скопирован.'))
                          .catch(() => setNotice('Выделите код вручную.'))
                      }
                    >
                      Скопировать код
                    </button>
                  </>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void command(() => api.cancel(invite.id, invite.version))}
                >
                  Отменить приглашение
                </button>
              </section>
            )}
          {notice && (
            <p className="asa-network-notice" role="status">
              {notice}
            </p>
          )}
          <section
            className="asa-online-card asa-network-options"
            aria-label="Настройки сетевой партии"
          >
            {loading ? (
              <p role="status">Проверяем доступ…</p>
            ) : !access?.allowed ? (
              <p role="status">
                {access
                  ? 'Сетевая игра сейчас недоступна по настройкам учителя или состоянию входа.'
                  : 'Не удалось проверить доступ. Повторим автоматически.'}
              </p>
            ) : (
              <>
                {access.scopes.length > 1 ? (
                  <label>
                    Круг соперников
                    <select
                      aria-label="Круг соперников для партии"
                      value={scope}
                      disabled={busy || invite?.status === 'open'}
                      onChange={(event) => setScope(event.target.value as ChessNetworkScope)}
                    >
                      {access.scopes.map((value) => (
                        <option key={value} value={value}>
                          {SCOPE_LABEL[value]}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <p className="asa-network-scope-note">
                    Круг соперников<strong>{SCOPE_LABEL[scope]}</strong>
                  </p>
                )}
                <div className="asa-network-match-settings">
                  <label>
                    Контроль времени
                    <select
                      aria-label="Контроль времени сетевой партии"
                      value={time}
                      disabled={busy}
                      onChange={(event) => setTime(Number(event.target.value))}
                    >
                      {TIMES.map((value, index) => (
                        <option key={value.label} value={index}>
                          {value.initialMs / 60000} мин
                          {value.incrementMs ? ' + ' + value.incrementMs / 1000 + ' с' : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Цвет
                    <select
                      aria-label="Ваш цвет"
                      value={color}
                      disabled={busy}
                      onChange={(event) => setColor(event.target.value as typeof color)}
                    >
                      <option value="random">Случайный</option>
                      <option value="white">Белые</option>
                      <option value="black">Чёрные</option>
                    </select>
                  </label>
                </div>
                {!waiting && !incoming.length && lobby?.available !== false && (
                  <details
                    className="asa-network-code-entry"
                    open={friendOpen}
                    onToggle={(e) => setFriendOpen(e.currentTarget.open)}
                  >
                    <summary>Игра по коду</summary>
                    <p>
                      Если друга нет в списке, создайте код и сообщите ему четыре цифры. Для прямого
                      вызова код не нужен.
                    </p>
                    <div className="network-pin">
                      <button
                        type="button"
                        className="primary-button"
                        disabled={busy || !access.scopes.includes(scope)}
                        onClick={() =>
                          void command(() =>
                            api.create({
                              scope,
                              colorPreference: color,
                              initialMs: TIMES[time]!.initialMs,
                              incrementMs: TIMES[time]!.incrementMs,
                            }),
                          )
                        }
                      >
                        Создать приглашение
                      </button>
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (code.length === 4 && !busy)
                            void command(() => api.accept(code), true);
                        }}
                      >
                        <label>
                          Код приглашения
                          <input
                            aria-label="Код приглашения"
                            type="text"
                            inputMode="numeric"
                            pattern="[0-9]{4}"
                            autoComplete="off"
                            placeholder="4 цифры"
                            maxLength={4}
                            value={code}
                            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 4))}
                          />
                        </label>
                        <button type="submit" disabled={busy || code.length !== 4}>
                          Принять приглашение
                        </button>
                      </form>
                    </div>
                  </details>
                )}
              </>
            )}
          </section>
          {access?.allowed && (
            <section className="asa-online-card asa-network-people" aria-label="Игроки в сети">
              <div className="game-roster-head">
                <h2>Игроки в сети · {SCOPE_LABEL[scope]}</h2>
                {lobby && lobby.available !== false && (
                  <span aria-label="Доступно игроков">
                    {search ? peers.length + ' / ' + lobby.players.length : lobby.players.length}
                  </span>
                )}
              </div>
              <p>
                Ваше имя здесь — <strong>{ownName}</strong>.{' '}
                {access.editable && (
                  <button
                    type="button"
                    className="network-edit-name"
                    onClick={() => setEditing((v) => !v)}
                  >
                    {editing ? 'Закрыть' : 'Изменить ник'}
                  </button>
                )}{' '}
                {scope === 'platform'
                  ? 'Можно пригласить любого доступного игрока.'
                  : scope === 'school'
                    ? 'В списке игроки вашей школы.'
                    : 'В списке ученики и педагоги из ваших классов.'}
              </p>
              {editing && access.editable && (
                <NicknameForm
                  card={{
                    alias: ownName,
                    custom: !/^Игрок [0-9a-f]{6}$/i.test(access.player.displayAlias),
                  }}
                  game={gameKey}
                  saved={(name) => {
                    setEditing(false);
                    setAccess({
                      ...access,
                      player: {
                        ...access.player,
                        displayAlias: name || 'Игрок ' + access.player.playerId.slice(0, 6),
                      },
                    });
                    setRetryAccess((v) => v + 1);
                  }}
                />
              )}
              {lobbyError ? (
                <div role="status">
                  <p>Не удалось обновить список игроков.</p>
                  <button type="button" onClick={() => setLobbyRevision((value) => value + 1)}>
                    Обновить игроков
                  </button>
                </div>
              ) : !lobby ? (
                <p role="status">Ищем доступных игроков…</p>
              ) : (
                <>
                  {lobby?.available === false && (
                    <p>У вас уже идёт партия. Вернитесь к ней через историю.</p>
                  )}
                  {lobby.available !== false && (lobby.players.length > 0 || query) && (
                    <div className="game-find-player">
                      <input
                        type="search"
                        aria-label="Поиск по игровому имени"
                        placeholder="Найти по игровому имени"
                        maxLength={80}
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                      />
                      {query && (
                        <button type="button" onClick={() => setQuery('')}>
                          Все игроки
                        </button>
                      )}
                    </div>
                  )}
                  {lobby?.available === false ? null : peers.length ? (
                    <ul className="asa-network-player-list">
                      {peers.map((peer) => {
                        const pending = lobby.outgoing.some(
                          (item) => item.to.playerId === peer.playerId,
                        );
                        return (
                          <li key={peer.playerId} data-player-id={peer.playerId}>
                            <LobbyAvatar player={peer} />
                            <span>
                              <strong>{playerName(peer.displayAlias)}</strong>
                              <small className="game-online-now">В сети</small>
                            </span>
                            <button
                              type="button"
                              disabled={busy || waiting || pending || lobby?.available === false}
                              onClick={() =>
                                void command(() =>
                                  api.challenge(peer.playerId, {
                                    scope,
                                    colorPreference: color,
                                    initialMs: TIMES[time]!.initialMs,
                                    incrementMs: TIMES[time]!.incrementMs,
                                  }),
                                )
                              }
                            >
                              {pending ? 'Вызов отправлен' : 'Пригласить играть'}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p>
                      {search
                        ? 'В этом списке нет такого имени. Проверьте написание или очистите поиск.'
                        : 'Попросите друга открыть сетевую игру. Когда он появится в списке, нажмите «Пригласить играть».'}
                    </p>
                  )}
                  {lobby.available !== false && lobby.players.length >= lobby.limit && (
                    <p>Показаны первые {lobby.limit} доступных игроков.</p>
                  )}
                </>
              )}
            </section>
          )}
          <section className="asa-online-card asa-network-history">
            {access?.allowed && <Champions game={gameKey} scopes={access.scopes} />}
            <h2>Мои сетевые партии</h2>
            {!history.length ? (
              <p>
                {loading || historyBusy
                  ? 'Загружаем партии…'
                  : historyError
                    ? 'Список временно недоступен.'
                    : 'Здесь появятся ваши партии.'}
              </p>
            ) : (
              history.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  data-match-id={item.id}
                  disabled={busy}
                  onClick={() =>
                    void command(async () => {
                      const result = await api.match(item.id);
                      return result.ok
                        ? { ...result, data: { match: result.data.match, replayed: false } }
                        : result;
                    })
                  }
                >
                  <strong>
                    {labelFor(item.white)} — {labelFor(item.black)}
                  </strong>
                  <span>
                    {item.status === 'aborted'
                      ? 'Остановлена без результата'
                      : item.status === 'active'
                        ? 'Продолжить партию'
                        : resultLabel(item.result, item.termination)}
                  </span>
                </button>
              ))
            )}
            {nextCursor && (
              <button
                type="button"
                disabled={historyBusy || busy}
                onClick={() => void refreshHistory(nextCursor)}
              >
                Загрузить ещё партии
              </button>
            )}
          </section>
        </div>
      )}
    </main>
  );
}
