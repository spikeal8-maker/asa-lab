import { studioAxis, studioCourse, labHeading } from './studio-field-frame';
import { MotorSettings } from './StudioDriveCalibration';
import {
  ROBOTICS_FIELD_SURFACES,
  fieldSurface,
  type CalibratedMotor,
} from '@asa-lab/robotics/world-document';
import { editableDimensions, finishes, fieldMaterialMass } from './studio-field-handles';
import { legacySealedTop } from './studio-field-library';
import { StudioChoice } from './StudioObservation';
import type { FieldGuides } from './field-spatial-scene';
import type { RoboticsDistanceMeasurement } from './world';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { fitFieldImage, makeImageProbe } from './field-files';
import { FieldPanelIcon } from './FieldPanelIcon';
import { RoboticsNumberField } from './RoboticsNumberField';
import { fieldAngles, type FieldAngles } from './RobotObjectInspector';
import {
  bodyRotation,
  rotationAngles,
  ROBOTICS_BODY_LIMITS,
  ROBOTICS_FIELD_LIMITS,
  ROBOTICS_OBJECT_MATERIALS,
  type RoboticsObjectAppearance,
} from '@asa-lab/robotics/world-document';
import {
  itemFamily,
  fieldItemNote,
  fieldMassNote,
  slopeDegrees,
  sampleMass,
} from './studio-field-items';
import { FIELD_CATALOG, type FieldCatalogItem } from './field-object-presets';
import type {
  RoboticsWorldDocument,
  RoboticsFieldDecoration,
  RoboticsBall,
  RoboticsBody,
  RoboticsRectObstacle,
} from '@asa-lab/robotics/world-document';
import { StudioIcon } from './StudioIcon';
import type { RoboticsProject } from './robotics-project';
import type { StudioAssemblyDocument } from '@asa-lab/robotics/document';

/** Send one assembly edit per drag. Rebuilding the CAD model on every input event
 * would discard the currently visible model faster than it could be loaded. */
export function StudioServo({
  assembly,
  running,
  onCommit,
  compact = false,
  onPush,
  onPreview,
}: {
  onPreview?: ((angle?: number) => void) | undefined;
  onPush?: (() => void) | undefined;
  assembly: StudioAssemblyDocument;
  running: boolean;
  onCommit: (value: StudioAssemblyDocument) => boolean;
  compact?: boolean;
}) {
  const saved = assembly.rovers?.user?.servoAngle ?? 0;
  const [angle, setAngle] = useState<number>();
  const original = useRef<number>();
  const cancel = () => {
    original.current = undefined;
    setAngle(undefined);
    onPreview?.();
  };
  const rover = assembly.rovers?.user;
  const part = rover?.parts?.['servo'];
  if (
    assembly.selected !== 'user' ||
    rover?.liftKit ||
    (part !== undefined && part !== 'servo-sg90')
  )
    return null;
  const commit = (next: number) => {
    const prior = original.current ?? saved;
    cancel();
    if (running || next === prior) return;
    onCommit({ ...assembly, rovers: { ...assembly.rovers, user: { ...rover, servoAngle: next } } });
  };
  const symbol = (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      aria-hidden="true"
    >
      <path d="M5 8h14v12H5zM2 11h3m14 0h3M12 8V4M5 4h14" />
      <circle cx="12" cy="4" r="1.4" />
    </svg>
  );
  const control = (
    <div className="studio-preview-servo">
      {symbol}Толкатель
      <input
        type="range"
        min="0"
        max="180"
        step="1"
        value={angle ?? saved}
        aria-label="Угол толкателя"
        disabled={running}
        onChange={(event) => {
          original.current ??= saved;
          setAngle(event.currentTarget.valueAsNumber);
          onPreview?.(event.currentTarget.valueAsNumber);
        }}
        onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
        onPointerUp={(event) => commit(event.currentTarget.valueAsNumber)}
        onKeyUp={(event) => {
          if (original.current !== undefined) commit(event.currentTarget.valueAsNumber);
        }}
        onPointerCancel={cancel}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            cancel();
          }
        }}
        onBlur={(event) => {
          if (angle !== undefined) commit(event.currentTarget.valueAsNumber);
        }}
      />
      <output>{angle ?? saved}°</output>
      {onPush && (
        <button
          type="button"
          aria-label="Толкнуть мяч"
          title="Толкнуть · 110°"
          disabled={running}
          onClick={onPush}
        >
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
            <path fill="currentColor" d="M2 1L11 6 2 11Z" />
          </svg>
        </button>
      )}
    </div>
  );
  return compact ? (
    <details className="studio-mobile-servo">
      <summary aria-label="Проверить толкатель" title="Проверить толкатель">
        {symbol}
      </summary>
      {control}
    </details>
  ) : (
    control
  );
}

