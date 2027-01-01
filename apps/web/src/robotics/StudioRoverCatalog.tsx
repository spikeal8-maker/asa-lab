import { kitBalance } from './studio-dynamics';
import { platformSettings } from './studio-axles';
import { alignStudioAxle, studioAxleError } from '@asa-lab/robotics/document';
import { StudioIcon } from './StudioIcon';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  CheckIcon,
  CloseIcon,
  DeleteIcon,
  FitIcon,
  MinusIcon,
  PlusIcon,
} from '../electronics/workbench-icons';
import type { StudioPartView } from './studio-assembly-model';
import { roverInspector, type StudioRoverSettings } from './studio-rover';
import { StudioPartInfo } from './StudioPartInfo';
import files from './assets/studio-fabrication/manifest.json';
import dimensions from './assets/studio-part-dimensions.json';
const sizes: Readonly<Record<string, string>> = dimensions;

type FileEntry = { filename: string; label: string; asset?: string };

const partFiles: Record<string, readonly FileEntry[]> = files;
const urls = import.meta.glob<string>('./assets/studio-fabrication/*.{stl,dxf,step,zip,asset}', {
  eager: true,
  import: 'default',
  query: '?url',
});

function downloads(id: string, chassis: string | null) {
  const author = chassis === 'chassis-user-platform' || chassis === 'chassis-user-platform-wide';
  const round = chassis === 'chassis-round-160';
  const oval = chassis === 'chassis-user-oval';
  const mounts = [
    (author || round) && id === 'sensor-hcsr04' && 'range-eye-holder-hcsr04-v7',
    (author || round) && id === 'sensor-ping3' && 'range-eye-holder-ping-v7',
    (author || round) && id === 'driver-l298n' && 'board-spacer-4-v7',
    author && id === 'caster-swivel-21' && 'caster-riser-user',
    (author || oval) && id === 'caster-ball' && 'caster-adapter-v5',
    (author || oval) && id === 'servo-sg90' && 'pusher-arm-v6',
    oval && id === 'servo-sg90' && 'servo-adapter-oval-v5',
  ];
  return [id, ...mounts].flatMap((key) => (key ? (partFiles[key] ?? []) : []));
}

const categories = [
  ['chassis', 'Шасси'],
  ['motor', 'Моторы'],
  ['wheel', 'Колёса'],
  ['electronics', 'Платы и АКБ'],
  ['sensor', 'Датчики'],
  ['support', 'Крепления'],
] as const;

// Battery packs stay in the component catalogue without a separate power control.
const componentSection = (category: string) => (category === 'battery' ? 'electronics' : category);

type Thumbnail = (
  id: string,
  canvas: HTMLCanvasElement,
  yaw?: number,
  view?: StudioPartView,
  zoom?: number,
) => void;

