import { rearLineCount } from '@asa-lab/robotics/document';
import { rangeMount, projectDrive } from './studio-dynamics';
import { driveSwitchOpen } from './studio-arduino-wiring';
import { AsaLabWordmark } from '../brand/AsaLabBrand';
import { openStudioTask } from './studio-lessons';
import {
  useMechanicalPlayback,
  canTestPusher,
  mechanicalError,
  isMechanical,
} from './use-mechanical-playback';
import { StudioArmProgramPanel } from './StudioArmProgram';
import { StudioHardwarePanel, armSequenceSummary } from './StudioHardwarePanel';
import './studio-hardware.css';
import type { StudioAssemblyDocument } from '@asa-lab/robotics/document';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { ArduinoCodePanel, type ArduinoCodePanelHandle } from '../electronics/ArduinoCodePanel';
import { CircuitIcon, CodeIcon, SaveIcon } from '../electronics/workbench-icons';
import { SimulationSpeedControl } from '../electronics/SimulationSpeedControl';
import { ProjectModuleIcon } from '../modules/ProjectModuleIcon';
import { EditorAvatar, type EditorAvatarModel } from '../components/editor-chrome/EditorAvatar';
import { WorkbenchSidebars } from '../electronics/WorkbenchSidebars';
import { readArduinoProgramState } from '../electronics/arduino-program-state';
import { NativeOpticalProvider } from '../electronics/NativeOpticalComponentVisual';
import { WorkbenchStage } from '../electronics/WorkbenchStage';
import { useCommittedObservation } from '../electronics/committed-result-presentation';
import { useElectronicsWorkbenchHost } from '../electronics/use-electronics-workbench';
import {
  createDefaultRoboticsProject,
  validateRoboticsBindings,
  type RoboticsProject,
} from './robotics-project';
import {
  createRoboticsWorldState,
  restartRoboticsCourse,
  measureRoboticsDistance,
  ROBOTICS_SENSOR_INTERVAL_MICROSECONDS,
} from './world';
import { createRoboticsRuntime, type RoboticsRuntime } from '@asa-lab/robotics/runtime';
import {
  createStudioBlockWorkspace,
  generateStudioSimple,
  pingRangeError,
  studioRangeReading,
  type StudioDriveProgram,
} from '@asa-lab/robotics/document';
import { useLocalRoboticsProject } from './use-local-robotics-project';
import type { RoboticsProjectController } from './use-robotics-project';
import { lazy, Suspense } from 'react';
import { StudioIcon } from './StudioIcon';
import { StudioFieldPad } from './StudioFieldPad';
import { useFieldAudio } from './studio-field-audio';
import { RobotFieldEditor } from './RobotFieldEditor';
import { RoboticsElectronicsToolbar, useRobotCircuitFit } from './RoboticsElectronicsToolbar';
import { saveWindows } from './studio-window-layout';
import { useFieldDisplay } from './studio-field-display';
import { StudioWindows } from './studio-windows';
import { RobotAssemblyPanel, StudioInstruments } from './RobotAssemblyPanel';
import { StudioDrivePanel, type StudioDrivePanelHandle } from './StudioDrivePanel';
import { StudioProgramMonitor } from './StudioDriveBlocks';
import {
  createRoboticsProgramPreset,
  roboticsPresetVariant,
  DEFAULT_ROBOTICS_PROGRAM_PRESET_ID,
  ROBOTICS_PROGRAM_PRESETS,
  type RoboticsProgramPresetId,
} from './robotics-program-presets';

import '../electronics/workbench.css';
import '../electronics/workbench-mobile-properties.css';
import '../electronics/workbench-responsive.css';
import './robotics.css';
import {
  InspectorGrip,
  StudioPanelContext,
  StudioWiringInspector,
  useStudioPanels,
} from './StudioPanels';
import './studio-shell.css';
import './studio-panels.css';
import './studio-parity.css';
import './studio-views.css';
import './studio-arduino.css';
import {
  MonitorHeader,
  ObservationPicker,
  useObservationPair,
  type Observation,
} from './StudioObservation';
import { CourseSummary } from './StudioCourse';
import { PenDrawing } from './studio-pen';
import { armEditor } from './studio-program-dock';

const RobotFieldSpatialView = lazy(() => import('./RobotFieldSpatialView'));

const DEFAULT_STUDIO_ASSEMBLY: StudioAssemblyDocument = { version: 1, selected: 'user', arms: {} };

const WORKBENCH_OPTIONS = {
  adaptiveObservation: true,
  reportSimulationDiagnostics: false,
} as const;
const number = (value: number, digits = 1) =>
  value.toLocaleString('ru-RU', { maximumFractionDigits: digits, minimumFractionDigits: digits });
function studioTime(microseconds: number) {
  const tenths = Math.floor(microseconds / 100_000);
  const minutes = Math.floor(tenths / 600);
  const seconds = Math.floor(tenths / 10) % 60;
  return (
    String(minutes).padStart(2, '0') + ':' + String(seconds).padStart(2, '0') + '.' + (tenths % 10)
  );
}
const ROBOTICS_SIDE_STORAGE_KEY = 'asa-lab:robotics:side-width:v1';
const ROBOTICS_EDITOR_STORAGE_KEY = 'asa-lab:robotics:editor-width:v1';
const ROBOTICS_OBSERVATION_STORAGE_KEY = 'asa-lab:robotics:electronics-observation-width:v1';
const ROBOTICS_OBSERVATION_MIN = 200;
const ROBOTICS_OBSERVATION_MAX = 360;
const ROBOTICS_EDITOR_MIN = 320;
const ROBOTICS_FIELD_MIN = 260;
const DRIVE_OFF = 'Привод выключен. Замкните выключатель на схеме, чтобы снова управлять моторами.';
const ROBOTICS_SIDE_MIN = 180;
const ROBOTICS_SIDE_MAX = 960;
function roboticsSideWidth(value: number, available: number): number {
  const max = Math.max(
    ROBOTICS_SIDE_MIN,
    Math.min(ROBOTICS_SIDE_MAX, Math.floor(Math.max(901, available) / 2)),
  );
  return Math.max(ROBOTICS_SIDE_MIN, Math.min(max, Math.round(value)));
}
const SECTIONS = [
  { id: 'field', label: 'Поле' },
  { id: 'robot', label: 'Робот' },
  { id: 'electronics', label: 'Электроника' },
  { id: 'program', label: 'Код' },
] as const;
type Section = (typeof SECTIONS)[number]['id'];

function RoboticsSectionIcon({ section }: { readonly section: Section }): JSX.Element {
  if (section === 'electronics') return <CircuitIcon />;
  if (section === 'program') return <CodeIcon />;
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {section === 'field' ? (
        <>
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <path d="M9 3v18M15 3v18M3 9h18M3 15h18" />
        </>
      ) : (
        <>
          <rect x="5" y="8" width="14" height="12" rx="3" />
          <path d="M12 4v4M9 4h6M8 20v2M16 20v2M2 12v4M22 12v4" />
          <circle cx="9" cy="13" r="1" fill="currentColor" stroke="none" />
          <circle cx="15" cy="13" r="1" fill="currentColor" stroke="none" />
          <path d="M9 17h6" />
        </>
      )}
    </svg>
  );
}

interface RoboticsHeaderNavigation {
  readonly disabled: boolean;
  readonly onHome: () => void;
  readonly onProjects: () => void;
  readonly onAccount: () => void;
  readonly onPublish?: () => void;
}

interface RoboticsHeaderProps {
  readonly tabs: ReactNode;
  readonly simulationControls?: ReactNode;
  readonly notices?: readonly string[];
  readonly title: string;
  readonly onTitleChange: (value: string) => void;
  readonly onTitleCommit: () => void | Promise<void>;
  readonly onTitleCancel: () => void;
  readonly statusKind: string;
  readonly statusLabel: string;
  readonly statusDetail?: string;
  readonly onSave: () => void;
  readonly onExit?: () => void;
  readonly navigation?: RoboticsHeaderNavigation;
  readonly avatar?: EditorAvatarModel;
  readonly onOpenSaved?: () => void;
  readonly canOpenSaved?: boolean;
}

