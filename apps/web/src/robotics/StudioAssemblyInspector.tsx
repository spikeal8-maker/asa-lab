import type { SideMetricScale } from './studio-metric';
import creditsUrl from './assets/studio-assemblies-attribution.txt?url';
import ttCredits from './assets/studio-tt-attribution.txt?url';
import ev3Credits from './assets/studio-ev3-attribution.txt?url';
import fabricationCredits from './assets/studio-fabrication/attribution.txt?url';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckIcon, SearchIcon } from '../electronics/workbench-icons';
import { StudioIcon } from './StudioIcon';
import { InspectorGrip, useStudioInspector } from './StudioPanels';
import { studioArmConfig } from './studio-arm-config';
import {
  rangeSockets,
  rearLineCount,
  socketReading,
  STUDIO_ARM_SENSORS,
  STUDIO_ARM_TOOLS,
  STUDIO_ASSEMBLY_PARTS,
  type StudioAssemblyDocument,
} from '@asa-lab/robotics/document';
import type { RoboticsWorldState } from './world';
import { RoboticsNumberField } from './RoboticsNumberField';
import { StudioGripCalibration } from './StudioGripCalibration';
import {
  isRoboticsWorldV3,
  setRoboticsPhysicsMode,
  STUDIO_RANGE_PORTS,
  type StudioRangeMount,
  type RoboticsWorldDocument,
} from '@asa-lab/robotics/world-document';
import {
  MANIPULATOR_LIMITS,
  MANIPULATOR_PRESETS,
  createManipulatorConfig,
  getManipulatorPose,
  manipulatorJointLabels,
  type ArmConfig,
} from './studio-arm-model.js';
import {
  isArm,
  StudioAssemblyViewport,
  type StudioAssemblyId,
  type StudioAssemblyView,
  type StudioPartView,
} from './studio-assembly-model';
import './studio-assembly.css';
import { currentCopy, roverFile, openCopy, standardAssembly, updateRover } from './studio-garage';
import { StudioGarageDialog, type GarageAction } from './StudioGarageDialog';
import { StudioEv3Preview, StudioWheelControls } from './StudioEv3Preview';
import { StudioAssemblyList } from './StudioAssemblyList';
import { StudioMountOverlay } from './StudioMountOverlay';
import { fittingMounts, fittingConflict } from './studio-fitting-mounts';
import type { Fitting } from './studio-fittings';
import { kitBalance } from './studio-dynamics';
import { platformSettings } from './studio-axles';
import { StudioFittings } from './StudioFittings';
import { StudioRoverCatalog } from './StudioRoverCatalog';
import {
  roverInspector,
  type StudioRoverPlacement,
  type StudioRoverSettings,
} from './studio-rover';

// Orthogonal slices of the first transparent frame of each real orbit.
const viewOrder: readonly StudioAssemblyId[] = [
  'user',
  'round',
  'arm-articulated',
  'arm-parallel',
  'ev3',
];
const posters = import.meta.glob<string>('./assets/studio-posters/*.webp', {
  eager: true,
  import: 'default',
  query: '?url',
});
const poster = (id: StudioAssemblyId) =>
  posters[`./assets/studio-posters/${id}.webp`] ??
  posters['./assets/studio-posters/arm-articulated.webp'];

const mobilePresets = [
  {
    id: 'user',
    label: 'Авторский',
    optionLabel: 'Авторская · TT',
    description: 'TT · колёса 65 мм',
  },
  {
    id: 'round',
    label: 'Компактный',
    optionLabel: 'Круглая · N20',
    description: 'N20 · колёса 42 мм',
  },
  {
    id: 'ev3',
    label: 'LEGO Education EV3',
    optionLabel: 'LEGO Education EV3',
    description: 'Учебная сборка',
  },
] as const;
const shortName = {
  user: 'TT',
  round: 'N20',
  ev3: 'EV3',
  'arm-articulated': 'Угловой',
  'arm-parallel': 'Паралл.',
  'arm-articulated-long': 'Длинный',
};
// Retain the long-reach model for existing documents and lesson playback.
const all = [
  ...mobilePresets.slice(0, 2),
  ...MANIPULATOR_PRESETS.filter((item) => item.profile === 'standard'),
  mobilePresets[2],
  ...MANIPULATOR_PRESETS.filter((item) => item.profile === 'long-reach'),
];
const empty: StudioAssemblyDocument = { version: 1, selected: 'user', arms: {} };
type Gesture = { base: StudioAssemblyDocument; pose?: ArmConfig };
type RoverPlacement = NonNullable<ReturnType<ReturnType<typeof roverInspector>['placement']>>;
type RoverDrag = {
  base: StudioAssemblyDocument;
  slot: string;
  pointerId: number;
  start: { x: number; y: number; z: number };
  placement: RoverPlacement;
  next?: StudioRoverPlacement;
};
const formatMm = (meters: number) =>
  (meters * 1000).toLocaleString('ru-RU', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });

function armSettings({ angles, gripper, tool, toolActive, sensors }: ArmConfig) {
  const installed = STUDIO_ARM_SENSORS.filter(({ id }) => sensors[id]);
  return {
    angles,
    gripper,
    tool,
    toolActive,
    ...(installed.length
      ? { sensors: Object.fromEntries(installed.map(({ id }) => [id, true])) }
      : {}),
  };
}
const roverModes = [
  ['select', 'Выбрать деталь'],
  ['move', 'Переместить деталь'],
  ['orbit', 'Вращать камеру'],
  ['measure', 'Линейка'],
] as const;

const cameraModes = [
  ['perspective', '3D', 'Перспектива'],
  ['top', 'Сверху', 'Вид сверху'],
  ['front', 'Спереди', 'Вид спереди'],
  ['side', 'Сбоку', 'Вид сбоку'],
] as const;

