import { studioAxis, studioCourse, labHeading } from './studio-field-frame';
import { resizeStudioField } from './studio-field-resize';
import {
  positionStamp,
  simplifyFieldStroke,
  editMarking,
  fieldMarking,
  pasteMarking,
  type FieldMarking,
} from './studio-marking';
import {
  appendInk,
  refitMovedInk,
  inkCurve,
  inkRuns,
  inkPoint,
  sampleFieldInk,
  type FieldInkGesture,
} from './studio-field-ink';
import { StudioMarkCard } from './StudioMarkCard';
import type { FieldChange } from './studio-field-reset';
import { snapFieldPoint } from './studio-field-snap';
import { fieldTurn, fieldPivot } from './studio-field-handles';
import { StudioFieldHandles } from './StudioFieldHandles';
import { StudioTurnHandles } from './StudioTurnHandles';
import { CourseSummary, ZoneCard, TurnRobot, LegacyCourse, zoneColors } from './StudioCourse';
import { isCourseMark, usesAssemblyMass } from '@asa-lab/robotics/world-document';
import { driveAssembly, fittedDrive, rangeMount } from './studio-dynamics';
import {
  rangeSockets,
  socketReading,
  studioRangeReading,
  type StudioAssemblyDocument,
} from '@asa-lab/robotics/document';
import { createPortal } from 'react-dom';
import './studio-field.css';
import './studio-field-cards.css';
import { StudioFieldThumbnail } from './StudioFieldThumbnail';
import { FieldPanelIcon } from './FieldPanelIcon';
import { StudioIcon } from './StudioIcon';
import {
  CatalogPreview,
  InspectorGrip,
  StudioFieldOptions,
  StudioObjectCard,
  StudioImageCard,
  StudioServo,
  useStudioInspector,
} from './StudioPanels';
import { fieldCatalogCards } from './field-catalog-view';
import atlas from './assets/studio-field-catalog.json';
import itemsUrl from './assets/studio-items.webp?url';
import atlasUrl from './assets/studio-field-catalog.webp?url';
import {
  FIELD_CATALOG,
  buildCatalogBall,
  buildCatalogWall,
  buildCatalogBody,
  type FieldCatalogItem,
  type FieldItemCategory,
} from './field-object-presets';
import {
  lazy,
  useCallback,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent,
} from 'react';
import {
  createRoboticsCurve,
  createRoboticsFloorMark,
  getRoboticsPhysicsMode,
  setRoboticsPhysicsMode,
  terrainBottom,
  isRoboticsWorldV3,
  nextRoboticsObjectId,
  ROBOTICS_SCENE_LIMITS,
  movableCount,
  type RoboticsObjectKey,
  type RoboticsPoint,
  type RoboticsFieldDecoration,
  type RoboticsFloorMark,
  type RoboticsWorldDocument,
} from '@asa-lab/robotics/world-document';
import {
  canonicalRoboticsObjectKey,
  landOnField,
  topFieldProp,
  createRoboticsTileStamp,
  duplicateRoboticsObject,
  isRoboticsObjectLocked as positionLocked,
  removeRoboticsObject,
  rotateRoboticsObject,
  sweepEditorRobot,
  translateRoboticsObject,
  type RoboticsTileStampKind,
  followSurfaceMarks,
} from '@asa-lab/robotics/world-authoring';
import {
  createRoboticsWorldState,
  measureRoboticsDistance,
  worldForSavedField,
  parseRoboticsWorldDocument,
  type RoboticsDistanceMeasurement,
  type RoboticsWorldState,
} from './world';
import { RobotField } from './RobotField';
import { useFieldCamera } from './use-field-camera';
import {
  FIELD_CAMERA_MIN_SCALE,
  FIELD_CAMERA_MAX_SCALE,
  FIELD_CAMERA_NORMAL_MAGNIFICATION,
  fitFieldCamera,
} from './field-camera';
import type {
  FieldViewportControls,
  SpatialObjectPreview,
  RobotCamera,
} from './RobotFieldSpatialView';
import { defaultFieldGuides, type FieldGuides, type SpatialPlacement } from './field-spatial-scene';
import { RobotFieldSettings } from './RobotFieldSettings';
import {
  createImageVisual,
  exportRoboticsField,
  importRoboticsField,
  MAX_FIELD_JSON_BYTES,
  makeImageProbe,
  optimizeFieldImage,
} from './field-files';
import { RobotObjectInspector, orientFieldObject, type FieldAngles } from './RobotObjectInspector';
import {
  resizeRoboticsFieldHandle,
  type FieldResizeKind,
  type FieldResizeHandle,
} from './field-vector-resize';

// Existing construction controls use this entry point too.
import { RoboticsNumberField } from './RoboticsNumberField';
export { RoboticsNumberField };

const StudioFieldLibrary = lazy(() => import('./StudioFieldLibrary'));
const RobotFieldSpatialView = lazy(() => import('./RobotFieldSpatialView'));
// Both ends of the strip stay operable with a mouse on narrow screens.
function ToolbarPager({ back = false }: { back?: boolean }) {
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const button = ref.current,
      strip = button?.parentElement?.querySelector<HTMLDivElement>('.robotics-field-toolbar');
    if (!strip || !button) return;
    const refresh = () => {
      const remaining = back
        ? strip.scrollLeft
        : strip.scrollWidth - strip.clientWidth - strip.scrollLeft;
      button.disabled = remaining < 2;
    };
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(refresh);
    if (resize) {
      resize.observe(strip);
      for (const node of strip.querySelectorAll('button,output')) resize.observe(node);
    } else window.addEventListener('resize', refresh);
    strip.addEventListener('scroll', refresh);
    refresh();
    return () => {
      if (resize) resize.disconnect();
      else window.removeEventListener('resize', refresh);
      strip.removeEventListener('scroll', refresh);
    };
  }, [back]);
  const label = back ? 'Предыдущие инструменты поля' : 'Следующие инструменты поля';
  return (
    <button
      type="button"
      ref={ref}
      className={'studio-field-pager ' + (back ? 'back' : 'next')}
      aria-label={label}
      title={label}
      onClick={(event) => {
        const strip =
          event.currentTarget.parentElement?.querySelector<HTMLDivElement>(
            '.robotics-field-toolbar',
          );
        if (strip)
          strip.scrollBy({
            left: (back ? -1 : 1) * Math.max(44, strip.clientWidth - 98),
            behavior: 'smooth',
          });
      }}
    >
      <FieldPanelIcon name="next" />
    </button>
  );
}
const FIELD_VIEWS = [
  { id: 'top', label: 'Сверху' },
  { id: 'orbit', label: 'Перспектива' },
  { id: 'side', label: 'Сбоку' },
] as const;
type FieldView = (typeof FIELD_VIEWS)[number]['id'];
const fieldLengthFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 });

const TOOLS = [
  { id: 'select', label: 'Выбор', symbol: '↖', extended: false },
  { id: 'wall', label: 'Стена', symbol: '▰', extended: false },
  { id: 'ball', label: 'Мяч', symbol: '●', extended: false },
  { id: 'can', label: 'Банка', symbol: '◉', extended: true },
  { id: 'box', label: 'Брусок', symbol: '▱', extended: true },
  { id: 'line', label: 'Линия', symbol: '╱', extended: false },
  { id: 'curve', label: 'Кривая', symbol: '╰', extended: true },
  { id: 'area', label: 'Зона', symbol: '▧', extended: false },
  { id: 'stamp', label: 'Трасса', symbol: '⊞', extended: true },
  { id: 'rectangle', label: 'Прямоугольник', symbol: '□', extended: false },
  { id: 'circle', label: 'Круг', symbol: '○', extended: false },
  { id: 'text', label: 'Текст', symbol: 'Т', extended: false },
] as const;
type Tool = (typeof TOOLS)[number]['id'];
type PlacementTool = Exclude<Tool, 'select' | 'line' | 'curve'>;
const FIELD_TOOL_TRANSFER = 'application/x-asa-robotics-field-tool';

function isSpatialPlacementTool(tool: Tool): tool is SpatialPlacement['kind'] {
  return tool === 'wall' || tool === 'ball' || tool === 'can' || tool === 'box';
}

function isPlacementTool(tool: Tool): tool is PlacementTool {
  return tool !== 'select' && tool !== 'line' && tool !== 'curve';
}

// Legacy authoring snaps unconditionally when enabled. Studio uses the
// chosen capture radius in world metres, independent of camera zoom.
function alignCoordinate(value: number, step: number, snap: boolean | number) {
  if (!snap) return value;
  const aligned = Math.round(value / step) * step;
  return snap === true || Math.abs(value - aligned) <= snap + 1e-10 ? aligned : value;
}

function placementPoint(
  world: RoboticsWorldDocument,
  tool: Exclude<Tool, 'select'>,
  point: RoboticsPoint,
  snap: boolean | number,
  variant?: FieldCatalogItem,
): RoboticsPoint | null {
  if (
    point.xMeters < 0 ||
    point.xMeters > world.field.widthMeters ||
    point.yMeters < 0 ||
    point.yMeters > world.field.heightMeters
  )
    return null;
  if (!snap || tool === 'stamp') return point;
  if (typeof snap === 'number') {
    const moving =
      tool === 'wall'
        ? buildCatalogWall('', point, variant)
        : tool === 'box' || tool === 'can'
          ? buildCatalogBody(tool, '', point, variant)
          : tool === 'ball'
            ? buildCatalogBall('', point, variant)
            : undefined;
    return snapFieldPoint(world.field, point, snap, moving);
  }
  const grid = world.field.gridMeters;
  return {
    xMeters: rounded(alignCoordinate(point.xMeters, grid, snap)),
    yMeters: rounded(alignCoordinate(point.yMeters, grid, snap)),
  };
}

const STAMPS: readonly { id: RoboticsTileStampKind; label: string }[] = [
  { id: 'straight', label: 'Прямая' },
  { id: 'straight-inverse', label: 'Прямая · белая' },
  { id: 'turn', label: 'Поворот' },
  { id: 'turn-inverse', label: 'Поворот · белая' },
  { id: 'cross', label: 'Перекрёсток' },
  { id: 'cross-inverse', label: 'Перекрёсток · белая' },
  { id: 't-junction', label: 'Т-развилка' },
  { id: 't-junction-inverse', label: 'Т-развилка · белая' },
  { id: 'diagonal', label: 'Диагональ' },
  { id: 'diagonal-inverse', label: 'Диагональ · белая' },
  { id: 'edge-corner', label: 'Край — угол' },
  { id: 'edge-corner-inverse', label: 'Край — угол · белая' },
  { id: 'zone-start', label: 'Старт' },
  { id: 'zone-checkpoint', label: 'Чекпоинт' },
  { id: 'zone-finish', label: 'Финиш' },
];
const ZOOM_LEVELS = [0.25, 0.3125, 0.375, 0.5, 0.625, 0.75, 1, 1.25, 1.5, 2, 3] as const;
const rounded = (value: number) => Math.round(value * 10000) / 10000;

function sceneAt(
  world: RoboticsWorldDocument,
  tool: Exclude<Tool, 'select'>,
  position: RoboticsPoint,
  stamp: RoboticsTileStampKind,
  turns: number,
  variant?: FieldCatalogItem,
  draftMarks?: readonly RoboticsFloorMark[],
  direct = false,
): { key: RoboticsObjectKey; world: RoboticsWorldDocument } {
  if (tool === 'rectangle' || tool === 'circle' || tool === 'text') {
    const id = nextRoboticsObjectId(world, 'visual');
    const diameter = 0.22;
    const w = tool === 'text' ? 0.7 : tool === 'circle' ? diameter : 0.38;
    const h = tool === 'text' ? 0.16 : tool === 'circle' ? diameter : 0.28;
    const visual: RoboticsFieldDecoration = {
      id,
      kind: tool,
      label: tool === 'text' ? 'Надпись' : tool === 'circle' ? 'Круг' : 'Прямоугольник',
      xMeters: Math.min(position.xMeters, world.field.widthMeters - w),
      yMeters: Math.min(position.yMeters, world.field.heightMeters - h),
      widthMeters: w,
      heightMeters: h,
      strokeColor: '#0b3558',
      fillColor: '#e5f3fa',
      fillEnabled: tool !== 'text',
      ...(tool === 'text' ? { text: 'Старт' } : {}),
    };
    return {
      key: `decoration:${id}`,
      world: {
        ...world,
        field: { ...world.field, visuals: [...(world.field.visuals ?? []), visual] },
      },
    };
  }
  if (tool === 'stamp') {
    const size = world.field.tiles?.sizeMeters ?? 0.3;
    const next = createRoboticsTileStamp(
      stamp,
      world,
      {
        xMeters: rounded(Math.floor((position.xMeters + 1e-8) / size) * size),
        yMeters: rounded(Math.floor((position.yMeters + 1e-8) / size) * size),
      },
      turns,
    );
    const key = next.keys[0]!;
    if (!draftMarks?.length) return { world: next.world, key };
    const start = world.field.floorMarks.length;
    const generated = next.world.field.floorMarks.slice(start);
    const head = generated[0]!;
    if (draftMarks.length !== generated.length || head.kind !== draftMarks[0]!.kind)
      throw new Error('Выберите плитку заново.');
    const center =
      head.groupPivot ??
      (head.kind === 'area'
        ? { xMeters: head.xMeters + size / 2, yMeters: head.yMeters + size / 2 }
        : position);
    const placed = positionStamp(draftMarks, center, size).map((mark, i) => {
      const generatedMark = generated[i]!;
      return {
        ...mark,
        id: generatedMark.id,
        ...(generatedMark.groupId ? { groupId: generatedMark.groupId } : {}),
      };
    });
    return {
      key,
      world: {
        ...world,
        field: { ...world.field, floorMarks: [...world.field.floorMarks, ...placed] },
      },
    };
  }
  const id = nextRoboticsObjectId(world, tool);
  if (
    variant &&
    (variant.tiltXRadians || variant.tiltYRadians || variant.baseHeightMeters) &&
    isRoboticsWorldV3(world)
  )
    world = setRoboticsPhysicsMode(world, 'spatial');
  const field = world.field;
  if (tool === 'wall')
    return {
      key: `wall:${id}`,
      world: {
        ...world,
        field: {
          ...field,
          obstacles: [...field.obstacles, buildCatalogWall(id, position, variant)],
        },
      },
    };
  if (tool === 'ball') {
    const ball = buildCatalogBall(id, position, variant);
    return {
      key: `ball:${id}`,
      world: {
        ...world,
        field: { ...field, balls: [...field.balls, direct ? landOnField(world, ball) : ball] },
      },
    };
  }
  if (tool === 'can' || tool === 'box') {
    const body = buildCatalogBody(tool, id, position, variant);
    return {
      key: `body:${id}`,
      world: {
        ...world,
        field: {
          ...field,
          bodies: [...(field.bodies ?? []), direct ? landOnField(world, body) : body],
        },
      },
    };
  }
  return {
    key: `mark:${id}`,
    world: {
      ...world,
      field: {
        ...field,
        floorMarks: [
          ...field.floorMarks,
          tool === 'curve'
            ? createRoboticsCurve(id, position)
            : createRoboticsFloorMark(tool, id, position),
        ],
      },
    },
  };
}

type CatalogCard = {
  kind: Exclude<Tool, 'select'>;
  id: string;
  label: string;
  detail?: string;
  stamp?: RoboticsTileStampKind;
};
const studioTrackCards: readonly CatalogCard[] = STAMPS.map(({ id, label }) => ({
  kind: 'stamp',
  id: 'stamp-' + id,
  stamp: id,
  label:
    id === 'zone-checkpoint'
      ? 'Контрольная зона'
      : id.startsWith('zone-')
        ? label
        : label.replace('Поворот', 'Поворот 90°') + (id.endsWith('-inverse') ? '' : ' · чёрная'),
}));
const TRACK_CARDS: readonly CatalogCard[] = [
  ...[...STAMPS]
    .sort((a, b) => Number(b.id.startsWith('zone-')) - Number(a.id.startsWith('zone-')))
    .map((stamp) => ({
      kind: 'stamp' as const,
      id: 'stamp-' + stamp.id,
      label: stamp.label,
      stamp: stamp.id,
    })),
  ...TOOLS.filter(
    (item) => item.id !== 'select' && !isSpatialPlacementTool(item.id) && item.id !== 'stamp',
  ).map((item) => ({ kind: item.id as Exclude<Tool, 'select'>, id: item.id, label: item.label })),
];

// Crop the same immutable resource for every card. Labels and drag data come from the project.
// The first 26 slots are real, transparent frames from createCatalogViewport.
const itemFrames = 26;
const catalogFrames = new Map(
  atlas.ids.map(
    (id, index) =>
      [
        id,
        {
          width: `${atlas.columns * 100}%`,
          height: `${(index < itemFrames ? Math.ceil(itemFrames / atlas.columns) : atlas.rows) * 100}%`,
          left: `${-(index % atlas.columns) * 100}%`,
          top: `${-Math.floor(index / atlas.columns) * 100}%`,
        },
      ] as const,
  ),
);

function FieldToolArtwork({ kind }: { kind: Tool }) {
  const common = {
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  };
  return (
    <svg viewBox="0 0 56 36" role="presentation" aria-hidden="true" focusable="false">
      {kind === 'wall' ? (
        <>
          <rect
            x="7"
            y="10"
            width="42"
            height="16"
            rx="3"
            fill="#d9e8f2"
            stroke="#477b99"
            {...common}
          />
          <path d="M14 25 27 11M25 25 38 11M38 25l9-10" stroke="#91b2c7" {...common} />
        </>
      ) : null}
      {kind === 'ball' ? (
        <>
          <ellipse cx="29" cy="31" rx="14" ry="2.5" fill="#3b4d58" opacity=".18" />
          <circle cx="28" cy="17" r="13" fill="#eba23f" stroke="#b4692d" {...common} />
          <path
            d="M20 27c2-10 8-16 20-16M15 14c12 1 19 7 23 14"
            fill="none"
            stroke="#a65829"
            strokeWidth="1.2"
          />
          <path
            d="M21 11q4-4 9-2"
            fill="none"
            stroke="#ffe4a3"
            strokeWidth="3"
            strokeLinecap="round"
          />
        </>
      ) : null}
      {kind === 'can' ? (
        <>
          <ellipse cx="29" cy="32" rx="14" ry="2.5" fill="#3b4d58" opacity=".18" />
          <path d="M16 8v18c0 7 24 7 24 0V8" fill="#a5b3bd" stroke="#627481" {...common} />
          <path d="M17 11v13c5 4 17 4 22 0V11z" fill="#a8533d" />
          <path d="M20 13v12M23 14v12" stroke="#f1a387" strokeOpacity=".68" strokeWidth="1.5" />
          <ellipse
            cx="28"
            cy="8"
            rx="12"
            ry="4.8"
            fill="#dae4ea"
            stroke="#728390"
            strokeWidth="1.3"
          />
          <ellipse cx="31" cy="8" rx="2.7" ry="1.3" fill="#637380" />
          <path d="M24 8h4" stroke="#f7fbfd" strokeWidth="1.8" strokeLinecap="round" />
        </>
      ) : null}
      {kind === 'box' ? (
        <>
          <path d="m10 13 19-7 18 7-18 8z" fill="#e9c68e" stroke="#a67c40" {...common} />
          <path d="M10 13v13l19 7V21z" fill="#d3ad76" stroke="#a67c40" {...common} />
          <path d="M47 13v13l-18 7V21z" fill="#c99c62" stroke="#a67c40" {...common} />
        </>
      ) : null}
      {kind === 'line' ? (
        <>
          <path d="m11 26 34-17" stroke="#0c98bb" strokeWidth="4" strokeLinecap="round" />
          <circle cx="11" cy="26" r="3" fill="#fff" stroke="#0c98bb" {...common} />
          <circle cx="45" cy="9" r="3" fill="#fff" stroke="#0c98bb" {...common} />
        </>
      ) : null}
      {kind === 'curve' ? (
        <>
          <path
            d="M9 29C9 2 47 2 47 29"
            fill="none"
            stroke="#0c98bb"
            strokeWidth="4"
            strokeLinecap="round"
          />
          <circle cx="9" cy="29" r="3" fill="#fff" stroke="#0c98bb" {...common} />
          <circle cx="47" cy="29" r="3" fill="#fff" stroke="#0c98bb" {...common} />
        </>
      ) : null}
      {kind === 'area' ? (
        <rect
          x="10"
          y="7"
          width="36"
          height="22"
          rx="2"
          stroke="#0c98bb"
          strokeWidth="2"
          strokeDasharray="5 3"
          fill="#d5f0f5"
        />
      ) : null}
      {kind === 'rectangle' ? (
        <rect
          x="8"
          y="5"
          width="40"
          height="26"
          rx="1"
          fill="#e3f4fb"
          stroke="#0c87ae"
          strokeWidth="2.5"
        />
      ) : null}
      {kind === 'circle' ? (
        <circle cx="28" cy="18" r="13" fill="none" stroke="#0c87ae" strokeWidth="3" />
      ) : null}
      {kind === 'text' ? (
        <text
          x="28"
          y="27"
          textAnchor="middle"
          fill="#0b789a"
          fontSize="27"
          fontWeight="800"
          fontFamily="Arial"
        >
          T
        </text>
      ) : null}
      {kind === 'stamp' ? (
        <>
          <rect
            x="10"
            y="4"
            width="36"
            height="28"
            rx="2"
            fill="#eaf0f4"
            stroke="#7292a4"
            strokeWidth="1.3"
          />
          <path d="M22 4v28M34 4v28M10 14h36M10 23h36" stroke="#c4d3de" strokeWidth="1" />
          <path
            d="M16 28V18h24V8"
            fill="none"
            stroke="#0b8cae"
            strokeWidth="4"
            strokeLinecap="round"
          />
        </>
      ) : null}
    </svg>
  );
}

