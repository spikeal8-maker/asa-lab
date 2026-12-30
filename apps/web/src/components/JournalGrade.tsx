import {
  journalGradeLabel,
  journalRevisionLabel,
  type JournalPreset,
} from '../classroom-journal-api';

// Built-in drawings avoid OS-dependent emoji and fonts without grade symbols.
// Both the expression and the badge number convey the level without colour.
const levels = [
  {
    tone: '#a9313d',
    fill: '#ffe3dd',
    mouth: 'M8 17Q12 11 16 17',
    number: 'M10 9L12 7V17M10 17H14',
  },
  {
    tone: '#9d4713',
    fill: '#ffe5c7',
    mouth: 'M8 16Q12 13 16 16',
    number: 'M9 10C9 6 15 6 15 10Q15 12 9 17H15',
  },
  {
    tone: '#84560a',
    fill: '#ffedaf',
    mouth: 'M8 15H16',
    number: 'M9 7.5H15L11 12C16 11 17 18 9 16.5',
  },
  { tone: '#17649e', fill: '#d6edff', mouth: 'M8 14Q12 19 16 14', number: 'M13.5 17V7L8.5 14H16' },
  {
    tone: '#126647',
    fill: '#c9f3dd',
    mouth: 'M7 14H17C16 20 8 20 7 14Z',
    number: 'M15 7H9.8L9 12C16 9 17 18 9 16.5',
  },
] as const;

export function GradeMark({
  preset,
  value,
  compact = false,
  size = 24,
}: {
  preset: JournalPreset | undefined;
  value: number | null;
  compact?: boolean;
  size?: number;
}) {
  const level = value === null ? undefined : levels[value - 1];
  const label = journalGradeLabel(preset, value);
  if (!level || (preset !== 'smileys' && preset !== 'symbols')) {
    return <>{compact ? label : journalRevisionLabel(preset, value)}</>;
  }
  return (
    <>
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke={level.tone}
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
        style={{ verticalAlign: 'middle' }}
        data-grade-kind={preset}
        data-grade-level={value}
      >
        {compact ? <desc>{label}</desc> : null}
        {preset === 'smileys' ? (
          <>
            <circle cx="12" cy="12" r="10.6" fill={level.fill} />
            {value === 5 ? (
              <path d="M6.5 10Q8 7 9.5 10M14.5 10Q16 7 17.5 10" />
            ) : (
              <g fill={level.tone} stroke="none">
                <circle cx="8.3" cy="10" r="1.25" />
                <circle cx="15.7" cy="10" r="1.25" />
              </g>
            )}
            {value === 1 ? <path d="M6 7.5L9 6M15 6L18 7.5" strokeWidth="1.25" /> : null}
            <path d={level.mouth} fill={value === 5 ? level.tone : 'none'} />
          </>
        ) : (
          <>
            <path
              fill={level.fill}
              d="M12 1L16 3 20.5 3.5 21 8 23 12 21 16 20.5 20.5 16 21 12 23 8 21 3.5 20.5 3 16 1 12 3 8 3.5 3.5 8 3Z"
            />
            <path d={level.number} strokeWidth="2" />
          </>
        )}
      </svg>
      {/* Compact cells already name the grade on the button. An absolutely
          positioned duplicate can escape the journal's horizontal scroll area. */}
      {compact ? null : (
        <>
          <span className="sr-only">{label} —</span>
          <span> уровень {value} из 5</span>
        </>
      )}
    </>
  );
}
