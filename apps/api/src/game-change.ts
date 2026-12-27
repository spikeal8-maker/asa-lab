import { hashSessionToken } from '@asa-lab/identity';
import type { SeatContextUseCase } from './seat-context';
import type { ChessNetworkSource } from '@asa-lab/games';

type SeatResolver = Pick<SeatContextUseCase, 'resolve'>;
type SeatCheck = { game: 'chess' | 'checkers'; valid: Promise<boolean> };
const seatChecks = new WeakMap<SeatResolver, Map<string, SeatCheck>>();

// Only simultaneous inbox requests for opposite games may share an unfinished
// seat lookup. Never keep a token, a principal or a completed decision in the map.
// The game transaction still authenticates the session and checks live policy.
export async function resolveGameSeat(
  seats: SeatResolver,
  token: string,
  inbox?: SeatCheck['game'],
): Promise<string | null> {
  const hash = hashSessionToken(token);
  if (!inbox) return (await seats.resolve(token)) ? hash : null;
  let checks = seatChecks.get(seats);
  if (!checks) {
    checks = new Map();
    seatChecks.set(seats, checks);
  }
  const first = checks.get(hash);
  if (first && first.game !== inbox) {
    checks.delete(hash);
    return (await first.valid) ? hash : null;
  }
  if (first || checks.size >= 256) return (await seats.resolve(token)) ? hash : null;
  const check = {
    game: inbox,
    valid: seats
      .resolve(token)
      .then(Boolean)
      .finally(() => {
        if (checks.get(hash) === check) checks.delete(hash);
      }),
  };
  checks.set(hash, check);
  return (await check.valid) ? hash : null;
}

type GameMetric = Parameters<NonNullable<ChessNetworkSource['observe']>>[0];
export const gameDatabase = new WeakMap<object, GameMetric[]>();
export function observeGame(request: object): NonNullable<ChessNetworkSource['observe']> {
  const measurements: GameMetric[] = [];
  gameDatabase.set(request, measurements);
  return (event) => {
    if (measurements.length < 2) measurements.push(event);
  };
}

// The player's key becomes known only after the authorized read. Keep bounded
// sequence numbers for signals crossing that read, never invitations or sessions.
let serial = 0;
const signals = new Map<string, number>();
// Process-local hints only. PostgreSQL remains authoritative, including after
// a restart, a missed signal or when players land on different API replicas.
type Listener = () => void;
const waiting = new Map<string, Set<Listener>>();
let count = 0;
let inboxCount = 0;
export async function readInbox<T extends { playerId: string; incoming: unknown[] }>(
  game: string,
  read: () => Promise<T>,
) {
  const started = serial;
  const inbox = await read();
  if (inbox.incoming.length || !inbox.playerId || inboxCount >= 256) return inbox;
  const key = game + ':player:' + inbox.playerId;
  if ((signals.get(key) ?? 0) > started || serial - started > 512) return read();
  const listeners = waiting.get(key) ?? new Set<Listener>();
  if (listeners.size >= 3) return inbox;
  let wake!: Listener;
  let timer: ReturnType<typeof setTimeout> | undefined;
  inboxCount++;
  try {
    const signaled = await new Promise<boolean>((resolve) => {
      wake = () => resolve(true);
      waiting.set(key, listeners);
      listeners.add(wake);
      timer = setTimeout(() => resolve(false), 26000);
    });
    // The next regular presence request is due in 4 s. Don't read twice on idle.
    return signaled ? read() : inbox;
  } finally {
    clearTimeout(timer);
    listeners.delete(wake);
    inboxCount--;
    if (!listeners.size) waiting.delete(key);
  }
}
export function changed(key: string) {
  if (key.startsWith('chess:player:') || key.startsWith('checkers:player:')) {
    signals.delete(key);
    signals.set(key, ++serial);
    if (signals.size > 512) signals.delete(signals.keys().next().value!);
  }
  for (const notify of waiting.get(key) ?? []) notify();
}

export async function readOnChange<T>(
  key: string,
  read: () => Promise<T>,
  delay: (current: T) => number,
  invitationKeys?: (current: T) => string[],
) {
  // Register before the authorized read so a commit during the read isn't lost.
  // Never occupy a database connection or a game slot while asleep.
  const listeners = waiting.get(key) ?? new Set<Listener>();
  if (count >= 512 || listeners.size >= 8) return read();
  let wake!: Listener;
  let aliases: string[] = [];
  const signal = new Promise<void>((resolve) => {
    wake = resolve;
  });
  waiting.set(key, listeners);
  listeners.add(wake);
  count++;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const current = await read();
    const ms = delay(current);
    if (!(ms > 0)) return current;
    // A friend may enter a PIN while the creator is watching the private code.
    // Only the authorized response may supply aliases (PIN or invitation id).
    aliases = invitationKeys?.(current) ?? [];
    for (const alias of aliases) {
      const peers = waiting.get(alias) ?? new Set<Listener>();
      waiting.set(alias, peers);
      peers.add(wake);
    }
    let expired = false;
    timer = setTimeout(
      () => {
        expired = true;
        wake();
      },
      Math.min(invitationKeys ? 10000 : 5000, ms),
    );
    await signal;
    if (expired && invitationKeys && ms >= 10000) return current;
  } finally {
    clearTimeout(timer);
    listeners.delete(wake);
    for (const alias of aliases) {
      const peers = waiting.get(alias);
      peers?.delete(wake);
      if (!peers?.size) waiting.delete(alias);
    }
    count--;
    if (!listeners.size) waiting.delete(key);
  }
  return read();
}
