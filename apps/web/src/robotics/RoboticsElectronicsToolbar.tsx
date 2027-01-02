import { useCallback, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import { WorkbenchEditingTools } from '../electronics/WorkbenchHeader';
import { WorkbenchTooltip } from '../electronics/WorkbenchTooltip';
import { CodeIcon, FitIcon, MoreIcon, ViewIcon } from '../electronics/workbench-icons';
import { viewportViewBox } from '../electronics/workbench-geometry';
import { STAGE_HEIGHT, STAGE_WIDTH } from '../electronics/workbench-model';
import { sceneViewport } from '../electronics/scene-viewport';
import type { ElectronicsWorkbenchController } from '../electronics/use-electronics-workbench';
import { useAnchoredMenu } from './studio-code-ui';

type CircuitViewport = ElectronicsWorkbenchController['viewport'];

function sameView(a: CircuitViewport | undefined, b: CircuitViewport) {
  return a?.x === b.x && a.y === b.y && a.zoom === b.zoom;
}

/** The SVG uses xMidYMid slice. A change to either sidebar changes the visible
 * area even when the editor host and the browser window stay the same size. */
export function useRobotCircuitFit(
  controller: MutableRefObject<ElectronicsWorkbenchController>,
  fittedRevision: MutableRefObject<string | null>,
  revision: string | null,
  readOnly: boolean,
): ElectronicsWorkbenchController {
  const fitted = useRef<CircuitViewport>();
  const viewport = controller.current.viewport;
  const ready = !!controller.current.document;
  const [preview, setPreview] = useState<CircuitViewport>();
  const fitPreview = useCallback(() => {
    const canvas = controller.current.stageRef?.current;
    if (!canvas?.clientWidth || !canvas.clientHeight) return;
    const fittedPreview = sceneViewport(controller.current.document, canvas, 1);
    setPreview((last) => (sameView(last, fittedPreview) ? last : fittedPreview));
  }, [controller]);
  // The same mounted SVG also renders the read-only miniatures. Never call
  // the editor's fit command there: it persists the view across tab changes.
  const previewDocument = readOnly ? controller.current.document : null;
  useLayoutEffect(() => {
    const canvas = controller.current.stageRef?.current;
    if (!previewDocument || !canvas) return;
    fitPreview();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fitPreview);
    observer?.observe(canvas);
    return () => observer?.disconnect();
  }, [controller, fitPreview, previewDocument]);
  useLayoutEffect(() => {
    // Both the native canvas and the toolbar offer Fit. Either command
    // restores automatic framing after manual zoom and a sidebar resize.
    const canvas = controller.current.stageRef?.current;
    if (!revision || !canvas?.clientWidth || sameView(fitted.current, viewport)) return;
    if (sameView(sceneViewport(controller.current.document, canvas, 1), viewport))
      fitted.current = viewport;
  }, [viewport, controller, revision]);
  useLayoutEffect(() => {
    const canvas = controller.current.stageRef?.current;
    if (!revision || !ready || !canvas) return;
    let frame = 0;
    const fit = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const current = controller.current;
        if (!canvas.clientWidth || !canvas.clientHeight || canvas !== current.stageRef.current)
          return;
        // Keep deliberate user pans and zooms, including through a tab change.
        if (fittedRevision.current === revision && !sameView(fitted.current, current.viewport))
          return;
        fitted.current = sceneViewport(current.document, canvas, 1);
        fittedRevision.current = revision;
        if (!sameView(fitted.current, current.viewport)) current.fitSceneScaled(1);
      });
    };
    fit();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
    observer?.observe(canvas);
    return () => {
      observer?.disconnect();
      window.cancelAnimationFrame(frame);
    };
  }, [controller, fittedRevision, ready, revision]);
  if (!readOnly || !preview) return controller.current;
  return {
    ...controller.current,
    viewport: preview,
    viewBox: viewportViewBox(preview, STAGE_WIDTH, STAGE_HEIGHT),
    fitScene: fitPreview,
    fitSceneScaled: fitPreview,
  };
}

/** Host for native Electronics editing tools: no duplicate solver, editor or tool definitions. */
export function RoboticsElectronicsToolbar({
  controller,
  running,
  codeOpen,
  onToggleCode,
  onRestoreLayout,
}: {
  readonly controller: ElectronicsWorkbenchController;
  readonly running: boolean;
  readonly codeOpen: boolean;
  readonly onToggleCode: () => void;
  readonly onRestoreLayout?: (() => void) | undefined;
}): JSX.Element {
  const toolbarRef = useRef<HTMLDivElement>(null);
  const nativeToolsRef = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const tools = useAnchoredMenu<HTMLDivElement>(expanded, trigger, () => setExpanded(false));
  const locked = running || controller.busy;
  const menuDisabled = locked && !onRestoreLayout;
  useLayoutEffect(() => {
    if (nativeToolsRef.current) nativeToolsRef.current.inert = locked;
    if (!expanded) return;
    if (menuDisabled) return setExpanded(false);
    const desktop = window.matchMedia('(min-width: 761px)');
    const close = () => setExpanded(false);
    desktop.addEventListener('change', close);
    return () => desktop.removeEventListener('change', close);
  }, [locked, expanded, menuDisabled]);
  const editingTools = (
    <div
      className="robotics-electronics-native-tools"
      ref={nativeToolsRef}
      id="robotics-circuit-editing"
    >
      <WorkbenchEditingTools controller={controller} showNotes={false} />
    </div>
  );
  return (
    <div
      ref={toolbarRef}
      className="robotics-electronics-tools workbench-toolbar breadboard"
      role="toolbar"
      aria-label="Инструменты электроники"
    >
      <button
        type="button"
        className="workbench-tool"
        aria-label="Вписать"
        data-workbench-tooltip="Вписать электрическую схему в экран"
        onClick={() => controller.fitSceneScaled(1)}
      >
        <ViewIcon />
      </button>
      <button
        type="button"
        className={'workbench-tool robotics-electronics-code' + (codeOpen ? ' active' : '')}
        aria-label={codeOpen ? 'Закрыть код' : 'Открыть код'}
        data-workbench-tooltip={
          codeOpen ? 'Закрыть редактор Arduino' : 'Выдвинуть редактор кода Arduino'
        }
        aria-pressed={codeOpen}
        onClick={onToggleCode}
      >
        <CodeIcon />
      </button>
      <button
        ref={trigger}
        type="button"
        className="workbench-tool robotics-circuit-more"
        aria-label="Ещё инструменты схемы"
        aria-expanded={expanded}
        aria-controls="robotics-circuit-editing"
        disabled={menuDisabled}
        onClick={() => setExpanded(!expanded)}
      >
        <MoreIcon />
      </button>
      {expanded ? (
        <div className="robotics-circuit-more-menu" ref={tools}>
          {editingTools}
          {onRestoreLayout && (
            <button
              type="button"
              className="robotics-circuit-restore"
              onClick={() => {
                setExpanded(false);
                onRestoreLayout();
              }}
            >
              <FitIcon />
              Восстановить расположение панелей
            </button>
          )}
        </div>
      ) : (
        editingTools
      )}
      {onRestoreLayout && (
        <button
          type="button"
          className="workbench-tool robotics-circuit-restore-wide"
          aria-label="Восстановить расположение панелей"
          data-workbench-tooltip="Восстановить расположение панелей"
          onClick={onRestoreLayout}
        >
          <FitIcon />
        </button>
      )}
      <WorkbenchTooltip root={toolbarRef} />
    </div>
  );
}
