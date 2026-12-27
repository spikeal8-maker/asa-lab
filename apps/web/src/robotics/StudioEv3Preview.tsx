import { useEffect, useRef, useState } from 'react';
import type { RoboticsWorldDocument } from '@asa-lab/robotics/world-document';
import type { RoboticsWorldState } from './world';
import { StudioIcon } from './StudioIcon';
import {
  EV3_PARK_ANGLE,
  ev3SensorPoint,
  sampleEv3Floor,
  stepEv3Preview,
} from './studio-ev3-preview';

const wheelStep = 45;
const firstRepeatDelay = 160;
const holdDegreesPerSecond = 180;
const commands = [
  ['Вперёд', 'forward', 1, 1],
  ['Назад', 'backward', -1, -1],
  ['Повернуть влево', 'left', -1, 1],
  ['Повернуть вправо', 'right', 1, -1],
] as const;

export function StudioWheelControls({
  disabled,
  move,
}: {
  disabled: boolean;
  move: (leftDegrees: number, rightDegrees: number) => void;
}) {
  const latestMove = useRef(move);
  latestMove.current = move;
  const gesture = useRef<{
    pointer: number;
    left: number;
    right: number;
    start: number;
    last: number;
    repeated: boolean;
    frame: number;
  } | null>(null);
  function stop(tap = false) {
    const current = gesture.current;
    if (!current) return;
    gesture.current = null;
    cancelAnimationFrame(current.frame);
    if (tap && !current.repeated)
      latestMove.current(current.left * wheelStep, current.right * wheelStep);
  }
  useEffect(() => {
    if (disabled) stop();
    const cancel = () => stop();
    window.addEventListener('blur', cancel);
    document.addEventListener('visibilitychange', cancel);
    return () => {
      window.removeEventListener('blur', cancel);
      document.removeEventListener('visibilitychange', cancel);
      stop();
    };
  }, [disabled]);

  return (
    <div className="studio-wheel-controls" role="group" aria-label="Ручное управление колёсами">
      {commands.map(([label, icon, left, right]) => (
        <button
          type="button"
          key={icon}
          disabled={disabled}
          aria-label={label}
          title={label}
          onClick={(event) => {
            if (event.detail === 0) latestMove.current(left * wheelStep, right * wheelStep);
          }}
          onPointerDown={(event) => {
            if (event.button !== 0 || !event.isPrimary || gesture.current) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            const now = performance.now();
            const current = {
              pointer: event.pointerId,
              left,
              right,
              start: now,
              last: now,
              repeated: false,
              frame: 0,
            };
            gesture.current = current;
            function spin(time: number) {
              if (gesture.current !== current) return;
              if (time >= current.start + firstRepeatDelay) {
                current.repeated = true;
                const degrees =
                  ((time - Math.max(current.last, current.start + firstRepeatDelay)) *
                    holdDegreesPerSecond) /
                  1000;
                latestMove.current(left * degrees, right * degrees);
              }
              current.last = time;
              current.frame = requestAnimationFrame(spin);
            }
            current.frame = requestAnimationFrame(spin);
          }}
          onPointerUp={(event) => {
            if (gesture.current?.pointer === event.pointerId) stop(true);
          }}
          onPointerCancel={() => stop()}
          onLostPointerCapture={() => stop()}
        >
          <StudioIcon name={icon} />
          <span>{label}</span>
        </button>
      ))}
    </div>
  );
}

