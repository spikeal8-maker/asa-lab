import { ToolButton } from './WorkbenchToolButton';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { useSimulationReadiness } from './simulation-startup-budget';
import { SimulationSpeedControl } from './SimulationSpeedControl';
import type { PublicUser } from '../api';
import { EditorAvatar, useEditorAvatar } from '../components/editor-chrome/EditorAvatar';
import { EditorPersistenceIndicator } from '../components/editor-chrome/EditorPersistenceIndicator';
import {
  AngleIcon,
  CloneIcon,
  GridIcon,
  TextIcon,
  ChevronIcon,
  CircuitIcon,
  CodeIcon,
  CommentIcon,
  DeleteIcon,
  DuplicateIcon,
  ListIcon,
  MirrorIcon,
  PasteIcon,
  PlayIcon,
  RedoIcon,
  RotateIcon,
  SaveIcon,
  SchematicIcon,
  StopIcon,
  UndoIcon,
} from './workbench-icons';
import { DEFAULT_WIRE_COLOR } from './circuit-presentation';
import { WorkbenchTooltip } from './WorkbenchTooltip';
import { WIRE_COLOR_NAMES, WIRE_COLORS, type WorkbenchView } from './workbench-model';
import type { ElectronicsWorkbenchController } from './use-electronics-workbench';

const MIRROR_KEY_HINT = 'Отразить (M)';

function formatSimulationTime(totalSeconds: number): string {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = Math.floor(totalSeconds % 60);
  return [hours, minutes, seconds].map((value) => String(value).padStart(2, '0')).join(':');
}

function SimulationTime({
  port,
}: {
  readonly port: ElectronicsWorkbenchController['nativeOpticalPresentation'];
}) {
  const time = useRef<HTMLSpanElement>(null);
  const readSeconds = () => Math.floor(port.readClock() / 1_000_000);
  const seconds = useSyncExternalStore(port.subscribeClock, readSeconds, readSeconds);
  // Keep the precise committed time observable without a synchronous React
  // commit in every optical frame. Only the displayed second needs a render.
  useLayoutEffect(() => {
    const element = time.current;
    if (!element) return;
    const update = () => {
      element.dataset.timeMs = String(port.readClock() / 1000);
    };
    const unsubscribe = port.subscribeClock(update);
    update();
    return unsubscribe;
  }, [port]);
  return (
    <span className="workbench-simulation-time" aria-label="Время моделирования" ref={time}>
      <span className="workbench-simulation-time-prefix">Время моделирования: </span>
      {formatSimulationTime(seconds)}
    </span>
  );
}

function SimulationClock({
  port,
  controller,
}: {
  readonly port: ElectronicsWorkbenchController['nativeOpticalPresentation'];
  readonly controller: ElectronicsWorkbenchController;
}) {
  const clock = <SimulationTime port={port} />;
  return controller.simulationPacing ? (
    <SimulationSpeedControl
      pacing={controller.simulationPacing}
      committedClock={controller.simulationStatus === 'running' ? port : null}
      onChange={controller.setSimulationRate}
    >
      {clock}
    </SimulationSpeedControl>
  ) : (
    clock
  );
}

