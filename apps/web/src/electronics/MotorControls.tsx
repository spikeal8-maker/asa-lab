import { useState } from 'react';
import type { BrushedMotorAssemblyProfile, ComponentResult } from '@asa-lab/electronics';

export function motorDirectionLabel(direction: ComponentResult['direction']): string {
  if (direction === 'clockwise') return 'По часовой стрелке';
  if (direction === 'counterclockwise') return 'Против часовой стрелки';
  return 'Остановлен';
}

export function MotorMotion({
  direction,
  shaftRpm,
}: {
  direction: ComponentResult['direction'];
  shaftRpm: number;
}) {
  return (
    <div className="workbench-motor-motion" data-direction={direction}>
      <span>
        <b aria-hidden="true">
          {direction === 'clockwise' ? '↻' : direction === 'counterclockwise' ? '↺' : '■'}
        </b>
        {motorDirectionLabel(direction)}
      </span>
      <strong>{Math.round(Math.abs(shaftRpm))} об/мин</strong>
    </div>
  );
}

interface MotorControlsProps {
  gearmotor: boolean;
  running: boolean;
  torque: number;
  profile: BrushedMotorAssemblyProfile;
  onTorque: (torque: number) => void;
}

/** Keep a stopped drag local so a single gesture produces one undo entry. */
export function MotorControls({
  gearmotor,
  running,
  torque,
  profile,
  onTorque,
}: MotorControlsProps) {
  const [drag, setDrag] = useState<number | null>(null);
  const [edit, setEdit] = useState<string | null>(null);
  const load = Number((torque * 1000).toFixed(6));
  // The model stores N·m. Cover stall plus some travel above it for each profile.
  const peakTorque =
    Math.max(...profile.referencePoints.map((point) => point.outputStallTorqueNewtonMeter ?? 0)) ||
    Math.max(...profile.referencePoints.map((point) => point.stallCurrentAmp)) *
      profile.torqueNewtonMeterPerAmpere.value *
      profile.transmission.gearRatio.value;
  const limit = Math.max(load, Math.ceil(peakTorque * 1200), 1);
  const commit = (value: number) => {
    if (Number.isFinite(value) && value >= 0 && value !== load) onTorque(value / 1000);
  };
  const endDrag = () => {
    if (drag !== null) commit(drag);
    setDrag(null);
  };
  return (
    <div className="workbench-motor-load">
      <label>
        <span>Нагрузка на вал, мН·м</span>
        <input
          aria-label={
            gearmotor ? 'Нагрузка на выходном валу мотор-редуктора' : 'Нагрузка на валу двигателя'
          }
          type="number"
          min="0"
          step="any"
          value={edit ?? drag ?? load}
          onChange={(event) => setEdit(event.currentTarget.value)}
          onBlur={(event) => {
            if (edit !== null) commit(event.currentTarget.valueAsNumber);
            setEdit(null);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
            if (event.key === 'Escape' && edit !== null) {
              // Cancel the draft before the mobile sheet can move focus and fire blur.
              event.preventDefault();
              event.stopPropagation();
              setEdit(null);
            }
          }}
        />
      </label>
      <input
        type="range"
        aria-label="Изменить нагрузку на вал"
        aria-valuetext={`${drag ?? load} мН·м`}
        min={0}
        max={limit}
        step={gearmotor ? 0.1 : 0.01}
        value={drag ?? load}
        onPointerDown={() => {
          if (!running) setDrag(load);
        }}
        onChange={(event) => {
          if (drag === null) commit(event.currentTarget.valueAsNumber);
          else setDrag(event.currentTarget.valueAsNumber);
        }}
        onPointerUp={endDrag}
        onPointerCancel={() => setDrag(null)}
        onBlur={endDrag}
      />
    </div>
  );
}
