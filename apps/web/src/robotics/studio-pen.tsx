import { useState } from 'react';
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

export function drawingBounds(points: RoboticsWorldState['trail'], height: number) {
  if (!points.length) return undefined;
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const { xMeters, yMeters } of points) {
    const x = xMeters * 1000;
    const y = height - yMeters * 1000;
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  const w = right - left,
    h = bottom - top;
  const margin = Math.max(8, 0.1 * Math.max(w, h));
  return [left - margin, top - margin, w + margin * 2, h + margin * 2].join(' ');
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
  const [fullField, setFullField] = useState(false);
  const points = state.penTrace ? state.trail : [];
  const path = strokePath(points, height);
  return (
    <div className="studio-pen-drawing">
      {points.length ? (
        <>
          <svg
            role="img"
            aria-label="Линии пера"
            viewBox={fullField ? '0 0 ' + width + ' ' + height : drawingBounds(points, height)}
          >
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
          <button
            type="button"
            aria-pressed={fullField}
            onClick={() => setFullField((current) => !current)}
          >
            Всё поле
          </button>
        </>
      ) : (
        <p>Выберите у манипулятора перо, включите его и коснитесь поля.</p>
      )}
    </div>
  );
}