export function WorkbenchHeader({
  controller: c,
  onBack,
  user,
  view,
  onViewChange,
  notesOpen,
  codeOpen,
  onToggleNotes,
  onToggleCode,
  onToggleLibrary,
  onOpenShare,
  onExportView,
  allowDistribution = true,
}: {
  controller: ElectronicsWorkbenchController;
  onBack: () => void;
  user: PublicUser;
  view: WorkbenchView;
  onViewChange: (view: WorkbenchView) => void;
  notesOpen: boolean;
  codeOpen: boolean;
  onToggleNotes: () => void;
  onToggleCode: () => void;
  onToggleLibrary: () => void;
  onOpenShare: () => void;
  onExportView: (view: Exclude<WorkbenchView, 'breadboard'>) => void;
  allowDistribution?: boolean;
}): JSX.Element {
  const simulationStatus = useSimulationReadiness(c);
  const hasComponentSelection = c.selection?.kind === 'component';
  const toolbarRef = useRef<HTMLDivElement>(null);
  const avatar = useEditorAvatar(user);
  const [projectOpen, setProjectOpen] = useState(false);
  const projectToggle = useRef<HTMLButtonElement>(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const editToggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!toolsOpen && !projectOpen) return;
    const dismiss = (e: Event) => {
      // A second finger cancels the command gesture without closing its menu.
      if (e instanceof PointerEvent && e.pointerType === 'touch' && !e.isPrimary) return;
      if (
        !(e.target instanceof Element) ||
        !e.target.closest('.workbench-project-toggle,.workbench-header')
      )
        setProjectOpen(false);
      if (
        !(e.target instanceof Element) ||
        !e.target.closest('.workbench-breadboard-tools,.workbench-edit-toggle')
      )
        setToolsOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setToolsOpen(false);
        setProjectOpen(false);
        (projectOpen ? projectToggle : editToggle).current?.focus();
      }
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [toolsOpen, projectOpen]);

  return (
    <>
      <header className="workbench-header" data-menu-open={projectOpen}>
        <div className="workbench-brand-zone">
          <button type="button" className="workbench-brand" onClick={onBack} aria-label="ASA Lab">
            {/* The project's own mark — the flask that is also the favicon — and its
                name beside it. What stood here was a four-cell grid of letters
                imitating another product's logo, in the one place where this
                editor should not resemble anything but itself. */}
            <img
              className="workbench-brand-mark"
              src="/asa-lab-mark.svg"
              alt=""
              aria-hidden="true"
            />
            <span className="workbench-brand-name">ASA Lab</span>
          </button>
          <input
            className="workbench-title-input"
            value={c.projectTitle}
            aria-label="Название проекта"
            maxLength={255}
            onChange={(event) => c.setProjectTitle(event.target.value)}
            onBlur={() => void c.renameProject()}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.currentTarget.blur();
              if (event.key === 'Escape') {
                c.setProjectTitle(c.project?.title ?? '');
                event.currentTarget.blur();
              }
            }}
          />
        </div>
        <EditorPersistenceIndicator
          className="workbench-save-state"
          status={c.saveStatus}
          issue={c.saveIssue}
          localCopySaved={c.localCopySaved}
          expanded={projectOpen && c.status === 'ready'}
        />
        {/* Named tabs rather than bare icons. Three unlabelled squares gave no way
            to tell the breadboard from the schematic without clicking one. */}
        <nav className="workbench-mode-buttons" aria-label="Представления проекта">
          {(
            [
              { id: 'breadboard', label: 'Цепи', icon: <CircuitIcon /> },
              { id: 'schematic', label: 'Схемы', icon: <SchematicIcon /> },
              { id: 'bom', label: 'Компоненты', icon: <ListIcon /> },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              className={view === tab.id ? 'active' : ''}
              type="button"
              title={tab.label}
              aria-label={tab.label}
              aria-pressed={view === tab.id}
              onClick={() => {
                setProjectOpen(false);
                onViewChange(tab.id);
              }}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          ))}
          <EditorAvatar className="workbench-avatar" avatar={avatar} />
        </nav>
      </header>
      <div
        ref={toolbarRef}
        className={`workbench-toolbar ${view}`}
        role="toolbar"
        aria-label="Инструменты редактора"
      >
        <button
          type="button"
          className="workbench-project-toggle"
          ref={projectToggle}
          aria-label="Проект и представления"
          aria-expanded={projectOpen}
          onClick={() => setProjectOpen((open) => !open)}
        >
          {view === 'breadboard' ? (
            <CircuitIcon />
          ) : view === 'schematic' ? (
            <SchematicIcon />
          ) : (
            <ListIcon />
          )}
          <ChevronIcon />
        </button>
        {view === 'breadboard' ? (
          <>
            <ToolButton
              touchCommand
              className="workbench-edit-toggle"
              label="Правка"
              title=""
              expanded={toolsOpen}
              buttonRef={editToggle}
              onClick={() => setToolsOpen((v) => !v)}
            >
              <span>Правка</span>
              <svg
                className="workbench-pencil"
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                aria-hidden="true"
              >
                <path d="M4 16 16 4l4 4L8 20l-5 1zM13 7l4 4" />
              </svg>
              <ChevronIcon />
            </ToolButton>
            <WorkbenchEditingTools
              includeWireTools={false}
              controller={c}
              notesOpen={notesOpen}
              onToggleNotes={onToggleNotes}
            />
            <div className="workbench-wire-commands">
              <WireTools controller={c} />
            </div>
          </>
        ) : (
          <div className="workbench-toolbar-group workbench-view-tools">
            <strong>{view === 'schematic' ? 'Схема' : 'Список компонентов'}</strong>
            {view === 'schematic' ? (
              <>
                <ToolButton
                  label="Повернуть на 45° (R)"
                  onClick={c.rotateSelected}
                  disabled={!hasComponentSelection}
                >
                  <RotateIcon />
                </ToolButton>
                <ToolButton
                  label="Отразить"
                  title={MIRROR_KEY_HINT}
                  onClick={() => c.mirrorSelected('horizontal')}
                  disabled={!hasComponentSelection}
                >
                  <MirrorIcon />
                </ToolButton>
              </>
            ) : null}
            {allowDistribution ? (
              <button
                type="button"
                className="workbench-export-button"
                onClick={() => onExportView(view)}
              >
                {view === 'schematic' ? 'Скачать PDF' : 'Скачать CSV'}
              </button>
            ) : null}
          </div>
        )}
        {c.simulationRunning ? (
          <SimulationClock port={c.nativeOpticalPresentation} controller={c} />
        ) : null}
        <div className="workbench-toolbar-spacer" />
        <div className="workbench-toolbar-group right">
          {allowDistribution &&
          (c.saveStatus === 'error' || (c.saveStatus !== 'saved' && !c.localCopySaved)) ? (
            <button
              type="button"
              className="workbench-pill emergency-copy"
              onClick={c.exportEmergencyCopy}
              aria-label="Получить аварийную копию проекта"
              data-workbench-tooltip="Скачать схему и код в JSON"
            >
              Копия JSON
            </button>
          ) : null}
          <button
            type="button"
            className="workbench-mobile-library-toggle"
            aria-label="Каталог деталей"
            data-workbench-tooltip="Каталог деталей"
            aria-pressed={c.libraryOpen && !codeOpen}
            onClick={onToggleLibrary}
          >
            <GridIcon />
          </button>
          <button
            type="button"
            className={`workbench-pill code${codeOpen ? ' active' : ''}`}
            data-workbench-tooltip={codeOpen ? 'Закрыть редактор кода' : 'Открыть редактор кода'}
            aria-label={codeOpen ? 'Закрыть редактор кода' : 'Открыть редактор кода'}
            aria-pressed={codeOpen}
            onClick={onToggleCode}
          >
            <CodeIcon /> Код
          </button>
          <button
            type="button"
            className={`workbench-pill simulate${simulationStatus === 'running' ? ' running' : ''}`}
            onClick={() => void c.toggleSimulation()}
            disabled={c.busy}
            data-simulation-status={simulationStatus}
            aria-pressed={c.simulationRunning}
            aria-label={c.simulationRunning ? 'Остановить моделирование' : 'Начать моделирование'}
            data-workbench-tooltip={`${
              c.simulationRunning ? 'Моделирование запущено — остановить' : 'Начать моделирование'
            } (Ctrl/⌘+Enter)`}
          >
            {c.simulationRunning ? <StopIcon /> : <PlayIcon />}
            {c.simulationRunning ? 'Стоп' : 'Пуск'}
          </button>
          <ToolButton
            className="workbench-pill save"
            label="Сохранить проект"
            aria-label="Сохранить проект"
            title="Сохранить проект сейчас"
            touchCommand
            onClick={() => void c.saveNow()}
            disabled={c.busy || c.saveStatus === 'saved' || c.saveStatus === 'saving'}
          >
            <SaveIcon /> Сохранить
          </ToolButton>
          {allowDistribution ? (
            <button
              type="button"
              className="workbench-pill"
              data-workbench-tooltip="Общий доступ пока недоступен"
              aria-label="Отправить — пока недоступно"
              aria-disabled="true"
              disabled
              onClick={onOpenShare}
            >
              Отправить
            </button>
          ) : null}
        </div>
      </div>
      <WorkbenchTooltip root={toolbarRef} />
      {c.simulationMessage ? (
        <div
          className="workbench-simulation-message"
          role="status"
          aria-live="polite"
          data-simulation-category={c.simulationMessage.category}
          data-simulation-code={c.simulationMessage.code}
        >
          {c.simulationMessage.text}
        </div>
      ) : null}
    </>
  );
}