export function StudioImageCard({
  image,
  field,
  onEdit,
  onClose,
  onRemove,
  onReplace,
}: {
  image: RoboticsFieldDecoration;
  field: RoboticsWorldDocument['field'];
  onEdit: (image: RoboticsFieldDecoration) => boolean;
  onClose: () => void;
  onRemove: () => void;
  onReplace: () => void;
}) {
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  const { widthMeters: w, heightMeters: h, xMeters: x, yMeters: y } = image;
  const [reading, setReading] = useState(false);
  const current = useRef(image);
  current.current = image;
  const applyProbe = useRef(onEdit);
  applyProbe.current = onEdit;
  useEffect(() => {
    applyProbe.current = onEdit;
    return () => {
      applyProbe.current = () => false;
    };
  }, [onEdit]);
  const sensing = async (enabled: boolean) => {
    if (!enabled || image.imageProbe) return patch({ imageSensing: enabled });
    if (!image.imageData) return false;
    setReading(true);
    try {
      const imageProbe = await makeImageProbe(image.imageData);
      if (current.current.imageData !== image.imageData) return false;
      const ok = applyProbe.current({ ...current.current, imageProbe, imageSensing: true });
      if (!ok) setError('Не удалось сохранить карту датчиков. Проверьте размер поля.');
      return ok;
    } catch {
      setError('Не удалось считать цвета изображения. Замените картинку.');
      return false;
    } finally {
      setReading(false);
    }
  };
  const angle = image.rotationRadians ?? 0;
  const patch = (values: Partial<RoboticsFieldDecoration>) => {
    setError('');
    return onEdit({ ...image, ...values });
  };
  const resized = (widthMeters: number, heightMeters: number) =>
    patch({
      widthMeters,
      heightMeters,
      xMeters: Math.max(0, Math.min(field.widthMeters - widthMeters, x + (w - widthMeters) / 2)),
      yMeters: Math.max(0, Math.min(field.heightMeters - heightMeters, y + (h - heightMeters) / 2)),
    });
  const rotate = (degrees: number) => {
    const raw = (degrees * Math.PI) / 180;
    return patch({ rotationRadians: Math.atan2(Math.sin(raw), Math.cos(raw)) });
  };
  const fit = () => {
    try {
      patch(fitFieldImage(field, image.imageAspect ?? w / h, 1, angle));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <aside
      className="studio-object-card studio-image-card"
      aria-label="Изображение поля"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <header>
        <FieldPanelIcon name="image" />
        <strong title={image.label}>{image.label ?? 'Изображение'}</strong>
        <button
          type="button"
          aria-label="Положение и прозрачность"
          title="Положение и прозрачность"
          aria-expanded={more}
          onClick={() => setMore(!more)}
        >
          <StudioIcon name="measure" />
        </button>
        <button
          type="button"
          aria-label="Удалить изображение"
          title="Удалить изображение"
          onClick={onRemove}
        >
          <FieldPanelIcon name="remove" />
        </button>
        <button type="button" aria-label="Закрыть карточку изображения" onClick={onClose}>
          ×
        </button>
      </header>
      <div className="studio-image-size">
        <RoboticsNumberField
          label="Ширина, м"
          min={0.02}
          max={field.widthMeters}
          value={w}
          onCommit={(value) => resized(value, h)}
        />
        <RoboticsNumberField
          label="Длина, м"
          min={0.02}
          max={field.heightMeters}
          value={h}
          onCommit={(value) => resized(w, value)}
        />
        <RoboticsNumberField
          label="Угол, °"
          min={-360}
          max={360}
          step={1}
          value={(angle * 180) / Math.PI}
          onCommit={rotate}
        />
      </div>
      {more && (
        <div className="studio-image-size">
          <RoboticsNumberField
            label="X, см"
            min={studioAxis(field, 'xMeters', w).min}
            max={studioAxis(field, 'xMeters', w).max}
            value={studioAxis(field, 'xMeters', w).read(x)}
            onCommit={(v) => patch({ xMeters: studioAxis(field, 'xMeters', w).write(v) })}
          />
          <RoboticsNumberField
            label="Y, см"
            min={studioAxis(field, 'yMeters', h).min}
            max={studioAxis(field, 'yMeters', h).max}
            value={studioAxis(field, 'yMeters', h).read(y)}
            onCommit={(v) => patch({ yMeters: studioAxis(field, 'yMeters', h).write(v) })}
          />
          <RoboticsNumberField
            label="Непрозр., %"
            min={0}
            max={100}
            step={1}
            value={(image.imageOpacity ?? 1) * 100}
            onCommit={(v) => patch({ imageOpacity: v / 100 })}
          />
        </div>
      )}
      {more && (
        <label className="studio-image-sensors">
          <input
            type="checkbox"
            checked={image.imageSensing === true}
            disabled={reading}
            onChange={(e) => void sensing(e.currentTarget.checked)}
          />
          {reading ? 'Чтение цветов…' : 'Датчики видят изображение'}
        </label>
      )}
      {error && <p role="alert">{error}</p>}
      <footer>
        <span>Размеры — за углы</span>
        <button type="button" aria-label="Вписать изображение" title="Вписать" onClick={fit}>
          <StudioIcon name="fit" />
        </button>
        <button
          type="button"
          aria-label="Повернуть изображение на 90°"
          title="Повернуть на 90°"
          onClick={() => rotate((angle * 180) / Math.PI + 90)}
        >
          <StudioIcon name="rotate" />
        </button>
        <button
          type="button"
          aria-label="Заменить изображение"
          title="Заменить"
          onClick={onReplace}
        >
          <FieldPanelIcon name="upload" />
        </button>
      </footer>
    </aside>
  );
}

const floorFinishes = [
  ['#fafaf6', 'Белый матовый'],
  ['#e2e5e9', 'Светло-серый'],
  ['#27323d', 'Тёмный матовый'],
  ['#ffffff', 'Белый'],
] as const;

function MotionReadings({
  state,
  kg,
}: {
  state: import('./world').RoboticsWorldState;
  kg: number | undefined;
}) {
  const { drive, chassis } = state;
  if (!drive || !chassis) return null;
  const [x, y, z, w] = chassis.rotation;
  const pitch = (Math.asin(Math.max(-1, Math.min(1, 2 * (x * z - w * y)))) * 180) / Math.PI;
  const wheels = (drive.axles?.length ? drive.axles : [drive]).flatMap(({ left, right }) => [
    left,
    right,
  ]);
  const force = wheels.reduce((f, w) => f + (w.forceN ?? 0), 0);
  const limit = wheels.reduce((f, w) => f + (w.tractionN ?? 0), 0);
  const status =
    1 - 2 * (x * x + y * y) < 0
      ? 'Робот перевёрнут'
      : wheels.every((w) => w.contact === false)
        ? 'Нет опоры под колёсами'
        : wheels.some((w) => w.derated)
          ? 'Мотор нагрелся'
          : wheels.some((w) => w.stalled)
            ? 'Мотор под нагрузкой остановлен'
            : wheels.some((w) => w.slipping || w.lateralSliding)
              ? 'Колёса буксуют'
              : wheels.some((w) => w.contact === false)
                ? 'Часть колёс без опоры'
                : Math.abs(pitch) > 1
                  ? pitch > 0
                    ? 'Нос поднят'
                    : 'Нос опущен'
                  : 'Ровное положение';
  return (
    <section className="studio-load-readout" aria-label="Движение на поле">
      <strong>{status}</strong>
      <dl>
        <dt>Наклон корпуса</dt>
        <dd>{displayNumber.format(pitch)}°</dd>
        {kg !== undefined && (
          <>
            <dt>Масса робота</dt>
            <dd>{Math.round(kg * 1000)} г</dd>
          </>
        )}
        <dt>Тяга колёс</dt>
        <dd>{displayNumber.format(force)} Н</dd>
        <dt>Предел сцепления</dt>
        <dd>{displayNumber.format(limit)} Н</dd>
      </dl>
    </section>
  );
}

export function StudioFieldOptions({
  guides,
  onGuides,
  distance,
  rangeInstalled,
  rangePort,
  field,
  extended,
  start,
  onStart,
  onPlaceStart,
  drive,
  measured,
  robotKg,
  spatial,
  mobileDrive,
  motorModel,
  assembly,
  onAssembly,
  onDrive,
  onSound,
  sound,
  onSize,
  onEdit,
  running,
  showGrid,
  onGrid,
  snap,
  onSnap,
  radius,
  onRadius,
}: {
  guides?: FieldGuides;
  onGuides?: (next: FieldGuides) => void;
  distance?: RoboticsDistanceMeasurement;
  rangeInstalled?: boolean;
  rangePort?: number | undefined;
  field: RoboticsWorldDocument['field'];
  extended: boolean;
  start: RoboticsWorldDocument['initialPose'];
  onStart: (pose: RoboticsWorldDocument['initialPose']) => boolean;
  onPlaceStart: () => void;
  drive: RoboticsWorldDocument['physics'];
  measured: import('./world').RoboticsWorldState;
  spatial: boolean;
  mobileDrive: boolean;
  robotKg: number | undefined;
  assembly?: StudioAssemblyDocument | undefined;
  onAssembly?: ((value: StudioAssemblyDocument) => boolean) | undefined;
  motorModel?: CalibratedMotor | undefined;
  onDrive: (next: NonNullable<RoboticsWorldDocument['physics']>) => boolean;
  onSound: (enabled: boolean) => void;
  sound: boolean;
  onSize: (width: number, height: number, circle?: boolean) => boolean;
  onEdit: (field: RoboticsWorldDocument['field']) => boolean;
  running: boolean;
  showGrid: boolean;
  onGrid: (value: boolean) => void;
  snap: boolean;
  onSnap: (value: boolean) => void;
  radius: number;
  onRadius: (value: number) => void;
}) {
  const point = (p: NonNullable<RoboticsDistanceMeasurement['origin']>) =>
    [p.xMeters, p.yMeters, p.zMeters]
      .filter((v): v is number => typeof v === 'number')
      .map(
        (n, i) => 'XYZ'[i] + ' ' + (n * 100).toLocaleString('ru-RU', { maximumFractionDigits: 1 }),
      )
      .join(' · ') + ' см';
  const circle = field.table === 'circle' && field.widthMeters === field.heightMeters;
  const color = field.floorColor?.toLowerCase();
  const surface = field.surface ?? 'wood';
  const { surfaceTuning, ...baseField } = field;
  const contact = fieldSurface(surface, surfaceTuning);
  const customColor = useRef<HTMLInputElement>(null);
  const presetSteps = extended ? [0.1, 0.3, 0.5, 1] : [0.1, 0.3, 0.5];
  const [lastStep, setLastStep] = useState<number>();
  const customStep = presetSteps.includes(field.gridMeters) ? lastStep : field.gridMeters;
  const chooseGridStep = (step: number) => {
    const accepted = onEdit({ ...field, gridMeters: step });
    if (accepted) {
      if (!presetSteps.includes(step)) setLastStep(step);
      else if (!presetSteps.includes(field.gridMeters)) setLastStep(field.gridMeters);
    }
    return accepted;
  };
  return (
    <div className="studio-field-options">
      {spatial && motorModel && <MotionReadings state={measured} kg={robotKg} />}
      <fieldset className="studio-field-size" disabled={running}>
        <legend>Размер поля</legend>
        <div className="studio-shape-picker" role="group" aria-label="Форма поля">
          <button
            type="button"
            aria-pressed={!circle}
            onClick={() =>
              circle &&
              onSize(Math.max(0.6, field.widthMeters), Math.max(0.6, field.heightMeters), false)
            }
          >
            Прямоугольник
          </button>
          <button
            type="button"
            aria-pressed={circle}
            onClick={() => {
              const diameter = Math.min(field.widthMeters, field.heightMeters);
              if (!circle) onSize(diameter, diameter, true);
            }}
          >
            Круг
          </button>
        </div>
        <div className="studio-field-metric">
          <RoboticsNumberField
            label={circle ? 'Диаметр поля' : 'Ширина поля'}
            unit="м"
            value={field.widthMeters}
            min={extended ? (circle ? 0.5 : ROBOTICS_FIELD_LIMITS.widthMeters.min) : 0.8}
            max={extended ? ROBOTICS_FIELD_LIMITS.widthMeters.max : 2.4}
            step={circle ? 0.01 : 0.1}
            onCommit={(value) => onSize(value, circle ? value : field.heightMeters, circle)}
          />
          {!circle && (
            <RoboticsNumberField
              label="Высота поля"
              unit="м"
              value={field.heightMeters}
              min={extended ? ROBOTICS_FIELD_LIMITS.heightMeters.min : 0.8}
              max={extended ? ROBOTICS_FIELD_LIMITS.heightMeters.max : 2.4}
              step={0.1}
              onCommit={(value) => onSize(field.widthMeters, value)}
            />
          )}
        </div>
        <div className="studio-grid-steps">
          {(extended ? [1.2, 2.4, 5] : [1.2, 2.4]).map((w) => (
            <button
              key={w}
              type="button"
              aria-pressed={field.widthMeters === w && field.heightMeters === w}
              onClick={() => {
                if (field.widthMeters !== w || field.heightMeters !== w) onSize(w, w, circle);
              }}
            >
              {circle ? 'Ø ' : w.toLocaleString('ru-RU') + ' × '}
              {w.toLocaleString('ru-RU')} м
            </button>
          ))}
        </div>
        <label>
          <input
            type="checkbox"
            checked={field.border !== false}
            onChange={(e) => onEdit({ ...field, border: e.currentTarget.checked })}
          />
          Бортики
        </label>
        <small>
          {extended
            ? field.border === false
              ? 'Без бортиков робот и предметы могут выехать за край разметки.'
              : 'Робот и предметы упираются в бортики. Дальномер видит их.'
            : 'В старом проекте границы движения остаются прямоугольными.'}
        </small>
        <label className="studio-field-finish">
          Цвет
          <select
            aria-label="Цвет поверхности"
            value={floorFinishes.find(([value]) => value === color)?.[0] ?? 'custom'}
            onChange={(event) => {
              if (event.target.value !== 'custom')
                onEdit({ ...field, floorColor: event.target.value });
              else customColor.current?.click();
            }}
          >
            {floorFinishes.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
            <option value="custom">Свой цвет</option>
          </select>
          <input
            type="color"
            ref={customColor}
            aria-label="Свой цвет поля"
            value={color ?? '#ffffff'}
            onChange={(event) => onEdit({ ...field, floorColor: event.target.value })}
          />
        </label>
        <div className="studio-finish-row" role="group" aria-label="Цвет поля">
          {floorFinishes.slice(0, 3).map(([hex, label]) => (
            <button
              type="button"
              key={hex}
              title={label}
              aria-label={label}
              aria-pressed={color === hex}
              style={{ backgroundColor: hex }}
              onClick={() => onEdit({ ...field, floorColor: hex })}
            />
          ))}
        </div>
      </fieldset>
      {extended && (
        <details className="studio-grid-section studio-road" open>
          <summary>Покрытие и трение</summary>
          <fieldset className="studio-drive-settings" disabled={running}>
            <label>
              Покрытие поля
              <select
                aria-label="Покрытие поля"
                value={field.surface ?? 'wood'}
                onChange={(event) => {
                  const road = ROBOTICS_FIELD_SURFACES.find(
                    (item) => item.id === event.currentTarget.value,
                  );
                  if (road) onEdit({ ...baseField, surface: road.id });
                }}
              >
                {ROBOTICS_FIELD_SURFACES.map((road) => (
                  <option key={road.id} value={road.id}>
                    {road.label}
                  </option>
                ))}
              </select>
            </label>

            <div className="studio-field-metric">
              <RoboticsNumberField
                label="Сцепление, ×"
                min={0}
                max={2}
                step={0.05}
                value={contact.gripMultiplier}
                onCommit={(grip) => onEdit({ ...field, surfaceTuning: { ...surfaceTuning, grip } })}
              />
              <RoboticsNumberField
                label="Качение, ×"
                min={0}
                max={4}
                step={0.05}
                value={contact.resistanceMultiplier}
                onCommit={(resistance) =>
                  onEdit({ ...field, surfaceTuning: { ...surfaceTuning, resistance } })
                }
              />
            </div>
            <small>
              Чем выше сцепление, тем меньше скольжение. Чем выше сопротивление качению, тем быстрее
              останавливается мяч. За единицу принято дерево.
            </small>
            <small>Свои замеры шин для этого покрытия имеют приоритет.</small>
            <button type="button" disabled={!surfaceTuning} onClick={() => onEdit(baseField)}>
              Вернуть свойства покрытия
            </button>
          </fieldset>
        </details>
      )}
      <details className="studio-grid-section" open>
        <summary>
          <FieldPanelIcon name="snap" />
          Сетка и привязка
        </summary>
        <label>
          <input
            type="checkbox"
            checked={showGrid}
            onChange={(event) => onGrid(event.target.checked)}
          />
          Показывать сетку
        </label>
        <label>
          Ячейка
          <select
            aria-label="Ячейка сетки"
            disabled={running}
            value={field.gridMeters}
            onChange={(e) => chooseGridStep(Number(e.target.value))}
          >
            {presetSteps.map((v) => (
              <option key={v} value={v}>
                {v === 1 ? '1 × 1 м' : `${v * 100} × ${v * 100} см`}
              </option>
            ))}
            {customStep !== undefined && customStep <= (extended ? 1 : 0.5) && (
              <option value={customStep}>
                Свой шаг · {displayNumber.format(customStep * 100)} см
              </option>
            )}
          </select>
        </label>
        <RoboticsNumberField
          label="Свой шаг, см"
          disabled={running}
          value={field.gridMeters * 100}
          min={extended ? 5 : 2}
          max={extended ? 100 : 50}
          step={0.1}
          onCommit={(value) => chooseGridStep(value / 100)}
        />
        <div className="studio-snap-radius">
          <label title="Удерживайте Alt для свободного перемещения">
            <input
              type="checkbox"
              checked={snap}
              disabled={running}
              onChange={(event) => onSnap(event.target.checked)}
            />
            Мягкая привязка
          </label>
          <select
            aria-label="Радиус привязки"
            title="Радиус привязки"
            value={radius}
            disabled={running || !snap}
            onChange={(event) => onRadius(Number(event.target.value))}
          >
            {![0.01, 0.015, 0.02].includes(radius) && (
              <option value={radius}>{(radius * 100).toLocaleString('ru-RU')} см</option>
            )}
            <option value={0.01}>1 см</option>
            <option value={0.015}>1,5 см</option>
            <option value={0.02}>2 см</option>
          </select>
        </div>
        <small>
          К центрам ячеек, пересечениям сетки и краям предметов. Удерживайте Alt для свободного
          перемещения.
        </small>
      </details>
      {guides && onGuides && (
        <details className="studio-grid-section">
          <summary>Отображение и звук</summary>
          <fieldset aria-label="Отображение и звук" className="studio-field-guides">
            <label>
              Луч дальномера
              <select
                aria-label="Луч дальномера"
                value={guides.range}
                disabled={!rangeInstalled}
                onChange={(e) =>
                  onGuides({ ...guides, range: e.currentTarget.value as FieldGuides['range'] })
                }
              >
                <option value="always">Показывать всегда</option>
                <option value="off">Скрыть</option>
              </select>
            </label>
            {!rangeInstalled ? (
              <small>На шасси нет дальномера.</small>
            ) : (
              guides.range !== 'off' &&
              distance && (
                <div className="studio-ray-info">
                  {rangePort && <strong>Д{rangePort} · основной снят</strong>}
                  {distance.origin && <span>Датчик · {point(distance.origin)}</span>}
                  {distance.hit && <span>Попадание · {point(distance.hit)}</span>}
                  {distance.status === 'ok' ? (
                    <strong>
                      {(distance.distanceMeters * 100).toLocaleString('ru-RU', {
                        maximumFractionDigits: 1,
                      })}{' '}
                      см
                    </strong>
                  ) : (
                    <small>{distance.message}</small>
                  )}
                </div>
              )
            )}
            <div>
              {(
                [
                  ['lineSensors', 'Пятна датчиков линии'],
                  ['trail', 'След робота'],
                  ['start', 'Старт'],
                  ['zones', 'Контрольные зоны'],
                  ['zoneNumbers', 'Подписи зон'],
                  ['labels', 'Надписи'],
                  ['finishEffects', 'Эффект на финише'],
                ] as const
              ).map(([id, label]) => (
                <label key={id}>
                  <input
                    type="checkbox"
                    checked={guides[id]}
                    onChange={(e) => onGuides({ ...guides, [id]: e.currentTarget.checked })}
                  />
                  {label}
                </label>
              ))}
              <label>
                <input
                  type="checkbox"
                  checked={sound}
                  onChange={(e) => onSound(e.currentTarget.checked)}
                />
                Звук
              </label>
            </div>
            <small>Видимость не влияет на показания датчиков.</small>
          </fieldset>
        </details>
      )}
      <details className="studio-grid-section">
        <summary>Старт и прохождение</summary>
        <fieldset
          aria-label="Старт и прохождение"
          className="studio-course-options"
          disabled={running}
        >
          <label>
            <input
              type="checkbox"
              checked={field.checkpointOrder !== false}
              onChange={(e) => onEdit({ ...field, checkpointOrder: e.target.checked })}
            />
            Зоны по порядку
          </label>
          {field.robotEditLocked && (
            <button type="button" onClick={() => onEdit({ ...field, robotEditLocked: false })}>
              <StudioIcon name="lock" /> Разблокировать старт
            </button>
          )}
          <small>От центра поля. X растёт вправо, Y вниз. Курс 0° направлен вверх.</small>
          <div className="studio-field-metric">
            {(['xMeters', 'yMeters'] as const).map((axis) => (
              <RoboticsNumberField
                key={axis}
                label={axis === 'xMeters' ? 'Старт X, см' : 'Старт Y, см'}
                min={studioAxis(field, axis).min}
                step={1}
                max={studioAxis(field, axis).max}
                disabled={!!field.robotEditLocked}
                value={studioAxis(field, axis).read(start[axis])}
                onCommit={(value) =>
                  onStart({ ...start, [axis]: studioAxis(field, axis).write(value) })
                }
              />
            ))}
            <RoboticsNumberField
              disabled={!!field.robotEditLocked}
              label="Курс старта, °"
              min={-1440}
              max={1440}
              step={15}
              value={studioCourse(start.headingRadians)}
              onCommit={(value) => onStart({ ...start, headingRadians: labHeading(value) })}
            />
            <button
              type="button"
              disabled={!!field.robotEditLocked}
              className="studio-place-start"
              onClick={onPlaceStart}
              title="Выбрать стартовую точку на поле"
            >
              <StudioIcon name="flag" /> Поставить робота
            </button>
          </div>
          <small>
            Старт, чекпоинты и финиш находятся на вкладке «Трасса». На финише сохраняется время.
            Остановку задаёт программа.
          </small>
        </fieldset>
      </details>
      {drive && motorModel && mobileDrive && (
        <details className="studio-grid-section">
          <summary>Двигатели</summary>
          <fieldset aria-label="Двигатели" disabled={running} className="studio-drive-settings">
            <label>
              Модель привода
              <select
                aria-label="Модель привода"
                value={drive.driveMode ?? 'realistic'}
                onChange={(e) =>
                  onDrive({
                    ...drive,
                    driveMode: e.currentTarget.value === 'ideal' ? 'ideal' : 'realistic',
                  })
                }
              >
                <option value="realistic">С инерцией и разбросом</option>
                <option value="ideal">Идеальные моторы</option>
              </select>
            </label>
            {drive.driveMode !== 'ideal' && (
              <RoboticsNumberField
                label="Разброс пары, %"
                value={drive.driveMismatch ?? 0}
                min={0}
                max={12}
                step={0.2}
                onCommit={(driveMismatch) => onDrive({ ...drive, driveMismatch })}
              />
            )}
            {drive.driveMode !== 'ideal' && assembly && onAssembly && (
              <MotorSettings
                key={motorModel + (assembly.garage?.active ?? '')}
                assembly={assembly}
                onAssembly={onAssembly}
                surface={surface}
                tuning={surfaceTuning}
                drive={drive}
                model={motorModel}
                onDrive={onDrive}
              />
            )}
            <small>
              {drive.driveMode === 'ideal'
                ? 'Одинаковые моторы сразу набирают заданные обороты. Сцепление колёс и столкновения сохраняются.'
                : 'При разбросе 4 % левый мотор быстрее на 2 %, правый медленнее на 2 %. Нагрузка и сцепление влияют на движение.'}
            </small>
          </fieldset>
        </details>
      )}
    </div>
  );
}

const widthKey = 'asa-lab:robotics:inspector-width:v1';
const initialWidth = 304;
const minimum = 230;

export function useStudioPanels(available: number, left: number) {
  const [open, setOpen] = useState(true);
  const [preferred, setPreferred] = useState(() => {
    try {
      const value = Number(localStorage.getItem(widthKey));
      if (Number.isFinite(value) && value >= minimum) return value;
    } catch {
      /* The preference is optional. */
    }
    return initialWidth;
  });
  const maximum = Math.max(minimum, Math.min(540, Math.floor(available - left - 310)));
  const width = Math.min(maximum, preferred);
  function resize(value: number) {
    const next = Math.min(maximum, Math.max(minimum, Math.round(value)));
    setPreferred(next);
    try {
      localStorage.setItem(widthKey, String(next));
    } catch {
      /* Still usable without persistent storage. */
    }
  }
  return { open, setOpen, width, maximum, resize };
}

export const StudioPanelContext = createContext<ReturnType<typeof useStudioPanels> | null>(null);
export function useStudioInspector(initial: boolean, enabled = true) {
  const shared = useContext(StudioPanelContext);
  const [local, setLocal] = useState(initial);
  return enabled && shared
    ? ([shared.open, shared.setOpen, true] as const)
    : ([local, setLocal, false] as const);
}

export function InspectorGrip({ controls }: { controls: string }) {
  const panels = useContext(StudioPanelContext);
  const drag = useRef<{ id: number; x: number; width: number } | null>(null);
  if (!panels?.open) return null;
  const { width, maximum, resize } = panels;
  return (
    <div
      className="studio-inspector-grip"
      role="separator"
      aria-label="Ширина панели компонентов"
      aria-orientation="vertical"
      aria-controls={controls}
      aria-valuenow={width}
      aria-valuemin={minimum}
      aria-valuemax={maximum}
      title="Ширина панели компонентов. Двойной щелчок восстанавливает размер"
      tabIndex={0}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, x: event.clientX, width };
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (start?.id === event.pointerId) resize(start.width + start.x - event.clientX);
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
      onPointerUp={() => {
        drag.current = null;
      }}
      onDoubleClick={() => resize(initialWidth)}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 32 : 8;
        if (event.key === 'Home') resize(minimum);
        else if (event.key === 'End') resize(maximum);
        else if (event.key === 'ArrowLeft') resize(width + step);
        else if (event.key === 'ArrowRight') resize(width - step);
        else return;
        event.preventDefault();
        event.stopPropagation();
      }}
    />
  );
}

