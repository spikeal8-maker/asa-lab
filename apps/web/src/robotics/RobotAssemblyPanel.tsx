import {
  rearLineCount,
  rangeSockets,
  socketReading,
  studioRobotGeometry,
  liftTravel,
  openGap,
} from '@asa-lab/robotics/document';
import { roboticsPresetVariant } from './robotics-program-presets';
import {
  createCopy,
  customName,
  currentCopy,
  openCopy,
  standardAssembly,
  updateRover,
} from './studio-garage';
import { readArmSensor } from './studio-arm-sensors';
import { fittedDrive, rangeMount } from './studio-dynamics';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FieldView, FieldViewportControls } from './RobotFieldSpatialView';
import type { SchematicDocument } from '../api';
import type { StudioAssemblyDocument } from '@asa-lab/robotics/document';
import { FieldPanelIcon } from './FieldPanelIcon';
import { RobotField } from './RobotField';
import { RoboticsNumberField } from './RobotFieldEditor';
import { liftAvailable } from './studio-simple';
import { lineInstrument } from './use-mechanical-playback';
import { manipulatorJointLabels } from './studio-arm-model.js';
import { studioArmConfig } from './studio-arm-config';
import { StudioIcon } from './StudioIcon';
import { StudioServo } from './StudioPanels';
import { ev3SensorPoint, sampleEv3Floor } from './studio-ev3-preview';
import './studio-robot-readout.css';
import studioCadCredits from './assets/studio-tt-attribution.txt?url';
import { validateRoboticsBindings, type RoboticsProject } from './robotics-project';
import {
  createRoboticsWorldState,
  measureRoboticsDistance,
  parseRoboticsWorldDocument,
  type RoboticsWorldDocument,
} from './world';

const RobotFieldSpatialView = lazy(() => import('./RobotFieldSpatialView'));
const loadInspector = () => import('./StudioAssemblyInspector');
const StudioAssemblyInspector = lazy(() =>
  loadInspector().then((module) => ({ default: module.StudioAssemblyInspector })),
);
const VIEWS = [
  { id: 'orbit', label: 'Перспектива' },
  { id: 'front', label: 'Спереди' },
  { id: 'top', label: 'Сверху' },
  { id: 'side', label: 'Сбоку' },
] as const;

const ROLES = [
  { key: 'boardId', type: 'arduino-uno', label: 'Arduino Uno' },
  { key: 'leftMotorId', type: 'gearmotor', label: 'Левый мотор' },
  { key: 'rightMotorId', type: 'gearmotor', label: 'Правый мотор' },
  { key: 'distanceSensorId', type: 'ultrasonic-hc-sr04', label: 'Датчик HC-SR04' },
] as const;
const DIMENSIONS = [
  { key: 'bodyLengthMeters', label: 'Длина корпуса', min: 0.05, max: 0.5 },
  { key: 'bodyWidthMeters', label: 'Ширина корпуса', min: 0.05, max: 0.5 },
  { key: 'wheelRadiusMeters', label: 'Радиус колеса', min: 0.01, max: 0.1 },
  { key: 'wheelWidthMeters', label: 'Ширина колеса', min: 0.005, max: 0.1 },
  { key: 'wheelTrackMeters', label: 'Колея', min: 0.05, max: 0.5 },
] as const;

interface RobotAssemblyPanelProps {
  allowExport?: boolean;
  project: RoboticsProject;
  studioAssembly?: StudioAssemblyDocument | undefined;
  picker?: React.ReactNode;
  onMaximize?: (() => void) | undefined;
  onFold?: (() => void) | undefined;
  maximized?: boolean;
  onServoPreview?: ((angle?: number) => void) | undefined;
  onPush?: (() => void) | undefined;
  active?: boolean;
  observation?: boolean;
  studioInspector?: boolean;
  toolbarHost?: HTMLElement | null;
  viewportRef?: (element: HTMLDivElement | null) => void;
  liveState?: ReturnType<typeof createRoboticsWorldState> | undefined;
  liveDistance?: ReturnType<typeof measureRoboticsDistance> | undefined;
  running: boolean;
  onCommit: (world: RoboticsWorldDocument) => boolean;
  onStudioAssemblyChange: (value: StudioAssemblyDocument) => boolean;
  onOpenElectronics: () => void;
}

