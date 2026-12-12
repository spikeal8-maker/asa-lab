import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { StudioAssemblyViewport } from './studio-assembly-model';
import { fittingConflict, type FittingMount } from './studio-fitting-mounts';
import { fittingLabels, type Fitting } from './studio-fittings';
import './studio-mount-overlay.css';

interface Props {
  viewer: StudioAssemblyViewport;
  item: Fitting;
  fittings: readonly Fitting[];
  mounts: readonly FittingMount[];
  onCancel: () => void;
  onConfirm: (next: Fitting) => void;
}

export function StudioMountOverlay({ viewer, item, fittings, mounts, onCancel, onConfirm }: Props) {
  const markers = useRef<(HTMLButtonElement | null)[]>([]);
  const [height, setHeight] = useState(String(item.y));
  const [index, setIndex] = useState<number | null>(null);
  const y = Number(height);
  const valid = height !== '' && Number.isFinite(y) && y >= -100 && y <= 200;
  const moving = fittings.some((part) => part.id === item.id);
  const blocked = useMemo(
    () =>
      mounts.map(({ x, z }) => fittingConflict(fittings, { x, y, z, type: item.type }, item.id)),
    [mounts, fittings, y, item],
  );
  const preview = useMemo(() => {
    if (index === null || !valid || blocked[index] || !mounts[index]) return undefined;
    const { x, z } = mounts[index];
    return { ...item, x, y, z };
  }, [index, valid, blocked, mounts, item, y]);
  useLayoutEffect(
    () =>
      viewer.watchMounts(mounts, preview, (i, x, y, visible) => {
        const el = markers.current[i];
        if (!el) return;
        el.style.visibility = visible ? 'visible' : 'hidden';
        if (visible) {
          el.style.left = x + '%';
          el.style.top = y + '%';
        }
      }),
    [viewer, mounts, preview],
  );
  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }
    }
    document.addEventListener('keydown', escape, true);
    return () => document.removeEventListener('keydown', escape, true);
  }, [onCancel]);

  const names = mounts.map(
    ({ label, x, z }, i) =>
      label +
      ' · X ' +
      x +
      ' · Z ' +
      z +
      (blocked[i] ? ' · занято №' + blocked[i].id.slice(3) : ''),
  );
  const free = blocked.filter((part) => !part).length;
  return (
    <div role="group" aria-label="Монтаж крепежа" className="studio-mount-overlay">
      <div className="studio-mount-title">
        <strong>{fittingLabels[item.type]}</strong>
        <span role="status">
          {!valid
            ? 'Высота от −100 до 200 мм'
            : index !== null && blocked[index]
              ? 'Пересечение с №' + blocked[index].id.slice(3)
              : free
                ? 'Свободно ' + free + ' из ' + mounts.length
                : 'Измените высоту'}
        </span>
      </div>
      {mounts.map((_, i) => (
        <button
          type="button"
          className="studio-mount-dot"
          key={i}
          data-mount-index={i}
          ref={(node) => {
            markers.current[i] = node;
          }}
          title={names[i]}
          aria-label={'Отверстие ' + (i + 1) + ' · ' + names[i]}
          aria-pressed={i === index}
          disabled={!valid || !!blocked[i]}
          onClick={() => setIndex(i)}
        />
      ))}
      <div className="studio-mount-controls">
        <select
          aria-label="Место крепления на модели"
          value={index ?? ''}
          onChange={(e) => setIndex(Number(e.target.value))}
        >
          <option value="" disabled>
            Выберите отверстие
          </option>
          {names.map((name, i) => (
            <option key={i} value={i} disabled={!valid || !!blocked[i]}>
              {name}
            </option>
          ))}
        </select>
        <label>
          Y, мм{' '}
          <input
            type="number"
            aria-label="Высота крепежа, мм"
            value={height}
            step="any"
            min={-100}
            max={200}
            onChange={(e) => setHeight(e.target.value)}
          />
        </label>
        <button type="button" onClick={onCancel}>
          Отмена
        </button>
        <button
          type="button"
          className="studio-mount-confirm"
          disabled={!preview}
          onClick={() => preview && onConfirm(preview)}
        >
          {moving ? 'Перенести' : 'Установить'}
        </button>
      </div>
    </div>
  );
}
