import type { GameKey } from './game-catalog';
import type { NetworkGameMatch } from './CasualNetworkLobby';

// One short-lived hand-off, bound to the server's game identity. No credentials in URLs or storage.
let next: { game: GameKey; match: NetworkGameMatch; until: number } | undefined;
export function receivedMatch(game: GameKey, match: NetworkGameMatch) {
  next = { game, match, until: Date.now() + 30000 };
}
export function takeMatch(game: GameKey, player: string) {
  const found = next;
  next = undefined;
  if (
    found &&
    found.game === game &&
    found.until > Date.now() &&
    found.match[found.match.viewerColor].playerId === player
  )
    return found.match;
  return undefined;
}