function Connections({ title, rows }: { title: string; rows: string[][] }) {
  return (
    <section>
      <h3>{title}</h3>
      <dl>
        {rows.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function StudioWiringInspector({
  project,
  onProgram,
  onRobot,
}: {
  project: RoboticsProject;
  onProgram: () => void;
  onRobot: () => void;
}) {
  const { circuit, world, studioAssembly } = project;
  const model = studioAssembly?.selected ?? 'user';
  const { boardId, leftMotorId, rightMotorId, distanceSensorId } = world.bindings;
  const component = (id: string) => circuit.components.find((c) => c.id === id);
  const driver = circuit.components.find((c) => c.componentTypeId === 'l298n-motor-driver');
  const pin = (id: string | undefined, ...pins: string[]) => {
    if (!id) return '—';
    const connected = circuit.connections.flatMap(({ from, to }) => [
      [from, to] as const,
      [to, from] as const,
    ]);
    return (
      pins
        .map((pin) =>
          connected
            .find(
              ([device, board]) =>
                device.componentId === id &&
                device.terminal === pin &&
                board.componentId === boardId,
            )?.[1]
            .terminal.toUpperCase(),
        )
        .filter(Boolean)
        .join(' · ') || '—'
    );
  };
  const attached = (id: string) => component(id)?.name ?? '—';
  const arm = model === 'arm-parallel' || model === 'arm-articulated';
  const ev3 = model === 'ev3';
  const motors = studioAssembly?.rovers?.round;
  const moduleName = (slot: string, name: string) =>
    motors?.parts?.[slot] === null ? 'Снят' : name;
  return (
    <div className="studio-wiring-inspector" id="studio-wiring-inspector">
      <header>
        <h2>Схема робота</h2>
        <button
          type="button"
          aria-label="К конструкции робота"
          title="К конструкции робота"
          onClick={onRobot}
        >
          <StudioIcon name="chassis" />
        </button>
      </header>
      <section>
        <p>
          {arm
            ? 'Команды программы задают углы суставов. Основание закреплено.'
            : ev3 || model === 'round'
              ? 'Программа управляет приводами и считывает показания датчиков.'
              : 'Готовая схема связывает команды программы с установленными модулями.'}
        </p>
      </section>
      {model === 'user' && (
        <Connections
          title="Подключения Arduino"
          rows={[
            ['Скорость колёс · PWM', pin(driver?.id, 'ENA', 'ENB')],
            ['Направление слева', pin(driver?.id, 'IN1', 'IN2')],
            ['Направление справа', pin(driver?.id, 'IN3', 'IN4')],
            ['Дальномер', pin(distanceSensorId, 'trig', 'trigger', 'signal', 'echo')],
          ]}
        />
      )}
      <Connections
        title={arm ? 'Суставы' : ev3 ? 'Подключения EV3' : 'Установленные модули'}
        rows={
          arm
            ? ['Поворот основания', 'Плечо', 'Предплечье', 'Кисть', 'Поворот инструмента']
                .slice(0, model === 'arm-parallel' ? 4 : 5)
                .map((label, i) => [label, 'J' + (i + 1)])
            : ev3
              ? [
                  ['Захват', 'A'],
                  ['Левое колесо', 'B'],
                  ['Правое колесо', 'C'],
                  ['Цвет', 'S3'],
                  ['Дальномер', 'S4'],
                ]
              : model === 'round'
                ? [
                    ['Контроллер', moduleName('controller', 'Arduino Uno')],
                    ['Драйвер моторов', moduleName('driver', 'L298N')],
                    ['Левый мотор', moduleName('motorLeft', 'N20')],
                    ['Правый мотор', moduleName('motorRight', 'N20')],
                    [
                      'Дальномер',
                      moduleName(
                        'sensor',
                        motors?.parts?.sensor === 'sensor-ping3' ? 'PING)))' : 'HC-SR04',
                      ),
                    ],
                  ]
                : [
                    ['Контроллер', attached(boardId)],
                    ['Драйвер моторов', driver?.name ?? '—'],
                    ['Питание', attached('battery')],
                    ['Левый мотор', attached(leftMotorId)],
                    ['Правый мотор', attached(rightMotorId)],
                    ['Дальномер', attached(distanceSensorId)],
                  ]
        }
      />
      <button
        className="studio-wiring-program"
        type="button"
        aria-label="Открыть простой код"
        onClick={onProgram}
      >
        <StudioIcon name="code" />
        Открыть программу
      </button>
    </div>
  );
}

const massFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const displayNumber = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 });
type Centimeters = [number, number, number];

const materialLabel = {
  aluminium: 'Алюминий',
  plastic: 'Пластик / PLA',
  pvc: 'ПВХ',
  ceramic: 'Керамика',
  wood: 'Дерево',
  paper: 'Картон',
  clay: 'Керамический кирпич',
  foam: 'Вспененный полимер',
  felt: 'Войлок',
  rubber: 'Резина',
};

// Build only one newly visible thumbnail per idle slot. Hover bypasses the queue.
const pendingThumbnails = new Set<() => void>();
let thumbnailScheduled = false;
function scheduleThumbnail() {
  if (thumbnailScheduled || !pendingThumbnails.size) return;
  thumbnailScheduled = true;
  const run = () => {
    thumbnailScheduled = false;
    const job = pendingThumbnails.values().next().value;
    if (job) {
      pendingThumbnails.delete(job);
      job();
    }
    scheduleThumbnail();
  };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 350 });
  else requestAnimationFrame(run);
}

