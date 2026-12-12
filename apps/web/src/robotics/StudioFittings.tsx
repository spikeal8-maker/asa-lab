import { useEffect, useRef, useState } from 'react';
import {
  availableMounts,
  fittingConflict,
  fittingMounts,
  nearestMount,
  nextMount,
  type FittingMount,
} from './studio-fitting-mounts';
import { fittingLabels, type Fitting } from './studio-fittings';
import type { StudioRoverPreset, StudioRoverSettings } from './studio-rover';
import './studio-fittings.css';

const axes = ['x', 'y', 'z'] as const;
const types = Object.keys(fittingLabels) as Fitting['type'][];
function nextFitting(
  fittings: readonly Fitting[],
  type: Fitting['type'],
  mount?: FittingMount,
): Fitting {
  let index = 1;
  while (fittings.some((item) => item.id === 'm3-' + index)) index++;
  return { id: 'm3-' + index, type, x: mount?.x ?? 0, y: 0, z: mount?.z ?? 0 };
}

function FittingEditor({
  item,
  model,
  mounts,
  fittings,
  creating,
  disabled,
  onPlace,
  onSave,
  onRemove,
}: {
  item: Fitting;
  model: StudioRoverPreset;
  mounts: readonly FittingMount[];
  fittings: readonly Fitting[];
  creating: boolean;
  disabled: boolean;
  onPlace?: ((item: Fitting) => void) | undefined;
  onSave: (next: Fitting) => void;
  onRemove: () => void;
}) {
  const [values, setValues] = useState({
    x: creating ? '' : String(item.x),
    y: String(item.y),
    z: creating ? '' : String(item.z),
  });
  const [type, setType] = useState(item.type);
  const x = Number(values.x),
    y = Number(values.y),
    z = Number(values.z);
  const available = availableMounts(mounts, fittings, type, y, item.id);
  const nearest = values.x && values.z ? nearestMount(available, x, z) : undefined;
  const aligned = nearest && nearest.x === x && nearest.z === z;
  const snap = (mount: FittingMount) =>
    setValues({ ...values, x: String(mount.x), z: String(mount.z) });
  const conflict = fittingConflict(fittings, { x, y, z, type }, item.id);
  const valid =
    axes.every((axis) => values[axis] !== '' && Number.isFinite(Number(values[axis]))) &&
    (model === 'round' ? Math.hypot(x, z) <= 76 : Math.abs(x) <= 70 && Math.abs(z) <= 96) &&
    y >= -100 &&
    y <= 200;
  return (
    <form
      className="studio-fitting-editor"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid && !disabled && !conflict) onSave({ ...item, type, x, y, z });
      }}
    >
      <select
        aria-label="Тип выбранного крепежа"
        value={type}
        onChange={(event) => setType(event.target.value as Fitting['type'])}
      >
        {types.map((kind) => (
          <option key={kind} value={kind}>
            {fittingLabels[kind]}
          </option>
        ))}
      </select>
      {mounts.length > 0 && (
        <div className="studio-fitting-mount">
          <div className="studio-fitting-row">
            <span>Отверстия M3 · {mounts.length}</span>
            <button
              type="button"
              disabled={!nearest || aligned}
              onClick={() => nearest && snap(nearest)}
            >
              К ближайшему
            </button>
          </div>
          <select
            aria-label="Отверстие шасси"
            value={aligned ? mounts.indexOf(nearest) : ''}
            onChange={(event) => snap(mounts[Number(event.target.value)])}
          >
            <option value="" disabled>
              Свободное размещение
            </option>
            {mounts.map((mount, index) => (
              <option key={index} value={index} disabled={!available.includes(mount)}>
                {mount.label} · X {mount.x} · Z {mount.z}
                {!available.includes(mount) && ' · занято'}
              </option>
            ))}
          </select>
          <small>
            {available.length
              ? 'Выберите отверстие или введите X и Z вручную. Высота Y сохраняется.'
              : 'На этой высоте нет свободных отверстий. Измените Y или задайте X и Z вручную.'}
          </small>
        </div>
      )}
      {onPlace && !creating && mounts.length > 0 && (
        <button
          type="button"
          aria-label="Перенести крепёж на модели"
          disabled={disabled || !values.y || !Number.isFinite(y) || y < -100 || y > 200}
          onClick={() => onPlace({ ...item, type, y })}
        >
          Перенести в 3D
        </button>
      )}
      <div className="studio-fitting-axes">
        {axes.map((axis) => (
          <label key={axis}>
            {axis.toUpperCase()}, мм
            <input
              type="number"
              step="any"
              required
              value={values[axis]}
              onChange={(event) => setValues({ ...values, [axis]: event.target.value })}
            />
          </label>
        ))}
      </div>
      <small>От центра верхней грани шасси. X вправо, Y вверх, Z назад.</small>
      {valid && conflict && (
        <small role="alert">
          Пересечение с крепежом №{conflict.id.slice(3)}. Измените высоту или место.
        </small>
      )}
      {!valid && (!creating || (values.x && values.z)) && (
        <small role="alert">
          {model === 'round' ? 'Радиус до 76 мм.' : 'X от −70 до 70, Z от −96 до 96 мм.'} Y от −100
          до 200 мм.
        </small>
      )}
      <div className="studio-fitting-row">
        <button type="submit" disabled={!valid || disabled || !!conflict}>
          Применить
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={onRemove}
          aria-label={creating ? 'Отменить добавление' : 'Удалить крепёж'}
        >
          {creating ? 'Отмена' : 'Удалить'}
        </button>
      </div>
    </form>
  );
}

