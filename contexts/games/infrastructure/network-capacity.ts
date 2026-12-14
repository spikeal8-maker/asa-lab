import { ChessNetworkError } from '../domain/chess-network.js';

// Ordered by the start of each fixed window. Requests inside it never move the entry.
export class GameReadBudget {
  private windows = new Map<string, { at: number; count: number }>();
  consume(actor: string, now: number) {
    for (const [id, window] of this.windows) {
      if (now - window.at < 60_000) break;
      this.windows.delete(id);
    }
    const old = this.windows.get(actor);
    if (old) {
      if (++old.count > 300)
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

// Queue outside PostgreSQL. Hand a released slot directly to the oldest waiter.
export class GameSlots {
  private active = 0;
  private waiting = new Set<() => void>();
  constructor(
    private readonly max: number,
    private readonly queueLimit = 32,
    private readonly waitMs = 1200,
  ) {}
  private async enter() {
    if (this.active < this.max) {
      this.active++;
      return;
    }
    if (this.waiting.size >= this.queueLimit) throw busy();
    await new Promise<void>((resolve, reject) => {
      const grant = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        this.waiting.delete(grant);
        reject(busy());
      }, this.waitMs);
      this.waiting.add(grant);
    });
  }
  async run<T>(operation: () => Promise<T>): Promise<T> {
    await this.enter();
    try {
      return await operation();
    } finally {
      const first = this.waiting.values().next().value;
      if (first) {
        this.waiting.delete(first);
        first();
      } else this.active--;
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
      ranking: new GameSlots(Math.min(2, Math.max(1, slots - 1))),
    };
    pools.set(pool, capacity);
  }
  return capacity;
}