export function CatalogPreview({
  item,
  thumbnail = false,
  spinning = false,
}: {
  item: FieldCatalogItem;
  thumbnail?: boolean;
  spinning?: boolean;
}) {
  const element = useRef<HTMLCanvasElement>(null);
  const scene = useRef<ReturnType<
    typeof import('./field-spatial-scene').createCatalogViewport
  > | null>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const play = useRef<((value: boolean) => void) | null>(null);
  useEffect(() => {
    const canvas = element.current;
    if (!canvas) return;
    let active = true;
    let visible = !thumbnail || typeof IntersectionObserver === 'undefined';
    let loading = false;
    let rotating = false;
    let frame = 0;
    let last = 0;
    function turn(time: number) {
      if (time - last >= 40) {
        scene.current?.turn((time - last) / 1000);
        last = time;
      }
      frame = requestAnimationFrame(turn);
    }
    function sync() {
      if (visible && rotating && scene.current) {
        if (!frame) {
          last = performance.now();
          frame = requestAnimationFrame(turn);
        }
      } else {
        cancelAnimationFrame(frame);
        frame = 0;
      }
    }
    function load() {
      pendingThumbnails.delete(load);
      if (loading || scene.current || !canvas) return;
      loading = true;
      void import('./field-spatial-scene')
        .then(({ createCatalogViewport }) => {
          if (!active) return;
          scene.current = createCatalogViewport(canvas, item, thumbnail);
          sync();
        })
        .catch(() => {
          if (active) setUnavailable(true);
        });
    }
    function update() {
      if (!visible) pendingThumbnails.delete(load);
      else if (!thumbnail || rotating) load();
      else if (!loading && canvas?.clientWidth && canvas.clientHeight) {
        pendingThumbnails.add(load);
        scheduleThumbnail();
      }
      sync();
    }
    play.current = (value) => {
      rotating = value;
      update();
    };
    const observer = visible
      ? null
      : new IntersectionObserver(
          ([entry]) => {
            visible = !!entry?.isIntersecting;
            update();
          },
          { rootMargin: '50px' },
        );
    observer?.observe(canvas);
    update();
    return () => {
      active = false;
      observer?.disconnect();
      pendingThumbnails.delete(load);
      play.current = null;
      cancelAnimationFrame(frame);
      scene.current?.dispose();
      scene.current = null;
    };
  }, [item, thumbnail]);
  useEffect(() => {
    play.current?.(spinning);
  }, [spinning, item, thumbnail]);
  if (thumbnail)
    return unavailable ? null : (
      <canvas aria-hidden="true" className="studio-item-spin" ref={element} />
    );
  if (unavailable) return <p role="status">Не удалось открыть объёмный вид предмета.</p>;
  return (
    <canvas
      tabIndex={0}
      aria-label={'Предпросмотр предмета, ' + item.label}
      ref={element}
      title="Перетащите для поворота или используйте стрелки"
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (start?.id !== event.pointerId) return;
        scene.current?.orbit(event.clientX - start.x, event.clientY - start.y);
        start.x = event.clientX;
        start.y = event.clientY;
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onKeyDown={(event) => {
        const dx = event.key === 'ArrowRight' ? 12 : event.key === 'ArrowLeft' ? -12 : 0;
        const dy = event.key === 'ArrowUp' ? 12 : event.key === 'ArrowDown' ? -12 : 0;
        if (dx || dy) {
          event.preventDefault();
          event.stopPropagation();
          scene.current?.orbit(dx, dy);
        }
      }}
    />
  );
}

