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

function busy() {
  return new ChessNetworkError('UNAVAILABLE', 'Игровой сервер занят. Повторите чуть позже.', 503);
}

// Queue outside PostgreSQL. Authentication locks a game source until COMMIT.
// Do not park a second connection on the same session while other users wait.
export class GameSlots {
  private active = 0;
  private sessions = new Set<string>();
  private waiting = new Map<() => void, string | undefined>();
  constructor(
    private readonly max: number,
    private readonly queueLimit = 32,
    private readonly waitMs = 1200,
  ) {}
  private async enter(session?: string) {
    if (this.active < this.max && (session === undefined || !this.sessions.has(session))) {
      this.active++;
      if (session !== undefined) this.sessions.add(session);
      return;
    }
    if (this.waiting.size >= this.queueLimit) throw busy();
    await new Promise<void>((resolve, reject) => {
      const grant = () => {
        clearTimeout(timer);
        if (session !== undefined) this.sessions.add(session);
        resolve();
      };
      const timer = setTimeout(() => {
        this.waiting.delete(grant);
        reject(busy());
      }, this.waitMs);
      this.waiting.set(grant, session);
    });
  }
  async run<T>(operation: () => Promise<T>, session?: string): Promise<T> {
    await this.enter(session);
    try {
      return await operation();
    } finally {
      if (session !== undefined) this.sessions.delete(session);
      this.release();
    }
  }
  private release() {
    // FIFO among eligible requests. Reserve the key before waking the waiter.
    for (const [grant, session] of this.waiting) {
      if (session !== undefined && this.sessions.has(session)) continue;
      this.waiting.delete(grant);
      grant();
      return;
    }
    this.active--;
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
