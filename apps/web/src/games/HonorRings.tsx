import './honor-rings.css';
export const disciplines = {
  chess: 'Шахматы',
  checkers: 'Шашки',
  schulte: 'Шульте',
  memory: 'Запомни число',
};
export type Discipline = keyof typeof disciplines;
export type Award = Discipline | `${Discipline}-10`;
const games = Object.keys(disciplines) as Discipline[];
export function orderedAwards(items?: Award[]): Award[] {
  if (!Array.isArray(items)) return [];
  const result: Award[] = [];
  for (const game of games) {
    if (items.includes(game)) result.push(game);
    else if (items.includes(`${game}-10`)) result.push(`${game}-10`);
  }
  return result;
}
export function honorLabel(items: Award[]) {
  const podium = items.filter((a) => !a.endsWith('-10')).length;
  if (podium && podium < items.length) return 'Топ-3 и топ-10';
  return (
    (podium ? 'Топ-3' : 'Топ-10') + ' · ' + (items.length === 1 ? '1 игра' : items.length + ' игры')
  );
}
export function HonorRings({ sports }: { sports: Award[] }) {
  const radius = (i: number) => (sports.length === 1 ? 27 : 30 - (sports.length - 1 - i) * 3.5);
  return sports.length ? (
    <svg viewBox="0 0 64 64" aria-hidden="true">
      {sports.map((sport, i) => (
        <g
          key={sport}
          className={'honor-' + sport.split('-')[0] + (sport.endsWith('-10') ? ' honor-ten' : '')}
        >
          <circle cx="32" cy="32" r={radius(i)} />
          {!sport.endsWith('-10') && (
            <path
              d="M32 0 L33.5 4.5 L38 6 L33.5 7.5 L32 12 L30.5 7.5 L26 6 L30.5 4.5Z"
              transform={'rotate(' + i * 90 + ' 32 32) translate(0 ' + (26 - radius(i)) + ')'}
            />
          )}
        </g>
      ))}
    </svg>
  ) : null;
}
