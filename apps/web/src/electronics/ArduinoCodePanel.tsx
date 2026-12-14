import { activeArduinoGraph } from './arduino-pin-inputs';
import { ARDUINO_DIGITAL_PIN_OPTIONS } from './arduino-block-schema';
import { arduinoPinSetup } from './arduino-output-pins';
import {
  ARDUINO_SCRATCH_THEME,
  ARDUINO_WORKSPACE_PLUGINS,
  configureArduinoPaletteScroll,
  configureArduinoConnections,
} from './arduino-block-ui';
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent,
  type CSSProperties,
  type ReactNode,
  type MutableRefObject,
  type Ref,
} from 'react';
import { createPortal } from 'react-dom';
import * as ScratchBlocks from 'scratch-blocks';
import {
  analyseArduinoSourceSupport,
  arduinoSourceHasUnsupportedFeatures,
  type ArduinoSourceSupportDiagnostic,
} from '@asa-lab/electronics';
import scratchSpritesUrl from '../../node_modules/scratch-blocks/media/sprites.png?url';
import scratchZoomInUrl from '../../node_modules/scratch-blocks/media/zoom-in.svg?url';
import scratchZoomOutUrl from '../../node_modules/scratch-blocks/media/zoom-out.svg?url';
import scratchZoomResetUrl from '../../node_modules/scratch-blocks/media/zoom-reset.svg?url';
import type { ProductionStateValue, SchematicComponent } from '../api';
import {
  ARDUINO_CREATE_VARIABLE_CALLBACK,
  applyArduinoBlockDefaults,
  arduinoDeleteVariableCallback,
  arduinoRenameVariableCallback,
  createDefaultArduinoBlocks,
  generateArduinoCode,
  migrateLegacyArduinoWorkspaceState,
  readArduinoProgramState,
  registerArduinoBlocks,
  toolboxForCategory,
  type ArduinoBlockCategory,
  type ArduinoCodeMode,
  type ArduinoProgramState,
  type ArduinoVariableChoice,
} from './arduino-blocks';
import {
  arduinoCompletionsAt,
  insertArduinoCompletion,
  tokenizeArduinoSource,
  type ArduinoCompletion,
  type ArduinoSourceToken,
} from './arduino-source-language';
import { ArduinoCommandReference } from './ArduinoCommandReference';
import { ArduinoSerialMonitor } from './ArduinoSerialMonitor';
import {
  ARDUINO_SNIPPET_MIME,
  arduinoSnippetDropTarget,
  insertArduinoSnippet,
  type ArduinoSnippetDropTarget,
} from './arduino-command-reference';
import type { ElectronicsWorkbenchController } from './use-electronics-workbench';

const CATEGORY_ITEMS: readonly {
  id: ArduinoBlockCategory;
  label: string;
  colour: string;
}[] = [
  { id: 'output', label: 'Выход', colour: '#4c97ff' },
  { id: 'control', label: 'Управление', colour: '#ffab19' },
  { id: 'input', label: 'Вход', colour: '#9966ff' },
  { id: 'data', label: 'Мат. данные', colour: '#40bf4a' },
  { id: 'comment', label: 'Замечание', colour: '#8e8e8e' },
  { id: 'variables', label: 'Переменные', colour: '#cf63cf' },
];

const ARDUINO_FLYOUT_MIN_WIDTH = 220;
const ARDUINO_FLYOUT_MAX_WIDTH = 520;
const ARDUINO_FLYOUT_DEFAULT_WIDTH = 290;
const ARDUINO_WORKSPACE_MIN_WIDTH = 300;
const ARDUINO_FLYOUT_STORAGE_KEY = 'asa-lab:electronics:arduino-palette-width-v2';
const ARDUINO_PALETTE_SCALE_STORAGE_KEY = 'asa-lab:electronics:arduino-palette-scale-v2';
const ARDUINO_FONT_SIZE_STORAGE_KEY = 'asa-lab:electronics:arduino-font-size-v1';
const ARDUINO_AUTOCOMPLETE_STORAGE_KEY = 'asa-lab:electronics:arduino-autocomplete-v1';
const ARDUINO_PALETTE_SCALE_MIN = 0.75;
const ARDUINO_PALETTE_SCALE_MAX = 1.25;
const ARDUINO_PALETTE_SCALE_STEP = 0.1;
const ARDUINO_PALETTE_VISUAL_BASELINE = 1.25;
const ARDUINO_FONT_SIZES = [12, 13, 14, 15, 16, 18, 20] as const;

function clampArduinoFlyoutWidth(width: number, drawerWidth: number): number {
  const maximum = Math.max(
    ARDUINO_FLYOUT_MIN_WIDTH,
    Math.min(ARDUINO_FLYOUT_MAX_WIDTH, drawerWidth - ARDUINO_WORKSPACE_MIN_WIDTH),
  );
  return Math.round(Math.min(maximum, Math.max(ARDUINO_FLYOUT_MIN_WIDTH, width)));
}

function initialArduinoFlyoutWidth(): number {
  const stored = Number(localStorage.getItem(ARDUINO_FLYOUT_STORAGE_KEY));
  return Number.isFinite(stored) && stored > 0 ? stored : ARDUINO_FLYOUT_DEFAULT_WIDTH;
}

function initialArduinoPaletteScale(): number {
  const stored = Number(localStorage.getItem(ARDUINO_PALETTE_SCALE_STORAGE_KEY));
  return Number.isFinite(stored) && stored >= ARDUINO_PALETTE_SCALE_MIN
    ? Math.min(ARDUINO_PALETTE_SCALE_MAX, stored)
    : 1;
}

function initialArduinoFontSize(): number {
  const stored = Number(localStorage.getItem(ARDUINO_FONT_SIZE_STORAGE_KEY));
  return ARDUINO_FONT_SIZES.includes(stored as (typeof ARDUINO_FONT_SIZES)[number])
    ? stored
    : window.innerWidth >= 2000
      ? 18
      : 14;
}

function initialArduinoAutocomplete(): boolean {
  return localStorage.getItem(ARDUINO_AUTOCOMPLETE_STORAGE_KEY) !== 'false';
}

function responsiveFlyoutScale(flyoutWidth: number, userScale: number): number {
  const fittedBase = Math.min(0.75, Math.max(0.45, (0.675 * flyoutWidth) / 330));
  return Math.min(1.18, Math.max(0.42, fittedBase * ARDUINO_PALETTE_VISUAL_BASELINE * userScale));
}

type ArduinoBlockContextMenu = {
  readonly blockId: string;
  readonly x: number;
  readonly y: number;
  readonly blockCount: number;
};

type ArduinoVariablePrompt = {
  readonly title: string;
  readonly message: string;
  readonly value: string;
  readonly submitLabel: string;
};

type ArduinoVariablePromptCallback = (
  variableName: string,
  additionalVariables: string[],
  options?: { scope?: string; isCloud?: boolean },
) => void;

function arduinoVariableChoices(
  workspace: ScratchBlocks.Workspace,
): readonly ArduinoVariableChoice[] {
  return workspace
    .getVariablesOfType(ScratchBlocks.SCALAR_VARIABLE_TYPE)
    .map((variable) => ({ id: variable.getId(), name: variable.getName() }))
    .sort((left, right) =>
      left.name === right.name ? 0 : left.name.toLowerCase() < right.name.toLowerCase() ? -1 : 1,
    );
}

function blockStackCount(block: ScratchBlocks.Block): number {
  return block.getDescendants(false).filter((descendant) => !descendant.isShadow()).length;
}

function applyScratchMediaAssets(host: HTMLElement): void {
  const setImage = (selector: string, url: string): void => {
    for (const image of host.querySelectorAll<SVGImageElement>(selector)) {
      image.setAttribute('href', url);
      image.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', url);
    }
  };
  setImage('.blocklyZoomIn image', scratchZoomInUrl);
  setImage('.blocklyZoomOut image', scratchZoomOutUrl);
  setImage('.blocklyZoomReset image', scratchZoomResetUrl);
  setImage('.blocklyTrash image', scratchSpritesUrl);
}

function keepWorkspaceClearOfFlyout(
  workspace: ScratchBlocks.WorkspaceSvg,
  flyoutWidth: number,
): void {
  const blocks = workspace.getTopBlocks(false);
  if (blocks.length === 0) return;
  const left = Math.min(...blocks.map((block) => block.getRelativeToSurfaceXY().x));
  const target = flyoutWidth / workspace.scale + 42;
  if (left >= target) return;
  const shift = target - left;
  for (const block of blocks) block.moveBy(shift, 0);
}

