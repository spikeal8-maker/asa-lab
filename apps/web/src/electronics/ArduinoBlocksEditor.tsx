import { arduinoBlockSupport } from '@asa-lab/electronics/rendering';
import { createArduinoBlockHatch } from './arduino-block-appearance';
import { beginArduinoBlockCopy } from './arduino-block-copy';
import { activeArduinoGraph } from './arduino-pin-inputs';
import { ARDUINO_DIGITAL_PIN_OPTIONS } from './arduino-block-schema';
import { arduinoPinSetup } from './arduino-output-pins';
import {
  ARDUINO_SCRATCH_THEME,
  ARDUINO_WORKSPACE_PLUGINS,
  configureArduinoPaletteScroll,
  configureArduinoConnections,
} from './arduino-block-ui';
import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { createPortal } from 'react-dom';
import * as ScratchBlocks from 'scratch-blocks';
import scratchSpritesUrl from '../../node_modules/scratch-blocks/media/sprites.png?url';
import scratchZoomInUrl from '../../node_modules/scratch-blocks/media/zoom-in.svg?url';
import scratchZoomOutUrl from '../../node_modules/scratch-blocks/media/zoom-out.svg?url';
import scratchZoomResetUrl from '../../node_modules/scratch-blocks/media/zoom-reset.svg?url';
import {
  ARDUINO_CREATE_VARIABLE_CALLBACK,
  applyArduinoBlockDefaults,
  arduinoDeleteVariableCallback,
  arduinoRenameVariableCallback,
  createDefaultArduinoBlocks,
  generateArduinoCode,
  migrateLegacyArduinoWorkspaceState,
  registerArduinoBlocks,
  toolboxForCategory,
  type ArduinoBlockCategory,
  type ArduinoVariableChoice,
} from './arduino-blocks';

export { activeArduinoGraph, arduinoPinSetup, ARDUINO_DIGITAL_PIN_OPTIONS, generateArduinoCode };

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
  const initialScale = workspace.options.zoomOptions.startScale;
  const blocks = workspace.getTopBlocks(false);
  if (blocks.length === 0) {
    workspace.setScale(initialScale);
    workspace.scrollCenter();
  } else {
    const bounds = workspace.getBlocksBoundingBox();
    const flyoutWidth = workspace.getFlyout()?.getWidth() ?? 0;
    // The explicit centre control can show an entire long expression on a phone.
    // Automatic layout keeps the larger editing scale until the user asks.
    const available = workspace.getInjectionDiv().clientWidth - flyoutWidth - 28;
    const width = Math.max(1, bounds.right - bounds.left);
    workspace.setScale(available >= 180 ? Math.min(initialScale, available / width) : initialScale);
    const metrics = workspace.getMetrics();
    const centreX = ((bounds.left + bounds.right) / 2) * workspace.scale;
    const centreY = ((bounds.top + bounds.bottom) / 2) * workspace.scale;
    workspace.scroll(
      -(centreX - metrics.viewWidth / 2) + flyoutWidth / 2,
      Math.max(8 - bounds.top * workspace.scale, metrics.viewHeight / 2 - centreY),
    );
  }

  window.setTimeout(() => workspace.endCanvasTransition(), 500);
}

