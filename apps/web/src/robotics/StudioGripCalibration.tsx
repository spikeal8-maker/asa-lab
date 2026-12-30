import {
  STUDIO_ARM_TOOLS,
  type StudioAssemblyDocument,
  type StudioGripCalibration as Calibration,
} from '@asa-lab/robotics/document';
import { RoboticsNumberField } from './RoboticsNumberField';
import { cups, defaultGrip, linings } from './studio-arm-contact';

const format = (n: number) => n.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

export function StudioGripCalibration({
  assembly,
  tool,
  disabled,
  onCommit,
}: {
  assembly: StudioAssemblyDocument;
  tool: 'gripper' | 'suction';
  disabled: boolean;
  onCommit: (value: StudioAssemblyDocument) => boolean;
}) {
  const { gripCalibration: saved, ...base } = assembly;
  const current = saved ?? defaultGrip;
  const lining = current.lining === 'studio' ? undefined : linings[current.lining];
  const cup = cups[current.cup];
  const rated = STUDIO_ARM_TOOLS.find((t) => t.id === tool)!.maxMass;
  const normal = current.vacuumKPa * 1000 * cup.area;
  const suction = tool === 'suction';
  const changed = suction
    ? current.cup !== defaultGrip.cup || current.vacuumKPa !== defaultGrip.vacuumKPa
    : current.lining !== defaultGrip.lining || current.jawForceN !== defaultGrip.jawForceN;

  function change(patch: Partial<Calibration>) {
    if (disabled) return false;
    const next = { ...current, ...patch };
    const reset = (Object.keys(defaultGrip) as (keyof Calibration)[]).every(
      (key) => next[key] === defaultGrip[key],
    );
    return onCommit(reset ? base : { ...base, gripCalibration: next });
  }
  return (
    <details className="studio-calibration">
      <summary>Калибровка {suction ? 'присоски' : 'захвата'}</summary>
      <small>Для всех манипуляторов проекта. Предел инструмента {rated * 1000} г.</small>
      {suction ? (
        <>
          <label>
            Присоска
            <select
              aria-label="Профиль присоски"
              style={{ width: '100%' }}
              disabled={disabled}
              value={current.cup}
              onChange={(event) =>
                change(
                  event.currentTarget.value === 'sga16'
                    ? { cup: 'sga16', vacuumKPa: 60 }
                    : { cup: 'studio', vacuumKPa: defaultGrip.vacuumKPa },
                )
              }
            >
              <option value="studio">Studio · 16 мм</option>
              <option value="sga16">Schmalz SGA 16 SI-55</option>
            </select>
          </label>
          <RoboticsNumberField
            label="Разрежение, кПа"
            min={0}
            max={60}
            step={1}
            value={current.vacuumKPa}
            disabled={disabled}
            onCommit={(vacuumKPa) => change({ vacuumKPa })}
          />
          <small>
            Эффективная площадь {format(cup.area * 1e6)} мм². Для уплотнения нужен круг диаметром{' '}
            {format(cup.rim * 2000)} мм на гладкой сухой поверхности. Ход после касания{' '}
            {format(cup.stroke * 1000)} мм.
          </small>
          <small>
            Расчётная сила {format(normal)} Н. По центру без ускорения до{' '}
            {Math.floor(1000 * Math.min(rated, normal / 9.81))} г.
          </small>
        </>
      ) : (
        <>
          <label>
            Накладки пальцев
            <select
              aria-label="Накладки пальцев"
              style={{ width: '100%' }}
              disabled={disabled}
              value={current.lining}
              onChange={(event) =>
                change({ lining: event.currentTarget.value as Calibration['lining'] })
              }
            >
              <option value="studio">Studio</option>
              {Object.entries(linings).map(([id, material]) => (
                <option key={id} value={id}>
                  PORON · {material.density} кг/м³
                </option>
              ))}
            </select>
          </label>
          <RoboticsNumberField
            label="Сила одной губки, Н"
            min={0.1}
            max={5}
            step={0.1}
            disabled={disabled}
            value={current.jawForceN}
            onCommit={(jawForceN) => change({ jawForceN })}
          />
          {lining && (
            <small>
              Rogers PORON 4701-40 · {format(lining.mm)} мм. При сжатии на 25% типичное давление{' '}
              {lining.kPa} кПа. На узкой кромке доступная сила меньше.
            </small>
          )}
          <small>Удержание груза зависит от сжатия, трения и ускорения руки.</small>
        </>
      )}
      <button
        type="button"
        disabled={disabled || !changed}
        onClick={() =>
          change(
            suction
              ? { cup: defaultGrip.cup, vacuumKPa: defaultGrip.vacuumKPa }
              : { lining: defaultGrip.lining, jawForceN: defaultGrip.jawForceN },
          )
        }
      >
        Вернуть параметры Studio
      </button>
    </details>
  );
}