// The card and its dial always address the centre. Wall documents store
// the unrotated lower-left corner, including when a rotation is previewed.
function fieldCardOrigin(item: FieldCatalogItem, field: RoboticsWorldDocument['field']) {
  const center = item.center ?? { xMeters: field.widthMeters / 2, yMeters: field.heightMeters / 2 };
  const spec = item.studio;
  return spec?.kind === 'wall'
    ? {
        xMeters: center.xMeters - spec.widthMm / 2000,
        yMeters: center.yMeters - spec.depthMm / 2000,
      }
    : center;
}

function physicalItem(world: RoboticsWorldDocument, key: RoboticsObjectKey | null) {
  return (
    world.field.balls.find((item) => key === 'ball:' + item.id) ??
    world.field.bodies?.find((item) => key === 'body:' + item.id) ??
    world.field.obstacles.find((item) => key === 'wall:' + item.id)
  );
}

// A plain imported object has physical dimensions but no Studio catalogue id.
function cardFor(item: ReturnType<typeof physicalItem>) {
  if (!item) return;
  const known = FIELD_CATALOG.find((c) => c.studio && c.id === item.appearance?.variantId);
  if (known) return known;
  const kind = 'kind' in item ? item.kind : 'radiusMeters' in item ? 'ball' : 'wall';
  const template = FIELD_CATALOG.find(
    (c) => c.studio && c.kind === kind && (kind !== 'box' || c.id === 'block-wood'),
  );
  if (!template?.studio) return;
  const label =
    item.label ?? ({ wall: 'Стенка', ball: 'Мяч', box: 'Брусок', can: 'Банка' } as const)[kind];
  return { ...template, label };
}

function pushPreview(
  key: RoboticsObjectKey,
  base: RoboticsWorldDocument,
  next: RoboticsWorldDocument,
) {
  const movable = key === 'robot' || key.startsWith('body:') || key.startsWith('ball:');
  return movable && next.field !== base.field ? { pushed: next.field } : {};
}

export function moveFieldObject(
  current: {
    world: RoboticsWorldDocument;
    next?: RoboticsWorldDocument;
    key: RoboticsObjectKey;
    start: RoboticsPoint;
  },
  point: RoboticsPoint,
  snap: boolean | number,
) {
  if (positionLocked(current.world, current.key))
    return { world: current.world, dxMeters: 0, dyMeters: 0 };
  const dx = point.xMeters - current.start.xMeters,
    dy = point.yMeters - current.start.yMeters;
  const field = current.world.field;
  const mark = field.floorMarks.find(
    (item) =>
      current.key === `mark:${item.id}` ||
      (item.groupId && current.key === `mark-group:${item.groupId}`),
  );
  const step = mark?.groupPivot ? (field.tiles?.sizeMeters ?? 0.3) : field.gridMeters;
  const anchor =
    current.key === 'robot'
      ? current.world.initialPose
      : (field.obstacles.find((item) => current.key === `wall:${item.id}`) ??
        field.balls.find((item) => current.key === `ball:${item.id}`) ??
        field.bodies?.find((item) => current.key === `body:${item.id}`) ??
        field.visuals?.find((item) => current.key === `decoration:${item.id}`) ??
        (mark?.groupPivot
          ? {
              xMeters: mark.groupPivot.xMeters - step / 2,
              yMeters: mark.groupPivot.yMeters - step / 2,
            }
          : mark
            ? mark.kind === 'area'
              ? mark
              : mark.start
            : current.start));
  const raw = { xMeters: anchor.xMeters + dx, yMeters: anchor.yMeters + dy };
  const aligned =
    typeof snap === 'number'
      ? snapFieldPoint(field, raw, snap, physicalItem(current.world, current.key), step)
      : {
          xMeters: alignCoordinate(raw.xMeters, step, snap),
          yMeters: alignCoordinate(raw.yMeters, step, snap),
        };
  const dxMeters =
    typeof snap === 'number'
      ? aligned.xMeters - anchor.xMeters
      : rounded(aligned.xMeters - anchor.xMeters);
  const dyMeters =
    typeof snap === 'number'
      ? aligned.yMeters - anchor.yMeters
      : rounded(aligned.yMeters - anchor.yMeters);
  if (current.key === 'robot') {
    const start = current.world.initialPose;
    const target = {
      ...start,
      xMeters: start.xMeters + dxMeters,
      yMeters: start.yMeters + dyMeters,
    };
    // Input is absolute from pointer-down, contacts are relative to the last good frame.
    const world = sweepEditorRobot(current.next ?? current.world, target);
    return {
      world,
      dxMeters:
        world.initialPose.xMeters === target.xMeters
          ? dxMeters
          : world.initialPose.xMeters - start.xMeters,
      dyMeters:
        world.initialPose.yMeters === target.yMeters
          ? dyMeters
          : world.initialPose.yMeters - start.yMeters,
    };
  }
  return {
    world: translateRoboticsObject(current.world, current.key, dxMeters, dyMeters, true),
    dxMeters,
    dyMeters,
  };
}