export function StudioEv3Preview({
  liveState,
  world,
  rotateWheels,
  rotateLift,
  second,
  onSecond,
  running,
}: {
  liveState?: RoboticsWorldState | undefined;
  world: RoboticsWorldDocument;
  rotateWheels: (bDegrees: number, cDegrees: number) => void;
  rotateLift: (degrees: number) => void;
  second: boolean;
  onSecond: (enabled: boolean) => void;
  running: boolean;
}) {
  const [drive, setDrive] = useState({ pose: world.initialPose, bDegrees: 0, cDegrees: 0 });
  const driveRef = useRef(drive);
  const telemetry = liveState?.drive;
  const [manual, setManual] = useState(false);
  const hasTelemetry = !!telemetry;
  const automatic = !!telemetry && (running || !manual);
  const pose = automatic ? liveState!.pose : drive.pose;
  const bDegrees = automatic ? telemetry.left.turns * 360 : drive.bDegrees;
  const cDegrees = automatic ? telemetry.right.turns * 360 : drive.cDegrees;
  const [lift, setLift] = useState<number>(EV3_PARK_ANGLE);
  const angle = automatic ? (telemetry.lift?.degrees ?? EV3_PARK_ANGLE) : lift;
  useEffect(() => {
    if (running || !telemetry) setManual(false);
  }, [running, telemetry]);
  useEffect(() => {
    if (running || hasTelemetry) return;
    const home = { pose: world.initialPose, bDegrees: 0, cDegrees: 0 };
    driveRef.current = home;
    setDrive(home);
    setLift(EV3_PARK_ANGLE);
    rotateWheels(0, 0);
    rotateLift(EV3_PARK_ANGLE);
  }, [rotateWheels, rotateLift, running, hasTelemetry, world.initialPose]);
  const { field } = world;

  function sensor(port: 2 | 3) {
    const result = sampleEv3Floor(field, ev3SensorPoint(pose, port === 2 ? 1 : 0));
    const markNames = { line: 'Линия', curve: 'Кривая', area: 'Цветная зона' };
    const reading =
      result.kind === 'outside'
        ? 'Вне поля'
        : result.kind === 'floor'
          ? 'Покрытие поля'
          : result.mark
            ? (result.mark.label ?? markNames[result.mark.kind])
            : 'Изображение трассы';

    return (
      <span>
        S{port}{' '}
        <output aria-label={`Цвет под датчиком S${port}`} data-surface={result.kind}>
          {'color' in result && (
            <i className="studio-ev3-preview-swatch" style={{ backgroundColor: result.color }} />
          )}
          {reading}
        </output>
      </span>
    );
  }
  function move(bDelta: number, cDelta: number) {
    setManual(true);
    const previous = driveRef.current;
    const next = {
      pose: stepEv3Preview(previous.pose, bDelta, cDelta),
      bDegrees: previous.bDegrees + bDelta,
      cDegrees: previous.cDegrees + cDelta,
    };
    driveRef.current = next;
    setDrive(next);
    rotateWheels(next.bDegrees, next.cDegrees);
  }

  return (
    <section className="studio-ev3-preview" aria-label="Ручная проверка колёс EV3">
      <div>
        <StudioWheelControls disabled={running} move={move} />
        <button
          type="button"
          className="studio-ev3-reset"
          disabled={running}
          onClick={() => {
            setManual(true);
            const home = { pose: world.initialPose, bDegrees: 0, cDegrees: 0 };
            driveRef.current = home;
            setDrive(home);
            rotateWheels(0, 0);
          }}
        >
          Сбросить ход
        </button>
        <div className="studio-ev3-preview-readings">
          <span>
            B <output aria-label="Угол колеса B">{Math.round(bDegrees)}°</output>
          </span>
          <span>
            C <output aria-label="Угол колеса C">{Math.round(cDegrees)}°</output>
          </span>
          {sensor(3)}
          {second && sensor(2)}
        </div>
      </div>
      <label>
        <input
          type="checkbox"
          checked={second}
          disabled={running}
          onChange={(event) => onSecond(event.currentTarget.checked)}
        />{' '}
        Левый датчик линии · S2
      </label>
      <label className="studio-arm-angle">
        <span>Захват EV3</span>
        <output>{Math.round(angle)}°</output>
        <input
          type="range"
          min={0}
          max={EV3_PARK_ANGLE}
          value={angle}
          disabled={running}
          aria-label="Угол захвата EV3"
          onChange={(event) => {
            const angle = event.currentTarget.valueAsNumber;
            setManual(true);
            setLift(angle);
            rotateLift(angle);
          }}
        />
        <span className="studio-range-scale" aria-hidden="true">
          <span>0°</span>
          <span>{EV3_PARK_ANGLE}°</span>
        </span>
      </label>
    </section>
  );
}
