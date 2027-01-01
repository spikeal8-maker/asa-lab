import { NativeOpticalProvider } from '../electronics/NativeOpticalComponentVisual';
import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import type { PublicUser } from '../api';
import { catalogEntry } from '../electronics/component-catalog';
import { WorkbenchHeader } from '../electronics/WorkbenchHeader';
import { ElectronicsDeparture } from '../electronics/ElectronicsDeparture';
import { WorkbenchStage } from '../electronics/WorkbenchStage';
import type { WorkbenchView } from '../electronics/workbench-model';
import { CloseIcon, CommentIcon, SaveIcon, ShareIcon } from '../electronics/workbench-icons';
import {
  useElectronicsWorkbench,
  type ElectronicsWorkbenchController,
} from '../electronics/use-electronics-workbench';
import '../electronics/workbench.css';
import '../electronics/workbench-mobile-properties.css';
import '../electronics/workbench-responsive.css';
import {
  registerProjectSnapshotSource,
  startProjectSnapshots,
  SNAPSHOT_WIDTH,
} from '../modules/project-snapshot';
import { rasteriseSvgStage } from '../modules/svg-snapshot';

const loadArduinoCodePanel = () =>
  import('../electronics/ArduinoCodePanel').then((module) => ({
    default: module.ArduinoCodePanel,
    warm: module.warmArduinoBlocks,
  }));
const WorkbenchSidebars = lazy(() =>
  import('../electronics/WorkbenchSidebars').then((module) => ({
    default: module.WorkbenchSidebars,
  })),
);
type CodePanel = Awaited<ReturnType<typeof loadArduinoCodePanel>>['default'];
const SchematicView = lazy(() =>
  import('../electronics/AlternateWorkbenchViews').then((module) => ({
    default: module.SchematicView,
  })),
);
const BomView = lazy(() =>
  import('../electronics/AlternateWorkbenchViews').then((module) => ({
    default: module.BomView,
  })),
);

const ARDUINO_DRAWER_STORAGE_KEY = 'asa-lab:electronics:arduino-drawer-width';
const ARDUINO_DRAWER_MIN_WIDTH = 480;
const ARDUINO_CIRCUIT_MIN_WIDTH = 420;

function clampArduinoDrawerWidth(width: number, viewportWidth = window.innerWidth): number {
  const maximum = Math.max(460, viewportWidth - ARDUINO_CIRCUIT_MIN_WIDTH);
  const minimum = Math.min(ARDUINO_DRAWER_MIN_WIDTH, maximum);
  return Math.round(Math.min(maximum, Math.max(minimum, width)));
}

function initialArduinoDrawerWidth(): number {
  let stored = 0;
  try {
    stored = Number(localStorage.getItem(ARDUINO_DRAWER_STORAGE_KEY));
  } catch {
    // Storage denial must not prevent opening the document or obtaining a copy.
  }
  const preferred =
    Number.isFinite(stored) && stored > 0 ? stored : Math.min(1040, innerWidth * 0.46);
  return clampArduinoDrawerWidth(preferred);
}

function NotesPanel({
  title,
  onClose,
  notes,
  onNotesChange,
}: {
  title: string;
  onClose: () => void;
  notes?: string;
  onNotesChange?: (value: string) => void;
}): JSX.Element {
  return (
    <aside className="workbench-utility-panel notes" aria-label={title}>
      <header>
        <span>
          <CommentIcon />
        </span>
        <strong>{title}</strong>
        <button type="button" onClick={onClose} aria-label="Закрыть">
          <CloseIcon />
        </button>
      </header>
      <textarea
        aria-label="Заметки проекта"
        placeholder="Добавьте заметку к проекту…"
        value={notes ?? ''}
        onChange={(event) => onNotesChange?.(event.target.value)}
      />
    </aside>
  );
}

