import { useEffect, useRef, useState } from 'react';
import { resolveCall, useGameInvitations } from './game-notifications';
import { openGame } from './open-game';
import { receivedMatch } from './invitation-route';
import { playerName } from './player-name';
import type { GameKey } from './game-catalog';
import type { ChessNetworkLobby } from '@asa-lab/contracts';
import './game-calls.css';

async function network(game: GameKey) {
  return game === 'chess'
    ? (await import('../chess/chess-network-api')).chessNetworkApi
    : (await import('../checkers/checkers-network-api')).checkersNetworkApi;
}
type Card = ChessNetworkLobby['incoming'][number];

export function GameCalls({ floating = false }: { floating?: boolean }) {
  const { incoming } = useGameInvitations();
  const [hidden, setHidden] = useState<string[]>([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const locked = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function respond(game: GameKey, card: Card, accept: boolean) {
    if (locked.current) return;
    const { invite } = card;
    locked.current = true;
    setBusy(invite.id);
    setError('');
    try {
      const client = await network(game);
      if (!mounted.current) return;
      if (!accept) {
        const result = await client.decline(invite.id, invite.version);
        if (!mounted.current) return;
        if (!result.ok) throw new Error(result.error.message);
        resolveCall(game, invite.id);
        return;
      }
      const save = await openGame(game);
      if (!mounted.current) return;
      const result = await client.accept(invite.code);
      if (!mounted.current) return;
      if (!result.ok && result.status >= 400 && result.status < 500) {
        if ([403, 404, 410].includes(result.status)) resolveCall(game, invite.id);
        throw new Error(result.error.message);
      }
      if (result.ok && result.data.match) receivedMatch(game, result.data.match);
      // The lobby recovers from private history when a commit lost its response.
      if (result.ok) resolveCall(game, invite.id);
      window.location.hash = `#/${game}/${encodeURIComponent(save.id)}/network`;
    } catch (e) {
      if (mounted.current)
        setError(e instanceof Error ? e.message : 'Нет связи. Повторите попытку.');
    } finally {
      locked.current = false;
      if (mounted.current) setBusy('');
    }
  }
  const visible = incoming.filter((item) => item.card && (!floating || !hidden.includes(item.id)));
  if (!visible.length && !error) return null;
  return (
    <section
      className={floating ? 'game-calls-floating' : 'game-calls-inline'}
      aria-label="Приглашения в игры"
    >
      {visible.slice(0, floating ? 1 : visible.length).map(
        ({ game = 'chess', id, card }) =>
          card && (
            <article key={id} className="game-call">
              <img src={card.from.avatarUrl} alt="" width={44} height={44} />
              <div>
                <strong>{playerName(card.from.displayAlias)} приглашает играть</strong>
                <span>
                  {game === 'chess' ? 'Шахматы' : 'Шашки'} · {card.invite.initialMs / 60000} мин
                  {card.invite.incrementMs > 0 ? ' + ' + card.invite.incrementMs / 1000 + ' с' : ''}
                </span>
              </div>
              <button
                type="button"
                className="primary-button"
                disabled={!!busy}
                onClick={() => void respond(game, card, true)}
              >
                {busy === id ? 'Подключаемся…' : 'Принять и играть'}
              </button>
              <button
                type="button"
                className="game-call-dismiss"
                disabled={!!busy}
                onClick={() =>
                  floating
                    ? setHidden((ids) => [...ids.slice(-7), id])
                    : void respond(game, card, false)
                }
              >
                {floating ? 'Позже' : 'Отклонить'}
              </button>
            </article>
          ),
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
