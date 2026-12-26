import { useEffect, useState, useSyncExternalStore } from 'react';
import {
  personalReadsPaused,
  portalSessionEpoch,
  subscribePortalSession,
} from '../portal-requests';
import { call } from '../api-call';
import { onSessionLoggedOut } from '../session-fetch';
import type { Award } from './HonorRings';

export interface AvatarAwards {
  self: Award[];
  seats: Record<string, Award[]>;
  teachers: Record<string, Award[]>;
}
async function load(classroom?: string) {
  const result = await call<AvatarAwards>(
    '/api/games/avatar-honors' + (classroom ? '?classroom=' + encodeURIComponent(classroom) : ''),
    {
      cache: 'no-store',
      priority: 'low',
      signal: AbortSignal.timeout(6000),
    },
  );
  return result.ok ? result.data : undefined;
}
// A header, menu and profile share one in-flight request. Never retain a class roster.
const rosters = new Map<string, ReturnType<typeof load>>();
function roster(key: string, classroom: string) {
  const existing = rosters.get(key);
  if (existing) return existing;
  const pending = load(classroom).finally(() => {
    if (rosters.get(key) === pending) rosters.delete(key);
  });
  rosters.set(key, pending);
  return pending;
}
let cached: { actor: string; until: number; pending: ReturnType<typeof load> } | undefined;
function personal(actor: string) {
  if (cached?.actor === actor && cached.until > Date.now()) return cached.pending;
  const pending = load()
    .catch(() => undefined)
    .then((data) => {
      // A failing header must not start a new query on every remount.
      if (!data && cached?.pending === pending) cached.until = Date.now() + 10000;
      return data;
    });
  cached = { actor, until: Date.now() + 300000, pending };
  return pending;
}
export function useAvatarHonors(actor: string, classroom?: string) {
  const [state, setState] = useState<{ key: string; data: AvatarAwards | undefined }>();
  const epoch = useSyncExternalStore(
    subscribePortalSession,
    portalSessionEpoch,
    portalSessionEpoch,
  );
  const key = JSON.stringify([epoch, actor, classroom]);
  useEffect(() => {
    if (!actor || personalReadsPaused()) return;
    let current = true;
    const clear = () => {
      current = false;
      cached = undefined;
      rosters.clear();
      setState(undefined);
    };
    const unsubscribe = onSessionLoggedOut(clear);
    let revision = 0;
    const read = () => {
      const attempt = ++revision;
      void (classroom ? roster(key, classroom) : personal(key))
        .then((data) => {
          if (
            current &&
            attempt === revision &&
            epoch === portalSessionEpoch() &&
            (data || classroom)
          )
            setState({ key, data });
        })
        .catch(() => {
          /* Optional decorations cannot block the portal. */
        });
    };
    const events = ['network-victory', 'bot-score', 'schulte-score'];
    const refresh = () => {
      if (!current || classroom) return;
      cached = undefined;
      // Coalesce listeners on the menu and the active profile before requesting.
      queueMicrotask(() => {
        if (current) read();
      });
    };
    read();
    for (const event of events) window.addEventListener(event, refresh);
    return () => {
      for (const event of events) window.removeEventListener(event, refresh);
      current = false;
      unsubscribe();
    };
  }, [key, actor, classroom, epoch]);
  return state?.key === key ? state.data : undefined;
}