function ShareDialog({
  controller: c,
  onClose,
}: {
  controller: ElectronicsWorkbenchController;
  onClose: () => void;
}): JSX.Element {
  const [copied, setCopied] = useState(false);
  async function copyLink(): Promise<void> {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return (
    <div className="workbench-modal-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className="workbench-share-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Отправить проект"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header>
          <ShareIcon />
          <strong>Отправить проект</strong>
          <button type="button" onClick={onClose} aria-label="Закрыть">
            <CloseIcon />
          </button>
        </header>
        <label>
          <span>Ссылка на проект</span>
          <input
            readOnly
            value={window.location.href}
            onFocus={(event) => event.currentTarget.select()}
          />
        </label>
        <div className="workbench-share-actions">
          <button type="button" onClick={() => void copyLink()}>
            <ShareIcon /> {copied ? 'Ссылка скопирована' : 'Копировать ссылку'}
          </button>
          <button type="button" onClick={() => void c.saveNow()} disabled={c.busy}>
            <SaveIcon /> Сохранить сейчас
          </button>
          <button type="button" onClick={() => void c.checkpoint()} disabled={c.busy}>
            <ShareIcon /> Создать версию
          </button>
        </div>
      </section>
    </div>
  );
}

export function SchematicEditor({
  projectId,
  onBack,
  user,
  seatLearner = false,
}: {
  projectId: string;
  onBack: () => void;
  user: PublicUser;
  seatLearner?: boolean;
}): JSX.Element {
  const controller = useElectronicsWorkbench(projectId, user.id, seatLearner);
  const allowDistribution = controller.project?.privateClassroomCopy !== true;
  const [view, setView] = useState<WorkbenchView>('breadboard');
  const [showGrid] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [codeOpen, setCodeOpen] = useState(false);
  const [codePanelMounted, setCodePanelMounted] = useState(false);
  const [ArduinoCodePanel, setCodePanel] = useState<CodePanel | null>(null);
  const [panelLoadFailed, setPanelLoadFailed] = useState(false);
  const [codePanelWidth, setCodePanelWidth] = useState(initialArduinoDrawerWidth);
  const [codeHeightPercent, setCodeHeightPercent] = useState(50);
  const shellRef = useRef<HTMLDivElement>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const wasSplit = useRef(false);
  const fitSplitView = useRef(controller.fitScene);
  useLayoutEffect(() => {
    fitSplitView.current = controller.fitScene;
  }, [controller.fitScene]);
  // The SVG uses a sliced viewBox. Let the browser lay out the newly mounted
  // editor before measuring it. The first resize notification arrives before
  // paint, so only subsequent divider movement needs a debounce.
  useLayoutEffect(() => {
    const closing = wasSplit.current && !codeOpen;
    wasSplit.current = codeOpen;
    if ((!closing && !codeOpen) || view !== 'breadboard') return;
    const stage = controller.stageRef.current;
    if (!stage) return;
    const refit = () => {
      if (
        controller.stageRef.current === stage &&
        shellRef.current?.dataset['keyboardOpen'] !== 'true' &&
        getComputedStyle(stage).visibility !== 'hidden'
      )
        fitSplitView.current();
    };
    if (typeof ResizeObserver === 'undefined') {
      const frame = window.requestAnimationFrame(() => {
        if (stage.clientWidth && stage.clientHeight) refit();
      });
      return () => window.cancelAnimationFrame(frame);
    }
    let initial = true;
    let timer: number | undefined;
    const observer = new ResizeObserver(([entry]) => {
      window.clearTimeout(timer);
      if (!entry || !entry.contentRect.width || !entry.contentRect.height) return;
      if (initial) {
        initial = false;
        if (closing) observer.disconnect();
        refit();
        return;
      }
      timer = window.setTimeout(refit, 85);
    });
    observer.observe(stage);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [codeOpen, view, controller.stageRef]);
  // Student notes belong only to this browser session, not the shared device.
  // Existing Account-local notes are preserved; no historical notes are migrated.
  const notesStorageKey = seatLearner
    ? `asa-seat-notes:${user.id}:${projectId}`
    : `asa-lab:electronics-notes:${projectId}`;
  const notesStorage = () => (seatLearner ? sessionStorage : localStorage);
  const [notes, setNotes] = useState(() => {
    try {
      return notesStorage().getItem(notesStorageKey) ?? '';
    } catch {
      return '';
    }
  });

  useEffect(() => {
    const visible = window.visualViewport;
    const resize = () => {
      const shell = shellRef.current;
      if (!shell) return;
      const height = visible?.height ?? window.innerHeight;
      shell.style.setProperty('--wb-visible-height', height + 'px');
      shell.dataset['keyboardOpen'] = String(height < window.innerHeight * 0.72);
    };
    resize();
    visible?.addEventListener('resize', resize);
    window.addEventListener('resize', resize);
    return () => {
      visible?.removeEventListener('resize', resize);
      window.removeEventListener('resize', resize);
    };
  }, [controller.status]);

  useEffect(() => {
    const clampToViewport = (): void => {
      setCodePanelWidth((current) => clampArduinoDrawerWidth(current));
    };
    window.addEventListener('resize', clampToViewport);
    return () => window.removeEventListener('resize', clampToViewport);
  }, []);

  // Plain circuits need neither the blocks bundle nor a hidden code editor.
  // Warm the import only for programmable projects. Mount on first open,
  // then preserve the editor state across close/reopen.
  const firstBoard = controller.document?.components.find(
    (c) => c.componentTypeId === 'arduino-uno' || c.variantId === 'arduino-uno',
  );
  useEffect(() => {
    if (!firstBoard || codePanelMounted) return;
    let active = true;
    void loadArduinoCodePanel()
      .then(({ default: Panel, warm }) => {
        if (!active) return;
        // Hold the resolved module, not a second lazy import. Frequent
        // simulation updates can otherwise starve a suspended first render.
        setCodePanel(() => Panel);
        return warm(firstBoard.stateProperties, () => active && !controller.simulationRunning);
      })
      .catch(() => {
        // A speculative import must not prevent a fresh attempt on open.
      });
    return () => {
      active = false;
    };
  }, [firstBoard, codePanelMounted, controller.simulationRunning]);

  useEffect(() => {
    if (!codeOpen || ArduinoCodePanel) return;
    let active = true;
    void loadArduinoCodePanel().then(
      ({ default: Panel }) => {
        if (active) setCodePanel(() => Panel);
      },
      () => {
        if (active) setPanelLoadFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [codeOpen, ArduinoCodePanel]);

  function updateCodePanelWidth(width: number): void {
    const next = clampArduinoDrawerWidth(width);
    setCodePanelWidth(next);
    try {
      localStorage.setItem(ARDUINO_DRAWER_STORAGE_KEY, String(next));
    } catch {
      // The current drawer width remains usable without storage.
    }
  }

  function toggleCodePanel(): void {
    if (!codeOpen) {
      setPanelLoadFailed(false);
      setCodePanelMounted(true);
    }
    setCodeOpen((value) => !value);
  }

  // The card picture is the stage as the learner sees it, rasterised from the
  // live SVG. Project Core owns the size, the format and the schedule.
  useEffect(() => {
    return registerProjectSnapshotSource(
      projectId,
      () => {
        const stage = controller.stageRef.current;
        if (!stage || stage.dataset['componentDragging'] || stage.dataset['wireDragging'])
          return null;
        return rasteriseSvgStage(stage, SNAPSHOT_WIDTH, {
          contentSelector: '[data-testid="schematic-component"],[data-testid="wire-segment"]',
        });
      },
      // A dirty SVG is newer than serverRevision, so wait until that document
      // has been confirmed before publishing its card image.
      () => (controller.saveStatus === 'saved' ? controller.serverRevision : null),
    );
  }, [controller.saveStatus, controller.serverRevision, controller.stageRef, projectId]);

  // Re-arm only the timer on start/stop. Replacing the source would discard
  // an image still being rasterised for the same saved revision.
  useEffect(() => {
    return startProjectSnapshots(projectId, {
      deferPeriodic: () =>
        controller.simulationRunning && controller.simulationPacing.read().phase !== 'paused',
    });
  }, [
    controller.saveStatus,
    controller.serverRevision,
    controller.simulationRunning,
    controller.simulationPacing,
    projectId,
  ]);
  function updateNotes(value: string): void {
    setNotes(value);
    try {
      notesStorage().setItem(notesStorageKey, value);
    } catch {
      /* Notes remain in the open editor. */
    }
  }
  function exportCurrentView(target: Exclude<WorkbenchView, 'breadboard'>): void {
    if (!allowDistribution) return;
    if (target === 'schematic') {
      window.print();
      return;
    }
    if (!controller.document) return;
    const rows = controller.document.components
      .filter((item) => item.kind !== 'wire')
      .map((component) => {
        const entry = catalogEntry(component);
        return [
          component.name ?? entry?.label ?? component.kind,
          entry?.label ?? component.kind,
          component.variantId ?? component.componentTypeId ?? '—',
          String(component.value ?? ''),
        ];
      });
    const csv = [['Имя', 'Компонент', 'Вариант', 'Значение'], ...rows]
      .map((row) => row.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(','))
      .join('\n');
    const url = URL.createObjectURL(new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `${controller.projectTitle || 'electronics'}-components.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }
  if (controller.status === 'loading')
    return (
      <div className="workbench-loading" role="status">
        Загрузка проекта…
      </div>
    );
  if (controller.status === 'error' || !controller.document)
    return (
      <main className="workbench-loading">
        <p>Не удалось открыть проект.</p>
        <button className="btn-secondary" onClick={onBack}>
          К проектам
        </button>
      </main>
    );
  return (
    <div
      ref={shellRef}
      className={`workbench-shell${controller.libraryOpen ? '' : ' library-collapsed'}${
        codeOpen ? ' code-open' : ''
      }${codeOpen && codeHeightPercent >= 95 ? ' code-expanded' : ''}`}
      style={
        {
          '--arduino-code-panel-width': `${codePanelWidth}px`,
          '--wb-code-height': `${codeHeightPercent}%`,
        } as CSSProperties
      }
    >
      <ElectronicsDeparture
        controller={controller}
        key={JSON.stringify([projectId, user.id, seatLearner])}
      />
      <WorkbenchHeader
        controller={controller}
        onBack={onBack}
        user={user}
        view={view}
        onViewChange={setView}
        notesOpen={notesOpen}
        codeOpen={codeOpen}
        onToggleNotes={() => setNotesOpen((value) => !value)}
        onToggleCode={toggleCodePanel}
        onToggleLibrary={() => {
          setCodeOpen(false);
          controller.setLibraryOpen((value) => codeOpen || !value);
        }}
        onOpenShare={() => setShareOpen(true)}
        onExportView={exportCurrentView}
        allowDistribution={allowDistribution}
      />
      <NativeOpticalProvider port={controller.nativeOpticalPresentation}>
        <div className="workbench-main" data-project-save-status={controller.saveStatus}>
          {view === 'breadboard' ? (
            <WorkbenchStage controller={controller} showGrid={showGrid} />
          ) : (
            <Suspense fallback={null}>
              {view === 'schematic' ? (
                <SchematicView document={controller.document} controller={controller} />
              ) : (
                <BomView document={controller.document} />
              )}
            </Suspense>
          )}
          <Suspense fallback={<aside className="workbench-library" aria-hidden="true" />}>
            <WorkbenchSidebars controller={controller} />
          </Suspense>
          {notesOpen ? (
            <NotesPanel
              title="Заметки"
              notes={notes}
              onNotesChange={updateNotes}
              onClose={() => setNotesOpen(false)}
            />
          ) : null}
          {codePanelMounted ? (
            !ArduinoCodePanel ? (
              <section
                className={`arduino-code-panel empty ${codeOpen ? 'open' : 'closed'}`}
                aria-label="Редактор кода Arduino"
              >
                <div className="arduino-code-empty-state">
                  <strong>
                    {panelLoadFailed
                      ? 'Не удалось загрузить редактор. Закройте панель и откройте её снова.'
                      : 'Открываем редактор кода…'}
                  </strong>
                </div>
              </section>
            ) : (
              <ArduinoCodePanel
                controller={controller}
                collapsiblePalette
                open={codeOpen}
                drawerWidth={codePanelWidth}
                onDrawerWidthChange={updateCodePanelWidth}
                mobileHeightPercent={codeHeightPercent}
                onMobileHeightChange={setCodeHeightPercent}
                onClose={() => setCodeOpen(false)}
                allowDownload={allowDistribution}
              />
            )
          ) : null}
        </div>
      </NativeOpticalProvider>
      {shareOpen && allowDistribution ? (
        <ShareDialog controller={controller} onClose={() => setShareOpen(false)} />
      ) : null}
    </div>
  );
}
