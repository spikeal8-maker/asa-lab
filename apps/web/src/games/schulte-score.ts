import { call } from '../api-call';

type Attempt = { token: string; scope: string; size: number; steps: number[]; localMs: number };
type Receipt = { ranked: false } | { ranked: true; elapsed: number; best: number };
export type SchulteUpdate = {
  token: string;
  localMs: number;
  receipt?: Receipt;
  temporary?: boolean;
};
const memory = new Map<string, Attempt>();
const prefix = 'asa:pending-schulte:1:';
let current: { owner: string; run: () => void } | undefined;
const listeners = new Set<(update: SchulteUpdate) => void>();
export function observeSchulte(listener: (update: SchulteUpdate) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function publish(attempt: Attempt, temporary: boolean, receipt?: Receipt) {
  for (const listener of listeners)
    listener({
      token: attempt.token,
      localMs: attempt.localMs,
      temporary,
      ...(receipt ? { receipt } : {}),
    });
}
export function submitSchulte(attempt: Attempt) {
  if (!current) return false;
  const key = prefix + current.owner + ':' + attempt.token;
  try {
    localStorage.setItem(key, JSON.stringify(attempt));
  } catch {
    memory.set(key, attempt);
  }
  publish(attempt, memory.has(key));
  current.run();
  return true;
}
function pending(owner: string) {
  const entries = new Map<string, Attempt>();
  const start = prefix + owner + ':';
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(start)) continue;
      try {
        const data: Attempt = JSON.parse(localStorage.getItem(key) ?? 'null');
        if (data?.token && key === start + data.token && Array.isArray(data.steps))
          entries.set(key, data);
      } catch {
        continue;
      }
    }
  } catch {
    /* Private storage may be disabled. */
  }
  for (const [key, data] of memory) if (key.startsWith(start)) entries.set(key, data);
  return entries;
}

export function attachSchulteQueue(owner: string) {
  let stopped = false,
    running = false,
    again = false,
    delay = 15000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const controller = new AbortController();
  async function drain() {
    if (stopped || navigator.onLine === false) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    clearTimeout(timer);
    let retry = false,
      changed = false;
    try {
      for (const [key, attempt] of pending(owner)) {
        if (stopped) break;
        const result = await call<Receipt>('/api/games/schulte/round', {
          method: 'POST',
          body: JSON.stringify({ ...attempt, owner }),
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        });
        if (stopped) break;
        const receipt = result.ok
          ? result.data
          : result.status === 400 || (result.status === 403 && result.error?.code === 'FORBIDDEN')
            ? { ranked: false as const }
            : undefined;
        if (
          !receipt ||
          typeof receipt.ranked !== 'boolean' ||
          (receipt.ranked &&
            (!Number.isFinite(receipt.elapsed) ||
              receipt.elapsed <= 0 ||
              !Number.isFinite(receipt.best) ||
              receipt.best <= 0))
        ) {
          if (!result.ok)
            delay = Math.max(delay, Math.min(300000, result.error?.retryAfterMs ?? 0));
          retry = true;
          publish(attempt, memory.has(key));
          break;
        }
        memory.delete(key);
        try {
          localStorage.removeItem(key);
        } catch {
          /* Replay is idempotent. */
        }
        changed ||= receipt.ranked;
        publish(attempt, false, receipt);
        delay = 15000;
      }
    } finally {
      running = false;
      if (!stopped && changed) window.dispatchEvent(new Event('schulte-score'));
      if (!stopped && (retry || again)) {
        timer = setTimeout(run, retry ? delay : 0);
        if (retry) delay = Math.min(300000, delay * 2);
        again = false;
      }
    }
  }
  function run() {
    void drain();
  }
  current = { owner, run };
  window.addEventListener('online', run);
  window.addEventListener('pageshow', run);
  run();
  return () => {
    stopped = true;
    controller.abort();
    clearTimeout(timer);
    window.removeEventListener('online', run);
    window.removeEventListener('pageshow', run);
    if (current?.run === run) current = undefined;
  };
}