function centerArduinoProgram(workspace: ScratchBlocks.WorkspaceSvg): void {
  workspace.markFocused();
  workspace.beginCanvasTransition();
  workspace.setScale(workspace.options.zoomOptions.startScale);

  const blocks = workspace.getTopBlocks(false);
  if (blocks.length === 0) {
    workspace.scrollCenter();
  } else {
    const bounds = workspace.getBlocksBoundingBox();
    const metrics = workspace.getMetrics();
    const flyoutWidth = workspace.getFlyout()?.getWidth() ?? 0;
    const centreX = ((bounds.left + bounds.right) / 2) * workspace.scale;
    const centreY = ((bounds.top + bounds.bottom) / 2) * workspace.scale;
    workspace.scroll(
      -(centreX - metrics.viewWidth / 2) + flyoutWidth / 2,
      -(centreY - metrics.viewHeight / 2),
    );
  }

  window.setTimeout(() => workspace.endCanvasTransition(), 500);
}

function HorizontalResizeHandle({
  width,
  onWidthChange,
  kind,
  direction,
  step,
  shiftStep,
}: {
  width: number;
  onWidthChange: (width: number) => void;
  kind: 'drawer' | 'palette';
  direction: -1 | 1;
  step: number;
  shiftStep: number;
}): JSX.Element {
  const resizingClass = `arduino-${kind}-resizing`;
  const dragRef = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);

  function stopResize(event: PointerEvent<HTMLDivElement>): void {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    document.documentElement.classList.remove(resizingClass);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    event.stopPropagation();
    const increment = event.shiftKey ? shiftStep : step;
    onWidthChange(width + (event.key === 'ArrowRight' ? direction : -direction) * increment);
  }

  return (
    <div
      className={`arduino-${kind}-resize-handle`}
      role="separator"
      aria-label={
        kind === 'drawer' ? 'Изменить ширину редактора кода' : 'Изменить ширину палитры блоков'
      }
      aria-orientation="vertical"
      aria-valuenow={Math.round(width)}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        dragRef.current = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startWidth: width,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
        document.documentElement.classList.add(resizingClass);
        event.preventDefault();
      }}
      onPointerMove={(event) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        onWidthChange(
          direction === -1
            ? drag.startWidth + drag.startX - event.clientX
            : drag.startWidth + event.clientX - drag.startX,
        );
      }}
      onPointerUp={stopResize}
      onPointerCancel={stopResize}
      onLostPointerCapture={() => {
        dragRef.current = null;
        document.documentElement.classList.remove(resizingClass);
      }}
    />
  );
}

function MobileCodeHandle({
  height,
  onHeightChange,
  onClose,
}: {
  height: number;
  onHeightChange: (value: number) => void;
  onClose: () => void;
}): JSX.Element {
  const [side, setSide] = useState(false);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(
      '(max-width:980px) and (orientation:landscape) and (max-height:550px)',
    );
    const update = () => setSide(media.matches);
    update();
    media.addEventListener?.('change', update);
    return () => media.removeEventListener?.('change', update);
  }, []);
  const drag = useRef<{ id: number; y: number; height: number; available: number } | null>(null);
  const stop = (event: PointerEvent<HTMLDivElement>) => {
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };
  return (
    <div className="arduino-mobile-panel-header">
      <div
        role="separator"
        tabIndex={0}
        aria-label={side ? 'Изменить ширину редактора кода' : 'Изменить высоту редактора кода'}
        aria-orientation={side ? 'vertical' : 'horizontal'}
        aria-valuemin={30}
        aria-valuemax={100}
        aria-valuenow={Math.round(height)}
        className="arduino-mobile-panel-grip"
        title="Потяните, чтобы изменить размер редактора"
        onDoubleClick={() => onHeightChange(50)}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          const available =
            event.currentTarget.closest('.workbench-main')?.getBoundingClientRect()[
              side ? 'width' : 'height'
            ] || 1;
          drag.current = {
            id: event.pointerId,
            y: side ? event.clientX : event.clientY,
            height,
            available,
          };
          event.currentTarget.setPointerCapture(event.pointerId);
          event.preventDefault();
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          if (start?.id !== event.pointerId) return;
          onHeightChange(
            Math.max(
              30,
              Math.min(
                100,
                start.height +
                  ((start.y - (side ? event.clientX : event.clientY)) / start.available) * 100,
              ),
            ),
          );
        }}
        onPointerUp={stop}
        onPointerCancel={stop}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
        onKeyDown={(event) => {
          const increase = side ? 'ArrowLeft' : 'ArrowUp';
          if (event.key !== increase && event.key !== (side ? 'ArrowRight' : 'ArrowDown')) return;
          event.preventDefault();
          event.stopPropagation();
          onHeightChange(Math.max(30, Math.min(100, height + (event.key === increase ? 10 : -10))));
        }}
      >
        <span aria-hidden="true" />
      </div>
      <button
        type="button"
        aria-label={height >= 95 ? 'Код на половину экрана' : 'Развернуть код'}
        aria-pressed={height >= 95}
        onClick={() => onHeightChange(height >= 95 ? 50 : 100)}
      >
        {height >= 95 ? '½' : '↕'}
      </button>
      <button type="button" aria-label="Закрыть панель кода" onClick={onClose}>
        ×
      </button>
    </div>
  );
}

const MODE_LABELS: Record<ArduinoCodeMode, string> = {
  blocks: 'Блоки',
  'blocks-text': 'Блоки с текстом',
  text: 'Текст',
};

function withSavedArduinoWorkspace<T>(
  json: string,
  read: (workspace: ScratchBlocks.Workspace) => T,
): T {
  registerArduinoBlocks();
  const workspace = new ScratchBlocks.Workspace();
  try {
    loadSavedArduinoWorkspace(json, workspace);
    applyArduinoBlockDefaults(workspace);
    return read(workspace);
  } finally {
    workspace.dispose();
  }
}

function loadSavedArduinoWorkspace(json: string, workspace: ScratchBlocks.Workspace): void {
  const state = JSON.parse(json);
  if (!state || typeof state !== 'object' || Array.isArray(state)) throw new Error();
  const migrated = migrateLegacyArduinoWorkspaceState(state);
  const { Events, utils } = ScratchBlocks;
  const group = Events.getGroup();
  const recordUndo = Events.getRecordUndo();
  try {
    ScratchBlocks.serialization.workspaces.load(migrated, workspace);
  } catch (error) {
    // Blockly's loader only restores these on success.
    Events.setGroup(group);
    Events.setRecordUndo(recordUndo);
    utils.dom.stopTextWidthCache();
    if (workspace instanceof ScratchBlocks.WorkspaceSvg) workspace.setResizesEnabled(true);
    throw error;
  }
}

function isArduino(component: SchematicComponent): boolean {
  return component.componentTypeId === 'arduino-uno' || component.variantId === 'arduino-uno';
}

function DownloadIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 3v12m0 0l-4-4m4 4l4-4M5 19h14" />
    </svg>
  );
}

function CheckIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="m4 12 5 5L20 6" />
    </svg>
  );
}

function CommandsIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 4h14v16H5zM8 8h8M8 12h8M8 16h5" />
    </svg>
  );
}

function AutocompleteIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 6h5M5 11h8M5 16h5M15 7l2 2 3-4M15 16h5M17.5 13.5v5" />
    </svg>
  );
}

function ChevronDown(): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="m4 6 4 4 4-4" />
    </svg>
  );
}

type ArduinoWorkspaceHandle = {
  readonly workspace: ScratchBlocks.Workspace | null;
  flushPendingPublication: () => void;
};

function resizeVisibleArduinoWorkspace(
  workspace: ScratchBlocks.WorkspaceSvg,
  host: HTMLElement,
): void {
  // A retained editor can be in a hidden tab. Resizing it to zero clamps the
  // native scroll position and loses the learner's view on the next reveal.
  if (host.clientWidth > 0 && host.clientHeight > 0) ScratchBlocks.svgResize(workspace);
}

