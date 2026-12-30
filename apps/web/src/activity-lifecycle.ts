import { newClientId } from './client-id';

const pagehideCallbacks = new Set<() => void>();
/** Run the same tracker finalizers before the shared page quality snapshot. */
export function finalizeInputActivitiesForPageHide(): void {
  for (const callback of [...pagehideCallbacks]) {
    if (!pagehideCallbacks.has(callback)) continue;
    try {
      callback();
    } catch (error) {
      // Preserve browser error reporting without preventing the other tracker finalizers.
      try {
        if (typeof globalThis.reportError === 'function') globalThis.reportError(error);
        else if (typeof window !== 'undefined')
          window.dispatchEvent(
            new ErrorEvent('error', {
              error,
              message: error instanceof Error ? error.message : 'Activity finalizer failed',
            }),
          );
      } catch {
        // A failed error reporter must not prevent the remaining finalizers or quality snapshot.
      }
    }
  }
}
export interface ActivityTransport {
  start(sessionId: string, projectId: string): Promise<boolean>;
  touch(sessionId: string, closed: boolean): Promise<boolean>;
  closeIntent?(sessionId: string): void;
  bindingVersion?(): string;
}

/** One tracker per accepted editor/frame/principal binding. Liveness never enters here. */
export function trackInputActivity(projectId: string, api: ActivityTransport, idleMs = 30_000) {
  let disposed = false;
  let ready = false;
  let suspended = false;
  let lastInput = -Infinity;
  let lastAttempt = -Infinity;
  let idleTimer: number | null = null;
  let timer: number | null = null;
  const stopPolling = () => {
    if (timer !== null) window.clearInterval(timer);
    timer = null;
  };
  let current: { id: string; accepted: boolean; pending: boolean; lastTouch: number } | null = null;
  let binding = api.bindingVersion?.();
  const renewBinding = (): void => {
    const next = api.bindingVersion?.();
    if (next === binding) return;
    binding = next;
    stopPolling();
    // Authentication recovery is no observation of the old period's end or new input.
    current = null;
    if (idleTimer !== null) window.clearTimeout(idleTimer);
    idleTimer = null;
    lastInput = -Infinity;
    lastAttempt = -Infinity;
  };

  const close = (): void => {
    renewBinding();
    const session = current;
    stopPolling();
    current = null;
    if (idleTimer !== null) window.clearTimeout(idleTimer);
    idleTimer = null;
    lastInput = -Infinity;
    if (session && api.closeIntent) api.closeIntent(session.id);
    else if (session?.accepted) void api.touch(session.id, true).catch(() => undefined);
    // A pending start closes itself if it eventually succeeds after detachment.
  };
  const eligible = (): boolean =>
    !disposed &&
    !suspended &&
    ready &&
    document.visibilityState === 'visible' &&
    Date.now() - lastInput < idleMs;

  const start = (): void => {
    if (current || !eligible() || Date.now() - lastAttempt < 30_000) return;
    lastAttempt = Date.now();
    let id: string;
    try {
      id = newClientId();
    } catch {
      return;
    }
    const session = { id, accepted: false, pending: true, lastTouch: Date.now() };
    current = session;
    // Align heartbeats with the first input, not mounting or a late HTTP
    // acknowledgement. Otherwise the first 30 s can be skipped entirely.
    stopPolling();
    timer = window.setInterval(poll, 30_000);
    void api
      .start(session.id, projectId)
      .catch(() => false)
      .then((accepted) => {
        session.pending = false;
        session.accepted = accepted;
        if (current !== session || !eligible()) {
          if (current === session) {
            current = null;
            api.closeIntent?.(session.id);
          }
          if (accepted && !api.closeIntent) void api.touch(session.id, true).catch(() => undefined);
        } else if (!accepted) current = null;
      });
  };

  function poll() {
    renewBinding();
    if (!eligible()) {
      close();
      return;
    }
    if (!current) {
      start();
      return;
    }
    const session = current;
    if (!session.accepted || session.pending || Date.now() - session.lastTouch < 30_000) return;
    session.lastTouch = Date.now();
    session.pending = true;
    void api
      .touch(session.id, false)
      .catch(() => false)
      .then((accepted) => {
        session.pending = false;
        if (!accepted && current === session) close();
      });
  }
  // A tab switch can end a successful interval within seconds. Allow fresh
  // input on return, retaining the retry delay for denied/pending starts and
  // the existing page navigation (BFCache) rate limit.
  let resumeAfterSwitch = false;
  const visibility = (): void => {
    if (document.visibilityState !== 'visible') {
      resumeAfterSwitch = !suspended && current?.accepted === true;
      close();
    } else {
      if (resumeAfterSwitch && !suspended) lastAttempt = -Infinity;
      resumeAfterSwitch = false;
    }
  };
  const pagehide = (): void => {
    resumeAfterSwitch = false;
    suspended = true;
    close();
  };
  const pageshow = (event: PageTransitionEvent): void => {
    if (event.persisted && suspended) suspended = false;
  };
  pagehideCallbacks.add(pagehide);
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pagehide', pagehide);
  window.addEventListener('pageshow', pageshow);

  return {
    setReady(value: boolean): void {
      ready = value;
      if (!value) close();
    },
    input(): void {
      renewBinding();
      if (disposed || suspended || !ready || document.visibilityState !== 'visible') return;
      lastInput = Date.now();
      if (idleTimer !== null) window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(close, idleMs);
      start();
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      pagehideCallbacks.delete(pagehide);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', pagehide);
      window.removeEventListener('pageshow', pageshow);
      close();
    },
  };
}
