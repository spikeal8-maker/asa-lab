import type { CreatorPortalView } from './navigation';
import {
  hasSettingsDraft,
  historyEntryIndex,
  isSettingsNavigationPending,
  requestSettingsNavigation,
} from '../components/settings-navigation';

interface EditorLeaveGuard {
  needsSave(): boolean;
  request(proceed: () => void, traversal: boolean): void;
}

let editor: EditorLeaveGuard | null = null;
export function registerEditorLeaveGuard(guard: EditorLeaveGuard): () => void {
  editor = guard;
  return () => {
    if (editor === guard) editor = null;
  };
}

/** Learning approval is read-only; do it before Settings can save or discard. */
export function requestPortalNavigation(
  mayLeave: () => boolean,
  proceed: () => void,
  traversal = false,
): void {
  if (isSettingsNavigationPending()) return;
  if (!mayLeave()) return;
  if (editor?.needsSave()) editor.request(() => requestSettingsNavigation(proceed), traversal);
  else requestSettingsNavigation(proceed);
}

interface AcceptedHistory {
  readonly location: { current: string };
  readonly index: { current: number };
}

export function createPortalHistoryGuard({
  accepted: { location: acceptedLocation, index: acceptedIndex },
  currentView,
  mayLeaveLearning,
  applyLocation,
}: {
  readonly accepted: AcceptedHistory;
  readonly currentView: { readonly current: Pick<CreatorPortalView, 'kind'> };
  readonly mayLeaveLearning: () => boolean;
  readonly applyLocation: () => void;
}) {
  const { history, location } = window;
  if (history.state?.asaRouteIndex === undefined)
    history.replaceState({ ...history.state, asaRouteIndex: 0 }, '', location.href);
  let observedLocation = location.href;
  let observedIndex = historyEntryIndex();
  let observedAcceptedLocation = acceptedLocation.current;
  let observedAcceptedIndex = acceptedIndex.current;
  let allowedTraversal: { href: string; index: number } | null = null;
  let restoredDecision: (() => void) | null = null;

  const observeAccepted = () => {
    observedLocation = observedAcceptedLocation = acceptedLocation.current;
    observedIndex = observedAcceptedIndex = acceptedIndex.current;
  };
  const accept = () => {
    acceptedLocation.current = location.href;
    acceptedIndex.current = historyEntryIndex() ?? acceptedIndex.current;
    observeAccepted();
  };
  const sync = (): void => {
    let destination = location.href;
    let destinationIndex = historyEntryIndex();
    if (destinationIndex === null) {
      destinationIndex = acceptedIndex.current + 1;
      history.replaceState({ ...history.state, asaRouteIndex: destinationIndex }, '', destination);
    }
    if (
      allowedTraversal !== null &&
      destinationIndex === allowedTraversal.index &&
      destination !== allowedTraversal.href
    ) {
      // A hash edit while the dialog is open may replace the requested entry.
      history.replaceState(history.state, '', allowedTraversal.href);
      destination = location.href;
    }
    if (
      observedAcceptedLocation !== acceptedLocation.current ||
      observedAcceptedIndex !== acceptedIndex.current
    ) {
      observeAccepted();
    }
    // Back/hash emits two events for one entry, including restoration events.
    if (destination === observedLocation && destinationIndex === observedIndex) return;
    observedLocation = destination;
    observedIndex = destinationIndex;
    if (destination === acceptedLocation.current && destinationIndex === acceptedIndex.current) {
      const decide = restoredDecision;
      restoredDecision = null;
      decide?.();
      return;
    }
    const delta = acceptedIndex.current - destinationIndex;
    if (isSettingsNavigationPending() || restoredDecision !== null) {
      // Retain the first destination; undo additional Back/Forward requests.
      if (delta !== 0) history.go(delta);
      else history.back();
      return;
    }
    const apply = () => {
      acceptedLocation.current = destination;
      acceptedIndex.current = destinationIndex;
      applyLocation();
      window.dispatchEvent(new Event('settings-route'));
    };
    if (allowedTraversal?.href === destination && allowedTraversal.index === destinationIndex) {
      allowedTraversal = null;
      apply();
      return;
    }
    // Every different history entry leaves the accepted Learning entry, even
    // when its URL repeats. Only the href+index check above is a native no-op.
    if (!hasSettingsDraft() && !editor?.needsSave() && currentView.current.kind !== 'challenges') {
      apply();
      return;
    }
    // The browser already moved. Restore its accepted entry BEFORE a synchronous
    // Learning confirm or the Settings dialog, without pushing/truncating history.
    restoredDecision = () =>
      requestPortalNavigation(
        mayLeaveLearning,
        () => {
          allowedTraversal = { href: destination, index: destinationIndex };
          if (delta !== 0) history.go(-delta);
          else history.forward();
        },
        true,
      );
    if (delta !== 0) history.go(delta);
    else history.back();
  };
  return { sync, accept };
}
