import { playerName } from './player-name';
import { useEffect, useState, useRef } from 'react';
import { call } from '../api-call';
import type { ChessNetworkScope, ChessNetworkAccess } from '@asa-lab/contracts';
import './champions.css';
import './game-header.css';
export const seconds = (ms: number) => (ms / 1000).toFixed(2).replace('.', ',') + ' с';
import { disciplines, orderedAwards, HonorRings, type Award, type Discipline } from './HonorRings';
export { HonorRings, honorLabel } from './HonorRings';
type Leader = {
  honors?: Award[];
  alias: string;
  score?: number;
  me: boolean;
  wins: number;
  games: number;
  rank?: number;
  avatar: string;
  custom: boolean;
  editable?: boolean;
  avatarOnly: boolean;
};
type Scores = {
  rooms?: { id: string; title: string; teacher: boolean }[];
  room?: string;
  leaders: Leader[];
  self: Leader;
  recent: number | null;
  personal: number | null;
  badges: string[] | null;
  wins: number | null;
};
type Game = 'chess' | 'checkers' | 'schulte' | 'memory' | 'chess-bots' | 'checkers-bots';
const names = { platform: 'Платформа', classroom: 'Класс', school: 'Школа' };
export function useCircles(
  game: 'chess' | 'checkers' | 'schulte' | 'memory' = 'chess',
  enabled = true,
) {
  const [unavailable, setUnavailable] = useState(false);
  const [scopes, setScopes] = useState<ChessNetworkScope[]>([]);
  const [scope, setScope] = useState<ChessNetworkScope>();
  const [ready, setReady] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const refresh = () => retry((n) => n + 1);
    void call<Pick<ChessNetworkAccess, 'allowed' | 'scopes'>>('/api/games/' + game + '/access', {
      cache: 'no-store',
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
    }).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok && result.data?.allowed && Array.isArray(result.data.scopes)) {
        setScopes(result.data.scopes);
        setScope((previous) =>
          previous && result.data.scopes.includes(previous)
            ? previous
            : result.data.scopes.includes('platform')
              ? 'platform'
              : result.data.scopes[0],
        );
      } else if (result.ok || result.status === 401 || result.status === 403) {
        setScope(undefined);
        setScopes([]);
      }
      const transient = !result.ok && result.status !== 401 && result.status !== 403;
      if (transient) window.addEventListener('online', refresh, { once: true });
      setUnavailable(transient);
      setReady(true);
    });
    return () => {
      controller.abort();
      window.removeEventListener('online', refresh);
    };
  }, [attempt, game, enabled]);
  const picker =
    scopes.length > 1 ? (
      <select
        aria-label="Круг игроков"
        value={scope}
        onChange={(e) => setScope(e.target.value as ChessNetworkScope)}
      >
        {scopes.map((s) => (
          <option key={s} value={s}>
            {names[s]}
          </option>
        ))}
      </select>
    ) : scope ? (
      <span>{names[scope]}</span>
    ) : null;
  const reconnect =
    unavailable && !scope ? (
      <button className="game-reconnect" type="button" onClick={() => retry((n) => n + 1)}>
        Повторить подключение
      </button>
    ) : null;
  return { scope, scopes, picker, ready, reconnect };
}
export function useScores(game: Game, scope?: ChessNetworkScope, size = 5) {
  const [state, setState] = useState<{ key: string; data: Scores | null }>();
  const [days, changeDays] = useState(() => {
    try {
      return localStorage.getItem('asa.game.period') === '7' ? 7 : 30;
    } catch {
      return 30;
    }
  });
  const setDays = (period: number) => {
    changeDays(period);
    try {
      localStorage.setItem('asa.game.period', String(period));
    } catch {
      /* Private browsing. */
    }
  };
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState('');
  const requestedKey = useRef<string>();
  const [selectedRoom, selectRoom] = useState<string>();
  const room = scope === 'classroom' ? selectedRoom : undefined;
  const key = [game, scope, size, days, room].join('/');
  const [retry, setRetry] = useState(0);
  // A score invalidates the displayed snapshot without competing with play.
  // Only an explicit opening after a change needs another leaderboard read.
  const changed = useRef(false);
  useEffect(() => {
    if (!scope) return;
    const bots = game.endsWith('-bots');
    const event = bots
      ? 'bot-score'
      : game === 'chess' || game === 'checkers'
        ? 'network-victory'
        : game + '-score';
    const invalidate = (e: Event) => {
      if (!bots || game === (e as CustomEvent<string>).detail + '-bots') changed.current = true;
    };
    window.addEventListener(event, invalidate);
    return () => window.removeEventListener(event, invalidate);
  }, [game, scope]);
  useEffect(() => {
    if (!scope || failed !== key || loading) return;
    const retryOnReconnect = () => setRetry((n) => n + 1);
    window.addEventListener('online', retryOnReconnect);
    return () => window.removeEventListener('online', retryOnReconnect);
  }, [failed, key, loading, scope]);
  useEffect(() => {
    if (!scope) {
      requestedKey.current = undefined;
      setFailed('');
      setLoading(false);
      setState(undefined);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    // Coalesce rapid filter changes before they reach the database. Never poll.
    const load = () => {
      // Invalidate again if a newer result arrives while this read is in flight.
      changed.current = false;
      requestedKey.current = key;
      void call<Scores>(
        '/api/games/champions/' +
          game +
          '?scope=' +
          scope +
          '&size=' +
          size +
          '&days=' +
          days +
          (room ? '&classroom=' + encodeURIComponent(room) : ''),
        {
          cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        },
      ).then((response) => {
        if (controller.signal.aborted) return;
        setLoading(false);
        if (response.ok && Array.isArray(response.data?.leaders) && response.data.self) {
          setState({ key, data: response.data });
          setFailed('');
        } else {
          const denied = !response.ok && [401, 403].includes(response.status);
          setState((prev) =>
            !denied && prev?.key === key && prev.data ? prev : { key, data: null },
          );
          setFailed(key);
        }
      });
    };
    let pending: ReturnType<typeof setTimeout> | undefined;
    if (requestedKey.current && requestedKey.current !== key) pending = setTimeout(load, 220);
    else load();
    return () => {
      clearTimeout(pending);
      controller.abort();
    };
  }, [game, scope, size, key, days, retry, room]);
  return {
    game,
    scope,
    loading,
    stale: failed === key,
    days,
    setDays,
    selectRoom,
    data: state?.key === key ? state.data : undefined,
    reload: () => setRetry((n) => n + 1),
    onOpen: () => {
      if (changed.current) setRetry((n) => n + 1);
      window.dispatchEvent(new Event('game-standings-open'));
    },
  };
}
export function Results({
  scores,
  mode,
  onSelect,
}: {
  onSelect?: (index: number) => void;
  scores: ReturnType<typeof useScores>;
  mode: 'time' | 'bots' | 'wins';
}) {
  const rows = scores.data?.leaders;
  return scores.data === null ? (
    <button type="button" disabled={scores.loading} onClick={scores.reload}>
      Повторить загрузку
    </button>
  ) : !rows ? (
    <p role="status">Загружаем…</p>
  ) : rows.length ? (
    <ol>
      {rows.map((r, i) => (
        <li key={i} className={r.me ? 'is-me' : ''}>
          <span className="gp-place">{i + 1}</span>
          <MedalAvatar player={r} />
          <strong>
            {r.avatarOnly ? (r.me ? 'Вы' : 'Игрок') : playerName(r.alias) + (r.me ? ' · Вы' : '')}
            {mode === 'bots' && <small>Побед {r.wins}</small>}
          </strong>
          <b>{mode === 'time' ? seconds(r.score ?? 0) : r.score}</b>
          {onSelect && (
            <button
              type="button"
              className="gp-row-open"
              aria-label={'Место ' + (i + 1) + (r.avatarOnly ? '' : ' · ' + playerName(r.alias))}
              onClick={() => onSelect(i)}
            />
          )}
        </li>
      ))}
      {scores.data?.self?.rank && !rows.some((r) => r.me) ? (
        <li className="is-me">
          <span className="gp-place">{scores.data.self.rank}</span>
          <MedalAvatar player={scores.data.self} />
          <strong>Вы</strong>
          <b>{mode === 'time' ? seconds(scores.data.self.score ?? 0) : scores.data.self.score}</b>
        </li>
      ) : null}
    </ol>
  ) : (
    <p className="game-empty">Первое место свободно</p>
  );
}
export function Champions({
  game,
  scopes,
}: {
  game: 'chess' | 'checkers';
  scopes: ChessNetworkScope[];
}) {
  const [circle, setCircle] = useState<ChessNetworkScope>();
  const scope =
    circle && scopes.includes(circle)
      ? circle
      : scopes.includes('platform')
        ? 'platform'
        : scopes[0];
  const [loaded, setLoaded] = useState(false);
  const scores = useScores(game, loaded ? scope : undefined);
  if (!scope) return null;
  return (
    <details
      className="game-champions"
      onToggle={(e) => {
        if (e.currentTarget.open) {
          setLoaded(true);
          scores.onOpen();
        }
      }}
    >
      <summary>
        Лидеры за {scores.days} дней · {names[scope]}
      </summary>
      {loaded && (
        <>
          {scopes.length > 1 && (
            <select
              aria-label="Круг рейтинга"
              value={scope}
              onChange={(e) => setCircle(e.target.value as ChessNetworkScope)}
            >
              {scopes.map((s) => (
                <option key={s} value={s}>
                  {names[s]}
                </option>
              ))}
            </select>
          )}
          <Period scores={scores} />
          <RoomPicker scores={scores} />
          <small>Победы в сетевых партиях · Топ-10</small>
          <Results scores={scores} mode="wins" />
        </>
      )}
    </details>
  );
}
export function useBotRanking(game: 'chess' | 'checkers', enabled = true) {
  const circles = useCircles(game, enabled);
  const scope = enabled ? circles.scope : undefined;
  const picker = circles.picker;
  const scores = useScores(game === 'chess' ? 'chess-bots' : 'checkers-bots', scope);
  const data = scores.data;
  const badge = (id: string) =>
    data?.badges?.includes(id) ? <span className="bot-beaten">✓ Побеждён</span> : null;
  const panel = scope ? (
    <details
      className="game-champions bot-ranks"
      onToggle={(e) => {
        if (e.currentTarget.open) scores.onOpen();
      }}
    >
      <summary>
        Против ботов · {scores.days} дней {data ? ' · ' + (data.recent ?? 0) + ' очк.' : ''}
      </summary>
      <Period scores={scores} />
      <RoomPicker scores={scores} />
      <div className="bot-stats">
        {picker}
        <b>
          Побед {data?.wins ?? 0} · Соперников {data?.badges?.length ?? 0}
        </b>
      </div>
      <small>Топ-10 по очкам. Одинаковая партия учитывается один раз.</small>
      <Results scores={scores} mode="bots" />
    </details>
  ) : null;
  return { badge, panel };
}

type Board = ReturnType<typeof useScores>;
function RoomPicker({ scores }: { scores: Board }) {
  if (scores.scope !== 'classroom') return null;
  const rooms = scores.data?.rooms;
  const current = rooms?.find((r) => r.id === scores.data?.room);
  if (!current || !rooms) return null;
  return (
    <div className="gp-room">
      {rooms.length > 1 ? (
        <select
          aria-label="Класс для рейтинга"
          value={current.id}
          onChange={(event) => scores.selectRoom(event.target.value)}
        >
          {rooms.map((room) => (
            <option key={room.id} value={room.id}>
              {room.title}
            </option>
          ))}
        </select>
      ) : (
        <strong>{current.title}</strong>
      )}
      {current.teacher && (
        <small>Вы участвуете как педагог. Учитываются результаты этого класса.</small>
      )}
    </div>
  );
}
export function Period({ scores }: { scores: Board }) {
  return (
    <div className="game-period" role="group" aria-label="Период рейтинга">
      {[7, 30].map((days) => (
        <button
          type="button"
          key={days}
          aria-pressed={scores.days === days}
          onClick={() => scores.setDays(days)}
        >
          {days} дней
        </button>
      ))}
    </div>
  );
}

export function HomeLeaders({
  game,
  scopes,
}: {
  game: 'chess' | 'checkers';
  scopes: ChessNetworkScope[];
}) {
  const [circle, setCircle] = useState<ChessNetworkScope>();
  const scope =
    circle && scopes.includes(circle)
      ? circle
      : scopes.includes('platform')
        ? 'platform'
        : scopes[0];
  const [bots, setBots] = useState(false);
  const scores = useScores(
    bots ? (game === 'chess' ? 'chess-bots' : 'checkers-bots') : game,
    scope,
  );
  return (
    <Podium scores={scores} title={bots ? 'Против ботов' : 'По сети'}>
      <div className="game-filters">
        <select
          aria-label="Вид рейтинга"
          value={bots ? 'bots' : 'players'}
          onChange={(e) => setBots(e.target.value === 'bots')}
        >
          <option value="players">По сети</option>
          <option value="bots">С ботами</option>
        </select>
        {scopes.length > 1 && (
          <select
            aria-label="Круг рейтинга"
            value={scope}
            onChange={(e) => setCircle(e.target.value as ChessNetworkScope)}
          >
            {scopes.map((s) => (
              <option key={s} value={s}>
                {names[s]}
              </option>
            ))}
          </select>
        )}
        <Period scores={scores} />
      </div>
    </Podium>
  );
}

export function NicknameForm({
  card,
  game,
  saved,
}: {
  card: { alias: string; custom?: boolean | undefined };
  game: string;
  saved: (name: string) => void;
}) {
  const [name, setName] = useState(card.custom ? card.alias : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save() {
    if (busy) return;
    setBusy(true);
    const response = await call('/api/games/profile/' + game.split('-')[0], {
      method: 'PUT',
      body: JSON.stringify({ nickname: name.trim() }),
    });
    if (response.ok) {
      saved(name.trim());
    } else {
      setError(
        response.status === 403
          ? 'Учитель ограничил смену ника.'
          : 'Не удалось сохранить ник. Проверьте ввод и повторите.',
      );
    }
    setBusy(false);
  }
  return (
    <form
      className="game-nick"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label>
        Ник для этой игры
        <input
          placeholder={playerName(card.alias)}
          value={name}
          onChange={(e) => setName(e.target.value)}
          minLength={2}
          maxLength={20}
          pattern="[а-яА-ЯёЁa-zA-Z0-9_\-]*"
        />
      </label>
      <small>
        2–20 символов. Буквы, цифры, дефис или подчёркивание. Оставьте поле пустым для сброса.
      </small>
      <button type="submit" disabled={busy}>
        Сохранить ник
      </button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

export function useMatchHonors(game: 'chess' | 'checkers', id?: string) {
  const [state, setState] = useState<{ key: string; white: Award[]; black: Award[] }>();
  const key = game + '/' + id;
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    void call<{ white: Award[]; black: Award[] }>(
      '/api/games/match-honors/' + game + '/' + encodeURIComponent(id),
      { cache: 'no-store', signal: controller.signal },
    ).then((result) => {
      if (controller.signal.aborted || !result.ok) return;
      const list = orderedAwards;
      setState({ key, white: list(result.data?.white), black: list(result.data?.black) });
    });
    return () => controller.abort();
  }, [game, id, key]);
  return state?.key === key ? state : undefined;
}
function MedalAvatar({ player }: { player: Leader }) {
  const sports = orderedAwards(player.honors);
  return (
    <span className="honor-face" data-count={sports.length}>
      <img src={player.avatar} alt="" />
      <HonorRings sports={sports} />
    </span>
  );
}
export function Podium({
  scores,
  title,
  children,
}: {
  scores: Board;
  title: string;
  children?: React.ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const table = useRef<HTMLDialogElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [index, setIndex] = useState(-1);
  const self = scores.data?.self;
  const rows = scores.data?.leaders ?? [];
  const card = index === -1 ? self : rows[index];
  const open = (i: number) => {
    setIndex(i);
    dialog.current?.showModal();
  };
  const memory = scores.game === 'memory',
    timed = scores.game === 'schulte',
    bots = scores.game.endsWith('-bots');
  const metric = memory ? 'Максимум цифр' : timed ? 'Лучшее время' : bots ? 'Очки' : 'Победы';
  const value = (r: Leader) =>
    !r.score ? '—' : timed ? seconds(r.score) : String(r.score) + (bots ? ' очк.' : '');
  useEffect(() => {
    if (!card && dialog.current?.open) dialog.current.close();
  }, [card]);
  if (!scores.scope) return null;
  return (
    <div className="game-podium">
      <div className="gp-medals" aria-label="Тройка лидеров">
        {[0, 1, 2].map((i) => {
          const r = rows[i];
          return r ? (
            <button
              type="button"
              key={i}
              className="gp-winner"
              title={(r.avatarOnly ? 'Место ' + (i + 1) : playerName(r.alias)) + ' · ' + value(r)}
              onClick={() => open(i)}
              aria-label={
                'Место ' +
                (i + 1) +
                (r.avatarOnly ? '' : ' · ' + playerName(r.alias)) +
                ' · ' +
                value(r)
              }
            >
              <span>
                <MedalAvatar player={r} />
                <b>{i + 1}</b>
              </span>
            </button>
          ) : null;
        })}
      </div>
      <button
        className="gp-ten"
        aria-label="Достижения"
        aria-haspopup="dialog"
        type="button"
        onClick={() => {
          scores.onOpen();
          setExpanded(true);
          table.current?.showModal();
        }}
      >
        <svg
          aria-hidden="true"
          width="21"
          height="21"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M6 3h12v6a6 6 0 0 1-12 0zM6 5H2q0 7 5 7m11-7h4q0 7-5 7m-5 3v5m-4 1h8" />
        </svg>
        <span>Достижения</span>
      </button>
      <dialog
        className="gp-table game-champions"
        ref={table}
        onClose={() => setExpanded(false)}
        aria-label="Десятка лидеров"
      >
        <button
          className="gp-close"
          type="button"
          aria-label="Закрыть рейтинг"
          onClick={() => table.current?.close()}
        >
          ×
        </button>
        <h2>Достижения</h2>
        {children}
        <RoomPicker scores={scores} />
        {self && (
          <button
            className="gp-me"
            type="button"
            aria-label="Мой игровой профиль"
            onClick={() => open(-1)}
          >
            <MedalAvatar player={self} />
            <span>
              <strong>{self.avatarOnly ? 'Вы' : playerName(self.alias)}</strong>
              <small>
                {self.rank ? 'Место ' + self.rank : 'Мой профиль'} {self.editable ? '✎' : ''}
              </small>
            </span>
          </button>
        )}
        {self && (
          <button
            className="gp-refresh"
            disabled={scores.loading}
            type="button"
            onClick={() => {
              scores.reload();
              window.dispatchEvent(new Event('game-standings-refresh'));
            }}
          >
            {scores.stale ? 'Повторить обновление' : 'Обновить данные'}
          </button>
        )}
        <h3>{timed ? 'Самые быстрые' : memory ? 'Самые длинные числа' : 'Топ-10'}</h3>
        <p>
          {title} · {scores.days} дней · {metric}
        </p>
        {expanded && (
          <Results scores={scores} mode={timed ? 'time' : bots ? 'bots' : 'wins'} onSelect={open} />
        )}
      </dialog>
      <dialog ref={dialog} className="game-profile" aria-label="Игровая карточка">
        {card && (
          <>
            <button
              type="button"
              className="gp-close"
              aria-label="Закрыть карточку"
              onClick={() => dialog.current?.close()}
            >
              ×
            </button>
            <MedalAvatar player={card} />
            <h2>{card.avatarOnly ? (card.me ? 'Вы' : 'Игрок') : playerName(card.alias)}</h2>
            <p>
              {title} · {scores.days} дней
            </p>
            <dl>
              <div>
                <dt>Место</dt>
                <dd>{card.rank ? '№ ' + card.rank : '—'}</dd>
              </div>
              {!memory && (
                <div>
                  <dt>{timed ? 'Попытки' : bots ? 'Победы' : 'Партии'}</dt>
                  <dd>{card.games}</dd>
                </div>
              )}
              <div>
                <dt>{metric}</dt>
                <dd>{value(card)}</dd>
              </div>
            </dl>
            {!!card.honors?.length && (
              <div className="gp-honors">
                <strong>Награды за {scores.days} дней</strong>
                <div>
                  {(Object.keys(disciplines) as Discipline[])
                    .filter(
                      (game) => card.honors?.includes(game) || card.honors?.includes(`${game}-10`),
                    )
                    .map((game) => (
                      <span key={game} className={'honor-' + game}>
                        {disciplines[game]} · {card.honors?.includes(game) ? 'Топ-3' : 'Топ-10'}
                      </span>
                    ))}
                </div>
              </div>
            )}
            {card.me && self?.editable && (
              <NicknameForm card={self} game={scores.game} saved={scores.reload} />
            )}
          </>
        )}
      </dialog>
    </div>
  );
}