export function ScratchWorkspace({
  initialWorkspace,
  initialize = false,
  inputPins,
  programWorkspaceRef,
  category,
  flyoutWidth,
  paletteScale,
  onChange,
  onError,
}: {
  initialWorkspace: string;
  initialize?: boolean;
  inputPins: readonly string[];
  programWorkspaceRef: MutableRefObject<ArduinoWorkspaceHandle | null>;
  category: ArduinoBlockCategory;
  flyoutWidth: number;
  paletteScale: number;
  onChange: (workspaceJson: string, source: string) => void;
  onError?: (message: string) => void;
}): JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null);
  const workspaceRef = useRef<ScratchBlocks.WorkspaceSvg | null>(null);
  const changeRef = useRef(onChange);
  const flyoutWidthRef = useRef(flyoutWidth);
  const paletteScaleRef = useRef(paletteScale);
  const categoryRef = useRef(category);
  const inputPinsRef = useRef(inputPins);
  const refreshToolboxRef = useRef<(() => void) | null>(null);
  const variablePromptCallbackRef = useRef<ArduinoVariablePromptCallback | null>(null);
  const [blockContextMenu, setBlockContextMenu] = useState<ArduinoBlockContextMenu | null>(null);
  const [variablePrompt, setVariablePrompt] = useState<ArduinoVariablePrompt | null>(null);
  changeRef.current = onChange;
  flyoutWidthRef.current = flyoutWidth;
  paletteScaleRef.current = paletteScale;
  categoryRef.current = category;
  inputPinsRef.current = inputPins;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    registerArduinoBlocks();
    const workspace = ScratchBlocks.inject(host, {
      // Scratch creates image hrefs synchronously inside inject. Vite preserves
      // the four pinned vendor filenames together; configure their local base
      // before creation, rather than relying on the later DOM refresh.
      media: new URL('.', new URL(scratchZoomInUrl, document.baseURI)).href,
      toolbox: toolboxForCategory(category, [], paletteScale),
      scratchTheme: ScratchBlocks.ScratchBlocksTheme.CLASSIC,
      theme: ARDUINO_SCRATCH_THEME,
      trashcan: true,
      sounds: false,
      plugins: ARDUINO_WORKSPACE_PLUGINS,
      scrollbars: true,
      zoom: {
        controls: true,
        wheel: true,
        startScale: host.clientWidth <= 600 ? 0.72 : 0.86,
        maxScale: 1.5,
        minScale: 0.45,
        scaleSpeed: 1.1,
      },
      move: { scrollbars: true, drag: true, wheel: true },
    });
    configureArduinoConnections(workspace);
    const flyout = workspace.getFlyout() as
      | (ScratchBlocks.VerticalFlyout & {
          getWidth: () => number;
          getFlyoutScale: () => number;
          reflow: () => void;
        })
      | null;
    if (flyout) {
      Object.defineProperty(flyout, 'getWidth', {
        configurable: true,
        value: () => flyoutWidthRef.current,
      });
      Object.defineProperty(flyout, 'getFlyoutScale', {
        configurable: true,
        value: () => paletteScaleRef.current,
      });
      flyout.getWorkspace().setScale(paletteScaleRef.current);
      flyout.reflow();
    }
    configureArduinoPaletteScroll(workspace);
    workspaceRef.current = workspace;
    document.documentElement.classList.add('arduino-block-editor-active');

    const refreshToolbox = (): void => {
      const variables = arduinoVariableChoices(workspace);
      for (const variable of variables) {
        workspace.registerButtonCallback(arduinoRenameVariableCallback(variable.id), () => {
          const current = workspace.getVariableMap().getVariableById(variable.id);
          if (current) {
            ScratchBlocks.ScratchVariables.renameVariable(
              workspace,
              current as Parameters<typeof ScratchBlocks.ScratchVariables.renameVariable>[1],
            );
          }
        });
        workspace.registerButtonCallback(arduinoDeleteVariableCallback(variable.id), () => {
          const current = workspace.getVariableMap().getVariableById(variable.id);
          if (current) ScratchBlocks.Variables.deleteVariable(workspace, current);
        });
      }
      workspace.updateToolbox(
        toolboxForCategory(categoryRef.current, variables, paletteScaleRef.current),
      );
      workspace.getFlyout()?.reflow();
      resizeVisibleArduinoWorkspace(workspace, host);
    };
    refreshToolboxRef.current = refreshToolbox;

    ScratchBlocks.ScratchVariables.setPromptHandler((message, defaultValue, callback, title) => {
      variablePromptCallbackRef.current = callback;
      setVariablePrompt({
        title: title || 'Переменная',
        message,
        value: defaultValue,
        submitLabel: defaultValue.trim() ? 'Сохранить' : 'Создать',
      });
    });
    workspace.registerButtonCallback(ARDUINO_CREATE_VARIABLE_CALLBACK, (button) => {
      window.requestAnimationFrame(() => {
        window.setTimeout(() => {
          ScratchBlocks.ScratchVariables.createVariable(
            button.getTargetWorkspace(),
            undefined,
            ScratchBlocks.SCALAR_VARIABLE_TYPE,
          );
        }, 0);
      });
    });

    let usableWorkspace = true;
    // Blockly queues load events, so attaching the listener later is insufficient.
    ScratchBlocks.Events.disable();
    try {
      if (initialize) {
        createDefaultArduinoBlocks(workspace);
      } else if (initialWorkspace) {
        loadSavedArduinoWorkspace(initialWorkspace, workspace);
      }
      applyArduinoBlockDefaults(workspace);
      refreshToolbox();
      // Loaded coordinates are saved user data.
      if (initialize) keepWorkspaceClearOfFlyout(workspace, flyoutWidthRef.current);
    } catch {
      usableWorkspace = false;
      workspace.clear();
      onError?.('Блоки повреждены. Код сохранён.');
    } finally {
      ScratchBlocks.Events.enable();
    }

    const handleZoomReset = (event: Event): void => {
      if (!(event.target instanceof Element) || !event.target.closest('.blocklyZoomReset')) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      centerArduinoProgram(workspace);
    };
    host.addEventListener('pointerdown', handleZoomReset, true);

    const openBlockContextMenu = (event: globalThis.PointerEvent | MouseEvent): boolean => {
      const target = event.target instanceof Element ? event.target : null;
      const blockElement = target?.closest<SVGGElement>('.blocklyDraggable[data-id]');
      if (!blockElement || blockElement.closest('.blocklyFlyout')) return false;
      const blockId = blockElement.dataset['id'];
      const block = blockId ? workspace.getBlockById(blockId) : null;
      if (!block || block.isInFlyout || !block.isDeletable()) return false;
      workspace.cancelCurrentGesture();
      ScratchBlocks.hideChaff();
      setBlockContextMenu({
        blockId: block.id,
        x: Math.max(8, Math.min(window.innerWidth - 230, event.clientX)),
        y: Math.max(8, Math.min(window.innerHeight - 116, event.clientY)),
        blockCount: blockStackCount(block),
      });
      return true;
    };

    const handleRightPointerDown = (event: globalThis.PointerEvent): void => {
      if (event.button !== 2 || !openBlockContextMenu(event)) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
    };
    const handleContextMenu = (event: MouseEvent): void => {
      if (!openBlockContextMenu(event)) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
    };
    const closeFloatingUi = (event: globalThis.PointerEvent): void => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('.arduino-block-context-menu, .arduino-variable-dialog')) return;
      setBlockContextMenu(null);
    };
    const closeWithEscape = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      setBlockContextMenu(null);
      if (variablePromptCallbackRef.current) {
        variablePromptCallbackRef.current('', []);
        variablePromptCallbackRef.current = null;
        setVariablePrompt(null);
      }
    };
    host.addEventListener('pointerdown', handleRightPointerDown, true);
    host.addEventListener('contextmenu', handleContextMenu, true);
    window.addEventListener('pointerdown', closeFloatingUi, true);
    window.addEventListener('keydown', closeWithEscape, true);

    const assetFrame = window.requestAnimationFrame(() => {
      applyScratchMediaAssets(host);
      resizeVisibleArduinoWorkspace(workspace, host);
    });

    const originalBlockOpacity = new Map<SVGElement, string>();
    const draggedBlocks = new Set<string>();
    const updateBlockActivity = (): void => {
      const { active } = activeArduinoGraph(workspace);
      for (const block of workspace.getAllBlocks(false)) {
        const svg = block.getSvgRoot();
        if (!svg) continue;
        if (!originalBlockOpacity.has(svg)) originalBlockOpacity.set(svg, svg.style.opacity);
        const parent = block.getParent();
        const inactiveRoot = !active.has(block) && (!parent || active.has(parent));
        svg.style.opacity =
          inactiveRoot && !draggedBlocks.has(block.id) ? '0.45' : originalBlockOpacity.get(svg)!;
      }
    };
    const serialize = (): string =>
      JSON.stringify(ScratchBlocks.serialization.workspaces.save(workspace));
    // Compare the live serialization, which may normalize the original saved bytes.
    // The host can flush an edit before Blockly dispatches its queued change event.
    let lastWorkspace = initialize ? '' : serialize();
    const publish = (): void => {
      updateBlockActivity();
      const nextWorkspace = serialize();
      if (nextWorkspace === lastWorkspace) return;
      const source = generateArduinoCode(workspace, inputPinsRef.current);
      usableWorkspace = true;
      lastWorkspace = nextWorkspace;
      changeRef.current(nextWorkspace, source);
    };
    programWorkspaceRef.current = {
      get workspace() {
        return usableWorkspace ? workspace : null;
      },
      flushPendingPublication: publish,
    };
    if (initialize && usableWorkspace) publish();
    else updateBlockActivity();
    const listener = (event: ScratchBlocks.Events.Abstract): void => {
      if (event.type === ScratchBlocks.Events.BLOCK_DRAG) {
        const drag = event as ScratchBlocks.Events.BlockDrag;
        draggedBlocks.clear();
        if (drag.isStart) {
          for (const block of drag.blocks ?? []) draggedBlocks.add(block.id);
          if (drag.blockId) draggedBlocks.add(drag.blockId);
        }
        updateBlockActivity();
        return;
      }
      if (event.isUiEvent || event.type === ScratchBlocks.Events.FINISHED_LOADING) return;
      if (
        event.type === ScratchBlocks.Events.VAR_CREATE ||
        event.type === ScratchBlocks.Events.VAR_DELETE ||
        event.type === ScratchBlocks.Events.VAR_RENAME
      ) {
        window.requestAnimationFrame(refreshToolbox);
      }
      publish();
    };
    workspace.addChangeListener(listener);
    const resizeObserver = new ResizeObserver(() => resizeVisibleArduinoWorkspace(workspace, host));
    resizeObserver.observe(host);
    return () => {
      window.cancelAnimationFrame(assetFrame);
      resizeObserver.disconnect();
      host.removeEventListener('pointerdown', handleZoomReset, true);
      host.removeEventListener('pointerdown', handleRightPointerDown, true);
      host.removeEventListener('contextmenu', handleContextMenu, true);
      window.removeEventListener('pointerdown', closeFloatingUi, true);
      window.removeEventListener('keydown', closeWithEscape, true);
      workspace.removeChangeListener(listener);
      for (const [svg, opacity] of originalBlockOpacity) svg.style.opacity = opacity;
      workspace.dispose();
      workspaceRef.current = null;
      programWorkspaceRef.current = null;
      refreshToolboxRef.current = null;
      document.documentElement.classList.remove('arduino-block-editor-active');
      variablePromptCallbackRef.current = null;
    };
    // A board switch remounts this component by key. Loading a new serialised
    // workspace into a live one would otherwise become an editable undo step.
  }, []);

  useEffect(() => {
    refreshToolboxRef.current?.();
  }, [category]);

  useEffect(() => {
    const workspace = workspaceRef.current;
    const host = hostRef.current;
    if (!workspace || !host) return;
    workspace.getFlyout()?.reflow();
    resizeVisibleArduinoWorkspace(workspace, host);
  }, [flyoutWidth]);

  useEffect(() => {
    const workspace = workspaceRef.current;
    const flyout = workspace?.getFlyout();
    if (!workspace || !flyout) return;
    flyout.getWorkspace().setScale(paletteScale);
    refreshToolboxRef.current?.();
  }, [paletteScale]);

  function closeVariablePrompt(value: string): void {
    const callback = variablePromptCallbackRef.current;
    variablePromptCallbackRef.current = null;
    setVariablePrompt(null);
    callback?.(value.trim(), []);
  }

  function duplicateBlockStack(): void {
    const workspace = workspaceRef.current;
    const block = blockContextMenu && workspace?.getBlockById(blockContextMenu.blockId);
    setBlockContextMenu(null);
    if (!workspace || !block) return;
    workspace.cancelCurrentGesture();
    const data = block.toCopyData(true);
    if (!data) return;
    ScratchBlocks.Events.setGroup(true);
    try {
      ScratchBlocks.clipboard.paste(data, workspace);
    } finally {
      ScratchBlocks.Events.setGroup(false);
    }
  }

  function deleteBlockStack(): void {
    const workspace = workspaceRef.current;
    const block = blockContextMenu && workspace?.getBlockById(blockContextMenu.blockId);
    setBlockContextMenu(null);
    if (!workspace || !block) return;
    workspace.cancelCurrentGesture();
    ScratchBlocks.Events.setGroup(true);
    try {
      block.dispose(false, true);
    } finally {
      ScratchBlocks.Events.setGroup(false);
    }
  }

  return (
    <>
      <div className="arduino-scratch-host" ref={hostRef} data-testid="arduino-block-workspace" />
      {blockContextMenu
        ? createPortal(
            <div
              className="arduino-block-context-menu"
              role="menu"
              aria-label="Действия с блоками"
              style={{ left: blockContextMenu.x, top: blockContextMenu.y }}
            >
              <button type="button" role="menuitem" onClick={duplicateBlockStack}>
                {blockContextMenu.blockCount === 1
                  ? 'Копировать блок'
                  : `Копировать ${blockContextMenu.blockCount} блоков`}
              </button>
              <button type="button" role="menuitem" className="danger" onClick={deleteBlockStack}>
                {blockContextMenu.blockCount === 1
                  ? 'Удалить блок'
                  : `Удалить ${blockContextMenu.blockCount} блоков`}
              </button>
            </div>,
            document.body,
          )
        : null}
      {variablePrompt
        ? createPortal(
            <div className="arduino-variable-dialog-backdrop" role="presentation">
              <form
                className="arduino-variable-dialog"
                role="dialog"
                aria-modal="true"
                aria-labelledby="arduino-variable-dialog-title"
                onSubmit={(event) => {
                  event.preventDefault();
                  closeVariablePrompt(variablePrompt.value);
                }}
              >
                <strong id="arduino-variable-dialog-title">{variablePrompt.title}</strong>
                <label>
                  <span>{variablePrompt.message}</span>
                  <input
                    autoFocus
                    value={variablePrompt.value}
                    onChange={(event) =>
                      setVariablePrompt((current) =>
                        current ? { ...current, value: event.target.value } : current,
                      )
                    }
                  />
                </label>
                <div>
                  <button type="button" onClick={() => closeVariablePrompt('')}>
                    Отмена
                  </button>
                  <button type="submit" disabled={!variablePrompt.value.trim()}>
                    {variablePrompt.submitLabel}
                  </button>
                </div>
              </form>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

function highlightedLine(tokens: readonly ArduinoSourceToken[], lineIndex: number): ReactNode {
  return (
    <span className="arduino-code-line" key={lineIndex}>
      {tokens.map((token, index) =>
        token.kind === 'plain' ? (
          token.text
        ) : (
          <span className={`token-${token.kind}`} key={index}>
            {token.text}
          </span>
        ),
      )}
      {'\n'}
    </span>
  );
}

function ArduinoSourceEditor({
  source,
  readOnly,
  fontSize,
  completionEnabled,
  diagnosticsOpen,
  onChange,
  onCursorChange,
  onDiagnosticsOpenChange,
}: {
  source: string;
  readOnly: boolean;
  fontSize: number;
  completionEnabled: boolean;
  diagnosticsOpen: boolean;
  onChange: (source: string) => void;
  onCursorChange: (position: number) => void;
  onDiagnosticsOpenChange: (open: boolean) => void;
}): JSX.Element {
  const editorRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const highlightRef = useRef<HTMLPreElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const lines = source.split('\n');
  const highlightedLines = useMemo(() => tokenizeArduinoSource(source), [source]);
  const supportDiagnostics = useMemo(() => analyseArduinoSourceSupport(source), [source]);
  const unsupportedCount = supportDiagnostics.filter(
    (diagnostic) => diagnostic.status === 'unsupported',
  ).length;
  const limitedCount = supportDiagnostics.length - unsupportedCount;
  const previousUnsupportedCountRef = useRef(unsupportedCount);
  const [cursor, setCursor] = useState(0);
  const [scroll, setScroll] = useState({ left: 0, top: 0 });
  const [completionIndex, setCompletionIndex] = useState(0);
  const [completionDismissed, setCompletionDismissed] = useState(false);
  const [snippetDropTarget, setSnippetDropTarget] = useState<ArduinoSnippetDropTarget | null>(null);

  useEffect(() => {
    const previousCount = previousUnsupportedCountRef.current;
    previousUnsupportedCountRef.current = unsupportedCount;
    if (unsupportedCount > previousCount) onDiagnosticsOpenChange(true);
  }, [onDiagnosticsOpenChange, unsupportedCount]);
  const completion = useMemo(
    () =>
      readOnly || !completionEnabled || completionDismissed
        ? null
        : arduinoCompletionsAt(source, cursor),
    [completionDismissed, completionEnabled, cursor, readOnly, source],
  );
  const beforeCursor = source.slice(0, cursor);
  const cursorLine = beforeCursor.split('\n').length - 1;
  const cursorColumn = beforeCursor.length - (beforeCursor.lastIndexOf('\n') + 1);
  const editorWidth = editorRef.current?.clientWidth ?? 600;
  const editorHeight = editorRef.current?.clientHeight ?? 400;
  const suggestionWidth = Math.min(680, Math.max(280, editorWidth - 64));
  const suggestionPosition = {
    left: Math.max(
      52,
      Math.min(
        editorWidth - suggestionWidth - 8,
        56 + cursorColumn * fontSize * 0.61 - scroll.left,
      ),
    ),
    top: Math.max(
      8,
      Math.min(editorHeight - 275, 10 + (cursorLine + 1) * fontSize * 1.45 - scroll.top),
    ),
    width: suggestionWidth,
  };

  useEffect(() => setCompletionIndex(0), [completion?.from, completion?.items]);

  useEffect(() => setCompletionDismissed(false), [completionEnabled]);

  function updateCursor(position: number): void {
    setCursor(position);
    onCursorChange(position);
  }

  function syncScroll(target: HTMLTextAreaElement): void {
    if (highlightRef.current) {
      highlightRef.current.scrollTop = target.scrollTop;
      highlightRef.current.scrollLeft = target.scrollLeft;
    }
    if (gutterRef.current) gutterRef.current.scrollTop = target.scrollTop;
    setScroll({ left: target.scrollLeft, top: target.scrollTop });
  }

  function applyCompletion(item: ArduinoCompletion, key: 'Enter' | 'Tab'): void {
    if (!completion) return;
    const insertion = insertArduinoCompletion(source, completion.from, cursor, item, key);
    setCompletionDismissed(true);
    onChange(insertion.source);
    updateCursor(insertion.cursor);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(insertion.cursor, insertion.cursor);
    });
  }

  function applySnippet(snippet: string, position: number): void {
    const insertion = insertArduinoSnippet(source, snippet, position);
    onChange(insertion.source);
    updateCursor(insertion.cursor);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(insertion.cursor, insertion.cursor);
    });
  }

  function acceptsArduinoSnippet(event: DragEvent<HTMLTextAreaElement>): boolean {
    return !readOnly && Array.from(event.dataTransfer.types).includes(ARDUINO_SNIPPET_MIME);
  }

  function dropTargetFor(event: DragEvent<HTMLTextAreaElement>): ArduinoSnippetDropTarget {
    const bounds = event.currentTarget.getBoundingClientRect();
    return arduinoSnippetDropTarget(
      source,
      event.clientY - bounds.top,
      event.currentTarget.scrollTop,
      fontSize,
    );
  }

  function revealDiagnostic(diagnostic: ArduinoSourceSupportDiagnostic): void {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.focus();
    textarea.setSelectionRange(diagnostic.start, diagnostic.start + diagnostic.length);
    updateCursor(diagnostic.start);
    const lineHeight = fontSize * 1.45;
    textarea.scrollTop = Math.max(0, (diagnostic.line - 2) * lineHeight);
    syncScroll(textarea);
  }

  function handleEditorKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (!completion) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      setCompletionDismissed(true);
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      setCompletionIndex(
        (current) => (current + direction + completion.items.length) % completion.items.length,
      );
      return;
    }
    if (event.key === 'Tab' || event.key === 'Enter') {
      event.preventDefault();
      applyCompletion(
        completion.items[
          Math.min(completionIndex, completion.items.length - 1)
        ] as ArduinoCompletion,
        event.key,
      );
      return;
    }
  }
  return (
    <div
      className={`arduino-source-editor${readOnly ? ' read-only' : ''}${diagnosticsOpen ? ' diagnostics-open' : ''}`}
      style={{ '--arduino-code-size': `${fontSize}px` } as React.CSSProperties}
      ref={editorRef}
    >
      <div className="arduino-code-gutter" ref={gutterRef} aria-hidden="true">
        {lines.map((_, index) => (
          <span key={index}>{index + 1}</span>
        ))}
      </div>
      <pre className="arduino-code-highlight" ref={highlightRef} aria-hidden="true">
        {highlightedLines.map(highlightedLine)}
      </pre>
      <textarea
        ref={textareaRef}
        value={source}
        readOnly={readOnly}
        spellCheck={false}
        aria-invalid={unsupportedCount > 0}
        aria-label={readOnly ? 'Сгенерированный код Arduino' : 'Код Arduino C++'}
        aria-describedby="arduino-source-editor-status arduino-source-diagnostics"
        onChange={(event) => {
          setCompletionDismissed(false);
          onChange(event.target.value);
          updateCursor(event.currentTarget.selectionStart);
        }}
        onClick={(event) => {
          setCompletionDismissed(false);
          updateCursor(event.currentTarget.selectionStart);
        }}
        onKeyDown={handleEditorKeyDown}
        onKeyUp={(event) => updateCursor(event.currentTarget.selectionStart)}
        onSelect={(event) => updateCursor(event.currentTarget.selectionStart)}
        onScroll={(event) => syncScroll(event.currentTarget)}
        onDragEnter={(event) => {
          if (!acceptsArduinoSnippet(event)) return;
          event.preventDefault();
          setSnippetDropTarget(dropTargetFor(event));
        }}
        onDragOver={(event) => {
          if (!acceptsArduinoSnippet(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
          setSnippetDropTarget(dropTargetFor(event));
        }}
        onDragLeave={() => setSnippetDropTarget(null)}
        onDrop={(event) => {
          if (!acceptsArduinoSnippet(event)) return;
          event.preventDefault();
          const target = dropTargetFor(event);
          setSnippetDropTarget(null);
          const snippet = event.dataTransfer.getData(ARDUINO_SNIPPET_MIME);
          if (snippet) applySnippet(snippet, target.position);
        }}
      />
      {snippetDropTarget ? (
        <div
          className="arduino-snippet-drop-line"
          style={{ top: `${snippetDropTarget.top}px` }}
          aria-hidden="true"
        >
          <span>
            {snippetDropTarget.lineIndex < lines.length
              ? `Вставить перед строкой ${snippetDropTarget.lineIndex + 1}`
              : `Добавить строку ${snippetDropTarget.lineIndex + 1}`}
          </span>
        </div>
      ) : null}
      {completion ? (
        <div
          className="arduino-code-suggestions"
          role="listbox"
          aria-label="Подсказки Arduino"
          style={suggestionPosition}
        >
          {completion.items.map((item, index) => (
            <button
              type="button"
              key={item.label}
              className={`${index === completionIndex ? 'active ' : ''}support-${item.support}`}
              role="option"
              aria-selected={index === completionIndex}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => applyCompletion(item, 'Tab')}
            >
              <code>{item.label}</code>
              <span className="arduino-code-suggestion-copy">
                <span>
                  {item.support === 'unsupported' ? '⚠ Пока не работает · ' : ''}
                  {item.detail}
                </span>
                <em>{item.example}</em>
              </span>
            </button>
          ))}
        </div>
      ) : null}
      <section
        className={`arduino-code-check${diagnosticsOpen ? ' open' : ''}${unsupportedCount > 0 ? ' has-blockers' : diagnosticsOpen && limitedCount > 0 ? ' has-limitations' : ''}`}
        id="arduino-source-diagnostics"
        aria-label="Проверка кода Arduino"
        aria-live="polite"
      >
        <button
          type="button"
          className="arduino-code-check-title"
          aria-expanded={diagnosticsOpen}
          aria-controls="arduino-code-check-body"
          onClick={() => onDiagnosticsOpenChange(!diagnosticsOpen)}
        >
          <span className="arduino-code-check-icon" aria-hidden="true">
            {unsupportedCount > 0 ? '!' : '✓'}
          </span>
          <strong>Проверка кода</strong>
          <span className={`arduino-code-check-count${unsupportedCount > 0 ? ' active' : ''}`}>
            {unsupportedCount > 0 ? <>Блокирующих: {unsupportedCount}</> : 'Можно запускать'}
          </span>
          <span className="arduino-code-check-count">Примечаний: {limitedCount}</span>
          <span className="arduino-code-check-summary" id="arduino-source-editor-status">
            {completion
              ? 'Enter — строка · Tab — вставить · Esc — закрыть'
              : unsupportedCount > 0
                ? 'Моделирование заблокировано'
                : null}
          </span>
          <ChevronDown />
        </button>
        {diagnosticsOpen ? (
          <div className="arduino-code-check-body" id="arduino-code-check-body">
            <p>
              {unsupportedCount > 0
                ? 'Исправьте указанные ошибки и неподдерживаемые команды перед запуском. Это проверка симулятора, не компиляция C++.'
                : limitedCount > 0
                  ? 'Примечания ниже не блокируют запуск. Нажмите на строку, чтобы перейти к команде.'
                  : 'Ошибок для симулятора не найдено. Это не компиляция Arduino C++.'}
            </p>
            <div className="arduino-code-check-messages">
              {supportDiagnostics.map((diagnostic) => (
                <button
                  type="button"
                  key={`${diagnostic.code}-${diagnostic.start}`}
                  className={diagnostic.status}
                  onClick={() => revealDiagnostic(diagnostic)}
                  title={`Перейти к строке ${diagnostic.line}`}
                >
                  <span>{diagnostic.status === 'unsupported' ? '!' : '◐'}</span>
                  <code>строка {diagnostic.line}</code>
                  <span>{diagnostic.message}</span>
                </button>
              ))}
              {supportDiagnostics.length === 0 ? <span>Сообщений нет.</span> : null}
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}

export interface ArduinoCodePanelHandle {
  /** Publish the live block graph synchronously before an enclosing host action. */
  flushPendingPublication: () => void;
  /** Reveal the first root after an embedding viewport change; never edits the graph. */
  revealProgramStart: () => void;
}

function ArduinoToolbarOverflow({
  active,
  children,
}: {
  active: boolean;
  children: ReactNode;
}): JSX.Element {
  // Standalone Electronics keeps its original direct toolbar DOM/CSS selectors.
  // Only Robotics with a trailing simulation controller needs a scrollable group.
  return active ? <div className="arduino-code-toolbar-scroll">{children}</div> : <>{children}</>;
}

export function ArduinoCodePanel({
  controller: c,
  open,
  drawerWidth,
  onDrawerWidthChange,
  mobileHeightPercent,
  onMobileHeightChange,
  onClose,
  programHandleRef,
  toolbarActions,
  toolbarAccessory,
  allowDownload = true,
}: {
  controller: ElectronicsWorkbenchController;
  open: boolean;
  drawerWidth: number;
  onDrawerWidthChange: (width: number) => void;
  mobileHeightPercent: number;
  onMobileHeightChange: (value: number) => void;
  onClose: () => void;
  programHandleRef?: Ref<ArduinoCodePanelHandle>;
  toolbarActions?: ReactNode;
  toolbarAccessory?: ReactNode;
  allowDownload?: boolean;
}): JSX.Element {
  const boards = useMemo(
    () => c.document?.components.filter(isArduino) ?? [],
    [c.document?.components],
  );
  const preferredBoard =
    c.selection?.kind === 'component'
      ? boards.find(
          (board) => c.selection?.kind === 'component' && c.selection.ids.includes(board.id),
        )
      : undefined;
  const [boardId, setBoardId] = useState(() => preferredBoard?.id ?? boards[0]?.id ?? '');
  const selectedBoard = boards.find((board) => board.id === boardId) ?? boards[0];
  const [preferredFlyoutWidth, setPreferredFlyoutWidth] = useState(initialArduinoFlyoutWidth);
  const flyoutWidth = clampArduinoFlyoutWidth(preferredFlyoutWidth, drawerWidth);
  const [paletteScale, setPaletteScale] = useState(initialArduinoPaletteScale);
  const effectivePaletteScale = responsiveFlyoutScale(flyoutWidth, paletteScale);
  const [program, setProgram] = useState<ArduinoProgramState>(() =>
    readArduinoProgramState(selectedBoard?.stateProperties),
  );
  const programRef = useRef(program);
  const initializeOnConvertRef = useRef<string | undefined>(undefined);
  const programWorkspaceRef = useRef<ArduinoWorkspaceHandle | null>(null);
  const hasSavedWorkspace =
    typeof selectedBoard?.stateProperties?.['arduinoWorkspace'] === 'string';
  useImperativeHandle(
    programHandleRef,
    () => ({
      flushPendingPublication: () => programWorkspaceRef.current?.flushPendingPublication(),
      revealProgramStart: () => {
        const workspace = programWorkspaceRef.current?.workspace as
          ScratchBlocks.WorkspaceSvg | undefined;
        if (!workspace?.rendered) return;
        const host = workspace.getInjectionDiv();
        if (host.clientWidth <= 0 || host.clientHeight <= 0) return;
        ScratchBlocks.svgResize(workspace);
        const first = workspace.getTopBlocks(true)[0];
        if (!first) return;
        const hostBounds = host.getBoundingClientRect();
        let clipLeft = hostBounds.left;
        let clipTop = hostBounds.top;
        for (let ancestor = host.parentElement; ancestor; ancestor = ancestor.parentElement) {
          const style = window.getComputedStyle(ancestor);
          const bounds = ancestor.getBoundingClientRect();
          if (style.overflowX !== 'visible') clipLeft = Math.max(clipLeft, bounds.left);
          if (style.overflowY !== 'visible') clipTop = Math.max(clipTop, bounds.top);
        }
        const leftInset = Math.max(0, clipLeft - hostBounds.left);
        const topInset = Math.max(0, clipTop - hostBounds.top);
        const flyoutWidth = workspace.getFlyout()?.getWidth() ?? 0;
        const position = first.getRelativeToSurfaceXY();
        workspace.scroll(
          Math.max(leftInset, flyoutWidth) + 16 - position.x * workspace.scale,
          topInset + 18 - position.y * workspace.scale,
        );
      },
    }),
    [],
  );
  const sourceCursorRef = useRef(program.source.length);
  const [category, setCategory] = useState<ArduinoBlockCategory>('output');
  const [fontSize, setFontSize] = useState(initialArduinoFontSize);
  const [autocompleteEnabled, setAutocompleteEnabled] = useState(initialArduinoAutocomplete);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(() =>
    arduinoSourceHasUnsupportedFeatures(program.source),
  );
  const [commandReferenceOpen, setCommandReferenceOpen] = useState(false);
  const [pendingMode, setPendingMode] = useState<ArduinoCodeMode | null>(null);
  const modeMenuRef = useRef<HTMLDetailsElement>(null);
  const inputSettingsButtonRef = useRef<HTMLButtonElement>(null);
  const [inputSettings, setInputSettings] = useState<{
    pins: readonly string[];
    inferred: ReadonlySet<string>;
    unresolved: boolean;
  } | null>(null);

  const activateBoard = useCallback((board: SchematicComponent): void => {
    const nextProgram = readArduinoProgramState(board.stateProperties);
    programRef.current = nextProgram;
    sourceCursorRef.current = nextProgram.source.length;
    setProgram(nextProgram);
    setBoardId(board.id);
    setPendingMode(null);
    setInputSettings(null);
    setDiagnosticsOpen(arduinoSourceHasUnsupportedFeatures(nextProgram.source));
  }, []);

  useEffect(() => {
    if (boards.length > 0 && !boards.some((board) => board.id === boardId)) {
      activateBoard(boards[0] as SchematicComponent);
    }
  }, [activateBoard, boardId, boards]);

  useEffect(() => {
    if (preferredBoard?.id && preferredBoard.id !== boardId) activateBoard(preferredBoard);
  }, [activateBoard, boardId, preferredBoard]);

  // External document changes (including Undo/Redo) restore the per-board
  // settings/source pair without reloading the live block workspace.
  useEffect(() => {
    if (!selectedBoard || selectedBoard.id !== boardId) return;
    const next = readArduinoProgramState(selectedBoard.stateProperties);
    if (JSON.stringify(next) === JSON.stringify(programRef.current)) return;
    programRef.current = next;
    setProgram(next);
  }, [boardId, selectedBoard]);

  useEffect(() => {
    localStorage.setItem(ARDUINO_FLYOUT_STORAGE_KEY, String(preferredFlyoutWidth));
  }, [preferredFlyoutWidth]);

  useEffect(() => {
    localStorage.setItem(ARDUINO_PALETTE_SCALE_STORAGE_KEY, String(paletteScale));
  }, [paletteScale]);

  useEffect(() => {
    localStorage.setItem(ARDUINO_FONT_SIZE_STORAGE_KEY, String(fontSize));
  }, [fontSize]);

  useEffect(() => {
    localStorage.setItem(ARDUINO_AUTOCOMPLETE_STORAGE_KEY, String(autocompleteEnabled));
  }, [autocompleteEnabled]);

  useEffect(() => {
    if (program.mode === 'blocks' && commandReferenceOpen) setCommandReferenceOpen(false);
  }, [commandReferenceOpen, program.mode]);

  function persist(next: ArduinoProgramState): void {
    if (!selectedBoard) return;
    // Input is already visible. Commit it before Save or navigation can read
    // the document, including genuine block edits.
    const properties: Readonly<Record<string, ProductionStateValue>> = {
      arduinoCodeMode: next.mode,
      ...(hasSavedWorkspace || next.workspaceJson ? { arduinoWorkspace: next.workspaceJson } : {}),
      arduinoSource: next.source,
      arduinoSerialOpen: next.serialOpen,
      arduinoBaudRate: next.baudRate,
      ...(next.inputPins.length > 0 || selectedBoard.stateProperties?.['arduinoInputPins']
        ? { arduinoInputPins: next.inputPins }
        : {}),
    };
    c.updateArduinoProgram(selectedBoard.id, properties);
  }

  function updateProgram(patch: Partial<ArduinoProgramState>): void {
    // A pending block edit is its own Undo step; commit it before the atomic
    // input-settings/source change, so Undo does not leave stale live blocks.
    if (patch.inputPins && programRef.current.mode !== 'text') {
      programWorkspaceRef.current?.flushPendingPublication();
    }
    let next = { ...programRef.current, ...patch };
    if (patch.inputPins && next.mode !== 'text') {
      const handle = programWorkspaceRef.current;
      const live = handle?.workspace;
      if (live) {
        next = {
          ...next,
          source: generateArduinoCode(live, next.inputPins),
        };
      } else if (!handle && next.workspaceJson) {
        next = {
          ...next,
          source: withSavedArduinoWorkspace(next.workspaceJson, (workspace) =>
            generateArduinoCode(workspace, next.inputPins),
          ),
        };
      }
    }
    programRef.current = next;
    setProgram(next);
    persist(next);
  }

  function closeInputSettings(): void {
    setInputSettings(null);
    modeMenuRef.current?.setAttribute('open', '');
    inputSettingsButtonRef.current?.focus();
  }

  function openInputSettings(): void {
    // Source-only C++ never consumes the block generator's input-pin settings.
    if (programRef.current.mode === 'text') return;
    const current = programRef.current;
    const handle = programWorkspaceRef.current;
    const live = handle?.workspace;
    const roles = live
      ? arduinoPinSetup(activeArduinoGraph(live).blocks)
      : !handle && current.mode !== 'text' && current.workspaceJson
        ? withSavedArduinoWorkspace(current.workspaceJson, (workspace) =>
            arduinoPinSetup(activeArduinoGraph(workspace).blocks),
          )
        : arduinoPinSetup([]);
    setInputSettings({
      pins: [...arduinoPinSetup([], current.inputPins).inputs],
      inferred: roles.inputs,
      unresolved: roles.unresolvedInputs.length > 0,
    });
    modeMenuRef.current?.removeAttribute('open');
  }

  function chooseMode(mode: ArduinoCodeMode): void {
    modeMenuRef.current?.removeAttribute('open');
    if (mode === program.mode) return;
    if (mode === 'text' && program.mode !== 'text') {
      setPendingMode(mode);
      return;
    }
    if (mode !== 'text' && program.mode === 'text') {
      setPendingMode(mode);
      return;
    }
    updateProgram({ mode });
  }

  function confirmModeChange(): void {
    if (!pendingMode) return;
    if (pendingMode !== 'text' && !hasSavedWorkspace) {
      initializeOnConvertRef.current = selectedBoard?.id;
    }
    updateProgram({ mode: pendingMode });
    setPendingMode(null);
  }

  function downloadSource(): void {
    if (!allowDownload) return;
    const url = URL.createObjectURL(new Blob([program.source], { type: 'text/x-c++src' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${selectedBoard?.name?.trim() || 'arduino-uno'}.ino`;
    link.click();
    URL.revokeObjectURL(url);
  }

  function checkProgram(): void {
    const diagnostics = analyseArduinoSourceSupport(program.source);
    const unsupported = diagnostics.filter((diagnostic) => diagnostic.status === 'unsupported');
    setDiagnosticsOpen(unsupported.length > 0);
    if (unsupported.length > 0) {
      c.setNotice(
        `Проверка Arduino: блокирующих ошибок — ${unsupported.length}. Исправьте их перед запуском.`,
      );
      return;
    }
    c.setNotice('Проверка Arduino: код можно запускать.');
  }

  function appendCommandSnippet(snippet: string): void {
    const insertion = insertArduinoSnippet(
      programRef.current.source,
      snippet,
      sourceCursorRef.current,
    );
    sourceCursorRef.current = insertion.cursor;
    updateProgram({ source: insertion.source });
  }

  if (!selectedBoard) {
    return (
      <section
        className={`arduino-code-panel empty ${open ? 'open' : 'closed'}`}
        aria-label="Редактор кода Arduino"
        aria-hidden={!open}
      >
        <HorizontalResizeHandle
          kind="drawer"
          direction={-1}
          step={16}
          shiftStep={48}
          width={drawerWidth}
          onWidthChange={onDrawerWidthChange}
        />
        <MobileCodeHandle
          height={mobileHeightPercent}
          onHeightChange={onMobileHeightChange}
          onClose={onClose}
        />
        <div className="arduino-code-empty-state">
          <strong>Добавьте Arduino Uno R3</strong>
          <p>После добавления платы здесь появятся Scratch-блоки, C++ и монитор порта.</p>
        </div>
      </section>
    );
  }

  return (
    <section
      className={`arduino-code-panel ${open ? 'open' : 'closed'}`}
      aria-label="Редактор кода Arduino"
      aria-hidden={!open}
      style={{ '--arduino-flyout-width': `${flyoutWidth}px` } as CSSProperties}
      onPointerDownCapture={(event) => {
        const menu = modeMenuRef.current;
        if (menu?.open && !menu.contains(event.target as Node)) {
          menu.removeAttribute('open');
        }
      }}
    >
      <HorizontalResizeHandle
        kind="drawer"
        direction={-1}
        step={16}
        shiftStep={48}
        width={drawerWidth}
        onWidthChange={onDrawerWidthChange}
      />
      <MobileCodeHandle
        height={mobileHeightPercent}
        onHeightChange={onMobileHeightChange}
        onClose={onClose}
      />
      <header className={`arduino-code-toolbar mode-${program.mode}`}>
        {/* Keep this popover outside the scrolling tools so its menu is not clipped. */}
        <details className="arduino-mode-menu" ref={modeMenuRef}>
          <summary>
            <span>{MODE_LABELS[program.mode]}</span>
            <ChevronDown />
          </summary>
          <div className="arduino-mode-popover">
            <strong>РЕЖИМ РЕДАКТИРОВАНИЯ</strong>
            {(['blocks', 'blocks-text', 'text'] as const).map((mode) => (
              <button
                type="button"
                key={mode}
                className={program.mode === mode ? 'active' : ''}
                onClick={() => chooseMode(mode)}
              >
                {MODE_LABELS[mode]}
              </button>
            ))}
            {program.mode !== 'text' ? (
              <button type="button" ref={inputSettingsButtonRef} onClick={openInputSettings}>
                Настройки блоков
              </button>
            ) : null}
          </div>
        </details>
        <ArduinoToolbarOverflow active={Boolean(toolbarActions)}>
          {program.mode !== 'blocks' ? (
            <button
              type="button"
              className="arduino-toolbar-button arduino-check-button"
              onClick={checkProgram}
              title="Проверить совместимость кода с симулятором (не компиляция)"
            >
              <CheckIcon />
              <span>Проверить код</span>
            </button>
          ) : null}
          {allowDownload ? (
            <button
              type="button"
              className="arduino-square-button arduino-download-button"
              onClick={downloadSource}
              title="Скачать .ino"
            >
              <DownloadIcon />
            </button>
          ) : null}
          {program.mode !== 'blocks' ? (
            <button
              type="button"
              className={`arduino-toolbar-button arduino-commands-button${commandReferenceOpen ? ' active' : ''}`}
              title="Справочник команд Arduino"
              aria-expanded={commandReferenceOpen}
              onClick={() => setCommandReferenceOpen((current) => !current)}
            >
              <CommandsIcon />
              <span>Команды</span>
            </button>
          ) : null}
          {program.mode === 'text' ? (
            <button
              type="button"
              className={`arduino-toolbar-button arduino-autocomplete-button${autocompleteEnabled ? ' active' : ''}`}
              title={autocompleteEnabled ? 'Отключить автодополнение' : 'Включить автодополнение'}
              aria-label={
                autocompleteEnabled ? 'Отключить автодополнение' : 'Включить автодополнение'
              }
              aria-pressed={autocompleteEnabled}
              onClick={() => setAutocompleteEnabled((current) => !current)}
            >
              <AutocompleteIcon />
              <span>Авто</span>
            </button>
          ) : null}
          {program.mode !== 'blocks' ? (
            <label className="arduino-font-size-select" title="Размер текста">
              <span aria-hidden="true">Aa</span>
              <select
                value={fontSize}
                onChange={(event) => setFontSize(Number(event.target.value))}
                aria-label="Размер текста Arduino"
              >
                {ARDUINO_FONT_SIZES.map((size) => (
                  <option key={size} value={size}>
                    {size} px
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <span className="arduino-code-toolbar-spacer" />
          <select
            className="arduino-board-select"
            data-single={boards.length === 1}
            value={selectedBoard.id}
            aria-label="Программируемая плата"
            title={`Активная плата: ${selectedBoard.name?.trim() || 'Arduino Uno R3'}`}
            onChange={(event) => {
              const nextBoard = boards.find((board) => board.id === event.target.value);
              if (!nextBoard) return;
              activateBoard(nextBoard);
              c.selectComponent(nextBoard.id, false);
            }}
          >
            {boards.map((board, index) => (
              <option key={board.id} value={board.id}>
                {index + 1} ({board.name?.trim() || 'Arduino Uno R3'})
              </option>
            ))}
          </select>
        </ArduinoToolbarOverflow>
        {toolbarAccessory ? (
          <div className="arduino-code-toolbar-accessory">{toolbarAccessory}</div>
        ) : null}
        {toolbarActions ? (
          <div className="arduino-code-toolbar-actions">{toolbarActions}</div>
        ) : null}
      </header>
      <div
        className={`arduino-code-body mode-${program.mode}${program.mode !== 'blocks' && commandReferenceOpen ? ' commands-open' : ''}`}
      >
        <ArduinoCommandReference
          open={commandReferenceOpen && program.mode !== 'blocks'}
          canInsert={program.mode === 'text'}
          onClose={() => setCommandReferenceOpen(false)}
          onInsert={appendCommandSnippet}
        />
        {program.mode !== 'text' ? (
          <div className="arduino-block-editor">
            <HorizontalResizeHandle
              kind="palette"
              direction={1}
              step={12}
              shiftStep={40}
              width={flyoutWidth}
              onWidthChange={(width) =>
                setPreferredFlyoutWidth(
                  Math.min(ARDUINO_FLYOUT_MAX_WIDTH, Math.max(ARDUINO_FLYOUT_MIN_WIDTH, width)),
                )
              }
            />
            <ScratchWorkspace
              key={selectedBoard.id}
              initialWorkspace={program.workspaceJson}
              initialize={
                initializeOnConvertRef.current === selectedBoard.id ||
                !['arduinoSource', 'arduinoWorkspace', 'arduinoCodeMode'].some(
                  (key) => key in (selectedBoard.stateProperties ?? {}),
                )
              }
              inputPins={program.inputPins}
              programWorkspaceRef={programWorkspaceRef}
              category={category}
              flyoutWidth={flyoutWidth}
              paletteScale={effectivePaletteScale}
              onChange={(workspaceJson, source) => {
                initializeOnConvertRef.current = undefined;
                updateProgram({ workspaceJson, source });
              }}
              onError={c.setNotice}
            />
            <div className="arduino-block-categories" role="tablist" aria-label="Категории блоков">
              {CATEGORY_ITEMS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={category === item.id}
                  className={category === item.id ? 'active' : ''}
                  onClick={() => setCategory(item.id)}
                >
                  <span style={{ background: item.colour }} />
                  {item.label}
                </button>
              ))}
            </div>
            <div
              className="arduino-palette-scale"
              role="group"
              aria-label="Размер блоков в палитре"
            >
              <button
                type="button"
                aria-label="Уменьшить блоки в палитре"
                disabled={paletteScale <= ARDUINO_PALETTE_SCALE_MIN}
                onClick={() =>
                  setPaletteScale((scale) =>
                    Math.max(ARDUINO_PALETTE_SCALE_MIN, scale - ARDUINO_PALETTE_SCALE_STEP),
                  )
                }
              >
                −
              </button>
              <output aria-label="Текущий размер блоков">{Math.round(paletteScale * 100)}%</output>
              <button
                type="button"
                aria-label="Увеличить блоки в палитре"
                disabled={paletteScale >= ARDUINO_PALETTE_SCALE_MAX}
                onClick={() =>
                  setPaletteScale((scale) =>
                    Math.min(ARDUINO_PALETTE_SCALE_MAX, scale + ARDUINO_PALETTE_SCALE_STEP),
                  )
                }
              >
                +
              </button>
            </div>
          </div>
        ) : null}
        {program.mode !== 'blocks' ? (
          <ArduinoSourceEditor
            key={selectedBoard.id}
            source={program.source}
            readOnly={program.mode === 'blocks-text'}
            fontSize={fontSize}
            completionEnabled={autocompleteEnabled}
            diagnosticsOpen={diagnosticsOpen}
            onChange={(source) => updateProgram({ source })}
            onCursorChange={(position) => {
              sourceCursorRef.current = position;
            }}
            onDiagnosticsOpenChange={setDiagnosticsOpen}
          />
        ) : null}
      </div>
      <ArduinoSerialMonitor
        open={program.serialOpen}
        running={c.simulationRunning}
        boardId={selectedBoard.id}
        serial={c.arduinoSerialByBoard[selectedBoard.id]}
        onOpenChange={(serialOpen) => updateProgram({ serialOpen })}
        onSend={c.sendArduinoSerialRx}
      />
      {inputSettings && program.mode !== 'text' ? (
        <div className="arduino-confirm-backdrop" role="presentation">
          <section
            className="arduino-confirm-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Настройки блоков — входные порты"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                closeInputSettings();
              }
              if (event.key !== 'Tab') return;
              const controls = [
                ...event.currentTarget.querySelectorAll<HTMLElement>(
                  'button, input:not(:disabled)',
                ),
              ];
              const first = controls[0],
                last = controls[controls.length - 1];
              if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last?.focus();
              } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first?.focus();
              }
            }}
          >
            <header>
              <strong>Настройки блоков — входные порты</strong>
              <button
                type="button"
                autoFocus
                aria-label="Закрыть настройки блоков"
                onClick={closeInputSettings}
              >
                ×
              </button>
            </header>
            <p>
              Эта настройка влияет только на pinMode() в C++, созданном из блоков. Автоматически
              определённые входы отмечены и недоступны для изменения. Остальные GPIO генератор
              настраивает как OUTPUT. Ручной C++ не изменяется.
            </p>
            {inputSettings.unresolved ? (
              <p>
                Номер входного порта задан выражением или переменной. Его нельзя определить заранее:
                отметьте все возможные входы вручную.
              </p>
            ) : null}
            <fieldset className="arduino-input-pins">
              <legend>Входные порты</legend>
              {ARDUINO_DIGITAL_PIN_OPTIONS.map(([, pin]) => {
                const inferred = inputSettings.inferred.has(pin!);
                return (
                  <label
                    key={pin}
                    style={{ flexWrap: 'wrap' }}
                    title={
                      inferred
                        ? 'Вход определяется блоками или Serial'
                        : 'Дополнительный входной порт'
                    }
                  >
                    <input
                      type="checkbox"
                      style={{ width: 'auto', flex: '0 0 auto' }}
                      aria-label={`Входной порт ${pin}`}
                      checked={inferred || inputSettings.pins.includes(pin!)}
                      disabled={inferred}
                      onChange={(event) =>
                        setInputSettings({
                          ...inputSettings,
                          pins: event.target.checked
                            ? [...inputSettings.pins, pin!]
                            : inputSettings.pins.filter((p) => p !== pin),
                        })
                      }
                    />
                    <span>{pin}</span>
                    {inferred ? <span> (авто)</span> : null}
                  </label>
                );
              })}
            </fieldset>
            <footer>
              <button
                type="button"
                className="primary"
                onClick={() => {
                  updateProgram({ inputPins: inputSettings.pins });
                  closeInputSettings();
                }}
              >
                Применить
              </button>
              <button type="button" onClick={closeInputSettings}>
                Отмена
              </button>
            </footer>
          </section>
        </div>
      ) : null}
      {pendingMode ? (
        <div className="arduino-confirm-backdrop" role="presentation">
          <section
            className="arduino-confirm-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Продолжить?"
          >
            <header>
              <strong>Продолжить?</strong>
              <button type="button" onClick={() => setPendingMode(null)} aria-label="Закрыть">
                ×
              </button>
            </header>
            <p>
              {pendingMode === 'text'
                ? 'Закрыть редактор блоков? Все блоки останутся сохранены, а код станет доступен для ручного редактирования.'
                : hasSavedWorkspace
                  ? 'Вернуться к редактору блоков? Текущий текстовый код сохранится до изменения блоков.'
                  : 'Перейти к редактору блоков? Сохранённых блоков нет. Текущий текстовый код будет заменён стартовым примером. Текст не преобразуется в блоки.'}
            </p>
            <footer>
              <button type="button" className="primary" onClick={confirmModeChange}>
                Продолжить
              </button>
              <button type="button" onClick={() => setPendingMode(null)}>
                Отмена
              </button>
            </footer>
          </section>
        </div>
      ) : null}
    </section>
  );
}