function PartPreview({
  id,
  thumbnail,
  large = false,
  controls = false,
}: {
  id: string;
  thumbnail: Thumbnail;
  large?: boolean;
  controls?: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; yaw: number } | null>(null);
  const defaultYaw = large ? (3 * Math.PI) / 2 : 0;
  const defaultZoom = large ? 0.69 : 1.04;
  const yaw = useRef(defaultYaw);
  const [view, setView] = useState<StudioPartView>('perspective');
  const [zoom, setZoom] = useState(defaultZoom);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    if (typeof IntersectionObserver === 'undefined') {
      const { width, height } = canvas.getBoundingClientRect();
      if (width > 0 && height > 0 && getComputedStyle(canvas).visibility === 'visible')
        thumbnail(id, canvas, yaw.current, view, zoom);
      return;
    }
    let visible = false;
    const render = () => {
      if (visible) thumbnail(id, canvas, yaw.current, view, zoom);
    };
    const visibility = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? false;
      render();
    });
    const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(render);
    visibility.observe(canvas);
    resize?.observe(canvas);
    return () => {
      visibility.disconnect();
      resize?.disconnect();
    };
  }, [id, thumbnail, view, zoom]);

  const preview = (
    <canvas
      ref={ref}
      className={large ? 'studio-rover-preview studio-rover-preview-large' : 'studio-rover-preview'}
      aria-hidden="true"
      onPointerDown={(event) => {
        if (!large || event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, yaw: yaw.current };
      }}
      onPointerMove={(event) => {
        if (!drag.current) return;
        yaw.current = drag.current.yaw + (event.clientX - drag.current.x) * 0.02;
        thumbnail(id, event.currentTarget, yaw.current, view, zoom);
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
    />
  );
  return controls ? (
    <>
      {preview}
      <div className="studio-part-view-tools" role="group" aria-label="Вид детали">
        {(
          [
            ['perspective', '3D'],
            ['top', 'Сверху'],
            ['bottom', 'Снизу'],
          ] as const
        ).map(([id, label]) => (
          <button type="button" key={id} onClick={() => setView(id)} aria-pressed={view === id}>
            {label}
          </button>
        ))}
        <button
          type="button"
          aria-label="Отдалить деталь"
          onClick={() => setZoom(Math.max(0.55, zoom / 1.2))}
        >
          <MinusIcon />
        </button>
        <button
          type="button"
          aria-label="Приблизить деталь"
          onClick={() => setZoom(Math.min(2.2, zoom * 1.2))}
        >
          <PlusIcon />
        </button>
        <button
          type="button"
          aria-label="Показать деталь целиком"
          onClick={() => {
            yaw.current = defaultYaw;
            setZoom(defaultZoom);
            setView('perspective');
            if (ref.current) thumbnail(id, ref.current, defaultYaw, 'perspective', defaultZoom);
          }}
        >
          <FitIcon />
        </button>
      </div>
    </>
  ) : (
    preview
  );
}

export function StudioRoverCatalog({
  model,
  settings,
  view,
  selectedSlot,
  partCardHost,
  categoryHost,
  onSelectSlot,
  onShowCatalog,
  onChange,
  onChangeModel,
  centerMass,
  onCenterMass,
  thumbnail,
  editingPlacement,
  onMovePart,
  snapMounts,
  onSnapMounts,
  search,
  setSearch,
}: {
  model: 'user' | 'round';
  settings: StudioRoverSettings | undefined;
  view: 'catalog' | 'assembly';
  selectedSlot: string | null;
  partCardHost?: HTMLElement | null;
  categoryHost?: HTMLElement | null;
  onSelectSlot: (slot: string | null) => void;
  onShowCatalog: () => void;
  onChange: (settings: StudioRoverSettings) => void;
  onChangeModel: (model: 'user' | 'round', chassis: string) => void;
  centerMass: boolean;
  onCenterMass: (visible: boolean) => void;
  thumbnail: Thumbnail;
  editingPlacement: boolean;
  onMovePart: () => void;
  snapMounts: boolean;
  onSnapMounts: (active: boolean) => void;
  search: string;
  setSearch: (text: string) => void;
}) {
  const [infoSlot, setInfoSlot] = useState<string | null>(null);
  const [collapsedSlot, setCollapsedSlot] = useState<string | null>(null);
  const [expandedSlot, setExpandedSlot] = useState<string | null>(null);
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    if (expandedSlot) card.current?.querySelector('button')?.focus();
  }, [expandedSlot]);
  const [detail, setDetail] = useState<string | null>(null);
  const [partNotice, setPartNotice] = useState<string>();
  const [category, setCategory] = useState<string>('chassis');
  const assembly = useMemo(() => {
    const info = roverInspector(model, platformSettings(settings));
    if (!settings?.parts?.drivePack && !settings?.liftKit) return info;
    const compatible = ({ id }: { id: string }) =>
      (!settings.parts?.drivePack || (id !== 'caster' && id !== 'casterRiser')) &&
      (!settings.liftKit || id !== 'servo');
    return {
      ...info,
      slots: info.slots.filter(compatible),
      issues: info.issues.filter((i) => compatible({ id: i.slot })),
    };
  }, [model, settings]);
  const balance = useMemo(() => kitBalance(model, settings), [model, settings]);
  const center = balance?.center ?? assembly.center;
  const series = model === 'round' ? 'n20' : 'tt';
  const catalog = Array.from(
    new Map(
      assembly.slots.flatMap(({ choices }) => choices.map((part) => [part.id, part] as const)),
    ).values(),
  );
  const chassis = assembly.slots.find(({ id }) => id === 'chassis')?.installed ?? null;
  const needle = search;
  const visible = catalog.filter(
    (part) =>
      !part.hidden &&
      (part.category !== 'chassis' ||
        ['chassis-user-platform-wide', 'chassis-round-160'].includes(part.id)) &&
      (needle
        ? [part.label, part.id, part.description].join(' ').toLocaleLowerCase('ru').includes(needle)
        : componentSection(part.category) === category),
  );
  const picked = assembly.slots.find((item) => item.id === selectedSlot);
  const pickedPart = picked?.choices.find((item) => item.id === picked.installed);
  useEffect(() => {
    if (!selectedSlot || !pickedPart) return;
    setCategory(componentSection(pickedPart.category));
    setSearch('');
    setDetail(null);
    setCollapsedSlot(null);
    setExpandedSlot(null);
    setInfoSlot(null);
  }, [selectedSlot, pickedPart?.category, setSearch]);
  const detailSlots =
    view === 'catalog' && detail
      ? assembly.slots.filter(({ choices }) => choices.some(({ id }) => id === detail))
      : [];
  const slot =
    detailSlots.length > 0
      ? (detailSlots.find(({ id }) => id === selectedSlot) ??
        detailSlots.find(({ choices }) =>
          choices.some(({ id, allowed }) => id === detail && allowed),
        ) ??
        detailSlots[0])
      : picked;
  const shown = slot?.choices.find(
    ({ id }) => id === (view === 'catalog' && detail ? detail : slot.installed),
  );
  const placement = slot && !detail ? assembly.placement(slot.id) : null;
  const availableFiles = shown ? downloads(shown.id, chassis) : [];

  function setPart(slotId: string, part: string | null) {
    if (slotId === 'chassis' && part === 'chassis-round-160' && model !== 'round') {
      onChangeModel('round', part);
      return;
    }
    if (slotId === 'chassis' && part === 'chassis-user-platform-wide' && model !== 'user') {
      onChangeModel('user', part);
      return;
    }
    onChange({ ...settings, parts: { ...settings?.parts, [slotId]: part } });
  }

  function place(next: NonNullable<StudioRoverSettings['placements']>[string]) {
    if (slot) onChange({ ...settings, placements: { ...settings?.placements, [slot.id]: next } });
  }

  const floatingCard = (view === 'assembly' || !detail) && shown && partCardHost;
  const axleError = studioAxleError(model, settings);
  const axleNotice = axleError && settings && (
    <div className="studio-axle-notice">
      <span role="alert">{axleError}</span>
      <button type="button" onClick={() => onChange(alignStudioAxle(model, settings))}>
        Выровнять приводы
      </button>
    </div>
  );
  const currentPreset = placement?.presets.find(
    (p) =>
      p.deck === placement.selected.deck &&
      (['x', 'z', 'y', 'rotation'] as const).every(
        (k) => Math.abs(p[k] - placement.selected[k]) < 0.00005,
      ),
  );
  const size = shown && (sizes[shown.id] || shown.spec);
  const installedLabel = floatingCard && slot?.installed === shown?.id ? shown?.label : undefined;
  useEffect(() => {
    setPartNotice(installedLabel);
    if (!installedLabel) return;
    const timeout = window.setTimeout(() => setPartNotice(undefined), 1800);
    return () => window.clearTimeout(timeout);
  }, [installedLabel, selectedSlot]);
  const placementControls = placement && (
    <fieldset className="studio-rover-placement">
      <legend>Размещение детали</legend>
      {placement.presets.length > 0 && (
        <label>
          Место
          <select
            aria-label="Место установки"
            value={currentPreset?.id ?? ''}
            onChange={(event) => {
              const preset = placement.presets.find(({ id }) => id === event.target.value);
              if (preset) {
                const { x, y, z, rotation, deck } = preset;
                place({ x, y, z, rotation, deck });
              }
            }}
          >
            <option value="" disabled>
              Своя позиция
            </option>
            {placement.presets.map(({ id, label }) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
      )}
      {placement.decks.length > 1 && (
        <label>
          Уровень
          <select
            aria-label="Уровень установки"
            value={placement.selected.deck}
            onChange={(event) => {
              const deck = placement.decks.find(({ id }) => id === event.target.value);
              if (deck) place({ ...placement.selected, deck: deck.id, y: 0 });
            }}
          >
            {placement.decks.map(({ id, label }) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
      )}
      {(editingPlacement || floatingCard) && (
        <div className="studio-rover-placement-coordinates">
          {(
            [
              ['x', placement.bounds.minX, placement.bounds.maxX],
              ['z', placement.bounds.minZ, placement.bounds.maxZ],
              ['y', placement.bounds.minY, placement.bounds.maxY],
            ] as const
          ).map(([axis, min, max]) => (
            <label key={axis}>
              {axis === 'y' ? 'Высота' : axis.toUpperCase()}, мм
              <input
                aria-label={axis.toUpperCase() + ', мм'}
                key={placement.selected[axis]}
                type="number"
                min={min * 1000}
                max={max * 1000}
                step="any"
                defaultValue={Math.round(placement.selected[axis] * 10000) / 10}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.currentTarget.blur();
                }}
                onBlur={(event) => {
                  const input = event.currentTarget;
                  const value = input.valueAsNumber / 1000;
                  if (!input.validity.valid || !Number.isFinite(value)) {
                    input.value = String(Math.round(placement.selected[axis] * 10000) / 10);
                  } else if (value !== Math.round(placement.selected[axis] * 10000) / 10 / 1000) {
                    place({ ...placement.selected, [axis]: value });
                  }
                }}
              />
            </label>
          ))}
          <label>
            Поворот, °
            <input
              key={placement.selected.rotation}
              type="number"
              step="any"
              min="-360"
              max="360"
              aria-label="Поворот детали, градусов"
              defaultValue={Math.round((placement.selected.rotation * 180) / Math.PI)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              onBlur={(e) => {
                const el = e.currentTarget,
                  value = el.valueAsNumber,
                  previous = Math.round((placement.selected.rotation * 180) / Math.PI);
                if (!el.validity.valid || !Number.isFinite(value)) el.value = String(previous);
                else if (value !== previous)
                  place({ ...placement.selected, rotation: (value * Math.PI) / 180 });
              }}
            />
          </label>
        </div>
      )}
      {floatingCard && (
        <>
          <label className="studio-placement-snap">
            <input
              type="checkbox"
              checked={snapMounts}
              onChange={(e) => onSnapMounts(e.currentTarget.checked)}
            />{' '}
            Привязка · 5 мм
          </label>
          <div className="studio-placement-actions">
            <button type="button" aria-pressed={editingPlacement} onClick={onMovePart}>
              <StudioIcon name="move" />
              Переместить
            </button>
            <button
              type="button"
              title="Вернуть исходное положение"
              aria-label="Вернуть исходное положение"
              onClick={() => {
                if (!slot) return;
                const placements = { ...settings?.placements };
                delete placements[slot.id];
                onChange({ ...settings, placements });
              }}
            >
              <StudioIcon name="rotate" />
            </button>
          </div>
        </>
      )}
    </fieldset>
  );
  const partFilesDisclosure = availableFiles.length > 0 && (
    <details>
      <summary>Файлы детали</summary>
      <ul className="studio-rover-file-list">
        {availableFiles.map(({ filename, label, asset }) => (
          <li key={filename}>
            <a
              href={urls['./assets/studio-fabrication/' + (asset ?? filename)]}
              download={filename}
            >
              Скачать {filename}
            </a>
            <small>{label}</small>
          </li>
        ))}
      </ul>
    </details>
  );
  const partDetail = shown && slot && (
    <div className="studio-rover-part-detail">
      <header>
        <h3 title={shown.label}>{shown.label}</h3>
        {floatingCard && (
          <div className="studio-part-card-actions">
            <button
              type="button"
              aria-label="Информация о детали"
              aria-pressed={infoSlot === slot.id}
              onClick={() => {
                setCollapsedSlot(null);
                setInfoSlot(infoSlot === slot.id ? null : slot.id);
              }}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="9" />
                <path d="M12 11v6m0-10v1" />
              </svg>
            </button>
            <button
              type="button"
              aria-label="Свернуть или раскрыть панель детали"
              aria-expanded={collapsedSlot !== slot.id}
              onClick={() => setCollapsedSlot(collapsedSlot === slot.id ? null : slot.id)}
            >
              <MinusIcon />
            </button>
            <button
              type="button"
              aria-label={expandedSlot === slot.id ? 'Уменьшить просмотр' : 'Увеличить просмотр'}
              aria-pressed={expandedSlot === slot.id}
              onClick={() => {
                setCollapsedSlot(null);
                setExpandedSlot(expandedSlot === slot.id ? null : slot.id);
              }}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                aria-hidden="true"
              >
                <path d="M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6" />
              </svg>
            </button>
            <button
              type="button"
              aria-label="Закрыть панель детали"
              onClick={() => {
                setExpandedSlot(null);
                setCollapsedSlot(null);
                setInfoSlot(null);
                onSelectSlot(null);
              }}
            >
              <CloseIcon />
            </button>
          </div>
        )}
      </header>
      {(!floatingCard || collapsedSlot !== slot.id) && (
        <>
          <PartPreview
            key={shown.id}
            id={shown.id}
            thumbnail={thumbnail}
            large
            controls={expandedSlot === slot.id}
          />
          {floatingCard && size && (
            <p className="studio-part-card-spec">
              <StudioIcon name="measure" /> {size}
            </p>
          )}
        </>
      )}
      {shown.description && !floatingCard && <p>{shown.description}</p>}
      {view === 'catalog' && !floatingCard && (
        <>
          {detailSlots.length > 1 && (
            <label>
              Место установки
              <select value={slot.id} onChange={(event) => onSelectSlot(event.target.value)}>
                {detailSlots.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {shown.id !== slot.installed && (
            <button
              type="button"
              disabled={!shown.allowed}
              onClick={() => setPart(slot.id, shown.id)}
            >
              Установить
            </button>
          )}
          {!shown.allowed && shown.reason && <p>{shown.reason}</p>}
        </>
      )}
      {view === 'assembly' && !floatingCard && (
        <button type="button" onClick={() => setPart(slot.id, null)}>
          Снять деталь
        </button>
      )}
      {!floatingCard && <StudioPartInfo id={shown.id} />}
      {!floatingCard && partFilesDisclosure}
    </div>
  );
  const categorySelect = (
    <label className="studio-rover-category-mobile">
      <select
        aria-label="Категории компонентов"
        value={category}
        onChange={(event) => {
          setSearch('');
          setCategory(event.currentTarget.value);
        }}
      >
        {categories.map(([id, label]) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <section className="studio-rover-catalog" aria-label="Компоненты робота">
      {!floatingCard && axleNotice}
      {view === 'assembly' && !slot && (
        <label className="studio-axle-select">
          Ведущие оси
          <select
            aria-label="Ведущие оси"
            value={settings?.parts?.drivePack ?? ''}
            onChange={(event) => {
              const parts = { ...settings?.parts };
              if (event.currentTarget.value) parts.drivePack = event.currentTarget.value;
              else delete parts.drivePack;
              onChange({ ...settings, parts });
            }}
          >
            <option value="">1 ось · 2 колеса и опора</option>
            <option value={series + '-4wd'}>2 оси · 4 колеса</option>
            <option value={series + '-6wd'}>3 оси · 6 колёс</option>
          </select>
          {balance && (
            <small>Динамика 3D · поворот бортами · шаг {model === 'round' ? 50 : 74} мм</small>
          )}
        </label>
      )}
      {view === 'assembly' && !slot && (
        <label className="studio-axle-select">
          Передний механизм
          <select
            aria-label="Передний механизм"
            value={settings?.liftKit ?? ''}
            onChange={(event) => {
              const next = { ...settings };
              if (event.currentTarget.value) next.liftKit = 'gripper';
              else delete next.liftKit;
              onChange(next);
            }}
          >
            <option value="">{model === 'user' ? 'Штатная сборка' : 'Без захвата'}</option>
            <option value="gripper">Складской захват</option>
          </select>
          {settings?.liftKit && (
            <small>
              Динамика 3D · ход 105 мм. Опустите губки, подведите к ящику и поднимите. При опоре
              груз освобождается.
            </small>
          )}
        </label>
      )}
      {view === 'catalog' && categoryHost && createPortal(categorySelect, categoryHost)}
      {view === 'assembly'
        ? !slot && (
            <ul className="studio-rover-slot-list">
              {assembly.slots.map((item) => {
                const installed = item.choices.find(({ id }) => id === item.installed);
                return (
                  <li key={item.id}>
                    <button type="button" onClick={() => onSelectSlot(item.id)}>
                      {installed && <PartPreview id={installed.id} thumbnail={thumbnail} />}
                      <span>
                        <small>{item.label}</small>
                        {installed?.label ?? 'Пусто'}
                      </span>
                    </button>
                    {installed && (
                      <button
                        type="button"
                        aria-label={'Снять: ' + item.label}
                        onClick={() => setPart(item.id, null)}
                      >
                        ×
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )
        : (!shown || floatingCard) && (
            <>
              {!categoryHost && categorySelect}
              <div
                className="studio-rover-categories"
                role="group"
                aria-label="Категории компонентов"
              >
                {categories.map(([id, label]) => (
                  <button
                    type="button"
                    key={id}
                    aria-pressed={!needle && category === id}
                    onClick={() => {
                      setSearch('');
                      setCategory(id);
                    }}
                  >
                    <StudioIcon name={id} />
                    {label}
                  </button>
                ))}
              </div>
              {visible.length > 0 ? (
                <ul className="studio-rover-card-list">
                  {visible.map((option) => (
                    <li key={option.id}>
                      <button
                        type="button"
                        aria-pressed={(detail ?? picked?.installed) === option.id}
                        onClick={() => {
                          onSelectSlot(null);
                          setDetail(option.id);
                        }}
                      >
                        <PartPreview id={option.id} thumbnail={thumbnail} />
                        <strong title={option.label}>{option.label}</strong>
                        {(sizes[option.id] || option.spec) && (
                          <small title={sizes[option.id] || option.spec}>
                            {sizes[option.id] || option.spec}
                          </small>
                        )}
                        {assembly.slots.some(({ installed }) => installed === option.id) && (
                          <span
                            className="studio-rover-installed-mark"
                            role="img"
                            aria-label="Установлено"
                          >
                            <CheckIcon width={14} height={14} />
                          </span>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p role="status">Детали не найдены</p>
              )}
            </>
          )}
      {slot && !(view === 'catalog' && floatingCard) && (
        <button
          type="button"
          className="studio-rover-back"
          onClick={() => {
            setDetail(null);
            onSelectSlot(null);
          }}
        >
          {view === 'catalog' ? 'К каталогу' : 'К составу сборки'}
        </button>
      )}
      {view === 'assembly' && slot && !shown && <p>{slot.label} · деталь не установлена</p>}
      {floatingCard
        ? createPortal(
            <aside
              ref={card}
              className="studio-part-card"
              data-expanded={expandedSlot === slot?.id}
              aria-label={shown?.label}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setExpandedSlot(null);
                  onSelectSlot(null);
                }
              }}
            >
              {partNotice && installedLabel === partNotice && (
                <div role="status" className="studio-installed-notice">
                  Установлено: {partNotice}
                </div>
              )}
              {partDetail}
              {axleNotice}
              {shown && slot && collapsedSlot !== slot.id && (
                <>
                  {placementControls && (
                    <details key={slot.id} className="studio-part-position">
                      <summary>
                        <StudioIcon name="move" />
                        Положение
                      </summary>
                      {placementControls}
                    </details>
                  )}
                  {(expandedSlot === slot.id || infoSlot === slot.id) && shown.description && (
                    <section className="studio-part-description">
                      <h4>О детали</h4>
                      <p>{shown.description}</p>
                    </section>
                  )}
                  {(expandedSlot === slot.id || infoSlot === slot.id) && (
                    <>
                      <StudioPartInfo id={shown.id} />
                      {partFilesDisclosure}
                    </>
                  )}
                  <footer className="studio-part-card-footer">
                    <button
                      className="studio-part-replace"
                      type="button"
                      onClick={() => {
                        setCategory(componentSection(shown.category));
                        setExpandedSlot(null);
                        onSelectSlot(null);
                        onShowCatalog();
                      }}
                    >
                      <CheckIcon />
                      Установлено · заменить
                    </button>
                    <button
                      type="button"
                      aria-label="Снять выбранную деталь"
                      onClick={() => setPart(slot.id, null)}
                    >
                      <DeleteIcon />
                    </button>
                  </footer>
                </>
              )}
            </aside>,
            expandedSlot === slot?.id ? document.body : floatingCard,
          )
        : partDetail}
      {editingPlacement && !placement && view === 'assembly' && (
        <p>Выберите установленную деталь с доступным размещением.</p>
      )}
      {!floatingCard && placementControls}
      {view === 'assembly' && (
        <div className="studio-rover-assembly-options">
          <label>
            Разнести детали · {Math.round((settings?.explode ?? 0) * 100)}%
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={settings?.explode ?? 0}
              onChange={(event) =>
                onChange({ ...settings, explode: event.currentTarget.valueAsNumber })
              }
            />
          </label>
          <details>
            <summary>Баланс</summary>
            <label>
              <input
                type="checkbox"
                checked={centerMass}
                onChange={(event) => onCenterMass(event.currentTarget.checked)}
              />
              Показать центр масс
            </label>
            <dl>
              <dt>Масса</dt>
              <dd>{Math.round((balance?.massKg ?? assembly.massKg) * 1000)} г</dd>
              <dt>Центр масс X / Y / Z</dt>
              <dd>
                {[center.x, center.y, center.z]
                  .map((coordinate) => Math.round(coordinate * 1000))
                  .join(' / ')}{' '}
                мм
              </dd>
              <dt>Запас до края опор</dt>
              <dd>{Math.round((balance?.margin ?? assembly.stability.minimumMargin) * 1000)} мм</dd>
            </dl>
          </details>
          {assembly.issues.length > 0 && (
            <ul aria-label="Проверка сборки">
              {assembly.issues.map(({ slot, text }) => (
                <li key={slot + text}>{text}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