export function RobotFieldEditor({
  studioFields,
  onReturn,
  onRightRobot,
  savedWorld,
  onBuild,
  onServoPreview,
  world,
  roundRobot = false,
  circuitPing,
  studioAssembly,
  onStudioAssemblyChange,
  onPush,
  studioMode = Boolean(studioAssembly),
  autoFrameField = studioMode,
  audio,
  allowExport = true,
  state,
  distance,
  running,
  playing = false,
  showGrid,
  display,
  onShowGridChange,
  onCommit,
  sourceSchemaVersion,
  onUpgradeField,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  active = true,
  compactDock = false,
  mobileDock,
  observation = false,
  toolbarHost,
  viewportRef,
  interactive = true,
  interactionKey = '',
}: {
  world: RoboticsWorldDocument;
  onReturn?: () => void;
  onRightRobot?: (() => void) | undefined;
  onBuild?: () => void;
  onServoPreview?: ((angle?: number) => void) | undefined;
  roundRobot?: boolean;
  circuitPing?: boolean | undefined;
  studioAssembly?: StudioAssemblyDocument | undefined;
  onPush?: (() => void) | undefined;
  onStudioAssemblyChange?: (value: StudioAssemblyDocument) => boolean;
  studioMode?: boolean;
  autoFrameField?: boolean;
  audio?: { enabled: boolean; setEnabled: (on: boolean) => void };
  studioFields?:
    | {
        saved: NonNullable<import('@asa-lab/robotics/document').StudioDriveProgram['savedFields']>;
        save: (
          fields: NonNullable<
            import('@asa-lab/robotics/document').StudioDriveProgram['savedFields']
          >,
        ) => boolean;
        arduino?: boolean;
        load: (id: string, scene: import('./studio-lessons').FieldSnapshot) => boolean;
      }
    | undefined;
  allowExport?: boolean;
  state: RoboticsWorldState;
  distance: RoboticsDistanceMeasurement;
  running: boolean;
  playing?: boolean;
  showGrid: boolean;
  display?: { guides: FieldGuides; setGuides: (guides: FieldGuides) => void };
  onShowGridChange: (show: boolean) => void;
  savedWorld?: RoboticsWorldDocument;
  onCommit: (world: RoboticsWorldDocument, change?: FieldChange) => boolean;
  sourceSchemaVersion: 2 | 3;
  onUpgradeField: () => boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  active?: boolean;
  compactDock?: boolean;
  mobileDock?: { collapsed: boolean; setCollapsed: (collapsed: boolean) => void } | undefined;
  observation?: boolean;
  toolbarHost?: HTMLElement | null;
  viewportRef?: (element: HTMLDivElement | null) => void;
  interactive?: boolean;
  interactionKey?: string;
}) {
  const [tool, setTool] = useState<Tool>('select');
  const [gallery, setGallery] = useState<'fields' | 'save' | false>(false);
  const [fitTemplate, setFitTemplate] = useState(false);
  const [stamp, setStamp] = useState<RoboticsTileStampKind>('straight');
  const [robotHelp, setRobotHelp] = useState(false);
  const robotLocked = !!world.field.robotEditLocked;
  const robotKg = useMemo(() => {
    const model = world.physics;
    if (model && (!usesAssemblyMass(model) || world.physicsProfile !== 'rigid-body-3d-v1'))
      return model.robotMassKg;
    return driveAssembly(studioAssembly)?.mass ?? model?.robotMassKg;
  }, [studioAssembly, world.physics, world.physicsProfile]);
  const [stampPreview, setStampPreview] = useState<RoboticsFloorMark[]>();
  const draftMarks = tool === 'stamp' && studioMode ? stampPreview : undefined;
  const draftHead = draftMarks?.[0];
  const [turns, setTurns] = useState(0);
  const [selection, setSelection] = useState<RoboticsObjectKey | null>(null);
  const [objectEditorOpen, setObjectEditorOpen] = useState(false);
  const [ownGuides, setOwnGuides] = useState<FieldGuides>(defaultFieldGuides);
  const guides = display?.guides ?? ownGuides;
  const setGuides = display?.setGuides ?? setOwnGuides;
  const [dockTab, setDockTab] = useState<'objects' | 'tracks' | 'properties' | 'field'>('objects');
  const [spinning, setSpinning] = useState<string>();
  function stopSpin() {
    setSpinning(undefined);
  }
  const [catalogVariant, setCatalogVariant] = useState<FieldCatalogItem>();
  const [previewItem, setPreviewItem] = useState<FieldCatalogItem>();
  const pickedItem = physicalItem(world, selection);
  const marking = useMemo(
    () => (studioMode ? fieldMarking(world, selection) : undefined),
    [studioMode, world, selection],
  );
  const selectedImage =
    studioMode && objectEditorOpen && !previewItem
      ? world.field.visuals?.find(
          (item) => item.kind === 'image' && selection === 'decoration:' + item.id,
        )
      : undefined;
  const replaceImage = useRef<string | undefined>(undefined);
  const zone = world.field.floorMarks.find((m) => 'mark:' + m.id === selection);
  const courseMark = zone && isCourseMark(zone) ? zone : undefined;
  const copySource =
    pickedItem ?? marking ?? (courseMark && { type: 'paint' as const, marks: [courseMark] });
  const currentCard = previewItem ?? (objectEditorOpen ? cardFor(pickedItem) : undefined);
  const [catalogCategory, setCatalogCategory] = useState<FieldItemCategory | ''>('');
  const [catalogSearch, setCatalogSearch] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const searchButton = useRef<HTMLButtonElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const catalogViewport = useRef<HTMLDivElement>(null);
  const [atlasUnavailable, setAtlasUnavailable] = useState(false);
  const studioCatalog = studioMode;
  const [trackQuery, setTrackQuery] = useState('');
  const tracksActive = dockTab === 'tracks';
  const catalogCards: readonly CatalogCard[] = useMemo(
    () =>
      tracksActive
        ? (studioCatalog ? studioTrackCards : TRACK_CARDS).filter((item) =>
            (
              item.label +
              (item.stamp === 'zone-checkpoint' ? ' Контрольная зона Чекпоинт Чекпойнт' : '')
            )
              .toLowerCase()
              .includes(trackQuery.trim().toLowerCase()),
          )
        : fieldCatalogCards(catalogCategory, catalogSearch, studioCatalog),
    [catalogCategory, catalogSearch, tracksActive, studioCatalog, trackQuery],
  );
  useEffect(() => {
    if (searchOpen && (dockTab === 'objects' || dockTab === 'tracks'))
      searchInput.current?.focus({ preventScroll: true });
  }, [searchOpen, dockTab]);
  useEffect(() => {
    const viewport = catalogViewport.current;
    if (viewport) viewport.scrollTop = 0;
  }, [catalogCards]);
  function closeSearch() {
    setCatalogSearch('');
    setSearchOpen(false);
    searchButton.current?.focus({ preventScroll: true });
  }
  const [fieldSettingsOpen, setFieldSettingsOpen] = useState(false);
  const [freehand, setFreehand] = useState(false);
  const strokeDrag = useRef<{
    id: number;
    mode: 'free' | 'start' | 'line';
    x: number;
    y: number;
    samples: RoboticsPoint[];
    moved: boolean;
  }>();
  const [startArrow, setStartArrow] = useState<RoboticsPoint[] | null>(null);
  const [drawingOptions, setDrawingOptions] = useState(false);
  const [penWidth, setPenWidth] = useState(20);
  const [widthText, setWidthText] = useState('20');
  const widthInput = (label: string) => (
    <label>
      <input
        type="number"
        step={1}
        min={5}
        max={200}
        disabled={running}
        aria-label={label}
        value={widthText}
        onChange={(e) => {
          const el = e.currentTarget;
          setWidthText(el.value);
          if (el.validity.valid && Number.isFinite(el.valueAsNumber)) setPenWidth(el.valueAsNumber);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
        onBlur={() => setWidthText(String(penWidth))}
      />{' '}
      мм
    </label>
  );
  const [penColor, setPenColor] = useState('#1e293b');
  const [tracePoints, setTracePoints] = useState<RoboticsPoint[]>([]);
  const [traceCursor, setTraceCursor] = useState<RoboticsPoint | null>(null);
  const [draft, setDraft] = useState<RoboticsWorldDocument | null>(null);
  const [topMove, setTopMove] = useState<SpatialObjectPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [propertiesOpen, setPropertiesOpen, sharedPanels] = useStudioInspector(
    Boolean(studioAssembly) && !observation && window.innerWidth > 900,
    !mobileDock && !observation,
  );
  const showCatalogArt = active && !observation && !mobileDock?.collapsed && !atlasUnavailable;
  const [fullSnap, setFullSnap] = useState(false);
  const softSnap = world.field.snapEnabled ?? true;
  const snapRadius = world.field.snapDistance ?? 0.015;
  function setSoftSnap(snapEnabled: boolean) {
    commit({ ...world, field: { ...world.field, snapEnabled } });
  }
  function setSnapRadius(snapDistance: number) {
    commit({ ...world, field: { ...world.field, snapDistance } });
  }
  const [freePlacement, setFreePlacement] = useState(false);
  const snap = studioMode ? softSnap && !freePlacement && snapRadius : fullSnap;
  useEffect(() => {
    if (!studioMode || observation || !active) return;
    const onKey = (event: KeyboardEvent) => setFreePlacement(event.altKey);
    const release = () => setFreePlacement(false);
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
      window.removeEventListener('blur', release);
      release();
    };
  }, [studioMode, observation, active]);
  const [pan, setPan] = useState(false);
  const [dropHover, setDropHover] = useState(false);
  const [rotationPreview, setRotationPreview] = useState<FieldAngles | null>(null);
  const [hoverPlacement, setPlacement] = useState<{
    tool: PlacementTool;
    position: RoboticsPoint;
  } | null>(null);
  const paletteDrag = useRef<{
    kind: Tool;
    view: FieldView;
    world: RoboticsWorldDocument;
    enteredOrbit: boolean;
  } | null>(null);
  const dragFeedback = useRef<HTMLCanvasElement | null>(null);
  const panePointers = useRef(new Map<number, Element>());
  const spatialDrag = useRef<{
    world: RoboticsWorldDocument;
    key: RoboticsObjectKey;
    start: RoboticsPoint;
    next: RoboticsWorldDocument;
  } | null>(null);
  const [turnTool, setTurnTool] = useState(false);
  const [turnAngle, setTurnAngle] = useState<number>();
  const [dragLevel, setDragLevel] = useState<number>();
  function showDragLevel(document: RoboticsWorldDocument, key: RoboticsObjectKey) {
    if (!studioMode || document.physicsProfile !== 'rigid-body-3d-v1') return;
    const item = physicalItem(document, key);
    if (item && ('kind' in item || 'radiusMeters' in item))
      setDragLevel(item.baseHeightMeters ?? terrainBottom(document.field.obstacles, item));
  }
  const [tracking, setTracking] = useState<RobotCamera>();
  const [pointAction, setPointAction] = useState<'start' | 'erase'>();
  const [clipboard, setClipboard] = useState<typeof pickedItem | FieldMarking>();
  const [workspaceView, setWorkspaceView] = useState<FieldView>('orbit');
  const [observationView, setObservationView] = useState<FieldView>('top');
  const fieldView = observation ? observationView : workspaceView;
  const [previewTracking, setPreviewTracking] = useState<RobotCamera>();
  const [closeView, setCloseView] = useState(false);
  const robotCamera =
    studioMode && fieldView === 'orbit' ? (observation ? previewTracking : tracking) : undefined;
  function resetPointerMode() {
    setStampPreview(undefined);
    setFreehand(false);
    setTurnTool(false);
    setTurnAngle(undefined);
    setDragLevel(undefined);
    setCloseView(false);
    if (observation) setPreviewTracking(undefined);
    else setTracking(undefined);
    setPointAction(undefined);
  }
  useEffect(() => {
    if (!active || observation || running) {
      setPointAction(undefined);
      setTurnTool(false);
      setTurnAngle(undefined);
      setDragLevel(undefined);
    }
    if (!studioMode) resetPointerMode();
  }, [active, observation, running, studioMode]);
  const setFieldView = observation ? setObservationView : setWorkspaceView;
  const spatialControls = useRef<FieldViewportControls | null>(null);
  const registerSpatialControls = useCallback((value: FieldViewportControls | null) => {
    spatialControls.current = value;
  }, []);
  const [spatialReady, setSpatialReady] = useState(false);
  const clearPaletteDrag = useCallback(() => {
    paletteDrag.current = null;
    dragFeedback.current?.remove();
    dragFeedback.current = null;
    setDropHover(false);
    setPlacement(null);
  }, []);
  const handleSpatialReady = useCallback(
    (ready: boolean) => {
      setSpatialReady(ready);
      if (!ready && paletteDrag.current?.view === 'orbit') clearPaletteDrag();
    },
    [clearPaletteDrag],
  );
  const [spatialZoom, setSpatialZoom] = useState(1);
  const canvasRef = useRef<HTMLDivElement>(null);
  const suppressNextCanvasClick = useRef(false);
  // Upload decoding is async; reject stale completions rather than replacing
  // changes made on the field while the browser processes an image or JSON.
  const latestWorldRef = useRef(world);
  latestWorldRef.current = world;
  const latestRunningRef = useRef(running);
  latestRunningRef.current = running;
  const latestAuthoringRef = useRef(active && !observation);
  latestAuthoringRef.current = active && !observation;
  const imageInputRef = useRef<HTMLInputElement>(null);
  const jsonInputRef = useRef<HTMLInputElement>(null);
  const propertiesButton = useRef<HTMLButtonElement>(null);
  const mobileDockToggle = useRef<HTMLButtonElement>(null);
  const resizeDrag = useRef<{
    pointerId: number;
    svg: SVGSVGElement;
    world: RoboticsWorldDocument;
    kind: FieldResizeKind;
    id: string;
    part: FieldResizeHandle;
    next: RoboticsWorldDocument;
  } | null>(null);
  const drag = useRef<{
    originX: number;
    pointerId: number;
    svg: SVGSVGElement;
    start: RoboticsPoint;
    world: RoboticsWorldDocument;
    key: RoboticsObjectKey;
    next: RoboticsWorldDocument;
  } | null>(null);
  const extended = isRoboticsWorldV3(world);
  const pendingTouch = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const fieldBounds = {
    minX: 0,
    minY: 0,
    maxX: world.field.widthMeters,
    maxY: world.field.heightMeters,
  };
  const topMagnification = observation ? 1 : FIELD_CAMERA_NORMAL_MAGNIFICATION;
  const emptyTap = useRef<{ id: number; x: number; y: number } | null>(null);
  const cameraControl = useFieldCamera(canvasRef, fieldBounds, {
    mode: observation ? 'observation' : 'workspace',
    onStart: (keepPointerCapture) => {
      releaseDrag(!keepPointerCapture);
      pendingTouch.current = null;
      setPlacement(null);
      suppressNextCanvasClick.current = true;
    },
    onCancel: () => {
      releaseDrag();
      pendingTouch.current = null;
      setPlacement(null);
      setTracePoints([]);
      setTraceCursor(null);
      setTool('select');
      setPan(false);
      suppressNextCanvasClick.current = true;
    },
    isEditing: () => Boolean(drag.current || resizeDrag.current || strokeDrag.current),
    initialFocus: observation
      ? { xMeters: world.field.widthMeters / 2, yMeters: world.field.heightMeters / 2 }
      : state.pose,
    initialMagnification: topMagnification,
  });
  const projection = useMemo(
    () =>
      cameraControl.camera
        ? { camera: cameraControl.camera, viewport: cameraControl.viewport }
        : undefined,
    [cameraControl.camera, cameraControl.viewport],
  );
  const fitScale = fitFieldCamera(fieldBounds, cameraControl.viewport).pixelsPerMeter;
  const zoom =
    fieldView === 'top'
      ? (cameraControl.camera?.pixelsPerMeter ?? fitScale * topMagnification) /
        fitScale /
        topMagnification
      : spatialZoom;
  const topView = fieldView === 'top';
  const inking = studioMode && !observation && !running && (tool === 'line' || tool === 'curve');
  const inkAt = (x: number, y: number) =>
    inkPoint(world.field, pointAt(x, y), true, penWidth / 2000);
  function stepZoom(direction: 1 | -1) {
    const level =
      direction === 1
        ? ZOOM_LEVELS.find((value) => value > zoom + 1e-6)
        : [...ZOOM_LEVELS].reverse().find((value) => value < zoom - 1e-6);
    // Wheel/pinch can leave the legacy button levels. Keep moving in the
    // requested direction there; the shared transform still clamps the scale.
    const next = level ?? zoom * (direction === 1 ? 1.25 : 1 / 1.25);
    if (topView) cameraControl.zoom(next / zoom);
    else spatialControls.current?.zoom(next / zoom);
  }
  function pointAt(clientX: number, clientY: number): RoboticsPoint | null {
    const point = cameraControl.point(clientX, clientY);
    return point ? { xMeters: rounded(point.xMeters), yMeters: rounded(point.yMeters) } : null;
  }
  function pointerPosition(event: PointerEvent<SVGSVGElement>) {
    return pointAt(event.clientX, event.clientY);
  }
  const selectedTool = TOOLS.find((item) => item.id === tool)!;

  function releaseDrag(releaseCapture = true) {
    if (strokeDrag.current) {
      strokeDrag.current = undefined;
      setStartArrow(null);
      setTracePoints([]);
      setTraceCursor(null);
    }
    if (releaseCapture) {
      const owned = [...panePointers.current];
      panePointers.current.clear();
      for (const [id, target] of owned)
        if (target.hasPointerCapture?.(id)) target.releasePointerCapture(id);
    }
    setTurnAngle(undefined);
    setDragLevel(undefined);
    const current = drag.current;
    const resizing = resizeDrag.current;
    drag.current = null;
    resizeDrag.current = null;
    spatialDrag.current = null;
    if (releaseCapture && current?.svg.hasPointerCapture?.(current.pointerId))
      current.svg.releasePointerCapture(current.pointerId);
    if (releaseCapture && resizing?.svg.hasPointerCapture?.(resizing.pointerId))
      resizing.svg.releasePointerCapture(resizing.pointerId);
    setTopMove(null);
    setDraft(null);
  }
  const tiltCleanup = useRef<() => void>();
  useEffect(() => () => tiltCleanup.current?.(), [active, observation]);
  function beginTilt(event: React.PointerEvent) {
    const { clientX: x, clientY: y, pointerId: id } = event;
    const origin = cameraControl.camera;
    if (!origin) return;
    tiltCleanup.current?.();
    let moved = false;
    const move = (e: globalThis.PointerEvent) => {
      if (e.pointerId !== id) return;
      const dx = e.clientX - x,
        dy = e.clientY - y;
      if (!moved && Math.hypot(dx, dy) < 2) return;
      moved = true;
      if (!inking) resetPointerMode();
      else setTraceCursor(null);
      setFieldView('orbit');
      spatialControls.current?.tilt?.(origin, dx, dy);
    };
    const done = (e: globalThis.PointerEvent) => {
      if (e.pointerId !== id) return;
      clean();
      if (inking && !freehand && !moved && e.type === 'pointerup') {
        if (tool === 'line') finishTrace(tracePoints);
        else clearTrace();
      }
    };
    function clean() {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', done);
      window.removeEventListener('pointercancel', done);
      window.removeEventListener('blur', clean);
      tiltCleanup.current = undefined;
    }
    tiltCleanup.current = clean;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', done);
    window.addEventListener('pointercancel', done);
    window.addEventListener('blur', clean);
  }
  const [request, setRequest] = useState<'near' | 'overview' | null>(null);
  function changeFieldView(next: FieldView, frame: 'near' | 'overview' | null = 'overview') {
    setRequest(studioMode && next === 'orbit' ? frame : null);
    const keepInk = inking && (next === 'top' || (next === 'orbit' && frame !== null));
    if (!keepInk) resetPointerMode();
    if (next === fieldView) return;
    cameraControl.leave();
    cameraControl.cancel();
    pendingTouch.current = null;
    setPreviewItem(undefined);
    releaseDrag();
    if (keepInk) setTraceCursor(null);
    else {
      clearTrace();
      setTool('select');
    }
    clearPaletteDrag();
    setPan(false);
    setFieldView(next);
  }
  useEffect(() => {
    releaseDrag();
    setError(null);
    clearPaletteDrag();
  }, [world, running, clearPaletteDrag]);
  useLayoutEffect(() => {
    cameraControl.leave();
    cameraControl.cancel();
    pendingTouch.current = null;
    releaseDrag();
    clearTrace();
    clearPaletteDrag();
  }, [active, interactionKey, observation, clearPaletteDrag]);
  useLayoutEffect(() => {
    if (interactive) return;
    cameraControl.leave();
    cameraControl.cancel();
    pendingTouch.current = null;
    releaseDrag();
    clearPaletteDrag();
  }, [interactive, clearPaletteDrag]);
  useEffect(() => {
    if (!active || fieldView !== 'orbit') return;
    const abort = () => {
      if (paletteDrag.current?.view === 'orbit') clearPaletteDrag();
    };
    const keyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') abort();
    };
    const visibilityChanged = () => {
      if (document.hidden) abort();
    };
    window.addEventListener('blur', abort);
    window.addEventListener('resize', abort);
    window.addEventListener('keydown', keyDown, true);
    document.addEventListener('visibilitychange', visibilityChanged);
    return () => {
      window.removeEventListener('blur', abort);
      window.removeEventListener('resize', abort);
      window.removeEventListener('keydown', keyDown, true);
      document.removeEventListener('visibilitychange', visibilityChanged);
    };
  }, [active, fieldView, clearPaletteDrag]);
  useEffect(
    () => () => {
      dragFeedback.current?.remove();
      const current = drag.current;
      if (current?.svg.hasPointerCapture?.(current.pointerId))
        current.svg.releasePointerCapture(current.pointerId);
    },
    [],
  );
  function fail(error: unknown) {
    setError(error instanceof Error ? error.message : 'Не удалось изменить предмет.');
  }
  function commit(next: RoboticsWorldDocument, change: FieldChange = 'edit'): boolean {
    if (running || !latestAuthoringRef.current) return false;
    if (
      next.field.floorMarks === world.field.floorMarks &&
      next.field.obstacles !== world.field.obstacles
    )
      next = followSurfaceMarks(world, next);
    const resized =
      world.field.widthMeters !== next.field.widthMeters ||
      world.field.heightMeters !== next.field.heightMeters ||
      world.field.table !== next.field.table;
    const adjusted =
      studioMode && !resized && change !== 'replace' ? refitMovedInk(world, next, selection) : next;
    if (!adjusted) {
      setError('Недостаточно места для всех участков линии.');
      return false;
    }
    const parsed = parseRoboticsWorldDocument(adjusted);
    if (!parsed.ok) {
      setError(parsed.message);
      return false;
    }
    if (!onCommit(parsed.world, change)) {
      setError('Не удалось применить изменение. Проверьте исходную расстановку и датчик робота.');
      return false;
    }
    setError(null);
    return true;
  }
  const [moreObject, setMoreObject] = useState(false);
  useEffect(() => {
    if (!active || observation || running) {
      setMoreObject(false);
      setDrawingOptions(false);
    }
  }, [active, observation, running]);
  function openDockProperties() {
    if (studioMode) {
      setPreviewItem(undefined);
      setObjectEditorOpen(true);
      setMoreObject(true);
      return;
    }
    setPreviewItem(undefined);
    if (mobileDock?.collapsed) mobileDock.setCollapsed(false);
    setObjectEditorOpen(true);
    setDockTab('properties');
    setPropertiesOpen(true);
  }
  // Placing another object must not replace the palette or disturb its scroll position.
  function presentSelection(key: RoboticsObjectKey | null, document = world) {
    setMoreObject(false);
    if (studioMode && !key) {
      setPreviewItem(undefined);
      setObjectEditorOpen(false);
      return;
    }
    if (
      studioMode &&
      (key === 'robot' ||
        document.field.visuals?.some((v) => v.kind === 'image' && 'decoration:' + v.id === key) ||
        fieldMarking(document, key) ||
        cardFor(physicalItem(document, key)) ||
        document.field.floorMarks.some((m) => isCourseMark(m) && 'mark:' + m.id === key))
    ) {
      setPreviewItem(undefined);
      setFieldSettingsOpen(false);
      setObjectEditorOpen(true);
      if (dockTab === 'properties') setDockTab(key?.startsWith('mark:') ? 'tracks' : 'objects');
      return;
    }
    openDockProperties();
  }
  function closeObjectDetails() {
    setMoreObject(false);
    if (studioMode && (selection === 'robot' || currentCard || marking || courseMark)) return;
    if (!studioMode) setDockTab('objects');
    setObjectEditorOpen(false);
    if (studioMode) return;
    if (window.matchMedia('(max-width: 1279px)').matches) closeProperties();
    else if (compactDock) closeProperties();
  }
  function selectAdded(key: RoboticsObjectKey, document = world) {
    resetPointerMode();
    setSelection(key);
    presentSelection(key, document);
    setTool('select');
    setPan(false);
    setPlacement(null);
  }
  const dynamicCount = movableCount(world.field.balls, world.field.bodies);
  function isMaxed(kind: Tool, tile = stamp): boolean {
    if (kind === 'wall') return world.field.obstacles.length >= ROBOTICS_SCENE_LIMITS.walls;
    if (kind === 'ball' || kind === 'can' || kind === 'box') {
      const full =
        kind === 'ball'
          ? world.field.balls.length >= ROBOTICS_SCENE_LIMITS.balls
          : (world.field.bodies?.length ?? 0) >= ROBOTICS_SCENE_LIMITS.bodies;
      return full || dynamicCount >= ROBOTICS_SCENE_LIMITS.dynamicBodies;
    }
    if (kind === 'select') return false;
    if (kind === 'rectangle' || kind === 'circle' || kind === 'text')
      return (world.field.visuals?.length ?? 0) >= ROBOTICS_SCENE_LIMITS.visuals;
    return (
      world.field.floorMarks.length +
        (kind !== 'stamp'
          ? 1
          : tile.startsWith('zone-')
            ? 1
            : tile.startsWith('cross') || tile.startsWith('t-junction')
              ? 2
              : 1) >
      ROBOTICS_SCENE_LIMITS.floorMarks
    );
  }
  const maxed = isMaxed(tool);

  function placeDraftStamp() {
    if (!draftMarks || !draftHead || running || !latestAuthoringRef.current) return;
    const selectedKey: RoboticsObjectKey = draftHead.groupId
      ? `mark-group:${draftHead.groupId}`
      : `mark:${draftHead.id}`;
    const next = {
      ...world,
      field: { ...world.field, floorMarks: [...world.field.floorMarks, ...draftMarks] },
    };
    if (commit(next)) selectAdded(selectedKey, next);
  }
  function changeStampDraft(marks: RoboticsFloorMark[]) {
    const next = parseRoboticsWorldDocument({
      ...world,
      field: { ...world.field, floorMarks: [...world.field.floorMarks, ...marks] },
    });
    if (!next.ok) {
      setError(next.message);
      return false;
    }
    setError(null);
    setStampPreview(marks);
    return true;
  }
  function add(position?: RoboticsPoint, placingTool: Tool = tool, exact = false) {
    const chosen = TOOLS.find((item) => item.id === placingTool);
    if (
      placingTool === 'select' ||
      !chosen ||
      running ||
      isMaxed(placingTool) ||
      (chosen.extended && !extended)
    )
      return;
    if (position) {
      try {
        // A tilted board can fit even when its unrotated corner lies outside the field.
        const point =
          exact && placingTool === 'wall'
            ? position
            : placementPoint(world, placingTool, position, exact ? false : snap, catalogVariant);
        if (!point) {
          setError('Перетащите предмет внутрь границ поля.');
          return;
        }
        const next = sceneAt(
          world,
          placingTool,
          point,
          stamp,
          turns,
          catalogVariant,
          draftMarks,
          true,
        );
        if (commit(next.world)) selectAdded(next.key, next.world);
      } catch (error) {
        fail(error);
      }
      return;
    }
    const step = placingTool === 'stamp' ? (world.field.tiles?.sizeMeters ?? 0.3) : 0.1;
    // Usually the first location works. Avoid allocating the whole grid
    // (especially a competition field) for each click in the palette.
    function* candidates() {
      if (placingTool !== 'stamp')
        yield catalogVariant?.studio && placingTool === catalogVariant.kind
          ? fieldCardOrigin(catalogVariant, world.field)
          : { xMeters: world.field.widthMeters / 2, yMeters: world.field.heightMeters / 2 };
      const start = placingTool === 'stamp' ? 0 : step;
      for (let y = start; y < world.field.heightMeters; y += step)
        for (let x = start; x < world.field.widthMeters; x += step)
          yield { xMeters: rounded(x), yMeters: rounded(y) };
    }
    for (const point of candidates()) {
      try {
        const next = sceneAt(world, placingTool, point, stamp, turns, catalogVariant, draftMarks);
        if (!parseRoboticsWorldDocument(next.world).ok) continue;
        if (commit(next.world)) selectAdded(next.key, next.world);
        return;
      } catch {
        /* Try the next bounded, deterministic location. */
      }
    }
    setError(
      'Нет свободного места или достигнут лимит предметов. Удалите предмет либо увеличьте поле.',
    );
  }

  function dragOverCanvas(event: DragEvent<HTMLDivElement>) {
    if (running || !event.dataTransfer.types.includes(FIELD_TOOL_TRANSFER)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    if (!dropHover) setDropHover(true);
    const kind = paletteDrag.current?.kind;
    const position = pointAt(event.clientX, event.clientY);
    if (kind && isPlacementTool(kind) && position) setPlacement({ tool: kind, position });
  }
  function dropOnCanvas(event: DragEvent<HTMLDivElement>) {
    if (!event.dataTransfer.types.includes(FIELD_TOOL_TRANSFER)) return;
    event.preventDefault();
    clearPaletteDrag();
    if (running) return;
    const draggedKind = event.dataTransfer.getData(FIELD_TOOL_TRANSFER);
    const selected = TOOLS.find((item) => item.id === draggedKind);
    const svg = canvasRef.current?.querySelector<SVGSVGElement>('svg.robotics-field');
    if (!selected || !svg) return;
    const position = pointAt(event.clientX, event.clientY);
    if (position) {
      if (selected.id === 'line' || selected.id === 'curve') {
        setTool(selected.id);
        setTracePoints([position]);
        setTraceCursor(null);
      } else add(position, selected.id);
    }
  }
  function dragLeaveCanvas(event: DragEvent<HTMLDivElement>) {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) {
      return;
    }
    if (fieldView === 'orbit') {
      // Chromium can deliver the previous drag's leave before a new drag reaches the canvas.
      if (paletteDrag.current?.enteredOrbit) clearPaletteDrag();
      return;
    }
    setDropHover(false);
    setPlacement(null);
  }

  function spatialDragKind(event: DragEvent<HTMLDivElement>): SpatialPlacement['kind'] | null {
    const drag = paletteDrag.current;
    if (
      fieldView !== 'orbit' ||
      !active ||
      !interactive ||
      !spatialReady ||
      running ||
      !drag ||
      drag.view !== fieldView ||
      drag.world !== world ||
      !isSpatialPlacementTool(drag.kind) ||
      (drag.kind !== 'wall' && drag.kind !== 'ball' && !extended) ||
      isMaxed(drag.kind) ||
      !event.dataTransfer.types.includes(FIELD_TOOL_TRANSFER) ||
      !(event.target instanceof HTMLCanvasElement)
    ) {
      return null;
    }
    return drag.kind;
  }

  function spatialDropPoint(event: DragEvent<HTMLDivElement>): RoboticsPoint | null {
    const point = spatialControls.current?.projectGround(event.clientX, event.clientY);
    return point ? { xMeters: rounded(point.xMeters), yMeters: rounded(point.yMeters) } : null;
  }

  function dragOverSpatial(event: DragEvent<HTMLDivElement>) {
    const kind = spatialDragKind(event);
    const drag = paletteDrag.current;
    if (!kind || !drag) return;
    drag.enteredOrbit = true;
    event.preventDefault();
    const position = spatialDropPoint(event);
    const onField = position && placementPoint(world, kind, position, snap, catalogVariant);
    event.dataTransfer.dropEffect = onField ? 'copy' : 'none';
    setPlacement(position && onField ? { tool: kind, position } : null);
  }

  function dropOnSpatial(event: DragEvent<HTMLDivElement>) {
    if (!event.dataTransfer.types.includes(FIELD_TOOL_TRANSFER)) return;
    event.preventDefault();
    const kind = spatialDragKind(event);
    const position = kind ? spatialDropPoint(event) : null;
    clearPaletteDrag();
    if (kind && position && event.dataTransfer.getData(FIELD_TOOL_TRANSFER) === kind)
      add(position, kind);
  }

  const clearTrace = () => {
    setTracePoints([]);
    setTraceCursor(null);
  };
  function finishTrace(samples: readonly RoboticsPoint[], drawn = false) {
    if (tool !== 'line' || samples.length < 2) {
      clearTrace();
      return;
    }
    const points = drawn
      ? simplifyFieldStroke(samples)
      : samples.filter(
          (point, index) =>
            index === 0 ||
            Math.hypot(
              point.xMeters - samples[index - 1]!.xMeters,
              point.yMeters - samples[index - 1]!.yMeters,
            ) >= 0.02,
        );
    if (
      points.length < 2 ||
      (points.length === 2 &&
        Math.hypot(
          points[0]!.xMeters - points[1]!.xMeters,
          points[0]!.yMeters - points[1]!.yMeters,
        ) < 0.02)
    )
      return clearTrace();
    saveStroke(inkRuns(studioMode ? world.field.obstacles : [], points), drawn);
  }
  function saveStroke(runs: ReturnType<typeof inkRuns>, drawn: boolean) {
    const stroke = appendInk(
      world,
      runs,
      studioMode ? penWidth / 1000 : 0.02,
      studioMode ? penColor : '#1e293b',
      studioMode,
    );
    if (!stroke) {
      setError('Достигнут лимит линий. Удалите лишние элементы разметки.');
      clearTrace();
      return;
    }
    const { world: next, key } = stroke;
    if (!key) return clearTrace();
    if (commit(next)) {
      setSelection(key);
      if (studioMode) presentSelection(key, next);
      else openDockProperties();
      if (!drawn || !studioMode) setTool('select');
      clearTrace();
    }
  }
  function handleTracePoint(raw: RoboticsPoint) {
    const point = studioMode ? inkPoint(world.field, raw, false, penWidth / 2000) : raw;
    if (!point) return;
    if (
      point.xMeters < 0 ||
      point.yMeters < 0 ||
      point.xMeters > world.field.widthMeters ||
      point.yMeters > world.field.heightMeters
    )
      return;
    if (tool === 'line') {
      if (
        tracePoints.length &&
        Math.hypot(
          point.xMeters - tracePoints[tracePoints.length - 1]!.xMeters,
          point.yMeters - tracePoints[tracePoints.length - 1]!.yMeters,
        ) < 0.02
      )
        return;
      setTracePoints((points) => [...points, point]);
      setTraceCursor(null);
      return;
    }
    if (tool === 'curve') {
      if (tracePoints.length < 2) {
        setTracePoints((points) => [...points, point]);
        setTraceCursor(null);
        return;
      }
      // Keep native editable Béziers on one surface. Where the curve crosses
      // an edge, split the same 32 legs that the viewport uses for its preview.
      const runs = studioMode
        ? inkRuns(world.field.obstacles, inkCurve(tracePoints[0]!, tracePoints[1]!, point))
        : [];
      if (runs.length > 1) return saveStroke(runs, false);
      const id = nextRoboticsObjectId(world, 'curve');
      const curve: RoboticsFloorMark = {
        ...createRoboticsCurve(id, tracePoints[0]!),
        ...(studioMode
          ? {
              widthMeters: penWidth / 1000,
              color: penColor,
              surfaceId: runs[0]?.surfaceId ?? null,
            }
          : {}),
        start: tracePoints[0]!,
        control: tracePoints[1]!,
        end: point,
      };
      const next = {
        ...world,
        field: {
          ...world.field,
          floorMarks: [...world.field.floorMarks, curve],
        },
      };
      if (commit(next)) {
        const key: RoboticsObjectKey = `mark:${id}`;
        setSelection(key);
        if (studioMode) presentSelection(key, next);
        else openDockProperties();
        setTool('select');
        clearTrace();
      }
    }
  }

  async function addImageFile(file: File, replaceId?: string) {
    if (running) return;
    const sourceWorld = world;
    try {
      const result = await optimizeFieldImage(file);
      const old = replaceId
        ? sourceWorld.field.visuals?.find((item) => item.id === replaceId)
        : undefined;
      const probe = old?.imageSensing ? await makeImageProbe(result.data) : undefined;
      if (latestWorldRef.current !== sourceWorld || latestRunningRef.current) {
        setError('Поле изменилось во время загрузки картинки. Выберите файл повторно.');
        return;
      }
      const visual = createImageVisual(
        sourceWorld,
        result.data,
        result.width,
        result.height,
        studioMode ? file.name : undefined,
      );
      if (
        replaceId &&
        !sourceWorld.field.visuals?.some((item) => item.kind === 'image' && item.id === replaceId)
      )
        return;
      const next = {
        ...world,
        field: {
          ...world.field,
          visuals: replaceId
            ? (sourceWorld.field.visuals ?? []).map((item) =>
                item.id === replaceId
                  ? {
                      ...visual,
                      id: replaceId,
                      xMeters: item.xMeters,
                      yMeters: item.yMeters,
                      widthMeters: item.widthMeters,
                      heightMeters: item.heightMeters,
                      rotationRadians: item.rotationRadians ?? 0,
                      imageOpacity: item.imageOpacity ?? 1,
                      ...(probe ? { imageSensing: true, imageProbe: probe } : {}),
                    }
                  : item,
              )
            : [...(world.field.visuals ?? []), visual],
        },
      };
      if (commit(next)) {
        selectAdded(('decoration:' + (replaceId ?? visual.id)) as RoboticsObjectKey);
        if (studioMode) {
          setSearchOpen(false);
          setTrackQuery('');
          setDockTab('tracks');
        }
      }
    } catch (error) {
      fail(error);
    }
  }
  async function readFieldFile(file: File) {
    if (running) return;
    const sourceWorld = world;
    if (file.size > MAX_FIELD_JSON_BYTES) return fail(new Error('JSON поля больше 500 КБ.'));
    try {
      const source = await file.text();
      if (latestWorldRef.current !== sourceWorld || latestRunningRef.current) {
        setError('Поле изменилось во время чтения JSON. Выберите файл повторно.');
        return;
      }
      const next = importRoboticsField(sourceWorld, source);
      if (
        !window.confirm(
          'Загрузить поле из JSON с его размерами, предметами и режимом 3D, если он задан? Электроника, код и конструкция робота останутся прежними.',
        )
      )
        return;
      if (commit(next, 'replace')) {
        setSelection(null);
        setObjectEditorOpen(false);
        clearTrace();
      }
    } catch (error) {
      fail(error);
    }
  }
  function exportFieldFile() {
    if (!allowExport) return;
    const blob = new Blob([exportRoboticsField(savedWorld ?? world)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'asa-lab-pole.json';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  function turning(
    current: { world: RoboticsWorldDocument; next: RoboticsWorldDocument; key: RoboticsObjectKey },
    gesture: { dx: number; alt: boolean; shift: boolean },
  ) {
    const pivot = fieldPivot(current.world, current.key);
    if (!pivot) throw Error('Для этого предмета поворот недоступен.');
    const yaw = fieldTurn(gesture.dx, gesture.alt, gesture.shift);
    if (current.key === 'robot') {
      const pose = current.world.initialPose;
      const world = sweepEditorRobot(current.next, {
        ...pose,
        headingRadians: pose.headingRadians + yaw,
      });
      const angle = world.initialPose.headingRadians - pose.headingRadians;
      return {
        world,
        preview: {
          key: 'robot' as const,
          yaw: Math.atan2(Math.sin(angle), Math.cos(angle)),
          pivot,
          dxMeters: 0,
          dyMeters: 0,
          ...pushPreview(current.key, current.world, world),
        },
      };
    }
    const next = yaw ? rotateRoboticsObject(current.world, current.key, yaw) : current.world;
    return { world: next, preview: { key: current.key, yaw, pivot, dxMeters: 0, dyMeters: 0 } };
  }
  function spatialMove(
    point: RoboticsPoint,
    gesture: { dx: number; alt: boolean; shift: boolean },
    final = false,
  ): SpatialObjectPreview | null {
    const current = spatialDrag.current;
    if (
      !current ||
      latestWorldRef.current !== current.world ||
      latestRunningRef.current ||
      ![point.xMeters, point.yMeters].every(Number.isFinite) ||
      point.xMeters < 0 ||
      point.yMeters < 0 ||
      point.xMeters > current.world.field.widthMeters ||
      point.yMeters > current.world.field.heightMeters
    ) {
      setDragLevel(undefined);
      return null;
    }
    let next: ReturnType<typeof moveFieldObject>;
    try {
      if (turnTool) {
        const result = turning(current, gesture);
        current.next = result.world;
        setTurnAngle(result.preview.yaw);
        return result.preview;
      }
      next = moveFieldObject(current, point, gesture.alt ? false : snap);
    } catch (error) {
      setDragLevel(undefined);
      if (final && (current.key.startsWith('body:') || current.key.startsWith('ball:')))
        fail(error);
      return null;
    }
    if (!parseRoboticsWorldDocument(next.world).ok) {
      setDragLevel(undefined);
      return null;
    }
    current.next = next.world;
    showDragLevel(current.next, current.key);
    return {
      key: current.key,
      dxMeters: next.dxMeters,
      dyMeters: next.dyMeters,
      ...pushPreview(current.key, current.world, next.world),
    };
  }

  function pointerDown(event: PointerEvent<SVGSVGElement>) {
    suppressNextCanvasClick.current = false;
    const object = (event.target as Element).closest('[data-scene-key]');
    const requestPan =
      !pointAction &&
      event.button === 0 &&
      event.pointerType !== 'touch' &&
      (observation || pan || (tool === 'select' && !object));
    emptyTap.current =
      studioMode &&
      requestPan &&
      event.isPrimary &&
      !pan &&
      !observation &&
      !cameraControl.spacePressed
        ? { id: event.pointerId, x: event.clientX, y: event.clientY }
        : null;
    if (cameraControl.pointerDown(event, requestPan)) {
      suppressNextCanvasClick.current = true;
      return;
    }
    if (observation || running || pan || event.button !== 0 || !event.isPrimary) return;
    const point = pointerPosition(event);
    if (!point) return;
    if (pointAction === 'start' && robotLocked) return;
    if (studioMode && (pointAction === 'start' || (tool === 'line' && !tracePoints.length))) {
      event.preventDefault();
      canvasRef.current?.focus({ preventScroll: true });
      const mode = pointAction === 'start' ? 'start' : freehand ? 'free' : 'line';
      const first = mode === 'start' ? point : inkPoint(world.field, point, false, penWidth / 2000);
      if (!first) return;
      if (mode === 'free') {
        setSelection(null);
        presentSelection(null);
      }
      strokeDrag.current = {
        id: event.pointerId,
        mode,
        x: event.clientX,
        y: event.clientY,
        samples: [first],
        moved: false,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
      suppressNextCanvasClick.current = true;
      return;
    }
    if (pointAction) return;
    const handle = (event.target as Element).closest('[data-vector-handle]');
    if (handle && tool === 'select') {
      const kind = handle.getAttribute('data-vector-kind') as FieldResizeKind | null;
      const part = handle.getAttribute('data-vector-handle') as FieldResizeHandle | null;
      const id = handle.getAttribute('data-vector-id');
      if (kind && part && id) {
        if (kind === 'mark' && positionLocked(world, `mark:${id}`)) return;
        event.preventDefault();
        resizeDrag.current = {
          pointerId: event.pointerId,
          svg: event.currentTarget,
          world,
          kind,
          id,
          part,
          next: world,
        };
        setObjectEditorOpen(false);
        event.currentTarget.setPointerCapture(event.pointerId);
        return;
      }
    }
    if (tool !== 'select') {
      event.preventDefault();
      if (tool === 'line' || tool === 'curve') canvasRef.current?.focus({ preventScroll: true });
      if (event.pointerType === 'touch') {
        // A first touch can still become a two-finger camera gesture. Place or
        // add a trace point only after a completed single-finger tap.
        pendingTouch.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
        return;
      }
      // The browser dispatches click after pointerDown/pointerUp. A completed
      // curve can already have switched to Select by then; do not reselect an
      // underlying robot instead of the freshly authored object.
      suppressNextCanvasClick.current = true;
      if (tool === 'line' || tool === 'curve') handleTracePoint(point);
      else add(point);
      return;
    }
    const target = (event.target as Element).closest('[data-scene-key]');
    const inputKey = target?.getAttribute('data-scene-key') as RoboticsObjectKey | null;
    if (!inputKey) {
      setSelection(null);
      if (studioMode) presentSelection(null);
      return;
    }
    const key = canonicalRoboticsObjectKey(
      world,
      studioMode ? topFieldProp(world, point, inputKey) : inputKey,
    );
    event.preventDefault();
    setSelection(key);
    setError(null);
    if (positionLocked(world, key)) {
      presentSelection(key);
      return;
    }
    if (studioMode) presentSelection(key);
    else setObjectEditorOpen(false);
    drag.current = {
      originX: event.clientX,
      pointerId: event.pointerId,
      svg: event.currentTarget,
      start: point,
      world,
      key,
      next: world,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function pointerMove(event: PointerEvent<SVGSVGElement>) {
    const tap = emptyTap.current;
    if (tap && Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > 5)
      emptyTap.current = null;
    if (cameraControl.pointerMove(event)) {
      suppressNextCanvasClick.current = true;
      return;
    }
    const stroke = strokeDrag.current;
    if (stroke?.id === event.pointerId && !running && !observation) {
      const point =
        stroke.mode === 'start' ? pointerPosition(event) : inkAt(event.clientX, event.clientY);
      if (
        !point ||
        (!stroke.moved && Math.hypot(stroke.x - event.clientX, stroke.y - event.clientY) < 4)
      )
        return;
      stroke.moved = true;
      if (stroke.mode === 'start') {
        setStartArrow([stroke.samples[0]!, point]);
      } else {
        if (stroke.mode === 'free') sampleFieldInk(stroke.samples, event.nativeEvent, inkAt);
        setTracePoints([...stroke.samples]);
        setTraceCursor(point);
      }
      return;
    }
    if (observation || pendingTouch.current?.pointerId === event.pointerId) return;
    const resizing = resizeDrag.current;
    if (resizing && resizing.pointerId === event.pointerId && !running) {
      const point = pointerPosition(event);
      if (!point) return;
      try {
        resizing.next = resizeRoboticsFieldHandle(
          resizing.world,
          resizing.kind,
          resizing.id,
          resizing.part,
          point,
        );
        setDraft(resizing.next);
        setError(null);
      } catch (error) {
        fail(error);
      }
      return;
    }
    if (!running && (tool === 'line' || tool === 'curve') && tracePoints.length) {
      setTraceCursor(pointerPosition(event));
      return;
    }
    if (!running && !pan && !cameraControl.spacePressed && isPlacementTool(tool)) {
      const position = pointerPosition(event);
      if (position) setPlacement({ tool, position });
      return;
    }
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId || running) return;
    const point = pointerPosition(event);
    if (!point) return;
    try {
      if (turnTool) {
        const result = turning(current, {
          dx: event.clientX - current.originX,
          alt: event.altKey,
          shift: event.shiftKey,
        });
        current.next = result.world;
        setTurnAngle(result.preview.yaw);
        setTopMove(result.preview);
        setDraft(current.next);
        setError(null);
        return;
      }
      const movedObject = moveFieldObject(current, point, event.altKey ? false : snap);
      current.next = movedObject.world;
      showDragLevel(current.next, current.key);
      setTopMove({
        key: current.key,
        dxMeters: movedObject.dxMeters,
        dyMeters: movedObject.dyMeters,
        ...pushPreview(current.key, current.world, movedObject.world),
      });
      setDraft(current.next);
      setError(null);
    } catch (error) {
      setDragLevel(undefined);
      if (!current.key.startsWith('body:') && !current.key.startsWith('ball:')) fail(error);
    }
  }
  function pointerUp(event: PointerEvent<SVGSVGElement>) {
    const tap = emptyTap.current;
    emptyTap.current = null;
    if (cameraControl.pointerUp(event)) {
      if (
        tap?.id === event.pointerId &&
        Math.hypot(event.clientX - tap.x, event.clientY - tap.y) <= 5
      ) {
        setSelection(null);
        presentSelection(null);
      }
      pendingTouch.current = null;
      suppressNextCanvasClick.current = true;
      return;
    }
    if (observation) return;
    const stroke = strokeDrag.current;
    if (stroke?.id === event.pointerId) {
      strokeDrag.current = undefined;
      suppressNextCanvasClick.current = true;
      setStartArrow(null);
      clearTrace();
      const a = stroke.samples[0]!,
        b =
          stroke.mode === 'start'
            ? pointerPosition(event)
            : (inkAt(event.clientX, event.clientY) ?? stroke.samples.at(-1));
      if (!b || running) return;
      const dx = b.xMeters - a.xMeters,
        dy = b.yMeters - a.yMeters;
      if (stroke.mode === 'start') {
        if (robotLocked) return;
        const headingRadians =
          Math.hypot(dx, dy) > 0.06 ? Math.atan2(dy, dx) : world.initialPose.headingRadians;
        if (commit({ ...world, initialPose: { ...a, headingRadians } })) {
          selectAdded('robot');
          setPointAction(undefined);
        }
      } else if (
        stroke.moved ||
        Math.hypot(event.clientX - stroke.x, event.clientY - stroke.y) >= 4
      ) {
        if (stroke.mode === 'free') sampleFieldInk(stroke.samples, event.nativeEvent, inkAt);
        finishTrace([...stroke.samples, b], stroke.mode === 'free');
      } else if (stroke.mode === 'line') handleTracePoint(a);
      return;
    }
    const touch = pendingTouch.current;
    if (touch?.pointerId === event.pointerId) {
      pendingTouch.current = null;
      suppressNextCanvasClick.current = true;
      if (!running && Math.hypot(event.clientX - touch.x, event.clientY - touch.y) < 6) {
        const point = pointerPosition(event);
        if (point) {
          if (tool === 'line' || tool === 'curve') handleTracePoint(point);
          else add(point);
        }
      }
      return;
    }
    const resizing = resizeDrag.current;
    if (resizing && resizing.pointerId === event.pointerId) {
      const point = pointerPosition(event);
      releaseDrag();
      if (!point || running || resizing.world !== world) return;
      try {
        const next = resizeRoboticsFieldHandle(
          resizing.world,
          resizing.kind,
          resizing.id,
          resizing.part,
          point,
        );
        if (commit(next)) {
          if (studioMode) presentSelection(selection, next);
          else openDockProperties();
        }
      } catch (error) {
        fail(error);
      }
      return;
    }
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const point = pointerPosition(event);
    releaseDrag();
    if (current.world !== world || running) return;
    if (
      point &&
      (current.key !== 'robot' || current.next.field === current.world.field) &&
      Math.hypot(point.xMeters - current.start.xMeters, point.yMeters - current.start.yMeters) <
        0.003
    ) {
      presentSelection(current.key);
      return;
    }
    try {
      if (turnTool) {
        const result = turning(current, {
          dx: event.clientX - current.originX,
          alt: event.altKey,
          shift: event.shiftKey,
        });
        if (
          (result.preview.yaw ||
            (current.key === 'robot' && result.world.field !== current.world.field)) &&
          commit(result.world, current.key === 'robot' ? 'robot' : 'edit')
        )
          presentSelection(current.key);
        return;
      }
      if (
        commit(
          point ? moveFieldObject(current, point, event.altKey ? false : snap).world : current.next,
          current.key === 'robot' ? 'robot' : 'edit',
        ) &&
        studioCatalog
      )
        presentSelection(current.key);
    } catch (error) {
      fail(error);
    }
  }
  function remove() {
    if (!selection || selection === 'robot' || running || positionLocked(world, selection)) return;
    try {
      if (commit(removeRoboticsObject(world, selection))) {
        setSelection(null);
        setObjectEditorOpen(false);
        if (propertiesButton.current?.getClientRects().length)
          requestAnimationFrame(() => propertiesButton.current?.focus());
      }
    } catch (error) {
      fail(error);
    }
  }
  function editCard(variant: FieldCatalogItem) {
    const spec = variant.studio;
    if (!spec || running) return false;
    if (previewItem) {
      setCatalogVariant(variant);
      setPreviewItem(variant);
      return true;
    }
    const editWorld =
      variant.baseHeightMeters !== undefined && isRoboticsWorldV3(world)
        ? setRoboticsPhysicsMode(world, 'spatial')
        : world;
    const field = world.field;
    const source = pickedItem;
    if (!source) return false;
    const { id } = source;
    const editLocked = variant.editLocked ?? source.editLocked ?? false;
    const previous = source.appearance ?? cardFor(source)?.studio?.appearance;
    // A coordinate edit must not reapply the catalogue mass, finish, locks or
    // dimensions. The current item may be an imported or resized body.
    if (variant.center || variant.baseHeightMeters !== undefined) {
      if (source.editLocked) return false;
      const base =
        variant.baseHeightMeters !== undefined
          ? { baseHeightMeters: variant.baseHeightMeters }
          : {};
      const next = { ...field };
      if ('kind' in source && field.bodies)
        next.bodies = field.bodies.map((b) =>
          b === source ? { ...b, ...variant.center, ...base } : b,
        );
      else if ('radiusMeters' in source)
        next.balls = field.balls.map((b) =>
          b === source ? { ...b, ...variant.center, ...base } : b,
        );
      else
        next.obstacles = field.obstacles.map((b) =>
          b === source
            ? {
                ...b,
                ...base,
                ...(variant.center
                  ? {
                      xMeters: variant.center.xMeters - b.widthMeters / 2,
                      yMeters: variant.center.yMeters - b.heightMeters / 2,
                    }
                  : {}),
              }
            : b,
        );
      return commit({ ...editWorld, field: { ...editWorld.field, ...next } });
    }
    const newSample = cardFor(source)?.id !== variant.id;
    if (source.editLocked && newSample) return false;
    const pose = newSample ? { label: variant.label } : {};
    const changedFinish = newSample || spec.appearance.material !== previous?.material;
    const updatedFinish =
      source.appearance ||
      changedFinish ||
      spec.appearance.massMode ||
      spec.appearance.color !== previous?.color
        ? { appearance: spec.appearance }
        : {};
    if ('kind' in source && source.kind === spec.kind) {
      const preset = buildCatalogBody(source.kind, id, source, variant);
      const next = {
        ...source,
        ...pose,
        editLocked,
        ...updatedFinish,
        massKg: spec.massKg,
        ...(changedFinish
          ? {
              slidingFrictionCoefficient: preset.slidingFrictionCoefficient,
              contactFrictionCoefficient: preset.contactFrictionCoefficient,
              restitution: preset.restitution,
            }
          : {}),
        ...(source.kind === 'can' && spec.kind === 'can' && newSample
          ? {
              radiusMeters: spec.diameterMm / 2000,
              heightMeters: spec.heightMm / 1000,
              inertiaFactor: spec.appearance.variantId.endsWith('-empty') ? 0.85 : 0.5,
            }
          : {}),
        ...(source.kind === 'box' && spec.kind === 'box'
          ? {
              fixed: variant.fixed ?? false,
              widthMeters: spec.widthMm / 1000,
              depthMeters: spec.depthMm / 1000,
              heightMeters: spec.heightMm / 1000,
            }
          : {}),
      };
      return commit({
        ...editWorld,
        field: { ...field, bodies: field.bodies!.map((body) => (body === source ? next : body)) },
      });
    }
    if (!('kind' in source) && 'radiusMeters' in source && spec.kind === 'ball') {
      const preset = buildCatalogBall(id, source, variant);
      if (
        preset.rollingResistanceCoefficient === undefined ||
        preset.contactFrictionCoefficient === undefined
      )
        return false;
      const next = {
        ...source,
        ...pose,
        editLocked,
        ...updatedFinish,
        massKg: spec.massKg,
        ...(changedFinish
          ? {
              ...(newSample ? { radiusMeters: spec.diameterMm / 2000 } : {}),
              ...(newSample ? { inertiaFactor: 2 / 3 } : {}),
              slidingFrictionCoefficient: preset.contactFrictionCoefficient,
              frictionCoefficient: preset.frictionCoefficient,
              rollingResistanceCoefficient: preset.rollingResistanceCoefficient,
              contactFrictionCoefficient: preset.contactFrictionCoefficient,
              restitution: preset.restitution,
            }
          : {}),
      };
      return commit({
        ...editWorld,
        field: { ...field, balls: field.balls.map((ball) => (ball === source ? next : ball)) },
      });
    }
    if (!('kind' in source) && !('radiusMeters' in source) && spec.kind === 'wall') {
      const board = buildCatalogWall(id, source, variant);
      const next = {
        ...source,
        ...pose,
        editLocked,
        appearance: spec.appearance,
        massKg: spec.massKg,
        widthMeters: board.widthMeters,
        heightMeters: board.heightMeters,
        verticalHeightMeters: spec.heightMm / 1000,
        // A board rotates about its centre, but its stored origin is the lower left corner.
        xMeters: source.xMeters + (source.widthMeters - board.widthMeters) / 2,
        yMeters: source.yMeters + (source.heightMeters - board.heightMeters) / 2,
      };
      return commit({
        ...editWorld,
        field: {
          ...field,
          obstacles: field.obstacles.map((wall) => (wall === source ? next : wall)),
        },
      });
    }
    return false;
  }
  function rotate(angle: number) {
    if (!selection || running || positionLocked(world, selection)) return false;
    try {
      if (selection === 'robot' && studioMode) {
        const pose = world.initialPose;
        const next = sweepEditorRobot(world, {
          ...pose,
          headingRadians: pose.headingRadians + angle,
        });
        if (next === world) return false;
        return commit(next, 'robot');
      }
      return commit(rotateRoboticsObject(world, selection, angle));
    } catch (error) {
      fail(error);
      return false;
    }
  }
  function paste() {
    if (!clipboard || running) return;
    if ('type' in clipboard) {
      try {
        const next = pasteMarking(world, clipboard);
        if (commit(next.world)) selectAdded(next.key, next.world);
      } catch (error) {
        fail(error);
      }
      return;
    }
    const field = world.field;
    let key: RoboticsObjectKey;
    let draft: RoboticsWorldDocument;
    if ('kind' in clipboard) {
      const id = nextRoboticsObjectId(world, clipboard.kind);
      key = ('body:' + id) as RoboticsObjectKey;
      draft = {
        ...world,
        field: { ...field, bodies: [...(field.bodies ?? []), { ...clipboard, id }] },
      };
    } else if ('radiusMeters' in clipboard) {
      const id = nextRoboticsObjectId(world, 'ball');
      key = ('ball:' + id) as RoboticsObjectKey;
      draft = { ...world, field: { ...field, balls: [...field.balls, { ...clipboard, id }] } };
    } else {
      const id = nextRoboticsObjectId(world, 'wall');
      key = ('wall:' + id) as RoboticsObjectKey;
      draft = {
        ...world,
        field: { ...field, obstacles: [...field.obstacles, { ...clipboard, id }] },
      };
    }
    const span =
      'radiusMeters' in clipboard
        ? 2 * clipboard.radiusMeters
        : Math.max(
            clipboard.widthMeters,
            'depthMeters' in clipboard ? clipboard.depthMeters : clipboard.heightMeters,
          );
    const step = Math.max(0.1, span + 0.02);
    let lastError: unknown;
    for (const [x, y] of [
      [1, 1],
      [1, 0],
      [0, 1],
      [-1, 0],
      [0, -1],
      [-1, -1],
      [0, 0],
    ] as const) {
      try {
        const next = translateRoboticsObject(draft, key, x * step, y * step);
        if (commit(next)) selectAdded(key, next);
        return;
      } catch (error) {
        lastError = error;
      }
    }
    fail(lastError);
  }
  useEffect(() => {
    if (!studioMode || observation || !active) return;
    const shortcut = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.shiftKey ||
        (event.target instanceof Element &&
          event.target.closest('input,textarea,select,[contenteditable=true],[role=dialog]'))
      )
        return;
      if (event.key === 'Escape' || event.key === 'Home') resetPointerMode();
      if (event.key === 'Escape') {
        if (moreObject) closeObjectDetails();
        else {
          setSelection(null);
          presentSelection(null);
          setTool('select');
          clearTrace();
          releaseDrag();
          setPan(false);
          setDrawingOptions(false);
        }
        return;
      }
      if (
        !running &&
        event.key === 'Delete' &&
        selection &&
        selection !== 'robot' &&
        !event.ctrlKey &&
        !event.metaKey
      ) {
        event.preventDefault();
        remove();
        return;
      }
      if (!(event.ctrlKey || event.metaKey) || running) return;
      if (event.code === 'KeyC' && copySource && !window.getSelection()?.toString())
        setClipboard(copySource);
      else if (event.code === 'KeyV' && clipboard) paste();
      else if (event.code === 'KeyD' && selection && selection !== 'robot') duplicate();
      else return;
      event.preventDefault();
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  });
  function duplicate() {
    if (!selection || selection === 'robot' || running) return;
    if (studioMode && copySource) setClipboard(copySource);
    const step = selection.startsWith('mark-group:') ? (world.field.tiles?.sizeMeters ?? 0.3) : 0.1;
    let lastError: unknown;
    for (const [dx, dy] of [
      [1, 1],
      [1, 0],
      [0, 1],
      [-1, 0],
      [0, -1],
      [-1, -1],
      [2, 0],
      [0, 2],
    ]) {
      try {
        const next = duplicateRoboticsObject(world, selection, {
          xMeters: step * dx!,
          yMeters: step * dy!,
        });
        if (commit(next.world)) selectAdded(next.key, next.world);
        return;
      } catch (error) {
        lastError = error;
      }
    }
    fail(lastError);
  }
  function fit() {
    if (!inking) resetPointerMode();
    if (!topView) {
      spatialControls.current?.fit();
      return;
    }
    cameraControl.fit(fieldBounds);
  }
  useLayoutEffect(() => {
    if (!fitTemplate) return;
    const frame = requestAnimationFrame(() => {
      if (topView) cameraControl.fit(fieldBounds);
      else spatialControls.current?.fit();
      setFitTemplate(false);
    });
    return () => cancelAnimationFrame(frame);
  }, [fitTemplate, topView, cameraControl, fieldBounds]);
  function focusRobot() {
    if (!inking) resetPointerMode();
    if (!topView) {
      spatialControls.current?.focus('robot');
      return;
    }
    const pose = state.pose;
    const radius = Math.max(
      world.robot.bodyLengthMeters,
      world.robot.bodyWidthMeters,
      world.robot.wheelTrackMeters,
      0.5,
    );
    cameraControl.fit({
      minX: pose.xMeters - radius,
      minY: pose.yMeters - radius,
      maxX: pose.xMeters + radius,
      maxY: pose.yMeters + radius,
    });
  }
  function focusSelection() {
    if (!inking) resetPointerMode();
    if (!selection) return;
    if (!topView) {
      spatialControls.current?.focus(selection);
      return;
    }
    if (selection === 'robot') return focusRobot();
    const nodes = canvasRef.current?.querySelectorAll<SVGGraphicsElement>(
      '[data-scene-key]:not([data-vector-handle])',
    );
    const points: RoboticsPoint[] = [];
    for (const node of nodes ?? []) {
      const key = node.getAttribute('data-scene-key') as RoboticsObjectKey;
      if (canonicalRoboticsObjectKey(world, key) !== selection) continue;
      const rect = node.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      const a = cameraControl.point(rect.left, rect.top);
      const b = cameraControl.point(rect.right, rect.bottom);
      if (a && b) points.push(a, b);
    }
    if (!points.length) return;
    cameraControl.fit({
      minX: Math.min(...points.map((p) => p.xMeters)),
      maxX: Math.max(...points.map((p) => p.xMeters)),
      minY: Math.min(...points.map((p) => p.yMeters)),
      maxY: Math.max(...points.map((p) => p.yMeters)),
    });
  }

  function closeProperties() {
    setPropertiesOpen(false);
    if (mobileDock) mobileDock.setCollapsed(true);
    const toggle = mobileDock ? mobileDockToggle : propertiesButton;
    const target = sharedPanels
      ? propertiesButton.current
          ?.closest('.robotics-lab')
          ?.querySelector<HTMLButtonElement>('.studio-inspector-toggle')
      : toggle.current;
    requestAnimationFrame(() => target?.focus({ preventScroll: true }));
  }
  const placement = useMemo(
    () =>
      rotationPreview && previewItem
        ? { tool: previewItem.kind, position: fieldCardOrigin(previewItem, world.field) }
        : hoverPlacement,
    [hoverPlacement, previewItem, rotationPreview, world.field],
  );
  const ghost = useMemo(() => {
    if (
      observation ||
      running ||
      !placement ||
      (!topView && (fieldView !== 'orbit' || !isSpatialPlacementTool(placement.tool)))
    ) {
      return null;
    }
    const rotating = rotationPreview && previewItem;
    const variant = rotating ? { ...previewItem, ...rotationPreview } : catalogVariant;
    const point = rotating
      ? placement.position
      : placementPoint(world, placement.tool, placement.position, snap, variant);
    if (!point) return null;
    try {
      const next = sceneAt(world, placement.tool, point, stamp, turns, variant, draftMarks, true);
      return {
        world: next.world,
        key: canonicalRoboticsObjectKey(next.world, next.key),
        valid: parseRoboticsWorldDocument(next.world).ok,
      };
    } catch {
      return null;
    }
  }, [
    fieldView,
    observation,
    placement,
    previewItem,
    rotationPreview,
    running,
    snap,
    stamp,
    draftMarks,
    topView,
    turns,
    world,
    catalogVariant,
  ]);
  let placementPreview: SpatialPlacement | null = null;
  if (
    (fieldView === 'orbit' ||
      (studioMode && topView && placement && isSpatialPlacementTool(placement.tool))) &&
    ghost?.key &&
    placement
  ) {
    const { key, valid } = ghost;
    const candidate = ghost.world.field;
    if (placement.tool === 'wall') {
      const object = candidate.obstacles.at(-1);
      if (object) placementPreview = { kind: 'wall', object, key, valid };
    } else if (placement.tool === 'ball') {
      const object = candidate.balls.at(-1);
      if (object) placementPreview = { kind: 'ball', object, key, valid };
    } else {
      const object = candidate.bodies?.at(-1);
      if (object?.kind === 'can') placementPreview = { kind: 'can', object, key, valid };
      if (object?.kind === 'box') placementPreview = { kind: 'box', object, key, valid };
    }
  }
  const renderDraft = observation ? null : draft;
  // In Studio the orthographic camera also draws structural edits. The
  // transparent projection is used only for pointer hit targets and handles.
  const editingPreview =
    !observation && !studioAssembly && Boolean(renderDraft || ghost || tracePoints.length);
  const topSvg = !studioAssembly && topView && (!spatialReady || editingPreview);
  const spatialDraft = topView && studioAssembly && !topMove ? renderDraft : null;
  // The gesture recognizer retains this snapshot from pointerdown. A preview
  // must never become an extra control point on the next React render.
  const orbitInk: FieldInkGesture | undefined =
    inking && fieldView === 'orbit'
      ? {
          radius: penWidth / 2000,
          mode: freehand ? 'free' : tool === 'curve' ? 'curve' : 'line',
          preview: (samples) => {
            if (freehand && selection) {
              setSelection(null);
              presentSelection(null);
            }
            if (!tracePoints.length && tool === 'line')
              setTracePoints(freehand ? samples.slice(0, -1) : [samples[0]!]);
            setTraceCursor(samples.at(-1)!);
          },
          finish: (samples, moved) => {
            setTraceCursor(null);
            if (tool === 'curve' || tracePoints.length) handleTracePoint(samples.at(-1)!);
            else if (moved) finishTrace(samples, freehand);
            else if (!freehand) handleTracePoint(samples[0]!);
          },
          cancel: () => {
            setTraceCursor(null);
            if (!tracePoints.length) setTracePoints([]);
          },
        }
      : undefined;
  const drawingStroke = useMemo(
    () =>
      startArrow
        ? { curve: false, points: startArrow, width: 0.025, color: '#6385e9' }
        : !observation &&
            studioMode &&
            (topView || fieldView === 'orbit') &&
            (tool === 'line' || tool === 'curve') &&
            tracePoints.length > 0
          ? {
              curve: tool === 'curve',
              freehand,
              points: traceCursor ? [...tracePoints, traceCursor] : tracePoints,
              width: penWidth / 1000,
              color: penColor,
            }
          : null,
    [
      startArrow,
      observation,
      studioMode,
      topView,
      fieldView,
      world.field.obstacles,
      freehand,
      tool,
      tracePoints,
      traceCursor,
      penWidth,
      penColor,
    ],
  );
  const drawingTools = drawingOptions || tool === 'line' || tool === 'curve';
  const pixelsPerMeter = cameraControl.camera?.pixelsPerMeter ?? fitScale;
  const scaleMeters = [10, 5, 2, 1, 0.5, 0.2, 0.1, 0.05, 0.02, 0.01, 0.005, 0.002, 0.001].find(
    (value) => value * pixelsPerMeter <= Math.min(84, cameraControl.viewport.width - 32),
  );
  const scene = renderDraft ?? (topView ? ghost?.world : undefined) ?? world;
  const previewState = renderDraft ? createRoboticsWorldState(renderDraft) : state;
  // Match the visible chassis between hardware packets. Program input and
  // the measured value in the instrument panel stay on the confirmed sample.
  const displayRange = useMemo(() => {
    if (guides.range === 'off') return undefined;
    const scene = renderDraft ?? world;
    const mount = rangeMount(studioAssembly, fittedDrive(studioAssembly, scene.robot));
    return (frame: RoboticsWorldState) =>
      studioRangeReading(
        studioAssembly,
        measureRoboticsDistance(
          scene,
          frame.pose,
          frame.balls,
          frame.bodies,
          mount,
          frame.chassis,
          circuitPing === undefined,
        ),
        circuitPing,
      );
  }, [guides.range, renderDraft, world, studioAssembly, circuitPing]);
  const previewDistance = renderDraft && displayRange ? displayRange(previewState) : distance;
  const primaryInstalled =
    !studioAssembly ||
    studioAssembly.selected === 'ev3' ||
    ((studioAssembly.selected === 'user' || studioAssembly.selected === 'round') &&
      studioAssembly.rovers?.[studioAssembly.selected]?.parts?.sensor !== null);
  const auxiliary =
    !primaryInstalled && (dockTab === 'field' || fieldSettingsOpen || selection === 'robot')
      ? rangeSockets(world, studioAssembly).find((m) => m.enabled)
      : undefined;
  const seenGroups = new Set<string>();
  const objects: { key: RoboticsObjectKey; label: string }[] = [
    { key: 'robot', label: 'Старт робота' },
    ...world.field.obstacles.map((item) => ({
      key: `wall:${item.id}` as const,
      label: `${item.label ?? 'Стена'} · ${item.id}`,
    })),
    ...world.field.balls.map((item) => ({
      key: `ball:${item.id}` as const,
      label: `${item.label ?? 'Мяч'} · ${item.id}`,
    })),
    ...(world.field.bodies ?? []).map((item) => ({
      key: `body:${item.id}` as const,
      label: `${item.label ?? (item.kind === 'can' ? 'Банка' : 'Брусок')} · ${item.id}`,
    })),
    ...(world.field.visuals ?? []).map((item) => ({
      key: `decoration:${item.id}` as const,
      label: `${item.label ?? item.kind} · ${item.id}`,
    })),
    ...world.field.floorMarks.flatMap((item) => {
      if (item.groupId) {
        if (seenGroups.has(item.groupId)) return [];
        seenGroups.add(item.groupId);
      }
      return [
        {
          key: item.groupId
            ? (`mark-group:${item.groupId}` as const)
            : (`mark:${item.id}` as const),
          label: `${item.label ?? (item.kind === 'area' ? 'Зона' : 'Линия')} · ${item.groupId ?? item.id}`,
        },
      ];
    }),
  ];
  const detailCard =
    selection && objectEditorOpen && objects.some((item) => item.key === selection) ? (
      <div
        className="robotics-field-object-dock"
        role="dialog"
        aria-label="Параметры выбранного объекта"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            closeObjectDetails();
          }
        }}
      >
        <div className="robotics-object-flyout-header">
          <strong>
            {objects.find((item) => item.key === selection)?.label?.split(' · ')[0] ?? 'Объект'}
          </strong>
          <button
            type="button"
            aria-label="Закрыть параметры объекта"
            onClick={() => {
              closeObjectDetails();
            }}
          >
            ×
          </button>
        </div>
        <RobotObjectInspector
          studioMode={studioMode}
          world={world}
          selection={selection}
          running={running || positionLocked(world, selection)}
          onCommit={commit}
          onError={setError}
          onRotate={rotate}
          onDuplicate={duplicate}
          onRemove={remove}
        />
      </div>
    ) : null;
  const currentFieldLabel =
    world.field.templateLabel ?? (objects.length === 1 ? 'Пустое поле' : 'Моё поле');
  const quickSave = studioMode && extended && Boolean(studioFields?.save);
  const imageButton = (
    <button
      type="button"
      title="Загрузить изображение PNG, JPEG или WebP"
      disabled={running}
      aria-label="Добавить изображение"
      onClick={() => {
        replaceImage.current = undefined;
        imageInputRef.current?.click();
      }}
    >
      <FieldPanelIcon name="image" />
      <span>Картинка</span>
    </button>
  );
  const fieldFiles = (
    <section
      className="robotics-field-palette-section robotics-field-import-section"
      aria-label="Файлы поля"
    >
      <h3>Файлы поля</h3>
      <div className="robotics-field-file-actions">
        {quickSave ? (
          <button
            type="button"
            title="Сохранить поле в мои поля"
            aria-label="Сохранить поле в мои поля"
            aria-haspopup="dialog"
            disabled={running}
            onClick={() => setGallery('save')}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              aria-hidden="true"
            >
              <path d="M4 3h12l5 5v13H3V3ZM7 3v6h9V3M7 21v-8h10v8" />
            </svg>
          </button>
        ) : (
          imageButton
        )}
        {allowExport ? (
          <button
            type="button"
            title="Скачать поле и предметы в JSON"
            aria-label="Экспортировать поле JSON"
            onClick={exportFieldFile}
          >
            <FieldPanelIcon name="download" />
            <span>Сохранить JSON</span>
          </button>
        ) : null}
        <button
          type="button"
          title="Заменить поле из локального JSON, сохранив робота, электронику и код"
          disabled={running}
          aria-label="Импортировать поле JSON"
          onClick={() => jsonInputRef.current?.click()}
        >
          <FieldPanelIcon name="upload" />
          <span>Импорт JSON</span>
        </button>
      </div>
    </section>
  );
  function chooseDrawingTool(kind: Tool, variant?: FieldCatalogItem, tile?: RoboticsTileStampKind) {
    resetPointerMode();
    setPreviewItem(undefined);
    setDrawingOptions(false);
    setMoreObject(false);
    setCatalogVariant(variant);
    if (tile) {
      setStamp(tile);
      if (studioMode) {
        setTurns(0);
        const size = world.field.tiles?.sizeMeters ?? 0.3;
        const origin = (extent: number) =>
          Math.max(0, Math.floor((extent - size) / size / 2) * size);
        try {
          const fresh = createRoboticsTileStamp(tile, world, {
            xMeters: origin(world.field.widthMeters),
            yMeters: origin(world.field.heightMeters),
          });
          setStampPreview(
            fresh.world.field.floorMarks.slice(world.field.floorMarks.length).map((m) =>
              isCourseMark(m)
                ? {
                    ...m,
                    color: zoneColors[m.zone.role],
                    zone: { ...m.zone, ink: m.zone.role !== 'checkpoint' },
                  }
                : m,
            ),
          );
        } catch (error) {
          fail(error);
          return;
        }
      }
    }
    releaseDrag();
    clearTrace();
    setPlacement(null);
    if (
      studioMode &&
      !topView &&
      (kind === 'line' || kind === 'curve' || kind === 'stamp' || kind === 'text')
    )
      setFitTemplate(true);
    setFieldView('top');
    setTool(kind);
    setSelection(null);
    // Keep the floating inspector out of the way of the drawing gesture.
    setObjectEditorOpen(false);
    setPan(false);
    setError(null);
    if (window.matchMedia('(max-width: 760px)').matches) setPropertiesOpen(false);
  }
  const canEditSelection =
    !running && selection !== 'robot' && objects.some((object) => object.key === selection);
  const previewCameras = [
    ['top', 'Всё поле сверху', 'top'],
    ['orbit', 'Всё поле в перспективе', 'cube'],
    ['near', 'Приблизиться к роботу', 'cube'],
    ['follow', 'Следовать за роботом', 'target'],
    ['pilot', 'От первого лица', 'front'],
  ] as const;
  function lookAtRobot() {
    changeFieldView('orbit', 'near');
    setCloseView(true);
  }
  useEffect(() => {
    if (!active || !request || !spatialReady || fieldView !== 'orbit' || robotCamera) return;
    if (request === 'near') spatialControls.current?.focus('robot');
    else spatialControls.current?.fit();
    setRequest(null);
  }, [request, fieldView, active, spatialReady, robotCamera]);
  const previewTools = (
    <div className="studio-camera-rail" role="group" aria-label="Камера поля и старт робота">
      {previewCameras.map(([id, label, icon]) => (
        <button
          key={id}
          type="button"
          title={label}
          aria-label={label}
          aria-pressed={(robotCamera ?? (closeView ? 'near' : fieldView)) === id}
          onClick={() => {
            if (id === 'near') return lookAtRobot();
            changeFieldView(id === 'top' ? 'top' : 'orbit', id === 'orbit' ? 'overview' : null);
            if (id === 'top') setFitTemplate(true);
            if (id === 'follow' || id === 'pilot') setPreviewTracking(id);
          }}
        >
          {id === 'near' ? (
            <FieldPanelIcon name="robot" />
          ) : id === 'pilot' || id === 'follow' ? (
            <FieldPanelIcon name={id} />
          ) : (
            <StudioIcon name={icon} />
          )}
        </button>
      ))}
      {onReturn && (
        <button
          type="button"
          title="На старт · сохранить сдвинутые предметы"
          aria-label="Вернуть робота на старт"
          onClick={onReturn}
        >
          <StudioIcon name="flag" />
        </button>
      )}
    </div>
  );
  const toolbar = (
    <div
      className="robotics-field-toolbar"
      data-tracking={robotCamera}
      data-observation={observation}
      role="toolbar"
      aria-label="Инструменты поля"
    >
      <div className="robotics-field-toolbar-primary">
        <div className="robotics-field-view-switch" role="group" aria-label="Камера поля">
          {studioMode && onReturn && (
            <button
              type="button"
              title="На старт · сохранить сдвинутые предметы"
              aria-label="Вернуть робота на старт"
              onClick={onReturn}
            >
              <StudioIcon name="flag" />
            </button>
          )}
          {FIELD_VIEWS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              title={label}
              aria-label={label}
              data-camera-view={id}
              aria-pressed={fieldView === id && !robotCamera}
              onClick={() => changeFieldView(id)}
            >
              {id === 'orbit' ? (
                <FieldPanelIcon name="perspective" />
              ) : (
                <StudioIcon name={id === 'top' ? 'top' : 'side'} />
              )}
              <span>{observation && id === 'orbit' ? '3D' : label}</span>
            </button>
          ))}
          {studioMode &&
            !observation &&
            (['follow', 'pilot'] as const).map((mode) => {
              const title = mode === 'pilot' ? 'От первого лица' : 'Следовать за роботом';
              return (
                <button
                  type="button"
                  className={'studio-camera-' + mode}
                  title={title}
                  aria-label={title}
                  aria-pressed={robotCamera === mode}
                  key={mode}
                  onClick={() => {
                    releaseDrag();
                    clearTrace();
                    setPan(false);
                    setTool('select');
                    setPlacement(null);
                    setPreviewItem(undefined);
                    changeFieldView('orbit', null);
                    setTracking(mode === robotCamera ? undefined : mode);
                  }}
                >
                  <FieldPanelIcon name={mode === 'pilot' ? 'pilot' : 'follow'} />
                </button>
              );
            })}
        </div>
        <div className="robotics-field-zoom" hidden={Boolean(robotCamera)}>
          <button
            type="button"
            aria-label="Отдалить поле"
            title="Отдалить поле"
            disabled={
              topView
                ? (cameraControl.camera?.pixelsPerMeter ?? 1) <= FIELD_CAMERA_MIN_SCALE
                : !spatialReady
            }
            onClick={() => stepZoom(-1)}
          >
            −
          </button>
          <output aria-label="Масштаб поля">{Math.round(zoom * 100)}%</output>
          <button
            type="button"
            aria-label="Приблизить поле"
            title="Приблизить поле"
            disabled={
              topView
                ? (cameraControl.camera?.pixelsPerMeter ?? 1) >= FIELD_CAMERA_MAX_SCALE
                : !spatialReady
            }
            onClick={() => stepZoom(1)}
          >
            +
          </button>
        </div>
      </div>
      <div className="robotics-field-toolbar-scroll">
        <button
          ref={propertiesButton}
          type="button"
          hidden={observation || Boolean(mobileDock) || sharedPanels}
          className="robotics-button robotics-properties-toggle robotics-field-catalog-toggle"
          aria-controls="robotics-field-catalog"
          aria-expanded={propertiesOpen}
          title="Показать элементы поля и их настройки"
          onClick={() => {
            if (dockTab !== 'objects') {
              setDockTab('objects');
              setPropertiesOpen(true);
            } else {
              setPropertiesOpen((value) => !value);
            }
          }}
        >
          <span aria-hidden="true">▦</span>
          Элементы поля
        </button>
        <div className="robotics-field-view-tools" aria-label="Вид и привязка поля">
          <button
            type="button"
            aria-label="Показать поле целиком"
            title="Показать поле целиком"
            disabled={!topView && !spatialReady}
            onClick={fit}
          >
            <StudioIcon name="fit" />
            <span className="studio-field-caption">Всё поле</span>
          </button>
          <button
            type="button"
            aria-label="К роботу"
            title="Приблизиться к роботу"
            disabled={!topView && !spatialReady}
            onClick={studioMode ? lookAtRobot : focusRobot}
          >
            <FieldPanelIcon name="robot" />
            <span>Робот</span>
          </button>
          <button
            type="button"
            aria-label="К выделенному"
            hidden={observation}
            title="К выделенному"
            disabled={!selection || (!topView && !spatialReady)}
            onClick={focusSelection}
          >
            <StudioIcon name="balance" />
            <span>Выбор</span>
          </button>
          <label className="robotics-grid-toggle" hidden={observation} title="Сетка">
            <input
              type="checkbox"
              aria-label="Сетка"
              checked={showGrid}
              onChange={(event) => onShowGridChange(event.target.checked)}
            />
            <StudioIcon name="catalog" />
            Сетка
          </label>
          <label
            className="robotics-grid-toggle"
            hidden={observation}
            title={
              studioMode
                ? 'Мягкая привязка · Alt временно отключает'
                : 'Привязка предметов к сетке и фрагментов трассы к плиткам'
            }
          >
            <input
              type="checkbox"
              aria-label="Привязка"
              checked={Boolean(snap)}
              disabled={running || (!studioMode && !topView)}
              onChange={(event) => (studioMode ? setSoftSnap : setFullSnap)(event.target.checked)}
            />
            <FieldPanelIcon name="snap" />
            Привязка
          </label>
          <button
            type="button"
            className="studio-field-shortcut studio-field-select"
            hidden={observation}
            title="Выбирать и перемещать предметы"
            aria-label="Выбирать предметы"
            aria-pressed={tool === 'select' && !turnTool && !pan && !pointAction && !robotCamera}
            disabled={running}
            onClick={() => {
              resetPointerMode();
              setPreviewItem(undefined);
              releaseDrag();
              clearTrace();
              setPlacement(null);
              setPan(false);
              setTool('select');
            }}
          >
            <StudioIcon name="select" />
            <span>Предметы</span>
          </button>
          <button
            type="button"
            className="studio-field-pan"
            aria-label="Перемещать вид поля"
            title={topView ? 'Перемещать вид поля' : 'Управлять камерой без выбора предметов'}
            hidden={observation}
            aria-pressed={pan}
            disabled={!topView && !spatialReady}
            onClick={() => {
              resetPointerMode();
              setPreviewItem(undefined);
              releaseDrag();
              clearTrace();
              setPlacement(null);
              setPan((value) => !value);
              setTool('select');
            }}
          >
            <StudioIcon name="orbit" />
            <span>Рука</span>
            <span className="studio-field-pan-caption">Камера</span>
          </button>
          <div className="studio-field-shortcut studio-field-actions" hidden={observation}>
            {studioMode && (
              <>
                <button
                  type="button"
                  title="Повернуть предмет · тяните кольцо оси или сам предмет"
                  aria-label="Повернуть предмет"
                  aria-pressed={turnTool}
                  disabled={running}
                  onClick={() => {
                    resetPointerMode();
                    releaseDrag();
                    clearTrace();
                    setTool('select');
                    setPan(false);
                    setPreviewItem(undefined);
                    setTurnTool(!turnTool);
                  }}
                >
                  <StudioIcon name="rotate" />
                </button>
                <button
                  type="button"
                  title="Рисовать линию от руки · правая кнопка вращает поле"
                  aria-label="Рисовать линию от руки"
                  aria-pressed={tool === 'line' && freehand}
                  disabled={running || isMaxed('line')}
                  onClick={() => {
                    chooseDrawingTool('line');
                    setFreehand(true);
                  }}
                >
                  <StudioIcon name="pencil" />
                  <span className="studio-field-caption">Карандаш</span>
                </button>
              </>
            )}
            <button
              type="button"
              title="Прямой отрезок"
              aria-label="Начертить линию"
              aria-pressed={tool === 'line' && !freehand}
              disabled={running || isMaxed('line')}
              onClick={() => chooseDrawingTool('line')}
            >
              <FieldPanelIcon name="trace" />
              {studioMode && <span className="studio-field-caption">Линия</span>}
            </button>
            {studioMode && (
              <button
                type="button"
                title="Толщина и цвет линии, текст и картинка"
                aria-label="Настройки рисования"
                aria-expanded={drawingOptions}
                disabled={running}
                onClick={() => setDrawingOptions(!drawingOptions)}
              >
                <FieldPanelIcon name="tune" />
              </button>
            )}
            {studioMode &&
              (['erase', 'start'] as const).map((action) => {
                const title = action === 'start' ? 'Поставить робота' : 'Стереть линию';
                return (
                  <button
                    type="button"
                    title={title}
                    aria-label={title}
                    key={action}
                    aria-pressed={pointAction === action}
                    disabled={running || (action === 'start' && robotLocked)}
                    onClick={() => {
                      chooseDrawingTool('select');
                      setPointAction(action === pointAction ? undefined : action);
                    }}
                  >
                    <StudioIcon name={action === 'start' ? 'flag' : 'erase'} />
                  </button>
                );
              })}
            <button
              type="button"
              className="studio-field-duplicate"
              title="Дублировать выделенное"
              aria-label="Дублировать выделенное"
              disabled={!canEditSelection}
              onClick={duplicate}
            >
              <FieldPanelIcon name="duplicate" />
            </button>
            {studioMode && (
              <button
                type="button"
                title="Вставить из буфера (Ctrl+V)"
                aria-label="Вставить из буфера"
                disabled={!clipboard || running}
                onClick={paste}
              >
                <StudioIcon name="paste" />
              </button>
            )}
            <button
              type="button"
              title="Удалить выделенное"
              aria-label="Удалить выделенное"
              disabled={!canEditSelection || positionLocked(world, selection)}
              onClick={remove}
            >
              <FieldPanelIcon name="remove" />
            </button>
          </div>
          <div
            className="robotics-field-history"
            role="group"
            aria-label="История изменений поля"
            hidden={observation}
          >
            <button
              type="button"
              aria-label="Отменить"
              title="Шаг назад — отменить последнее изменение"
              disabled={observation || running || !canUndo}
              onClick={onUndo}
            >
              <FieldPanelIcon name="undo" />
              <span>Назад</span>
            </button>
            <button
              type="button"
              aria-label="Повторить"
              title="Шаг вперёд — вернуть отменённое изменение"
              disabled={observation || running || !canRedo}
              onClick={onRedo}
            >
              <FieldPanelIcon name="redo" />
              <span>Вперёд</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
  return (
    <>
      <span className="robotics-visually-hidden" data-testid="robotics-physics-mode">
        {!extended
          ? 'Прежняя модель'
          : getRoboticsPhysicsMode(world) === 'spatial'
            ? 'Динамика 3D'
            : getRoboticsPhysicsMode(world) === 'dynamic'
              ? 'Динамика 2D'
              : 'Учебный'}
      </span>
      {studioMode && observation
        ? null
        : toolbarHost
          ? createPortal(
              studioMode && !observation ? (
                <>
                  <ToolbarPager back />
                  {toolbar}
                  <ToolbarPager />
                </>
              ) : (
                toolbar
              ),
              toolbarHost,
            )
          : toolbar}
      {/* Keep the same native picker while the dock changes position at
          the phone breakpoint, including during an OS file dialog. */}
      <input
        ref={imageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="robotics-visually-hidden"
        tabIndex={-1}
        aria-label="Файл изображения поля"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void addImageFile(file, replaceImage.current);
          replaceImage.current = undefined;
        }}
      />
      <input
        ref={jsonInputRef}
        type="file"
        accept=".json,application/json"
        className="robotics-visually-hidden"
        tabIndex={-1}
        aria-label="Файл JSON поля"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void readFieldFile(file);
        }}
      />
      {error && !observation ? (
        <p className="robotics-field-error robotics-scene-error" role="alert">
          {error}
        </p>
      ) : null}
      <div
        className="robotics-field-editor-body"
        data-properties-open={!observation && propertiesOpen}
        data-mobile-dock={mobileDock ? (mobileDock.collapsed ? 'folded' : 'open') : undefined}
        data-observation={observation}
        data-compact-dock={compactDock}
        onPointerDownCapture={(event) =>
          panePointers.current.set(event.pointerId, event.target as Element)
        }
        onPointerUpCapture={(event) => panePointers.current.delete(event.pointerId)}
        onPointerCancelCapture={(event) => panePointers.current.delete(event.pointerId)}
        onLostPointerCapture={(event) => panePointers.current.delete(event.pointerId)}
      >
        <div className="robotics-field-stage" data-view={fieldView}>
          <div
            ref={viewportRef}
            className="robotics-field-viewport"
            data-top-artwork={topSvg ? 'svg' : 'webgl'}
          >
            {active && onRightRobot && (
              <button
                type="button"
                className="studio-right-robot"
                aria-label="Поставить робота на колёса"
                title="Поставить на колёса здесь, сохранив положение предметов"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  onRightRobot();
                }}
              >
                <StudioIcon name="rotate" />
                На колёса
              </button>
            )}
            {active && studioMode && observation && previewTools}
            {studioMode && active && !observation && !running && drawingTools && (
              <div
                className="studio-drawing-settings"
                role="toolbar"
                aria-label="Рисование на поле"
              >
                {widthInput('Толщина линии трассы, мм')}
                <input
                  type="color"
                  aria-label="Цвет линии трассы"
                  title="Цвет линии"
                  value={penColor}
                  disabled={running}
                  onChange={(e) => setPenColor(e.target.value)}
                />

                <button
                  type="button"
                  title="Надпись"
                  aria-label="Надпись на поле"
                  aria-pressed={tool === 'text'}
                  onClick={() => {
                    setDrawingOptions(false);
                    chooseDrawingTool('text');
                  }}
                >
                  T
                </button>
                <button
                  type="button"
                  title="Рисовать кривую по трём точкам"
                  aria-label="Рисовать кривую"
                  aria-pressed={tool === 'curve'}
                  disabled={running || isMaxed('curve')}
                  onClick={() => chooseDrawingTool('curve')}
                >
                  <StudioIcon name="pencil" />
                </button>
                {(['area', 'rectangle', 'circle'] as const).map((kind) => (
                  <button
                    type="button"
                    className="studio-draw-shape"
                    key={kind}
                    aria-label={TOOLS.find((t) => t.id === kind)?.label}
                    title={TOOLS.find((t) => t.id === kind)?.label}
                    disabled={running || isMaxed(kind)}
                    onClick={() => chooseDrawingTool(kind)}
                  >
                    {kind === 'area' ? '▨' : kind === 'circle' ? '○' : '□'}
                  </button>
                ))}
                {imageButton}
                {!drawingStroke && (
                  <button
                    type="button"
                    onClick={() => {
                      setDrawingOptions(false);
                      if (tool === 'line' || tool === 'curve') chooseDrawingTool('select');
                    }}
                    aria-label="Закрыть настройки рисования"
                  >
                    ×
                  </button>
                )}
              </div>
            )}
            {active && studioMode && !observation && !drawingTools && (
              <div className="studio-field-course" data-effects={guides.finishEffects}>
                <CourseSummary state={state} world={world} running={running} />
              </div>
            )}
            <div
              ref={canvasRef}
              className="robotics-field-canvas robotics-field-scroll"
              aria-hidden={!topView}
              tabIndex={topView ? 0 : -1}
              role="group"
              aria-label="Полотно поля"
              data-pan={observation || pan || cameraControl.spacePressed}
              data-camera-gesturing={cameraControl.gesturing}
              onPointerDownCapture={(event) => {
                if (
                  studioMode &&
                  topView &&
                  event.button === 2 &&
                  (observation || tool === 'select' || inking)
                ) {
                  event.preventDefault();
                  beginTilt(event);
                }
              }}
              onContextMenu={(event) => {
                if (studioMode && (observation || tool === 'select' || inking))
                  event.preventDefault();
              }}
              onPointerEnter={cameraControl.enter}
              onPointerLeave={() => {
                cameraControl.leave();
                setPlacement(null);
              }}
              data-drawing={tracePoints.length > 0}
              data-drop-hover={dropHover}
              onClick={(event) => {
                if (suppressNextCanvasClick.current) {
                  suppressNextCanvasClick.current = false;
                  return;
                }
                if (
                  observation ||
                  running ||
                  pan ||
                  cameraControl.spacePressed ||
                  tool !== 'select'
                )
                  return;
                const target = (event.target as Element).closest('[data-scene-key]');
                const key = target?.getAttribute('data-scene-key') as RoboticsObjectKey | null;
                if (pointAction === 'start') {
                  if (robotLocked) return;
                  const point = pointAt(event.clientX, event.clientY);
                  if (
                    point &&
                    commit({ ...world, initialPose: { ...world.initialPose, ...point } })
                  ) {
                    selectAdded('robot');
                    setPointAction(undefined);
                  }
                  return;
                }
                if (pointAction === 'erase') {
                  if (key && (key.startsWith('mark:') || key.startsWith('mark-group:'))) {
                    if (positionLocked(world, key)) {
                      const selectedKey = canonicalRoboticsObjectKey(world, key);
                      setPointAction(undefined);
                      setSelection(selectedKey);
                      presentSelection(selectedKey);
                      setError('Чтобы стереть разметку, откройте замок в её карточке.');
                      return;
                    }
                    try {
                      if (commit(removeRoboticsObject(world, key))) {
                        setSelection(null);
                        setObjectEditorOpen(false);
                        setPointAction(undefined);
                      }
                    } catch (error) {
                      fail(error);
                    }
                  }
                  return;
                }
                if (key) {
                  const point =
                    studioMode && topView ? pointAt(event.clientX, event.clientY) : null;
                  const selectedKey = canonicalRoboticsObjectKey(
                    world,
                    point ? topFieldProp(world, point, key) : key,
                  );
                  setSelection(selectedKey);
                  presentSelection(selectedKey);
                }
              }}
              onDragOver={observation ? undefined : dragOverCanvas}
              onDragLeave={observation ? undefined : dragLeaveCanvas}
              onDrop={observation ? undefined : dropOnCanvas}
              onKeyDown={(event) => {
                if (event.target !== event.currentTarget) return;
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  resetPointerMode();
                  setSelection(null);
                  presentSelection(null);
                  cameraControl.cancel();
                  pendingTouch.current = null;
                  setPlacement(null);
                  suppressNextCanvasClick.current = true;
                  clearTrace();
                  releaseDrag();
                  setTool('select');
                  setPan(false);
                }
                if (!observation && event.key === 'Enter' && tool === 'line') {
                  event.preventDefault();
                  finishTrace(tracePoints);
                  return;
                }
                if (event.key === 'Home') {
                  event.preventDefault();
                  fit();
                }
                if (event.key === '+' || event.key === '=') {
                  event.preventDefault();
                  stepZoom(1);
                }
                if (event.key === '-') {
                  event.preventDefault();
                  stepZoom(-1);
                }
                if (!observation && (event.key === 'Delete' || event.key === 'Backspace')) {
                  event.preventDefault();
                  remove();
                }
              }}
            >
              <div className="robotics-field-camera-surface">
                <RobotField
                  world={scene}
                  studioAssembly={studioAssembly}
                  renderLayer={
                    studioAssembly || (spatialReady && !editingPreview) ? 'interaction' : 'full'
                  }
                  projection={projection}
                  state={previewState}
                  {...(guides.range === 'always' ? { distance: previewDistance } : {})}
                  showGrid={showGrid}
                  showZones={guides.zones}
                  showLabels={guides.labels}
                  selection={observation ? null : selection}
                  ghost={placementPreview && studioMode ? null : ghost}
                  editable={!observation && !running && !pan}
                  onPointerDown={pointerDown}
                  onPointerMove={pointerMove}
                  onPointerUp={pointerUp}
                  onPointerCancel={() => {
                    cameraControl.cancel();
                    pendingTouch.current = null;
                    setPlacement(null);
                    releaseDrag();
                    clearTrace();
                    suppressNextCanvasClick.current = true;
                  }}
                  onLostPointerCapture={(event) => {
                    cameraControl.lostPointerCapture(event);
                    if (
                      strokeDrag.current?.id === event.pointerId ||
                      drag.current?.pointerId === event.pointerId ||
                      resizeDrag.current?.pointerId === event.pointerId
                    )
                      releaseDrag();
                  }}
                  onContextMenu={(event) => {
                    if (observation || (tool !== 'line' && tool !== 'curve')) return;
                    event.preventDefault();
                    if (studioMode) return;
                    if (tool === 'line') finishTrace(tracePoints);
                    else clearTrace();
                  }}
                  draftStroke={
                    !observation &&
                    !drawingStroke &&
                    (tool === 'line' || tool === 'curve') &&
                    tracePoints.length
                      ? { kind: tool, points: tracePoints, cursor: traceCursor }
                      : null
                  }
                />
              </div>
            </div>
            {cameraControl.camera ? (
              <div
                className="robotics-field-spatial-viewport"
                onDragOver={!observation && fieldView === 'orbit' ? dragOverSpatial : undefined}
                onDragLeave={!observation && fieldView === 'orbit' ? dragLeaveCanvas : undefined}
                onDrop={!observation && fieldView === 'orbit' ? dropOnSpatial : undefined}
              >
                <Suspense
                  fallback={
                    <p className="robotics-spatial-notice" role="status">
                      Открываем 3D-вид…
                    </p>
                  }
                >
                  <RobotFieldSpatialView
                    guides={guides}
                    world={spatialDraft ?? world}
                    roundRobot={roundRobot}
                    studioAssembly={studioAssembly}
                    autoFrameField={autoFrameField}
                    stroke={drawingStroke}
                    state={spatialDraft ? previewState : state}
                    distance={topView && renderDraft ? previewDistance : distance}
                    showGrid={showGrid}
                    selection={observation ? null : selection}
                    view={fieldView}
                    robotCamera={robotCamera}
                    active={active && !(topView && editingPreview)}
                    topMove={
                      rotationPreview && !previewItem && selection && !running && !observation
                        ? { key: selection, dxMeters: 0, dyMeters: 0, angles: rotationPreview }
                        : topView && renderDraft && studioAssembly
                          ? topMove
                          : null
                    }
                    playing={playing && running}
                    displayRange={displayRange}
                    topProjection={topView ? projection : undefined}
                    placementPreview={placementPreview}
                    onReady={handleSpatialReady}
                    onControls={registerSpatialControls}
                    onZoom={setSpatialZoom}
                    edit={
                      active &&
                      !observation &&
                      !running &&
                      !pan &&
                      !robotCamera &&
                      fieldView === 'orbit'
                        ? {
                            ink: orbitInk,
                            place:
                              previewItem && isSpatialPlacementTool(previewItem.kind)
                                ? (point) => add(point, previewItem.kind)
                                : undefined,
                            deselect: () => {
                              if (!studioMode) return;
                              setSelection(null);
                              presentSelection(null);
                            },
                            begin: (key, start) => {
                              if (
                                !latestAuthoringRef.current ||
                                latestRunningRef.current ||
                                latestWorldRef.current !== world
                              )
                                return false;
                              const canonical = canonicalRoboticsObjectKey(world, key);
                              if (!canonical || positionLocked(world, canonical)) return false;
                              spatialDrag.current = { world, key: canonical, start, next: world };
                              setSelection(canonical);
                              if (studioMode) presentSelection(canonical);
                              else setObjectEditorOpen(false);
                              return true;
                            },
                            preview: spatialMove,
                            finish: (point, gesture) => {
                              const result = spatialMove(point, gesture, true);
                              setTurnAngle(undefined);
                              setDragLevel(undefined);
                              const current = spatialDrag.current;
                              spatialDrag.current = null;
                              setDraft(null);
                              // As in the top view, the final ray may land outside the
                              // board. Keep the last valid push, never a stale scene.
                              if (
                                current &&
                                current.world === latestWorldRef.current &&
                                !latestRunningRef.current &&
                                (current.key === 'robot'
                                  ? current.next !== current.world
                                  : result &&
                                    (result.dxMeters !== 0 ||
                                      result.dyMeters !== 0 ||
                                      !!result.yaw))
                              ) {
                                if (
                                  commit(
                                    current.next,
                                    current.key === 'robot' ? 'robot' : 'edit',
                                  ) &&
                                  studioCatalog
                                )
                                  presentSelection(current.key);
                              }
                            },
                            cancel: () => {
                              setTurnAngle(undefined);
                              setDragLevel(undefined);
                              spatialDrag.current = null;
                              setDraft(null);
                            },
                          }
                        : undefined
                    }
                    onSelect={
                      observation || pan || robotCamera
                        ? undefined
                        : (key) => {
                            const selectedKey = canonicalRoboticsObjectKey(world, key);
                            setSelection(selectedKey);
                            presentSelection(selectedKey);
                          }
                    }
                  />
                </Suspense>
              </div>
            ) : null}
            {studioAssembly &&
              spatialReady &&
              active &&
              !observation &&
              !running &&
              interactive &&
              !pan &&
              !robotCamera &&
              !pointAction &&
              !turnTool &&
              !previewItem &&
              !moreObject &&
              tool === 'select' &&
              selection &&
              objectEditorOpen &&
              (pickedItem ||
                selection === 'robot' ||
                selection.startsWith('decoration:') ||
                courseMark ||
                marking) && (
                <StudioFieldHandles
                  selection={selection}
                  world={world}
                  view={fieldView}
                  controls={spatialControls.current}
                  snap={softSnap}
                  commit={commit}
                />
              )}
            {active &&
              studioMode &&
              turnTool &&
              selection &&
              pickedItem &&
              !pickedItem.editLocked &&
              interactive &&
              !pan &&
              !robotCamera &&
              !observation &&
              !running &&
              extended &&
              !previewItem &&
              spatialReady && (
                <StudioTurnHandles
                  world={world}
                  selection={selection}
                  controls={spatialControls.current}
                  view={fieldView}
                  onPreview={setRotationPreview}
                  onAngle={setTurnAngle}
                  onCommit={(angles) => orientFieldObject(world, pickedItem, angles, commit)}
                />
              )}
            {topSvg && scaleMeters ? (
              <div
                className="robotics-side-scale robotics-svg-scale"
                data-testid="robotics-top-fallback-scale"
                role="img"
                aria-label="Масштаб вида сверху"
              >
                <span
                  className="robotics-side-scale-bar"
                  style={{ inlineSize: scaleMeters * pixelsPerMeter }}
                  aria-hidden="true"
                />
                <span>
                  {fieldLengthFormat.format(
                    scaleMeters < 0.01
                      ? scaleMeters * 1000
                      : scaleMeters < 1
                        ? scaleMeters * 100
                        : scaleMeters,
                  )}{' '}
                  {scaleMeters < 0.01 ? 'мм' : scaleMeters < 1 ? 'см' : 'м'}
                </span>
              </div>
            ) : null}
            {active && studioMode && !running && !observation && dragLevel !== undefined && (
              <output
                className="studio-drag-level"
                aria-label="Высота основания"
                data-height-meters={dragLevel}
              >
                {dragLevel === 0
                  ? 'На поле'
                  : 'Высота · ' + fieldLengthFormat.format(dragLevel * 100) + ' см'}
              </output>
            )}
            {active && studioMode && !running && !observation && turnTool && (
              <div className="studio-finish-stroke studio-rotate-status" role="status">
                <span>
                  {turnAngle !== undefined
                    ? Math.round((turnAngle * 180) / Math.PI) + '°'
                    : pickedItem?.editLocked
                      ? 'Снимите замок в карточке'
                      : pickedItem && extended && spatialReady
                        ? 'Тяните за кольцо нужной оси'
                        : 'Тяните предмет влево или вправо'}
                </span>
                <button
                  type="button"
                  onClick={() => setTurnTool(false)}
                  onTouchEnd={(event) => {
                    // Chromium can suppress the synthetic click immediately after a ring drag.
                    if (event.touches.length || event.changedTouches.length !== 1) return;
                    const touch = event.changedTouches[0];
                    if (
                      !event.currentTarget.contains(
                        document.elementFromPoint(touch.clientX, touch.clientY),
                      )
                    )
                      return;
                    event.preventDefault();
                    setTurnTool(false);
                  }}
                >
                  Готово
                </button>
              </div>
            )}
            {active && studioMode && !running && !observation && pointAction && (
              <div className="studio-finish-stroke" role="status">
                <span>
                  {pointAction === 'start'
                    ? 'Точка старта · потяните для выбора курса'
                    : 'Нажмите на линию'}
                </span>
                <button type="button" onClick={() => setPointAction(undefined)}>
                  Отмена
                </button>
              </div>
            )}
            {active && !running && drawingStroke && !startArrow && !freehand && (
              <div className="studio-finish-stroke" role="group" aria-label="Рисование на поле">
                {tool === 'line' && (
                  <button
                    type="button"
                    disabled={tracePoints.length < 2}
                    onClick={() => finishTrace(tracePoints)}
                  >
                    Завершить линию
                  </button>
                )}
                <button type="button" onClick={() => chooseDrawingTool('select')}>
                  Отмена
                </button>
              </div>
            )}
            {active &&
              studioMode &&
              !observation &&
              !running &&
              !previewItem &&
              !turnTool &&
              moreObject &&
              detailCard && (
                <aside className="studio-object-card studio-more-card">{detailCard}</aside>
              )}
            {active &&
              !observation &&
              !running &&
              draftHead &&
              draftMarks &&
              !turnTool &&
              !previewItem &&
              (isCourseMark(draftHead) ? (
                <ZoneCard
                  key={stamp}
                  mark={draftHead}
                  world={world}
                  onDraft={(mark) => changeStampDraft([mark])}
                  onPlace={placeDraftStamp}
                  close={() => chooseDrawingTool('select')}
                />
              ) : (
                <StudioMarkCard
                  field={world.field}
                  key={stamp}
                  marking={{ type: 'paint', marks: draftMarks }}
                  tileSize={world.field.tiles?.sizeMeters ?? 0.3}
                  onChange={(value) => value.type === 'paint' && changeStampDraft(value.marks)}
                  onClose={() => chooseDrawingTool('select')}
                  onPlace={placeDraftStamp}
                />
              ))}
            {active &&
              studioMode &&
              !observation &&
              !running &&
              !previewItem &&
              !moreObject &&
              !turnTool &&
              courseMark &&
              objectEditorOpen && (
                <ZoneCard
                  key={courseMark.id}
                  mark={courseMark}
                  world={world}
                  commit={commit}
                  copy={() => setClipboard(copySource)}
                  paste={clipboard ? paste : undefined}
                  close={() => {
                    setSelection(null);
                    setObjectEditorOpen(false);
                  }}
                  remove={remove}
                  duplicate={duplicate}
                />
              )}
            {active &&
              studioMode &&
              !observation &&
              !running &&
              !turnTool &&
              !previewItem &&
              !moreObject &&
              marking &&
              objectEditorOpen && (
                <StudioMarkCard
                  field={world.field}
                  tileSize={world.field.tiles?.sizeMeters ?? 0.3}
                  key={selection}
                  marking={marking}
                  onChange={(value) => commit(editMarking(world, value))}
                  onMore={openDockProperties}
                  onClose={() => {
                    setSelection(null);
                    presentSelection(null);
                  }}
                  onCopy={() => setClipboard(marking)}
                  onPaste={clipboard ? paste : undefined}
                  onDuplicate={duplicate}
                  onRemove={remove}
                  onRotate={() => rotate(Math.PI / 2)}
                />
              )}
            {active && !observation && !running && !turnTool && selectedImage && (
              <StudioImageCard
                key={selectedImage.id}
                image={selectedImage}
                field={world.field}
                onEdit={(next) =>
                  commit({
                    ...world,
                    field: {
                      ...world.field,
                      visuals: (world.field.visuals ?? []).map((image) =>
                        image === selectedImage ? next : image,
                      ),
                    },
                  })
                }
                onRemove={() => {
                  remove();
                  setDockTab('tracks');
                }}
                onReplace={() => {
                  replaceImage.current = selectedImage.id;
                  imageInputRef.current?.click();
                }}
                onClose={() => {
                  setSelection(null);
                  setObjectEditorOpen(false);
                  if (dockTab === 'properties') setDockTab('tracks');
                }}
              />
            )}
            {active &&
              studioMode &&
              !observation &&
              !running &&
              !turnTool &&
              currentCard &&
              (previewItem || (!moreObject && dockTab !== 'properties')) && (
                <StudioObjectCard
                  key={previewItem ? 'draft' : selection}
                  field={world.field}
                  spatial={extended}
                  floor={
                    !previewItem &&
                    pickedItem &&
                    ('kind' in pickedItem || 'radiusMeters' in pickedItem)
                      ? terrainBottom(world.field.obstacles, pickedItem)
                      : 0
                  }
                  item={currentCard}
                  selected={previewItem ? undefined : pickedItem}
                  onClose={() => {
                    setPreviewItem(undefined);
                    setSelection(null);
                    setObjectEditorOpen(false);
                    setTool('select');
                    if (dockTab === 'properties') setDockTab('objects');
                  }}
                  onSettings={openDockProperties}
                  onPlace={() =>
                    add(
                      currentCard.center ? fieldCardOrigin(currentCard, world.field) : undefined,
                      currentCard.kind,
                      true,
                    )
                  }
                  onPreview={setRotationPreview}
                  onOrient={(angles) => {
                    if (running) return false;
                    if (previewItem) return editCard({ ...previewItem, ...angles });
                    if (!pickedItem || pickedItem.editLocked) return false;
                    if (!extended)
                      return rotate(angles.headingRadians - (pickedItem.headingRadians ?? 0));
                    return orientFieldObject(world, pickedItem, angles, commit);
                  }}
                  onCopy={() => setClipboard(pickedItem)}
                  onChange={editCard}
                  onPaste={clipboard ? paste : undefined}
                  onDuplicate={duplicate}
                  onRemove={remove}
                />
              )}
            {active &&
              studioMode &&
              !observation &&
              !running &&
              !previewItem &&
              selection === 'robot' &&
              objectEditorOpen &&
              !moreObject &&
              dockTab !== 'properties' && (
                <section
                  className="studio-object-card studio-start-card"
                  aria-label="Старт робота"
                  onKeyDown={(event) => {
                    if (event.key === 'Escape' && !event.defaultPrevented) {
                      event.stopPropagation();
                      setSelection(null);
                      setObjectEditorOpen(false);
                    }
                  }}
                >
                  <header>
                    <strong>Робот</strong>
                    {robotKg !== undefined && (
                      <small title="Масса робота в модели">
                        {fieldLengthFormat.format(robotKg * 1000)} г
                      </small>
                    )}
                    <button
                      type="button"
                      aria-label="Защитить старт робота"
                      title={
                        robotLocked
                          ? 'Разрешить перемещение старта'
                          : 'Защитить старт от случайного перемещения'
                      }
                      aria-pressed={robotLocked}
                      onClick={() =>
                        commit({
                          ...world,
                          field: { ...world.field, robotEditLocked: !robotLocked },
                        })
                      }
                    >
                      <StudioIcon name={robotLocked ? 'lock' : 'unlock'} />
                    </button>
                    <button
                      type="button"
                      aria-label="Управление роботом"
                      title="Управление роботом"
                      aria-expanded={robotHelp}
                      onClick={() => setRobotHelp(!robotHelp)}
                    >
                      <StudioIcon name="info" />
                    </button>
                    <button
                      type="button"
                      aria-label="Закрыть карточку робота"
                      onClick={() => {
                        setSelection(null);
                        setObjectEditorOpen(false);
                      }}
                    >
                      ×
                    </button>
                  </header>
                  <div className="studio-object-dimensions">
                    {(['xMeters', 'yMeters'] as const).map((axis) => (
                      <RoboticsNumberField
                        key={axis}
                        label={axis === 'xMeters' ? 'X, см' : 'Y, см'}
                        disabled={robotLocked}
                        value={studioAxis(world.field, axis).read(world.initialPose[axis])}
                        min={studioAxis(world.field, axis).min}
                        max={studioAxis(world.field, axis).max}
                        step={0.5}
                        onCommit={(value) =>
                          commit({
                            ...world,
                            initialPose: {
                              ...world.initialPose,
                              [axis]: studioAxis(world.field, axis).write(value),
                            },
                          })
                        }
                      />
                    ))}
                    <TurnRobot rotate={rotate} disabled={robotLocked} />
                    <RoboticsNumberField
                      disabled={robotLocked}
                      label="Курс, °"
                      value={studioCourse(world.initialPose.headingRadians)}
                      min={-180}
                      max={180}
                      step={1}
                      onCommit={(value) =>
                        commit({
                          ...world,
                          initialPose: {
                            ...world.initialPose,
                            headingRadians: labHeading(value),
                          },
                        })
                      }
                    />
                  </div>
                  {robotHelp && (
                    <p>
                      Начало координат в центре поля. X растёт вправо, Y вниз. Курс 0° направлен
                      вверх. Потяните кнопку поворота по горизонтали для точного угла или нажмите её
                      для поворота на 90°. Для обзора вращайте камеру правой кнопкой мыши, для
                      переноса нажмите колесо. На телефоне двигайте робота одним пальцем, камеру
                      двумя. Замок защищает старт от случайного сдвига. Во время опыта движением
                      управляет программа.
                    </p>
                  )}
                  <div className="studio-object-turns">
                    {onBuild && (
                      <button type="button" onClick={onBuild}>
                        <StudioIcon name="cube" />
                        Сборка робота
                      </button>
                    )}
                    {onReturn && (
                      <button type="button" onClick={onReturn}>
                        <StudioIcon name="flag" />
                        На старт
                      </button>
                    )}
                    {(primaryInstalled || auxiliary) && (
                      <button
                        type="button"
                        aria-pressed={guides.range === 'always'}
                        title={
                          guides.range === 'always'
                            ? 'Скрыть лучи датчиков'
                            : 'Показать лучи датчиков'
                        }
                        onClick={() =>
                          setGuides({
                            ...guides,
                            range: guides.range === 'always' ? 'off' : 'always',
                          })
                        }
                      >
                        <StudioIcon name="sensor" />
                        Лучи датчиков
                      </button>
                    )}
                    <button type="button" onClick={openDockProperties}>
                      <StudioIcon name="measure" />
                      Свойства
                    </button>
                  </div>
                </section>
              )}
            {active && !observation && mobileDock && studioAssembly && onStudioAssemblyChange && (
              <StudioServo
                onPreview={onServoPreview}
                compact
                key={studioAssembly.selected}
                assembly={studioAssembly}
                running={running}
                onPush={onPush}
                onCommit={onStudioAssemblyChange}
              />
            )}
            <div className="robotics-field-stage-status">
              {pointAction && (
                <span>
                  {pointAction === 'start' ? 'Укажите место старта' : 'Выберите линию для удаления'}
                </span>
              )}
              {topView && !spatialReady && !studioAssembly ? (
                <span data-testid="robotics-field-fallback">Вид сверху · SVG</span>
              ) : null}
              {!studioMode && (
                <span>
                  {fieldLengthFormat.format(world.field.widthMeters)} ×{' '}
                  {fieldLengthFormat.format(world.field.heightMeters)} м
                </span>
              )}
              {!observation && topView && (ghost?.valid === false || tool !== 'select') ? (
                <span className="robotics-field-stage-instruction" role="status">
                  {ghost?.valid === false ? 'Здесь нельзя разместить предмет' : selectedTool.label}
                </span>
              ) : null}
            </div>
          </div>
        </div>
        {active && sharedPanels && <InspectorGrip controls="robotics-field-catalog" />}
        {!(studioMode && observation) && (
          <aside
            id="robotics-field-catalog"
            className="robotics-scene-inspector"
            hidden={observation || (sharedPanels && !propertiesOpen)}
            aria-label="Свойства поля и предмета"
            onKeyDown={(event) => {
              if (
                event.key === 'Escape' &&
                (mobileDock
                  ? !mobileDock.collapsed
                  : propertiesButton.current?.getClientRects().length)
              ) {
                event.stopPropagation();
                closeProperties();
              }
            }}
          >
            {gallery && studioMode && active && !running && (
              <Suspense fallback={null}>
                <StudioFieldLibrary
                  world={savedWorld ?? world}
                  startSaving={gallery === 'save'}
                  currentLabel={currentFieldLabel}
                  canStackWithCurrent={
                    (studioAssembly?.selected === 'user' || studioAssembly?.selected === 'round') &&
                    studioAssembly.rovers?.[studioAssembly.selected]?.liftKit === 'gripper'
                  }
                  close={() => setGallery(false)}
                  upload={() => jsonInputRef.current?.click()}
                  download={allowExport ? exportFieldFile : undefined}
                  savedFields={studioFields?.saved}
                  arduino={studioFields?.arduino ?? false}
                  save={studioFields?.save}
                  apply={(scene, task) => {
                    if (
                      task
                        ? !studioFields?.load(task, scene)
                        : !commit(
                            { ...worldForSavedField(world, scene.field), ...scene },
                            'replace',
                          )
                    )
                      return false;
                    resetPointerMode();
                    clearTrace();
                    releaseDrag();
                    setSelection(null);
                    setPreviewItem(undefined);
                    setPlacement(null);
                    setObjectEditorOpen(false);
                    setPan(false);
                    setTool('select');
                    setDockTab('objects');
                    if (task === 'asa-cargo' || task?.startsWith('asa-stack-')) {
                      setFitTemplate(false);
                      lookAtRobot();
                      mobileDock?.setCollapsed(true);
                    } else setFitTemplate(true);
                    return true;
                  }}
                />
              </Suspense>
            )}
            <div className="studio-field-summary">
              <button
                type="button"
                className="studio-field-selector"
                aria-controls={studioMode && extended ? undefined : 'robotics-field-dock-settings'}
                aria-haspopup={studioMode && extended ? 'dialog' : undefined}
                aria-label={studioMode && extended ? 'Выбрать поле' : undefined}
                title="Открыть настройки и шаблоны поля"
                onClick={() => {
                  if (studioMode && extended && !running) {
                    setGallery('fields');
                    return;
                  }
                  if (mobileDock?.collapsed) mobileDock.setCollapsed(false);
                  setDockTab('field');
                }}
              >
                {!observation && (!mobileDock || studioMode) && (
                  <StudioFieldThumbnail field={world.field} initialPose={world.initialPose} />
                )}
                <span className="studio-field-current">
                  <strong>{currentFieldLabel}</strong>
                  <small>
                    {fieldLengthFormat.format(world.field.widthMeters)} ×{' '}
                    {fieldLengthFormat.format(world.field.heightMeters)} м
                  </small>
                </span>
                <FieldPanelIcon name="field" />
              </button>
              {!mobileDock && fieldFiles}
              {mobileDock && (
                <button
                  ref={mobileDockToggle}
                  type="button"
                  className="studio-field-dock-toggle"
                  aria-expanded={!mobileDock.collapsed}
                  aria-label={
                    mobileDock.collapsed ? 'Развернуть компоненты поля' : 'Свернуть компоненты поля'
                  }
                  aria-controls="robotics-field-dock-content"
                  onClick={() => mobileDock.setCollapsed(!mobileDock.collapsed)}
                >
                  <span aria-hidden="true">{mobileDock.collapsed ? '⌃' : '⌄'}</span>
                  {mobileDock.collapsed ? 'Компоненты' : 'Свернуть'}
                </button>
              )}
              {studioMode && mobileDock && fieldFiles}
            </div>
            <div
              id="robotics-field-dock-content"
              className="studio-field-dock-content"
              hidden={mobileDock?.collapsed}
              ref={(node) => {
                node?.toggleAttribute('inert', Boolean(mobileDock?.collapsed));
              }}
            >
              <div
                className="robotics-field-dock-tabs"
                role="tablist"
                aria-label="Разделы панели поля"
              >
                <button
                  type="button"
                  role="tab"
                  data-dock-tab="objects"
                  aria-label="Предметы"
                  aria-selected={dockTab === 'objects'}
                  aria-controls="robotics-field-dock-catalog"
                  onClick={() => {
                    setFieldSettingsOpen(false);
                    setSearchOpen(false);
                    setTrackQuery('');
                    setObjectEditorOpen(false);
                    setPreviewItem(undefined);
                    setDockTab('objects');
                  }}
                >
                  <StudioIcon name="chassis" width="15" height="15" />
                  Предметы
                </button>
                <button
                  type="button"
                  role="tab"
                  data-dock-tab="tracks"
                  aria-selected={dockTab === 'tracks'}
                  aria-controls="robotics-field-dock-catalog"
                  onClick={() => {
                    setFieldSettingsOpen(false);
                    setSearchOpen(false);
                    setTrackQuery('');
                    setCatalogSearch('');
                    setObjectEditorOpen(false);
                    setPreviewItem(undefined);
                    setDockTab('tracks');
                  }}
                >
                  <FieldPanelIcon name="line" />
                  Трасса
                </button>
                {!studioMode && (
                  <button
                    type="button"
                    role="tab"
                    hidden={dockTab !== 'properties' && !selection}
                    data-dock-tab="properties"
                    aria-selected={dockTab === 'properties'}
                    aria-controls="robotics-field-dock-properties"
                    onClick={() => {
                      setFieldSettingsOpen(false);
                      setObjectEditorOpen(true);
                      setDockTab('properties');
                    }}
                  >
                    Свойства
                  </button>
                )}
                <button
                  type="button"
                  role="tab"
                  data-dock-tab="field"
                  aria-label="Настройки поля"
                  aria-selected={dockTab === 'field'}
                  aria-controls="robotics-field-dock-settings"
                  onClick={() => {
                    setPreviewItem(undefined);
                    setObjectEditorOpen(false);
                    setDockTab('field');
                  }}
                >
                  <FieldPanelIcon name="field" />
                  Поле
                </button>
                <button
                  type="button"
                  className="robotics-field-dock-close"
                  aria-label="Закрыть панель поля"
                  onClick={closeProperties}
                >
                  ×
                </button>
              </div>
              {!studioMode && (
                <div
                  id="robotics-field-dock-properties"
                  className="robotics-field-dock-properties"
                  role="region"
                  aria-label="Свойства предмета"
                  hidden={dockTab !== 'properties'}
                >
                  {detailCard ? (
                    detailCard
                  ) : dockTab === 'properties' ? (
                    <p className="robotics-selection-hint">
                      Выберите предмет на поле, чтобы изменить его свойства.
                    </p>
                  ) : null}
                </div>
              )}
              <div
                id="robotics-field-dock-catalog"
                ref={catalogViewport}
                className="robotics-field-dock-catalog"
                role="region"
                aria-label="Объекты поля"
                hidden={dockTab !== 'objects' && dockTab !== 'tracks'}
              >
                <div className="robotics-field-palette-heading">
                  {dockTab === 'tracks' && <strong>Элементы трассы</strong>}
                  <button
                    type="button"
                    className="robotics-field-palette-close"
                    aria-label="Закрыть каталог элементов"
                    onClick={closeProperties}
                  >
                    ×
                  </button>
                </div>
                {studioMode && dockTab === 'tracks' && (
                  <div
                    className="studio-track-tools studio-track-paint"
                    role="toolbar"
                    aria-label="Инструменты трассы"
                  >
                    {searchOpen ? (
                      <input
                        type="search"
                        ref={searchInput}
                        aria-label="Поиск по трассе"
                        value={trackQuery}
                        onChange={(e) => setTrackQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            e.stopPropagation();
                            setTrackQuery('');
                            setSearchOpen(false);
                          }
                        }}
                      />
                    ) : (
                      <>
                        <button
                          type="button"
                          aria-label="Рисовать от руки"
                          title="Рисовать от руки"
                          aria-pressed={tool === 'line' && freehand}
                          disabled={running || isMaxed('line')}
                          onClick={() => {
                            chooseDrawingTool('line');
                            setFreehand(true);
                          }}
                        >
                          <StudioIcon name="pencil" />
                        </button>
                        <button
                          type="button"
                          aria-label="Прямой отрезок"
                          title="Прямой отрезок"
                          aria-pressed={tool === 'line' && !freehand}
                          disabled={running || isMaxed('line')}
                          onClick={() => chooseDrawingTool('line')}
                        >
                          <FieldPanelIcon name="trace" />
                        </button>
                        <button
                          type="button"
                          aria-label="Стереть штрих"
                          title="Стереть штрих"
                          aria-pressed={pointAction === 'erase'}
                          disabled={running}
                          onClick={() => {
                            chooseDrawingTool('select');
                            setPointAction(pointAction === 'erase' ? undefined : 'erase');
                          }}
                        >
                          <StudioIcon name="erase" />
                        </button>
                        <button
                          type="button"
                          aria-label="Добавить надпись"
                          title="Добавить надпись"
                          aria-pressed={tool === 'text'}
                          disabled={running || isMaxed('text')}
                          onClick={() => chooseDrawingTool('text')}
                        >
                          Т
                        </button>
                        {widthInput('Толщина штриха, мм')}
                        <input
                          type="color"
                          aria-label="Цвет штриха"
                          value={penColor}
                          title="Цвет штриха"
                          disabled={running}
                          onChange={(e) => setPenColor(e.target.value)}
                        />
                      </>
                    )}
                    <button
                      type="button"
                      title="Поиск"
                      aria-label={searchOpen ? 'Закрыть поиск по трассе' : 'Найти на трассе'}
                      onClick={() => {
                        setTrackQuery('');
                        setSearchOpen(!searchOpen);
                      }}
                    >
                      <FieldPanelIcon name="search" />
                    </button>
                  </div>
                )}
                {dockTab === 'objects' && (
                  <div
                    className="studio-field-filters"
                    onKeyDown={(event) => {
                      if (searchOpen && event.key === 'Escape') {
                        event.preventDefault();
                        event.stopPropagation();
                        closeSearch();
                      }
                    }}
                  >
                    {searchOpen ? (
                      <span className="studio-field-search">
                        <FieldPanelIcon name="search" />
                        <input
                          type="search"
                          ref={searchInput}
                          aria-label="Поиск предметов"
                          placeholder="Найти предмет"
                          value={catalogSearch}
                          onChange={(event) => setCatalogSearch(event.target.value)}
                        />
                      </span>
                    ) : (
                      <select
                        aria-label="Категория предметов"
                        value={catalogCategory}
                        onChange={(event) =>
                          setCatalogCategory(event.target.value as FieldItemCategory | '')
                        }
                      >
                        <option value="">Все предметы</option>
                        <option value="ball">Мячи</option>
                        <option value="props">Предметы</option>
                        <option value="structures">Рельеф и стены</option>
                        <option value="books">Книги</option>
                        {!studioCatalog && <option value="lab">Образцы ASA Lab</option>}
                      </select>
                    )}
                    <button
                      ref={searchButton}
                      type="button"
                      aria-expanded={searchOpen}
                      aria-label={searchOpen ? 'Закрыть поиск предметов' : 'Найти предмет'}
                      title={searchOpen ? 'Закрыть поиск предметов' : 'Найти предмет'}
                      onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))}
                    >
                      <FieldPanelIcon name="search" />
                    </button>
                  </div>
                )}
                <div className="robotics-field-palette" data-testid="robotics-field-palette">
                  <section
                    className="robotics-field-palette-section"
                    aria-label={dockTab === 'tracks' ? 'Трасса' : 'Предметы'}
                  >
                    {studioMode && extended && dockTab === 'tracks' && (
                      <LegacyCourse
                        world={world}
                        running={running}
                        apply={(next) => {
                          if (commit(next)) setSelection(null);
                        }}
                      />
                    )}
                    <div className="robotics-field-palette-grid" data-catalog={dockTab}>
                      {catalogCards.map((card) => {
                        const kind = card.kind;
                        const frame = showCatalogArt && catalogFrames.get(card.id);
                        const detail = card.stamp
                          ? fieldLengthFormat.format(
                              (world.field.tiles?.sizeMeters ?? 0.3) * 1000,
                            ) +
                            ' × ' +
                            fieldLengthFormat.format(
                              (world.field.tiles?.sizeMeters ?? 0.3) * 1000,
                            ) +
                            ' мм'
                          : card.detail;
                        const variant = FIELD_CATALOG.find((entry) => entry.id === card.id);
                        const item = TOOLS.find((entry) => entry.id === kind)!;
                        const disabled =
                          running || isMaxed(kind, card.stamp) || (item.extended && !extended);
                        const draggable =
                          !disabled &&
                          (topView ||
                            (fieldView === 'orbit' &&
                              spatialReady &&
                              isSpatialPlacementTool(kind)));
                        return (
                          <button
                            key={card.id}
                            type="button"
                            className="robotics-field-palette-card"
                            onPointerEnter={(event) => {
                              stopSpin();
                              if (
                                event.pointerType === 'mouse' &&
                                variant?.studio &&
                                !running &&
                                !matchMedia('(prefers-reduced-motion: reduce)').matches
                              )
                                setSpinning(card.id);
                            }}
                            onPointerLeave={stopSpin}
                            onPointerDown={stopSpin}
                            onFocus={(event) => {
                              if (
                                variant?.studio &&
                                event.currentTarget.matches(':focus-visible') &&
                                !matchMedia('(prefers-reduced-motion: reduce)').matches
                              )
                                setSpinning(card.id);
                            }}
                            onBlur={stopSpin}
                            data-robotics-palette-tool={card.id}
                            data-palette-kind={kind}
                            aria-label={card.stamp === 'zone-checkpoint' ? 'Чекпоинт' : card.label}
                            aria-pressed={
                              tool === kind &&
                              catalogVariant?.id === variant?.id &&
                              (!card.stamp || card.stamp === stamp) &&
                              !pan
                            }
                            title={
                              item.extended && !extended
                                ? 'Включите расширенное поле в настройках'
                                : [
                                    card.label,
                                    detail,
                                    draggable
                                      ? variant?.studio && isSpatialPlacementTool(kind)
                                        ? 'Перетащите на поле или выберите и нажмите на нужное место'
                                        : 'Перетащите на поле или разместите нажатием в виде сверху'
                                      : 'Выберите предмет, чтобы разместить в виде сверху',
                                  ]
                                    .filter(Boolean)
                                    .join(' · ')
                            }
                            disabled={disabled}
                            draggable={draggable}
                            onDragStart={(event) => {
                              if (!draggable || !active || !interactive) {
                                event.preventDefault();
                                return;
                              }
                              setPreviewItem(undefined);
                              setCatalogVariant(variant);
                              if (card.stamp) {
                                setStampPreview(undefined);
                                setStamp(card.stamp);
                              }
                              dragFeedback.current?.remove();
                              // A blank ordinary canvas suppresses the browser's card screenshot.
                              // Actual field geometry remains the sole placement preview.
                              const feedback = document.createElement('canvas');
                              feedback.width = feedback.height = 1;
                              feedback.style.cssText =
                                'position:fixed;left:-10px;top:-10px;pointer-events:none';
                              document.body.append(feedback);
                              dragFeedback.current = feedback;
                              event.dataTransfer.setDragImage(feedback, 0, 0);
                              paletteDrag.current = {
                                kind,
                                view: fieldView,
                                world,
                                enteredOrbit: false,
                              };
                              event.dataTransfer.setData(FIELD_TOOL_TRANSFER, kind);
                              event.dataTransfer.setData('text/plain', kind);
                              event.dataTransfer.effectAllowed = 'copy';
                            }}
                            onDragEnd={clearPaletteDrag}
                            onClick={() => {
                              if (!studioMode || !variant?.studio) {
                                chooseDrawingTool(kind, variant, card.stamp);
                                return;
                              }
                              resetPointerMode();
                              releaseDrag();
                              clearTrace();
                              setPlacement(null);
                              setPan(false);
                              setSelection(null);
                              setObjectEditorOpen(false);
                              setCatalogVariant(variant);
                              setPreviewItem(variant);
                              setTool(topView ? kind : 'select');
                            }}
                          >
                            <span className="robotics-field-palette-art">
                              {variant?.studio && active && !running && (
                                <CatalogPreview
                                  item={variant}
                                  thumbnail
                                  spinning={spinning === card.id}
                                />
                              )}
                              {studioMode && card.stamp?.startsWith('zone-') ? (
                                <span className="studio-zone-art" data-zone={card.stamp}>
                                  {card.stamp === 'zone-checkpoint' ? (
                                    1
                                  ) : (
                                    <StudioIcon name="flag" width={21} height={21} />
                                  )}
                                </span>
                              ) : frame ? (
                                <span className="studio-field-atlas">
                                  <img
                                    src={
                                      variant?.studio && atlas.ids.indexOf(card.id) < itemFrames
                                        ? itemsUrl
                                        : atlasUrl
                                    }
                                    alt=""
                                    draggable={false}
                                    loading="lazy"
                                    decoding="async"
                                    style={frame}
                                    onError={() => setAtlasUnavailable(true)}
                                  />
                                </span>
                              ) : (
                                <FieldToolArtwork kind={kind} />
                              )}
                            </span>
                            <span className="robotics-field-palette-name">{card.label}</span>
                            {detail && (
                              <small title={detail}>
                                {variant?.studio
                                  ? detail
                                      .split(' · ')
                                      .slice(0, variant.kind === 'can' ? 2 : 1)
                                      .join(' · ')
                                  : detail}
                              </small>
                            )}
                          </button>
                        );
                      })}
                    </div>
                    {studioMode && tracksActive && !trackQuery && (
                      <div className="studio-track-upload">
                        {imageButton}
                        <span title="Пройдено контрольных зон">
                          Зоны {state.course?.passed.length ?? 0} / {state.course?.total ?? 0}
                        </span>
                      </div>
                    )}
                    {catalogCards.length === 0 && <p role="status">Предметы не найдены</p>}
                  </section>
                </div>
                {!studioMode && mobileDock && fieldFiles}
                {!running && !previewItem && !draftHead && tool !== 'select' ? (
                  <div className="robotics-field-palette-action">
                    <span role="status">
                      {maxed
                        ? 'Лимит элементов достигнут'
                        : tool === 'line'
                          ? studioMode
                            ? 'Укажите точки и выберите «Завершить линию».'
                            : 'Щелкните точки линии, правой кнопкой мыши или Enter завершите. Esc отменит.'
                          : tool === 'curve'
                            ? 'Укажите начало, точку изгиба и конец кривой.'
                            : tool === 'stamp' && stamp.startsWith('zone-')
                              ? STAMPS.find((o) => o.id === stamp)?.label + ' · нажмите на поле'
                              : 'Выбран: ' + selectedTool.label + '. Нажмите на поле.'}
                    </span>
                    {tool !== 'line' && tool !== 'curve' ? (
                      <button type="button" disabled={maxed} onClick={() => add()}>
                        Добавить
                      </button>
                    ) : null}
                  </div>
                ) : null}
                {!studioMode && !running && tool === 'stamp' && !stamp.startsWith('zone-') ? (
                  <div className="robotics-field-stamp-controls">
                    <select
                      aria-label="Штамп трассы"
                      value={stamp}
                      onChange={(event) => {
                        const next = STAMPS.find((item) => item.id === event.target.value);
                        if (next) setStamp(next.id);
                      }}
                    >
                      {STAMPS.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      aria-label="Повернуть шаблон на 90 градусов"
                      onClick={() => setTurns((value) => (value + 1) % 4)}
                    >
                      ↻ {turns * 90}°
                    </button>
                  </div>
                ) : null}
              </div>
              <details
                id="robotics-field-dock-settings"
                className="robotics-field-settings-sheet"
                role="region"
                aria-label="Настройки сцены"
                open={dockTab === 'field' || fieldSettingsOpen}
                onToggle={(event) => {
                  // Opening this section from the Field tab is temporary. Do not
                  // leave it expanded over the object catalogue on tab changes.
                  if (dockTab !== 'field') setFieldSettingsOpen(event.currentTarget.open);
                }}
              >
                <summary>Настройки поля</summary>
                {studioMode && (
                  <StudioFieldOptions
                    assembly={studioAssembly}
                    onAssembly={onStudioAssemblyChange}
                    guides={guides}
                    onGuides={setGuides}
                    distance={
                      auxiliary && guides.range !== 'off'
                        ? socketReading(world, auxiliary, state)
                        : distance
                    }
                    rangeInstalled={primaryInstalled || !!auxiliary}
                    rangePort={auxiliary?.port}
                    field={world.field}
                    extended={extended}
                    start={world.initialPose}
                    drive={world.physics}
                    spatial={world.physicsProfile === 'rigid-body-3d-v1'}
                    measured={state}
                    robotKg={robotKg}
                    mobileDrive={world.physicsProfile.startsWith('rigid-body-')}
                    onDrive={(physics) => commit({ ...world, physics })}
                    motorModel={
                      studioAssembly &&
                      (studioAssembly.selected === 'user' ||
                        studioAssembly.selected === 'round' ||
                        studioAssembly.selected === 'ev3')
                        ? studioAssembly.selected
                        : undefined
                    }
                    sound={audio?.enabled ?? false}
                    onSound={(on) => audio?.setEnabled(on)}
                    onStart={(initialPose) => commit({ ...world, initialPose })}
                    onPlaceStart={() => {
                      chooseDrawingTool('select');
                      setPointAction('start');
                      if (mobileDock) mobileDock.setCollapsed(true);
                    }}
                    onSize={(widthMeters, heightMeters, circle) => {
                      try {
                        const next = resizeStudioField(world, widthMeters, heightMeters, circle);
                        if (!commit(next)) return false;
                        setFitTemplate(true);
                        return true;
                      } catch (reason) {
                        setError(
                          reason instanceof Error
                            ? reason.message
                            : 'Не удалось изменить размер поля.',
                        );
                        return false;
                      }
                    }}
                    running={running}
                    showGrid={showGrid}
                    onGrid={onShowGridChange}
                    snap={softSnap}
                    onSnap={setSoftSnap}
                    radius={snapRadius}
                    onRadius={setSnapRadius}
                    onEdit={(field) => commit({ ...world, field })}
                  />
                )}

                <RobotFieldSettings
                  assemblyMass={
                    (studioMode || studioAssembly?.selected === 'user') &&
                    world.physicsProfile === 'rigid-body-3d-v1'
                      ? driveAssembly(studioAssembly)?.mass
                      : undefined
                  }
                  compactStudio={studioMode}
                  world={world}
                  running={running}
                  sourceSchemaVersion={sourceSchemaVersion}
                  onUpgradeField={() => latestAuthoringRef.current && onUpgradeField()}
                  onCommit={commit}
                  onError={setError}
                  onPresetApplied={() => setSelection(null)}
                />
              </details>
            </div>
          </aside>
        )}
      </div>
    </>
  );
}
