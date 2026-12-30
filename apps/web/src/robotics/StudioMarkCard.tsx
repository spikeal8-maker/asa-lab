import { studioAxis } from './studio-field-frame';
import { useState } from 'react';
import { FieldPanelIcon } from './FieldPanelIcon';
import { StudioIcon } from './StudioIcon';
import { FieldRotationDialog, revealFieldHelp } from './StudioPanels';
import { RoboticsNumberField } from './RoboticsNumberField';
import { transformTile, type FieldMarking } from './studio-marking';
import type { RoboticsFieldDecoration } from '@asa-lab/robotics/world-document';

export function StudioMarkCard({
  field,
  tileSize,
  onPlace,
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
  field: { widthMeters: number; heightMeters: number };
  tileSize: number;
  onPlace?: () => void;
  marking: FieldMarking;
  onChange: (value: FieldMarking) => boolean;
  onClose: () => void;
  onMore?: () => void;
  onCopy?: () => void;
  onPaste?: (() => void) | undefined;
  onDuplicate?: () => void;
  onRemove?: () => void;
  onRotate?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [precise, setPrecise] = useState(false);
  const [info, setInfo] = useState(false);
  const visual = marking.type === 'visual' ? marking.visual : undefined;
  const lines = marking.type === 'paint' ? marking.marks : [];
  const first = lines[0];
  const tile =
    first &&
    first.kind !== 'area' &&
    first.groupId &&
    (first.tileWidthMeters !== undefined ||
      first.backingMeters !== undefined ||
      first.label === 'Плитка трассы');
  const locked = lines.some((m) => m.editLocked);
  const inverse = lines.some((m) => !!m.backingMeters);
  const resize = (patch: Parameters<typeof transformTile>[2]) =>
    onChange({ type: 'paint', marks: transformTile(lines, tileSize, patch) });
  const turn = (degrees: number) =>
    !locked && resize({ heading: (first?.tileHeadingRadians ?? 0) + (degrees * Math.PI) / 180 });
  const text = visual?.kind === 'text';
  const title = tile
    ? 'Плитка трассы'
    : text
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
      data-tile={!!tile}
      data-expanded={expanded}
      data-stamp-draft={!!onPlace}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <header>
        <strong>{title}</strong>
        {(tile || locked) && (
          <button
            type="button"
            aria-label={tile ? 'Защитить положение плитки' : 'Разблокировать разметку'}
            aria-pressed={locked}
            onClick={() =>
              onChange({
                type: 'paint',
                marks: lines.map((m) => ({ ...m, editLocked: !locked })),
              })
            }
          >
            <StudioIcon name={locked ? 'lock' : 'unlock'} />
          </button>
        )}
        {tile && (
          <button
            type="button"
            aria-label={expanded ? 'Уменьшить карточку' : 'Увеличить карточку'}
            onClick={() => setExpanded(!expanded)}
          >
            <StudioIcon name="expand" />
          </button>
        )}
        <button
          type="button"
          aria-label="О разметке"
          title="О разметке"
          aria-pressed={info}
          onClick={() => setInfo(!info)}
        >
          <StudioIcon name="info" />
        </button>
        {!onPlace && (
          <button type="button" title="Свойства" aria-label="Свойства" onClick={onMore}>
            <StudioIcon name="measure" />
          </button>
        )}
        <button type="button" aria-label="Закрыть карточку разметки" onClick={onClose}>
          ×
        </button>
      </header>
      <div className="studio-card-scroll">
        {info && (
          <section ref={revealFieldHelp} className="studio-card-help" aria-label="О разметке">
            <h3>Как использовать</h3>
            <p>
              {text
                ? 'Надпись служит пояснением. Датчики её не считывают.'
                : visual
                  ? 'Изменяйте размер за углы. Удерживайте Shift для сохранения пропорций.'
                  : tile
                    ? 'Датчики считывают линию и подложку. Колёса свободно проезжают по разметке. Замок защищает плитку целиком, в том числе от ластика.'
                    : 'Датчики считывают разметку. Потяните за линию, чтобы переместить её целиком.'}
            </p>
          </section>
        )}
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
          {tile && first.groupPivot && (
            <>
              <RoboticsNumberField
                label="Шир., см"
                min={10}
                max={100}
                step={1}
                value={(first.tileWidthMeters ?? first.backingMeters ?? tileSize) * 100}
                disabled={locked}
                onCommit={(v) => resize({ width: v / 100 })}
              />
              <RoboticsNumberField
                label="Длин., см"
                min={10}
                max={100}
                step={1}
                value={(first.tileDepthMeters ?? first.backingMeters ?? tileSize) * 100}
                disabled={locked}
                onCommit={(v) => resize({ depth: v / 100 })}
              />
              <label className="studio-tile-inverse">
                <input
                  type="checkbox"
                  aria-label="Белая линия"
                  checked={inverse}
                  onChange={(e) => resize({ inverse: e.currentTarget.checked })}
                />
                Белая линия
              </label>
              {expanded && (
                <>
                  <label>
                    Вариант плитки
                    <select
                      aria-label="Вариант плитки"
                      value={inverse ? 'white' : 'black'}
                      onChange={(e) => resize({ inverse: e.target.value === 'white' })}
                    >
                      <option value="black">Чёрная</option>
                      <option value="white">Белая</option>
                    </select>
                  </label>
                  {(['xMeters', 'yMeters'] as const).map((key, i) => (
                    <RoboticsNumberField
                      key={key}
                      label={i ? 'Y, см' : 'X, см'}
                      min={studioAxis(field, key).min}
                      max={studioAxis(field, key).max}
                      step={0.1}
                      disabled={locked}
                      value={studioAxis(field, key).read(first.groupPivot![key])}
                      onCommit={(v) =>
                        resize({
                          center: { ...first.groupPivot!, [key]: studioAxis(field, key).write(v) },
                        })
                      }
                    />
                  ))}
                  <RoboticsNumberField
                    label="Угол, °"
                    min={-360}
                    max={360}
                    step={1}
                    disabled={locked}
                    value={((first.tileHeadingRadians ?? 0) * 180) / Math.PI}
                    onCommit={(v) => resize({ heading: (v * Math.PI) / 180 })}
                  />
                </>
              )}
            </>
          )}
          {(!tile || expanded) && first && first.kind !== 'area' && (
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
            <div className={tile ? 'studio-tile-turns' : undefined}>
              <button
                type="button"
                disabled={locked}
                onClick={tile ? () => turn(90) : onRotate}
                title="Повернуть в плоскости поля"
                aria-label="Повернуть разметку на 90°"
              >
                <StudioIcon name="rotate" />
                90°
              </button>
              {tile && expanded && (
                <button
                  type="button"
                  aria-label="Точный поворот"
                  title="Точный поворот"
                  disabled={locked}
                  onClick={() => setPrecise(true)}
                >
                  <StudioIcon name="tune" />
                </button>
              )}
            </div>
          )}
        </div>
        {precise && tile && !locked && (
          <FieldRotationDialog
            onClose={() => setPrecise(false)}
            onApply={turn}
            onTilt={undefined}
          />
        )}
        {(!tile || expanded) && (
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
        )}
        {tile && expanded && (
          <p className="studio-tile-hint">
            {inverse ? 'Белая линия на тёмной подложке.' : 'Линия на прозрачной основе.'} Поворот и
            размер меняют всю плитку.
          </p>
        )}
      </div>
      <footer>
        {onPlace ? (
          <button type="button" className="studio-place-object" onClick={onPlace}>
            ＋ Поставить на поле
          </button>
        ) : (
          <>
            <span>
              {lines.length > 1 ? lines.length + ' штр.' : visual ? 'За углы' : 'За линию'}
            </span>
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
            <button
              type="button"
              title="Удалить"
              aria-label="Удалить разметку"
              disabled={locked}
              onClick={onRemove}
            >
              <FieldPanelIcon name="remove" />
            </button>
          </>
        )}
      </footer>
    </aside>
  );
}
