import { ChessNetworkError } from '../domain/chess-network.js';

// Ordered by the start of each fixed window. Requests inside it never move the entry.
export class GameReadBudget {
  constructor(private readonly limit = 300) {}
  private windows = new Map<string, { at: number; count: number }>();
  consume(actor: string, now: number) {
    for (const [id, window] of this.windows) {
      if (now - window.at < 60_000) break;
      this.windows.delete(id);
    }
    const old = this.windows.get(actor);
    if (old) {
      if (++old.count > this.limit)
        throw new ChessNetworkError('RATE_LIMITED', 'Слишком много запросов.', 429);
    } else {
      if (this.windows.size >= 10000)
        throw new ChessNetworkError('RATE_LIMITED', 'Слишком много активных запросов.', 429);
      this.windows.set(actor, { at: now, count: 1 });
    }
  }
}

export function busy(reason: 'queue_full' | 'slot_timeout' | 'statement_timeout' | 'lock_timeout') {
  return Object.assign(
    new ChessNetworkError('UNAVAILABLE', 'Игровой сервер занят. Повторите чуть позже.', 503),
    { reason },
  );
}

type Waiter = { session: string | undefined; background: boolean; grant: () => void };

// Reserve both admission and queue space. A session is still exclusive across
// games, so a command can pass queued work but cannot overtake an open transaction.
export class GameSlots {
  private active = 0;
  private backgroundActive = 0;
  private sessions = new Set<string>();
  private waiting = new Set<Waiter>();
  constructor(
    private readonly max: number,
    private readonly queueLimit = 32,
    private readonly waitMs = 1200,
  ) {}
  private eligible(session: string | undefined, background: boolean) {
    return (
      this.active < this.max &&
      (!background || this.backgroundActive < Math.max(1, this.max - 1)) &&
      (session === undefined || !this.sessions.has(session))
    );
  }
  private claim(session: string | undefined, background: boolean) {
    this.active++;
    if (background) this.backgroundActive++;
    if (session !== undefined) this.sessions.add(session);
  }
  private async enter(session: string | undefined, background: boolean) {
    if (this.eligible(session, background)) return this.claim(session, background);
    const reserve = background ? Math.min(6, Math.floor(this.queueLimit / 4)) : 0;
    if (this.waiting.size >= this.queueLimit - reserve) throw busy('queue_full');
    await new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        session,
        background,
        grant: () => {
          clearTimeout(timer);
          this.claim(session, background);
          resolve();
        },
      };
      const timer = setTimeout(() => {
        this.waiting.delete(waiter);
        reject(busy('slot_timeout'));
      }, this.waitMs);
      this.waiting.add(waiter);
    });
  }
  async run<T>(operation: () => Promise<T>, session?: string, background = false): Promise<T> {
    await this.enter(session, background);
    try {
      return await operation();
    } finally {
      if (session !== undefined) this.sessions.delete(session);
      this.active--;
      if (background) this.backgroundActive--;
      // Releasing one session can unblock both its waiting command and a
      // background job on a previously idle slot. Never awaken a waiter twice.
      for (const low of [false, true]) {
        for (const next of this.waiting) {
          if (this.active >= this.max) break;
          if (next.background !== low || !this.eligible(next.session, low)) continue;
          this.waiting.delete(next);
          next.grant();
        }
      }
    }
  }
}
const pools = new WeakMap<object, { all: GameSlots; ranking: GameSlots }>();
export function networkCapacity(pool: object, size: number) {
  let capacity = pools.get(pool);
  if (!capacity) {
    const slots = Math.max(1, Math.floor(size / 2));
    capacity = {
      // Reconnecting 60 pupils request two inboxes each. Buffer the burst outside
      // PostgreSQL without increasing the number of concurrent transactions.
      all: new GameSlots(slots, 128, 2400),
      // Two classes may open the portal together. Buffer reads in memory only.
      ranking: new GameSlots(Math.min(2, Math.max(1, slots - 1)), 64, 2400),
    };
    pools.set(pool, capacity);
  }
  return capacity;
}
