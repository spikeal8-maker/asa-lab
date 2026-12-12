import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { FieldPanelIcon } from './FieldPanelIcon';
import type { FieldCatalogItem } from './field-object-presets';
import type {
  RoboticsWorldDocument,
  RoboticsBall,
  RoboticsBody,
  RoboticsRectObstacle,
} from '@asa-lab/robotics/world-document';
import { StudioIcon } from './StudioIcon';
import type { RoboticsProject } from './robotics-project';

const floorFinishes = [
  ['#ffffff', 'Белый матовый'],
  ['#dedfe3', 'Светло-серый'],
  ['#464b55', 'Тёмный матовый'],
] as const;

export function StudioFieldOptions({
  field,
  onEdit,
  running,
  showGrid,
  onGrid,
  snap,
  onSnap,
  radius,
  onRadius,
}: {
  field: RoboticsWorldDocument['field'];
  onEdit: (field: RoboticsWorldDocument['field']) => void;
  running: boolean;
  showGrid: boolean;
  onGrid: (value: boolean) => void;
  snap: boolean;
  onSnap: (value: boolean) => void;
  radius: number;
  onRadius: (value: number) => void;
}) {
  const color = field.floorColor?.toLowerCase();
  return (
    <div className="studio-field-options">
      <fieldset disabled={running}>
        <legend>Поверхность</legend>
        <div className="studio-finish-row">
          {floorFinishes.map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-label={label}
              title={label}
              aria-pressed={color === value}
              style={{ background: value }}
              onClick={() => onEdit({ ...field, floorColor: value })}
            />
          ))}
          <label title="Свой цвет поля">
            <input
              type="color"
              aria-label="Свой цвет поля"
              value={color ?? '#ffffff'}
              onChange={(event) => onEdit({ ...field, floorColor: event.target.value })}
            />
          </label>
        </div>
        <span>
          {floorFinishes.find(([value]) => value === color)?.[1] ??
            (color ? 'Свой цвет' : 'Цвет покрытия')}
        </span>
      </fieldset>
      <fieldset>
        <legend>Сетка и привязка</legend>
        <label>
          <input
            type="checkbox"
            checked={showGrid}
            onChange={(event) => onGrid(event.target.checked)}
          />
          Показывать сетку
        </label>
        <div className="studio-grid-steps">
          {[10, 30, 50].map((step) => (
            <button
              key={step}
              type="button"
              aria-pressed={field.gridMeters === step / 100}
              disabled={running}
              onClick={() => onEdit({ ...field, gridMeters: step / 100 })}
            >
              {step} × {step} см
            </button>
          ))}
        </div>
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
            <option value={0.01}>1 см</option>
            <option value={0.015}>1,5 см</option>
            <option value={0.02}>2 см</option>
          </select>
        </div>
      </fieldset>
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

const displayNumber = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 });
const materialLabel = {
  aluminium: 'Алюминий',
  plastic: 'Пластик',
  wood: 'Дерево',
  paper: 'Бумага',
  clay: 'Глина',
  foam: 'Пеноматериал',
  felt: 'Войлок',
  rubber: 'Резина',
};

function CatalogPreview({ item }: { item: FieldCatalogItem }) {
  const element = useRef<HTMLCanvasElement>(null);
  const scene = useRef<ReturnType<
    typeof import('./field-spatial-scene').createCatalogViewport
  > | null>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    const canvas = element.current;
    if (!canvas) return;
    let active = true;
    void import('./field-spatial-scene')
      .then(({ createCatalogViewport }) => {
        if (active) scene.current = createCatalogViewport(canvas, item);
      })
      .catch(() => {
        if (active) setUnavailable(true);
      });
    return () => {
      active = false;
      scene.current?.dispose();
      scene.current = null;
    };
  }, [item]);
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

export function StudioObjectCard({
  item,
  selected,
  onClose,
  onPlace,
  onSettings,
  onRotate,
  onCopy,
  onDuplicate,
  onRemove,
}: {
  item: FieldCatalogItem;
  selected?: RoboticsBall | RoboticsBody | RoboticsRectObstacle | undefined;
  onClose: () => void;
  onPlace: () => void;
  onSettings: () => void;
  onRotate: () => void;
  onCopy: () => void;
  onDuplicate: () => void;
  onRemove: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [info, setInfo] = useState(false);
  const spec = item.studio;
  if (!spec) return null;
  const width = 'diameterMm' in spec ? spec.diameterMm : spec.widthMm;
  const depth = 'depthMm' in spec ? spec.depthMm : width;
  const height = spec.kind === 'ball' ? width : spec.heightMm;
  const size = !selected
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
            (selected.verticalHeightMeters ?? height / 1000) * 100,
          ];
  const name = selected?.label ?? item.label;
  return (
    <aside
      className="studio-object-card"
      aria-label={name}
      data-expanded={expanded}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          if (expanded) setExpanded(false);
          else onClose();
        }
      }}
    >
      <header>
        <strong title={name}>{name}</strong>
        <small>{displayNumber.format((selected?.massKg ?? spec.massKg) * 1000)} г</small>
        <button
          type="button"
          aria-pressed={info}
          title="О предмете"
          aria-label="О предмете"
          onClick={() => setInfo(!info)}
        >
          <StudioIcon name="help" />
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
      {!selected && <CatalogPreview item={item} />}
      <div className="studio-object-dimensions">
        {['Шир., см', 'Длин., см', 'Выс., см'].map((label, i) => (
          <span key={label}>
            {label}
            <b>{displayNumber.format(size[i]!)}</b>
          </span>
        ))}
        <span>
          Материал
          <b>
            <i style={{ backgroundColor: spec.appearance.color }} />
            {materialLabel[spec.appearance.material]}
          </b>
        </span>
      </div>
      {info && (
        <p>
          {item.label} · {item.detail}
        </p>
      )}
      {selected ? (
        <footer>
          <button type="button" onClick={onSettings} title="Открыть свойства предмета">
            <StudioIcon name="measure" />
            Свойства
          </button>
          {item.kind !== 'ball' && (
            <button
              type="button"
              title="Повернуть в плоскости поля"
              aria-label="Повернуть вокруг Z на 90°"
              onClick={onRotate}
            >
              <StudioIcon name="undo" />Z
            </button>
          )}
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
            aria-label="Создать копию на поле"
            title="Дублировать"
            onClick={onDuplicate}
          >
            <FieldPanelIcon name="duplicate" />
          </button>
          <button type="button" aria-label="Убрать с поля" title="Удалить" onClick={onRemove}>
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
