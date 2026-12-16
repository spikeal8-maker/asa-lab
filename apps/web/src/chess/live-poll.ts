/** One request at a time, with a full quiet interval after each response. */
export function startLivePoll(
  request: (isCurrent: () => boolean) => Promise<void | boolean>,
  intervalMs: number,
  onError: () => void,
  foregroundOnly = false,
  afterWait = false,
): () => void {
  let stopped = false,
    running = false,
    failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const isCurrent = () => !stopped;
  const doc = foregroundOnly && typeof document !== 'undefined' ? document : undefined;
  async function run(): Promise<void> {
    if (stopped || running || doc?.hidden) return;
    running = true;
    const started = Date.now();
    try {
      const result = await request(isCurrent);
      failures = result === false ? failures + 1 : 0;
    } catch {
      failures++;
      if (!stopped) onError();
    } finally {
      running = false;
      if (!stopped && !doc?.hidden) {
        const delay =
          failures < 2 ? intervalMs : Math.min(30000, intervalMs * 2 ** Math.min(6, failures - 1));
        // Re-arm a server-held read promptly. An old API, overload or a failure
        // still gets the full quiet interval and exponential backoff.
        const held = afterWait && !failures && Date.now() - started >= 500;
        timer = setTimeout(() => void run(), held ? 80 : delay);
      }
    }
  }
  function visibility() {
    clearTimeout(timer);
    if (!doc?.hidden) void run();
  }
  // A restored transport can recover a failed lobby immediately. A burst of
  // online events must neither overlap requests nor restart healthy polls.
  let recoveredAt = -Infinity;
  function online() {
    if (!failures || stopped || running || doc?.hidden || Date.now() - recoveredAt < 5000) return;
    recoveredAt = Date.now();
    clearTimeout(timer);
    timer = setTimeout(() => void run(), 500);
  }
  doc?.defaultView?.addEventListener('online', online);
  doc?.addEventListener('visibilitychange', visibility);
  void run();
  return () => {
    stopped = true;
    clearTimeout(timer);
    doc?.defaultView?.removeEventListener('online', online);
    doc?.removeEventListener('visibilitychange', visibility);
  };
}

/** A delayed poll must never undo a command or rewind an authoritative clock. */
export function newestLiveSnapshot<
  T extends { gameId: string; version: number; sequence: number; serverNowMs: number },
>(current: T | null, incoming: T | null): T | null {
  if (!current || !incoming || current.gameId !== incoming.gameId) return incoming;
  if (incoming.version < current.version || incoming.sequence < current.sequence) return current;
  if (
    incoming.version === current.version &&
    incoming.sequence === current.sequence &&
    incoming.serverNowMs < current.serverNowMs
  )
    return current;
  return incoming;
}