/** Native edit actions shared by Electronics and Robotics; both use the same tool definitions. */
export function WorkbenchEditingTools({
  controller: c,
  notesOpen = false,
  onToggleNotes = () => undefined,
  includeWireTools = true,
  showNotes = true,
}: {
  controller: ElectronicsWorkbenchController;
  notesOpen?: boolean;
  onToggleNotes?: () => void;
  showNotes?: boolean;
  includeWireTools?: boolean;
}): JSX.Element {
  const hasComponentSelection = c.selection?.kind === 'component';
  return (
    <div className="workbench-toolbar-group workbench-breadboard-tools">
      <ToolButton
        label="Копировать (Ctrl+C)"
        onClick={c.copySelected}
        disabled={!hasComponentSelection && c.selection?.kind !== 'annotation'}
      >
        <DuplicateIcon />
        <span className="workbench-action-caption" aria-hidden="true">
          Копия
        </span>
      </ToolButton>
      <ToolButton
        className="workbench-tool workbench-duplicate"
        label="Дублировать"
        onClick={c.duplicateSelected}
        disabled={!hasComponentSelection && c.selection?.kind !== 'annotation'}
      >
        <CloneIcon />
        <span className="workbench-action-caption" aria-hidden="true">
          Дубль
        </span>
      </ToolButton>
      <ToolButton label="Вставить (Ctrl+V)" onClick={c.pasteCopied} disabled={!c.hasClipboard}>
        <PasteIcon />
        <span className="workbench-action-caption" aria-hidden="true">
          Вставить
        </span>
      </ToolButton>
      <ToolButton
        label="Удалить (Delete)"
        onClick={c.removeSelection}
        disabled={!c.selection}
        danger
      >
        <DeleteIcon />
        <span className="workbench-action-caption" aria-hidden="true">
          Удалить
        </span>
      </ToolButton>
      <span className="workbench-toolbar-divider" />
      <ToolButton label="Отменить (Ctrl+Z)" touchCommand onClick={c.undo} disabled={!c.canUndo}>
        <UndoIcon />
        <span className="workbench-action-caption" aria-hidden="true">
          Отмена
        </span>
      </ToolButton>
      <ToolButton
        label="Повторить (Ctrl+Shift+Z)"
        touchCommand
        onClick={c.redo}
        disabled={!c.canRedo}
      >
        <RedoIcon />
        <span className="workbench-action-caption" aria-hidden="true">
          Повтор
        </span>
      </ToolButton>
      <span className="workbench-toolbar-divider" />
      {showNotes ? (
        <ToolButton label="Заметки" active={notesOpen} onClick={onToggleNotes}>
          <CommentIcon />
          <span className="workbench-action-caption" aria-hidden="true">
            Заметки
          </span>
        </ToolButton>
      ) : null}
      <ToolButton label="Добавить текст на схему" onClick={c.addCanvasText} disabled={!c.document}>
        <TextIcon />
        <span className="workbench-action-caption" aria-hidden="true">
          Текст
        </span>
      </ToolButton>
      {includeWireTools && <WireTools controller={c} embedded />}
      <span className="workbench-toolbar-gap rotate" />
      <ToolButton
        label="Повернуть на 45° (R)"
        onClick={c.rotateSelected}
        disabled={!hasComponentSelection}
      >
        <RotateIcon />
        <span className="workbench-action-caption" aria-hidden="true">
          Поворот
        </span>
      </ToolButton>
      <ToolButton
        label="Отразить"
        title={MIRROR_KEY_HINT}
        onClick={() => c.mirrorSelected('horizontal')}
        disabled={!hasComponentSelection}
      >
        <MirrorIcon />
        <span className="workbench-action-caption" aria-hidden="true">
          Зеркало
        </span>
      </ToolButton>
    </div>
  );
}

