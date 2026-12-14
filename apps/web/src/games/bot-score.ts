import { call } from '../api-call';
import { newClientId } from '../client-id';
type Entry = {
  owner: string;
  game: 'chess' | 'checkers';
  bot: string;
  first: boolean;
  moves: string[];
};
const prefix = 'asa:pending-win:1:';
const memory = new Map<string, Entry>();
let active: string | undefined;
let wake: (() => void) | undefined;
const queued = 'Победа сохранена на устройстве. Проверим автоматически.';
const callbacks = new Map<string, (text: string) => void>();

function pending(owner: string) {
  const start = prefix + owner + ':';
  const entries = new Map<string, Entry>();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(start)) continue;
      try {
        const data: Entry = JSON.parse(localStorage.getItem(key) ?? 'null');
        if (data?.owner === owner) entries.set(key, data);
      } catch {
        continue;
      }
    }
  } catch {
    /* Storage disabled. Only this tab can retry. */
  }
  for (const [key, data] of memory) if (data.owner === owner) entries.set(key, data);
  return entries;
}
export function attachWinQueue(owner: string) {
  if (!owner) return;
  active = owner;
  let stopped = false,
    running = false,
    again = false,
    delay = 5000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const drain = async () => {
    if (stopped || navigator.onLine === false) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    clearTimeout(timer);
    let retry = false;
    const changed = new Set<Entry['game']>();
    try {
      for (const [key, entry] of pending(owner)) {
        if (stopped) break;
        // Another tab may already have confirmed a replay during the previous request.
        try {
          if (!memory.has(key) && localStorage.getItem(key) === null) continue;
        } catch {
          /* server also deduplicates */
        }
        const response = await call<{ points: number; added: boolean }>('/api/games/bot-win', {
          method: 'POST',
          body: JSON.stringify(entry),
          signal: AbortSignal.timeout(52000),
        });
        if (stopped) break;
        if (
          response.ok
            ? typeof response.data?.added !== 'boolean' || !Number.isFinite(response.data?.points)
            : response.status !== 400
        ) {
          retry = true;
          callbacks.get(key)?.(
            memory.has(key)
              ? 'Хранилище недоступно. Для повторной отправки оставьте вкладку открытой.'
              : queued,
          );
          callbacks.delete(key);

          break;
        }
        memory.delete(key);
        try {
          localStorage.removeItem(key);
        } catch {
          /* A replay is idempotent on the server. */
        }
        delay = 5000;
        const accepted = response.ok && response.data.points > 0;
        callbacks.get(key)?.(
          !accepted
            ? 'Сервер не подтвердил ходы бота.'
            : response.data.added
              ? 'Победа! +' + response.data.points + ' очк. в рейтинге ботов.'
              : 'Эта партия уже учтена.',
        );
        callbacks.delete(key);
        if (accepted && response.ok && response.data.added) changed.add(entry.game);
      }
    } finally {
      running = false;
      if (!stopped)
        for (const game of changed)
          window.dispatchEvent(new CustomEvent('bot-score', { detail: game }));
      if (!stopped && (retry || again)) {
        timer = setTimeout(run, retry ? delay : 0);
        if (retry) delay = Math.min(300000, delay * 2);
        again = false;
      }
    }
  };
  function run() {
    void drain();
  }
  function storage(e: StorageEvent) {
    if (e.newValue && e.key?.startsWith(prefix + owner + ':')) run();
  }
  function visible() {
    if (!document.hidden) run();
  }
  window.addEventListener('online', run);
  window.addEventListener('storage', storage);
  document.addEventListener('visibilitychange', visible);
  wake = run;
  run();
  return () => {
    stopped = true;
    clearTimeout(timer);
    window.removeEventListener('online', run);
    window.removeEventListener('storage', storage);
    document.removeEventListener('visibilitychange', visible);
    if (wake === run) {
      wake = undefined;
      active = undefined;
    }
    for (const [key, callback] of callbacks)
      if (key.startsWith(prefix + owner + ':')) {
        callback(queued);
        callbacks.delete(key);
      }
  };
}
export async function submitBotWin(
  game: Entry['game'],
  bot: string,
  first: boolean,
  moves: string[],
) {
  if (!active) return 'Для зачёта нужен вход в игру.';
  const entry = { owner: active, game, bot, first, moves };
  const key = prefix + active + ':' + newClientId();
  try {
    localStorage.setItem(key, JSON.stringify(entry));
  } catch {
    memory.set(key, entry);
  }
  if (navigator.onLine === false)
    return memory.has(key)
      ? 'Хранилище недоступно. Оставьте вкладку открытой до восстановления связи.'
      : queued;
  return new Promise<string>((resolve) => {
    callbacks.set(key, resolve);
    wake?.();
  });
}
