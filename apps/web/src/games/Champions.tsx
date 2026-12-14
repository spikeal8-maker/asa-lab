import { useEffect, useState, useRef } from 'react';
import { call } from '../api-call';
import type { ChessNetworkScope, ChessNetworkAccess } from '@asa-lab/contracts';
import './champions.css';
export const seconds = (ms: number) => (ms / 1000).toFixed(2).replace('.', ',') + ' с';
const disciplines = { chess: 'Шахматы', checkers: 'Шашки', schulte: 'Шульте' };
type Discipline = keyof typeof disciplines;
type Award = Discipline | `${Discipline}-10`;
const games = Object.keys(disciplines) as Discipline[];
function orderedAwards(items?: Award[]): Award[] {
  if (!Array.isArray(items)) return [];
  const result: Award[] = [];
  for (const game of games) {
    if (items.includes(game)) result.push(game);
    else if (items.includes(`${game}-10`)) result.push(`${game}-10`);
  }
  return result;
}
export function honorLabel(items: Award[]) {
  const podium = items.filter((a) => !a.endsWith('-10')).length;
  if (podium && podium < items.length) return 'Топ-3 и топ-10';
  return (
    (podium ? 'Топ-3' : 'Топ-10') + ' · ' + (items.length === 1 ? '1 игра' : items.length + ' игры')
  );
}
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
  leaders: Leader[];
  self: Leader;
  recent: number | null;
  personal: number | null;
  badges: string[] | null;
  wins: number | null;
};
type Game = 'chess' | 'checkers' | 'schulte' | 'chess-bots' | 'checkers-bots';
const names = { platform: 'Платформа', classroom: 'Класс', school: 'Школа' };
export function useCircles() {
  const [scopes, setScopes] = useState<ChessNetworkScope[]>([]);
  const [scope, setScope] = useState<ChessNetworkScope>();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void call<ChessNetworkAccess>('/api/games/chess/access', {
      cache: 'no-store',
      signal: controller.signal,
    }).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok && result.data.allowed) {
        setScopes(result.data.scopes);
        setScope(result.data.scopes[0]);
      }
      setReady(true);
    });
    return () => controller.abort();
  }, []);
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
  return { scope, picker, ready };
}
export function useScores(game: Game, scope?: ChessNetworkScope, size = 5, revision = 0) {
  const [state, setState] = useState<{ key: string; data: Scores | null }>();
  const [days, setDays] = useState(30);
  const [retry, setRetry] = useState(0);
  const key = [game, scope, size, revision, retry, days].join('/');
  useEffect(() => {
    if (!scope) return;
    const controller = new AbortController();
    void call<Scores>(
      '/api/games/champions/' + game + '?scope=' + scope + '&size=' + size + '&days=' + days,
      {
        cache: 'no-store',
        signal: controller.signal,
      },
    ).then((response) => {
      if (!controller.signal.aborted)
        setState({
          key,
          data: response.ok && Array.isArray(response.data?.leaders) ? response.data : null,
        });
    });
    return () => controller.abort();
  }, [game, scope, size, key, days]);
  return {
    game,
    days,
    setDays,
    data: state?.key === key ? state.data : undefined,
    reload: () => setRetry(retry + 1),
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
    <button type="button" onClick={scores.reload}>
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
            {r.avatarOnly ? (r.me ? 'Вы' : 'Игрок') : r.alias + (r.me ? ' · Вы' : '')}
            {mode === 'bots' && <small>Побед {r.wins}</small>}
          </strong>
          <b>{mode === 'time' ? seconds(r.score ?? 0) : r.score}</b>
          {onSelect && (
            <button
              type="button"
              className="gp-row-open"
              aria-label={'Место ' + (i + 1) + (r.avatarOnly ? '' : ' · ' + r.alias)}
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
  scope,
}: {
  game: 'chess' | 'checkers';
  scope: ChessNetworkScope;
}) {
  const [open, setOpen] = useState(false);
  const scores = useScores(game, open ? scope : undefined);
  return (
    <details className="game-champions" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        Лидеры за {scores.days} дней · {names[scope]}
      </summary>
      {open && (
        <>
          <Period scores={scores} />
          <small>Победы в сетевых партиях · Топ-10</small>
          <Results scores={scores} mode="wins" />
        </>
      )}
    </details>
  );
}
export function useBotRanking(game: 'chess' | 'checkers') {
  const { scope, picker } = useCircles();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const refresh = () => setRevision((v) => v + 1);
    window.addEventListener('bot-score', refresh);
    return () => window.removeEventListener('bot-score', refresh);
  }, []);
  const scores = useScores(game === 'chess' ? 'chess-bots' : 'checkers-bots', scope, 5, revision);
  const data = scores.data;
  const badge = (id: string) =>
    data?.badges?.includes(id) ? <span className="bot-beaten">✓ Побеждён</span> : null;
  const panel = scope ? (
    <details className="game-champions bot-ranks">
      <summary>
        Против ботов · {scores.days} дней {data ? ' · ' + (data.recent ?? 0) + ' очк.' : ''}
      </summary>
      <Period scores={scores} />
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
  const [circle, setCircle] = useState(scopes[0]);
  const scope = circle && scopes.includes(circle) ? circle : scopes[0];
  const [bots, setBots] = useState(false);
  const scores = useScores(
    bots ? (game === 'chess' ? 'chess-bots' : 'checkers-bots') : game,
    scope,
  );
  useEffect(() => {
    const reload = () => scores.reload();
    window.addEventListener('bot-score', reload);
    return () => window.removeEventListener('bot-score', reload);
  }, [scores.reload]);
  return (
    <section className="game-standings">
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
      <Podium scores={scores} title={bots ? 'Против ботов' : 'По сети'} />
    </section>
  );
}

function NicknameForm({ card, scores }: { card: Leader; scores: Board }) {
  const [name, setName] = useState(card.custom ? card.alias : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save() {
    if (busy) return;
    setBusy(true);
    const response = await call('/api/games/profile/' + scores.game.split('-')[0], {
      method: 'PUT',
      body: JSON.stringify({ nickname: name.trim() }),
    });
    if (response.ok) {
      scores.reload();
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
          placeholder={card.alias}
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

export function HonorRings({ sports }: { sports: Award[] }) {
  return sports.length ? (
    <svg viewBox="0 0 64 64" aria-hidden="true">
      {sports.map((sport, i) => (
        <g
          key={sport}
          className={'honor-' + sport.split('-')[0] + (sport.endsWith('-10') ? ' honor-ten' : '')}
        >
          <circle cx="32" cy="32" r={sports.length === 1 ? 27 : 23 + 4 * i} />
          {!sport.endsWith('-10') && (
            <path
              d="M32 0 L33.5 4.5 L38 6 L33.5 7.5 L32 12 L30.5 7.5 L26 6 L30.5 4.5Z"
              transform={'translate(0 ' + (sports.length === 1 ? -1 : 3 - 4 * i) + ')'}
            />
          )}
        </g>
      ))}
    </svg>
  ) : null;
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
export function Podium({ scores, title }: { scores: Board; title: string }) {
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
  const timed = scores.game === 'schulte',
    bots = scores.game.endsWith('-bots');
  const value = (r: Leader) =>
    !r.score ? '—' : timed ? seconds(r.score) : String(r.score) + (bots ? ' очк.' : '');
  if (!self)
    return (
      <div className="game-podium">
        {scores.data === null ? (
          <button type="button" onClick={scores.reload}>
            Обновить рейтинг
          </button>
        ) : null}
      </div>
    );
  return (
    <div className="game-podium">
      <button
        className="gp-me"
        type="button"
        aria-label="Мой игровой профиль"
        onClick={() => open(-1)}
      >
        <MedalAvatar player={self} />
        <span>
          <strong>{self.avatarOnly ? 'Вы' : self.alias}</strong>
          <small>
            {self.rank ? 'Место ' + self.rank : 'Мой профиль'} {self.editable ? '✎' : ''}
          </small>
        </span>
      </button>
      <div className="gp-medals" aria-label="Тройка лидеров">
        {[0, 1, 2].map((i) => {
          const r = rows[i];
          return r ? (
            <button
              type="button"
              key={i}
              className="gp-winner"
              onClick={() => open(i)}
              aria-label={
                'Место ' + (i + 1) + (r.avatarOnly ? '' : ' · ' + r.alias) + ' · ' + value(r)
              }
            >
              <span>
                <MedalAvatar player={r} />
                <b>{i + 1}</b>
              </span>
              <strong>{r.avatarOnly ? value(r) : r.alias}</strong>
            </button>
          ) : (
            <span key={i} className="gp-vacant" title="Свободное место">
              {i + 1}
            </span>
          );
        })}
      </div>
      <button
        className="gp-ten"
        type="button"
        onClick={() => {
          setExpanded(true);
          table.current?.showModal();
        }}
      >
        Топ-10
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
        <h2>Топ-10</h2>
        <p>
          {title} · {scores.days} дней · {timed ? 'Лучшее время' : bots ? 'Очки' : 'Победы'}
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
            <h2>{card.avatarOnly ? (card.me ? 'Вы' : 'Игрок') : card.alias}</h2>
            <p>
              {title} · {scores.days} дней
            </p>
            <dl>
              <div>
                <dt>Место</dt>
                <dd>{card.rank ? '№ ' + card.rank : '—'}</dd>
              </div>
              <div>
                <dt>{timed ? 'Попытки' : bots ? 'Победы' : 'Партии'}</dt>
                <dd>{card.games}</dd>
              </div>
              <div>
                <dt>{timed ? 'Лучшее время' : bots ? 'Очки' : 'Победы'}</dt>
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
            {card.me && self.editable && <NicknameForm card={self} scores={scores} />}
          </>
        )}
      </dialog>
    </div>
  );
}