export function StudioFittings({
  model,
  settings,
  selected,
  disabled,
  onPlace,
  onSelect,
  onChange,
}: {
  model: StudioRoverPreset;
  settings: StudioRoverSettings | undefined;
  selected: string | null;
  disabled: boolean;
  onPlace?: ((item: Fitting) => void) | undefined;
  onSelect: (slot: string | null) => void;
  onChange: (next: StudioRoverSettings) => void;
}) {
  const fittings = settings?.fittings ?? [];
  const noChassis = settings?.parts?.chassis === null;
  const [pending, setDraft] = useState<Fitting | null>(null);
  const draft =
    noChassis || fittings.length >= 64 || fittings.some((item) => item.id === pending?.id)
      ? null
      : pending;
  const active = draft ?? fittings.find((item) => item.id === selected);
  const [kind, setKind] = useState<Fitting['type']>('screw8');
  const panel = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (active && panel.current) {
      panel.current.open = true;
      panel.current.scrollIntoView?.({ block: 'nearest' });
    }
  }, [active?.id]);
  const mounts = fittingMounts(model, settings);
  const suggested = nextMount(mounts, fittings, kind);
  function add(item: Fitting) {
    onChange({ ...settings, fittings: [...fittings, item] });
    onSelect(item.id);
    setDraft(null);
  }
  return (
    <details className="studio-fittings" ref={panel}>
      <summary>Крепёж M3 · {fittings.length} из 64</summary>
      <fieldset disabled={disabled}>
        <div className="studio-fitting-row">
          <select
            aria-label="Новый крепёж"
            disabled={!!draft}
            value={kind}
            onChange={(event) => setKind(event.target.value as Fitting['type'])}
          >
            {types.map((type) => (
              <option key={type} value={type}>
                {fittingLabels[type]}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={noChassis || !!draft || fittings.length >= 64}
            aria-label="Добавить крепёж"
            onClick={() => {
              const item = nextFitting(fittings, kind, suggested);
              if (suggested) add(item);
              else setDraft(item);
            }}
          >
            + Добавить
          </button>
        </div>
        {onPlace && !draft && mounts.length > 0 && (
          <button
            type="button"
            aria-label="Разместить крепёж на модели"
            className="studio-fit-place"
            disabled={fittings.length >= 64}
            onClick={() => onPlace(nextFitting(fittings, kind, suggested))}
          >
            Выбрать место в 3D
          </button>
        )}
        {settings?.explode && !noChassis ? (
          <small>Для установки в 3D выключите «Разнести сборку».</small>
        ) : null}
        {noChassis && <small>Установите шасси для крепежа.</small>}
        {!noChassis && !draft && !suggested && fittings.length < 64 && (
          <small>
            На высоте 0 мм все отверстия заняты. При добавлении выберите другое положение.
          </small>
        )}
        {fittings.length > 0 && !draft && (
          <select
            aria-label="Экземпляр крепежа"
            value={active?.id ?? ''}
            onChange={(event) => onSelect(event.target.value || null)}
          >
            <option value="">Выберите крепёж</option>
            {fittings.map((item) => (
              <option key={item.id} value={item.id}>
                №{item.id.slice(3)} · {fittingLabels[item.type]}
              </option>
            ))}
          </select>
        )}
        {active && (
          <FittingEditor
            key={JSON.stringify([active, !!draft])}
            item={active}
            model={model}
            mounts={mounts}
            fittings={fittings}
            creating={!!draft}
            disabled={disabled}
            onPlace={onPlace}
            onSave={
              draft
                ? add
                : (next) =>
                    onChange({
                      ...settings,
                      fittings: fittings.map((item) => (item.id === active.id ? next : item)),
                    })
            }
            onRemove={
              draft
                ? () => setDraft(null)
                : () => {
                    const next = fittings.filter((item) => item.id !== active.id);
                    onChange({ ...settings, fittings: next });
                    onSelect(next[0]?.id ?? null);
                  }
            }
          />
        )}
      </fieldset>
    </details>
  );
}
