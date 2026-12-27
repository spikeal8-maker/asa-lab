import type { GameNotificationActivity } from './game-notification-coordinator';

// A single registration list keeps setup and teardown in lockstep across
// tab lifecycle, navigation and audio gestures.
export function listenForNotifications(
  target: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>,
  listeners: Record<string, () => void>,
) {
  const entries = Object.entries(listeners);
  for (const [event, callback] of entries) target.addEventListener(event, callback);
  return () => {
    for (const [event, callback] of entries) target.removeEventListener(event, callback);
  };
}

interface NotificationTabEnvironment {
  document: Pick<
    Document,
    'visibilityState' | 'hasFocus' | 'addEventListener' | 'removeEventListener'
  >;
  window: Pick<Window, 'addEventListener' | 'removeEventListener'>;
  navigator: Pick<Navigator, 'onLine'>;
}

/**
 * Safe independent-tab fallback: no inbox, player identity or actor-scoped
 * payload crosses tabs. A stale App actor cannot forward a different cookie's
 * response to another user. Hidden/offline tabs stop polling. Visible windows keep one cadence
 * across focus changes. This is not leader election.
 */
export function observeGameNotificationActivity(
  onActivity: (activity: GameNotificationActivity) => void,
  environment: NotificationTabEnvironment = { document, window, navigator },
): () => void {
  let pageHidden = false;
  let disposed = false;
  let current: GameNotificationActivity | undefined;
  const update = () => {
    if (disposed) return;
    const next =
      pageHidden ||
      environment.document.visibilityState === 'hidden' ||
      environment.navigator.onLine === false
        ? 'paused'
        : environment.document.hasFocus()
          ? 'active'
          : 'background';
    if (next === current) return;
    current = next;
    onActivity(next);
  };
  const pagehide = () => {
    pageHidden = true;
    update();
  };
  const pageshow = () => {
    pageHidden = false;
    update();
  };
  const unbindDocument = listenForNotifications(environment.document, { visibilitychange: update });
  const unbindWindow = listenForNotifications(environment.window, {
    focus: update,
    blur: update,
    online: update,
    offline: update,
    pagehide,
    pageshow,
  });
  update();
  return () => {
    disposed = true;
    unbindDocument();
    unbindWindow();
  };
}
