import { useEffect, useState } from 'react';
import type { RoboticsPose, RoboticsWorldDocument } from '@asa-lab/robotics/world-document';
import {
  ev3FloorColor,
  ev3SensorPoint,
  sampleEv3Floor,
  stepEv3Preview,
} from './studio-ev3-preview';

const wheelStep = 45;
const commands = [
  ['Вперёд', wheelStep, wheelStep],
  ['Назад', -wheelStep, -wheelStep],
  ['Повернуть влево', -wheelStep, wheelStep],
  ['Повернуть вправо', wheelStep, -wheelStep],
] as const;

export function StudioEv3Preview({
  world,
  rotateWheels,
}: {
  world: RoboticsWorldDocument;
  rotateWheels: (bDegrees: number, cDegrees: number) => void;
}) {
  const [pose, setPose] = useState(world.initialPose);
  const [trail, setTrail] = useState<readonly RoboticsPose[]>([world.initialPose]);
  const [bDegrees, setBDegrees] = useState(0);
  const [cDegrees, setCDegrees] = useState(0);
  useEffect(() => {
    rotateWheels(0, 0);
  }, [rotateWheels]);
  const { field } = world;
  const point = ev3SensorPoint(pose);
  const result = sampleEv3Floor(field, point);
  const markNames = { line: 'Линия', curve: 'Кривая', area: 'Цветная зона' };
  const reading =
    result.kind === 'outside'
      ? 'Вне поля'
      : result.kind === 'floor'
        ? 'Покрытие поля'
        : (result.mark.label ?? markNames[result.mark.kind]);
  const width = field.widthMeters;
  const height = field.heightMeters;
  const marker = Math.max(width, height) * 0.04;
  const sensorRadius = Math.max(width, height) * 0.022;

  function move(bDelta: number, cDelta: number) {
    const next = stepEv3Preview(pose, bDelta, cDelta);
    setPose(next);
    setTrail([...trail.slice(-99), next]);
    setBDegrees(bDegrees + bDelta);
    setCDegrees(cDegrees + cDelta);
    rotateWheels(bDegrees + bDelta, cDegrees + cDelta);
  }

  function reset() {
    setPose(world.initialPose);
    setTrail([world.initialPose]);
    setBDegrees(0);
    setCDegrees(0);
    rotateWheels(0, 0);
  }

  return (
    <section className="studio-ev3-preview" aria-label="Ручная проверка колёс EV3">
      <div>
        <h3>Ручной ход EV3</h3>
        <div className="studio-ev3-preview-controls">
          {commands.map(([label, bDelta, cDelta]) => (
            <button type="button" key={label} onClick={() => move(bDelta, cDelta)}>
              {label}
            </button>
          ))}
          <button type="button" onClick={reset}>
            Сбросить ход
          </button>
        </div>
        <div className="studio-ev3-preview-readings">
          <span>
            B <output aria-label="Угол колеса B">{bDegrees}°</output>
          </span>
          <span>
            C <output aria-label="Угол колеса C">{cDegrees}°</output>
          </span>
          <span>
            S3{' '}
            <output aria-label="Цвет под датчиком S3" data-surface={result.kind}>
              {'color' in result && (
                <i
                  className="studio-ev3-preview-swatch"
                  style={{ backgroundColor: result.color }}
                />
              )}
              {reading}
            </output>
          </span>
        </div>
      </div>
      <svg
        role="img"
        aria-label="Ход EV3 по разметке поля проекта"
        viewBox={`0 0 ${width} ${height}`}
      >
        <rect width={width} height={height} fill={ev3FloorColor(field)} />
        {field.floorMarks.map((mark) =>
          mark.kind === 'area' ? (
            <rect
              key={mark.id}
              x={mark.xMeters}
              y={height - mark.yMeters - mark.heightMeters}
              width={mark.widthMeters}
              height={mark.heightMeters}
              fill={mark.color}
            />
          ) : (
            <path
              key={mark.id}
              d={`M${mark.start.xMeters} ${height - mark.start.yMeters} ${mark.kind === 'line' ? 'L' : `Q${mark.control.xMeters} ${height - mark.control.yMeters}`} ${mark.end.xMeters} ${height - mark.end.yMeters}`}
              fill="none"
              stroke={mark.color}
              strokeWidth={mark.widthMeters}
              strokeLinecap="round"
            />
          ),
        )}
        <polyline
          points={trail.map((item) => `${item.xMeters},${height - item.yMeters}`).join(' ')}
          fill="none"
          stroke="#3552c4"
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
        />
        <path
          transform={`translate(${pose.xMeters} ${height - pose.yMeters}) rotate(${(-pose.headingRadians * 180) / Math.PI})`}
          d={`M${marker} 0 L${-marker} ${marker / 2} L${-marker} ${-marker / 2} Z`}
          fill="#3552c4"
          stroke="white"
          strokeWidth="1"
          vectorEffect="non-scaling-stroke"
        />
        <circle
          cx={point.xMeters}
          cy={height - point.yMeters}
          r={sensorRadius}
          fill="#f3a229"
          stroke="#59431b"
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
        />
        <rect
          width={width}
          height={height}
          fill="none"
          stroke="#9ba7ba"
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </section>
  );
}
