import { useEffect, useRef, useState } from 'react';
import { fittingLabels, type Fitting } from './studio-fittings';
import type { StudioRoverPreset, StudioRoverSettings } from './studio-rover';
import './studio-fittings.css';

const axes = ['x', 'y', 'z'] as const;
const types = Object.keys(fittingLabels) as Fitting['type'][];
function nextFitting(fittings: readonly Fitting[], type: Fitting['type']): Fitting {
  let index = 1;
  while (fittings.some((item) => item.id === 'm3-' + index)) index++;
  let x = 0,
    z = 0;
  // Eight rows on a 12 mm pitch fit both chassis envelopes.
  for (let n = 0; n < 64; n++) {
    x = ((n % 8) - 3.5) * 12;
    z = (Math.floor(n / 8) - 3.5) * 12;
    if (!fittings.some((item) => item.x === x && item.z === z)) break;
  }
  return { id: 'm3-' + index, type, x, y: 0, z };
}

function FittingEditor({
  item,
  model,
  disabled,
  onSave,
  onRemove,
}: {
  item: Fitting;
  model: StudioRoverPreset;
  disabled: boolean;
  onSave: (next: Fitting) => void;
  onRemove: () => void;
}) {
  const [values, setValues] = useState({ x: String(item.x), y: String(item.y), z: String(item.z) });
  const [type, setType] = useState(item.type);
  const x = Number(values.x),
    y = Number(values.y),
    z = Number(values.z);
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
        if (valid && !disabled) onSave({ ...item, type, x, y, z });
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
      {!valid && (
        <small role="alert">
          {model === 'round' ? 'Радиус до 76 мм.' : 'X от −70 до 70, Z от −96 до 96 мм.'} Y от −100
          до 200 мм.
        </small>
      )}
      <div className="studio-fitting-row">
        <button type="submit" disabled={!valid || disabled}>
          Применить
        </button>
        <button type="button" disabled={disabled} onClick={onRemove} aria-label="Удалить крепёж">
          Удалить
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
  onSelect,
  onChange,
}: {
  model: StudioRoverPreset;
  settings: StudioRoverSettings | undefined;
  selected: string | null;
  disabled: boolean;
  onSelect: (slot: string | null) => void;
  onChange: (next: StudioRoverSettings) => void;
}) {
  const fittings = settings?.fittings ?? [];
  const active = fittings.find((item) => item.id === selected);
  const [kind, setKind] = useState<Fitting['type']>('screw8');
  const panel = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (active && panel.current) {
      panel.current.open = true;
      panel.current.scrollIntoView?.({ block: 'nearest' });
    }
  }, [active?.id]);
  const noChassis = settings?.parts?.chassis === null;
  return (
    <details className="studio-fittings" ref={panel}>
      <summary>Крепёж M3 · {fittings.length} из 64</summary>
      <fieldset disabled={disabled}>
        <div className="studio-fitting-row">
          <select
            aria-label="Новый крепёж"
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
            disabled={noChassis || fittings.length >= 64}
            aria-label="Добавить крепёж"
            onClick={() => {
              const item = nextFitting(fittings, kind);
              onChange({ ...settings, fittings: [...fittings, item] });
              onSelect(item.id);
            }}
          >
            + Добавить
          </button>
        </div>
        {noChassis && <small>Установите шасси для крепежа.</small>}
        {fittings.length > 0 && (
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
            key={JSON.stringify(active)}
            item={active}
            model={model}
            disabled={disabled}
            onSave={(next) =>
              onChange({
                ...settings,
                fittings: fittings.map((item) => (item.id === active.id ? next : item)),
              })
            }
            onRemove={() => {
              const next = fittings.filter((item) => item.id !== active.id);
              onChange({ ...settings, fittings: next });
              onSelect(next[0]?.id ?? null);
            }}
          />
        )}
      </fieldset>
    </details>
  );
}