type InstrumentProps = {
  inline?: boolean;
  assembly: StudioAssemblyDocument | undefined;
  state: ReturnType<typeof createRoboticsWorldState>;
  distance: ReturnType<typeof measureRoboticsDistance>;
  world: RoboticsWorldDocument;
};
function motorValue(x: number, digits = 0) {
  return x.toFixed(digits).replace('.', ',');
}
export function StudioInstruments({
  assembly,
  state,
  distance,
  world,
  inline = false,
}: InstrumentProps) {
  const field = world.field;
  const [expanded, setExpanded] = useState(false);
  const popup = useRef<HTMLDialogElement>(null);
  const id = assembly?.selected ?? 'user';
  const arm =
    id !== 'round' && id !== 'user' && id !== 'ev3'
      ? studioArmConfig(id, assembly?.arms[id])
      : undefined;
  const rover = id === 'round' || id === 'user' ? assembly?.rovers?.[id] : undefined;
  const [preferences, setPreferences] = useState<Record<string, string>>(() => {
    try {
      const raw = JSON.parse(localStorage.getItem('asa-lab:studio:instruments') ?? '{}');
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
    } catch {
      /* Storage is optional. */
    }
    return {};
  });
  useEffect(() => {
    function sync(event: Event) {
      const { model, key } = (event as CustomEvent<{ model: string; key: string }>).detail;
      setPreferences((last) => ({ ...last, [model]: key }));
    }
    window.addEventListener('asa-studio-pin', sync);
    return () => window.removeEventListener('asa-studio-pin', sync);
  }, []);
  const preference = preferences[id] ?? 'auto';
  const near =
    arm?.sensors.distance && (inline || expanded || preference === 'range')
      ? readArmSensor(world, state, arm, 'distance')
      : null;
  const tint =
    arm?.sensors.color && (inline || expanded || preference === 'rgb')
      ? readArmSensor(world, state, arm, 'color')
      : null;
  const hasRange = !arm && rover?.parts?.sensor !== null;
  const range =
    distance.status === 'ok' ? motorValue(distance.distanceMeters * 100, 1) + ' см' : '—';
  const showLift = liftAvailable(assembly);
  const lift = showLift ? state.drive?.lift : undefined;
  const liftLoad = Number(((lift?.loadKg ?? 0) * 1000).toFixed(1)).toLocaleString('ru') + ' г';
  const rackReadings: [string, string, string][] =
    rover?.liftKit === 'gripper'
      ? [
          [
            'lift-travel',
            'Ход захвата',
            motorValue(liftTravel(lift?.degrees ?? 105) * 1000, 1) + ' мм',
          ],
          ['lift-gap', 'Зазор губок', motorValue((lift?.gapMeters ?? openGap) * 1000, 1) + ' мм'],
        ]
      : [];
  const grip = state.grasp;
  const pairs = state.drive?.axles ?? [state.drive];
  const labels = arm ? manipulatorJointLabels(arm.kind) : [];
  const rear = rearLineCount(world, assembly);
  const surfaces = useMemo(
    () =>
      !assembly
        ? []
        : (id === 'ev3' ? [1, 0] : [0, 1, 2, 3, 4]).flatMap(
            (index) =>
              lineInstrument(assembly, state.pose, field, index, state.chassis, rear) ?? [],
          ),
    [assembly, state.pose, field, id, state.chassis, rear],
  );
  const options: [string, string, string][] = [];
  const auxiliary = rangeSockets(world, assembly).map((mount) => {
    const sample = socketReading(world, mount, state);
    const reading = !mount.enabled
      ? 'Отключён'
      : sample.status === 'ok'
        ? motorValue(sample.distanceMeters * 100, 1) + ' см'
        : 'Нет эха';
    return { port: mount.port, enabled: mount.enabled, reading };
  });
  if (arm) {
    if (arm.sensors.distance)
      options.push([
        'range',
        'Расстояние от кисти',
        near && near.cm !== 999 ? motorValue(near.cm, 1) + ' см' : 'Нет эха',
      ]);
    if (arm.sensors.color)
      options.push([
        'rgb',
        'Цвет под кистью',
        tint && tint.cm !== 999 ? 'RGB ' + tint.rgb.join(' · ') : 'Вне поля',
      ]);
    options.push(['grip', 'Раскрытие захвата', motorValue(arm.gripper * 100) + '%']);
    arm.angles.forEach((v, i) =>
      options.push([
        'J' + (i + 1),
        'J' + (i + 1) + ' · ' + labels[i],
        motorValue(state.joints?.[i]?.degrees ?? v, 1) + '°',
      ]),
    );
  } else {
    if (hasRange) options.push(['range', 'Расстояние', range]);
    for (const { port, reading } of auxiliary) {
      options.push(['range' + port, 'Д' + port + ' · расстояние', reading]);
    }
    for (const surface of surfaces)
      options.push([
        surface.port,
        surface.port + ' · отражение',
        surface.color ? surface.level + ' / 1023' : 'Вне поля',
      ]);
    if (rover?.parts?.motorLeft !== null && rover?.parts?.wheelLeft !== null)
      options.push([
        'left',
        'Левое колесо',
        motorValue(state.drive?.left.rpm ?? state.leftRpm) + ' об/мин',
      ]);
    if (rover?.parts?.motorRight !== null && rover?.parts?.wheelRight !== null)
      options.push([
        'right',
        'Правое колесо',
        motorValue(state.drive?.right.rpm ?? state.rightRpm) + ' об/мин',
      ]);
    if (showLift)
      options.push(
        ...(id === 'ev3'
          ? [
              ['fork', 'A · Вилка', motorValue(lift?.degrees ?? 105, 1) + '°'] as [
                string,
                string,
                string,
              ],
            ]
          : rackReadings),
        ['lift-load', 'Груз', liftLoad],
        ['lift-blocked', 'Перегрузка', lift?.blocked ? 'Да' : 'Нет'],
      );
  }
  if (inline)
    return (
      <dl className="studio-float-readings">
        {options.map(([key, label, value]) => (
          <div key={key}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    );
  const fallback = !hasRange && auxiliary.find((mount) => mount.enabled);
  const pinned = options.find(([key]) => key === preference);
  const upsideDown =
    state.chassis && 2 * (state.chassis.rotation[0] ** 2 + state.chassis.rotation[1] ** 2) > 1;
  const status = upsideDown
    ? 'Робот опрокинулся'
    : lift?.blocked ||
        grip?.overload ||
        state.joints?.some((j) => j.blocked) ||
        state.drive?.left.stalled ||
        state.drive?.right.stalled ||
        state.drive?.left.derated ||
        state.drive?.right.derated
      ? 'Перегрузка'
      : lift?.carried
        ? pinned?.[0] === 'lift-load'
          ? ''
          : liftLoad
        : grip?.id
          ? motorValue(grip.massKg * 1000) + ' г'
          : state.drive?.left.lateralSliding || state.drive?.right.lateralSliding
            ? 'Боковое скольжение'
            : state.drive?.left.slipping || state.drive?.right.slipping
              ? 'Пробуксовка'
              : '';
  return (
    <>
      <button
        className="studio-instruments"
        type="button"
        aria-label="Все показания датчиков"
        aria-haspopup="dialog"
        title="Все показания датчиков и нагрузка"
        onClick={() => {
          setExpanded(true);
          popup.current?.showModal();
        }}
      >
        <StudioIcon name="gauge" width={16} height={16} />
        {pinned ? (
          <span title={pinned[1]} className="studio-pinned-reading">
            {pinned[1].split(' · ')[0]} {pinned[2]}
          </span>
        ) : (
          <>
            {hasRange ? (
              <span>{range}</span>
            ) : (
              fallback && (
                <span>
                  Д{fallback.port} · {fallback.reading}
                </span>
              )
            )}
            {surfaces.map(({ port, color, mark, level }) => (
              <span key={port} data-mark={mark} title={port + ' · отражение ' + level + ' / 1023'}>
                {port} <i style={{ backgroundColor: color }} />
              </span>
            ))}
            {arm && !status && <span>Захват {motorValue(arm.gripper * 100)}%</span>}
          </>
        )}
        {status && <strong>{status}</strong>}
      </button>
      <dialog
        ref={popup}
        className="studio-instrument-dialog"
        onClose={() => setExpanded(false)}
        aria-label="Датчики и приводы"
        onClick={(event) => {
          if (event.target === event.currentTarget) popup.current?.close();
        }}
      >
        <article>
          <header>
            <b>Датчики и приводы</b>
            <button
              type="button"
              aria-label="Закрыть показания"
              onClick={() => popup.current?.close()}
            >
              ×
            </button>
          </header>
          <small>Механические величины рассчитаны по модели.</small>
          <label className="studio-pin-setting">
            Закрепить в окне наблюдения
            <select
              aria-label="Закрепить показание"
              value={pinned?.[0] ?? 'auto'}
              onChange={(e) => {
                const next = { ...preferences, [id]: e.target.value };
                window.dispatchEvent(
                  new CustomEvent('asa-studio-pin', { detail: { model: id, key: e.target.value } }),
                );
                try {
                  localStorage.setItem('asa-lab:studio:instruments', JSON.stringify(next));
                } catch {
                  /* Keep current session. */
                }
              }}
            >
              <option value="auto">Автоматически</option>
              {options.map(([key, name]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          {arm && (
            <>
              <p>
                Дальномер на кисти
                <b>
                  {!arm.sensors.distance
                    ? 'Отключён'
                    : near && near.cm !== 999
                      ? motorValue(near.cm, 1) + ' см'
                      : 'Нет эха'}
                </b>
              </p>
              <p>
                Датчик цвета
                <b>
                  {!arm.sensors.color ? (
                    'Отключён'
                  ) : tint && tint.cm !== 999 ? (
                    <>
                      <i style={{ backgroundColor: tint.color }} /> RGB {tint.rgb.join(' · ')}
                    </>
                  ) : (
                    'Вне поля'
                  )}
                </b>
              </p>
            </>
          )}
          {!arm && !hasRange && (
            <p>
              {auxiliary.length ? 'Д1 · основной' : 'Дальномер'}
              <b>Не установлен</b>
            </p>
          )}
          {hasRange && (
            <p>
              Дальномер <b>{range}</b>
            </p>
          )}
          {auxiliary.map(({ port, reading }) => (
            <p key={port}>
              Д{port} · расстояние<b>{reading}</b>
            </p>
          ))}
          {surfaces.map(({ port, color, mark, level }) => (
            <p key={port}>
              {port} · {level} / 1023
              <b>
                {color ? (
                  <>
                    <i style={{ backgroundColor: color }} />
                    {mark ? 'Метка' : 'Пол'} · {color}
                  </>
                ) : (
                  'Вне поля'
                )}
              </b>
            </p>
          ))}
          {arm ? (
            <>
              {arm.angles.map((v, i) => {
                const sample = state.joints?.[i];
                return (
                  <section key={i}>
                    <p>
                      J{i + 1} · {labels[i]}
                      <b>{motorValue(sample?.degrees ?? v, 1)}°</b>
                    </p>
                    {sample && (
                      <>
                        <p>
                          Цель · скорость
                          <b>
                            {motorValue(sample.target, 1)}° · {motorValue(sample.rate, 1)} °/с
                          </b>
                        </p>
                        <p>
                          Момент на валу<b>{motorValue(sample.torqueNm * 1000, 1)} мН·м</b>
                        </p>
                        <p>
                          Мощность<b>{motorValue(sample.powerW, 2)} Вт</b>
                        </p>
                        {sample.derated && <strong>Ограничение при нагреве</strong>}
                        {sample.limited && (
                          <strong>{sample.blocked ? 'Перегрузка' : 'Предел привода'}</strong>
                        )}
                      </>
                    )}
                  </section>
                );
              })}
              {grip?.massKg ? (
                <>
                  <p>
                    Захват<b>{grip.overload ? 'Перегрузка' : grip.id ? 'Удержание' : 'Касание'}</b>
                  </p>
                  <p>
                    Груз<b>{motorValue(grip.massKg * 1000)} г</b>
                  </p>
                  <p>
                    Нагрузка<b>{motorValue(grip.requiredN, 2)} Н</b>
                  </p>
                  <p>
                    Предел удержания<b>{motorValue(grip.forceN, 2)} Н</b>
                  </p>
                  {grip.clampN !== undefined && (
                    <p>
                      Усилие одной губки<b>{motorValue(grip.clampN, 2)} Н</b>
                    </p>
                  )}
                  {grip.compressionMeters !== undefined && (
                    <p>
                      Сжатие в захвате<b>{motorValue(grip.compressionMeters * 1000, 2)} мм</b>
                    </p>
                  )}
                </>
              ) : (
                <p>
                  Инструмент<b>Без нагрузки</b>
                </p>
              )}
            </>
          ) : (
            <>
              {pairs.flatMap((pair, axle) =>
                (['left', 'right'] as const).map((side) => {
                  const left = side === 'left';
                  const m = pair?.[side];
                  if ((left ? rover?.parts?.motorLeft : rover?.parts?.motorRight) === null)
                    return null;
                  return (
                    <section key={axle + side}>
                      <p>
                        {pairs.length > 1 ? 'Ось ' + (axle + 1) + ' · ' : ''}
                        {left ? 'Левый' : 'Правый'} двигатель
                        <b>
                          {motorValue(m?.rpm ?? (left ? state.leftRpm : state.rightRpm), 1)} об/мин
                        </b>
                      </p>
                      {m && (
                        <>
                          <p>
                            Угол поворота<b>{motorValue(m.turns * 360)}°</b>
                          </p>
                          <p>
                            Момент на валу<b>{motorValue(m.torqueNm * 1000, 1)} мН·м</b>
                          </p>
                          <p>
                            Мощность на валу<b>{motorValue(m.powerW, 3)} Вт</b>
                          </p>
                          {m.compressionMeters !== undefined && (
                            <p title="Максимальное сжатие шины на этой стороне">
                              Сжатие шины<b>{motorValue(m.compressionMeters * 1000, 2)} мм</b>
                            </p>
                          )}
                          {m.lateralForceN !== undefined && (
                            <p>
                              {m.lateralSliding ? 'Боковое скольжение' : 'Боковая сила'}
                              <b>{motorValue(m.lateralForceN, 2)} Н</b>
                            </p>
                          )}
                          {m.contact !== undefined && (
                            <>
                              <p>
                                Нагрузка на колесо
                                <b>
                                  {m.contact ? motorValue(m.loadN ?? 0, 2) + ' Н' : 'Нет опоры'}
                                </b>
                              </p>
                              <p>
                                Тяга / предел
                                <b>
                                  {motorValue(m.forceN ?? 0, 2)} / {motorValue(m.tractionN ?? 0, 2)}{' '}
                                  Н
                                </b>
                              </p>
                            </>
                          )}
                          <p>
                            Работа на валу<b>{motorValue(m.workJ, 3)} Дж</b>
                          </p>
                          <p>
                            Нагрузка мотора<b>{motorValue(m.utilization * 100, 1)}%</b>
                          </p>
                          {m.brakingJ !== undefined && (
                            <p>
                              Торможение<b>{motorValue(m.brakingJ, 3)} Дж</b>
                            </p>
                          )}
                          {m.gearLossJ !== undefined && (
                            <p>
                              Потери в редукторе<b>{motorValue(m.gearLossJ, 3)} Дж</b>
                            </p>
                          )}
                          {m.rollingLossJ !== undefined && (
                            <p title="Энергия, затраченная на качение по покрытию поля">
                              Потери при качении<b>{motorValue(m.rollingLossJ, 3)} Дж</b>
                            </p>
                          )}
                          {m.slipLossJ !== undefined && (
                            <p>
                              Потери при скольжении<b>{motorValue(m.slipLossJ, 3)} Дж</b>
                            </p>
                          )}
                          {m.heatRatio !== undefined && (
                            <p title="100% соответствует порогу ограничения момента">
                              Нагрев до порога<b>{motorValue(m.heatRatio * 100, 1)}%</b>
                            </p>
                          )}
                          {m.stalled && <strong>Вал заблокирован</strong>}
                          {m.derated && <strong>Ограничение при нагреве</strong>}
                          {m.slipping && <strong>Пробуксовка</strong>}
                        </>
                      )}
                    </section>
                  );
                }),
              )}
              {showLift && (
                <section>
                  {id === 'ev3' && (
                    <p>
                      A · Подъёмник
                      <b>{motorValue(lift?.degrees ?? 105)}°</b>
                    </p>
                  )}
                  {rackReadings.map(([key, label, reading]) => (
                    <p key={key}>
                      {label}
                      <b>{reading}</b>
                    </p>
                  ))}
                  {lift && (
                    <p>
                      Момент удержания<b>{motorValue(lift.torqueNm * 1000, 1)} мН·м</b>
                    </p>
                  )}
                  <p>
                    {lift?.blocked
                      ? 'Перегрузка'
                      : id === 'ev3'
                        ? 'Груз на вилке'
                        : 'Груз в захвате'}
                    <b>{liftLoad}</b>
                  </p>
                </section>
              )}
              {!state.drive && (
                <small>Момент и мощность доступны при запуске с динамикой поля.</small>
              )}
            </>
          )}
        </article>
      </dialog>
    </>
  );
}
function RobotReadings({
  assembly,
  state,
  distance,
  field,
}: {
  assembly: StudioAssemblyDocument | undefined;
  state: ReturnType<typeof createRoboticsWorldState>;
  distance: ReturnType<typeof measureRoboticsDistance>;
  field: RoboticsWorldDocument['field'];
}) {
  const model = assembly?.selected;
  const surface = useMemo(
    () => (model === 'ev3' ? sampleEv3Floor(field, ev3SensorPoint(state.pose)) : null),
    [model, field, state.pose],
  );
  if (model && model !== 'user' && model !== 'round' && model !== 'ev3') {
    const angles = assembly?.arms[model]?.angles;
    return (
      <div className="studio-readout-values">
        {angles ? (
          angles.map((angle, index) => (
            <output key={index} aria-label={'Угол J' + (index + 1)} aria-live="off">
              J{index + 1} {Math.round(angle)}°
            </output>
          ))
        ) : (
          <span>{model === 'arm-parallel' ? '4 оси' : '5 осей'}</span>
        )}
      </div>
    );
  }
  const parts = model && model !== 'ev3' ? assembly?.rovers?.[model]?.parts : undefined;
  const left = parts?.motorLeft !== null && parts?.wheelLeft !== null;
  const right = parts?.motorRight !== null && parts?.wheelRight !== null;
  const sonar = parts?.sensor !== null;
  const color = surface && surface.kind !== 'outside' ? surface.color : undefined;
  return (
    <div className="studio-readout-values">
      {left && (
        <output aria-label="Обороты левого колеса" aria-live="off" title="Левое колесо, об/мин">
          Л {Math.round(state.drive?.left.rpm ?? state.leftRpm)}
          <span> об/мин</span>
        </output>
      )}
      {right && (
        <output aria-label="Обороты правого колеса" aria-live="off" title="Правое колесо, об/мин">
          П {Math.round(state.drive?.right.rpm ?? state.rightRpm)}
          <span> об/мин</span>
        </output>
      )}
      {sonar && (
        <output
          aria-label="Дистанция по дальномеру"
          aria-live="off"
          title={distance.status === 'ok' ? 'Расстояние до препятствия' : distance.message}
        >
          Д{' '}
          {distance.status === 'ok'
            ? String(Math.round(distance.distanceMeters * 1000) / 10).replace('.', ',') + ' см'
            : '—'}
        </output>
      )}
      {surface && (
        <output
          aria-label="Датчик S3"
          aria-live="off"
          data-surface={surface.kind}
          title={color ? 'Цвет под S3 · ' + color : 'Датчик S3 вне поля'}
        >
          S3 {color && <i aria-hidden="true" style={{ backgroundColor: color }} />}
          {surface.kind === 'mark' ? 'метка' : surface.kind === 'floor' ? 'пол' : 'вне поля'}
        </output>
      )}
      {!left && !right && !sonar && <span>Нет показаний</span>}
    </div>
  );
}

export function RobotAssemblyPanel({
  studioInspector = false,
  toolbarHost = null,
  ...props
}: RobotAssemblyPanelProps) {
  const showInspector = studioInspector;
  const [visited, setVisited] = useState(showInspector);
  const warm =
    !!props.studioAssembly &&
    (!props.studioAssembly.selected || ['user', 'round'].includes(props.studioAssembly.selected));
  useEffect(() => {
    if (!warm || visited || showInspector) return;
    const token = window.setTimeout(() => {
      void loadInspector()
        .then(() => import('./studio-rover'))
        .then((m) => m.warmRoverGeometry())
        .catch(() => {
          /* Opening the editor retries a failed preload. */
        });
    }, 1000);
    return () => window.clearTimeout(token);
  }, [warm, visited, showInspector]);

  useEffect(() => {
    if (showInspector) setVisited(true);
  }, [showInspector]);
  return (
    <>
      {(showInspector || visited) && (
        <Suspense
          fallback={
            <span className="studio-assembly-progress" role="status">
              Открываем конструктор…
            </span>
          }
        >
          <StudioAssemblyInspector
            allowExport={props.allowExport ?? false}
            active={Boolean(showInspector && props.active)}
            toolbarHost={toolbarHost}
            value={props.studioAssembly ?? props.project.studioAssembly}
            world={props.project.world}
            liveState={props.liveState}
            running={props.running}
            onCommit={props.onStudioAssemblyChange}
            onWorld={props.onCommit}
          />
        </Suspense>
      )}
      {/* Keep the observation renderer alive while the construction editor owns this panel. */}
      <LabRobotAssemblyPanel {...props} active={Boolean(props.active && !showInspector)} />
    </>
  );
}

function LabRobotAssemblyPanel({
  project,
  studioAssembly = project.studioAssembly,
  viewportRef,
  active = false,
  observation = false,
  liveState,
  liveDistance,
  running,
  onCommit,
  onStudioAssemblyChange,
  onPush,
  onServoPreview,
  picker,
  onMaximize,
  onFold,
  maximized,
  onOpenElectronics,
}: RobotAssemblyPanelProps) {
  const world = project.world;
  const custom = studioAssembly && currentCopy(studioAssembly);
  const canCopy = (studioAssembly?.garage?.entries.length ?? 0) < 32;
  const rackDimensions =
    studioAssembly &&
    (studioAssembly.selected === 'user' || studioAssembly.selected === 'round') &&
    studioAssembly.rovers?.[studioAssembly.selected]?.liftKit
      ? studioRobotGeometry(studioAssembly)
      : undefined;
  const [visited, setVisited] = useState(active);
  const [view, setView] = useState<FieldView>('orbit');
  const [ready, setReady] = useState(false);
  const [zoom, setZoom] = useState(1);
  const commands = useRef<FieldViewportControls | null>(null);
  const register = useCallback((value: FieldViewportControls | null) => {
    commands.current = value;
  }, []);
  useEffect(() => {
    if (active) setVisited(true);
  }, [active]);
  const [error, setError] = useState<string | null>(null);
  const bindingError = useMemo(
    () => (observation ? null : validateRoboticsBindings(project)),
    [observation, project],
  );
  function commit(next: RoboticsWorldDocument) {
    if (running || observation) return false;
    const parsed = parseRoboticsWorldDocument(next);
    if (!parsed.ok) {
      setError(parsed.message);
      return false;
    }
    if (!onCommit(parsed.world)) {
      setError(
        'Назначение не принято. Выберите HC-SR04 или PING))) и проверьте положение датчика.',
      );
      return false;
    }
    setError(null);
    return true;
  }
  const state = useMemo(() => liveState ?? createRoboticsWorldState(world), [liveState, world]);
  const distance = useMemo(
    () =>
      liveDistance ??
      measureRoboticsDistance(
        world,
        state.pose,
        state.balls,
        state.bodies,
        rangeMount(studioAssembly, fittedDrive(studioAssembly, world.robot)),
        state.chassis,
        true,
      ),
    [liveDistance, world, state.pose, state.balls, state.bodies, studioAssembly, state.chassis],
  );
  const preset = roboticsPresetVariant(project.circuit, world.bindings.distanceSensorId);
  const labelOf = (component: SchematicDocument['components'][number]) =>
    component.name ? `${component.name} · ${component.id}` : component.id;
  return (
    <>
      <div
        className="robotics-panel-toolbar robotics-robot-toolbar"
        hidden={observation || !active}
      >
        <div className="robotics-robot-toolbar-tools">
          <h2>Робот</h2>
          <button type="button" className="robotics-button" onClick={onOpenElectronics}>
            Добавить компонент
          </button>
        </div>
      </div>
      {running && !observation ? (
        <p className="robotics-edit-hint">
          Остановите моделирование, чтобы изменить конструкцию или назначение компонентов.
        </p>
      ) : null}
      <div className="robotics-assembly-editor" data-observation={observation} hidden={!active}>
        <div className="robotics-assembly-view">
          <div
            className="robotics-assembly-camera"
            role="group"
            aria-label="Камера конструкции робота"
          >
            {observation ? (
              <div className="studio-robot-readout" data-picker={!!picker}>
                {picker}
                <div className="studio-readout-view">
                  <FieldPanelIcon name="robot" />
                  <select
                    aria-label="Ракурс модели робота"
                    title={
                      'Ракурс модели робота · ' + VIEWS.find((item) => item.id === view)?.label
                    }
                    value={view}
                    onChange={(event) => setView(event.target.value as FieldView)}
                  >
                    {VIEWS.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.id === 'orbit' ? 'Модель' : item.label}
                      </option>
                    ))}
                  </select>
                </div>
                {active && (
                  <RobotReadings
                    assembly={studioAssembly}
                    state={state}
                    distance={distance}
                    field={world.field}
                  />
                )}
                {active && studioAssembly && (
                  <StudioInstruments
                    assembly={studioAssembly}
                    state={state}
                    distance={distance}
                    world={world}
                  />
                )}
                <button
                  type="button"
                  aria-label="Показать конструкцию целиком"
                  title="Показать конструкцию целиком"
                  disabled={!ready}
                  onClick={() => commands.current?.fit()}
                >
                  <StudioIcon name="fit" width={15} height={15} />
                </button>
                {onMaximize && (
                  <button
                    type="button"
                    title="Сделать главным"
                    aria-label="Сделать главным · Робот"
                    onClick={onMaximize}
                  >
                    <StudioIcon name="expand" width={15} height={15} />
                  </button>
                )}
                {onFold && (
                  <button
                    type="button"
                    title={maximized ? 'Восстановить оба окна' : 'Свернуть окно'}
                    aria-label={
                      maximized ? 'Восстановить оба окна · Робот' : 'Свернуть окно · Робот'
                    }
                    onClick={onFold}
                  >
                    {maximized ? '⊞' : '−'}
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="robotics-field-view-switch">
                  {VIEWS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={view === item.id}
                      onClick={() => setView(item.id)}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
                <div className="robotics-assembly-zoom">
                  <button
                    type="button"
                    aria-label="Отдалить конструкцию"
                    disabled={!ready}
                    onClick={() => commands.current?.zoom(1 / 1.25)}
                  >
                    −
                  </button>
                  <output aria-label="Масштаб конструкции">{Math.round(zoom * 100)}%</output>
                  <button
                    type="button"
                    aria-label="Приблизить конструкцию"
                    disabled={!ready}
                    onClick={() => commands.current?.zoom(1.25)}
                  >
                    +
                  </button>
                  <button
                    type="button"
                    aria-label="Показать конструкцию целиком"
                    disabled={!ready}
                    onClick={() => commands.current?.fit()}
                  >
                    Всё
                  </button>
                </div>
              </>
            )}
          </div>
          <div
            className="robotics-assembly-viewport"
            ref={viewportRef}
            data-testid="robotics-assembly-viewport"
            data-active={active}
            data-renderer={ready ? 'webgl' : studioAssembly ? 'pending' : 'svg'}
            data-view={view}
          >
            {visited ? (
              <Suspense fallback={null}>
                <RobotFieldSpatialView
                  world={world}
                  studioAssembly={studioAssembly}
                  state={state}
                  distance={distance}
                  subject="robot"
                  view={view}
                  active={active}
                  showGrid={false}
                  onReady={setReady}
                  onControls={register}
                  onZoom={setZoom}
                />
              </Suspense>
            ) : null}
            {active && observation && studioAssembly && (
              <StudioServo
                onPreview={onServoPreview}
                key={studioAssembly.selected}
                assembly={studioAssembly}
                running={running}
                onPush={onPush}
                onCommit={onStudioAssemblyChange}
              />
            )}
            {!studioAssembly && (
              <div className="robotics-assembly-fallback" hidden={ready}>
                <RobotField
                  world={world}
                  studioAssembly={studioAssembly}
                  state={state}
                  distance={distance}
                  showGrid={false}
                  view="robot"
                  testIdPrefix="robotics-assembly"
                />
                <span className="robotics-assembly-caption" role="status">
                  Вид сверху · SVG
                </span>
              </div>
            )}
          </div>
        </div>
        <div className="robotics-assembly-settings" hidden={observation || !active}>
          {!observation && studioAssembly && (
            <section className="robotics-settings-group studio-arduino-chassis">
              <h3>Шасси Arduino</h3>
              <div role="group" aria-label="Стандартное шасси">
                {(['user', 'round'] as const).map((model) => (
                  <button
                    type="button"
                    className="robotics-button"
                    key={model}
                    aria-pressed={!currentCopy(studioAssembly) && studioAssembly.selected === model}
                    disabled={running}
                    onClick={() => {
                      if (!currentCopy(studioAssembly) && studioAssembly.selected === model) return;
                      onStudioAssemblyChange({
                        ...standardAssembly(studioAssembly),
                        selected: model,
                      });
                    }}
                  >
                    {model === 'user' ? 'TT' : 'N20'}
                  </button>
                ))}
              </div>
              {(studioAssembly.selected === 'user' || studioAssembly.selected === 'round') && (
                <button
                  type="button"
                  className="robotics-button studio-copy-arduino"
                  disabled={running || !canCopy}
                  onClick={() => {
                    const model = studioAssembly.selected;
                    if (model === 'user' || model === 'round')
                      onStudioAssemblyChange(
                        createCopy(studioAssembly, customName(studioAssembly), model, false),
                      );
                  }}
                >
                  {canCopy ? 'Создать свою сборку' : 'Сохранено 32 сборки'}
                </button>
              )}
              {!!studioAssembly.garage?.entries.length && (
                <label className="robotics-select-field">
                  Мои сборки
                  <select
                    disabled={running}
                    value={currentCopy(studioAssembly)?.id ?? ''}
                    onChange={(event) =>
                      onStudioAssemblyChange(openCopy(studioAssembly, event.target.value))
                    }
                  >
                    <option disabled value="">
                      Выберите сборку
                    </option>
                    {studioAssembly.garage.entries
                      .filter((item) => item.model === 'user' || item.model === 'round')
                      .map((entry) => (
                        <option key={entry.id} value={entry.id}>
                          {entry.name} · {entry.model === 'user' ? 'TT' : 'N20'}
                        </option>
                      ))}
                  </select>
                </label>
              )}
              {custom &&
                (['sensor', 'battery'] as const).map((slot) => {
                  const round = custom.model === 'round';
                  const choices =
                    slot === 'sensor'
                      ? [
                          ['sensor-hcsr04', 'HC-SR04'],
                          ['sensor-ping3', 'PING)))'],
                        ]
                      : round
                        ? [
                            ['battery-2x18650-longmount', '2 × 18650'],
                            ['battery-holder-9v-open', 'Крона 9 В'],
                          ]
                        : [
                            ['battery-2x18650', '2 × 18650'],
                            ...[3, 4, 6, 8].map((n) => ['battery-' + n + 'aa', n + ' × AA']),
                          ];
                  const installed = custom.settings.parts?.[slot];
                  return (
                    <label className="robotics-select-field" key={slot}>
                      {slot === 'sensor' ? 'Дальномер сборки' : 'Питание сборки'}
                      <select
                        disabled={running}
                        value={installed === null ? '' : (installed ?? choices[0]![0])}
                        onChange={(event) =>
                          onStudioAssemblyChange(
                            updateRover(studioAssembly, custom.model, {
                              ...custom.settings,
                              parts: { ...custom.settings.parts, [slot]: event.target.value },
                            }),
                          )
                        }
                      >
                        {installed === null && (
                          <option disabled value="">
                            Не установлен
                          </option>
                        )}
                        {choices.map(([id, label]) => (
                          <option key={id} value={id}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>
                  );
                })}
              <p className="robotics-help">
                {custom
                  ? 'Стандартная схема обновляется вместе со сборкой. Если меняли схему вручную, проверьте подключения в разделе «Электроника».'
                  : 'Создайте копию, чтобы изменить дальномер и питание. Подключения настраиваются в разделе «Электроника».'}
              </p>
            </section>
          )}
          {error || bindingError ? (
            <p role="alert" className="robotics-field-error robotics-scene-error">
              {error ?? bindingError}
            </p>
          ) : null}
          <section className="robotics-settings-group">
            <h3>Компоненты робота</h3>
            <p className="robotics-help">
              Выберите конкретные детали схемы. Добавленная деталь назначается только здесь.
            </p>
            {ROLES.map((role) => {
              const candidates = project.circuit.components.filter(
                (component) =>
                  component.componentTypeId === role.type ||
                  (role.key === 'distanceSensorId' &&
                    component.componentTypeId === 'ultrasonic-sensor'),
              );
              const selected = candidates.find(
                (component) => component.id === world.bindings[role.key],
              );
              const label =
                role.key === 'distanceSensorId' &&
                candidates.some((c) => c.componentTypeId === 'ultrasonic-sensor')
                  ? 'Дальномер HC-SR04 или PING)))'
                  : role.label;
              return (
                <label className="robotics-select-field" key={role.key}>
                  {label}
                  <select
                    aria-label={label}
                    aria-invalid={!selected}
                    disabled={running}
                    value={world.bindings[role.key]}
                    onChange={(event) =>
                      commit({
                        ...world,
                        bindings: { ...world.bindings, [role.key]: event.target.value },
                      })
                    }
                  >
                    {!selected ? (
                      <option value={world.bindings[role.key]}>
                        Не найден: {world.bindings[role.key]}
                      </option>
                    ) : null}
                    {candidates.map((component) => (
                      <option key={component.id} value={component.id}>
                        {labelOf(component)}
                      </option>
                    ))}
                  </select>
                </label>
              );
            })}
            <button
              type="button"
              className="robotics-button"
              disabled={running}
              onClick={() =>
                commit({
                  ...world,
                  bindings: {
                    ...world.bindings,
                    leftMotorId: world.bindings.rightMotorId,
                    rightMotorId: world.bindings.leftMotorId,
                  },
                })
              }
            >
              Поменять моторы местами
            </button>
          </section>
          <section className="robotics-settings-group">
            <h3>Шасси и колёса</h3>
            {rackDimensions && (
              <small>
                Для складского захвата нужны штатные размеры. Чтобы изменить их, снимите захват в
                сборке.
              </small>
            )}
            {rackDimensions &&
              DIMENSIONS.some(
                (d) => Math.abs(world.robot[d.key] - rackDimensions[d.key]) > 1e-6,
              ) && (
                <button
                  type="button"
                  disabled={running}
                  onClick={() => {
                    const robot = { ...world.robot };
                    for (const { key } of DIMENSIONS) robot[key] = rackDimensions[key];
                    commit({ ...world, robot });
                  }}
                >
                  Восстановить размеры под захват
                </button>
              )}
            <div className="robotics-form-grid">
              {DIMENSIONS.map((dimension) => (
                <RoboticsNumberField
                  key={dimension.key}
                  label={dimension.label}
                  value={world.robot[dimension.key] * 1000}
                  min={dimension.min * 1000}
                  max={dimension.max * 1000}
                  step={1}
                  unit="мм"
                  disabled={running || !!rackDimensions}
                  onCommit={(value) =>
                    commit({ ...world, robot: { ...world.robot, [dimension.key]: value / 1000 } })
                  }
                />
              ))}
            </div>
          </section>
          <section className="robotics-settings-group">
            <h3>
              Крепление{' '}
              {project.circuit.components.some(
                (c) =>
                  c.id === world.bindings.distanceSensorId &&
                  c.componentTypeId === 'ultrasonic-sensor',
              )
                ? 'PING)))'
                : 'HC-SR04'}
            </h3>
            <div className="robotics-form-grid">
              <RoboticsNumberField
                label="Датчик: вперёд от центра"
                value={world.robot.sensorForwardMeters * 1000}
                min={-300}
                max={300}
                step={1}
                unit="мм"
                disabled={running}
                onCommit={(value) =>
                  commit({ ...world, robot: { ...world.robot, sensorForwardMeters: value / 1000 } })
                }
              />
              <RoboticsNumberField
                label="Датчик: влево от центра"
                value={world.robot.sensorLateralMeters * 1000}
                min={-300}
                max={300}
                step={1}
                unit="мм"
                disabled={running}
                onCommit={(value) =>
                  commit({ ...world, robot: { ...world.robot, sensorLateralMeters: value / 1000 } })
                }
              />
              <RoboticsNumberField
                label="Направление датчика"
                value={(world.robot.sensorHeadingRadians * 180) / Math.PI}
                min={-180}
                max={180}
                step={1}
                unit="°"
                disabled={running}
                onCommit={(value) =>
                  commit({
                    ...world,
                    robot: { ...world.robot, sensorHeadingRadians: (value * Math.PI) / 180 },
                  })
                }
              />
            </div>
          </section>
          <details className="robotics-settings-group">
            <summary>Выводы учебных примеров</summary>
            <p className="robotics-help">
              D5 управляет левым мотором, D6 — правым. Чтобы отключить привод, подайте LOW на его
              вывод.
            </p>
            {preset !== 'fet' && (
              <p className="robotics-help">
                На L298N направление слева задают D4 и D7, справа — D8 и D12. Для реверса поменяйте
                HIGH и LOW местами в соответствующей паре.
              </p>
            )}
            <p className="robotics-help">
              {preset === 'l298n-ping'
                ? 'У PING))) сигнал и эхо идут через D13. В примере плата меняет режим вывода перед приёмом эха.'
                : 'У HC-SR04 импульс идёт через D13 (Trig), эхо возвращается на D2 (Echo).'}
            </p>
          </details>
          {studioAssembly?.selected !== 'round' && (
            <a href={studioCadCredits} target="_blank" rel="noreferrer">
              Источники 3D-модели TT
            </a>
          )}
        </div>
      </div>
    </>
  );
}
