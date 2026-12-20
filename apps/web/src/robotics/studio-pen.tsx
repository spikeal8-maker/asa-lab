import type { RoboticsWorldState } from './world';
export function strokePath(points: RoboticsWorldState['trail'], height: number) {
  return points
    .map(
      ({ xMeters, yMeters, penStart }, i) =>
        (i === 0 || penStart ? 'M' : 'L') +
        (xMeters * 1000).toFixed(2) +
        ' ' +
        (height - yMeters * 1000).toFixed(2),
    )
    .join(' ');
}

export function PenDrawing({
  state,
  width,
  height,
}: {
  state: RoboticsWorldState;
  width: number;
  height: number;
}) {
  const points = state.penTrace ? state.trail : [];
  const path = strokePath(points, height);
  return (
    <div className="studio-pen-drawing">
      {points.length ? (
        <svg role="img" aria-label="Линии пера" viewBox={'0 0 ' + width + ' ' + height}>
          <path
            d={path}
            fill="none"
            stroke="#1e468a"
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </svg>
      ) : (
        <p>Выберите у манипулятора перо, включите его и коснитесь поля.</p>
      )}
    </div>
  );
}
