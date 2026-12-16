import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { call } from '../api-call';
import { onSessionLoggedOut } from '../session-fetch';
import { HonorRings, orderedAwards, disciplines, type Award } from './HonorRings';
export const RosterAwards = createContext<AvatarAwards | undefined>(undefined);
export function ClassAvatar({
  children,
  id,
  kind = 'seats',
}: {
  children: ReactNode;
  id: string;
  kind?: 'seats' | 'teachers';
}) {
  const awards = useContext(RosterAwards);
  return (
    <span className="game-award-host">
      {children}
      <AvatarMedals awards={awards?.[kind]?.[id]} />
    </span>
  );
}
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
      signal: AbortSignal.timeout(6000),
    },
  );
  return result.ok ? result.data : undefined;
}
// A header, menu and profile share one in-flight request. Never retain a class roster.
let cached: { actor: string; until: number; pending: ReturnType<typeof load> } | undefined;
function personal(actor: string) {
  if (cached?.actor === actor && cached.until > Date.now()) return cached.pending;
  const pending = load()
    .catch(() => undefined)
    .then((data) => {
      if (!data && cached?.pending === pending) cached = undefined;
      return data;
    });
  cached = { actor, until: Date.now() + 300000, pending };
  return pending;
}
export function useAvatarHonors(actor: string, classroom?: string) {
  const [state, setState] = useState<{ key: string; data: AvatarAwards | undefined }>();
  const key = classroom ? 'class:' + classroom : actor;
  useEffect(() => {
    if (!actor) return;
    let current = true;
    const clear = () => {
      current = false;
      cached = undefined;
      setState(undefined);
    };
    const unsubscribe = onSessionLoggedOut(clear);
    let revision = 0;
    const read = () => {
      const attempt = ++revision;
      void (classroom ? load(classroom) : personal(actor))
        .then((data) => {
          if (current && attempt === revision && data) setState({ key, data });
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
  }, [key, actor, classroom]);
  return state?.key === key ? state.data : undefined;
}
export function AvatarMedals({ awards }: { awards: Award[] | undefined }) {
  const sports = orderedAwards(awards);
  if (!sports.length) return null;
  const title = sports
    .map(
      (item) =>
        disciplines[item.split('-')[0] as keyof typeof disciplines] +
        ' · ' +
        (item.endsWith('-10') ? 'Топ-10' : 'Топ-3'),
    )
    .join(', ');
  return (
    <span
      className="honor-face avatar-medals"
      role="img"
      aria-label={title}
      title={title}
      data-count={sports.length}
    >
      <HonorRings sports={sports} />
    </span>
  );
}