export function StudioAssemblyInspector({
  active,
  arduinoSettings,
  toolbarHost,
  value = empty,
  onWorld,
  world,
  liveState,
  running = false,
  allowExport = false,
  onCommit,
}: {
  active: boolean;
  arduinoSettings?: React.ReactNode;
  toolbarHost?: HTMLElement | null;
  value: StudioAssemblyDocument | undefined;
  onWorld?: (world: RoboticsWorldDocument) => boolean;
  world?: RoboticsWorldDocument;
  liveState?: RoboticsWorldState | undefined;
  running?: boolean;
  allowExport?: boolean;
  onCommit: (value: StudioAssemblyDocument) => boolean;
}) {
  const id = value.selected;
  const arduino = Boolean(arduinoSettings);
  const copy = currentCopy(value);
  const mounts = useMemo(() => (world ? rangeSockets(world, value) : []), [world, value]);
  const rear = rearLineCount(world, value);
  function updateMount(port: StudioRangeMount['port'], patch: Partial<StudioRangeMount> | null) {
    if (!world || !onWorld || running || !isRoboticsWorldV3(world)) return false;
    const owner = copy?.id ?? id;
    const side = port === 2 || port === 6 ? 1 : port === 3 || port === 7 ? -1 : 0;
    const previous = mounts.find((m) => m.port === port);
    const active = new Set(['user', 'round', ...(value.garage?.entries.map((e) => e.id) ?? [])]);
    const rest = (world.rangeMounts ?? []).filter(
      (m) => active.has(m.owner) && !(m.owner === owner && m.port === port),
    );
    const next: StudioRangeMount = {
      sensor: 'hc-sr04',
      enabled: true,
      forward: side ? (port >= 6 ? -0.052 : 0) : port === 5 ? 0.092 : -0.092,
      left: side ? side * 0.08 : port === 5 ? 0 : port === 4 ? 0.027 : -0.027,
      height: port === 5 ? 0.112 : 0.075,
      angle: side ? (side * Math.PI) / 2 : port === 5 ? 0 : Math.PI,
      ...previous,
      ...patch,
      owner,
      port,
    };
    return onWorld({
      ...setRoboticsPhysicsMode(world, 'spatial'),
      rangeMounts: patch ? [...rest, next] : rest,
    });
  }
  const [dialog, setDialog] = useState<{ action: GarageAction; model: 'user' | 'round' } | null>(
    null,
  );
  const standardRovers = useMemo(() => standardAssembly(value).rovers, [value]);
  useEffect(() => {
    if (!active || running) setDialog(null);
  }, [active, running]);
  const rover = id === 'user' || id === 'round' ? id : null;
  const roverSettings = rover ? value.rovers?.[rover] : undefined;
  const roverDrag = useRef<RoverDrag | null>(null);
  const [snapMounts, setSnapMounts] = useState(true);
  const pointerStart = useRef<{ x: number; y: number } | null>(null);
  const [categoryHost, setCategoryHost] = useState<HTMLDivElement | null>(null);
  const [partCardHost, setPartCardHost] = useState<HTMLDivElement | null>(null);
  const [roverSlot, setRoverSlot] = useState<string | null>(null);
  const [centerMass, setCenterMass] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [librarySearch, setLibrarySearch] = useState('');
  const [roverMode, setRoverMode] = useState<(typeof roverModes)[number][0]>('select');
  const measurementStart = useRef<ReturnType<StudioAssemblyViewport['pickPoint']>>(null);
  const [hasFirstPoint, setHasFirstPoint] = useState(false);
  const [measurement, setMeasurement] = useState<number | null>(null);
  const [rulerMode, setRulerMode] = useState<'reach' | 'size' | 'points'>('points');
  const [rulerSize, setRulerSize] = useState<number[]>([]);
  const inspection = useMemo(() => {
    if (!rover) return null;
    const info = roverInspector(rover, platformSettings(roverSettings));
    const kit = kitBalance(rover, roverSettings);
    return kit
      ? {
          ...info,
          massKg: kit.massKg,
          center: kit.center,
          stability: { ...info.stability, minimumMargin: kit.margin },
        }
      : info;
  }, [rover, roverSettings]);
  const pusher = inspection?.pusher;
  const tip = pusher && {
    x: pusher.arm.center.x * 2 - pusher.pivot.x,
    y: pusher.arm.center.y,
    z: pusher.arm.center.z * 2 - pusher.pivot.z,
  };
  const gesture = useRef<Gesture | null>(null);
  const [preview, setPreview] = useState<Gesture | null>(null);
  const [view, setView] = useState<StudioAssemblyView>('perspective');
  const requestedView = useRef(view);
  const [dock, setDock, sharedPanels] = useStudioInspector(true);
  useEffect(() => {
    if (!dock) setFocusCard(null);
  }, [dock]);
  const [libraryView, setLibraryView] = useState<'catalog' | 'assembly'>('catalog');
  const [status, setStatus] = useState<'webgl' | 'model' | null>(null);
  const software = useRef(false);
  const [rendererAttempt, setRendererAttempt] = useState(0);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [focusCard, setFocusCard] = useState<{ id: StudioAssemblyId; keyboard: boolean } | null>(
    null,
  );
  const canvas = useRef<HTMLCanvasElement>(null);
  const [scale, setScale] = useState<SideMetricScale | null>(null);
  const lost = useRef(false);
  const previews = useRef(new Map<StudioAssemblyId, HTMLCanvasElement>());
  const visiblePreviews = useRef(new Set<HTMLCanvasElement>());
  const viewport = useRef<StudioAssemblyViewport | null>(null);
  const [placing, setPlacing] = useState<{
    copyId: string;
    base: StudioRoverSettings | undefined;
    item: Fitting;
    viewer: StudioAssemblyViewport;
  } | null>(null);
  const placement =
    placing &&
    active &&
    !running &&
    !status &&
    !dialog &&
    copy?.id === placing.copyId &&
    roverSettings === placing.base &&
    !roverSettings?.explode
      ? placing
      : null;
  useEffect(() => {
    if (placing && !placement) setPlacing(null);
  }, [placement, placing]);
  const partThumbnail = useCallback(
    (
      part: string,
      element: HTMLCanvasElement,
      yaw?: number,
      view?: StudioPartView,
      zoom?: number,
    ) => {
      void viewport.current?.partThumbnail(part, element, yaw, view, zoom).catch(() => {});
    },
    [],
  );
  const moveLift = useCallback((degrees: number) => viewport.current?.rotateEv3Lift(degrees), []);
  const rotateWheels = useCallback(
    (b: number, c: number) => viewport.current?.rotateEv3Wheels(b, c),
    [],
  );
  const selected = all.find((p) => p.id === id)!;
  const savedPose = isArm(id) ? value.arms[id] : undefined;
  const persisted = useMemo(
    () => (isArm(id) ? studioArmConfig(id, savedPose) : undefined),
    [id, savedPose],
  );
  const arm = preview?.base === value && preview.pose ? preview.pose : persisted;
  const toolPosition = useMemo(
    () => (active && arm ? getManipulatorPose({ manipulator: arm }).tcp.toArray() : undefined),
    [active, arm],
  );
  const choices = useMemo(
    () =>
      all.filter((item) =>
        arduino
          ? item.id !== 'ev3' && item.id !== 'arm-articulated-long'
          : item.id !== 'arm-articulated-long' ||
            id === item.id ||
            value.arms['arm-articulated-long'],
      ),
    [arduino, id, value.arms],
  );
  const query = showSearch ? librarySearch.trim().toLocaleLowerCase('ru') : '';
  const shownChoices = useMemo(
    () =>
      query
        ? choices.filter(
            ({ id: option, label, description }) =>
              option !== 'arm-articulated-long' &&
              (label + ' ' + description + ' ' + shortName[option] + ' ' + option)
                .toLocaleLowerCase('ru')
                .includes(query),
          )
        : choices.filter((item) => item.id !== 'arm-articulated-long'),
    [choices, query],
  );
  const installedNames = [
    ...STUDIO_ASSEMBLY_PARTS[id],
    ...(arm
      ? [
          STUDIO_ARM_TOOLS.find(({ id }) => id === arm.tool)!.label,
          ...STUDIO_ARM_SENSORS.filter(({ id }) => arm.sensors[id]).map(({ label }) => label),
        ]
      : []),
  ].filter((label) => label.toLocaleLowerCase('ru').includes(query));
  useEffect(() => {
    gesture.current = null;
    setPreview(null);
  }, [value, active]);

  useEffect(() => {
    const drag = roverDrag.current;
    if (drag && (!active || drag.base !== value)) {
      roverDrag.current = null;
      viewport.current?.setRoverDragging(false);
    }
  }, [value, active]);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    lost.current = false;
    let recoveryTimer: number | undefined;
    const restore = () => {
      window.clearTimeout(recoveryTimer);
      setRendererAttempt((attempt) => attempt + 1);
    };
    const fallback = () => {
      if (software.current || element.dataset.studioRenderer === 'cpu') {
        setStatus('webgl');
        return;
      }
      software.current = true;
      restore();
    };
    const lose = (event: Event) => {
      event.preventDefault();
      lost.current = true;
      window.clearTimeout(recoveryTimer);
      recoveryTimer = window.setTimeout(fallback, 1200);
      element.dataset.assemblyReady = 'false';
      viewport.current?.setActive(false);
      setStatus('webgl');
    };
    // A touch pointerup opens a part card under the finger. Suppress the
    // browser's compatibility click on that newly inserted card only for
    // touches that started on the model. The viewer uses Pointer Events.
    const finishTouch = (event: TouchEvent) => {
      if (event.cancelable) event.preventDefault();
    };
    element.addEventListener('touchend', finishTouch, { passive: false });
    element.addEventListener('webglcontextlost', lose);
    element.addEventListener('webglcontextrestored', restore);
    const removeListeners = () => {
      window.clearTimeout(recoveryTimer);
      element.removeEventListener('touchend', finishTouch);
      element.removeEventListener('webglcontextlost', lose);
      element.removeEventListener('webglcontextrestored', restore);
    };
    let viewer: StudioAssemblyViewport;
    try {
      viewer = new StudioAssemblyViewport(element, software.current, fallback, (next) => {
        setScale((old) =>
          old?.meters === next?.meters && old?.cssPixels === next?.cssPixels ? old : next,
        );
      });
      viewer.fit(requestedView.current);
      viewport.current = viewer;
      setStatus(null);
    } catch {
      fallback();
      return removeListeners;
    }
    return () => {
      removeListeners();
      viewport.current = null;
      viewer.dispose();
    };
  }, [rendererAttempt]);

  useEffect(() => {
    if (active && lost.current) {
      // A discarded background context may never fire a restored event.
      setRendererAttempt((attempt) => attempt + 1);
      return;
    }
    viewport.current?.setActive(active);
  }, [active, rendererAttempt]);

  useEffect(() => {
    viewport.current?.setOrbitTool(!!placement || !rover || roverMode === 'orbit');
  }, [rover, roverMode, active, rendererAttempt, placement]);

  useEffect(() => {
    viewport.current?.observeWheels(liveState, running);
  }, [liveState, running, active, rendererAttempt]);

  useEffect(() => {
    const viewer = viewport.current;
    if (!active || !viewer || lost.current) return;
    let current = true;
    setStatus(null);
    const showing =
      rover || id === 'ev3'
        ? viewer.display(
            id,
            arm,
            roverSettings,
            roverSlot ?? undefined,
            centerMass,
            value.ev3S2,
            mounts,
            rear,
            arduino ? world?.robot : undefined,
          )
        : viewer.display(id, arm, roverSettings, roverSlot ?? undefined, centerMass);
    void showing.catch(() => {
      if (current && !lost.current) setStatus('model');
    });
    return () => {
      current = false;
    };
  }, [
    id,
    arm,
    active,
    loadAttempt,
    rendererAttempt,
    roverSettings,
    roverSlot,
    centerMass,
    value.ev3S2,
    mounts,
    rear,
    arduino,
    world?.robot,
  ]);

  useEffect(() => {
    const viewer = viewport.current;
    if (!active || !dock || libraryView !== 'catalog' || !viewer) return;
    const visible = visiblePreviews.current;
    const resize = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const card = entry.target as HTMLCanvasElement;
        if (!visible.has(card)) continue;
        const preset = card.dataset.preset as StudioAssemblyId;
        // Stock presets use WebP. Changed assemblies need an accurate preview,
        // baked from the constructor rather than the preset GLB.
        const overrides =
          preset === 'user' || preset === 'round' ? standardRovers?.[preset] : undefined;
        if (
          !overrides ||
          !Object.keys(overrides).some((key) => key !== 'explode' && key !== 'calibration')
        ) {
          if (card.dataset.modified) {
            delete card.dataset.frame;
            delete card.dataset.angle;
          }
          delete card.dataset.modified;
          continue;
        }
        card.dataset.modified = 'true';
        void viewer.thumbnail(preset, card, 0, standardRovers).catch(() => {
          delete card.dataset.modified;
        });
      }
    });
    // The viewport root also accounts for clipping by the scrollable library.
    const intersection =
      typeof IntersectionObserver === 'undefined'
        ? undefined
        : new IntersectionObserver((entries) => {
            for (const entry of entries) {
              const card = entry.target as HTMLCanvasElement;
              if (entry.isIntersecting) {
                visible.add(card);
                resize.observe(card);
              } else {
                visible.delete(card);
                resize.unobserve(card);
              }
            }
          });
    for (const card of previews.current.values()) {
      if (intersection) intersection.observe(card);
      else {
        visible.add(card);
        resize.observe(card);
      }
    }
    return () => {
      intersection?.disconnect();
      resize.disconnect();
      visible.clear();
    };
  }, [dock, active, shownChoices, libraryView, standardRovers, rendererAttempt]);

  useEffect(() => {
    const viewer = viewport.current;
    const element = focusCard && previews.current.get(focusCard.id);
    if (!active || !dock || libraryView !== 'catalog' || !viewer || !element || !focusCard) return;
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    let timer: number | undefined;
    let generation = 0;
    const stop = () => {
      generation++;
      window.clearTimeout(timer);
      delete element.dataset.turning;
    };
    const start = () => {
      stop();
      if (document.hidden || media.matches) return;
      const run = generation;
      let angle = Number(element.dataset.angle ?? 0);
      let previousFrame = 0;
      const draw = async () => {
        if (generation !== run) return;
        if (visiblePreviews.current.has(element) && element.isConnected) {
          const now = performance.now();
          if (previousFrame) angle += Math.min(100, now - previousFrame) * 0.0008;
          previousFrame = now;
          try {
            await viewer.thumbnail(focusCard.id, element, angle, standardRovers);
          } catch {
            return;
          }
          if (generation !== run) return;
          element.dataset.turning = 'true';
          element.dataset.frame = 'true';
          element.dataset.angle = String(angle);
        }
        timer = window.setTimeout(() => void draw(), 40);
      };
      // Let the pointer cross a neighbouring card without fetching its CAD file.
      timer = window.setTimeout(() => void draw(), 64);
    };
    start();
    document.addEventListener('visibilitychange', start);
    media.addEventListener('change', start);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', start);
      media.removeEventListener('change', start);
    };
  }, [focusCard, dock, active, libraryView, shownChoices, standardRovers, rendererAttempt]);

  function showGarage(action: GarageAction, model: 'user' | 'round' = rover ?? 'user') {
    if (!running) setDialog({ action, model });
  }
  function changeRobot(next: StudioAssemblyDocument) {
    if (running || (arduino && next.selected !== 'user' && next.selected !== 'round')) return false;
    const arms =
      id === 'arm-articulated-long' && !savedPose && persisted
        ? { ...value.arms, [id]: armSettings(persisted) }
        : value.arms;
    if (!onCommit({ ...next, arms })) return false;
    if (next.selected !== id || next.garage?.active !== copy?.id) {
      setRoverSlot(null);
      setRoverMode('select');
      setHasFirstPoint(false);
      measurementStart.current = null;
      setMeasurement(null);
      setCenterMass(false);
      selectView('perspective');
    }
    return true;
  }
  function choose(next: string) {
    if (running) return;
    setLibrarySearch('');
    setShowSearch(false);
    if (next === 'create') return showGarage('create');
    if (next.startsWith('custom-')) {
      changeRobot(openCopy(value, next));
      return;
    }
    const preset = choices.find((item) => item.id === next);
    if (!preset) return;
    if (next === id && !copy) return selectView('perspective');
    changeRobot({ ...standardAssembly(value), selected: preset.id });
  }
  function chooseRover(next: 'user' | 'round', chassis: string) {
    // Switching chassis families invalidates the slot and placement map. Offer a
    // fresh copy and retain this assembly instead of mutating the standard rover.
    if (copy) return showGarage('create', next);
    const nextSettings = value.rovers?.[next];
    onCommit({
      ...value,
      selected: next,
      rovers: {
        ...value.rovers,
        [next]: { ...nextSettings, parts: { ...nextSettings?.parts, chassis } },
      },
    });
    setRoverSlot(null);
    selectView('perspective');
  }
  function saveRover(next: StudioRoverSettings) {
    return !!rover && !running && onCommit(updateRover(value, rover, next));
  }
  function saveArm(next: ArmConfig) {
    if (!isArm(id)) return;
    onCommit({ ...value, arms: { ...value.arms, [id]: armSettings(next) } });
  }
  function changeArm(patch: Partial<ArmConfig>) {
    if (!arm) return;
    const pose = { ...arm, ...patch };
    if (gesture.current?.base === value) {
      gesture.current = { base: value, pose };
      setPreview(gesture.current);
    } else saveArm(pose);
  }
  function finishGesture() {
    const pending = gesture.current;
    gesture.current = null;
    setPreview(null);
    if (pending?.base === value && pending.pose) saveArm(pending.pose);
  }
  const rangeGesture = {
    onPointerDown(event: React.PointerEvent<HTMLInputElement>) {
      gesture.current = { base: value };
      event.currentTarget.setPointerCapture?.(event.pointerId);
    },
    onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
      if (
        [
          'ArrowLeft',
          'ArrowRight',
          'ArrowUp',
          'ArrowDown',
          'PageUp',
          'PageDown',
          'Home',
          'End',
        ].includes(event.key)
      )
        gesture.current ??= { base: value };
    },
    onKeyUp: finishGesture,
    onPointerUp: finishGesture,
    onBlur: finishGesture,
    onLostPointerCapture: finishGesture,
    onPointerCancel() {
      gesture.current = null;
      setPreview(null);
    },
  };
  function selectView(mode: StudioAssemblyView) {
    requestedView.current = mode;
    setView(mode);
    viewport.current?.fit(mode);
  }

  function showLibrary(next: typeof libraryView) {
    setFocusCard(null);
    setLibraryView(next);
  }

  function beginRoverDrag(event: React.PointerEvent<HTMLCanvasElement>) {
    const viewer = viewport.current;
    if (
      running ||
      !viewer ||
      !rover ||
      roverMode !== 'move' ||
      event.button !== 0 ||
      !event.isPrimary
    )
      return;
    const slot = viewer.pickSlot(event.clientX, event.clientY);
    const placement =
      slot && roverInspector(rover, platformSettings(roverSettings)).placement(slot);
    if (!slot || !placement) return;
    const { bounds } = placement;
    if (bounds.minX === bounds.maxX && bounds.minZ === bounds.maxZ) return;
    const start = viewer.pickPoint(event.clientX, event.clientY);
    if (!start) return;
    viewer.setRoverDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
    roverDrag.current = { base: value, slot, pointerId: event.pointerId, start, placement };
    setRoverSlot(slot);
    setDock(true);
    showLibrary('assembly');
  }

  function moveRover(event: React.PointerEvent<HTMLCanvasElement>) {
    const viewer = viewport.current;
    const drag = roverDrag.current;
    if (!viewer || !drag || drag.pointerId !== event.pointerId) return;
    const point = viewer.roverDragPoint(event.clientX, event.clientY, drag.start.y);
    if (!point) return;
    const { selected, bounds } = drag.placement;
    const snap = (m: number) => (snapMounts ? Math.round(m / 0.005) * 0.005 : m);
    const x = Math.max(
      bounds.minX,
      Math.min(bounds.maxX, snap(selected.x + point.x - drag.start.x)),
    );
    const z = Math.max(
      bounds.minZ,
      Math.min(bounds.maxZ, snap(selected.z + point.z - drag.start.z)),
    );
    drag.next = { ...selected, x, z };
    viewer.previewRoverDrag(drag.slot, x - selected.x, z - selected.z);
  }

  function finishRoverDrag(pointerId: number, commit: boolean) {
    const drag = roverDrag.current;
    if (!drag || drag.pointerId !== pointerId) return false;
    roverDrag.current = null;
    viewport.current?.setRoverDragging(false);
    const selected = drag.placement.selected;
    const next = drag.next;
    if (commit && next && drag.base === value && (next.x !== selected.x || next.z !== selected.z)) {
      saveRover({
        ...roverSettings,
        placements: { ...roverSettings?.placements, [drag.slot]: next },
      });
    }
    return true;
  }

  function pickRover(clientX: number, clientY: number) {
    if (placement || roverMode === 'orbit') return;
    if (roverMode === 'measure') {
      if (rulerMode !== 'points') return;
      const point = viewport.current?.pickPoint(clientX, clientY);
      if (!point) return;
      if (measurementStart.current) {
        viewport.current?.showRulerPoints(measurementStart.current, point);
        setMeasurement(point.distanceTo(measurementStart.current) * 1000);
        measurementStart.current = null;
        setHasFirstPoint(false);
      } else {
        measurementStart.current = point;
        setHasFirstPoint(true);
        viewport.current?.showRulerPoints(point);
        setMeasurement(null);
      }
      return;
    }
    const slot = viewport.current?.pickSlot(clientX, clientY);
    setRoverSlot(slot ?? null);
    if (slot) {
      setDock(true);
      setShowSearch(false);
      showLibrary(roverMode === 'move' ? 'assembly' : 'catalog');
    }
  }

  function setMeasurementMode(mode: typeof rulerMode) {
    setRulerMode(mode);
    setHasFirstPoint(false);
    setMeasurement(null);
    measurementStart.current = null;
    const viewer = viewport.current;
    if (mode === 'size' && viewer) {
      setRulerSize(viewer.rulerSize().toArray());
      viewer.showRulerBounds();
    } else if (mode === 'reach' && pusher && tip) viewer?.showRulerPoints(pusher.pivot, tip);
    else viewer?.clearRuler();
  }

  const toolbar = (
    <div
      className="studio-assembly-tools"
      data-hosted={Boolean(toolbarHost)}
      role="group"
      aria-label="Просмотр конструкции"
    >
      <div className="studio-assembly-tool-scroll">
        <select
          aria-label="Модель робота"
          disabled={running}
          value={copy?.id ?? id}
          onChange={(event) => choose(event.target.value)}
        >
          {choices.map((preset) => (
            <option key={preset.id} value={preset.id} disabled={arduino && isArm(preset.id)}>
              {'optionLabel' in preset
                ? preset.optionLabel
                : 'Манипулятор · ' + preset.label.toLowerCase()}
            </option>
          ))}
          <option value="create">+ Создать своего робота</option>
          {value.garage && (
            <optgroup label="Мои роботы">
              {value.garage.entries.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name} · {entry.model === 'round' ? 'N20' : 'TT'}
                </option>
              ))}
            </optgroup>
          )}
        </select>
        {rover && (
          <div className="studio-rover-toolbar" role="group" aria-label="Инструменты сборки">
            {roverModes.map(([mode, label]) => (
              <button
                type="button"
                key={mode}
                aria-label={label}
                title={label}
                aria-pressed={roverMode === mode}
                onClick={() => {
                  setPlacing(null);
                  setRoverMode(mode);
                  setMeasurementMode(mode === 'measure' && pusher?.active ? 'reach' : 'points');
                  if (mode === 'move') {
                    setDock(true);
                    showLibrary('assembly');
                  }
                }}
              >
                <StudioIcon name={mode} />
              </button>
            ))}
            <button
              type="button"
              aria-label="Разнести сборку"
              title="Разнести сборку"
              aria-pressed={Boolean(roverSettings?.explode)}
              onClick={() =>
                saveRover({ ...roverSettings, explode: roverSettings?.explode ? 0 : 1 })
              }
            >
              <StudioIcon name="spread" />
            </button>
            <button
              type="button"
              aria-label="Показать центр масс"
              title="Показать центр масс"
              aria-pressed={centerMass}
              onClick={() => setCenterMass((visible) => !visible)}
            >
              <StudioIcon name="balance" />
            </button>
          </div>
        )}
        <div className="studio-assembly-views">
          {cameraModes.map(([mode, label, title]) => (
            <button
              key={mode}
              type="button"
              title={title}
              aria-label={title}
              aria-pressed={view === mode}
              onClick={() => selectView(mode)}
            >
              {mode === 'perspective' ? label : <StudioIcon name={mode} />}
            </button>
          ))}
          <button
            type="button"
            aria-label="Отдалить модель"
            title="Отдалить"
            onClick={() => viewport.current?.zoom(1 / 1.25)}
          >
            −
          </button>
          <button
            type="button"
            aria-label="Приблизить модель"
            title="Приблизить"
            onClick={() => viewport.current?.zoom(1.25)}
          >
            +
          </button>
          <button
            type="button"
            aria-label="Показать модель целиком"
            title="Показать сборку целиком"
            onClick={() => viewport.current?.fit(view)}
          >
            <StudioIcon name="fit" />
          </button>
        </div>
      </div>
      {!sharedPanels && (
        <button
          className="studio-assembly-dock-toggle"
          type="button"
          aria-expanded={dock}
          aria-controls="studio-assembly-library"
          aria-label="Показать или скрыть компоненты"
          title="Показать или скрыть компоненты"
          onClick={() => {
            setFocusCard(null);
            setDock((value) => !value);
          }}
        >
          <StudioIcon name="panel" />
        </button>
      )}
    </div>
  );

  return (
    <section
      className="studio-assembly-inspector"
      aria-label="Готовые конструкции роботов"
      hidden={!active}
    >
      {active && dialog && !running && (
        <StudioGarageDialog
          action={dialog.action}
          initialModel={dialog.model}
          value={value}
          onClose={() => setDialog(null)}
          onSave={(next) => {
            if (!changeRobot(next)) return false;
            if (dialog.action === 'create') {
              showLibrary('catalog');
              setDock(true);
              setShowSearch(false);
            }
            return true;
          }}
        />
      )}
      {!toolbarHost && toolbar}
      {active && toolbarHost && createPortal(toolbar, toolbarHost)}
      <div className="studio-assembly-content" data-dock={dock}>
        <div className="studio-assembly-stage">
          {active && !status && scale && (
            <div
              className="robotics-side-scale"
              role="img"
              aria-label={'Масштаб в центре конструкции: ' + scale.label}
              data-testid="studio-assembly-scale"
              data-meters={scale.meters}
            >
              <span className="robotics-side-scale-bar" style={{ inlineSize: scale.cssPixels }} />
              <span>{scale.label}</span>
            </div>
          )}
          {active && !status && (
            <span className="studio-assembly-progress" role="status">
              <span>Собираем модель…</span>
              <span>Прорисовываем контуры…</span>
            </span>
          )}
          <canvas
            key={rendererAttempt}
            ref={canvas}
            aria-label={'Модель конструкции: ' + (copy?.name ?? selected.label)}
            data-tool-position={toolPosition?.map((coordinate) => coordinate.toFixed(6)).join(',')}
            onPointerDownCapture={beginRoverDrag}
            onPointerMove={moveRover}
            onPointerDown={(event) => {
              pointerStart.current = { x: event.clientX, y: event.clientY };
            }}
            onPointerCancel={(event) => {
              pointerStart.current = null;
              finishRoverDrag(event.pointerId, false);
            }}
            onLostPointerCapture={(event) => {
              finishRoverDrag(event.pointerId, false);
            }}

            onPointerUp={(event) => {
              const start = pointerStart.current;
              pointerStart.current = null;
              if (finishRoverDrag(event.pointerId, true)) return;
              if (
                !rover ||
                event.button !== 0 ||
                !start ||
                Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5
              )
                return;
              pickRover(event.clientX, event.clientY);
            }}
          />
          {rover && placement && (
            <StudioMountOverlay
              viewer={placement.viewer}
              item={placement.item}
              mounts={fittingMounts(rover, roverSettings)}
              fittings={roverSettings?.fittings ?? []}
              onCancel={() => setPlacing(null)}
              onConfirm={(item) => {
                const fittings = roverSettings?.fittings ?? [];
                if (fittingConflict(fittings, item, item.id)) return;
                const next = fittings.some((current) => current.id === item.id)
                  ? fittings.map((current) => (current.id === item.id ? item : current))
                  : [...fittings, item];
                if (next.length <= 64 && saveRover({ ...roverSettings, fittings: next })) {
                  setRoverSlot(item.id);
                  setPlacing(null);
                }
              }}
            />
          )}
          {rover && roverMode === 'measure' && (
            <div className="studio-rover-measurement">
              <div>
                <select
                  aria-label="Режим линейки"
                  value={rulerMode}
                  onChange={(event) => setMeasurementMode(event.target.value as typeof rulerMode)}
                >
                  {pusher?.active && <option value="reach">Вылет толкателя</option>}
                  <option value="size">Габариты</option>
                  <option value="points">Две точки</option>
                </select>
                <button
                  type="button"
                  aria-label="Закрыть линейку"
                  onClick={() => {
                    setMeasurementMode('points');
                    setRoverMode('select');
                  }}
                >
                  ×
                </button>
              </div>
              <output aria-live="polite">
                {rulerMode === 'reach' && pusher && inspection?.pusherExtended
                  ? `Вылет ${formatMm((pusher.pivot.z - pusher.arm.center.z) * 2)} мм · при 90° ${formatMm((inspection.pusherExtended.pivot.z - inspection.pusherExtended.arm.center.z) * 2)} мм · высота ${formatMm(pusher.arm.center.y)} мм`
                  : rulerMode === 'size'
                    ? `${rulerSize.map(formatMm).join(' × ')} мм`
                    : measurement === null
                      ? hasFirstPoint
                        ? 'Укажите вторую точку на модели'
                        : 'Укажите две точки на модели'
                      : `${formatMm(measurement / 1000)} мм`}
              </output>
            </div>
          )}
          {rover && centerMass && !roverSettings?.explode && inspection && (
            <aside className="studio-balance-readout">
              <strong>Баланс · оценка</strong>
              <span>
                ≈ {Math.round(inspection.massKg * 1000)} г · центр на высоте{' '}
                {formatMm(inspection.center.y)} мм
              </span>
              <span>Запас до края опоры: {formatMm(inspection.stability.minimumMargin)} мм</span>
            </aside>
          )}
          {status === 'webgl' && (
            <>
              <img
                className="studio-assembly-poster"
                src={poster(id)}
                alt={'Предпросмотр сборки: ' + selected.label}
              />
              <div role="status" className="studio-assembly-status">
                <p>Предпросмотр сборки</p>
                <button
                  type="button"
                  onClick={() => {
                    software.current = false;
                    setRendererAttempt((attempt) => attempt + 1);
                  }}
                >
                  Восстановить 3D
                </button>
              </div>
            </>
          )}
          {status === 'model' && (
            <div className="studio-assembly-status">
              <p role="status">Не удалось загрузить модель сборки.</p>
              <button
                type="button"
                style={{ pointerEvents: 'auto' }}
                onClick={() => setLoadAttempt((attempt) => attempt + 1)}
              >
                Повторить загрузку
              </button>
            </div>
          )}
          {active && <div ref={setPartCardHost} className="studio-part-card-host" />}
        </div>
        {active && <InspectorGrip controls="studio-assembly-library" />}
        <aside
          id="studio-assembly-library"
          className="studio-assembly-library"
          aria-label="Каталог конструкций"
          hidden={!dock}
          tabIndex={0}
        >
          <div className="studio-assembly-library-heading">
            <div className="studio-assembly-library-switch" role="group" aria-label="Компоненты">
              <button
                type="button"
                aria-pressed={libraryView === 'catalog'}
                onClick={() => {
                  setRoverSlot(null);
                  showLibrary('catalog');
                }}
              >
                <StudioIcon name="catalog" />
                Каталог
              </button>
              <button
                type="button"
                aria-pressed={libraryView === 'assembly'}
                aria-label="Сборка"
                onClick={() => {
                  setRoverSlot(null);
                  showLibrary('assembly');
                }}
              >
                <StudioIcon name="spread" />
                Сборка
                {inspection && (
                  <small aria-hidden="true">
                    {inspection.slots.filter((slot) => slot.installed).length}
                  </small>
                )}
              </button>
              {rover && <div className="studio-assembly-category-host" ref={setCategoryHost} />}
            </div>

            <button
              type="button"
              aria-label="Найти деталь"
              title="Найти деталь"
              aria-pressed={showSearch}
              onClick={() => {
                showLibrary('catalog');
                setLibrarySearch('');
                setFocusCard(null);
                setShowSearch((visible) => !visible);
              }}
            >
              <SearchIcon width={16} height={16} />
            </button>
            <button
              type="button"
              className="studio-garage-create"
              disabled={running}
              aria-label="Новая сборка на основе шасси"
              title="Создать своего робота"
              onClick={() => showGarage('create')}
            >
              <span aria-hidden="true">+</span>
            </button>
          </div>
          {showSearch && (
            <input
              type="search"
              className="studio-assembly-search"
              aria-label="Поиск по моделям и деталям"
              placeholder="Поиск по моделям и деталям"
              value={librarySearch}
              onChange={(event) => {
                setFocusCard(null);
                setLibrarySearch(event.currentTarget.value);
              }}
            />
          )}
          {libraryView === 'catalog' ? (
            <section aria-label="Готовые роботы" hidden={!dock}>
              <div className="studio-assembly-cards">
                {shownChoices.map((preset) => {
                  const unavailable = arduino && isArm(preset.id);
                  const note = unavailable ? 'Пока недоступен в Arduino' : preset.description;
                  return (
                    <button
                      type="button"
                      key={preset.id}
                      data-model={preset.id}
                      data-unavailable={unavailable || undefined}
                      title={preset.label + ' · ' + note}
                      aria-label={
                        unavailable ? preset.label + ' · ' + note : 'Рассмотреть: ' + preset.label
                      }
                      disabled={running || unavailable}
                      aria-pressed={!copy && id === preset.id}
                      onClick={() => choose(preset.id)}
                      onPointerEnter={(event) => {
                        if (!unavailable && event.pointerType === 'mouse')
                          setFocusCard({ id: preset.id, keyboard: false });
                      }}
                      onPointerDown={() => setFocusCard(null)}
                      onPointerLeave={() => setFocusCard(null)}
                      onFocus={(event) => {
                        if (event.currentTarget.matches(':focus-visible'))
                          setFocusCard({ id: preset.id, keyboard: true });
                      }}
                      onBlur={() => setFocusCard(null)}
                    >
                      <span className="studio-assembly-card-preview">
                        <span
                          className="studio-preview-still"
                          aria-hidden="true"
                          style={{ backgroundPositionX: viewOrder.indexOf(preset.id) * 25 + '%' }}
                        />
                        <canvas
                          aria-hidden="true"
                          data-preset={preset.id}
                          ref={(node) => {
                            if (node) previews.current.set(preset.id, node);
                            else previews.current.delete(preset.id);
                          }}
                        />
                      </span>
                      {unavailable && (
                        <StudioIcon
                          name="lock"
                          className="studio-assembly-current-preset"
                          width={16}
                          height={16}
                        />
                      )}
                      {!unavailable && !copy && id === preset.id && (
                        <CheckIcon
                          className="studio-assembly-current-preset"
                          width={16}
                          height={16}
                        />
                      )}
                      <strong>{preset.label}</strong>
                      <span className="studio-assembly-short-name" aria-hidden="true">
                        {shortName[preset.id]}
                      </span>
                      <small>{note}</small>
                    </button>
                  );
                })}
                {!query && (
                  <button
                    type="button"
                    data-model="create"
                    disabled={running}
                    aria-label="Создать своего робота"
                    onClick={() => showGarage('create')}
                  >
                    <span
                      className="studio-assembly-card-preview studio-new-build"
                      aria-hidden="true"
                    >
                      +
                    </span>
                    <strong>Своя сборка</strong>
                    <span className="studio-assembly-short-name">Сборка</span>
                    <small>TT или N20</small>
                  </button>
                )}
              </div>
            </section>
          ) : null}
          {arduino && (
            <details className="studio-arduino-bindings">
              <summary>Подключения и размеры</summary>
              {arduinoSettings}
            </details>
          )}
          {rover && (
            <div className="studio-rover-files">
              <button
                type="button"
                onClick={() => {
                  const link = document.createElement('a');
                  const url = URL.createObjectURL(
                    new Blob([roverFile(rover, roverSettings)], { type: 'application/json' }),
                  );
                  link.href = url;
                  link.download = 'ASA-' + (rover === 'round' ? 'N20' : 'TT') + '.json';
                  link.click();
                  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                }}
              >
                Скачать сборку
              </button>
            </div>
          )}
          {value.garage && (
            <div className="studio-garage-tools" role="group" aria-label="Мои роботы">
              <select
                aria-label="Мои роботы"
                disabled={running}
                value={copy?.id ?? ''}
                onChange={(event) => choose(event.target.value)}
              >
                <option disabled value="">
                  Мои роботы ({value.garage.entries.length})
                </option>
                {value.garage.entries.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name}
                  </option>
                ))}
              </select>
              {copy && (
                <>
                  <button
                    type="button"
                    disabled={running}
                    onClick={() => showGarage('rename')}
                    aria-label="Переименовать робота"
                    title="Переименовать робота"
                  >
                    <svg
                      viewBox="0 0 24 24"
                      width="17"
                      height="17"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      aria-hidden="true"
                    >
                      <path d="M4 20l5-1 12-12-4-4L5 15zM14 6l4 4" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    disabled={running}
                    onClick={() => showGarage('delete')}
                    aria-label="Удалить робота"
                    title="Удалить робота"
                  >
                    <svg
                      viewBox="0 0 24 24"
                      width="17"
                      height="17"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      aria-hidden="true"
                    >
                      <path d="M3 6h18M9 6V3h6v3m-9 0 1 15h10l1-15m-8 4v7m4-7v7" />
                    </svg>
                  </button>
                </>
              )}
            </div>
          )}
          {!rover && (libraryView === 'assembly' || query) && (
            <section className="studio-assembly-parts" aria-label="Состав сборки">
              <h3>{selected.label}</h3>
              {installedNames.length ? (
                <ul>
                  {installedNames.map((part) => (
                    <li key={part}>{part}</li>
                  ))}
                </ul>
              ) : !shownChoices.length ? (
                <p>Совпадений нет</p>
              ) : null}
            </section>
          )}
          {rover && world && onWorld && isRoboticsWorldV3(world) && libraryView === 'assembly' && (
            <details className="studio-range-settings" key={'line-' + (copy?.id ?? rover)}>
              <summary>Задние датчики линии · {rear}</summary>
              <div className="studio-add-ranges">
                {([0, 1, 2] as const).map((count) => (
                  <button
                    key={count}
                    type="button"
                    disabled={running}
                    aria-pressed={count === rear}
                    onClick={() => {
                      const owner = copy?.id ?? rover;
                      const rest = (world.rearLines ?? []).filter((m) => m.owner !== owner);
                      onWorld({
                        ...setRoboticsPhysicsMode(world, 'spatial'),
                        rearLines: count ? [...rest, { owner, count }] : rest,
                      });
                    }}
                  >
                    {['Снять', 'Один · Л4', 'Два · Л4 и Л5'][count]}
                  </button>
                ))}
              </div>
              <p>
                {rear === 2
                  ? 'Л4 слева, Л5 справа. В коде rear_left и rear_right.'
                  : rear === 1
                    ? 'Л4 по центру. В коде rear_left.'
                    : 'Можно отслеживать линию при движении назад.'}
              </p>
            </details>
          )}
          {rover && world && onWorld && isRoboticsWorldV3(world) && libraryView === 'assembly' && (
            <details className="studio-range-settings" key={'sensors-' + (copy?.id ?? rover)}>
              <summary>
                Дальномеры · {Number(roverSettings?.parts?.sensor !== null) + mounts.length}
              </summary>
              <p>
                Д1 ·{' '}
                {roverSettings?.parts?.sensor === null
                  ? 'снят'
                  : roverSettings?.parts?.sensor === 'sensor-ping3'
                    ? 'PING)))'
                    : 'HC-SR04'}{' '}
                · основной
              </p>
              <div className="studio-add-ranges">
                {STUDIO_RANGE_PORTS.map(({ port, label }) =>
                  port === 1 || mounts.some((item) => item.port === port) ? null : (
                    <button
                      type="button"
                      key={port}
                      disabled={running}
                      aria-label={'+ Дальномер Д' + port}
                      onClick={() => updateMount(port, {})}
                    >
                      + Д{port} · {label}
                    </button>
                  ),
                )}
              </div>
              {STUDIO_RANGE_PORTS.map(({ port, name }) => {
                const m = mounts.find((item) => item.port === port);
                if (!m || port === 1) return null;
                const sample = socketReading(world, m, liveState);
                return (
                  <fieldset key={port} disabled={running}>
                    <legend>
                      Д{port} · {name} ·{' '}
                      {!m.enabled
                        ? 'отключён'
                        : sample.status === 'ok'
                          ? Math.round(sample.distanceMeters * 1000) + ' мм'
                          : 'нет эха'}
                    </legend>
                    <select
                      aria-label={'Модель Д' + port}
                      value={m.sensor}
                      onChange={(e) =>
                        updateMount(port, {
                          sensor: e.currentTarget.value === 'ping' ? 'ping' : 'hc-sr04',
                        })
                      }
                    >
                      <option value="hc-sr04">HC-SR04 · 2–400 см</option>
                      <option value="ping">PING))) · 2–300 см</option>
                    </select>
                    <label>
                      <input
                        type="checkbox"
                        checked={m.enabled}
                        onChange={(e) => updateMount(port, { enabled: e.currentTarget.checked })}
                      />{' '}
                      Подключён к Д{port}
                    </label>
                    <div>
                      {(
                        [
                          ['forward', 'Вперёд', -150, 150],
                          ['left', 'Влево', -120, 120],
                          ['height', 'Высота', 20, 200],
                          ['angle', 'Поворот', -180, 180],
                        ] as const
                      ).map(([key, label, min, max]) => {
                        const factor = key === 'angle' ? 180 / Math.PI : 1000;
                        return (
                          <RoboticsNumberField
                            key={key}
                            label={label + ' Д' + port}
                            unit={key === 'angle' ? '°' : 'мм'}
                            min={min}
                            max={max}
                            step={1}
                            value={m[key] * factor}
                            onCommit={(n) => updateMount(port, { [key]: n / factor })}
                          />
                        );
                      })}
                    </div>
                    <button type="button" onClick={() => updateMount(port, null)}>
                      Снять Д{port}
                    </button>
                  </fieldset>
                );
              })}
              <p>Смещения от ведущей оси, высота от пола. При добавлении включается физика 3D.</p>
            </details>
          )}
          {rover && copy && (
            <StudioFittings
              key={'fittings-' + copy.id}
              model={rover}
              settings={roverSettings}
              disabled={running || !!placement}
              selected={roverSlot}
              onSelect={setRoverSlot}
              onPlace={
                status || roverSettings?.explode
                  ? undefined
                  : (item) => {
                      const viewer = viewport.current;
                      if (!viewer || running) return;
                      setRoverMode('select');
                      setMeasurementMode('points');
                      setPlacing({ copyId: copy.id, base: roverSettings, item, viewer });
                      selectView('top');
                    }
              }
              onChange={saveRover}
            />
          )}
          {rover && copy && (
            <StudioAssemblyList
              key={'list-' + copy.id}
              model={rover}
              settings={roverSettings}
              name={copy.name}
              allowExport={allowExport}
            />
          )}
          {rover && (
            <StudioRoverCatalog
              key={copy?.id ?? rover}
              model={rover}
              settings={roverSettings}
              view={libraryView}
              selectedSlot={roverSlot}
              partCardHost={partCardHost}
              categoryHost={categoryHost}
              onSelectSlot={setRoverSlot}
              onShowCatalog={() => showLibrary('catalog')}
              onChange={saveRover}
              onChangeModel={chooseRover}
              centerMass={centerMass}
              onCenterMass={setCenterMass}
              thumbnail={partThumbnail}
              editingPlacement={roverMode === 'move'}
              snapMounts={snapMounts}
              onSnapMounts={setSnapMounts}
              onMovePart={() => {
                setPlacing(null);
                setRoverMode('move');
                setMeasurementMode('points');
                setDock(true);
                showLibrary('assembly');
              }}
              search={query}
              setSearch={setLibrarySearch}
            />
          )}
          {active && rover && (
            <section className="studio-ev3-preview" aria-label="Ручная проверка колёс">
              <h3>Ручной ход</h3>
              <StudioWheelControls
                disabled={running}
                move={(left, right) => viewport.current?.jogRoverWheels(left, right)}
              />
            </section>
          )}
          {active && id === 'ev3' && world && (
            <StudioEv3Preview
              liveState={liveState}
              second={value.ev3S2 !== false}
              onSecond={(ev3S2) => onCommit({ ...value, ev3S2 })}
              key={`${world.initialPose.xMeters}/${world.initialPose.yMeters}/${world.initialPose.headingRadians}`}
              world={world}
              rotateWheels={rotateWheels}
              rotateLift={moveLift}
              running={running}
            />
          )}
          {arm && (
            <section className="studio-arm-controls" aria-label="Управление манипулятором">
              <h3>
                {selected.label}
                <small>{arm.angles.length} осей</small>
              </h3>
              <div className="studio-arm-tools" role="group" aria-label="Рабочий инструмент">
                {STUDIO_ARM_TOOLS.map((tool) => (
                  <button
                    key={tool.id}
                    type="button"
                    aria-pressed={arm.tool === tool.id}
                    onClick={() => changeArm({ tool: tool.id, toolActive: false })}
                  >
                    <StudioIcon name={tool.id} />
                    <span>{tool.label}</span>
                  </button>
                ))}
              </div>
              {arm.tool === 'gripper' ? (
                <label className="studio-arm-angle studio-arm-grip">
                  <span>Раскрытие</span>
                  <output>{Math.round(arm.gripper * 100)}%</output>
                  <input
                    type="range"
                    aria-label="Раскрытие захвата"
                    {...rangeGesture}
                    min={0}
                    max={100}
                    value={Math.round(arm.gripper * 100)}
                    onChange={(e) => {
                      const n = Number(e.target.value) / 100;
                      changeArm({ gripper: n, targetGripper: n });
                    }}
                  />
                </label>
              ) : (
                <button
                  type="button"
                  aria-pressed={arm.toolActive}
                  onClick={() => changeArm({ toolActive: !arm.toolActive })}
                >
                  {arm.tool === 'suction' ? 'Вакуум' : 'Пишущий инструмент'}
                </button>
              )}
              {arm.tool !== 'pen' && (
                <StudioGripCalibration
                  assembly={value}
                  tool={arm.tool}
                  disabled={running}
                  onCommit={onCommit}
                />
              )}
              <fieldset className="studio-arm-sensors">
                <legend>Датчики на модели</legend>
                {STUDIO_ARM_SENSORS.map(({ id, label }) => (
                  <label key={id}>
                    <input
                      type="checkbox"
                      checked={arm.sensors[id]}
                      onChange={(event) =>
                        changeArm({ sensors: { ...arm.sensors, [id]: event.target.checked } })
                      }
                    />
                    {label}
                  </label>
                ))}
              </fieldset>
              <div className="studio-arm-joints">
                {manipulatorJointLabels(arm.kind).map((name, index) => (
                  <label key={name} className="studio-arm-angle">
                    <span>
                      J{index + 1} · {name}
                    </span>
                    <output>{arm.angles[index]}°</output>
                    <input
                      type="range"
                      aria-label={name}
                      {...rangeGesture}
                      min={MANIPULATOR_LIMITS[index]![0]}
                      max={MANIPULATOR_LIMITS[index]![1]}
                      value={arm.angles[index]}
                      onChange={(event) => {
                        const angles = arm.angles.map((n, i) =>
                          i === index ? Number(event.target.value) : n,
                        );
                        changeArm({ angles, targets: angles });
                      }}
                    />
                  </label>
                ))}
              </div>
              {toolPosition && (
                <section className="studio-arm-coordinates" aria-label="Инструмент от основания">
                  <h4>
                    Инструмент от основания <small>мм</small>
                  </h4>
                  <dl>
                    {['X', 'Y', 'Z'].map((axis, index) => (
                      <div key={axis}>
                        <dt>{axis}</dt>
                        <dd>{Math.round(toolPosition[index]! * 1000)}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              )}
              <button
                type="button"
                onClick={() => {
                  if (isArm(id)) {
                    const home = createManipulatorConfig(id);
                    changeArm({
                      angles: home.angles,
                      targets: home.targets,
                      gripper: home.gripper,
                      targetGripper: home.targetGripper,
                      toolActive: false,
                    });
                  }
                }}
              >
                Начальное положение
              </button>
            </section>
          )}
          <details className="studio-assembly-credit">
            <summary>Источники моделей</summary>
            <a href={creditsUrl} target="_blank" rel="noreferrer">
              Сборки и манипуляторы
            </a>
            <a href={fabricationCredits} target="_blank" rel="noreferrer">
              Файлы деталей и лицензии
            </a>
            <a href={ttCredits} target="_blank" rel="noreferrer">
              Комплектующие TT
            </a>
            <a href={ev3Credits} target="_blank" rel="noreferrer">
              Сборка EV3
            </a>
          </details>
        </aside>
      </div>
    </section>
  );
}
