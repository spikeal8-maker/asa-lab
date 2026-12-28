import { useEffect, useState, useSyncExternalStore } from 'react';
import {
  personalReadsPaused,
  portalSessionEpoch,
  subscribePortalSession,
} from '../portal-requests';
import { call } from '../api-call';
import { telemetryContext } from '../telemetry-context';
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
  ).catch(() => undefined);
  return result?.ok ? result.data : undefined;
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
let cached:
  { actor: string; until: number; stale?: boolean; pending: ReturnType<typeof load> } | undefined;
function personal(actor: string) {
  if (cached?.actor === actor && cached.until > Date.now()) return cached.pending;
  const pending = load().then((data) => {
    // A failing header must not start a new query on every remount.
    if (!data && cached?.pending === pending) cached.until = Date.now() + 10000;
    return data;
  });
  cached = { actor, until: Date.now() + 300000, pending };
  return pending;
}
// The old header can remain mounted while the app retires a session. An epoch
// change alone must not start another read under the next (or absent) identity.
// This is a UI lifetime check only. Games verifies the session and class in SQL.
function liveAvatar(actor: string, epoch: number, classroom?: string) {
  const { ready, actor: active } = telemetryContext();
  if (!ready || !active || personalReadsPaused() || epoch !== portalSessionEpoch()) return false;
  if (classroom) return actor === 'teacher' && active.kind === 'account';
  const expected =
    active.kind === 'account' ? 'account:' + active.accountId : 'seat:' + active.seatId;
  return actor.toLowerCase() === expected.toLowerCase();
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
    if (!actor || !liveAvatar(actor, epoch, classroom)) return;
    let current = true;
    const clear = () => {
      current = false;
      cached = undefined;
      rosters.clear();
      setState(undefined);
    };
    const unsubscribe = onSessionLoggedOut(clear);
    const read = async () => {
      const pending = classroom ? roster(key, classroom) : personal(key);
      const data = await pending;
      // A newer standings request can overtake the original header read.
      if (
        current &&
        (classroom || (data && cached?.pending === pending)) &&
        liveAvatar(actor, epoch, classroom)
      )
        setState({ key, data });
    };
    const scores = ['network-victory', 'bot-score', 'schulte-score', 'memory-score'];
    const force = 'game-standings-refresh';
    const events = classroom ? [] : [...scores, 'hashchange', 'game-standings-open', force];
    const refresh = ({ type }: Event) => {
      if (!current || cached?.actor !== key) return;
      if (scores.includes(type)) {
        // Keep the current rings, even if a menu mounts between two answers.
        cached.stale = true;
        return;
      }
      if (!cached.stale && type !== force && cached.until > Date.now()) return;
      cached.until = 0;
      // Coalesce listeners on the menu and the active profile before requesting.
      queueMicrotask(() => {
        if (current && liveAvatar(actor, epoch)) void read();
      });
    };
    void read();
    for (const event of events) window.addEventListener(event, refresh);
    return () => {
      for (const event of events) window.removeEventListener(event, refresh);
      current = false;
      unsubscribe();
    };
  }, [key, actor, classroom, epoch]);
  return state?.key === key ? state.data : undefined;
}
