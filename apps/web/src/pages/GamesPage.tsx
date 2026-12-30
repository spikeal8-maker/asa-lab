import { GameCalls } from '../games/GameCalls';
import { useGameInvitations } from '../games/game-notifications';
import { GameInvitationBadge } from '../games/GameInvitationBadge';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { api, type ModuleSummary } from '../api';
import { GAMES, SOLO_GAMES, type GameKey, type ClassroomGameKey } from '../games/game-catalog';
import { openGame } from '../games/open-game';
import { gameAccessApi, gameAccessMessage, type GameAdmission } from '../games/game-access-api';
import './games.css';

type TrainingKey = (typeof SOLO_GAMES)[number]['key'];
const NumberMemory = lazy(() => import('../games/NumberMemory'));
const Schulte = lazy(() => import('../games/Schulte'));

export function GamesPage({
  onOpenGame,
}: {
  onOpenGame: (id: string, game: GameKey) => void;
}): JSX.Element {
  const [training, setTraining] = useState<TrainingKey>();
  const invitations = useGameInvitations();
  const invitesFor = (game: GameKey) =>
    invitations.incoming.filter((item) => (item.game ?? 'chess') === game).length;
  const [modules, setModules] = useState<ModuleSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [admissions, setAdmissions] = useState<Partial<Record<ClassroomGameKey, GameAdmission>>>(
    {},
  );
  const [opening, setOpening] = useState<ClassroomGameKey | null>(null);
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
    const unavailable = () => {
      if (!active) return;
      setTraining(undefined);
      setAdmissions({});
      fail();
    };
    void gameAccessApi.readCatalog().then((result) => {
      if (!active) return;
      if (!result.ok) return unavailable();
      setTraining((current) => (current && result.data[current].granted ? current : undefined));
      setAdmissions(result.data);
    }, unavailable);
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
    document.addEventListener('visibilitychange', refresh);
    const interval = training ? window.setInterval(refresh, 30_000) : undefined;

    return () => {
      window.removeEventListener('online', refresh);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
      window.clearInterval(interval);
    };
  }, [training]);
  async function play(game: ClassroomGameKey): Promise<void> {
    if (busy.current) return;
    busy.current = true;
    setOpening(game);
    setError(null);
    try {
      if (game === 'memory' || game === 'schulte') {
        const receipt = await gameAccessApi.read(game);
        if (!mounted.current) return;
        if (!receipt.ok) throw new Error('Не удалось проверить доступ к игре. Повторите попытку.');
        setAdmissions((previous) => ({ ...previous, [game]: receipt.data }));
        if (receipt.data.granted) setTraining(game);
        return;
      }
      const save = await openGame(game);
      if (mounted.current) {
        if (invitesFor(game) > 0)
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

  const Solo = training === 'memory' ? NumberMemory : Schulte;
  if (training && admissions[training]?.granted)
    return (
      <Suspense fallback={<p>Загружаем поле…</p>}>
        <Solo key={training} back={() => setTraining(undefined)} />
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
      <GameCalls key={invitations.actor} />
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
                {!invited && enabled && (
                  <span className="game-card-description">
                    {game.key === 'chess' ? 'Поставьте мат сопернику.' : 'Проведите шашку в дамки.'}
                  </span>
                )}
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
        {SOLO_GAMES.map((game) => {
          const admission = admissions[game.key];
          const soloLabel =
            opening === game.key
              ? 'Открываем…'
              : admission?.granted
                ? 'Играть'
                : !admission && !error
                  ? 'Загрузка…'
                  : 'Сейчас недоступно';
          return (
            <button
              key={game.key}
              type="button"
              disabled={opening !== null || !admission?.granted}
              className={'game-card game-card--' + game.key}
              aria-label={soloLabel + ': ' + game.title}
              aria-busy={opening === game.key}
              aria-describedby={
                admission && !admission.granted ? `game-${game.key}-admission-reason` : undefined
              }
              onClick={() => void play(game.key)}
            >
              <span className="game-card-art" aria-hidden="true" />
              <span className="game-card-body">
                <span className="game-card-title">{game.title}</span>
                {admission && !admission.granted ? (
                  <span className="game-card-reason" id={`game-${game.key}-admission-reason`}>
                    {gameAccessMessage(admission)}
                  </span>
                ) : (
                  <span className="game-card-description">{game.description}</span>
                )}
                <span className="game-card-action">
                  {soloLabel}
                  <span aria-hidden="true">→</span>
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </main>
  );
}