type TurnAxis = 'X' | 'Y' | 'Z';
const keyForAxis = { X: 'tiltXRadians', Y: 'tiltYRadians', Z: 'headingRadians' } as const;
const wrapTurn = (radians: number) => {
  const angle = Math.atan2(Math.sin(radians), Math.cos(radians));
  return Math.abs(angle) < 1e-10 ? 0 : angle;
};

// Studio's quarter turns and dial rotate around the field axes. The numeric
// input sets a single ZYX component directly, even near vertical pitch.
export function relativeFieldTurn(start: FieldAngles, axis: TurnAxis, delta: number): FieldAngles {
  const component = keyForAxis[axis];
  if (!delta) return start;
  if (
    axis === 'Z' ||
    (!start.headingRadians && !(axis === 'X' ? start.tiltYRadians : start.tiltXRadians))
  ) {
    return { ...start, [component]: wrapTurn(start[component] + delta) };
  }
  const [x, y, z, w] = bodyRotation(start);
  const c = Math.cos(delta / 2),
    s = Math.sin(delta / 2);
  return fieldAngles(
    rotationAngles(
      axis === 'X'
        ? [c * x + s * w, c * y - s * z, c * z + s * y, c * w - s * x]
        : [c * x + s * z, c * y + s * w, c * z - s * x, c * w - s * y],
    ),
  );
}