export function withSavedArduinoWorkspace<T>(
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

export type ArduinoWorkspaceHandle = {
  readonly workspace: ScratchBlocks.Workspace | null;
  flushPendingPublication: () => void;
  revealProgramStart: () => boolean;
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
  idleWhenEmpty = false,
  programWorkspaceRef,
  onLayoutReady,
  onPaletteDrag,
  category,
  flyoutWidth,
  paletteScale,
  onChange,
  onError,
}: {
  initialWorkspace: string;
  initialize?: boolean;
  inputPins: readonly string[];
  idleWhenEmpty?: boolean;
  programWorkspaceRef: MutableRefObject<ArduinoWorkspaceHandle | null>;
  onLayoutReady?: () => void;
  onPaletteDrag?: (() => void) | undefined;
  category: ArduinoBlockCategory;
  flyoutWidth: number;
  paletteScale: number;
  onChange: (workspaceJson: string, source: string) => void;
  onError?: (message: string) => void;
}): JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null);
  const workspaceRef = useRef<ScratchBlocks.WorkspaceSvg | null>(null);
  const changeRef = useRef(onChange);
  const paletteDragRef = useRef(onPaletteDrag);
  paletteDragRef.current = onPaletteDrag;
  const fromPalette = useRef(false);
  const [blockHint, setBlockHint] = useState('');
  const pendingCopy = useRef<{ cancel: () => void } | null>(null);
  const flyoutWidthRef = useRef(flyoutWidth);
  const paletteScaleRef = useRef(paletteScale);
  const categoryRef = useRef(category);
  const inputPinsRef = useRef(inputPins);
  const idleWhenEmptyRef = useRef(idleWhenEmpty);
  const refreshToolboxRef = useRef<(() => void) | null>(null);
  const appliedPalette = useRef({ category, flyoutWidth, paletteScale });
  const paletteDeferred = useRef(flyoutWidth === 0);
  const variablePromptCallbackRef = useRef<ArduinoVariablePromptCallback | null>(null);
  const [blockContextMenu, setBlockContextMenu] = useState<ArduinoBlockContextMenu | null>(null);
  const [variablePrompt, setVariablePrompt] = useState<ArduinoVariablePrompt | null>(null);
  changeRef.current = onChange;
  flyoutWidthRef.current = flyoutWidth;
  paletteScaleRef.current = paletteScale;
  categoryRef.current = category;
  inputPinsRef.current = inputPins;
  idleWhenEmptyRef.current = idleWhenEmpty;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    registerArduinoBlocks();
    const workspace = ScratchBlocks.inject(host, {
      // Scratch creates image hrefs synchronously inside inject. Vite preserves
      // the four pinned vendor filenames together; configure their local base
      // before creation, rather than relying on the later DOM refresh.
      media: new URL('.', new URL(scratchZoomInUrl, document.baseURI)).href,
      // Keep a real flyout so scroll and scale bindings survive the first open.
      // A collapsed palette doesn't need its own copy of every block yet.
      toolbox: flyoutWidth
        ? toolboxForCategory(category, [], paletteScale)
        : { kind: 'flyoutToolbox', contents: [] },
      scratchTheme: ScratchBlocks.ScratchBlocksTheme.CLASSIC,
      theme: ARDUINO_SCRATCH_THEME,
      trashcan: true,
      sounds: false,
      plugins: ARDUINO_WORKSPACE_PLUGINS,
      scrollbars: true,
      zoom: {
        controls: true,
        wheel: true,
        startScale: host.clientWidth <= 600 ? 0.84 : 0.92,
        maxScale: 1.5,
        minScale: 0.16,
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
      paletteDeferred.current = flyoutWidthRef.current === 0;
      if (paletteDeferred.current) return;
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

    let initialViewPending = true;
    const fitSavedProgram = () => {
      if ((!initialWorkspace && !initialize) || !workspace.rendered || !initialViewPending) return;
      if (host.clientWidth > 0 && host.clientHeight > 0) {
        // Saved block positions are user data. Fit the view, never move the blocks.
        const bounds = workspace.getBlocksBoundingBox();
        const width = host.clientWidth - flyoutWidthRef.current - 56;
        const height = host.clientHeight - 24;
        if (width > 80 && height > 80 && bounds.right > bounds.left && bounds.bottom > bounds.top) {
          // Large programs remain pannable. Do not shrink labels to a thumbnail.
          const fit = Math.max(
            0.75,
            Math.min(
              workspace.options.zoomOptions.startScale,
              width / (bounds.right - bounds.left),
              height / (bounds.bottom - bounds.top),
            ),
          );
          workspace.setScale(fit);
          initialViewPending = false;
          workspace.scroll(flyoutWidthRef.current + 8 - bounds.left * fit, 8 - bounds.top * fit);
        }
      }
    };
    let layoutReady = false;
    const assetFrame = window.requestAnimationFrame(() => {
      applyScratchMediaAssets(host);
      resizeVisibleArduinoWorkspace(workspace, host);
      fitSavedProgram();
      layoutReady = true;
      onLayoutReady?.();
    });

    const draggedBlocks = new Set<string>();
    const canvas = workspace.rendered ? workspace.getCanvas() : null;
    const hatch = canvas && createArduinoBlockHatch(canvas);
    const programs = new Set<Element>();
    // Blockly brings a stack to the front even on a simple field click.
    // Keep an active drag on top, otherwise lift only the program roots.
    // Don't detach a focused field or mutate the serialized Blockly order.
    const restoreLayers = () => {
      if (!canvas || !programs.size || draggedBlocks.size || workspace.isDragging()) return;
      const ordered: Element[] = [];
      let covered = false;
      for (const layer of Array.from(canvas.children)) {
        if (programs.has(layer)) ordered.push(layer);
        else if (ordered.length && layer.classList.contains('arduino-block-inactive'))
          covered = true;
      }
      if (covered) canvas.append(...ordered);
    };
    const layers = canvas && new MutationObserver(restoreLayers);
    if (canvas) layers?.observe(canvas, { childList: true });
    const updateBlockActivity = (): void => {
      const { active } = activeArduinoGraph(workspace);
      programs.clear();
      for (const block of workspace.getAllBlocks(false)) {
        const svg = block.getSvgRoot();
        if (!svg) continue;
        const parent = block.getParent();
        if (!parent && active.has(block)) programs.add(svg);
        const inactive =
          !active.has(block) && !draggedBlocks.has(block.id) && !block.isInsertionMarker();
        svg.classList.toggle('arduino-block-inactive', inactive && (!parent || active.has(parent)));
        const striped = inactive && !block.isShadow();
        svg.classList.toggle('arduino-block-striped', striped);
        if (striped && hatch) {
          svg.style.setProperty('--arduino-block-hatch', hatch.paint(block.getColour()));
          svg.style.setProperty('--arduino-block-tint', block.getColour());
        } else {
          svg.style.removeProperty('--arduino-block-hatch');
          svg.style.removeProperty('--arduino-block-tint');
        }
      }
      restoreLayers();
    };
    const serialize = (): string =>
      JSON.stringify(ScratchBlocks.serialization.workspaces.save(workspace));
    // Compare the live serialization, which may normalize the original saved bytes.
    // The host can flush an edit before Blockly dispatches its queued change event.
    let lastWorkspace = initialize ? '' : serialize();
    const publish = (): void => {
      if (pendingCopy.current) return;
      updateBlockActivity();
      const nextWorkspace = serialize();
      if (nextWorkspace === lastWorkspace) return;
      const source = generateArduinoCode(workspace, inputPinsRef.current, idleWhenEmptyRef.current);
      usableWorkspace = true;
      lastWorkspace = nextWorkspace;
      changeRef.current(nextWorkspace, source);
    };
    programWorkspaceRef.current = {
      get workspace() {
        return usableWorkspace ? workspace : null;
      },
      flushPendingPublication: () => {
        pendingCopy.current?.cancel();
        publish();
      },
      revealProgramStart: () => {
        if (!layoutReady || !workspace.rendered) return false;
        const host = workspace.getInjectionDiv();
        if (host.clientWidth <= 0 || host.clientHeight <= 0) return false;
        ScratchBlocks.svgResize(workspace);
        const first = workspace.getTopBlocks(true)[0];
        if (!first) return true;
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
        // An immediate ResizeObserver delivery must not undo the host's
        // explicit positioning by auto-fitting the whole diagram again.
        initialViewPending = false;
        workspace.scroll(
          Math.max(leftInset, flyoutWidth) + 16 - position.x * workspace.scale,
          topInset + 18 - position.y * workspace.scale,
        );
        return true;
      },
    };
    if (initialize && usableWorkspace) publish();
    else updateBlockActivity();
    const listener = (event: ScratchBlocks.Events.Abstract): void => {
      if (event.type === ScratchBlocks.Events.BLOCK_DRAG) {
        const drag = event as ScratchBlocks.Events.BlockDrag;
        draggedBlocks.clear();
        if (drag.isStart) {
          if (fromPalette.current) paletteDragRef.current?.();
          fromPalette.current = false;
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
    const resizeObserver = new ResizeObserver(() => {
      resizeVisibleArduinoWorkspace(workspace, host);
      if (initialViewPending) fitSavedProgram();
      if (layoutReady) onLayoutReady?.();
    });
    resizeObserver.observe(host);
    return () => {
      layers?.disconnect();
      hatch?.dispose();
      window.cancelAnimationFrame(assetFrame);
      resizeObserver.disconnect();
      host.removeEventListener('pointerdown', handleZoomReset, true);
      host.removeEventListener('pointerdown', handleRightPointerDown, true);
      host.removeEventListener('contextmenu', handleContextMenu, true);
      window.removeEventListener('pointerdown', closeFloatingUi, true);
      window.removeEventListener('keydown', closeWithEscape, true);
      workspace.removeChangeListener(listener);
      pendingCopy.current?.cancel();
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

  // Injection already applies the initial width and scale and refreshes the
  // toolbox once after loading variables. Only react to subsequent changes.
  useEffect(() => {
    const workspace = workspaceRef.current;
    const host = hostRef.current;
    if (!workspace || !host) return;
    setBlockHint('');
    const previous = appliedPalette.current;
    appliedPalette.current = { category, flyoutWidth, paletteScale };
    if (previous.paletteScale !== paletteScale) {
      workspace.getFlyout()?.getWorkspace().setScale(paletteScale);
    }
    if (
      (paletteDeferred.current && flyoutWidth > 0) ||
      previous.category !== category ||
      previous.paletteScale !== paletteScale
    ) {
      refreshToolboxRef.current?.();
    } else if (previous.flyoutWidth !== flyoutWidth) {
      workspace.getFlyout()?.reflow();
      resizeVisibleArduinoWorkspace(workspace, host);
    }
  }, [category, flyoutWidth, paletteScale]);

  function closeVariablePrompt(value: string): void {
    const callback = variablePromptCallbackRef.current;
    variablePromptCallbackRef.current = null;
    setVariablePrompt(null);
    callback?.(value.trim(), []);
  }

  function blockCountLabel(count: number): string {
    if (count === 1) return 'блок';
    const forms = { one: 'блок', few: 'блока', many: 'блоков' };
    const form = new Intl.PluralRules('ru').select(count);
    return `${count} ${form === 'one' || form === 'few' ? forms[form] : forms.many}`;
  }

  function duplicateBlockStack(pointer: { clientX: number; clientY: number }): void {
    const workspace = workspaceRef.current;
    const block = blockContextMenu && workspace?.getBlockById(blockContextMenu.blockId);
    setBlockContextMenu(null);
    if (!workspace || !block) return;
    workspace.cancelCurrentGesture();
    programWorkspaceRef.current?.flushPendingPublication();
    const placement = { cancel: (): void => undefined };
    pendingCopy.current = placement;
    placement.cancel = beginArduinoBlockCopy(workspace, block, pointer, (placed) => {
      if (pendingCopy.current !== placement) return;
      pendingCopy.current = null;
      if (placed) programWorkspaceRef.current?.flushPendingPublication();
    });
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
      <div
        className="arduino-scratch-host"
        ref={hostRef}
        data-testid="arduino-block-workspace"
        onPointerDownCapture={(event) => {
          fromPalette.current =
            event.target instanceof Element &&
            Boolean(event.target.closest('.blocklyFlyout .blocklyDraggable'));
          setBlockHint('');
        }}
        onClickCapture={(event) => {
          if (!fromPalette.current || !(event.target instanceof Element)) return;
          const root = event.target.closest<SVGGElement>('.blocklyFlyout .blocklyBlock[data-id]');
          if (!root || event.target.closest('.blocklyEditableText,.blocklyDropdownField')) return;
          const block = workspaceRef.current
            ?.getFlyout()
            ?.getWorkspace()
            .getBlockById(root.dataset['id'] ?? '');
          if (!block) return;
          const command = block.getRootBlock();
          const tip = command.getTooltip();
          const support = arduinoBlockSupport(command.type);
          if (support.status === 'unsupported')
            setBlockHint(`${tip} В симуляторе пока не выполняется.`);
          else if (command.type === 'asa_analog_write') setBlockHint(support.summary);
          else if (typeof tip === 'string') setBlockHint(tip);
        }}
      />
      {blockHint && flyoutWidth > 0 ? (
        <button
          type="button"
          className="arduino-block-hint"
          onClick={() => setBlockHint('')}
          title="Закрыть подсказку"
        >
          {blockHint}
          <span aria-hidden="true">×</span>
        </button>
      ) : null}
      {blockContextMenu
        ? createPortal(
            <div
              className="arduino-block-context-menu"
              role="menu"
              aria-label="Действия с блоками"
              style={{ left: blockContextMenu.x, top: blockContextMenu.y }}
            >
              <button type="button" role="menuitem" onClick={duplicateBlockStack}>
                Копировать {blockCountLabel(blockContextMenu.blockCount)}
              </button>
              <button type="button" role="menuitem" className="danger" onClick={deleteBlockStack}>
                Удалить {blockCountLabel(blockContextMenu.blockCount)}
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
