import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { SimulationSpeedControl } from './SimulationSpeedControl';
import type { PublicUser } from '../api';
import { EditorAvatar, useEditorAvatar } from '../components/editor-chrome/EditorAvatar';
import { EditorPersistenceIndicator } from '../components/editor-chrome/EditorPersistenceIndicator';
import {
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
  ViewIcon,
  WireIcon,
} from './workbench-icons';
import { WorkbenchTooltip } from './WorkbenchTooltip';
import { WIRE_COLORS, type ToolButtonProps, type WorkbenchView } from './workbench-model';
import type { ElectronicsWorkbenchController } from './use-electronics-workbench';

const WIRE_COLOR_NAMES: Readonly<Record<string, string>> = {
  '#e3212b': 'Красный',
  '#2a3035': 'Чёрный',
  '#149447': 'Зелёный',
  '#2c62c9': 'Синий',
  '#e7a400': 'Жёлтый',
  '#8d45c7': 'Фиолетовый',
};
const MIRROR_KEY_HINT = 'Отразить (M)';

function ToolButton({
  label,
  disabled = false,
  active = false,
  danger = false,
  onClick,
  children,
  touchCommand = false,
  className,
  title = label,
  'aria-label': ariaLabel = label,
}: ToolButtonProps & {
  touchCommand?: boolean;
  className?: string;
  title?: string;
  'aria-label'?: string;
}): JSX.Element {
  const tap = useRef<{ id: number; x: number; y: number } | null>(null);
  const suppressTouchClick = useRef(false);
  useEffect(() => {
    if (!touchCommand) return;
    const cancel = () => {
      tap.current = null;
    };
    const otherPointer = (event: PointerEvent) => {
      if (tap.current && event.pointerId !== tap.current.id) cancel();
    };
    window.addEventListener('pointerdown', otherPointer, true);
    window.addEventListener('blur', cancel);
    document.addEventListener('visibilitychange', cancel);
    return () => {
      window.removeEventListener('pointerdown', otherPointer, true);
      window.removeEventListener('blur', cancel);
      document.removeEventListener('visibilitychange', cancel);
    };
  }, [touchCommand]);
  return (
    <button
      type="button"
      className={className ?? `workbench-tool${active ? ' active' : ''}${danger ? ' danger' : ''}`}
      aria-label={ariaLabel}
      data-workbench-tooltip={title}
      disabled={disabled}
      onPointerDown={(event) => {
        suppressTouchClick.current = false;
        tap.current =
          touchCommand && event.pointerType === 'touch' && event.isPrimary
            ? { id: event.pointerId, x: event.clientX, y: event.clientY }
            : null;
      }}
      onPointerMove={(event) => {
        const start = tap.current;
        if (
          start?.id === event.pointerId &&
          Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5
        ) {
          tap.current = null;
          suppressTouchClick.current = true;
        }
      }}
      onPointerCancel={() => {
        tap.current = null;
      }}
      onLostPointerCapture={() => {
        tap.current = null;
      }}
      onPointerUp={(event) => {
        if (!touchCommand || event.pointerType !== 'touch') return;
        const start = tap.current;
        tap.current = null;
        // Chromium may omit click after a native drag. Activate one bounded
        // touch tap, and consume its compatibility click when one is emitted.
        // No capture here: native toolbar scrolling and cancellation stay native.
        suppressTouchClick.current = true;
        if (
          !start ||
          start.id !== event.pointerId ||
          disabled ||
          Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5
        )
          return;
        const box = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < box.left ||
          event.clientX > box.right ||
          event.clientY < box.top ||
          event.clientY > box.bottom
        )
          return;
        onClick?.();
      }}
      onClick={(event) => {
        if (touchCommand && suppressTouchClick.current && event.detail > 0) {
          suppressTouchClick.current = false;
          return;
        }
        suppressTouchClick.current = false;
        onClick?.();
      }}
    >
      {children}
    </button>
  );
}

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
  const microseconds = useSyncExternalStore(port.subscribeClock, port.readClock, port.readClock);
  return (
    <span
      className="workbench-simulation-time"
      aria-label="Время моделирования"
      data-time-ms={microseconds / 1000}
    >
      <span className="workbench-simulation-time-prefix">Время моделирования: </span>
      {formatSimulationTime(microseconds / 1_000_000)}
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
            <button
              type="button"
              className="workbench-edit-toggle"
              aria-label="Правка"
              aria-expanded={toolsOpen}
              ref={editToggle}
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
            </button>
            <WorkbenchEditingTools
              controller={c}
              notesOpen={notesOpen}
              onToggleNotes={onToggleNotes}
            />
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
            <ListIcon />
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
            className={`workbench-pill simulate${c.simulationStatus === 'running' ? ' running' : ''}`}
            onClick={() => void c.toggleSimulation()}
            disabled={c.busy}
            data-simulation-status={c.simulationStatus}
            aria-pressed={c.simulationRunning}
            aria-label={c.simulationRunning ? 'Остановить моделирование' : 'Начать моделирование'}
            data-workbench-tooltip={`${
              c.simulationRunning ? 'Моделирование запущено — остановить' : 'Начать моделирование'
            } (Ctrl/⌘+Enter)`}
          >
            {c.simulationRunning ? <StopIcon /> : <PlayIcon />}
            {c.simulationRunning ? 'Остановить моделирование' : 'Начать моделирование'}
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
  showNotes = true,
}: {
  controller: ElectronicsWorkbenchController;
  notesOpen?: boolean;
  onToggleNotes?: () => void;
  showNotes?: boolean;
}): JSX.Element {
  const wireColorMenuRef = useRef<HTMLDetailsElement>(null);
  const hasComponentSelection = c.selection?.kind === 'component';
  return (
    <div className="workbench-toolbar-group workbench-breadboard-tools">
      <ToolButton
        label="Копировать (Ctrl+C)"
        onClick={c.copySelected}
        disabled={!hasComponentSelection && c.selection?.kind !== 'annotation'}
      >
        <DuplicateIcon />
      </ToolButton>
      <ToolButton
        className="workbench-tool workbench-duplicate"
        label="Дублировать"
        onClick={c.duplicateSelected}
        disabled={!hasComponentSelection && c.selection?.kind !== 'annotation'}
      >
        <svg
          width="22"
          height="22"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden="true"
        >
          <rect x="4" y="4" width="16" height="16" rx="3" />
          <path d="M12 8v8M8 12h8" />
        </svg>
      </ToolButton>
      <ToolButton label="Вставить (Ctrl+V)" onClick={c.pasteCopied} disabled={!c.hasClipboard}>
        <PasteIcon />
      </ToolButton>
      <ToolButton
        label="Удалить (Delete)"
        onClick={c.removeSelection}
        disabled={!c.selection}
        danger
      >
        <DeleteIcon />
      </ToolButton>
      <span className="workbench-toolbar-divider" />
      <ToolButton label="Отменить (Ctrl+Z)" touchCommand onClick={c.undo} disabled={!c.canUndo}>
        <UndoIcon />
      </ToolButton>
      <ToolButton
        label="Повторить (Ctrl+Shift+Z)"
        touchCommand
        onClick={c.redo}
        disabled={!c.canRedo}
      >
        <RedoIcon />
      </ToolButton>
      <span className="workbench-toolbar-divider" />
      {showNotes ? (
        <ToolButton label="Заметки" active={notesOpen} onClick={onToggleNotes}>
          <CommentIcon />
        </ToolButton>
      ) : null}
      <ToolButton label="Добавить текст на схему" onClick={c.addCanvasText} disabled={!c.document}>
        <span aria-hidden="true" className="workbench-text-icon">
          T
        </span>
      </ToolButton>
      {showNotes ? (
        <ToolButton label="Показать или скрыть заметки" active={notesOpen} onClick={onToggleNotes}>
          <ViewIcon />
        </ToolButton>
      ) : null}
      <span className="workbench-toolbar-gap small" />
      <details className="workbench-wire-color" ref={wireColorMenuRef}>
        <summary aria-label="Цвет провода" data-workbench-tooltip="Цвет провода">
          <span style={{ background: c.activeWireColor }} />
          <ChevronIcon />
        </summary>
        <div className="workbench-wire-color-menu" role="menu" aria-label="Цвет провода">
          {WIRE_COLORS.map((color) => (
            <button
              key={color}
              type="button"
              role="menuitemradio"
              aria-checked={c.activeWireColor === color}
              className={c.activeWireColor === color ? 'active' : ''}
              onClick={() => {
                c.setWireColor(color);
                wireColorMenuRef.current?.removeAttribute('open');
              }}
              aria-label={`Цвет провода: ${WIRE_COLOR_NAMES[color]}`}
              data-workbench-tooltip={WIRE_COLOR_NAMES[color]}
            >
              <span style={{ background: color }} />
            </button>
          ))}
        </div>
      </details>
      <span className="workbench-toolbar-gap small" />
      <button
        type="button"
        className={`workbench-wire-style${c.orthogonalWireMode ? ' active' : ''}`}
        aria-label="Автоматическая прокладка провода под 90 градусов"
        aria-pressed={c.orthogonalWireMode}
        data-workbench-tooltip={
          c.orthogonalWireMode ? 'Фиксация под 90° включена' : 'Включить фиксацию под 90°'
        }
        onClick={c.toggleWireRoute}
        style={{ color: c.activeWireColor }}
      >
        <WireIcon />
        <ChevronIcon />
      </button>
      <span className="workbench-toolbar-gap rotate" />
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
    </div>
  );
}