export function FieldRotationDialog({
  onTilt,
  onClose,
  onApply,
  onPreview,
  initialAxis = 'Z',
}: {
  onPreview?: (axis: TurnAxis, delta: number | null) => void;
  initialAxis?: 'X' | 'Y' | 'Z';
  onClose: () => void;
  onApply: (degrees: number) => boolean;
  onTilt: ((axis: 'X' | 'Y', radians: number) => boolean) | undefined;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const last = useRef<{ id: number; degrees: number } | null>(null);
  const [angle, setAngle] = useState('0');
  const [axis, setAxis] = useState<'X' | 'Y' | 'Z'>(onTilt ? initialAxis : 'Z');
  const [invalid, setInvalid] = useState(false);
  const current = Math.max(-3600, Math.min(3600, Number(angle)));
  // React may update the external callback on every frame. Recompute the
  // preview only from input changes, never by integrating the last frame.
  const preview = useRef(onPreview);
  useEffect(() => {
    preview.current = onPreview;
  }, [onPreview]);
  useEffect(() => {
    preview.current?.(axis, (current * Math.PI) / 180);
  }, [axis, current]);
  useEffect(() => () => preview.current?.('Z', null), []);
  const update = (degrees: number) => {
    setInvalid(false);
    setAngle(String(Math.max(-3600, Math.min(3600, Math.round(degrees)))));
  };
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  function point(event: React.PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.x - rect.width / 2,
      y = rect.y + rect.height / 2 - event.clientY;
    if (Math.hypot(x, y) < 10) return;
    const degrees = (Math.atan2(x, y) * 180) / Math.PI;
    const previous = last.current?.degrees ?? current;
    // Unwrap across north. Keep the unrounded angle while Shift snaps to 15 degrees.
    const delta = ((degrees - previous) * Math.PI) / 180;
    const next = previous + (Math.atan2(Math.sin(delta), Math.cos(delta)) * 180) / Math.PI;
    last.current = { id: event.pointerId, degrees: Math.max(-3600, Math.min(3600, next)) };
    update(event.shiftKey ? Math.round(next / 15) * 15 : next);
  }
  return createPortal(
    <dialog
      ref={dialog}
      className="studio-exact-turn"
      aria-label="Точный поворот"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (
            current &&
            !(onTilt && axis !== 'Z' ? onTilt(axis, (current * Math.PI) / 180) : onApply(current))
          ) {
            setInvalid(true);
            return;
          }
          onClose();
        }}
      >
        <header>
          <strong>Точный поворот</strong>
          <button type="button" aria-label="Отменить поворот" onClick={onClose}>
            ×
          </button>
        </header>
        <div className="studio-turn-inputs" onChange={() => setInvalid(false)}>
          <label>
            Ось
            {onTilt ? (
              <select
                aria-label="Ось поворота"
                value={axis}
                onChange={(e) => setAxis(e.currentTarget.value as typeof axis)}
              >
                <option value="Z">Z · по полю</option>
                <option value="X">X · наклон</option>
                <option value="Y">Y · наклон</option>
              </select>
            ) : (
              <input aria-label="Ось поворота" readOnly value="Z · по полю" />
            )}
          </label>
          <label>
            Повернуть на, °
            <input
              type="number"
              step="1"
              min="-3600"
              max="3600"
              required
              aria-label="Повернуть на, градусы"
              value={angle}
              onChange={(event) => setAngle(event.currentTarget.value)}
            />
          </label>
        </div>
        <div
          className="studio-turn-dial"
          role="slider"
          tabIndex={0}
          aria-label="Круговой регулятор угла"
          aria-valuemin={-3600}
          aria-valuemax={3600}
          aria-valuenow={current}
          aria-valuetext={current + ' градусов'}
          onPointerDown={(event) => {
            if (!event.isPrimary || event.button !== 0) return;
            event.currentTarget.focus();
            event.currentTarget.setPointerCapture(event.pointerId);
            point(event);
          }}
          onPointerMove={(event) => {
            if (last.current?.id === event.pointerId) point(event);
          }}
          onPointerUp={() => {
            last.current = null;
          }}
          onPointerCancel={() => {
            last.current = null;
            onClose();
          }}
          onKeyDown={(event) => {
            if (event.key === 'Home') update(0);
            else if (['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'].includes(event.key))
              update(
                current +
                  (['ArrowRight', 'ArrowUp'].includes(event.key) ? 1 : -1) *
                    (event.shiftKey ? 15 : 1),
              );
            else return;
            event.preventDefault();
          }}
        >
          {[0, 90, 180, 270].map((deg) => (
            <span
              key={deg}
              style={{
                transform: 'rotate(' + deg + 'deg) translateY(-86px) rotate(' + -deg + 'deg)',
              }}
            >
              {deg}°
            </span>
          ))}
          <i style={{ transform: 'rotate(' + current + 'deg)' }} />
          <output>{current}°</output>
        </div>
        {invalid && <p role="alert">Проверьте границы поля и соседние предметы.</p>}
        <p>
          Потяните точку по кругу. Стрелки — 1°, Shift — 15°. Угол отсчитывается от положения при
          открытии.
        </p>
        <footer>
          <button type="button" onClick={() => update(0)}>
            Сбросить угол
          </button>
          <button type="submit">Применить</button>
        </footer>
      </form>
    </dialog>,
    document.body,
  );
}

// The header stays visible while the user scrolls. Reveal the explanation
// in this card only, without moving the field behind it.
export function revealFieldHelp(node: HTMLElement | null) {
  if (node?.parentElement) node.parentElement.scrollTop = 0;
}