/** One picker for the editor and the embedded electronics toolbar. The selected
 * connection takes precedence over the drawing colour, including after Undo. */
function WireTools({
  controller: c,
  embedded = false,
}: {
  controller: ElectronicsWorkbenchController;
  embedded?: boolean;
}) {
  const palette = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const color = (
    (c.selectedWire ? c.selectedWire.color : c.activeWireColor) ?? DEFAULT_WIRE_COLOR
  ).toLowerCase();
  const colorName = WIRE_COLOR_NAMES[color] ?? color;
  const locked = c.simulationRunning && Boolean(c.selectedWire);
  const lockHint = 'Остановите моделирование, чтобы изменить провод';
  useEffect(() => {
    if (c.simulationRunning && menu.current) menu.current.open = false;
  }, [c.simulationRunning, locked]);
  // The embedded host scrolls and clips the toolbar. Its picker must follow
  // the swatch in viewport coordinates, including when the strip scrolls.
  useLayoutEffect(() => {
    const button = trigger.current;
    const panel = palette.current;
    if (!embedded || !open || !button || !panel) return;
    const position = () => {
      const anchor = button.getBoundingClientRect();
      const width = panel.offsetWidth;
      const height = panel.offsetHeight;
      const left = anchor.left + (anchor.width - width) / 2;
      panel.style.left =
        Math.max(4, Math.min(left, document.documentElement.clientWidth - width - 4)) + 'px';
      const below = anchor.bottom + 4;
      const above = anchor.top - height - 4;
      const top = below + height > window.innerHeight - 4 && above >= 4 ? above : below;
      panel.style.top = Math.max(4, Math.min(top, window.innerHeight - height - 4)) + 'px';
    };
    position();
    window.addEventListener('resize', position);
    document.addEventListener('scroll', position, true);
    return () => {
      window.removeEventListener('resize', position);
      document.removeEventListener('scroll', position, true);
    };
  }, [open, embedded]);
  useEffect(() => {
    if (!open) return;
    const root = menu.current;
    if (!root) return;
    const outside = (event: Event) => {
      if (event instanceof PointerEvent && event.pointerType === 'touch' && !event.isPrimary)
        return;
      if (event.target instanceof Node && !root.contains(event.target)) root.open = false;
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside);
    };
  }, [open]);

  function close() {
    if (menu.current) menu.current.open = false;
    trigger.current?.focus({ preventScroll: true });
  }
  function navigate(event: ReactKeyboardEvent<HTMLDetailsElement>) {
    const root = event.currentTarget;
    if (event.key === 'Escape' && root.open) {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    const keys = ['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
    if (locked || !keys.includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const items = Array.from(root.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'));
    const index = items.indexOf(event.target as HTMLButtonElement);
    const step: Record<string, number> = {
      ArrowRight: 1,
      ArrowLeft: -1,
      ArrowUp: -4,
      ArrowDown: 4,
    };
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : index === -1
            ? Math.max(0, WIRE_COLORS.indexOf(color))
            : (index + items.length + step[event.key]!) % items.length;
    root.open = true;
    items[next]?.focus({ preventScroll: true });
  }
  return (
    <>
      <details
        className="workbench-wire-color"
        ref={menu}
        onToggle={(event) => setOpen(event.currentTarget.open)}
        onKeyDown={navigate}
      >
        <summary
          ref={trigger}
          aria-label="Цвет провода"
          aria-description={colorName}
          aria-haspopup="menu"
          aria-disabled={locked}
          onClick={(event) => {
            if (locked) event.preventDefault();
          }}
          data-workbench-tooltip={
            locked
              ? lockHint
              : c.simulationRunning
                ? `Цвет следующего провода · ${colorName}`
                : `Цвет провода · ${colorName}`
          }
        >
          <span style={{ background: color }} />
          <ChevronIcon />
        </summary>
        <div
          ref={palette}
          className="workbench-wire-color-menu"
          role="menu"
          aria-label="Цвет провода"
        >
          {WIRE_COLORS.map((value, i) => (
            <button
              key={value}
              type="button"
              role="menuitemradio"
              tabIndex={i === Math.max(0, WIRE_COLORS.indexOf(color)) ? 0 : -1}
              aria-checked={color === value}
              className={color === value ? 'active' : ''}
              onClick={() => {
                c.setWireColor(value);
                close();
              }}
              aria-label={`Цвет провода: ${WIRE_COLOR_NAMES[value]}`}
              data-workbench-tooltip={WIRE_COLOR_NAMES[value]}
            >
              <span style={{ background: value }} />
            </button>
          ))}
        </div>
      </details>
      <button
        type="button"
        className={`workbench-wire-style${c.orthogonalWireMode ? ' active' : ''}`}
        aria-label="Автоматическая прокладка провода под 90 градусов"
        aria-pressed={c.orthogonalWireMode}
        disabled={c.simulationRunning}
        data-workbench-tooltip={
          c.simulationRunning
            ? lockHint
            : c.orthogonalWireMode
              ? 'Вернуть свободную прокладку · изгибы сохранятся'
              : c.selectedWire
                ? 'Проложить выбранный провод под 90° и включить режим'
                : 'Прокладывать провод под 90° · временно Shift'
        }
        onClick={c.toggleWireRoute}
      >
        <AngleIcon />
        <span aria-hidden="true">90°</span>
      </button>
    </>
  );
}
