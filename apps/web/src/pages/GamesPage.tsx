import type { ChessNetworkLobby } from '@asa-lab/contracts';
import { useGameInvitations } from '../games/game-notifications';
import { GameInvitationBadge } from '../games/GameInvitationBadge';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { api, type ModuleSummary } from '../api';
import { GAMES, type GameKey } from '../games/game-catalog';
import { openGame } from '../games/open-game';
import { gameAccessApi, gameAccessMessage, type GameAdmission } from '../games/game-access-api';
import './games.css';

const Schulte = lazy(() => import('../games/Schulte'));

async function network(game: GameKey) {
  return game === 'chess'
    ? (await import('../chess/chess-network-api')).chessNetworkApi
    : (await import('../checkers/checkers-network-api')).checkersNetworkApi;
}
type CallCard = ChessNetworkLobby['incoming'][number];
function InvitationCards({
  game,
  ids,
  busy,
  onAccept,
}: {
  game: GameKey;
  ids: string;
  busy: boolean;
  onAccept: (card: CallCard) => void;
}) {
  const [cards, setCards] = useState<CallCard[]>([]);
  useEffect(() => {
    let current = true;
    async function read() {
      const client = await network(game);
      if (!current) return;
      const access = await client.access();
      if (!current || !access.ok || !access.data.allowed) return;
      const scope = access.data.scopes[0];
      if (!scope) return;
      const lobby = await client.lobby(scope);
      if (current && lobby.ok && lobby.data.available) setCards(lobby.data.incoming);
    }
    void read().catch(() => {
      /* The game card still opens the inbox. */
    });
    return () => {
      current = false;
    };
  }, [game, ids]);
  return (
    <>
      {cards
        .filter((card) => ids.split(',').includes(card.invite.id))
        .map((card) => (
          <article key={card.invite.id} className="game-call">
            <img src={card.from.avatarUrl} alt="" width={44} height={44} />
            <div>
              <strong>
                {/^Игрок [0-9a-f]{6}$/i.test(card.from.displayAlias)
                  ? 'Вас приглашают играть'
                  : card.from.displayAlias + ' приглашает играть'}
              </strong>
              <span>
                {game === 'chess' ? 'Шахматы' : 'Шашки'} · {card.invite.initialMs / 60000} мин
                {card.invite.incrementMs > 0 ? ' + ' + card.invite.incrementMs / 1000 + ' с' : ''}
              </span>
            </div>
            <button
              className="primary-button"
              disabled={busy}
              type="button"
              onClick={() => onAccept(card)}
            >
              Принять и играть
            </button>
          </article>
        ))}
    </>
  );
}
export function GamesPage({
  onOpenGame,
}: {
  onOpenGame: (id: string, game: GameKey) => void;
}): JSX.Element {
  const [training, setTraining] = useState(false);
  const invitations = useGameInvitations();
  const invitesFor = (game: GameKey) =>
    invitations.incoming.filter((item) => (item.game ?? 'chess') === game).length;
  const [modules, setModules] = useState<ModuleSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [admissions, setAdmissions] = useState<Partial<Record<GameKey, GameAdmission>>>({});
  const [opening, setOpening] = useState<GameKey | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const busy = useRef(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const fail = () => {
      if (active) setError('Не удалось загрузить игры. Попробуйте ещё раз.');
    };
    setError(null);
    void api.listModules().then((result) => {
      if (!active) return;
      if (result.ok) setModules(result.data.items);
      else {
        setModules((prev) => prev ?? []);
        fail();
      }
    }, fail);
    for (const { key } of GAMES) {
      void gameAccessApi.read(key).then((result) => {
        if (!active) return;
        if (result.ok) {
          if (!result.data.granted) setTraining(false);
          setAdmissions((previous) => ({ ...previous, [key]: result.data }));
        } else {
          if (result.status === 401 || result.status === 403)
            setAdmissions((previous) => ({ ...previous, [key]: undefined }));
          fail();
        }
      }, fail);
    }
    return () => {
      active = false;
    };
  }, [loadAttempt]);

  useEffect(() => {
    const refresh = () => {
      if (!document.hidden && !busy.current) setLoadAttempt((n) => n + 1);
    };
    window.addEventListener('online', refresh);
    window.addEventListener('focus', refresh);

    return () => {
      window.removeEventListener('online', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, []);
  async function play(game: GameKey, card?: CallCard): Promise<void> {
    if (busy.current) return;
    busy.current = true;
    setOpening(game);
    setError(null);
    try {
      const save = await openGame(game);
      if (mounted.current) {
        if (card) {
          const client = await network(game);
          if (!mounted.current) return;
          const accepted = await client.accept(card.invite.code);
          if (!mounted.current) return;
          if (!accepted.ok && accepted.status >= 400 && accepted.status < 500) {
            setError(accepted.error.message);
            return;
          }
          // History recovers the active game even when the accept response was lost.
        }
        if (card || invitesFor(game) > 0)
          window.location.hash = `#/${game}/${encodeURIComponent(save.id)}/network`;
        else onOpenGame(save.id, game);
      }
    } catch (failure) {
      if (mounted.current)
        setError(
          failure instanceof Error ? failure.message : 'Игра не открылась. Попробуйте ещё раз.',
        );
    } finally {
      busy.current = false;
      if (mounted.current) setOpening(null);
    }
  }

  if (training && admissions.chess?.granted && admissions.checkers?.granted)
    return (
      <Suspense fallback={<p>Загружаем поле…</p>}>
        <Schulte back={() => setTraining(false)} />
      </Suspense>
    );
  return (
    <main className="portal-content games-page" id="main-content" tabIndex={-1}>
      <header className="games-heading">
        <h1>Игры</h1>
      </header>
      {error ? (
        <p className="games-error" role="alert">
          {error}
          {(!modules?.length || !admissions.chess || !admissions.checkers) && (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setLoadAttempt((attempt) => attempt + 1)}
            >
              Повторить
            </button>
          )}
        </p>
      ) : null}
      {GAMES.map(({ key }) => {
        const ids = invitations.incoming
          .filter((item) => (item.game ?? 'chess') === key)
          .map((item) => item.id)
          .sort()
          .join(',');
        return ids && admissions[key]?.granted ? (
          <InvitationCards
            key={key + invitations.actor}
            game={key}
            ids={ids}
            busy={opening !== null}
            onAccept={(card) => void play(key, card)}
          />
        ) : null;
      })}
      <div className="games-grid">
        {GAMES.map((game) => {
          const admission = admissions[game.key];
          const enabled =
            admission?.granted === true &&
            modules?.some(
              (module) =>
                module.moduleKey === game.key &&
                module.availability === 'active' &&
                module.creatable,
            );
          const gameInvites = invitesFor(game.key);
          const invited = gameInvites > 0;
          const label =
            opening === game.key
              ? 'Открываем…'
              : (modules === null || !admission) && !error
                ? 'Загрузка…'
                : enabled
                  ? invited
                    ? 'Посмотреть приглашения'
                    : 'Играть'
                  : 'Сейчас недоступно';
          return (
            <button
              key={game.key}
              type="button"
              className={`game-card game-card--${game.key}${invited ? ' game-card--invited' : ''}`}
              disabled={!enabled || opening !== null}
              onClick={() => void play(game.key)}
              aria-label={`${label}: ${game.title}`}
              aria-describedby={
                admission && !admission.granted ? `game-${game.key}-admission-reason` : undefined
              }
              aria-busy={opening === game.key}
            >
              <span className="game-card-art" aria-hidden="true" />
              <span className="game-card-body">
                <span className="game-card-title">{game.title}</span>
                {invited && (
                  <span className="game-card-invitation">
                    <GameInvitationBadge count={gameInvites} pulse={invitations.pulses[game.key]} />
                    Вас приглашают играть
                  </span>
                )}

                {admission && !admission.granted ? (
                  <span className="game-card-reason" id={`game-${game.key}-admission-reason`}>
                    {gameAccessMessage(admission)}
                  </span>
                ) : null}
                <span className="game-card-action">
                  {label}
                  <span aria-hidden="true">→</span>
                </span>
              </span>
            </button>
          );
        })}
        <button
          type="button"
          disabled={opening !== null || !admissions.chess?.granted || !admissions.checkers?.granted}
          className="game-card game-card--schulte"
          onClick={() => setTraining(true)}
        >
          <span className="game-card-art" aria-hidden="true" />
          <span className="game-card-body">
            <span className="game-card-title">Таблица Шульте</span>
            <span className="game-card-action">
              {!admissions.chess || !admissions.checkers
                ? error
                  ? 'Сейчас недоступно'
                  : 'Загрузка…'
                : admissions.chess.granted && admissions.checkers.granted
                  ? 'Играть'
                  : 'Сейчас недоступно'}
              <span aria-hidden="true">→</span>
            </span>
          </span>
        </button>
      </div>
    </main>
  );
}
