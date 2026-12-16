import { createContext, useContext, type ReactNode } from 'react';
import type { AvatarAwards } from './use-avatar-honors';
export { useAvatarHonors, type AvatarAwards } from './use-avatar-honors';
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