export function StudioObjectCard({
  item,
  field,
  spatial,
  floor,
  selected,
  onClose,
  onPlace,
  onSettings,
  onOrient,
  onPreview,
  onChange,
  onPaste,
  onCopy,
  onDuplicate,
  onRemove,
}: {
  item: FieldCatalogItem;
  field: RoboticsWorldDocument['field'];
  spatial: boolean;
  floor: number;
  selected?: RoboticsBall | RoboticsBody | RoboticsRectObstacle | undefined;
  onClose: () => void;
  onPlace: () => void;
  onSettings: () => void;
  onOrient: (orientation: FieldAngles) => boolean;
  onPreview: (orientation: FieldAngles | null) => void;
  onChange: (variant: FieldCatalogItem) => boolean;
  onPaste: (() => void) | undefined;
  onCopy: () => void;
  onDuplicate: () => void;
  onRemove: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [info, setInfo] = useState(false);
  const [error, setError] = useState('');
  const [precise, setPrecise] = useState(false);
  const [massOpen, setMassOpen] = useState(false);
  const [axis, setAxis] = useState<'X' | 'Y' | 'Z'>('Z');
  const spec = item.studio;
  if (!spec) return null;
  const locked = Boolean(selected ? selected.editLocked : item.editLocked);
  const fixed =
    item.kind === 'wall' ||
    Boolean(
      selected ? 'kind' in selected && selected.kind === 'box' && selected.fixed : item.fixed,
    );
  const protection = locked
    ? 'Разблокировать редактирование'
    : 'Защитить от случайного перемещения';
  const motion =
    item.kind === 'wall'
      ? 'Неподвижная стенка'
      : item.kind === 'box'
        ? fixed
          ? 'Разрешить роботу сдвигать предмет'
          : 'Закрепить предмет в опыте'
        : 'Подвижный предмет';
  const angles = fieldAngles(selected ?? item);
  const turn = (direction: TurnAxis, radians: number) => {
    if (locked || !Number.isFinite(radians)) return false;
    const ok = onOrient(relativeFieldTurn(angles, direction, radians));
    if (ok) setAxis(direction);
    setError(ok ? '' : 'Проверьте границы поля и соседние предметы.');
    return ok;
  };
  const width = 'diameterMm' in spec ? spec.diameterMm : spec.widthMm;
  const depth = 'depthMm' in spec ? spec.depthMm : width;
  const height = spec.kind === 'ball' ? width : spec.heightMm;
  const size: Centimeters = !selected
    ? [width / 10, depth / 10, height / 10]
    : 'radiusMeters' in selected
      ? [
          selected.radiusMeters * 200,
          selected.radiusMeters * 200,
          'heightMeters' in selected ? selected.heightMeters * 100 : selected.radiusMeters * 200,
        ]
      : 'depthMeters' in selected
        ? [selected.widthMeters * 100, selected.depthMeters * 100, selected.heightMeters * 100]
        : [
            selected.widthMeters * 100,
            selected.heightMeters * 100,
            (selected.verticalHeightMeters ?? 0.1) * 100,
          ];
  const name = selected?.label ?? item.label;
  const source = selected?.appearance ?? spec.appearance;
  const finish =
    selected && 'kind' in selected && selected.kind === 'box' && legacySealedTop(field, selected)
      ? { ...source, suctionSurface: 'sealed-top' as const }
      : source;
  const mass = selected?.massKg ?? spec.massKg;
  const editable = editableDimensions(item.id);
  const slope = slopeDegrees(item.id, size[1], size[2]);
  const family = itemFamily(item.id);
  const variants = FIELD_CATALOG.filter((c) => c.studio && itemFamily(c.id) === family);
  const reference = FIELD_CATALOG.find((c) => c.id === item.id) ?? item;
  const wall =
    selected && 'widthMeters' in selected && !('kind' in selected) ? selected : undefined;
  const center = selected
    ? {
        xMeters: selected.xMeters + (wall?.widthMeters ?? 0) / 2,
        yMeters: selected.yMeters + (wall?.heightMeters ?? 0) / 2,
      }
    : (item.center ?? { xMeters: field.widthMeters / 2, yMeters: field.heightMeters / 2 });
  const activeAxis = spatial ? axis : 'Z';
  const component = keyForAxis[activeAxis];
  const rotation = angles[component];
  const apply = (value: FieldCatalogItem) => {
    const ok = onChange(value);
    setError(ok ? '' : 'Проверьте границы поля и соседние предметы.');
    return ok;
  };
  const limits = [
    ROBOTICS_BODY_LIMITS.widthMeters,
    item.kind === 'wall' ? { min: 0.01, max: 1 } : ROBOTICS_BODY_LIMITS.depthMeters,
    ROBOTICS_BODY_LIMITS.heightMeters,
  ] as const;
  const change = (
    dimensions: Centimeters,
    material = finish.material,
    flags: Pick<FieldCatalogItem, 'editLocked' | 'fixed'> = {},
    settings: Partial<RoboticsObjectAppearance> = {},
    override?: number,
  ) => {
    const [w, d, h] = dimensions;
    const appearance = {
      ...finish,
      material,
      ...(material === finish.material
        ? {}
        : {
            color: finishes[material][0],
            massMode: 'auto' as const,
          }),
      ...settings,
    };
    if (material !== finish.material) {
      // Mark replacement foam explicitly so a return to the template's
      // dimensions and colour cannot restore its original top coating.
      if (material === 'foam') appearance.suctionSurface = 'porous';
      else delete appearance.suctionSurface;
    }
    const fallback = override ?? mass;
    const updated =
      appearance.massMode === 'manual'
        ? fallback
        : editable
          ? appearance.massMode === 'auto'
            ? fieldMaterialMass(appearance, w / 100, d / 100, h / 100)
            : Number(((mass * w * d * h) / (size[0] * size[1] * size[2])).toFixed(9))
          : settings.massMode === 'auto' || material !== finish.material
            ? Math.max(item.kind === 'ball' ? 0.001 : 0.0001, sampleMass(reference, material))
            : fallback;
    const min = item.kind === 'ball' ? 0.001 : ROBOTICS_BODY_LIMITS.massKg.min;
    const max = item.kind === 'wall' ? 30 : ROBOTICS_BODY_LIMITS.massKg.max;
    if (updated < min || updated > max || !Number.isFinite(updated)) {
      setError(
        `Масса выходит за пределы ${(min * 1000).toLocaleString('ru-RU')}–${max * 1000} г. Измените размеры или задайте массу вручную.`,
      );
      return false;
    }
    const next = {
      ...spec,
      appearance,
      massKg: updated,
      ...((editable || selected) && 'widthMm' in spec
        ? { widthMm: w * 10, depthMm: d * 10, heightMm: h * 10 }
        : {}),
    };
    return apply({ ...item, studio: next, editLocked: locked, fixed, ...flags });
  };
  const massMode = finish.massMode ?? 'auto';
  const configure = (patch: Partial<RoboticsObjectAppearance>, massKg?: number) =>
    change(size, finish.material, {}, patch, massKg);
  return (
    <aside
      className="studio-object-card"
      aria-label={name}
      data-object-id={item.id}
      data-expanded={expanded}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.stopPropagation();
          if (expanded) setExpanded(false);
          else onClose();
        }
      }}
    >
      <header>
        <strong title={name}>{name}</strong>
        <button
          type="button"
          className="studio-mass-toggle"
          aria-label="Настроить массу и цвет"
          title="Настроить массу и цвет"
          aria-expanded={expanded || massOpen}
          onClick={() => {
            if (expanded) {
              setExpanded(false);
              setMassOpen(false);
            } else setMassOpen(!massOpen);
          }}
        >
          {mass >= 1
            ? massFormat.format(Number(mass.toFixed(2))) + ' кг'
            : massFormat.format(Number((mass * 1000).toFixed(2))) + ' г'}{' '}
          ▾
        </button>
        <button
          type="button"
          title={protection}
          aria-label={protection}
          aria-pressed={locked}
          onClick={() => {
            if (change(size, finish.material, { editLocked: !locked })) setPrecise(false);
          }}
        >
          <StudioIcon name={locked ? 'lock' : 'unlock'} />
        </button>
        <button
          type="button"
          aria-pressed={info}
          title="О предмете"
          aria-label="О предмете"
          onClick={() => setInfo(!info)}
        >
          <StudioIcon name="info" />
        </button>
        <button
          type="button"
          title={expanded ? 'Уменьшить карточку' : 'Увеличить карточку'}
          aria-label={expanded ? 'Уменьшить карточку' : 'Увеличить карточку'}
          onClick={() => setExpanded(!expanded)}
        >
          <StudioIcon name="expand" />
        </button>
        <button type="button" aria-label="Закрыть карточку предмета" onClick={onClose}>
          ×
        </button>
      </header>
      <div className="studio-card-scroll">
        {info && (
          <section ref={revealFieldHelp} className="studio-card-help" aria-label="О предмете">
            <h3>Как использовать</h3>
            <p>{fieldItemNote(item.id)}</p>
            <p>
              {fixed
                ? 'В опыте предмет закреплён.'
                : 'Во время опыта робот может сдвинуть предмет.'}{' '}
              Замок в заголовке защищает от перемещения, изменения размеров и удаления в редакторе.
            </p>
            <h3>Размеры и масса</h3>
            <p>
              {size.map((n) => displayNumber.format(n * 10)).join(' × ')} мм ·{' '}
              {materialLabel[finish.material]} · {displayNumber.format(mass * 1000)} г
            </p>
            <p>{fieldMassNote(item.id, finish, editable)}</p>
            {finish.suctionSurface === 'sealed-top' && (
              <p>
                Присоска держит предмет за герметичную накладку на верхней грани. При смене
                материала накладка снимается.
              </p>
            )}
            {item.kind === 'ball' && (
              <p>
                За один оборот без проскальзывания мяч пройдёт{' '}
                {massFormat.format(Math.PI * size[0])} см. Наклон меняет расположение швов, радиус
                остаётся прежним.
              </p>
            )}
            <p>
              Кнопки и круговой регулятор поворачивают предмет вокруг осей поля. В развёрнутой
              карточке введите итоговый угол по выбранной оси.
            </p>
            <p>Если предмет ниже луча дальномера, датчик может его пропустить.</p>
          </section>
        )}
        {!selected && <CatalogPreview item={item} />}
        <div className="studio-object-dimensions">
          {['Шир., см', 'Длин., см', 'Выс., см'].map((label, i) =>
            editable ? (
              <RoboticsNumberField
                key={label}
                label={label}
                value={size[i]!}
                disabled={locked}
                min={limits[i]!.min * 100}
                max={limits[i]!.max * 100}
                step={0.5}
                onValidationReset={() => setError('')}
                onCommit={(value) => {
                  const dimensions: Centimeters = [...size];
                  dimensions[i] = value;
                  return change(dimensions);
                }}
              />
            ) : (
              <span key={label} title="Размер стандартного предмета">
                {label}
                <b>{displayNumber.format(size[i]!)}</b>
              </span>
            ),
          )}
          <div className="studio-object-material">
            <span>Материал</span>
            <StudioChoice
              kind={finish.material}
              options={ROBOTICS_OBJECT_MATERIALS}
              label="Материал предмета"
              caption="Материалы"
              className="studio-select-material"
              materials
              disabled={locked}
              choose={(id) => change(size, id)}
              render={(id) => (
                <>
                  <i style={{ backgroundColor: finishes[id][0] }} />
                  {materialLabel[id]}
                </>
              )}
            >
              <i style={{ backgroundColor: finish.color }} />
              <span title={materialLabel[finish.material]}>{materialLabel[finish.material]}</span>
            </StudioChoice>
          </div>
        </div>
        <div className="studio-object-turns">
          <button
            type="button"
            aria-label={motion}
            title={motion}
            className="studio-object-motion"
            aria-pressed={fixed}
            disabled={item.kind !== 'box'}
            onClick={() => change(size, finish.material, { fixed: !fixed })}
          >
            <StudioIcon name={fixed ? 'pin' : 'move'} />
          </button>
          {(spatial ? (['X', 'Y', 'Z'] as const) : (['Z'] as const)).map((direction) => (
            <button
              type="button"
              key={direction}
              aria-label={'Повернуть вокруг ' + direction + ' на 90°'}
              title={'Повернуть вокруг ' + direction + ' на 90°'}
              disabled={locked}
              onClick={() => turn(direction, Math.PI / 2)}
            >
              <StudioIcon name="rotate" />
              {direction}
            </button>
          ))}
          <button
            type="button"
            aria-label="Точный поворот"
            title="Добавить угол поворота"
            aria-expanded={precise}
            disabled={locked}
            onClick={() => setPrecise(!precise)}
          >
            <StudioIcon name="tune" />
          </button>
          {selected && (
            <button type="button" onClick={onSettings} title="Открыть свойства предмета">
              <StudioIcon name="measure" />
              Свойства
            </button>
          )}
          {slope !== undefined && (
            <output
              className="studio-field-slope"
              title="Уклон относительно основания детали"
              aria-label="Наклон поверхности"
            >
              <StudioIcon name="measure" /> <b>{massFormat.format(slope)}°</b>
            </output>
          )}
        </div>
        {expanded && (
          <>
            <div className="studio-card-coordinates">
              {(['xMeters', 'yMeters'] as const).map((key, i) => (
                <RoboticsNumberField
                  key={key}
                  label={i ? 'Y, см' : 'X, см'}
                  value={studioAxis(field, key).read(center[key])}
                  min={studioAxis(field, key).min}
                  max={studioAxis(field, key).max}
                  step={0.1}
                  disabled={locked}
                  onCommit={(value) =>
                    apply({
                      ...item,
                      center: { ...center, [key]: studioAxis(field, key).write(value) },
                    })
                  }
                />
              ))}
              <RoboticsNumberField
                label="Z, см"
                value={100 * (selected?.baseHeightMeters ?? item.baseHeightMeters ?? floor)}
                min={0}
                max={item.kind === 'wall' ? 100 : 300}
                step={0.1}
                disabled={locked || !spatial}
                onCommit={(value) => apply({ ...item, baseHeightMeters: value / 100 })}
              />
            </div>
            <div className="studio-card-precise">
              <label>
                Ось поворота
                <select
                  aria-label="Ось точного поворота"
                  value={activeAxis}
                  disabled={locked || !spatial}
                  onChange={(e) => setAxis(e.currentTarget.value as TurnAxis)}
                >
                  {spatial && (
                    <>
                      <option>X</option>
                      <option>Y</option>
                    </>
                  )}
                  <option>Z</option>
                </select>
              </label>
              <RoboticsNumberField
                key={activeAxis}
                label="Угол, °"
                min={-360}
                max={360}
                step={1}
                value={(rotation * 180) / Math.PI}
                disabled={locked}
                onCommit={(value) =>
                  onOrient({ ...angles, [component]: wrapTurn((value * Math.PI) / 180) })
                }
              />
              {variants.length > 1 && (
                <label className="studio-card-variant">
                  Вариант предмета
                  <select
                    aria-label="Вариант предмета"
                    disabled={locked}
                    value={item.id}
                    onChange={(event) => {
                      const chosen = variants.find((c) => c.id === event.currentTarget.value);
                      if (chosen) apply({ ...item, ...chosen, fixed });
                    }}
                  >
                    {variants.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          </>
        )}
        {(massOpen || expanded) && (
          <div className="studio-mass-inputs">
            <label>
              Масса
              <select
                aria-label="Расчёт массы"
                value={massMode}
                disabled={locked}
                onChange={(e) =>
                  configure({ massMode: e.currentTarget.value === 'manual' ? 'manual' : 'auto' })
                }
              >
                <option value="auto">{editable ? 'По материалу' : 'По образцу'}</option>
                <option value="manual">Вручную</option>
              </select>
            </label>
            <RoboticsNumberField
              label="Масса, г"
              value={mass * 1000}
              min={item.kind === 'ball' ? 1 : 0.1}
              max={item.kind === 'wall' ? 30000 : 5000}
              step={0.1}
              disabled={locked || massMode !== 'manual'}
              onCommit={(value) => configure({ massMode: 'manual' }, value / 1000)}
            />
            {editable &&
              massMode === 'auto' &&
              (finish.material === 'plastic' ||
                finish.material === 'paper' ||
                finish.material === 'pvc') && (
                <>
                  <RoboticsNumberField
                    label="Стенка, мм"
                    min={0.5}
                    max={30}
                    step={0.5}
                    disabled={locked}
                    value={finish.shellMm ?? 2}
                    onCommit={(shellMm) => configure({ shellMm, massMode: 'auto' })}
                  />
                  {finish.material === 'plastic' && (
                    <RoboticsNumberField
                      label="Заполнение, %"
                      min={0}
                      max={100}
                      step={5}
                      disabled={locked}
                      value={finish.infillPercent ?? 20}
                      onCommit={(infillPercent) => configure({ infillPercent, massMode: 'auto' })}
                    />
                  )}
                </>
              )}
            <label>
              Цвет
              <input
                type="color"
                aria-label="Цвет предмета"
                disabled={locked}
                value={finish.color}
                onChange={(e) => configure({ color: e.currentTarget.value })}
              />
            </label>
            <small>
              {massMode === 'manual'
                ? 'При смене размера масса сохранится.'
                : editable
                  ? 'Оценка по форме и материалу.'
                  : 'Масса готового образца.'}
            </small>
          </div>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
      {precise && !locked && (
        <FieldRotationDialog
          initialAxis={activeAxis}
          onTilt={spatial ? turn : undefined}
          onPreview={(direction, delta) =>
            onPreview(delta === null ? null : relativeFieldTurn(angles, direction, delta))
          }
          onClose={() => setPrecise(false)}
          onApply={(degrees) => turn('Z', (degrees * Math.PI) / 180)}
        />
      )}
      {selected ? (
        <footer>
          <span>
            {locked
              ? 'Положение защищено'
              : editable
                ? 'Размеры — за маркеры'
                : item.kind === 'ball'
                  ? 'Размер стандартного предмета'
                  : 'Поворот — кнопками 90°'}
          </span>
          <button
            type="button"
            aria-label="Копировать предмет"
            title="Копировать (Ctrl+C)"
            onClick={onCopy}
          >
            <StudioIcon name="copy" />
          </button>
          <button
            type="button"
            aria-label="Вставить из буфера"
            title="Вставить из буфера (Ctrl+V)"
            disabled={!onPaste}
            onClick={onPaste}
          >
            <StudioIcon name="paste" />
          </button>
          <button
            type="button"
            aria-label="Создать копию на поле"
            title="Дублировать"
            onClick={onDuplicate}
          >
            <FieldPanelIcon name="duplicate" />
          </button>
          <button
            type="button"
            aria-label="Убрать с поля"
            title="Удалить"
            disabled={locked}
            onClick={onRemove}
          >
            <FieldPanelIcon name="remove" />
          </button>
        </footer>
      ) : (
        <footer>
          <button type="button" className="studio-place-object" onClick={onPlace}>
            <span aria-hidden="true">＋</span>Поставить на поле
          </button>
        </footer>
      )}
    </aside>
  );
}
