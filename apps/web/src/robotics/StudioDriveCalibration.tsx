import {
  assemblyCalibration,
  kitMotor,
  kitName,
  nominalMotor,
  tyrePoint,
  type StudioAssemblyDocument,
  type StudioDriveCalibration,
} from '@asa-lab/robotics/document';
import {
  MOTOR_LIMITS,
  ROBOTICS_FIELD_SURFACES,
  type MotorCalibration,
  type RoboticsPhysicsParameters,
  type RoboticsFieldSurface,
  type CalibratedMotor,
} from '@asa-lab/robotics/world-document';
import { RoboticsNumberField } from './RoboticsNumberField';
import { tuneAssembly } from './studio-garage';
import { assemblyPoint } from './studio-calibration';

const format = (value: number) => value.toLocaleString('ru-RU', { maximumFractionDigits: 2 });

export function MotorSettings({
  assembly,
  onAssembly,
  model,
  drive,
  onDrive,
  surface,
}: {
  assembly: StudioAssemblyDocument;
  onAssembly: (value: StudioAssemblyDocument) => boolean;
  drive: RoboticsPhysicsParameters;
  onDrive: (value: RoboticsPhysicsParameters) => boolean;
  model: CalibratedMotor;
  surface: RoboticsFieldSurface;
}) {
  const profile: StudioDriveCalibration = assemblyCalibration(assembly, model) ?? {
    motor: 'studio',
  };
  const { motor: source, forceLimitN, ...tyres } = profile;
  const manual = typeof source === 'object';
  const motor = manual
    ? source
    : source === 'kit'
      ? kitMotor(model)
      : (drive.motors?.[model] ?? nominalMotor(model));
  const point = assemblyPoint(assembly, drive, surface);
  const contact = tyrePoint(model, surface, drive, profile);
  const road = ROBOTICS_FIELD_SURFACES.find((s) => s.id === surface)!;
  const save = (value: StudioDriveCalibration) => onAssembly(tuneAssembly(assembly, model, value));
  const change = (patch: Partial<MotorCalibration>) =>
    save({ ...profile, motor: { ...motor, ...patch } });
  function tune(patch: Partial<typeof contact>) {
    return save({
      ...profile,
      surfaces: { ...profile.surfaces, [surface]: { ...contact, ...patch } },
    });
  }
  function resetTyres() {
    const surfaces = { ...profile.surfaces };
    delete surfaces[surface];
    return save({
      motor: source,
      ...(forceLimitN !== undefined ? { forceLimitN } : {}),
      ...(Object.keys(surfaces).length ? { surfaces } : {}),
    });
  }
  return (
    <>
      <label>
        Когда мощность равна нулю
        <select
          aria-label="Остановка моторов"
          value={drive.stopMode ?? 'brake'}
          onChange={(e) =>
            onDrive({ ...drive, stopMode: e.currentTarget.value === 'coast' ? 'coast' : 'brake' })
          }
        >
          <option value="brake">Тормоз</option>
          <option value="coast">Свободный ход</option>
        </select>
      </label>
      <small>
        {drive.stopMode === 'coast'
          ? 'После команды «Стоп» робот катится по инерции и может скатиться с горки.'
          : 'Моторы тормозят. На крутом или скользком склоне робот может съехать.'}
      </small>

      <details className="studio-calibration">
        <summary>
          Калибровка ·{' '}
          {manual ? 'Свои измерения' : source === 'kit' ? kitName[model] : 'Studio v29'}
        </summary>
        <label>
          Двигатель
          <select
            aria-label="Профиль двигателя"
            value={manual ? 'manual' : source}
            onChange={(event) => {
              const id = event.currentTarget.value;
              save({ ...profile, motor: id === 'kit' || id === 'studio' ? id : motor });
            }}
          >
            <option value="kit">{kitName[model]}</option>
            <option value="studio">Studio v29 · прежние настройки</option>
            <option value="manual">Свои измерения</option>
          </select>
        </label>
        <small>
          Один выходной вал {model === 'ev3' ? 'при штатном питании EV3' : 'при 6 В'}. Изменение
          чисел включает свои измерения для этой сборки.
        </small>
        <RoboticsNumberField
          label="Холостой ход, об/мин"
          value={motor.freeRpm}
          {...MOTOR_LIMITS.freeRpm}
          step={1}
          onCommit={(freeRpm) => change({ freeRpm })}
        />
        <RoboticsNumberField
          label="Момент остановки, мН·м"
          value={motor.stallMilliNm}
          {...MOTOR_LIMITS.stallMilliNm}
          step={1}
          onCommit={(stallMilliNm) => change({ stallMilliNm })}
        />

        {point && !point.legacy && (
          <output>
            При {format(point.voltage)} В расчётные пределы — {format(point.freeRpm)} об/мин без
            нагрузки и {format(point.stallMilliNm)} мН·м при остановке.
          </output>
        )}
        {source === 'studio' && (
          <small>
            В профиле Studio общий предел тяги составляет {format(drive.maxWheelForceNewton)} Н на
            колесо.
          </small>
        )}
        <label className="studio-limit">
          <input
            type="checkbox"
            checked={forceLimitN !== undefined}
            onChange={(e) =>
              save(
                e.currentTarget.checked
                  ? { ...profile, forceLimitN: drive.maxWheelForceNewton }
                  : { ...tyres, motor: source },
              )
            }
          />
          Свой предел тяги
        </label>
        {forceLimitN !== undefined && (
          <RoboticsNumberField
            label="Предел тяги колеса, Н"
            value={forceLimitN}
            min={0.01}
            max={100}
            step={0.1}
            onCommit={(n) => save({ ...profile, forceLimitN: n })}
          />
        )}
        <small>Тягу также ограничивают момент двигателя, радиус колеса и сцепление с полем.</small>
        <button
          type="button"
          disabled={source === 'kit' && forceLimitN === undefined}
          onClick={() => save({ ...tyres, motor: 'kit' })}
        >
          Вернуть параметры комплекта
        </button>
      </details>
      <details className="studio-calibration">
        <summary>Шины · {road.label.toLowerCase()}</summary>
        <small>
          {profile.surfaces?.[surface]
            ? 'Свои значения для этого покрытия.'
            : source === 'kit' && model === 'ev3'
              ? 'Сцепление оценено по испытаниям 56 × 28 ZR при буксовании. Качение расчётное.'
              : 'Расчётные значения для этого покрытия.'}
        </small>
        <RoboticsNumberField
          label="Сцепление шин"
          min={0}
          max={2}
          step={0.01}
          value={contact.grip}
          onCommit={(grip) => tune({ grip })}
        />
        <RoboticsNumberField
          label="Сопротивление качению"
          min={0}
          max={0.2}
          step={0.001}
          value={contact.rolling}
          onCommit={(rolling) => tune({ rolling })}
        />
        <small>
          Разделите силу тяги при буксовании или силу равномерной буксировки на вес на колёсах. Обе
          силы измеряйте в ньютонах.
        </small>
        <RoboticsNumberField
          label="Жёсткость шин, Н/мм"
          min={2}
          max={100}
          step={1}
          value={profile.radialNPerMm ?? 18}
          onCommit={(radialNPerMm) => save({ ...profile, radialNPerMm })}
        />
        <small>
          Для всех покрытий в 3D. Разделите нагрузку на одну шину на величину её сжатия в
          миллиметрах.
        </small>
        <button
          type="button"
          disabled={!profile.surfaces?.[surface] && !profile.radialNPerMm}
          onClick={resetTyres}
        >
          Сбросить настройки шин
        </button>
      </details>
    </>
  );
}
