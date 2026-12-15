import { useCallback, useLayoutEffect, useRef } from 'react';

export const PROJECT_AUTOSAVE_MS = 60_000;

/**
 * An editor is mounted for a single project. Start a deadline on the first
 * unsaved edit and replace only the pending payload on subsequent edits.
 * The editor owns its local recovery, write queue and revision checks.
 */
export function useMinuteDraftSave<T extends object>(draft: T | null, submit: (draft: T) => void) {
  const pending = useRef<(() => void) | null>(null);
  const timer = useRef<number | null>(null);
  const cancel = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    pending.current = null;
  }, []);
  const flush = useCallback(() => {
    // Visibility, pagehide and route changes can all describe one exit.
    const save = pending.current;
    cancel();
    save?.();
  }, [cancel]);

  useLayoutEffect(() => {
    if (draft === null) {
      cancel();
      return;
    }
    pending.current = () => submit(draft);
    timer.current ??= window.setTimeout(flush, PROJECT_AUTOSAVE_MS);
  }, [cancel, draft, flush, submit]);

  useLayoutEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [flush]);

  return flush;
}
