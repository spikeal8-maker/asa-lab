import { useEffect, useRef, useState } from 'react';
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

function drawField(
  canvas: HTMLCanvasElement,
  field: RoboticsWorldDocument['field'],
  pose: RoboticsPose,
  trail: readonly RoboticsPose[],
) {
  const { width, height } = canvas.getBoundingClientRect();
  const context = canvas.getContext('2d');
  if (!context || width <= 0 || height <= 0) return;

  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const pixelWidth = Math.max(1, Math.round(width * ratio));
  const pixelHeight = Math.max(1, Math.round(height * ratio));
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
  context.setTransform(pixelWidth / width, 0, 0, pixelHeight / height, 0, 0);
  context.clearRect(0, 0, width, height);

  const { widthMeters, heightMeters } = field;
  const scale = Math.min(width / widthMeters, height / heightMeters);
  const marker = Math.max(widthMeters, heightMeters) * 0.04;
  const sensorRadius = Math.max(widthMeters, heightMeters) * 0.022;
  context.save();
  context.translate((width - widthMeters * scale) / 2, (height + heightMeters * scale) / 2);
  context.scale(scale, -scale);
  context.beginPath();
  context.rect(0, 0, widthMeters, heightMeters);
  context.clip();
  context.fillStyle = ev3FloorColor(field);
  context.fillRect(0, 0, widthMeters, heightMeters);

  context.lineCap = 'round';
  for (const mark of field.floorMarks) {
    if (mark.kind === 'area') {
      context.fillStyle = mark.color;
      context.fillRect(mark.xMeters, mark.yMeters, mark.widthMeters, mark.heightMeters);
      continue;
    }
    context.beginPath();
    context.moveTo(mark.start.xMeters, mark.start.yMeters);
    if (mark.kind === 'curve') {
      context.quadraticCurveTo(
        mark.control.xMeters,
        mark.control.yMeters,
        mark.end.xMeters,
        mark.end.yMeters,
      );
    } else {
      context.lineTo(mark.end.xMeters, mark.end.yMeters);
    }
    context.lineWidth = mark.widthMeters;
    context.strokeStyle = mark.color;
    context.stroke();
  }

  context.beginPath();
  for (const item of trail) context.lineTo(item.xMeters, item.yMeters);
  context.lineWidth = 2 / scale;
  context.strokeStyle = '#3552c4';
  context.stroke();

  context.save();
  context.translate(pose.xMeters, pose.yMeters);
  context.rotate(pose.headingRadians);
  context.beginPath();
  context.moveTo(marker, 0);
  context.lineTo(-marker, marker / 2);
  context.lineTo(-marker, -marker / 2);
  context.closePath();
  context.fillStyle = '#3552c4';
  context.fill();
  context.lineWidth = 1 / scale;
  context.strokeStyle = 'white';
  context.stroke();
  context.restore();

  const point = ev3SensorPoint(pose);
  context.beginPath();
  context.arc(point.xMeters, point.yMeters, sensorRadius, 0, Math.PI * 2);
  context.fillStyle = '#f3a229';
  context.fill();
  context.lineWidth = 1.5 / scale;
  context.strokeStyle = '#59431b';
  context.stroke();

  context.strokeStyle = '#9ba7ba';
  context.lineWidth = 2 / scale;
  context.strokeRect(0, 0, widthMeters, heightMeters);
  context.restore();
}

export function StudioEv3Preview({
  world,
  rotateWheels,
}: {
  world: RoboticsWorldDocument;
  rotateWheels: (bDegrees: number, cDegrees: number) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [pose, setPose] = useState(world.initialPose);
  const [trail, setTrail] = useState<readonly RoboticsPose[]>([world.initialPose]);
  const [bDegrees, setBDegrees] = useState(0);
  const [cDegrees, setCDegrees] = useState(0);
  useEffect(() => {
    rotateWheels(0, 0);
  }, [rotateWheels]);
  const { field } = world;
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const redraw = () => drawField(element, field, pose, trail);
    const observer = new ResizeObserver(redraw);
    observer.observe(element);
    redraw();
    return () => observer.disconnect();
  }, [field, pose, trail]);

  const result = sampleEv3Floor(field, ev3SensorPoint(pose));
  const markNames = { line: 'Линия', curve: 'Кривая', area: 'Цветная зона' };
  const reading =
    result.kind === 'outside'
      ? 'Вне поля'
      : result.kind === 'floor'
        ? 'Покрытие поля'
        : (result.mark.label ?? markNames[result.mark.kind]);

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
      <canvas ref={canvas} role="img" aria-label="Ход EV3 по разметке поля проекта" />
    </section>
  );
}
