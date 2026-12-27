import { useState } from 'react';
import { FieldPanelIcon } from './FieldPanelIcon';
import { StudioIcon } from './StudioIcon';
import { RoboticsNumberField } from './RoboticsNumberField';
import type { FieldMarking } from './studio-marking';
import type { RoboticsFieldDecoration } from '@asa-lab/robotics/world-document';

export function StudioMarkCard({
  marking,
  onChange,
  onClose,
  onMore,
  onCopy,
  onPaste,
  onDuplicate,
  onRemove,
  onRotate,
}: {
  marking: FieldMarking;
  onChange: (value: FieldMarking) => boolean;
  onClose: () => void;
  onMore: () => void;
  onCopy: () => void;
  onPaste: (() => void) | undefined;
  onDuplicate: () => void;
  onRemove: () => void;
  onRotate: () => void;
}) {
  const [info, setInfo] = useState(false);
  const visual = marking.type === 'visual' ? marking.visual : undefined;
  const lines = marking.type === 'paint' ? marking.marks : [];
  const first = lines[0];
  const text = visual?.kind === 'text';
  const title = text
    ? 'Надпись'
    : visual?.kind === 'circle'
      ? 'Круг'
      : visual
        ? 'Прямоугольник'
        : first?.kind === 'area'
          ? 'Область'
          : first?.kind === 'curve'
            ? 'Плавный поворот'
            : lines.length > 1
              ? 'Фрагмент трассы'
              : 'Нарисованная линия';
  const patch = (values: Partial<RoboticsFieldDecoration>) =>
    !!visual && onChange({ type: 'visual', visual: { ...visual, ...values } });
  const color = visual?.strokeColor ?? first!.color;
  const paint = (value: string) =>
    visual
      ? patch({ strokeColor: value })
      : onChange({ type: 'paint', marks: lines.map((m) => ({ ...m, color: value })) });
  const colorLabel = text ? 'Цвет надписи' : visual ? 'Цвет контура' : 'Цвет линии';
  return (
    <aside
      className="studio-object-card studio-mark-card"
      aria-label={title}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <header>
        <strong>{title}</strong>
        <button
          type="button"
          aria-label="О разметке"
          title="О разметке"
          aria-pressed={info}
          onClick={() => setInfo(!info)}
        >
          <StudioIcon name="info" />
        </button>
        <button type="button" title="Свойства" aria-label="Свойства" onClick={onMore}>
          <StudioIcon name="measure" />
        </button>
        <button type="button" aria-label="Закрыть карточку разметки" onClick={onClose}>
          ×
        </button>
      </header>
      <div className="studio-mark-inputs">
        {text && (
          <label className="studio-mark-text">
            Текст
            <input
              aria-label="Текст надписи"
              maxLength={120}
              key={visual.text}
              defaultValue={visual.text}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  e.currentTarget.value = visual.text ?? '';
                  e.currentTarget.blur();
                }
              }}
              onBlur={(e) => {
                const next = e.currentTarget.value.trim();
                if (!next || next === visual.text || !patch({ text: next }))
                  e.currentTarget.value = visual.text ?? '';
              }}
            />
          </label>
        )}
        {visual && (
          <RoboticsNumberField
            label="Высота, см"
            min={2}
            max={text ? 30 : 1000}
            step={1}
            value={visual.heightMeters * 100}
            onCommit={(value) => {
              const h = value / 100;
              const w =
                visual.kind === 'circle'
                  ? h
                  : text
                    ? (h * visual.widthMeters) / visual.heightMeters
                    : visual.widthMeters;
              return patch({
                heightMeters: h,
                widthMeters: w,
                xMeters: visual.xMeters + (visual.widthMeters - w) / 2,
                yMeters: visual.yMeters + (visual.heightMeters - h) / 2,
              });
            }}
          />
        )}
        {visual && visual.kind !== 'circle' && (
          <RoboticsNumberField
            label="Поворот, °"
            min={-3600}
            max={3600}
            step={15}
            value={((visual.rotationRadians ?? 0) * 180) / Math.PI}
            onCommit={(value) => {
              const a = (value * Math.PI) / 180;
              return patch({ rotationRadians: Math.atan2(Math.sin(a), Math.cos(a)) });
            }}
          />
        )}
        {first && first.kind !== 'area' && (
          <RoboticsNumberField
            label="Толщина, мм"
            min={lines.every((m) => m.kind === 'line' && m.groupId) ? 3 : 5}
            max={200}
            step={1}
            value={first.widthMeters * 1000}
            onCommit={(value) =>
              onChange({
                type: 'paint',
                marks: lines.map((m) =>
                  m.kind === 'area' ? m : { ...m, widthMeters: value / 1000 },
                ),
              })
            }
          />
        )}
        {first && first.kind !== 'area' && (
          <button
            type="button"
            onClick={onRotate}
            title="Повернуть в плоскости поля"
            aria-label="Повернуть разметку на 90°"
          >
            <StudioIcon name="rotate" />
            90°
          </button>
        )}
      </div>
      <div className="studio-mark-ink" role="group" aria-label={colorLabel}>
        <input
          type="color"
          aria-label={colorLabel}
          title={colorLabel}
          value={color}
          onChange={(e) => paint(e.currentTarget.value)}
        />
        {(
          [
            ['#29343d', 'Графит'],
            ['#ffffff', 'Белый'],
            ['#2364d5', 'Синий'],
            ['#d43649', 'Красный'],
            ['#138458', 'Зелёный'],
            ['#f5ba31', 'Жёлтый'],
          ] as const
        ).map(([v, name]) => (
          <button
            key={v}
            title={name}
            aria-label={name}
            aria-pressed={color.toLowerCase() === v}
            type="button"
            onClick={() => paint(v)}
          >
            <span style={{ backgroundColor: v }} />
          </button>
        ))}
      </div>
      {info && (
        <p>
          {text
            ? 'Надпись служит пояснением. Датчики её не считывают.'
            : visual
              ? 'Изменяйте размер за углы. Удерживайте Shift для сохранения пропорций.'
              : 'Датчики считывают разметку. Потяните за линию, чтобы переместить её целиком.'}
        </p>
      )}
      <footer>
        <span>{lines.length > 1 ? lines.length + ' штр.' : visual ? 'За углы' : 'За линию'}</span>
        <button
          type="button"
          title="Копировать (Ctrl+C)"
          aria-label="Копировать разметку"
          onClick={onCopy}
        >
          <StudioIcon name="copy" />
        </button>
        <button
          type="button"
          title="Вставить (Ctrl+V)"
          aria-label="Вставить разметку"
          disabled={!onPaste}
          onClick={onPaste}
        >
          <StudioIcon name="paste" />
        </button>
        <button
          type="button"
          title="Дублировать (Ctrl+D)"
          aria-label="Дублировать разметку"
          onClick={onDuplicate}
        >
          <FieldPanelIcon name="duplicate" />
        </button>
        <button type="button" title="Удалить" aria-label="Удалить разметку" onClick={onRemove}>
          <FieldPanelIcon name="remove" />
        </button>
      </footer>
    </aside>
  );
}