// Explicit allowlist only. Never export the project, code, URL or account details.
function saveStudioDiagnostics(dialog: HTMLDialogElement | null) {
  const root = dialog?.closest<HTMLElement>('.robotics-lab');
  if (!root) return;
  const views = Array.from(
    root.querySelectorAll<HTMLCanvasElement>(
      'canvas[data-studio-renderer], [data-renderer] > canvas, canvas[data-tool-position], canvas[data-assembly-ready]',
    ),
  )
    .filter(
      (c) => c.closest('#robotics-panel-field, #robotics-panel-robot') && !c.closest('button'),
    )
    .map((c) => {
      const frame = c.closest<HTMLElement>('[data-renderer]');
      const box = c.getBoundingClientRect();
      const engine = frame?.dataset.renderer ?? c.dataset.studioRenderer;
      return {
        panel: c.closest('#robotics-panel-robot') ? 'robot' : 'field',
        renderer:
          engine === 'cpu' || engine === 'webgl' || engine === 'fallback' ? engine : 'unknown',
        drawn: c.dataset.rendered === 'true' || c.dataset.assemblyReady === 'true',
        size: [Math.round(box.width), Math.round(box.height)],
        buffer: [c.width, c.height],
      };
    });
  const file = new Blob(
    [
      JSON.stringify(
        {
          format: 'asa-robotics-display-1',
          viewport: [window.innerWidth, window.innerHeight],
          pixelRatio: window.devicePixelRatio,
          assemblyWarning: !!root.querySelector('.studio-assembly-status'),
          views,
        },
        null,
        2,
      ),
    ],
    { type: 'application/json' },
  );
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = 'asa-robotics-3d.json';
  try {
    link.click();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
}

/** Shares the brand, project identity and avatar primitives with Electronics. */
export function RoboticsHeader({
  tabs,
  simulationControls,
  notices = [],
  title,
  onTitleChange,
  onTitleCommit,
  onTitleCancel,
  statusKind,
  statusLabel,
  statusDetail,
  onSave,
  onExit,
  navigation,
  avatar,
  onOpenSaved,
  canOpenSaved = false,
}: RoboticsHeaderProps): JSX.Element {
  const skipNextTitleBlur = useRef(false);
  const help = useRef<HTMLDialogElement>(null);
  const brand = <AsaLabWordmark compact />;
  useEffect(() => {
    if (!navigation) return;
    const shortcut = (event: KeyboardEvent) => {
      if (
        !(event.ctrlKey || event.metaKey) ||
        event.code !== 'KeyS' ||
        event.altKey ||
        event.shiftKey
      )
        return;
      event.preventDefault();
      if (!event.repeat && !navigation.disabled && statusKind !== 'saving') onSave();
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [navigation, onSave, statusKind]);
  const navItems = navigation
    ? [
        { id: 'home', label: 'Главная', activate: navigation.onHome },
        { id: 'projects', label: 'Мои проекты', activate: navigation.onProjects },
        { id: 'account', label: 'Аккаунт', activate: navigation.onAccount },
      ]
    : [];

  return (
    <header className="workbench-header robotics-unified-header" data-module-id="robotics">
      <div className="workbench-brand-zone robotics-header-brand-zone">
        {onExit ? (
          <button
            type="button"
            className="workbench-brand"
            aria-label="Вернуться к проектам"
            title="Вернуться к проектам"
            onClick={onExit}
          >
            {brand}
          </button>
        ) : (
          <span className="workbench-brand">{brand}</span>
        )}
        <span className="robotics-header-module-icon" title="Робототехника">
          <ProjectModuleIcon moduleKey="robotics" size={22} />
        </span>
        <input
          className="workbench-title-input robotics-header-title-input"
          aria-label="Название проекта"
          value={title}
          maxLength={255}
          onChange={(event) => onTitleChange(event.target.value)}
          onBlur={() => {
            if (skipNextTitleBlur.current) {
              skipNextTitleBlur.current = false;
              return;
            }
            void onTitleCommit();
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' && event.key !== 'Escape') return;
            event.preventDefault();
            skipNextTitleBlur.current = true;
            if (event.key === 'Enter') void onTitleCommit();
            else onTitleCancel();
            event.currentTarget.blur();
          }}
        />
      </div>
      {simulationControls}
      <span
        className={'robotics-header-status is-' + statusKind}
        role="status"
        aria-live="polite"
        title={statusDetail ?? statusLabel}
      >
        {statusKind === 'saved' && (
          <StudioIcon name="check" width={14} height={14} className="studio-save-check" />
        )}
        {statusLabel}
      </span>
      <button
        type="button"
        className="studio-project-help"
        aria-label="Справка по робототехнике"
        title="Справка по робототехнике"
        aria-haspopup="dialog"
        onClick={() => help.current?.showModal()}
      >
        <StudioIcon name="help" />
      </button>
      <dialog ref={help} className="studio-project-guide" aria-label="Справка по робототехнике">
        <form method="dialog">
          <strong>Первый запуск робота</strong>
          <button type="submit" aria-label="Закрыть справку">
            ×
          </button>
        </form>
        <ol>
          <li>В разделе «Робот» выберите готовую модель или создайте свою на шасси TT или N20.</li>
          <li>
            На поле выберите предмет и укажите место для него. Для поворота камеры удерживайте
            правую кнопку мыши. Колесо меняет масштаб.
          </li>
          <li>
            В разделе «Код» выберите блоки, Python или C++. Манипулятору можно также задать
            последовательность поз. Текстовый редактор выполняет учебные команды симулятора.
            Перетащите команду из справочника в программу или начните вводить её название.
          </li>
          <li>
            Нажмите «Запуск». Кнопка паузы останавливает время, а «Сброс» возвращает робота и
            предметы в исходное положение.
          </li>
        </ol>
        <p>Для изменения скорости нажмите на показатель времени и скорости рядом со сбросом.</p>
        <div className="studio-display-report">
          <b>Если пропало поле или модель</b>
          <p>
            Сохраните сведения о режиме 3D и размерах окон. В файле нет кода, проекта или данных
            профиля. Файл остаётся у вас.
          </p>
          <button type="button" onClick={() => saveStudioDiagnostics(help.current)}>
            Скачать диагностику 3D
          </button>
        </div>
      </dialog>
      <button
        type="button"
        className={'robotics-header-save is-' + statusKind}
        data-save-state={statusKind}
        disabled={
          navigation ? navigation.disabled || statusKind !== 'error' : statusKind === 'saving'
        }
        onClick={onSave}
        aria-label="Сохранить"
        title={
          navigation && statusKind !== 'error'
            ? 'Автосохранение раз в минуту. Сохранить сейчас — Ctrl+S или ⌘S'
            : statusDetail
              ? statusLabel + ': ' + statusDetail
              : statusLabel
        }
      >
        <SaveIcon />
        <span>{statusKind === 'saving' ? 'Сохраняем…' : 'Сохранить'}</span>
      </button>
      <div
        className="robotics-header-notice"
        data-testid="robotics-notice"
        data-drive-off={notices.length === 1 && notices[0] === DRIVE_OFF}
        role="status"
        aria-live="polite"
        hidden={notices.length === 0}
      >
        {notices.length > 0 ? (
          <details className="robotics-header-notice-details">
            <summary title={notices.join(' · ')} aria-label="Уведомления робототехники">
              <span className="robotics-header-notice-icon" aria-hidden="true">
                {notices.length === 1 && notices[0] === DRIVE_OFF ? 'i' : '!'}
              </span>
              <span className="robotics-header-notice-caption">{notices[0]}</span>
            </summary>
            <div className="robotics-header-notice-panel">
              {notices.map((message) => (
                <p key={message}>{message}</p>
              ))}
            </div>
          </details>
        ) : null}
      </div>
      <div className="robotics-header-controls">
        {tabs}
        {avatar || onOpenSaved ? (
          <details className="robotics-header-menu robotics-header-profile">
            <summary
              aria-label="Настройки пользователя"
              title={avatar?.title ?? 'Локальный профиль'}
            >
              <StudioIcon name="more" className="studio-menu-mark" />
              {avatar ? (
                <EditorAvatar avatar={avatar} className="workbench-avatar robotics-header-avatar" />
              ) : (
                <span className="robotics-header-avatar robotics-header-guest" aria-hidden="true">
                  <StudioIcon name="user" width={18} height={18} />
                </span>
              )}
            </summary>
            <div className="robotics-header-menu-panel" role="group" aria-label="Действия проекта">
              {onOpenSaved && (
                <button
                  type="button"
                  disabled={!canOpenSaved}
                  onClick={(event) => {
                    event.currentTarget.closest('details')?.removeAttribute('open');
                    onOpenSaved();
                  }}
                >
                  Открыть сохранённый проект
                </button>
              )}
              <button
                type="button"
                className="studio-help-in-menu"
                aria-haspopup="dialog"
                onClick={(event) => {
                  event.currentTarget.closest('details')?.removeAttribute('open');
                  help.current?.showModal();
                }}
              >
                Справка по робототехнике
              </button>
              {navItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={navigation?.disabled}
                  onClick={item.activate}
                >
                  {item.label}
                </button>
              ))}
              {navigation?.onPublish ? (
                <button
                  type="button"
                  className="robotics-header-publish"
                  disabled={navigation.disabled}
                  onClick={navigation.onPublish}
                >
                  Публикация
                </button>
              ) : null}
            </div>
          </details>
        ) : (
          <span className="robotics-header-guest" role="img" aria-label="Локальный профиль">
            <StudioIcon name="user" width={21} height={21} />
          </span>
        )}
      </div>
    </header>
  );
}

function SmallIcon({ name }: { name: 'play' | 'pause' | 'reset' | 'code' | 'save' | 'stop' }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className="robotics-icon">
      {name === 'play' ? <path d="m8 5 11 7-11 7V5Z" fill="currentColor" /> : null}
      {name === 'pause' ? <path d="M7 5v14M17 5v14" stroke="currentColor" strokeWidth="4" /> : null}
      {name === 'stop' ? (
        <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />
      ) : null}
      {name === 'reset' ? (
        <path
          d="M5 9a8 8 0 1 1-.5 5M5 3v6h6"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : null}
      {name === 'code' ? (
        <path
          d="m8 6-6 6 6 6m8-12 6 6-6 6m-3-15-2 18"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : null}
      {name === 'save' ? (
        <path
          d="M5 3h12l4 4v14H3V3h2Zm2 0v7h10V3M7 21v-7h10v7"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
      ) : null}
    </svg>
  );
}

export function RoboticsLab({ initialProject }: { initialProject?: RoboticsProject }) {
  const [seed] = useState(
    () =>
      initialProject ??
      createDefaultRoboticsProject(createRoboticsProgramPreset(DEFAULT_ROBOTICS_PROGRAM_PRESET_ID)),
  );
  const local = useLocalRoboticsProject(seed);
  return <RoboticsWorkspace project={local} />;
}

function readStudioDisclosure(key: string) {
  try {
    return window.localStorage.getItem(key) === 'true';
  } catch {
    return false;
  }
}

/** Studio disclosure preferences belong to this project in the current browser. */
function useStudioDisclosure(projectId: string, name: string) {
  const key = `asa-lab:robotics:layout:${projectId}:${name}`;
  const [value, setValue] = useState(() => readStudioDisclosure(key));
  useLayoutEffect(() => setValue(readStudioDisclosure(key)), [key]);
  function change(next: boolean) {
    setValue(next);
    try {
      window.localStorage.setItem(key, String(next));
    } catch {
      /* The disclosure still works for the current session. */
    }
  }
  return [value, change] as const;
}

/** The same M1 workspace is hosted by either a local or an account project. */
export function RoboticsWorkspace({
  project: local,
  projectId = 'asa-robotics-local-v1',
  allowDistribution = true,
  header,
}: {
  readonly project: RoboticsProjectController;
  readonly projectId?: string;
  readonly allowDistribution?: boolean;
  readonly header?: (
    tabs: ReactNode,
    notices: readonly string[],
    simulationControls: ReactNode,
  ) => ReactNode;
}) {
  const [section, setSection] = useState<Section>('field');
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const [sideWidth, setSideWidth] = useState(() => {
    try {
      const saved = Number(window.localStorage.getItem(ROBOTICS_SIDE_STORAGE_KEY));
      return roboticsSideWidth(saved > 0 ? saved : 264, window.innerWidth);
    } catch {
      return roboticsSideWidth(264, window.innerWidth);
    }
  });
  const [editorPreference, setEditorPreference] = useState(() => {
    try {
      const saved = Number(window.localStorage.getItem(ROBOTICS_EDITOR_STORAGE_KEY));
      return Number.isFinite(saved) && saved >= ROBOTICS_EDITOR_MIN ? Math.min(1440, saved) : 0;
    } catch {
      return 0;
    }
  });
  const [observationPreference, setObservationPreference] = useState(() => {
    try {
      const saved = Number(window.localStorage.getItem(ROBOTICS_OBSERVATION_STORAGE_KEY));
      if (Number.isFinite(saved) && saved >= ROBOTICS_OBSERVATION_MIN)
        return Math.min(saved, ROBOTICS_OBSERVATION_MAX);
    } catch {
      /* The local preference is optional. */
    }
    return 240;
  });
  const [observationSubject, setObservationSubject] = useState<'both' | 'field' | 'robot'>('both');
  const [observerOpen, setObserverOpen] = useState(true);
  const [mobileMonitor, setMobileMonitor] = useState(false);
  const [monitorReversed, setMonitorReversed] = useState(false);
  const [monitorFocus, setMonitorFocus] = useState<'both' | 'program' | 'model'>('both');
  const [fieldMonitor, setFieldMonitor] = useState<'program' | 'circuit'>('program');
  const [toolsHost, setToolsHost] = useState<HTMLDivElement | null>(null);
  const [robotViewport, setRobotViewport] = useState<HTMLDivElement | null>(null);
  const [fieldViewport, setFieldViewport] = useState<HTMLDivElement | null>(null);
  const [observerRatio, setObserverRatio] = useState(60);
  const rowDrag = useRef<{ pointerId: number; top: number; height: number } | null>(null);
  const [workspaceWidth, setWorkspaceWidth] = useState(window.innerWidth);
  const [compactLayout, setCompactLayout] = useState(() => window.innerWidth <= 760);
  const electronicsObserver = section === 'electronics';
  const split = electronicsObserver || section === 'program';
  const studioDrive = local.robotProject.studioDrive;
  const simple = studioDrive?.active === true;
  // The program executor does not determine the field, model or linked views.
  // Legacy circuit-only documents have no Studio assembly to edit.
  const hasStudio = Boolean(studioDrive || local.robotProject.studioAssembly);
  const [precisionField, setPrecisionField] = useStudioDisclosure(projectId, 'precision-field');
  // Strict snapping and the ruler are a field preference. Keep the same
  // tools across both executors and when the field moves into an observer.
  const detailed = hasStudio && precisionField && section !== 'robot';
  const studio = hasStudio && !detailed;
  const studioLayout = studio && (!split || simple);
  const arduinoProgram = hasStudio && !simple && section === 'program';
  const [sidebarHost, setSidebarHost] = useState<HTMLDivElement | null>(null);
  const [studioCompact, setStudioCompact] = useState(() => window.innerWidth <= 900);
  const simpleProgram = simple && section === 'program';
  const mobileProgram = studio && section === 'program' && studioCompact;
  const mobileField = section === 'field' && studioCompact;
  const [previewOpen, setPreviewOpen] = useStudioDisclosure(projectId, 'mobile-program-field');
  const [previewRobot, setPreviewRobot] = useStudioDisclosure(projectId, 'mobile-program-robot');
  const monitors = useObservationPair(projectId, section, studioCompact);
  const mobileBoth = mobileProgram && previewOpen && previewRobot && !monitors.only;
  const [dockCollapsed, setDockCollapsed] = useStudioDisclosure(projectId, 'mobile-field-folded');
  const previewToggle = useRef<HTMLButtonElement>(null);
  const compactSplit = studio ? mobileProgram : split && workspaceWidth < 1024;
  const [pane, setPane] = useState<'editor' | 'field'>('editor');
  const paneLayout = useRef({ section, pane, compactSplit, observationSubject });
  paneLayout.current = { section, pane, compactSplit, observationSubject };
  const [shortcutOwner, setShortcutOwner] = useState<'editor' | 'field' | 'none'>('none');
  const [codeDrawerOpen, setCodeDrawerOpen] = useState(false);
  const codeDrawerVisible = section === 'electronics' && codeDrawerOpen && !simple;
  const editorVisible = split && (mobileProgram || !compactSplit || pane === 'editor');
  const observationVisible = mobileProgram
    ? previewOpen
    : split && (compactSplit ? pane === 'field' : observerOpen);
  const narrowObserver = studio ? studioCompact : workspaceWidth < 1024;
  const sideVisible =
    studio && studioCompact && !mobileProgram
      ? mobileMonitor
      : split
        ? observationVisible
        : narrowObserver
          ? mobileMonitor
          : observerOpen;
  function watch(kind: Observation) {
    if (!studio || !sideVisible) return undefined;
    if (monitors.only) return monitors.only === kind ? 'only' : undefined;
    const idx = monitors.pair.indexOf(kind);
    return idx < 0
      ? undefined
      : mobileProgram && !mobileBoth
        ? idx === 0
          ? 'only'
          : undefined
        : idx === 0
          ? 'upper'
          : 'lower';
  }
  // Studio uses one live field in the editor and every linked view. Recreating
  // a mini scene on every visit exhausts the browser's WebGL context pool.
  const robotObserver = studio && section === 'robot';
  const fieldVisible = studio
    ? section === 'field' || !!watch('field')
    : section === 'field' ||
      (robotObserver && sideVisible) ||
      (observationVisible && (mobileProgram || observationSubject !== 'robot'));
  const robotVisible = studio
    ? section === 'robot' || !!watch('robot')
    : mobileBoth ||
      section === 'robot' ||
      (!mobileProgram && sideVisible && (!split || observationSubject !== 'field'));
  const editorMaximum = Math.max(ROBOTICS_EDITOR_MIN, workspaceWidth - ROBOTICS_FIELD_MIN);
  const editorWidth = Math.max(
    ROBOTICS_EDITOR_MIN,
    Math.min(
      editorMaximum,
      editorPreference || Math.round((workspaceWidth - (studio ? 16 : 0)) * 0.615),
    ),
  );
  const observationMaximum = Math.max(
    ROBOTICS_OBSERVATION_MIN,
    Math.min(ROBOTICS_OBSERVATION_MAX, workspaceWidth - ROBOTICS_FIELD_MIN),
  );
  const observationWidth = Math.min(observationPreference, observationMaximum);
  const dedicatedObserver = electronicsObserver;
  const paneWidth = dedicatedObserver
    ? observationWidth
    : section === 'program'
      ? editorWidth
      : sideWidth;
  const panels = useStudioPanels(workspaceWidth, sideVisible ? paneWidth : 0);
  const compactWiring = studio && simple && electronicsObserver && studioCompact;
  const wiringVisible = panels.open && !(compactWiring && mobileMonitor);
  const paneMinimum = dedicatedObserver
    ? ROBOTICS_OBSERVATION_MIN
    : section === 'program'
      ? ROBOTICS_EDITOR_MIN
      : ROBOTICS_SIDE_MIN;
  const paneMaximum = dedicatedObserver
    ? observationMaximum
    : section === 'program'
      ? editorMaximum
      : Math.max(ROBOTICS_SIDE_MIN, Math.min(ROBOTICS_SIDE_MAX, Math.floor(workspaceWidth / 2)));
  const sideDragRef = useRef<{ pointerId: number; clientX: number; width: number } | null>(null);
  const separatorRef = useRef<HTMLDivElement>(null);
  const circuitPointer = useRef<{ target: SVGSVGElement; id: number; type: string } | null>(null);
  function cancelCircuitGesture(): void {
    const owned = circuitPointer.current;
    circuitPointer.current = null;
    if (!owned) return;
    // Notify the real Stage lifecycle, including its local vertex press and
    // native controller draft. This is cancellation, never a synthetic move/up.
    const event =
      typeof PointerEvent === 'function'
        ? new PointerEvent('pointercancel', {
            bubbles: true,
            pointerId: owned.id,
            pointerType: owned.type,
          })
        : Object.defineProperties(new Event('pointercancel', { bubbles: true }), {
            pointerId: { value: owned.id },
            pointerType: { value: owned.type },
          });
    owned.target.dispatchEvent(event);
  }
  function beginCircuitPointer(event: ReactPointerEvent<HTMLElement>) {
    ownPane('editor');
    const target = event.target as Element;
    if (target.closest('[data-testid="ultrasonic-target"]')) return;
    const svg = target.closest<SVGSVGElement>('svg.workbench-canvas');
    if (svg) circuitPointer.current = { target: svg, id: event.pointerId, type: event.pointerType };
  }
  function finishCircuitPointer(event: ReactPointerEvent<HTMLElement>) {
    if (circuitPointer.current?.id === event.pointerId) circuitPointer.current = null;
  }
  function loseCircuitPointer(event: ReactPointerEvent<HTMLElement>) {
    if (circuitPointer.current?.id === event.pointerId) cancelCircuitGesture();
  }
  const fieldPanelRef = useRef<HTMLElement>(null);
  const robotPanelRef = useRef<HTMLElement>(null);
  const lastPaneFocus = useRef<Partial<Record<'editor' | 'field', HTMLElement>>>({});
  function updateSideWidth(value: number): void {
    const width = Math.max(paneMinimum, Math.min(paneMaximum, Math.round(value)));
    if (dedicatedObserver) setObservationPreference(width);
    else if (section === 'program') setEditorPreference(width);
    else setSideWidth(width);
  }
  function cancelSideDrag(): void {
    const current = sideDragRef.current;
    sideDragRef.current = null;
    if (current && separatorRef.current?.hasPointerCapture?.(current.pointerId))
      separatorRef.current.releasePointerCapture(current.pointerId);
  }
  function sidePointerDown(event: ReactPointerEvent<HTMLDivElement>): void {
    if (event.button !== 0 || (split ? compactSplit : compactLayout)) return;
    setShortcutOwner('none');
    cancelCircuitGesture();
    controllerRef.current.cancelFamilyPlacement();
    sideDragRef.current = { pointerId: event.pointerId, clientX: event.clientX, width: paneWidth };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  }
  function sidePointerMove(event: ReactPointerEvent<HTMLDivElement>): void {
    const drag = sideDragRef.current;
    if (drag?.pointerId !== event.pointerId) return;
    updateSideWidth(drag.width + (section === 'program' ? -1 : 1) * (event.clientX - drag.clientX));
  }
  function sidePointerEnd(event: ReactPointerEvent<HTMLDivElement>): void {
    if (sideDragRef.current?.pointerId === event.pointerId) cancelSideDrag();
  }
  function sideKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    const step = event.shiftKey ? 40 : 16;
    const next =
      event.key === 'ArrowLeft'
        ? paneWidth - step
        : event.key === 'ArrowRight'
          ? paneWidth + step
          : event.key === 'Home'
            ? paneMinimum
            : event.key === 'End'
              ? paneMaximum
              : null;
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    updateSideWidth(next);
  }
  useEffect(() => {
    try {
      window.localStorage.setItem(ROBOTICS_SIDE_STORAGE_KEY, String(sideWidth));
    } catch {
      /* The local preference is optional. */
    }
  }, [sideWidth]);
  useEffect(() => {
    try {
      if (editorPreference > 0)
        window.localStorage.setItem(ROBOTICS_EDITOR_STORAGE_KEY, String(editorPreference));
      else window.localStorage.removeItem(ROBOTICS_EDITOR_STORAGE_KEY);
    } catch {
      /* A narrow viewport never replaces the desktop preference. */
    }
  }, [editorPreference]);
  useEffect(() => {
    try {
      window.localStorage.setItem(ROBOTICS_OBSERVATION_STORAGE_KEY, String(observationPreference));
    } catch {
      /* A narrow viewport never replaces the desktop preference. */
    }
  }, [observationPreference]);
  useLayoutEffect(() => {
    let measuredWidth = workspaceRef.current?.clientWidth || window.innerWidth;
    const measure = () => {
      const width = workspaceRef.current?.clientWidth || window.innerWidth;
      if (width === measuredWidth) return;
      measuredWidth = width;
      setWorkspaceWidth(width);
      setSideWidth((current) => roboticsSideWidth(current, width));
      cancelSideDrag();
      cancelCircuitGesture();
    };
    setWorkspaceWidth(measuredWidth);
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    if (workspaceRef.current) observer?.observe(workspaceRef.current);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      cancelSideDrag();
    };
  }, []);
  const controller = useElectronicsWorkbenchHost(projectId, local.host, {
    ...WORKBENCH_OPTIONS,
    keyboardShortcutsEnabled:
      !simple &&
      section === 'electronics' &&
      editorVisible &&
      !codeDrawerVisible &&
      shortcutOwner === 'editor',
  });
  const controllerRef = useRef(controller);
  controllerRef.current = controller;
  const observation = useCommittedObservation(controller.nativeOpticalPresentation);
  const pace = useSyncExternalStore(
    controller.simulationPacing.subscribe,
    controller.simulationPacing.read,
    controller.simulationPacing.read,
  );
  const sourceWorld = local.fieldProject.world;
  const [servoDraft, previewServo] = useState<number>();
  useEffect(
    () => previewServo(undefined),
    [section, sourceWorld, local.robotProject.studioAssembly],
  );
  const dynamics = useMemo(() => projectDrive(local.robotProject), [local.robotProject]);
  const mechanical = useMemo(() => isMechanical(local.robotProject), [local.robotProject]);
  const selected = local.robotProject.studioAssembly?.selected;
  // The TT and N20 wiring diagram is available independently of the program executor.
  const showHardware = mechanical && selected !== 'user' && selected !== 'round';
  const arm = mechanical && selected?.startsWith('arm-');
  const armProgram = useMemo(
    () => armEditor(local.robotProject.studioAssembly, studioDrive),
    [local.robotProject.studioAssembly, studioDrive],
  );
  const [commandsOpen, setCommandsOpen] = useState(!studioCompact);
  const [codeTool, setCodeTool] = useState<'reference' | null>(null);
  const lineRover =
    selected === 'user' || selected === 'round'
      ? local.robotProject.studioAssembly?.rovers?.[selected]
      : undefined;
  const rear = rearLineCount(sourceWorld, local.robotProject.studioAssembly);
  const lineCount = arm
    ? 0
    : selected === 'ev3'
      ? local.robotProject.studioAssembly?.ev3S2 === false
        ? 1
        : 2
      : lineRover?.parts?.lineSensor === null
        ? 0
        : (lineRover?.lineSensorCount ?? 2);
  const isBlocks = arm ? !!armProgram?.graph : studioDrive?.mode === 'blocks';
  useLayoutEffect(() => {
    setCommandsOpen(isBlocks && !studioCompact);
    setCodeTool(null);
  }, [isBlocks, studioCompact, studioDrive?.mode, selected, armProgram?.mode]);
  const ping =
    local.host.document?.components.find((c) => c.id === sourceWorld.bindings.distanceSensorId)
      ?.componentTypeId === 'ultrasonic-sensor';
  const [worldState, setWorldState] = useState(() => createRoboticsWorldState(sourceWorld));
  const worldRef = useRef(worldState);
  useLayoutEffect(
    () => local.registerExperiment(() => worldRef.current),
    [local.registerExperiment],
  );
  const modelClock = useMemo(() => {
    let time = 0;
    const subscriptions = new Set<() => void>();
    return {
      readClock: () => time,
      subscribeClock(callback: () => void) {
        subscriptions.add(callback);
        return () => {
          subscriptions.delete(callback);
        };
      },
      commit(next: number) {
        time = next;
        subscriptions.forEach((callback) => callback());
      },
    };
  }, []);
  useLayoutEffect(
    () => modelClock.commit(worldState.atMicroseconds),
    [modelClock, worldState.atMicroseconds],
  );
  const runtimeRef = useRef<RoboticsRuntime | null>(null);
  if (!runtimeRef.current)
    runtimeRef.current = createRoboticsRuntime(
      sourceWorld,
      dynamics?.model,
      dynamics,
      undefined,
      local.fieldProject.studioAssembly?.ev3S2,
    );
  const processedObservation = useRef<typeof observation>(null);
  const lastSensorAt = useRef(0);
  const [haltReason, setHaltReason] = useState<string | null>(null);
  const haltedRef = useRef<string | null>(null);
  const [lastCommand, setLastCommand] = useState<string | null>(null);
  const selectedRateRef = useRef(1);
  const display = useFieldDisplay(projectId);
  const [workbenchGrid, setWorkbenchGrid] = useState(true);
  const showGrid = hasStudio ? display.grid : workbenchGrid;
  const setShowGrid = hasStudio ? display.setGrid : setWorkbenchGrid;
  const codeOpen = editorVisible && (section === 'program' || codeDrawerVisible);
  const [codeMounted, setCodeMounted] = useState(false);
  const [codeWidth, setCodeWidth] = useState(() =>
    Math.max(320, Math.min(1456, window.innerWidth - 74)),
  );
  const [codeHeight, setCodeHeight] = useState(70);
  const programHandle = useRef<ArduinoCodePanelHandle | null>(null);
  const simpleHandle = useRef<StudioDrivePanelHandle | null>(null);
  const [blockEdits, setBlockEdits] = useState({ canUndo: false, canRedo: false });
  const updateBlockHistory = useCallback((canUndo: boolean, canRedo: boolean) => {
    setBlockEdits((prev) =>
      prev.canUndo === canUndo && prev.canRedo === canRedo ? prev : { canUndo, canRedo },
    );
  }, []);
  const flushRef = useRef(flushProgram);
  flushRef.current = flushProgram;
  useLayoutEffect(() => {
    const release = local.registerProgramFlush(() => flushRef.current());
    return () => {
      flushRef.current();
      release();
    };
  }, [local.registerProgramFlush]);
  const [chosenProgramPreset, setChosenProgramPreset] = useState<{
    id: RoboticsProgramPresetId;
    revision: number;
  } | null>(null);
  const programPreset =
    chosenProgramPreset?.revision === local.programRevision ? chosenProgramPreset.id : '';
  const stageHostRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<Partial<Record<Section, HTMLButtonElement | null>>>({});
  const codeHostRef = useRef<HTMLDivElement | null>(null);
  const fittedCircuitRevision = useRef<string | null>(null);
  const revealedProgramRevision = useRef<number | null>(null);
  const previousRun = useRef(false);
  // A new sketch starts at zero while the experiment clock continues.
  const arduinoOrigin = useRef(0);
  const previousAssembly = useRef(local.fieldProject.studioAssembly);
  const previousMechanical = useRef(mechanical);
  const previousWorld = useRef(sourceWorld);
  const previousDynamics = useRef(dynamics);

  const resetWorld = useCallback(() => {
    const current = local.getFieldProject();
    // Build the resting field and the runtime for Arduino observations.
    // The Studio interpreter is independent of the retained mechanical scene.
    const build = projectDrive(current);
    const model =
      build?.model ??
      (current.studioDrive?.active && current.studioAssembly?.selected === 'user'
        ? 'user'
        : undefined);
    runtimeRef.current = createRoboticsRuntime(
      current.world,
      model,
      build,
      undefined,
      current.studioAssembly?.ev3S2,
    );
    const next = runtimeRef.current.read();
    worldRef.current = next;
    arduinoOrigin.current = 0;
    processedObservation.current = null;
    lastSensorAt.current = 0;
    haltedRef.current = null;
    setWorldState(next);
    setHaltReason(null);
    setLastCommand(null);
  }, [local.getFieldProject]);

  useLayoutEffect(() => {
    const changed =
      previousWorld.current !== sourceWorld ||
      previousDynamics.current !== dynamics ||
      previousAssembly.current !== local.fieldProject.studioAssembly ||
      previousMechanical.current !== mechanical;
    if (changed) resetWorld();
    else if (!mechanical && previousRun.current && !controller.simulationRunning) {
      const standing = runtimeRef.current!.stopDrive();
      worldRef.current = standing;
      setWorldState(standing);
      setLastCommand(null);
    }
    if (!mechanical && controller.simulationRunning && !previousRun.current) {
      if (haltedRef.current) resetWorld();
      arduinoOrigin.current = worldRef.current.atMicroseconds;
      lastSensorAt.current = arduinoOrigin.current;
    }
    previousRun.current = controller.simulationRunning;
    previousWorld.current = sourceWorld;
    previousDynamics.current = dynamics;
    previousAssembly.current = local.fieldProject.studioAssembly;
    previousMechanical.current = mechanical;
  }, [
    controller.simulationRunning,
    sourceWorld,
    resetWorld,
    dynamics,
    local.fieldProject.studioAssembly,
    mechanical,
  ]);

  useEffect(() => {
    // Establish the requested pace after the shared passive run lifecycle has
    // installed its command receiver. A previous paused presenter keeps rate 0
    // through Reset; setting 1 before that receiver exists cannot resume it.
    if (controller.simulationRunning)
      controllerRef.current.setSimulationRate(selectedRateRef.current);
  }, [controller.simulationRunning]);

  useEffect(() => {
    const resized = () => {
      setCompactLayout(window.innerWidth <= 760);
      setStudioCompact(window.innerWidth <= 900);
    };
    window.addEventListener('resize', resized);
    return () => window.removeEventListener('resize', resized);
  }, []);
  useEffect(() => {
    if (compactLayout) controllerRef.current.setLibraryOpen(false);
  }, [compactLayout]);

  const showCircuitPreview =
    studio && !showHardware && sideVisible && section !== 'electronics' && !!watch('electronics');
  const stageController = useRobotCircuitFit(
    controllerRef,
    fittedCircuitRevision,
    !simple && electronicsObserver && !mechanical && editorVisible && !codeDrawerVisible
      ? `${local.openRevision}:${selected ?? 'legacy'}`
      : null,
    showCircuitPreview || (simple && electronicsObserver && editorVisible && !showHardware),
  );

  const halt = useCallback((message: string) => {
    if (haltedRef.current) return;
    haltedRef.current = message;
    setHaltReason(message);
    if (controllerRef.current.simulationRunning) controllerRef.current.setSimulationRate(0);
  }, []);

  useEffect(() => {
    const current = controllerRef.current;
    if (!current.simulationRunning || current.simulationStatus !== 'running' || !observation)
      return;
    if (processedObservation.current === observation) return;
    let time = arduinoOrigin.current + observation.frame.atMicroseconds;
    // The shared Arduino reset starts a new canonical generation at zero.
    if (time < worldRef.current.atMicroseconds) {
      resetWorld();
      time = observation.frame.atMicroseconds;
    }
    processedObservation.current = observation;
    if (haltedRef.current) return;
    const result = observation.result;
    if (!result.solved || result.status !== 'solved' || result.quality?.passed !== true) {
      halt('Расчёт схемы не дал достоверного результата. Проверьте электронику и сбросьте запуск.');
      return;
    }
    const bindings = sourceWorld.bindings;
    const leftRpm = result.components.find(
      (part) => part.componentId === bindings.leftMotorId,
    )?.outputRpm;
    const rightRpm = result.components.find(
      (part) => part.componentId === bindings.rightMotorId,
    )?.outputRpm;
    if (
      leftRpm === undefined ||
      rightRpm === undefined ||
      !Number.isFinite(leftRpm) ||
      !Number.isFinite(rightRpm)
    ) {
      halt('Нет достоверных оборотов одного из двигателей. Проверьте схему и привязки робота.');
      return;
    }
    const next = runtimeRef.current!.advance({
      atMicroseconds: time,
      leftRpm,
      rightRpm,
    });
    worldRef.current = next;
    setWorldState(next);
    if (next.haltReason) {
      halt(next.haltReason);
      return;
    }
    // Sampling follows only committed source time. A pause may finish one
    // committed presentation frame, but must not create another sensor input.
    if (
      pace.phase !== 'running' ||
      time - lastSensorAt.current < ROBOTICS_SENSOR_INTERVAL_MICROSECONDS
    )
      return;
    const measured = measureRoboticsDistance(
      sourceWorld,
      next.pose,
      next.balls,
      next.bodies,
      dynamics?.rangeHeight,
      next.chassis,
      simple,
    );
    if (measured.status !== 'ok' && measured.status !== 'no-echo') {
      halt(measured.message);
      return;
    }
    const rangeError = ping && pingRangeError(measured);
    if (rangeError) {
      halt(rangeError);
      return;
    }
    const accepted =
      !ping && local.robotProject.schemaVersion === 3
        ? current.setRuntimeHcSr04EnvironmentSample(
            bindings.distanceSensorId,
            measured.status === 'ok'
              ? { kind: 'echo', distanceMeters: measured.distanceMeters }
              : { kind: 'no-echo' },
          )
        : measured.status === 'ok' &&
          current.setRuntimeSensorDistance(bindings.distanceSensorId, measured.distanceMeters);
    if (!accepted) {
      halt('Не удалось передать расстояние датчику. Проверьте схему и сбросьте запуск.');
      return;
    }
    lastSensorAt.current = time;
  }, [
    observation,
    controller.simulationRunning,
    controller.simulationStatus,
    sourceWorld,
    dynamics,
    simple,
    pace.phase,
    halt,
    resetWorld,
    local.robotProject.schemaVersion,
    ping,
  ]);

  const budget = controller.runtimeInputBudget;
  useEffect(() => {
    if (
      controller.simulationRunning &&
      controller.simulationStatus === 'running' &&
      budget?.exhausted
    )
      halt(
        'Достигнут лимит вводов этого запуска. Нажмите «Сбросить», чтобы начать новую демонстрацию.',
      );
  }, [budget?.exhausted, controller.simulationRunning, controller.simulationStatus, halt]);

  const sensorAssembly = local.robotProject.studioAssembly;
  const circuitPing = simple ? undefined : ping;
  const distance = useMemo(
    () =>
      studioRangeReading(
        sensorAssembly,
        measureRoboticsDistance(
          sourceWorld,
          worldState.pose,
          worldState.balls,
          worldState.bodies,
          rangeMount(sensorAssembly, dynamics),
          worldState.chassis,
          circuitPing === undefined,
        ),
        circuitPing,
      ),
    [
      sourceWorld,
      dynamics,
      worldState.chassis,
      worldState.pose,
      worldState.balls,
      worldState.bodies,
      sensorAssembly,
      circuitPing,
    ],
  );
  const displayedProject = useMemo(
    () =>
      simple && local.host.document
        ? { ...local.fieldProject, circuit: local.host.document }
        : local.fieldProject,
    [simple, local.fieldProject, local.host.document],
  );
  const mechanicalRun = useMechanicalPlayback(
    controller.simulationPacing,
    local.lockAssembly,
    setWorldState,
    halt,
    local.fieldProject,
  );
  const shownAssembly =
    mechanicalRun.pose ??
    displayedProject.studioAssembly ??
    (simple ? DEFAULT_STUDIO_ASSEMBLY : undefined);
  const fieldAssembly = useMemo(
    () =>
      servoDraft === undefined || shownAssembly?.selected !== 'user'
        ? shownAssembly
        : {
            ...shownAssembly,
            rovers: {
              ...shownAssembly.rovers,
              user: { ...shownAssembly.rovers?.user, servoAngle: servoDraft },
            },
          },
    [servoDraft, shownAssembly],
  );
  const motionError = useMemo(
    () => (mechanical ? mechanicalError(local.fieldProject) : null),
    [mechanical, local.fieldProject],
  );
  const bindingError = useMemo(
    () =>
      mechanical
        ? motionError
        : (local.studioDriveError ?? validateRoboticsBindings(displayedProject)),
    [mechanical, motionError, local.studioDriveError, displayedProject],
  );
  const running = controller.simulationRunning || mechanicalRun.active;
  const starting = running && controller.simulationStatus === 'starting';
  const paused = running && pace.phase === 'paused';
  const pausing = running && pace.phase === 'pausing';
  const playing = running && !starting && !paused && !pausing && !haltReason;
  const audio = useFieldAudio(worldState, studio && playing, controller.setNotice);
  const primaryLabel = !running ? 'Запустить' : starting ? 'Запускается…' : 'Остановить';
  const rotation = worldState.chassis?.rotation;
  const tipped = rotation && 1 - 2 * (rotation[0] ** 2 + rotation[1] ** 2) < 0.5;
  const recoverChassis =
    tipped &&
    !arm &&
    !haltReason &&
    sourceWorld.physicsProfile === 'rigid-body-3d-v1' &&
    (mechanical || runtimeRef.current?.rightRobot)
      ? () => {
          try {
            controller.setNotice(null);
            if (mechanical) mechanicalRun.rightRobot();
            else {
              const upright = runtimeRef.current!.rightRobot!();
              worldRef.current = upright;
              setWorldState(upright);
            }
          } catch (error) {
            controller.setNotice(
              error instanceof Error ? error.message : 'Не удалось поставить робота на колёса.',
            );
          }
        }
      : undefined;
  const driveOff = !simple && driveSwitchOpen(controller);
  const messages = [
    ...new Set(
      [
        driveOff ? null : controller.simulationMessage?.text,
        haltReason,
        bindingError,
        controller.notice,
        driveOff ? DRIVE_OFF : null,
      ].filter((message): message is string => Boolean(message)),
    ),
  ];
  if (
    !simple &&
    messages.some((message) => message.includes('нет сигнала на EN')) &&
    ['ENA', 'ENB'].every((channel, index) =>
      local.robotProject.circuit.connections.some(
        ({ from, to }) =>
          from.componentId === sourceWorld.bindings.boardId &&
          from.terminal === 'd' + (5 + index) &&
          to.componentId === 'studio-l298n' &&
          to.terminal === channel,
      ),
    )
  ) {
    messages.unshift('Для L298N задайте в setup() выходы pinMode(5, OUTPUT) и pinMode(6, OUTPUT).');
  }
  const pushBall = canTestPusher(local.robotProject)
    ? () => {
        if (running) return;
        try {
          if (haltedRef.current) {
            mechanicalRun.reset();
            resetWorld();
          }
          controller.setNotice(null);
          mechanicalRun.start(local.getFieldProject(), selectedRateRef.current, true);
        } catch (error) {
          controller.setNotice(
            error instanceof Error ? error.message : 'Не удалось запустить толкатель.',
          );
        }
      }
    : undefined;
  function primaryAction() {
    if (!running) {
      flushProgram();
      controller.cancelFamilyPlacement();
      const project = local.getFieldProject();
      if (isMechanical(project)) {
        try {
          if (haltedRef.current) {
            mechanicalRun.reset();
            resetWorld();
          }
          controller.setNotice(null);
          mechanicalRun.start(project, selectedRateRef.current);
        } catch (reason) {
          controller.setNotice(reason instanceof Error ? reason.message : 'Выберите программу.');
        }
        return;
      }
      const error = project.studioDrive?.active
        ? local.getCurrentStudioDriveError()
        : validateRoboticsBindings(project);
      if (error) {
        controller.setNotice(error);
        return;
      }
      controller.setSimulationRate(selectedRateRef.current);
      void controller.toggleSimulation();
    } else if (mechanicalRun.active) {
      mechanicalRun.stop();
    } else void controller.toggleSimulation();
  }
  function togglePause() {
    if (!running || starting || pausing || haltReason) return;
    changeRate(paused ? pace.lastNonZero : 0);
  }
  function changeRate(rate: number) {
    // A terminal halt freezes robot physics and Arduino execution together.
    // Never let the speed menu resume Arduino while the robot is still halted.
    if (haltedRef.current || haltReason) return;
    if (rate > 0) selectedRateRef.current = rate;
    if (mechanicalRun.active || mechanical) {
      controller.simulationPacing.request(rate);
      if (!rate) controller.simulationPacing.settlePause();
    } else controller.setSimulationRate(rate);
  }
  function returnToStart() {
    const candidate = restartRoboticsCourse(local.robotProject.world, worldState);
    if (!candidate.ok) {
      controller.setNotice('Нельзя вернуть робота на старт. ' + candidate.message);
      return;
    }
    try {
      local.restoreField(candidate.world);
    } catch (reason) {
      controller.setNotice(
        reason instanceof Error ? reason.message : 'Нельзя вернуть робота на старт.',
      );
      return;
    }
    mechanicalRun.reset();
    controller.resetSimulation();
    resetWorld();
  }
  function reset() {
    local.restoreField();
    mechanicalRun.reset();
    controller.resetSimulation();
    resetWorld();
  }
  function sendCommand(command: 'F' | 'L' | 'R' | 'S', label: string) {
    if (!running || starting || pace.phase !== 'running' || haltedRef.current) return;
    controller.sendArduinoSerialRx(sourceWorld.bindings.boardId, command);
    setLastCommand(label);
  }
  function flushProgram() {
    if (local.getProgramRevision() !== local.programRevision) return;
    if (local.getCurrentProject().studioDrive?.active) simpleHandle.current?.flush();
    else programHandle.current?.flushPendingPublication();
  }
  function saveProject() {
    flushProgram();
    void controller.saveNow();
  }
  function openSaved() {
    if (running) return;
    flushProgram();
    if (
      local.hasUnsavedChanges() &&
      !window.confirm('Открыть сохранённый проект? Несохранённые изменения будут заменены.')
    )
      return;
    if (local.openSavedProject()) {
      mechanicalRun.reset();
      setChosenProgramPreset(null);
    }
  }
  function navigate(next: Section) {
    cancelCircuitGesture();
    flushProgram();
    controller.cancelFamilyPlacement();
    cancelSideDrag();
    setShortcutOwner('none');
    setPane('editor');
    setMobileMonitor(false);
    previewServo(undefined);
    if (next === 'program') setCodeMounted(true);
    if (next !== 'electronics') setCodeDrawerOpen(false);
    setSection(next);
    tabRefs.current[next]?.focus();
  }
  function selectProgramLanguage(mode: NonNullable<StudioDriveProgram['mode']> | 'arduino') {
    if (running) return;
    flushProgram();
    cancelCircuitGesture();
    controller.cancelFamilyPlacement();
    setCodeDrawerOpen(false);
    const saved = local.getCurrentProject().studioDrive;
    if (simple !== (mode !== 'arduino')) {
      setPane('editor');
      setShortcutOwner('none');
      setMobileMonitor(false);
      cancelSideDrag();
      previewServo(undefined);
      if (electronicsObserver) controller.setLibraryOpen(mode === 'arduino' && !compactLayout);
    }
    if (mode === 'arduino') {
      if (saved) local.setStudioDrive({ ...saved, active: false });
      return;
    }
    const workspace = saved?.workspace ?? createStudioBlockWorkspace();
    let source = saved?.source ?? '';
    let cppSource = saved?.cppSource;
    if (!saved || (mode === 'python' && saved.pythonEdited === false)) {
      try {
        source = generateStudioSimple(workspace, false);
      } catch {
        return;
      }
    }
    if (mode === 'cpp' && (cppSource === undefined || saved?.cppEdited === false)) {
      try {
        cppSource = generateStudioSimple(workspace, true);
      } catch (error) {
        controller.setNotice(error instanceof Error ? error.message : 'Проверьте блоки программы.');
        return;
      }
    }
    local.setStudioDrive({
      ...(saved ?? { pythonEdited: false }),
      active: true,
      mode,
      source,
      ...(cppSource === undefined
        ? {}
        : { cppSource, cppEdited: saved?.cppEdited ?? saved?.cppSource !== undefined }),
      workspace,
    });
  }
  function chooseProgram(id: RoboticsProgramPresetId) {
    if (running) return;
    flushProgram();
    const metadata = ROBOTICS_PROGRAM_PRESETS.find((candidate) => candidate.id === id);
    if (!metadata) return;
    const current = local.getCurrentProject();
    const board = current.circuit.components.find(
      (part) => part.id === current.world.bindings.boardId,
    );
    if (board?.componentTypeId !== 'arduino-uno') {
      controller.setNotice('Выберите существующую Arduino Uno в разделе «Робот».');
      return;
    }
    const boardName = board.name?.trim() || 'Arduino Uno R3';
    if (
      !window.confirm(
        `Заменить программу платы робота «${boardName}» (${board.id}) примером «${metadata.label}»? Редактор откроет эту плату. Программы других плат, схема и поле сохранятся. Изменение можно отменить.`,
      )
    )
      return;
    const program = createRoboticsProgramPreset(
      id,
      roboticsPresetVariant(current.circuit, current.world.bindings.distanceSensorId),
    );
    local.replaceProgram(() =>
      controller.updateArduinoProgram(board.id, {
        arduinoCodeMode: program.mode,
        arduinoWorkspace: program.workspaceJson,
        arduinoSource: program.source,
        arduinoInputPins: program.inputPins,
      }),
    );
    controller.selectComponent(board.id, false);
    setChosenProgramPreset({ id, revision: local.getProgramRevision() });
    setCodeMounted(true);
  }
  // A publication retained by the previous editor must not overwrite an Undo
  // in the same event or from a pending debounce before its effect is disposed.
  const programController = {
    ...controller,
    updateArduinoProgram: (...args: Parameters<typeof controller.updateArduinoProgram>) => {
      if (
        local.getCurrentProject().studioDrive?.active ||
        local.getProgramRevision() !== local.programRevision
      )
        return;
      controller.updateArduinoProgram(...args);
    },
  };
  useLayoutEffect(() => {
    if (stageHostRef.current)
      stageHostRef.current.inert =
        simple || section !== 'electronics' || !editorVisible || codeDrawerVisible;
    // The catalog starts structural placement; runtime controls in the shared
    // inspector remain available. Keep the real Stage and native leaves visible.
    const library = stageHostRef.current?.querySelector<HTMLElement>('.workbench-library');
    if (library) library.inert = running;
  }, [section, editorVisible, codeDrawerVisible, running, controller.libraryOpen, simple]);
  useLayoutEffect(() => {
    if (simple || !codeOpen || !codeHostRef.current) return;
    const host = codeHostRef.current;
    let frame: number | null = null;
    const measure = () => {
      if (host.clientWidth <= 0) return;
      setCodeWidth(host.clientWidth);
      // Resize the real editor without resetting its selection, scroll or Blockly zoom.
      if (revealedProgramRevision.current !== local.programRevision) {
        if (frame !== null) window.cancelAnimationFrame(frame);
        frame = window.requestAnimationFrame(() => {
          programHandle.current?.revealProgramStart();
          revealedProgramRevision.current = local.programRevision;
        });
      }
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(host);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [codeOpen, local.programRevision, simple]);

  function focusPane(next: 'editor' | 'field') {
    cancelCircuitGesture();
    flushProgram();
    controller.cancelFamilyPlacement();
    cancelSideDrag();
    setShortcutOwner('none');
    setPane(next);
    const fromSection = section;
    requestAnimationFrame(() => {
      const current = paneLayout.current;
      if (current.section !== fromSection || current.pane !== next || !current.compactSplit) return;
      const host =
        next === 'field'
          ? electronicsObserver && current.observationSubject === 'robot'
            ? robotPanelRef.current
            : fieldPanelRef.current
          : section === 'program' || codeDrawerVisible
            ? codeHostRef.current
            : stageHostRef.current;
      if (!host || host.closest('[hidden], [inert]')) return;
      const candidates = host.querySelectorAll<HTMLElement>('textarea, [tabindex="0"], button');
      const usable = (node: HTMLElement) =>
        host.contains(node) &&
        node.getClientRects().length > 0 &&
        !node.closest('[hidden], [inert]') &&
        !node.matches(':disabled, [aria-disabled="true"]');
      const previous = lastPaneFocus.current[next];
      const first = previous && usable(previous) ? previous : [...candidates].find(usable);
      (first ?? host).focus({ preventScroll: true });
    });
  }
  function ownPane(next: 'editor' | 'field', focused?: HTMLElement) {
    if (focused) lastPaneFocus.current[next] = focused;
    setShortcutOwner(next);
    if (next !== 'editor') {
      cancelCircuitGesture();
      controller.cancelFamilyPlacement();
    }
  }
  function fieldKeys(event: ReactKeyboardEvent<HTMLElement>) {
    const target = event.target as HTMLElement;
    if (target.closest('input, textarea, select, [contenteditable="true"]')) return;
    if (
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      ['z', 'y'].includes(event.key.toLowerCase())
    ) {
      event.preventDefault();
      event.stopPropagation();
      if (running) return;
      flushProgram();
      if (event.key.toLowerCase() === 'y' || event.shiftKey) controller.redo();
      else controller.undo();
    }
  }

  const board = local.robotProject.circuit.components.find(
    (part) => part.id === sourceWorld.bindings.boardId,
  );
  const programState = readArduinoProgramState(board?.stateProperties);
  const canCommand = running && !starting && pace.phase === 'running' && !haltReason;

  // Educational example replacement is optional, not a simulation parameter.
  // Keep it behind an explicit menu in the native Arduino toolbar.
  const codeAccessory = (
    <details
      className="robotics-code-extras"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.currentTarget.open = false;
        event.currentTarget.querySelector('summary')?.focus();
      }}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget))
          event.currentTarget.open = false;
      }}
    >
      <summary
        aria-label="Дополнительные инструменты кода"
        title="Учебные примеры и навигация по блокам"
      >
        ⋯
      </summary>
      <div className="robotics-code-extras-menu">
        <strong>Дополнительно</strong>
        <p>
          Учебные примеры заменяют код выбранной платы Arduino только после подтверждения. «Толкнуть
          мяч» — демонстрационный опыт, а не параметр движения робота.
        </p>
        <label>
          Учебный пример
          <select
            aria-label="Пример программы"
            value={programPreset}
            disabled={running}
            onChange={(event) => chooseProgram(event.target.value as RoboticsProgramPresetId)}
          >
            <option value="" disabled>
              Не выбран
            </option>
            {ROBOTICS_PROGRAM_PRESETS.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="robotics-program-reveal"
          onClick={(event) => {
            event.currentTarget.closest('details')?.removeAttribute('open');
            programHandle.current?.revealProgramStart();
          }}
        >
          К началу программы
        </button>
        {programPreset === 'push-one-shot' ? (
          <p>Для опыта разместите мяч перед роботом и проверьте положение HC-SR04.</p>
        ) : null}
      </div>
    </details>
  );

  const observerToggle = compactSplit
    ? pane === 'field'
    : narrowObserver
      ? mobileMonitor
      : observerOpen;
  const toggleObserver = () => {
    if (mobileProgram) setPreviewOpen(!previewOpen);
    else if (compactSplit) focusPane(pane === 'field' ? 'editor' : 'field');
    else if (narrowObserver) {
      if (mobileField && !mobileMonitor) setDockCollapsed(true);
      if (electronicsObserver && !simple && !mobileMonitor) {
        setCodeDrawerOpen(false);
        controller.setLibraryOpen(false);
      }
      setMobileMonitor((open) => !open);
    } else setObserverOpen((open) => !open);
  };
  const windowsButton = useRef<HTMLButtonElement>(null);
  const [windowsOpen, showWindows] = useState(false);
  const [layoutKey, resetWindows] = useState(0);
  function resetStudioLayout() {
    saveWindows(projectId);
    resetWindows((n) => n + 1);
    showWindows(false);
    panels.resize(304);
    setPrecisionField(false);
    panels.setOpen(true);
    setObserverOpen(true);
    setObservationSubject('both');
    setObserverRatio(60);
    setSideWidth(roboticsSideWidth(264, workspaceWidth));
    setObservationPreference(240);
    if (electronicsObserver) {
      setCodeDrawerOpen(false);
      if (!simple) controller.setLibraryOpen(!studioCompact);
      if (compactSplit) focusPane('editor');
    }
    setEditorPreference(0);
    setCommandsOpen(isBlocks && !studioCompact);
    setCodeTool(null);
    monitors.reset();
    setMonitorReversed(false);
    setMonitorFocus('both');
    setFieldMonitor('program');
    setDockCollapsed(false);
    setMobileMonitor(false);
    setPreviewOpen(false);
    setPreviewRobot(false);
  }
  const previewLabel = previewOpen ? 'Свернуть поле' : 'Показать поле';
  const blockHistory = simpleProgram && isBlocks;
  const editorActions = (
    <>
      {section === 'program' && simple ? (
        arm ? (
          <select
            className="studio-language-select"
            aria-label="Программа манипулятора"
            disabled={running}
            value={armProgram?.mode ?? 'poses'}
            onChange={(e) => {
              flushProgram();
              const drive = local.getCurrentProject().studioDrive;
              if (!drive || !armProgram) return;
              local.setStudioDrive({
                ...drive,
                armModes: {
                  ...drive.armModes,
                  [armProgram.id]: e.target.value as typeof armProgram.mode,
                },
              });
            }}
          >
            <option value="blocks">Блоки</option>
            <option value="cpp">C++</option>
            <option value="python">Python</option>
            <option value="poses">Позы</option>
          </select>
        ) : (
          <select
            className="studio-language-select"
            aria-label="Режим программирования"
            disabled={running}
            value={studioDrive?.mode ?? 'python'}
            onChange={(event) => {
              const mode = event.target.value;
              if (mode === 'blocks' || mode === 'python' || mode === 'cpp')
                selectProgramLanguage(mode);
            }}
          >
            <option value="blocks">Блоки</option>
            <option value="cpp">C++</option>
            <option value="python">Python</option>
          </select>
        )
      ) : null}
      {section !== 'field' && (simple || !electronicsObserver) ? (
        <div className="studio-history">
          <button
            type="button"
            title="Отменить"
            aria-label="Отменить последнее изменение"
            disabled={running || !(blockHistory ? blockEdits.canUndo : controller.canUndo)}
            onClick={() => {
              if (blockHistory) return simpleHandle.current?.undo();
              flushProgram();
              controller.undo();
            }}
          >
            <StudioIcon name="undo" />
          </button>
          <button
            type="button"
            title="Повторить"
            aria-label="Повторить последнее изменение"
            disabled={running || !(blockHistory ? blockEdits.canRedo : controller.canRedo)}
            onClick={() => {
              if (blockHistory) return simpleHandle.current?.redo();
              flushProgram();
              controller.redo();
            }}
          >
            <StudioIcon name="redo" />
          </button>
        </div>
      ) : null}
    </>
  );
  function picker(kind: Observation) {
    const index = monitors.pair.indexOf(kind);
    if (index < 0) return null;
    return <ObservationPicker kind={kind} choose={(v) => monitors.choose(index, v)} />;
  }
  function watchHeader(kind: Observation, children?: ReactNode) {
    const index = monitors.pair.indexOf(kind);
    if (index < 0) return null;
    return (
      <MonitorHeader
        kind={kind}
        choose={(v) => monitors.choose(index, v)}
        maximized={!!monitors.only}
        focus={() => monitors.focus(monitors.only ? null : (monitors.pair[1 - index] ?? null))}
        close={
          mobileProgram && index === 0
            ? () => {
                setPreviewOpen(false);
                previewToggle.current?.focus({ preventScroll: true });
              }
            : undefined
        }
        expand={() => {
          if (kind !== 'drawing') navigate(kind);
        }}
        extra={
          mobileProgram &&
          index === 0 && (
            <button
              type="button"
              title="Показать второе окно"
              aria-label="Показать модель рядом с полем"
              aria-pressed={previewRobot}
              onClick={() => {
                monitors.focus(null);
                setPreviewRobot(!previewRobot);
              }}
            >
              <StudioIcon name="split" width={17} height={17} />
            </button>
          )
        }
      >
        {children}
      </MonitorHeader>
    );
  }
  const observationViewport = !fieldVisible && robotVisible ? robotViewport : fieldViewport;
  const placeObservation = (content: ReactNode) =>
    (section === 'program' || robotObserver || (studio && mobileField)) && observationViewport
      ? createPortal(content, observationViewport)
      : content;
  const controls =
    simple && playing && mechanicalRun.active && mechanicalRun.controls.length > 0 ? (
      <StudioFieldPad key={section} keys={mechanicalRun.controls} />
    ) : null;
  const contextTools = (
    <div className="studio-context-toolbar" role="group" aria-label="Инструменты раздела">
      <div
        className="robotics-pane-choice"
        role="group"
        aria-label="Рабочая область"
        hidden={!compactSplit || mobileProgram}
      >
        <button
          type="button"
          aria-label="Редактор"
          title="Редактор"
          aria-pressed={pane === 'editor'}
          onClick={() => focusPane('editor')}
        >
          <RoboticsSectionIcon section={electronicsObserver ? 'electronics' : 'program'} />
          <span>Редактор</span>
        </button>
        <button
          type="button"
          aria-label={electronicsObserver ? 'Наблюдение' : 'Поле'}
          title={electronicsObserver ? 'Наблюдение' : 'Поле'}
          aria-pressed={pane === 'field'}
          onClick={() => focusPane('field')}
        >
          <StudioIcon name="split" />
          <span>{electronicsObserver ? 'Наблюдение' : 'Поле'}</span>
        </button>
      </div>
      <button
        hidden={compactSplit && !mobileProgram}
        type="button"
        ref={previewToggle}
        className={
          mobileProgram
            ? 'studio-observer-toggle studio-program-preview-toggle'
            : 'studio-observer-toggle'
        }
        aria-label={mobileProgram ? previewLabel : 'Показать или скрыть связанные виды'}
        title={mobileProgram ? previewLabel : 'Показать или скрыть связанные виды'}
        aria-expanded={mobileProgram ? previewOpen : undefined}
        aria-controls={mobileProgram ? 'robotics-panel-field' : undefined}
        aria-pressed={mobileProgram ? undefined : observerToggle}
        onClick={toggleObserver}
      >
        <StudioIcon name={studio && studioCompact ? 'split' : 'panel'} />
        {mobileProgram && <span>Поле</span>}
      </button>
      {studio && (
        <div className="studio-header-views" aria-label="Связанные окна">
          {monitors.pair.map((kind, index) => (
            <ObservationPicker
              key={index}
              kind={kind}
              choose={(v) => {
                monitors.choose(index, v);
                if (!sideVisible) toggleObserver();
                if (mobileProgram && index === 1) setPreviewRobot(true);
              }}
            />
          ))}
        </div>
      )}
      {editorActions}
      {section !== 'field' && (
        <div className="studio-control-mode" role="group" aria-label="Управление роботом">
          <button
            type="button"
            aria-pressed={simple}
            disabled={running}
            aria-label="Упрощённый"
            title="Управление моторами без настройки схемы"
            onClick={() => {
              if (!simple) selectProgramLanguage(studioDrive?.mode ?? 'blocks');
            }}
          >
            <span>Упрощённый</span>
            <RoboticsSectionIcon section="robot" />
          </button>
          <button
            type="button"
            aria-pressed={!simple}
            disabled={running}
            title="Программировать плату и подключать компоненты"
            onClick={() => {
              if (simple) selectProgramLanguage('arduino');
            }}
          >
            Arduino
          </button>
        </div>
      )}
      {!simple && electronicsObserver && (
        <section
          data-editing-pane="editor"
          onFocusCapture={(event) => ownPane('editor', event.target as HTMLElement)}
          onPointerDownCapture={() => ownPane('editor')}
          className="studio-circuit-actions"
          role="tabpanel"
          id="robotics-panel-electronics"
          aria-labelledby="robotics-tab-electronics"
          aria-owns={section === 'electronics' ? 'robotics-scheme' : undefined}
          hidden={!editorVisible}
        >
          <div className="robotics-panel-toolbar robotics-electronics-toolbar">
            <RoboticsElectronicsToolbar
              controller={controller}
              running={running}
              codeOpen={codeDrawerVisible}
              onRestoreLayout={hasStudio && studioCompact ? resetStudioLayout : undefined}
              onToggleCode={() => {
                setCodeMounted(true);
                cancelCircuitGesture();
                controller.cancelFamilyPlacement();
                setShortcutOwner('none');
                if (studioCompact) setMobileMonitor(false);
                setCodeDrawerOpen((current) => !current);
              }}
            />
          </div>
        </section>
      )}
      {!simple && electronicsObserver && editorVisible && (
        <button
          type="button"
          className="studio-inspector-toggle studio-library-toggle"
          aria-label="Показать или скрыть компоненты"
          title="Библиотека компонентов"
          disabled={running}
          aria-expanded={controller.libraryOpen && !codeDrawerVisible}
          aria-controls="robotics-scheme"
          onClick={() => {
            setCodeDrawerOpen(false);
            if (studioCompact) setMobileMonitor(false);
            controller.setLibraryOpen(codeDrawerVisible || !controller.libraryOpen);
          }}
        >
          <StudioIcon name="panel" />
        </button>
      )}
      {simple && electronicsObserver && (
        <div className="studio-scheme-tools">
          <span>
            <StudioIcon name="electronics" />{' '}
            {showHardware ? 'Устройства и порты' : 'Готовая схема'}
          </span>
          {!showHardware && (
            <button
              type="button"
              onClick={() => stageController.fitSceneScaled(1)}
              title="Показать схему целиком"
              aria-label="Показать схему целиком"
            >
              <StudioIcon name="fit" />
            </button>
          )}
        </div>
      )}
      <div className="studio-toolbar-slot" ref={setToolsHost} />
      {hasStudio && section !== 'electronics' && (
        <button
          type="button"
          title="Окна"
          aria-label="Окна"
          aria-expanded={windowsOpen}
          ref={windowsButton}
          className="studio-windows-toggle"
          onClick={() => showWindows(!windowsOpen)}
        >
          <StudioIcon name="split" />
        </button>
      )}
      {hasStudio && (!studioCompact || (simple && electronicsObserver)) && (
        <button
          type="button"
          className="studio-reset-layout"
          title="Восстановить расположение панелей"
          aria-label="Восстановить расположение панелей"
          onClick={resetStudioLayout}
        >
          <StudioIcon name="fit" />
        </button>
      )}
      {arduinoProgram && <div className="studio-sidebar-host" ref={setSidebarHost} />}
      {(studioLayout || simpleProgram || (simple && electronicsObserver)) &&
        (!studioCompact || section === 'robot' || electronicsObserver) &&
        !(arm && simpleProgram && armProgram?.mode === 'poses') && (
          <button
            type="button"
            className="studio-inspector-toggle"
            aria-expanded={
              simpleProgram
                ? commandsOpen || !!codeTool
                : electronicsObserver
                  ? wiringVisible && editorVisible
                  : panels.open
            }
            aria-controls={
              section === 'program'
                ? 'robotics-panel-program'
                : section === 'robot'
                  ? 'studio-assembly-library'
                  : section === 'field'
                    ? 'robotics-field-catalog'
                    : 'studio-wiring-inspector'
            }
            aria-label="Показать или скрыть компоненты"
            title={
              simpleProgram
                ? isBlocks
                  ? 'Блоки и код'
                  : 'Команды и подсказки'
                : 'Показать или скрыть компоненты'
            }
            onClick={() => {
              if (electronicsObserver && compactSplit && !editorVisible) {
                focusPane('editor');
                panels.setOpen(true);
                return;
              }
              if (compactWiring && mobileMonitor) {
                setMobileMonitor(false);
                panels.setOpen(true);
                return;
              }
              if (!simpleProgram) {
                panels.setOpen((open) => !open);
                return;
              }
              setCommandsOpen(!commandsOpen && !codeTool);
              setCodeTool(null);
            }}
          >
            <StudioIcon name={studioCompact ? 'split' : 'panel'} />
          </button>
        )}
    </div>
  );
  const simulationControls = (
    <section className="robotics-run-bar" aria-label="Управление моделированием">
      <div className="robotics-run-readout">
        <SimulationSpeedControl
          committedClock={modelClock}
          pacing={controller.simulationPacing}
          onChange={changeRate}
        >
          <output
            data-testid="robotics-time"
            data-microseconds={worldState.atMicroseconds}
            aria-label="Время моделирования"
          >
            <span className="studio-clock-wide">{studioTime(worldState.atMicroseconds)}</span>
            <span className="studio-clock-compact">
              {number(worldState.atMicroseconds / 1_000_000)} с
            </span>
          </output>
          {studio && (
            <span className="studio-speed-value" title="Выбранная скорость моделирования">
              {running && pace.rate === 0
                ? 'Ⅱ'
                : '×' + String(pace.rate || selectedRateRef.current).replace('.', ',')}
            </span>
          )}
        </SimulationSpeedControl>
      </div>
      <div className="robotics-run-buttons">
        <button
          type="button"
          className={'robotics-button primary' + (running ? ' is-running' : '')}
          aria-label={primaryLabel}
          title={
            running && !starting
              ? 'Остановить на месте. Следующий запуск начнёт программу здесь.'
              : (bindingError ?? primaryLabel)
          }
          onClick={primaryAction}
          disabled={starting || (!running && Boolean(bindingError))}
        >
          <SmallIcon name={running ? 'stop' : 'play'} />
          <span>{starting ? 'Пуск…' : running ? 'Стоп' : studio ? 'Запуск' : primaryLabel}</span>
        </button>
        <button
          type="button"
          className="robotics-button robotics-pause-button"
          aria-label={paused ? 'Продолжить' : 'Пауза'}
          title={paused ? 'Продолжить' : 'Пауза'}
          disabled={!running || starting || pausing || Boolean(haltReason)}
          onClick={togglePause}
        >
          <SmallIcon name={paused ? 'play' : 'pause'} />
        </button>
        <button
          type="button"
          className="robotics-button robotics-reset-button"
          aria-label="Сбросить"
          title="Вернуть робота и предметы на исходные места и обнулить время"
          onClick={reset}
        >
          <SmallIcon name="reset" />
          <span>Сброс</span>
        </button>
      </div>
    </section>
  );

  const tabs = (
    <div className="studio-section-controls">
      <nav
        className="workbench-mode-buttons robotics-tabs"
        role="tablist"
        aria-label="Разделы робототехники"
      >
        {SECTIONS.map((item, index) => (
          <button
            type="button"
            key={item.id}
            className={section === item.id ? 'active' : ''}
            id={`robotics-tab-${item.id}`}
            role="tab"
            aria-label={item.label}
            title={item.label}
            aria-selected={section === item.id}
            aria-controls={`robotics-panel-${item.id}`}
            tabIndex={section === item.id ? 0 : -1}
            ref={(element) => {
              tabRefs.current[item.id] = element;
            }}
            onClick={() => navigate(item.id)}
            onKeyDown={(event) => {
              const offset = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
              const next =
                event.key === 'Home'
                  ? SECTIONS[0]
                  : event.key === 'End'
                    ? SECTIONS[SECTIONS.length - 1]
                    : offset
                      ? SECTIONS[(index + offset + SECTIONS.length) % SECTIONS.length]
                      : null;
              if (next) {
                event.preventDefault();
                navigate(next.id);
              }
            }}
          >
            <RoboticsSectionIcon section={item.id} />
            <span>{item.label}</span>
          </button>
        ))}
      </nav>
      {contextTools}
    </div>
  );

  const lab = (
    <main
      data-studio={studioLayout}
      data-linked-views={studio}
      data-arduino={!simple}
      data-inspector-open={electronicsObserver ? wiringVisible : panels.open}
      className="robotics-lab studio-v29"
      data-testid="robotics-lab"
      data-section={section}
      data-studio-profile={mechanical ? selected : undefined}
      data-wide-workspace={workspaceWidth >= 1024 || (studio && !studioCompact)}
      data-mobile-program={mobileProgram}
      onFocusCapture={(event) => {
        if (!(event.target as Element).closest('[data-editing-pane]')) {
          cancelCircuitGesture();
          setShortcutOwner('none');
        }
      }}
      onPointerDownCapture={(event) => {
        if (!(event.target as Element).closest('[data-editing-pane]')) {
          cancelCircuitGesture();
          setShortcutOwner('none');
        }
      }}
      data-input-admitted={budget?.admitted ?? 0}
      data-input-accepted={budget?.accepted ?? 0}
      data-input-pending={budget?.pending ?? 0}
      data-input-inflight={budget?.inFlight ?? 0}
      data-input-exhausted={budget?.exhausted ?? false}
    >
      {header ? (
        header(tabs, messages, simulationControls)
      ) : (
        <RoboticsHeader
          tabs={tabs}
          simulationControls={simulationControls}
          notices={messages}
          title={local.host.projectTitle}
          onTitleChange={local.host.setProjectTitle}
          onTitleCommit={local.host.renameProject}
          onTitleCancel={() => local.host.setProjectTitle(local.host.project?.title ?? '')}
          statusKind={controller.saveStatus}
          statusLabel={
            controller.saveStatus === 'saved'
              ? 'Сохранено на устройстве'
              : controller.saveStatus === 'saving'
                ? 'Сохраняем…'
                : controller.saveStatus === 'error'
                  ? 'Не удалось сохранить'
                  : 'Есть изменения'
          }
          onSave={saveProject}
          onOpenSaved={openSaved}
          canOpenSaved={!running && local.hasSavedProject}
        />
      )}
      {hasStudio && (
        <StudioWindows
          key={JSON.stringify([projectId, layoutKey])}
          projectId={projectId}
          data={{
            world: sourceWorld,
            assembly: fieldAssembly,
            state: worldState,
            distance,
            guides: display.guides,
            grid: display.grid,
          }}
          anchor={windowsButton}
          restoreLayout={studioCompact ? resetStudioLayout : undefined}
          precision={
            section === 'field'
              ? {
                  active: detailed,
                  toggle: () => {
                    cancelSideDrag();
                    setMobileMonitor(false);
                    setObservationSubject('both');
                    setPrecisionField(!precisionField);
                  },
                }
              : undefined
          }
          open={windowsOpen}
          hide={() => showWindows(false)}
          visible={section !== 'electronics'}
        />
      )}
      <div
        className="robotics-workspace"
        ref={workspaceRef}
        data-split={split}
        data-compact-split={compactSplit}
        data-simple-program={studio && section === 'program'}
        data-mobile-program={mobileProgram}
        data-mobile-program-preview={mobileProgram && previewOpen}
        data-mobile-both={mobileBoth}
        data-electronics-observer={electronicsObserver}
        data-observer-open={sideVisible}
        data-observation-compact={studio && studioCompact && sideVisible && !mobileProgram}
        data-mobile-monitor={mobileMonitor}
        data-monitor={fieldMonitor}
        data-monitor-reversed={monitorReversed}
        data-monitor-focus={monitorFocus}
        data-observation-subject={observationSubject}
        data-observation-width={observationWidth}
        data-pane={pane}
        data-editor-width={editorWidth}
        data-shortcut-owner={shortcutOwner}
        style={
          {
            '--robotics-side-width': `${dedicatedObserver ? observationWidth : sideWidth}px`,
            '--robotics-editor-width': `${editorWidth}px`,
            '--robotics-observation-width': `${observationWidth}px`,
            '--studio-left':
              section === 'program'
                ? `${workspaceWidth - editorWidth}px`
                : dedicatedObserver
                  ? `${observationWidth}px`
                  : `${sideWidth}px`,
            '--studio-right': `${panels.width}px`,
            '--studio-monitor-ratio': `${observerRatio}%`,
          } as CSSProperties
        }
      >
        {section === 'field' && fieldViewport && controls
          ? createPortal(controls, fieldViewport)
          : controls}
        <div
          className="robotics-observation-switch"
          data-testid="robotics-observation-switch"
          data-editing-pane="field"
          role="group"
          aria-label="Режим наблюдения"
          hidden={studio || !split || !observationVisible || mobileProgram}
          onFocusCapture={() => ownPane('field')}
          onPointerDownCapture={() => ownPane('field')}
        >
          <button
            type="button"
            aria-pressed={observationSubject === 'field'}
            title="Наблюдать за движением на поле"
            onClick={() => setObservationSubject('field')}
          >
            {simpleProgram && <StudioIcon name="track" width={15} height={15} />}Поле
          </button>
          <button
            type="button"
            aria-pressed={observationSubject === 'robot'}
            title="Рассмотреть устройство робота"
            onClick={() => setObservationSubject('robot')}
          >
            {simpleProgram && <StudioIcon name="cube" width={15} height={15} />}Робот
          </button>
          <button
            type="button"
            aria-pressed={observationSubject === 'both'}
            title="Поле и конструкция робота"
            onClick={() => setObservationSubject('both')}
          >
            {simpleProgram && <StudioIcon name="split" width={15} height={15} />}Оба вида
          </button>
        </div>
        <section
          ref={fieldPanelRef}
          data-editing-pane="field"
          tabIndex={-1}
          onFocusCapture={(event) => ownPane('field', event.target as HTMLElement)}
          onPointerDownCapture={() => ownPane('field')}
          onKeyDown={electronicsObserver ? undefined : fieldKeys}
          className="robotics-panel robotics-field-panel"
          data-watch={section !== 'field' ? watch('field') : undefined}
          data-monitor={studio && section !== 'field' && !mobileProgram}
          role={section === 'field' ? 'tabpanel' : 'region'}
          id="robotics-panel-field"
          aria-label={section === 'field' ? undefined : 'Поле'}
          aria-labelledby={section === 'field' ? 'robotics-tab-field' : undefined}
          hidden={!fieldVisible}
        >
          {studio &&
            fieldVisible &&
            section !== 'field' &&
            watchHeader(
              'field',
              <>
                <CourseSummary compact state={worldState} world={sourceWorld} running={running} />
                <StudioInstruments
                  assembly={fieldAssembly}
                  state={worldState}
                  distance={distance}
                  world={sourceWorld}
                />
              </>,
            )}
          <RobotFieldEditor
            {...(hasStudio ? { display } : {})}
            audio={audio}
            playing={playing}
            onReturn={returnToStart}
            onRightRobot={recoverChassis}
            onBuild={() => navigate('robot')}
            onServoPreview={previewServo}
            circuitPing={circuitPing}
            studioAssembly={fieldAssembly}
            studioMode={studio}
            autoFrameField={studio && !precisionField}
            onStudioAssemblyChange={local.setStudioAssembly}
            onPush={pushBall}
            studioFields={
              hasStudio
                ? {
                    saved: studioDrive?.savedFields ?? [],
                    save: (savedFields) =>
                      local.setStudioDrive({
                        active: false,
                        source: '',
                        ...studioDrive,
                        savedFields,
                      }),
                    arduino: !simple,
                    load: (id, scene) =>
                      local.loadStudioTask((project) => openStudioTask(project, id, scene)),
                  }
                : undefined
            }
            mobileDock={
              mobileField ? { collapsed: dockCollapsed, setCollapsed: setDockCollapsed } : undefined
            }
            allowExport={allowDistribution}
            active={fieldVisible}
            compactDock={split || robotObserver}
            observation={split || robotObserver}
            toolbarHost={section === 'field' ? toolsHost : null}
            viewportRef={setFieldViewport}
            interactionKey={`${section}:${pane}:${observationSubject}:${paneWidth}`}
            interactive={!robotObserver && (shortcutOwner === 'field' || (!split && fieldVisible))}
            sourceSchemaVersion={local.robotProject.schemaVersion}
            onUpgradeField={local.enableExtendedField}
            world={sourceWorld}
            savedWorld={local.robotProject.world}
            state={worldState}
            distance={distance}
            running={running}
            showGrid={showGrid}
            onShowGridChange={setShowGrid}
            onCommit={local.setWorld}
            canUndo={controller.canUndo}
            canRedo={controller.canRedo}
            onUndo={() => controller.undo()}
            onRedo={() => controller.redo()}
          />
        </section>
        <section
          ref={robotPanelRef}
          data-watch={section !== 'robot' ? watch('robot') : undefined}
          className="robotics-panel robotics-robot-panel"
          role={section !== 'robot' ? 'region' : 'tabpanel'}
          id="robotics-panel-robot"
          aria-label={section !== 'robot' ? 'Робот' : undefined}
          aria-labelledby={section !== 'robot' ? undefined : 'robotics-tab-robot'}
          data-editing-pane={electronicsObserver ? 'field' : undefined}
          tabIndex={electronicsObserver ? -1 : undefined}
          onFocusCapture={
            electronicsObserver
              ? (event) => ownPane('field', event.target as HTMLElement)
              : undefined
          }
          onPointerDownCapture={electronicsObserver ? () => ownPane('field') : undefined}
          hidden={!robotVisible}
        >
          <RobotAssemblyPanel
            picker={studio && section !== 'robot' ? picker('robot') : null}
            onMaximize={studio && section !== 'robot' ? () => navigate('robot') : undefined}
            onFold={
              studio && section !== 'robot'
                ? () => {
                    if (mobileProgram && !mobileBoth) setPreviewOpen(false);
                    else
                      monitors.focus(
                        monitors.only ? null : (monitors.pair.find((v) => v !== 'robot') ?? null),
                      );
                  }
                : undefined
            }
            maximized={!!monitors.only}
            onServoPreview={previewServo}
            allowExport={allowDistribution}
            studioAssembly={fieldAssembly}
            viewportRef={setRobotViewport}
            toolbarHost={section === 'robot' ? toolsHost : null}
            studioInspector={section === 'robot' && studio}
            onStudioAssemblyChange={local.setStudioAssembly}
            onPush={pushBall}
            active={robotVisible}
            observation={section !== 'robot' || simple}
            liveState={worldState}
            liveDistance={distance}
            project={displayedProject}
            running={running}
            onCommit={local.setWorld}
            onOpenElectronics={() => {
              navigate('electronics');
              controller.setLibraryOpen(true);
            }}
          />
        </section>
        {simple && (
          <section
            data-editing-pane="editor"
            onFocusCapture={(event) => ownPane('editor', event.target as HTMLElement)}
            onPointerDownCapture={() => ownPane('editor')}
            className="robotics-panel robotics-electronics-panel"
            role="tabpanel"
            id="robotics-panel-electronics"
            aria-labelledby="robotics-tab-electronics"
            aria-owns={section === 'electronics' ? 'robotics-scheme' : undefined}
            hidden={section !== 'electronics' || !editorVisible || !wiringVisible}
          >
            <div className="robotics-panel-toolbar robotics-electronics-toolbar">
              <StudioWiringInspector
                project={displayedProject}
                onRobot={() => navigate('robot')}
                onProgram={() => navigate('program')}
              />
            </div>
          </section>
        )}
        <section
          data-editing-pane="editor"
          onFocusCapture={(event) => ownPane('editor', event.target as HTMLElement)}
          onPointerDownCapture={() => ownPane('editor')}
          className="robotics-panel robotics-program-panel"
          role={codeDrawerVisible ? 'region' : 'tabpanel'}
          id="robotics-panel-program"
          data-drawer-open={codeDrawerVisible}
          aria-label={codeDrawerVisible ? 'Выдвижной редактор кода Arduino' : undefined}
          aria-labelledby={codeDrawerVisible ? undefined : 'robotics-tab-program'}
          hidden={!codeOpen}
        >
          <div
            ref={codeHostRef}
            tabIndex={-1}
            className="workbench-shell robotics-program-shell"
            style={{ '--arduino-code-panel-width': `${codeWidth}px` } as CSSProperties}
          >
            {arm && armProgram?.mode === 'poses' && displayedProject.studioAssembly ? (
              <StudioArmProgramPanel
                error={motionError}
                program={studioDrive}
                onProgram={local.setStudioDrive}
                elapsedSeconds={
                  Math.max(0, worldState.atMicroseconds - mechanicalRun.programOrigin) / 1_000_000
                }
                key={selected}
                assembly={displayedProject.studioAssembly}
                running={running}
                onCommit={local.setStudioAssembly}
              />
            ) : simple && studioDrive ? (
              <StudioDrivePanel
                key={armProgram?.id ?? 'wheels'}
                instruments={{
                  world: sourceWorld,
                  assembly: fieldAssembly,
                  state: worldState,
                  distance,
                }}
                arm={armProgram?.config}
                ping={lineRover?.parts?.sensor === 'sensor-ping3'}
                lineCount={lineCount}
                rear={rear}
                commandsOpen={commandsOpen}
                onCommandsOpen={setCommandsOpen}
                tool={codeTool}
                onTool={setCodeTool}
                model={
                  armProgram?.id ?? (selected === 'round' || selected === 'ev3' ? selected : 'user')
                }
                ref={simpleHandle}
                onHistory={updateBlockHistory}
                ev3={selected === 'ev3'}
                hasSerial
                sendLesson={mechanicalRun.send}
                stepId={mechanicalRun.stepId}
                lessonOutput={mechanical ? mechanicalRun.output : undefined}
                toolsHost={section === 'program' ? toolsHost : null}
                serial={controller.arduinoSerialByBoard[displayedProject.world.bindings.boardId]}
                program={armProgram?.panel ?? studioDrive}
                running={running}
                error={mechanical ? motionError : local.studioDriveError}
                onChange={(next) => local.setStudioDrive(armProgram ? armProgram.save(next) : next)}
              />
            ) : codeMounted ? (
              <ArduinoCodePanel
                idleWhenEmpty
                key={`${local.openRevision}:${local.programRevision}`}
                controller={programController}
                collapsiblePalette
                allowDownload={allowDistribution}
                open={codeOpen}
                drawerWidth={codeWidth}
                onDrawerWidthChange={setCodeWidth}
                mobileHeightPercent={codeHeight}
                onMobileHeightChange={setCodeHeight}
                onClose={() =>
                  codeDrawerVisible ? setCodeDrawerOpen(false) : navigate('electronics')
                }
                programHandleRef={programHandle}
                layoutRevision={layoutKey}
                renderSidebarToggle={
                  arduinoProgram && sidebarHost
                    ? (expanded, toggle, text) =>
                        createPortal(
                          <button
                            type="button"
                            className="studio-inspector-toggle"
                            aria-expanded={expanded}
                            aria-controls="robotics-panel-program"
                            aria-label="Показать или скрыть компоненты"
                            title={text ? 'Справочник команд Arduino' : 'Палитра блоков Arduino'}
                            onClick={toggle}
                          >
                            <StudioIcon name={studioCompact ? 'split' : 'panel'} />
                          </button>,
                          sidebarHost,
                        )
                    : undefined
                }
                toolbarAccessory={section === 'program' ? codeAccessory : undefined}
              />
            ) : null}
          </div>
        </section>
        {simple && electronicsObserver && <InspectorGrip controls="studio-wiring-inspector" />}
        {placeObservation(
          <aside
            className="robotics-observation"
            aria-label="Наблюдение за роботом"
            hidden={section === 'robot' && !sideVisible}
          >
            {section === 'robot' && !studio ? (
              <div className="robotics-mini-field">
                <div className="robotics-panel-toolbar">
                  <h2>Поле</h2>
                  <button type="button" onClick={() => navigate('field')} aria-label="Открыть поле">
                    <StudioIcon name="expand" width={15} height={15} />
                  </button>
                </div>
                <Suspense fallback={null}>
                  <RobotFieldSpatialView
                    world={sourceWorld}
                    studioAssembly={fieldAssembly}
                    state={worldState}
                    distance={distance}
                    showGrid={showGrid}
                    view="top"
                    preview
                    active={sideVisible}
                  />
                </Suspense>
              </div>
            ) : null}
            <details
              className="robotics-status-popover"
              hidden={simpleProgram || (studio && section !== 'field')}
            >
              <summary
                title={
                  simple
                    ? 'Состояние робота'
                    : 'Показания датчика, обороты моторов и команды Serial'
                }
              >
                {!simple && <RoboticsSectionIcon section="robot" />}{' '}
                {simple ? 'Состояние робота' : 'Телеметрия'}
              </summary>
              {arm ? (
                <p>Основание закреплено</p>
              ) : (
                <dl className="robotics-metrics">
                  <div>
                    <dt>До препятствия</dt>
                    <dd
                      data-testid="robotics-distance"
                      data-distance-meters={distance.status === 'ok' ? distance.distanceMeters : ''}
                    >
                      {distance.status === 'ok'
                        ? `${number(distance.distanceMeters * 100)} см`
                        : distance.status === 'invalid'
                          ? distance.message
                          : 'Вне диапазона'}
                    </dd>
                  </div>
                  <div>
                    <dt>Левый мотор</dt>
                    <dd
                      data-testid="robotics-left-rpm"
                      data-rpm={worldState.drive?.left.rpm ?? worldState.leftRpm}
                    >
                      {number(worldState.drive?.left.rpm ?? worldState.leftRpm, 0)} об/мин
                    </dd>
                  </div>
                  <div>
                    <dt>Правый мотор</dt>
                    <dd
                      data-testid="robotics-right-rpm"
                      data-rpm={worldState.drive?.right.rpm ?? worldState.rightRpm}
                    >
                      {number(worldState.drive?.right.rpm ?? worldState.rightRpm, 0)} об/мин
                    </dd>
                  </div>
                </dl>
              )}
              {!simple && (
                <details className="robotics-drive" open={section === 'field'}>
                  <summary>Команды Serial</summary>
                  <div className="robotics-drive-pad">
                    {(
                      [
                        ['F', 'Вперёд', '↑'],
                        ['L', 'Влево', '↶'],
                        ['S', 'Выбег', '■'],
                        ['R', 'Вправо', '↷'],
                      ] as const
                    ).map(([command, label, symbol]) => (
                      <button
                        type="button"
                        key={command}
                        disabled={!canCommand}
                        onClick={() => sendCommand(command, label)}
                      >
                        <span aria-hidden="true">{symbol}</span>
                        {label}
                      </button>
                    ))}
                  </div>
                  <p className="robotics-help">
                    Команды F/L/R/S работают, если программа их обрабатывает.{' '}
                    {paused || pausing
                      ? 'Продолжите программу, чтобы отправить команду.'
                      : lastCommand
                        ? `Отправлено: ${lastCommand}.`
                        : !running
                          ? 'Сначала запустите программу.'
                          : ''}
                  </p>
                </details>
              )}
            </details>
          </aside>,
        )}
        <section
          data-editing-pane="editor"
          onFocusCapture={(event) => ownPane('editor', event.target as HTMLElement)}
          onPointerDownCapture={beginCircuitPointer}
          hidden={
            section === 'electronics'
              ? !editorVisible
              : studio
                ? !watch('electronics')
                : !(
                    sideVisible &&
                    (section === 'robot' || (section === 'field' && fieldMonitor === 'circuit'))
                  )
          }
          onPointerUpCapture={finishCircuitPointer}
          onPointerCancelCapture={finishCircuitPointer}
          onLostPointerCapture={loseCircuitPointer}
          className={`robotics-schematic ${section === 'electronics' ? 'editing' : 'preview'}`}
          id="robotics-scheme"
          data-watch={section !== 'electronics' ? watch('electronics') : undefined}
          aria-label={
            section === 'electronics'
              ? simple
                ? 'Готовая электрическая схема'
                : 'Редактор электрической схемы'
              : 'Схема: наблюдение'
          }
        >
          {section !== 'electronics' &&
            studio &&
            watch('electronics') &&
            watchHeader(
              'electronics',
              <span>
                {showHardware ? 'Устройства' : 'Схема'} · {running ? 'Идёт' : 'Готово'}
              </span>,
            )}
          <div className="robotics-preview-heading" hidden={studio && section !== 'electronics'}>
            <h2>{showHardware ? 'Устройства' : 'Схема'}</h2>
            <button type="button" onClick={() => navigate('electronics')}>
              {showHardware ? 'Порты ↗' : 'Открыть схему ↗'}
            </button>
          </div>
          {simple && electronicsObserver && !showHardware && (
            <>
              <span className="studio-scheme-badge">Стандартная схема</span>
              <button
                type="button"
                className="studio-scheme-connections"
                onClick={() => {
                  if (compactWiring) setMobileMonitor(false);
                  panels.setOpen(true);
                }}
              >
                Подключения
              </button>
              <span className="studio-scheme-note">
                {fieldAssembly &&
                (fieldAssembly.selected === 'user' || fieldAssembly.selected === 'round') &&
                fieldAssembly.rovers?.[fieldAssembly.selected]?.parts?.sensor !== null &&
                distance ? (
                  <output aria-label="Показание дальномера на поле">
                    Дальномер ·{' '}
                    {distance.status === 'ok'
                      ? (distance.distanceMeters * 100).toLocaleString('ru-RU', {
                          maximumFractionDigits: 1,
                        }) + ' см'
                      : distance.status === 'no-echo'
                        ? 'Нет эха'
                        : 'Вне диапазона'}
                  </output>
                ) : (
                  'Упрощённый режим · схема фиксирована'
                )}
              </span>
            </>
          )}
          {simple && showHardware && fieldAssembly ? (
            <StudioHardwarePanel
              assembly={fieldAssembly}
              field={sourceWorld.field}
              pose={worldState.pose}
              error={motionError}
              distance={distance}
              onEdit={() => navigate('robot')}
            />
          ) : (
            <div
              ref={stageHostRef}
              tabIndex={-1}
              className={`workbench-shell robotics-workbench${!simple && controller.libraryOpen && section === 'electronics' ? '' : ' library-collapsed'}`}
            >
              <NativeOpticalProvider port={controller.nativeOpticalPresentation}>
                <div className="workbench-main">
                  <WorkbenchStage controller={stageController} showGrid={showGrid} />
                  {!simple && section === 'electronics' ? (
                    <WorkbenchSidebars controller={controller} />
                  ) : null}
                </div>
              </NativeOpticalProvider>
            </div>
          )}
        </section>
        {studio && section === 'field' && watch('field') && (
          <section
            data-watch={watch('field')}
            className="robotics-panel robotics-field-panel studio-watch-copy"
            data-monitor="true"
            aria-label="Второй вид поля"
          >
            {watchHeader(
              'field',
              <>
                <CourseSummary compact state={worldState} world={sourceWorld} running={running} />
                <StudioInstruments
                  assembly={fieldAssembly}
                  state={worldState}
                  distance={distance}
                  world={sourceWorld}
                />
              </>,
            )}
            <RobotFieldEditor
              display={display}
              playing={playing}
              studioMode
              observation
              compactDock
              active
              circuitPing={circuitPing}
              interactive={false}
              studioAssembly={fieldAssembly}
              world={sourceWorld}
              state={worldState}
              distance={distance}
              running={running}
              showGrid={showGrid}
              onShowGridChange={setShowGrid}
              onCommit={() => false}
              sourceSchemaVersion={local.robotProject.schemaVersion}
              onUpgradeField={() => false}
              canUndo={false}
              canRedo={false}
              onUndo={() => {}}
              onRedo={() => {}}
              onReturn={returnToStart}
              onRightRobot={recoverChassis}
            />
          </section>
        )}
        {studio && section === 'robot' && watch('robot') && (
          <section
            className="robotics-panel robotics-robot-panel studio-watch-copy"
            data-watch={watch('robot')}
            aria-label="Второй вид робота"
          >
            <RobotAssemblyPanel
              active
              observation
              picker={picker('robot')}
              maximized={!!monitors.only}
              onFold={() =>
                monitors.focus(
                  monitors.only ? null : (monitors.pair.find((v) => v !== 'robot') ?? null),
                )
              }
              onServoPreview={previewServo}
              studioAssembly={fieldAssembly}
              onStudioAssemblyChange={local.setStudioAssembly}
              onPush={pushBall}
              liveState={worldState}
              liveDistance={distance}
              project={displayedProject}
              running={running}
              onCommit={local.setWorld}
              onOpenElectronics={() => navigate('electronics')}
            />
          </section>
        )}
        {studio && section === 'electronics' && watch('electronics') && fieldAssembly && (
          <section
            data-watch={watch('electronics')}
            className="studio-code-monitor studio-watch-copy"
            aria-label="Устройства робота"
          >
            {watchHeader('electronics')}
            <StudioHardwarePanel
              assembly={fieldAssembly}
              field={sourceWorld.field}
              pose={worldState.pose}
              error={motionError}
              distance={distance}
              onEdit={() => navigate('robot')}
            />
          </section>
        )}
        {studio && watch('program') && (
          <section
            className="studio-code-monitor"
            data-watch={watch('program')}
            aria-label="Наблюдение за программой"
          >
            {watchHeader(
              'program',
              <>
                <span>
                  {arm
                    ? armProgram?.mode === 'poses'
                      ? 'Позы'
                      : armProgram?.mode === 'cpp'
                        ? 'C++'
                        : armProgram?.mode === 'python'
                          ? 'Python'
                          : 'Блоки'
                    : !simple
                      ? programState.mode === 'text'
                        ? 'Arduino C++'
                        : 'Arduino · Блоки'
                      : isBlocks
                        ? 'Блоки'
                        : studioDrive?.mode === 'cpp'
                          ? 'C++'
                          : 'Python'}
                </span>
                <span>{running ? 'Идёт' : 'Готово'}</span>
                <span>{number(worldState.atMicroseconds / 1e6)} с</span>
              </>,
            )}
            <StudioProgramMonitor
              lineCount={lineCount}
              rear={rear}
              ev3={selected === 'ev3'}
              axes={selected === 'arm-parallel' ? 4 : 5}
              workspace={
                arm
                  ? armProgram?.graph
                  : simple && studioDrive?.mode === 'blocks'
                    ? studioDrive.workspace
                    : undefined
              }
              arduinoWorkspace={
                !simple && programState.mode !== 'text' ? programState.workspaceJson : ''
              }
              source={
                arm && displayedProject.studioAssembly
                  ? armProgram?.graph
                    ? 'Блоки манипулятора'
                    : (armProgram?.text ?? armSequenceSummary(displayedProject.studioAssembly))
                  : simple && studioDrive
                    ? studioDrive.mode === 'cpp'
                      ? (studioDrive.cppSource ?? '')
                      : studioDrive.source
                    : programState.source
              }
            />
          </section>
        )}
        {studio && watch('drawing') && (
          <section
            className="studio-code-monitor studio-drawing-preview"
            aria-label="Рисунок пера"
            data-watch={watch('drawing')}
          >
            {watchHeader(
              'drawing',
              <span>Рисунок · {worldState.penTrace ? worldState.trail.length : 0} точ.</span>,
            )}
            <PenDrawing
              state={worldState}
              width={sourceWorld.field.widthMeters * 1000}
              height={sourceWorld.field.heightMeters * 1000}
            />
          </section>
        )}
        {!studio && section === 'field' && sideVisible ? (
          <section className="studio-code-monitor" aria-label="Наблюдение за программой">
            <div className="studio-monitor-header">
              <StudioIcon
                name={fieldMonitor === 'circuit' ? 'electronics' : 'code'}
                width={17}
                height={17}
              />
              <select
                aria-label={monitorReversed ? 'Нижний вид наблюдения' : 'Верхний вид наблюдения'}
                value={monitorFocus === 'model' ? 'model' : fieldMonitor}
                onChange={(e) => {
                  const choice = e.target.value;
                  if (choice === 'swap') {
                    setMonitorFocus('both');
                    setMonitorReversed((v) => !v);
                    return;
                  }
                  if (choice === 'model' || choice === 'both' || choice === 'focus') {
                    setMonitorFocus(choice === 'focus' ? 'program' : choice);
                    return;
                  }
                  if (monitorFocus === 'model') setMonitorFocus('both');
                  setFieldMonitor(choice === 'circuit' ? 'circuit' : 'program');
                }}
              >
                <option value="program">
                  {arm
                    ? armProgram?.mode === 'cpp'
                      ? 'C++'
                      : armProgram?.mode === 'python'
                        ? 'Python'
                        : armProgram?.graph
                          ? 'Блоки'
                          : 'Позы'
                    : !simple
                      ? 'Arduino'
                      : studioDrive?.mode === 'blocks'
                        ? 'Блоки'
                        : studioDrive?.mode === 'cpp'
                          ? 'C++'
                          : 'Python'}
                </option>
                <option value="circuit">Схема</option>
                <optgroup label="Расположение окон">
                  <option value="model">Только робот</option>
                  {monitorFocus !== 'model' && (
                    <option value="focus">
                      {fieldMonitor === 'circuit' ? 'Только схема' : 'Только программа'}
                    </option>
                  )}
                  {monitorFocus !== 'both' && <option value="both">Оба окна</option>}
                  <option value="swap">Поменять местами</option>
                </optgroup>
              </select>
              <span>{running ? 'Выполняется' : mechanical ? 'Кинематика' : 'Готово'}</span>
              {simple && <span>{number(worldState.atMicroseconds / 1_000_000)} с</span>}
              <button
                type="button"
                title="Открыть редактор"
                aria-label="Открыть наблюдаемый редактор"
                onClick={() =>
                  navigate(
                    monitorFocus === 'model'
                      ? 'robot'
                      : fieldMonitor === 'circuit'
                        ? 'electronics'
                        : 'program',
                  )
                }
              >
                <StudioIcon name="expand" width={15} height={15} />
              </button>
            </div>
            {fieldMonitor === 'program' ? (
              <StudioProgramMonitor
                lineCount={lineCount}
                rear={rear}
                ev3={selected === 'ev3'}
                axes={selected === 'arm-parallel' ? 4 : 5}
                workspace={
                  arm
                    ? armProgram?.graph
                    : simple && studioDrive?.mode === 'blocks'
                      ? studioDrive.workspace
                      : undefined
                }
                arduinoWorkspace={
                  !simple && programState.mode !== 'text' ? programState.workspaceJson : ''
                }
                source={
                  arm && displayedProject.studioAssembly
                    ? armProgram?.graph
                      ? 'Блоки манипулятора'
                      : (armProgram?.text ?? armSequenceSummary(displayedProject.studioAssembly))
                    : simple && studioDrive
                      ? studioDrive.mode === 'cpp'
                        ? (studioDrive.cppSource ?? '')
                        : studioDrive.source
                      : programState.source
                }
              />
            ) : null}
          </section>
        ) : null}
        {sideVisible &&
        (!studio || !monitors.only) &&
        !mobileProgram &&
        (!split || observationSubject === 'both') &&
        (!compactSplit || pane === 'field') ? (
          <div
            className="studio-row-grip"
            role="separator"
            aria-label="Высота верхнего наблюдения"
            aria-orientation="horizontal"
            aria-valuemin={25}
            aria-valuemax={75}
            aria-valuenow={observerRatio}
            tabIndex={0}
            onPointerDown={(event) => {
              const box = workspaceRef.current?.getBoundingClientRect();
              if (event.button || !box || !box.height) return;
              rowDrag.current = { pointerId: event.pointerId, top: box.top, height: box.height };
              event.currentTarget.setPointerCapture(event.pointerId);
              event.preventDefault();
            }}
            onPointerMove={(event) => {
              const drag = rowDrag.current;
              if (drag?.pointerId === event.pointerId)
                setObserverRatio(
                  Math.min(
                    75,
                    Math.max(25, Math.round((100 * (event.clientY - drag.top)) / drag.height)),
                  ),
                );
            }}
            onLostPointerCapture={() => {
              rowDrag.current = null;
            }}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
              event.preventDefault();
              setObserverRatio((r) =>
                Math.max(25, Math.min(75, r + (event.key === 'ArrowUp' ? -2 : 2))),
              );
            }}
          />
        ) : null}
        <div
          ref={separatorRef}
          className="robotics-side-resizer"
          role="separator"
          hidden={compactSplit || !sideVisible || (studio && studioCompact)}
          aria-label={section === 'program' ? 'Ширина редактора' : 'Ширина панели наблюдения'}
          aria-orientation="vertical"
          aria-valuemin={paneMinimum}
          aria-valuemax={paneMaximum}
          aria-valuenow={paneWidth}
          title="Перетаскивайте границу панели. Стрелки меняют ширину, Home/End — пределы."
          tabIndex={0}
          onPointerDown={sidePointerDown}
          onPointerMove={sidePointerMove}
          onPointerUp={sidePointerEnd}
          onPointerCancel={sidePointerEnd}
          onLostPointerCapture={sidePointerEnd}
          onKeyDown={sideKeyDown}
        />
      </div>
    </main>
  );
  return (
    <StudioPanelContext.Provider value={studio ? panels : null}>{lab}</StudioPanelContext.Provider>
  );
}
