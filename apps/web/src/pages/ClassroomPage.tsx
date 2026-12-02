import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import {
  api,
  type Classroom,
  type ClassroomStudentSeat,
  type ClassroomTeacher,
  type ClassroomTeacherInvitation,
  type ClassroomSeatBatchStudentInput,
} from '../api';
import { ClassesIcon, PlusIcon } from '../electronics/workbench-icons';
import { ClassroomAiAccess } from '../components/ClassroomAiAccess';
import { ClassroomMetrics, useClassroomMetrics } from '../components/ClassroomMetrics';
import { StudentCodeButton } from '../components/StudentCodeButton';
import { useClassroomFeedback } from '../components/useClassroomFeedback';
import { SystemToastViewport } from '../components/SystemToastViewport';
import { ClassroomActionFeedbackProvider } from '../components/ClassroomActionFeedback';
import { ClassroomStudentProjects } from '../components/ClassroomStudentProjects';
import { ClassroomStudentHistory } from '../components/ClassroomStudentHistory';
import { ClassroomAssignmentIssuer } from '../components/ClassroomAssignmentIssuer';
import { ClassroomLearning } from '../components/ClassroomLearning';
import { SystemTabs } from '../components/SystemTabs';
import {
  LearningNotificationPreferences,
  ClassroomLearningReminders,
} from '../components/LearningNotificationPreferences';
import { useLearningDestination } from '../learning/use-learning-destination';
import { ClassroomGradebook } from '../components/ClassroomGradebook';
import { ClassroomStudentPage } from './ClassroomStudentPage';
import { SAFE_MODE_PUBLICATION_HELP } from '../components/ClassroomFields';
import { ClassroomProjectSettings } from '../components/ClassroomProjectSettings';
import { ClassroomGamesSettings } from '../components/ClassroomGamesSettings';
import { ClassShareScreen } from '../components/ClassShareScreen';
import { Dropdown } from '../components/Dropdown';
import { ClassroomTransferDialog } from '../components/ClassroomTransferDialog';
import { ClassroomPropertiesModal } from '../components/ClassroomPropertiesModal';
import { ClassroomGradingScheme } from '../components/ClassroomGradingScheme';
import { sortClassroomRoster, type ClassroomRosterSort } from '../components/classroom-roster-sort';
import { classroomStudentNavigation } from '../components/classroom-student-navigation';
import { ClassroomNavigator } from '../components/ClassroomNavigator';
import '../modules/classroom-owner-layout.css';
import '../modules/classroom-mobile.css';
import '../modules/classroom-usability.css';
import '../modules/classroom-teacher-density.css';
import '../modules/classroom-open-compact.css';
import { SeatAvatarPicker } from '../components/SeatAvatarPicker';
import { SeatAwardRow } from '../components/SeatAwards';
import { useSchoolTime } from '../components/school-time';
import { defaultAvatarForAccount, seatAvatar } from '../creator-portal/default-avatars';
import { StudentAccessCards } from '../components/StudentAccessCards';
import { StudentCodeDialog } from '../components/StudentCodeDialog';
import { confirmedClassroomResult, runClassroomAction } from '../components/classroom-action';
import { participantsApi, type ParticipantRoster } from '../classroom-participants-api';
import {
  ClassroomRatingSettings,
  ClassroomStaffProfile,
  ClassroomParticipantManagers,
} from '../components/ClassroomParticipantPanels';

const StudentPublicationReviewQueue = lazy(() =>
  import('../projects-public/StudentPublicationReviewQueue').then((module) => ({
    default: module.StudentPublicationReviewQueue,
  })),
);

type ClassroomTab =
  | 'students'
  | 'activities'
  | 'gradebook'
  | 'projects'
  | 'moderation'
  | 'teachers'
  | 'settings'
  | 'requests';
type PageState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; classroom: Classroom; students: ClassroomStudentSeat[] };
type TeacherTeamState =
  | { kind: 'idle' | 'loading' }
  | { kind: 'error'; message: string }
  | {
      kind: 'ready';
      teachers: ClassroomTeacher[];
      invitations: ClassroomTeacherInvitation[];
    };

const TABS: ReadonlyArray<{ id: ClassroomTab; label: string }> = [
  { id: 'students', label: 'Ученики' },
  { id: 'activities', label: 'Обучение' },
  { id: 'gradebook', label: 'Журнал' },
  { id: 'projects', label: 'Проекты' },
  { id: 'moderation', label: 'История' },
  { id: 'teachers', label: 'Преподаватели' },
  { id: 'requests', label: 'Заявки' },
  { id: 'settings', label: 'Настройки' },
];

const MOBILE_ROSTER_SORTS = [
  { value: 'works:desc', key: 'works', direction: 'desc', label: 'Больше работ' },
  { value: 'works:asc', key: 'works', direction: 'asc', label: 'Меньше работ' },
  { value: 'rating:desc', key: 'rating', direction: 'desc', label: 'Выше рейтинг' },
  { value: 'rating:asc', key: 'rating', direction: 'asc', label: 'Ниже рейтинг' },
  {
    value: 'name:asc',
    key: 'name',
    direction: 'asc',
    label: 'Имя: А → Я',
  },
  {
    value: 'name:desc',
    key: 'name',
    direction: 'desc',
    label: 'Имя: Я → А',
  },
  {
    value: 'submitted:desc',
    key: 'submitted',
    direction: 'desc',
    label: 'Больше сдано',
  },
  {
    value: 'submitted:asc',
    key: 'submitted',
    direction: 'asc',
    label: 'Меньше сдано',
  },
  {
    value: 'awaiting:desc',
    key: 'awaiting',
    direction: 'desc',
    label: 'Больше ждут проверки',
  },
  {
    value: 'awaiting:asc',
    key: 'awaiting',
    direction: 'asc',
    label: 'Меньше ждут проверки',
  },
  {
    value: 'active:desc',
    key: 'active',
    direction: 'desc',
    label: 'Недавно активны',
  },
  {
    value: 'active:asc',
    key: 'active',
    direction: 'asc',
    label: 'Давно не заходили',
  },
  {
    value: 'safe:desc',
    key: 'safe',
    direction: 'desc',
    label: 'Безопасный включён',
  },
  {
    value: 'safe:asc',
    key: 'safe',
    direction: 'asc',
    label: 'Безопасный выключен',
  },
] as const;

/** 1 ученик, 2 ученика, 5 учеников — a class page that says "1 учеников" reads
 * as a machine, and this one is read by teachers every day. */
function StudentDialog({
  student,
  onClose,
  onSaved,
}: {
  student: ClassroomStudentSeat | null;
  onClose: () => void;
  onSaved: (input: {
    displayLabel: string;
    safeMode: boolean;
    avatarKey: string | null;
  }) => Promise<string | null>;
}): JSX.Element {
  const [displayLabel, setDisplayLabel] = useState(student?.displayLabel ?? '');
  const [safeMode, setSafeMode] = useState(student?.safeMode ?? true);
  const [avatarKey, setAvatarKey] = useState<string | null>(student?.avatarKey ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const label = displayLabel.trim();
    if (!label) {
      setError('Введите имя ученика для списка класса.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setError(await onSaved({ displayLabel: label, safeMode, avatarKey }));
    } catch {
      setError('Не удалось сохранить данные ученика. Повторите попытку.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" role="presentation">
      <div
        className="modal classroom-student-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={student ? `Настройки ученика: ${student.displayLabel}` : 'Добавить ученика'}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !busy) {
            event.preventDefault();
            onClose();
          }
          if (event.key !== 'Tab') return;
          const controls = Array.from(
            event.currentTarget.querySelectorAll<HTMLElement>(
              'input:not(:disabled), button:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]',
            ),
          ).filter((element) => element.getClientRects().length > 0);
          const first = controls[0];
          const last = controls[controls.length - 1];
          if (
            !first ||
            (event.shiftKey ? document.activeElement === first : document.activeElement === last)
          ) {
            event.preventDefault();
            (event.shiftKey ? last : first)?.focus();
          }
        }}
      >
        <h2>{student ? 'Настройки ученика' : 'Добавить ученика'}</h2>
        <p>
          Здесь хранится имя для журнала. Короткий код ученика создаётся отдельно и не зависит от
          имени.
        </p>
        <form onSubmit={(event) => void submit(event)}>
          <label htmlFor="seat-display-label">Имя в списке класса</label>
          <input
            id="seat-display-label"
            autoFocus
            maxLength={120}
            value={displayLabel}
            disabled={busy}
            placeholder="Алина К."
            onChange={(event) => setDisplayLabel(event.target.value)}
          />
          {student ? (
            <>
              <span className="classroom-seat-avatar-label">Стандартный аватар</span>
              <SeatAvatarPicker
                seatId={student.id}
                value={avatarKey}
                busy={busy}
                onChange={setAvatarKey}
              />
              <small>Назначенный аватар класса имеет приоритет над стандартным.</small>
            </>
          ) : null}
          <label className="classroom-safe-mode-field">
            <input
              type="checkbox"
              checked={safeMode}
              disabled={busy}
              aria-labelledby="student-dialog-protection-label"
              aria-describedby="student-dialog-protection-help"
              onChange={(event) => setSafeMode(event.target.checked)}
            />
            <span>
              <strong id="student-dialog-protection-label">Безопасный режим</strong>
              <small id="student-dialog-protection-help">
                Защита действует, если включена здесь или для всего класса.{' '}
                {SAFE_MODE_PUBLICATION_HELP}
              </small>
            </span>
          </label>
          {error ? (
            <p className="form-error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="modal-actions">
            <button type="button" className="btn-secondary" disabled={busy} onClick={onClose}>
              Отмена
            </button>
            <button type="submit" className="btn-primary" disabled={busy}>
              {busy ? 'Сохраняем…' : student ? 'Сохранить' : 'Добавить'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function BatchDialog({
  classroomId,
  onClose,
  onCommitted,
  onOpenCards,
}: {
  classroomId: string;
  onClose: () => void;
  onCommitted: (created: number, skipped: number) => Promise<void>;
  onOpenCards: (seatIds: string[]) => void;
}): JSX.Element {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<{ payload: string; id: string } | null>(null);
  const inFlight = useRef(false);
  const students = useMemo<ClassroomSeatBatchStudentInput[]>(
    () =>
      text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((displayLabel) => ({ displayLabel, safeMode: true })),
    [text],
  );

  async function addStudents(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (inFlight.current) return;
    if (students.length < 1 || students.length > 100) {
      setError('Добавьте от 1 до 100 учеников, по одному на строку.');
      return;
    }
    const invalid = students.findIndex((student) => student.displayLabel.length > 120);
    if (invalid !== -1) {
      setError(`Строка ${invalid + 1}: имя не должно быть длиннее 120 символов.`);
      return;
    }
    const payload = JSON.stringify(students);
    if (request.current?.payload !== payload) {
      request.current = { payload, id: crypto.randomUUID() };
    }
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      // The server prepares and commits atomically. A lost response reuses the
      // same request ID rather than creating a second set of StudentSeats.
      const result = await api.addClassroomSeatsBatch(classroomId, students, request.current.id);
      if (!result.ok) {
        setError(result.error.message || 'Не удалось добавить учеников. Повторите попытку.');
        return;
      }
      const created = result.data.results.filter((row) => row.status === 'created' && row.seatId);
      const skipped = result.data.results.length - created.length;
      if (created.length === 0) {
        setError('Новые ученики не добавлены. Проверьте список и повторите попытку.');
        return;
      }
      await onCommitted(created.length, skipped);
      onOpenCards(created.flatMap((row) => (row.seatId ? [row.seatId] : [])));
    } catch {
      setError('Не удалось получить подтверждение добавления. Повторите попытку с тем же списком.');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        className="modal classroom-batch-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="classroom-batch-title"
        aria-busy={busy}
      >
        <h2 id="classroom-batch-title">Добавить список учеников</h2>
        <form onSubmit={(event) => void addStudents(event)}>
          <p>Один ученик на строку. После добавления откроются карточки доступа для печати.</p>
          <label htmlFor="seat-batch">Ученики</label>
          <textarea
            id="seat-batch"
            autoFocus
            rows={8}
            value={text}
            disabled={busy}
            placeholder={'Алина К.\nМаксим П.\nСофия М.'}
            onChange={(event) => {
              setText(event.target.value);
              setError(null);
            }}
          />
          <p role="status">Учеников: {students.length} / 100</p>
          {error ? (
            <p className="form-error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="modal-actions">
            <button type="button" className="btn-secondary" disabled={busy} onClick={onClose}>
              Отмена
            </button>
            <button
              type="submit"
              className="btn-primary"
              disabled={busy || students.length === 0 || students.length > 100}
            >
              {busy ? 'Добавляем…' : 'Добавить'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

type ClassroomPageProps = {
  classroomId: string;
  /** Opens straight into one learner: how a teacher returns from their work. */
  openSeatId?: string;
  onBack: () => void;
  onNavigateClassroom?: (id: string, title: string) => void;
  onOpenProjects: (classroomTitle: string) => void;
  onOpenProject: (projectId: string, moduleKey: string, seatId?: string) => void;
};

export function ClassroomPage(props: ClassroomPageProps): JSX.Element {
  // Every draft, credential dialog and load belongs to one route identity.
  // Changing the hash must dispose A before any controls for B can appear.
  return <ClassroomPageContent key={props.classroomId} {...props} />;
}

function ClassroomPageContent({
  classroomId,
  openSeatId,
  onBack,
  onNavigateClassroom,
  onOpenProject,
}: ClassroomPageProps): JSX.Element {
  const [page, setPage] = useState<PageState>({ kind: 'loading' });
  const loadScope = useRef({ active: false, request: 0 });
  const [participants, setParticipants] = useState<ParticipantRoster | null>(null);
  const [participantsError, setParticipantsError] = useState<string | null>(null);
  const [staffProfile, setStaffProfile] = useState<string | null>(null);
  const participantGeneration = useRef(0);
  useEffect(
    () => () => {
      participantGeneration.current++;
    },
    [classroomId],
  );
  const [tab, setTab] = useState<ClassroomTab>('students');
  const [dialog, setDialog] = useState<'single' | 'batch' | null>(null);
  const [editing, setEditing] = useState<ClassroomStudentSeat | null>(null);
  const [propertiesOpen, setPropertiesOpen] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // null = closed; [] = all active learners; non-empty = selected learner cards.
  const [accessCardIds, setAccessCardIds] = useState<string[] | null>(null);
  const [transferStudent, setTransferStudent] = useState<ClassroomStudentSeat | null>(null);
  const [codeEditor, setCodeEditor] = useState<ClassroomStudentSeat | null>(null);
  const [teacherTeam, setTeacherTeam] = useState<TeacherTeamState>({ kind: 'idle' });
  const [teacherInviteLink, setTeacherInviteLink] = useState<string | null>(null);
  const [showAllCodes, setShowAllCodes] = useState(false);
  const [codeEpoch, setCodeEpoch] = useState(0);
  const [shareError, setShareError] = useState<string | null>(null);
  const shareIdentity = useRef<object>({});
  const closeSharing = useCallback(() => {
    shareIdentity.current = {};
    setShareError(null);
    setSharing(false);
  }, []);
  const maskCodes = useCallback(() => {
    setShowAllCodes(false);
    setCodeEpoch((value) => value + 1);
    setTransferStudent(null);
    setCodeEditor(null);
    setAccessCardIds(null);
    closeSharing();
  }, [closeSharing]);
  const reloadParticipants = useCallback(async () => {
    const token = ++participantGeneration.current;
    setParticipants(null);
    setParticipantsError(null);
    const result = await participantsApi.roster(classroomId);
    if (token !== participantGeneration.current) return;
    if (result.ok) setParticipants(result.data);
    else {
      setParticipantsError(result.error.message);
      if ([401, 403].includes(result.status)) {
        maskCodes();
        setPage({ kind: 'error', message: 'Доступ к классу закрыт.' });
      }
    }
  }, [classroomId, maskCodes]);
  // Which learner is being looked at. A class page and a learner's page are the
  // same place at two depths, so this is state rather than another route.
  const [openStudent, setOpenStudent] = useState<string | null>(openSeatId ?? null);
  const feedback = useClassroomFeedback(
    JSON.stringify([classroomId, openStudent, page.kind, loadError]),
  );
  const setNotice = feedback.success;
  const setActionError = feedback.error;
  const [profileRevisions, setProfileRevisions] = useState<Record<string, number>>({});
  const profileView = useRef({ classroomId, seatId: openStudent });
  if (profileView.current.classroomId !== classroomId || profileView.current.seatId !== openStudent)
    profileView.current = { classroomId, seatId: openStudent };
  const renderedProfileView = profileView.current;
  const destination = useLearningDestination();
  useEffect(() => {
    if (destination.assignment) {
      setTab('gradebook');
      setOpenStudent(null);
    } else if (destination.joinRequest) {
      setTab('requests');
      setOpenStudent(null);
    } else if (destination.courseRun) {
      setTab('activities');
      setOpenStudent(null);
    }
  }, [destination.assignment, destination.joinRequest, destination.courseRun]);
  const summary = useClassroomMetrics(classroomId, page);
  useEffect(() => {
    if (summary.forbidden && page.kind !== 'error') {
      maskCodes();
      setPage({ kind: 'error', message: 'Доступ к классу закрыт.' });
    }
  }, [summary.forbidden, maskCodes, page.kind]);
  /** Чем упорядочен список учащихся. */
  const [rosterSort, setRosterSort] = useState<ClassroomRosterSort>('name');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc');
  function selectRosterSort(key: ClassroomRosterSort): void {
    setSortDirection(
      key === rosterSort
        ? sortDirection === 'asc'
          ? 'desc'
          : 'asc'
        : key === 'name' || key === 'code'
          ? 'asc'
          : 'desc',
    );
    setRosterSort(key);
  }
  function sortAccessibility(key: ClassroomRosterSort) {
    const selected = key === rosterSort;
    return {
      'aria-pressed': selected,
      'aria-description': selected
        ? sortDirection === 'asc'
          ? 'Текущая сортировка по возрастанию'
          : 'Текущая сортировка по убыванию'
        : 'Нажмите для сортировки по этому столбцу',
    } as const;
  }
  function sortMark(key: ClassroomRosterSort): JSX.Element {
    const mark = key === rosterSort ? (sortDirection === 'asc' ? '▴' : '▾') : '▹';
    return (
      <span className="classroom-roster-sort-mark" aria-hidden="true">
        {mark}
      </span>
    );
  }
  const [sharing, setSharing] = useState(false);
  const [search, setSearch] = useState('');
  const time = useSchoolTime();
  // Badges for the whole class in one answer, so the register does not ask
  // thirty times.
  const [awards, setAwards] = useState<Readonly<Record<string, string[]>>>({});

  const reload = useCallback(async () => {
    if (!loadScope.current.active) return;
    const request = ++loadScope.current.request;
    const currentRequest = () => loadScope.current.active && loadScope.current.request === request;
    try {
      const [classroom, roster] = await Promise.all([
        api.getClassroom(classroomId),
        api.listClassroomRoster(classroomId),
      ]);
      if (!currentRequest()) return;
      if (
        (!classroom.ok && [401, 403].includes(classroom.status)) ||
        (!roster.ok && [401, 403].includes(roster.status))
      ) {
        maskCodes();
        setPage({ kind: 'error', message: 'Доступ к классу закрыт.' });
        return;
      }
      if (!classroom.ok || !roster.ok) throw new Error('load failed');
      if (classroom.data.classroom.id !== classroomId) throw new Error('classroom mismatch');
      setPage({ kind: 'ready', classroom: classroom.data.classroom, students: roster.data.items });
      setLoadError(null);
      void reloadParticipants();
    } catch {
      if (!currentRequest()) return;
      maskCodes();
      setPage((current) =>
        current.kind === 'ready' && current.classroom.id === classroomId
          ? current
          : {
              kind: 'error',
              message: 'Не удалось открыть класс. Повторите попытку.',
            },
      );
      setLoadError('Не удалось обновить данные класса. Повторите загрузку.');
    }
  }, [classroomId, reloadParticipants, maskCodes]);

  useEffect(() => {
    loadScope.current.active = true;
    void reload();
    return () => {
      loadScope.current.active = false;
      loadScope.current.request += 1;
    };
  }, [reload]);

  useEffect(() => {
    void api.classroomAwards(classroomId).then((result) => {
      if (result.ok) setAwards(result.data.items);
    });
  }, [classroomId, openStudent]);

  const reloadTeacherTeam = useCallback(async () => {
    setTeacherTeam({ kind: 'loading' });
    try {
      const result = confirmedClassroomResult(
        await api.listClassroomTeachers(classroomId),
        'Не удалось загрузить преподавателей класса.',
      );
      setTeacherTeam({ kind: 'ready', teachers: result.items, invitations: result.invitations });
    } catch {
      setTeacherTeam({
        kind: 'error',
        message: 'Не удалось загрузить преподавателей класса. Повторите попытку.',
      });
    }
  }, [classroomId]);

  useEffect(() => {
    if (tab === 'teachers' && teacherTeam.kind === 'idle') void reloadTeacherTeam();
  }, [reloadTeacherTeam, tab, teacherTeam.kind]);

  async function copy(
    value: string,
    message: string,
    surface: 'page' | 'sharing' = 'page',
  ): Promise<void> {
    const identity = shareIdentity.current;
    if (surface === 'sharing') {
      setShareError(null);
    } else {
      feedback.clear();
    }
    const view = profileView.current;
    const scope = loadScope.current;
    const request = scope.request;
    const current = () =>
      loadScope.current === scope &&
      scope.active &&
      scope.request === request &&
      profileView.current === view &&
      (surface !== 'sharing' || shareIdentity.current === identity);
    try {
      await navigator.clipboard.writeText(value);
      if (!current()) return;
      setNotice(message);
    } catch {
      if (!current()) return;
      if (surface === 'sharing') {
        setShareError('Не удалось скопировать код. Выделите и скопируйте его вручную.');
      } else {
        feedback.error('Не удалось скопировать ссылку. Выделите и скопируйте её вручную.');
      }
    }
  }

  function action(
    key: string,
    fallback: string,
    work: () => Promise<void>,
    inlineError = false,
    shareAction = false,
  ): Promise<string | null> {
    const view = profileView.current;
    const identity = shareIdentity.current;
    return runClassroomAction(work, fallback, {
      start: () => {
        setBusy(key);
        if (shareAction) setShareError(null);
        else setActionError(null);
        setNotice(null);
      },
      fail: (error) => {
        if (!inlineError && loadScope.current.active && profileView.current === view) {
          if (shareAction) {
            if (shareIdentity.current === identity) setShareError(error);
          } else setActionError(error);
        }
      },
      finish: () => setBusy((current) => (current === key ? null : current)),
    });
  }

  function confirmClassroom(classroom: Classroom): void {
    setPage((current) => (current.kind === 'ready' ? { ...current, classroom } : current));
  }

  async function updateStudent(
    student: ClassroomStudentSeat,
    inlineError = false,
  ): Promise<string | null> {
    if (page.kind !== 'ready' || page.classroom.status !== 'active')
      return 'Класс недоступен для изменений.';
    const view = profileView.current;
    return action(
      `seat:${student.id}`,
      'Не удалось сохранить настройки ученика.',
      async () => {
        const response = await api.updateClassroomSeat(classroomId, student);
        if (!loadScope.current.active || profileView.current.classroomId !== classroomId) return;
        if (!response.ok && [401, 403].includes(response.status) && profileView.current === view) {
          maskCodes();
          setEditing(null);
          setPage({ kind: 'error', message: 'Доступ к классу закрыт.' });
        }
        const result = confirmedClassroomResult(
          response,
          'Не удалось сохранить настройки ученика.',
        );
        setPage((current) =>
          current.kind === 'ready'
            ? {
                ...current,
                students: current.students.map((row) =>
                  row.id === student.id
                    ? {
                        ...result.student,
                        // Settings responses do not carry the canonical learning counters.
                        assignedCount: row.assignedCount ?? 0,
                        submittedCount: row.submittedCount ?? 0,
                        awaitingReview: row.awaitingReview ?? 0,
                      }
                    : row,
                ),
              }
            : current,
        );
        setProfileRevisions((current) => ({
          ...current,
          [student.id]: (current[student.id] ?? 0) + 1,
        }));
        if (profileView.current === view)
          setEditing((current) => (current?.id === student.id ? null : current));
        if (profileView.current === view)
          setNotice(`Настройки «${result.student.displayLabel}» сохранены.`);
        await reload();
      },
      inlineError,
    );
  }

  if (page.kind === 'loading')
    return (
      <>
        <SystemToastViewport scopeKey={feedback.scopeKey} />
        <main
          id="main-content"
          className="portal-content classroom-workspace classroom-owner-workspace teacher-open-compact"
          role="status"
        >
          Загрузка класса…
        </main>
      </>
    );
  if (page.kind === 'error')
    return (
      <>
        <SystemToastViewport scopeKey={feedback.scopeKey} />
        <main
          id="main-content"
          className="portal-content classroom-workspace classroom-owner-workspace teacher-open-compact"
        >
          <button type="button" className="btn-ghost" onClick={onBack}>
            ← Мои классы
          </button>
          <div className="portal-empty" role="alert">
            <p>{page.message}</p>
            <button type="button" className="btn-secondary" onClick={() => void reload()}>
              Повторить
            </button>
          </div>
        </main>
      </>
    );

  const { classroom, students } = page;
  // A class of thirty is one screen of scrolling; finding one child in it
  // should not be.
  const needle = search.trim().toLocaleLowerCase('ru-RU');
  const visibleStudents =
    needle.length === 0
      ? students
      : students.filter(
          (student) =>
            student.displayLabel.toLocaleLowerCase('ru-RU').includes(needle) ||
            (student.studentCode ?? '').toLocaleLowerCase('en-US').includes(needle),
        );

  /**
   * Порядок в списке. Сортировка по имени — как в журнале; остальные три
   * отвечают на вопрос «кем заняться сейчас»: кто ждёт ответа, кто сдал больше
   * всех, кто давно не заходил.
   */
  const participantMetrics = new Map(participants?.items.map((item) => [item.seatId, item]));
  const sortedStudents = sortClassroomRoster(
    visibleStudents,
    rosterSort,
    sortDirection,
    participantMetrics,
  );

  // The journal (mode, month, search and filters) must stay mounted while
  // its learner profile is open. Unmounting here used to reset those choices.
  const studentNavigation =
    openStudent === null
      ? null
      : classroomStudentNavigation(
          sortClassroomRoster(students, rosterSort, sortDirection, participantMetrics),
          openStudent,
        );
  function openStudentProfile(seatId: string): void {
    // Any previously revealed credentials must not remain in the hidden
    // classroom subtree while the teacher is looking at one learner.
    maskCodes();
    setEditing(null);
    setActionError(null);
    setNotice(null);
    setOpenStudent(seatId);
  }

  const classLink = classroom.joinCode
    ? `${window.location.origin}/#/join-class?code=${encodeURIComponent(classroom.joinCode)}`
    : null;
  // A class put away opens for reading: last year's register and last year's
  // work are exactly what a teacher comes back for. Nothing about it changes
  // until it is brought back into service.
  const archived = classroom.status === 'archived';

  return (
    <ClassroomActionFeedbackProvider value={feedback}>
      <SystemToastViewport scopeKey={feedback.scopeKey} />
      <main
        id={openStudent === null ? 'main-content' : undefined}
        className="portal-content classroom-workspace classroom-owner-workspace teacher-open-compact"
        tabIndex={-1}
        aria-hidden={openStudent !== null ? true : undefined}
        style={openStudent !== null ? { display: 'none' } : undefined}
      >
        {/* Возврат и то, чей это класс, — одной строкой: раньше это были три
          строки одна над другой, и две из них ничего не решали. */}
        <header className="classroom-head classroom-head-compact">
          <div className="teacher-class-identity">
            <button type="button" className="classroom-back" onClick={onBack}>
              ← Мои классы
            </button>
            <div className="classroom-head-title">
              {onNavigateClassroom ? (
                <ClassroomNavigator
                  classroom={classroom}
                  onNavigateClassroom={onNavigateClassroom}
                />
              ) : (
                <h1>{classroom.title}</h1>
              )}
            </div>
          </div>
          <div className="teacher-class-status">
            <ClassroomMetrics data={summary.data?.totals ?? null} />
            {/* The code is a chip and a button, not a panel. It is needed twice a
            lesson and read from across a room, so the place it is read properly
            is the full screen behind "Поделиться" — not a block that competes
            with the register for the top of every visit. An archived class has
            no code to give out; what it has is a way back into service. */}
            <div className="classroom-head-code">
              {archived ? (
                <button
                  type="button"
                  className="portal-create-button"
                  disabled={busy === 'status'}
                  onClick={async () => {
                    await action('status', 'Не удалось вернуть класс из архива.', async () => {
                      const result = confirmedClassroomResult(
                        await api.setClassroomStatus(classroomId, 'active'),
                        'Не удалось вернуть класс из архива.',
                      );
                      if (result.classroom) confirmClassroom(result.classroom);
                      setNotice(
                        'Класс вернулся из архива. Выдайте новый код, чтобы впустить учеников.',
                      );
                      await reload();
                    });
                  }}
                >
                  Вернуть из архива
                </button>
              ) : (
                <>
                  {classroom.joinCode ? (
                    <StudentCodeButton
                      code={classroom.joinCode}
                      label="код класса"
                      className="classroom-code-chip"
                      showAll={true}
                      epoch={codeEpoch}
                      onCopied={() => setNotice('Код класса скопирован.')}
                      onDenied={() =>
                        setActionError(
                          'Не удалось скопировать код. Выделите и скопируйте его вручную.',
                        )
                      }
                    />
                  ) : (
                    <span className="classroom-code-chip is-closed">Вход закрыт</span>
                  )}
                  <button
                    type="button"
                    className="portal-create-button"
                    onClick={() => {
                      shareIdentity.current = {};
                      setShareError(null);
                      setSharing(true);
                    }}
                    aria-label="Поделиться классом"
                  >
                    <span>Поделиться</span>
                  </button>
                </>
              )}
            </div>
          </div>
        </header>

        {archived ? (
          <p className="classroom-archived-note" role="status">
            Класс в архиве с {time.date(classroom.archivedAt ?? classroom.createdAt)} — вход по коду
            закрыт, список и работы доступны для чтения.
          </p>
        ) : null}

        {summary.error ? (
          <p role="alert">
            Показатели: {summary.error}{' '}
            <button type="button" onClick={summary.retry}>
              Повторить
            </button>
          </p>
        ) : null}

        {/* The tabs and the one switch that applies to every learner share a row:
          both are about the class as a whole, and the switch used to be a
          banner of its own that pushed the register below the fold. */}
        <div className="classroom-tabbar">
          <label className="classroom-mobile-section">
            <span className="sr-only">Раздел класса</span>
            <select
              aria-label="Раздел класса"
              value={tab}
              onChange={(event) => {
                const item = TABS.find((entry) => entry.id === event.currentTarget.value);
                if (item) setTab(item.id);
              }}
            >
              {TABS.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          <SystemTabs
            items={TABS}
            active={tab}
            onChange={setTab}
            label="Разделы класса"
            className="classroom-workspace-tabs"
          />
          {tab === 'students' ? (
            <div className="classroom-roster-toolbar">
              <div className="classroom-roster-actions">
                <button
                  type="button"
                  className="portal-create-button"
                  disabled={archived}
                  onClick={() => setDialog('single')}
                  aria-label="Добавить ученика"
                >
                  <PlusIcon />
                  <span className="classroom-desktop-label">Добавить ученика</span>
                  <span className="classroom-mobile-label">Ученик</span>
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={archived}
                  onClick={() => setDialog('batch')}
                  aria-label="Добавить списком"
                >
                  <span className="classroom-desktop-label">Добавить списком</span>
                  <span className="classroom-mobile-label">Списком</span>
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={students.length === 0 || !classroom.joinCode}
                  onClick={() => setAccessCardIds([])}
                  aria-label="Карточки доступа"
                >
                  <span className="classroom-desktop-label">Карточки доступа</span>
                  <span className="classroom-mobile-label">Карточки</span>
                </button>
                <ClassroomAssignmentIssuer classroomId={classroomId} archived={archived} compact />
              </div>
              <button
                type="button"
                className="btn-secondary classroom-mobile-code-toggle"
                aria-label={
                  showAllCodes ? 'Скрыть все коды учеников' : 'Показать все коды учеников'
                }
                aria-pressed={showAllCodes}
                title={showAllCodes ? 'Скрыть все коды учеников' : 'Показать все коды учеников'}
                onClick={() => {
                  setShowAllCodes((value) => !value);
                  setCodeEpoch((value) => value + 1);
                }}
              >
                Коды
              </button>
              <label className="classroom-roster-search">
                <span className="sr-only">Поиск учащихся</span>
                <input
                  type="search"
                  placeholder="Поиск учащихся"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </label>
              <label className="classroom-mobile-sort">
                <span className="sr-only">Сортировка учащихся</span>
                <select
                  aria-label="Сортировка учащихся"
                  value={rosterSort + ':' + sortDirection}
                  onChange={(event) => {
                    const option = MOBILE_ROSTER_SORTS.find(
                      (item) => item.value === event.currentTarget.value,
                    );
                    if (option) {
                      setRosterSort(option.key);
                      setSortDirection(option.direction);
                    }
                  }}
                >
                  {MOBILE_ROSTER_SORTS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          ) : null}
        </div>

        {loadError ? (
          <p className="form-error" role="alert">
            {loadError}
            <button
              type="button"
              className="btn-ghost"
              disabled={Boolean(busy)}
              onClick={() => {
                setLoadError(null);
                void reload();
              }}
            >
              Повторить загрузку
            </button>
          </p>
        ) : null}
        {tab === 'requests' ? (
          <section className="classroom-tab-panel">
            <ClassroomJoinRequests
              classroomId={classroom.id}
              onChanged={() => void reload()}
              expanded
            />
            <DepartedStudents key={classroom.id} classroomId={classroom.id} />
          </section>
        ) : null}
        {tab === 'settings' ? (
          <section className="classroom-tab-panel classroom-settings-panel">
            <h2>Настройки класса</h2>
            <div className="classroom-settings-columns">
              <div className="classroom-settings-column">
                <fieldset className="classroom-safety-settings">
                  <legend>Свойства и безопасность</legend>
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={archived}
                    onClick={() => setPropertiesOpen(true)}
                  >
                    Название и свойства класса
                  </button>
                  <label className="classroom-safe-switch">
                    <span>Безопасный режим для всех</span>
                    <input
                      type="checkbox"
                      checked={classroom.safeModeDefault}
                      disabled={Boolean(busy) || archived}
                      aria-describedby="classroom-protection-help"
                      onChange={async (event) => {
                        const safeMode = event.currentTarget.checked;
                        await action(
                          'policy',
                          'Не удалось сохранить безопасный режим класса.',
                          async () => {
                            const result = confirmedClassroomResult(
                              await api.updateClassroomPolicy(classroomId, safeMode),
                              'Не удалось сохранить безопасный режим класса.',
                            );
                            confirmClassroom(result.classroom);
                            setNotice(
                              result.classroom.safeModeDefault
                                ? 'Безопасный режим включён для класса.'
                                : 'Общий безопасный режим выключен. Индивидуальные настройки сохранены.',
                            );
                            await reload();
                          },
                        );
                      }}
                    />
                    <i aria-hidden="true" />
                  </label>
                  <small id="classroom-protection-help">
                    {SAFE_MODE_PUBLICATION_HELP} Личная защита ученика сохраняется.
                  </small>
                </fieldset>
                <ClassroomProjectSettings
                  classroomId={classroomId}
                  readOnly={archived || Boolean(busy)}
                />
                <ClassroomGamesSettings
                  classroomId={classroomId}
                  readOnly={archived || Boolean(busy)}
                />
                <ClassroomRatingSettings
                  classroomId={classroomId}
                  readOnly={archived}
                  onSaved={() => void reloadParticipants()}
                />
                <ClassroomAiAccess
                  key={classroomId}
                  classroomId={classroomId}
                  readOnly={archived}
                />
                <LearningNotificationPreferences classroomId={classroomId} />
              </div>
              <div className="classroom-settings-column">
                <ClassroomGradingScheme classroomId={classroomId} section="manual" />
                <ClassroomGradingScheme classroomId={classroomId} section="assignments" />
                <ClassroomLearningReminders classroomId={classroomId} />
              </div>
            </div>
          </section>
        ) : null}
        {propertiesOpen ? (
          <ClassroomPropertiesModal
            classroom={classroom}
            onClose={() => setPropertiesOpen(false)}
            onSaved={(saved) => {
              confirmClassroom(saved);
              setPropertiesOpen(false);
              void reload();
            }}
          />
        ) : null}
        {tab === 'students' ? (
          <section className="classroom-roster-panel">
            {participantsError ? (
              <p role="alert">
                Показатели участников: {participantsError}{' '}
                <button type="button" onClick={() => void reloadParticipants()}>
                  Повторить
                </button>
              </p>
            ) : null}
            {/* Actions on the left, finding on the right: the two things a
              teacher does to a register, in the order they do them. */}
            {students.length === 0 ? (
              <div className="classroom-roster-empty">
                <span>
                  <ClassesIcon />
                </span>
                <h3>В классе пока нет учеников</h3>
                <p>Добавьте одного ученика или вставьте готовый список.</p>
              </div>
            ) : (
              <>
                <div className="classroom-roster-table" role="table" aria-label="Ученики класса">
                  <div className="classroom-roster-head" role="row">
                    <span role="columnheader">№</span>
                    {/* Заголовки сортируют: колонка, которая только сообщает,
                    заставляет искать нужного человека глазами. */}
                    <button
                      type="button"
                      className={`classroom-roster-sort${rosterSort === 'name' ? ' is-active' : ''}`}
                      {...sortAccessibility('name')}
                      onClick={() => selectRosterSort('name')}
                    >
                      Ученик{sortMark('name')}
                    </button>
                    <button
                      type="button"
                      className="classroom-roster-sort"
                      onClick={() => {
                        setShowAllCodes((value) => !value);
                        setCodeEpoch((value) => value + 1);
                      }}
                      aria-pressed={showAllCodes}
                      title={
                        showAllCodes ? 'Скрыть все коды учеников' : 'Показать все коды учеников'
                      }
                    >
                      Код
                    </button>
                    {/* Две сортировки на одну колонку: «кто сделал больше» и
                    «кто ждёт ответа» — разные вопросы к одним и тем же числам. */}
                    <span className="classroom-roster-sortgroup">
                      <button
                        type="button"
                        className={`classroom-roster-sort${rosterSort === 'submitted' ? ' is-active' : ''}`}
                        {...sortAccessibility('submitted')}
                        onClick={() => selectRosterSort('submitted')}
                      >
                        Сдано{sortMark('submitted')}
                      </button>
                      <button
                        type="button"
                        className={`classroom-roster-sort${rosterSort === 'awaiting' ? ' is-active' : ''}`}
                        {...sortAccessibility('awaiting')}
                        onClick={() => selectRosterSort('awaiting')}
                      >
                        ждут{sortMark('awaiting')}
                      </button>
                    </span>
                    <button
                      type="button"
                      className={`classroom-roster-sort${rosterSort === 'active' ? ' is-active' : ''}`}
                      {...sortAccessibility('active')}
                      onClick={() => selectRosterSort('active')}
                    >
                      Активность{sortMark('active')}
                    </button>
                    <button
                      type="button"
                      className={
                        'classroom-roster-sort' + (rosterSort === 'safe' ? ' is-active' : '')
                      }
                      {...sortAccessibility('safe')}
                      onClick={() => selectRosterSort('safe')}
                    >
                      Защита{sortMark('safe')}
                    </button>
                    <span className="sr-only">Действия</span>
                    <button
                      type="button"
                      className={
                        'classroom-roster-sort participant-column' +
                        (rosterSort === 'works' ? ' is-active' : '')
                      }
                      {...sortAccessibility('works')}
                      onClick={() => selectRosterSort('works')}
                    >
                      Работы{sortMark('works')}
                    </button>
                    <button
                      type="button"
                      className={
                        'classroom-roster-sort participant-column' +
                        (rosterSort === 'rating' ? ' is-active' : '')
                      }
                      {...sortAccessibility('rating')}
                      onClick={() => selectRosterSort('rating')}
                    >
                      Рейтинг{sortMark('rating')}
                    </button>
                  </div>
                  {sortedStudents.length === 0 ? (
                    <p className="classroom-search-empty" role="status">
                      Учащиеся не найдены. Измените имя или код в поиске.
                    </p>
                  ) : null}
                  {sortedStudents.map((student, index) => (
                    <div className="classroom-roster-row" role="row" key={student.id}>
                      <span className="classroom-roster-index" role="cell">
                        {index + 1}
                      </span>
                      {/* The name is the way in: a register tells you who is here,
                      and the next thing a teacher wants is how they are doing. */}
                      <button
                        type="button"
                        className="classroom-student-name"
                        onClick={() => openStudentProfile(student.id)}
                      >
                        <img
                          className="classroom-seat-avatar"
                          src={
                            participantMetrics.get(student.id)?.avatarUrl ??
                            seatAvatar(student.id, student.avatarKey).src
                          }
                          alt=""
                          width={38}
                          height={38}
                          loading="lazy"
                        />
                        <span>
                          <strong>
                            {student.displayLabel}
                            <SeatAwardRow keys={awards[student.id] ?? []} size="small" />
                          </strong>
                          <small className="classroom-seen-mobile">
                            {student.lastActiveAt
                              ? time.dateTime(student.lastActiveAt)
                              : 'Ещё не входил'}
                          </small>
                          {student.status === 'suspended' ? (
                            <small>Доступ приостановлен</small>
                          ) : null}
                        </span>
                      </button>
                      <div className="classroom-row-details">
                        <span className="participant-roster-numbers" role="cell">
                          <span
                            title="Всего работ, включая архив"
                            aria-label={`Всего работ: ${student.displayLabel}`}
                          >
                            <small>Работы</small>{' '}
                            <strong>
                              {participantMetrics.get(student.id)?.totalWorks ??
                                (participantsError ? 'Ошибка' : participants ? '—' : '…')}
                            </strong>
                          </span>
                          <span
                            aria-label={`Рейтинг: ${student.displayLabel}`}
                            title="Рейтинг активности класса, не школьная оценка"
                          >
                            <small>Рейтинг</small>{' '}
                            {participantMetrics.get(student.id)?.score == null ? (
                              participants ? (
                                participantMetrics.has(student.id) ? (
                                  'Выключен'
                                ) : (
                                  'Недоступен'
                                )
                              ) : participantsError ? (
                                'Ошибка'
                              ) : (
                                '…'
                              )
                            ) : (
                              <strong>{participantMetrics.get(student.id)?.score}</strong>
                            )}
                          </span>
                        </span>
                        {student.loginMethod === 'account' ? (
                          <span className="classroom-account-entry">Аккаунт</span>
                        ) : (
                          <StudentCodeButton
                            code={student.studentCode}
                            showAll={showAllCodes}
                            epoch={codeEpoch}
                            onEdit={archived || busy ? undefined : () => setCodeEditor(student)}
                            onCopied={() => {
                              setActionError(null);
                              setNotice('Код ученика скопирован.');
                            }}
                            onDenied={() => {
                              setNotice(null);
                              setActionError(
                                'Не удалось скопировать код. Выделите и скопируйте его вручную.',
                              );
                            }}
                          />
                        )}
                        {/* Сколько сдано из выданного и ждёт ли что-то ответа.
                      Преподаватель видел «ждут проверки» в списке классов,
                      заходил внутрь — и не мог понять, кто именно ждёт. */}
                        <span className="classroom-roster-progress">
                          <span className="classroom-roster-done">
                            {student.submittedCount ?? 0}/{student.assignedCount ?? 0}
                          </span>
                          {(student.awaitingReview ?? 0) > 0 ? (
                            <em
                              title="Ожидают проверки"
                              aria-label={'Ждут проверки: ' + student.awaitingReview}
                            >
                              <span className="classroom-awaiting-label">Ждут: </span>
                              {student.awaitingReview}
                            </em>
                          ) : null}
                        </span>
                        <span className="classroom-roster-seen">
                          {student.lastActiveAt
                            ? time.dateTime(student.lastActiveAt)
                            : 'Ещё не входил'}
                        </span>
                        <label className="classroom-seat-safe" title="Безопасный режим">
                          <input
                            type="checkbox"
                            checked={student.safeMode}
                            disabled={Boolean(busy) || archived}
                            aria-label={`Безопасный режим: ${student.displayLabel}`}
                            onChange={() =>
                              void updateStudent({ ...student, safeMode: !student.safeMode })
                            }
                          />
                          <i aria-hidden="true" />
                          {/* On a phone the column heading is gone, so the row has to
                        say what the switch is about. */}
                          <span className="classroom-seat-safe-name" aria-hidden="true">
                            Защита
                          </span>
                          <span>{student.safeMode ? 'Включён' : 'Выключен'}</span>
                        </label>
                      </div>
                      <Dropdown
                        className="classroom-row-menu"
                        ariaLabel={`Действия: ${student.displayLabel}`}
                        label="•••"
                      >
                        {(close) => (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                close();
                                setOpenStudent(student.id);
                              }}
                            >
                              Открыть страницу
                            </button>
                            <button
                              type="button"
                              disabled={archived}
                              onClick={() => {
                                close();
                                setEditing(student);
                              }}
                            >
                              Изменить данные
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                close();
                                setAccessCardIds([student.id]);
                              }}
                            >
                              Карточка доступа
                            </button>
                            <button
                              type="button"
                              disabled={
                                archived || Boolean(busy) || student.loginMethod === 'account'
                              }
                              onClick={() => {
                                close();
                                setCodeEditor(student);
                              }}
                            >
                              Изменить код ученика
                            </button>
                            <button
                              type="button"
                              disabled={archived}
                              onClick={() => {
                                close();
                                void updateStudent({
                                  ...student,
                                  status: student.status === 'suspended' ? 'active' : 'suspended',
                                });
                              }}
                            >
                              {student.status === 'suspended'
                                ? 'Вернуть доступ'
                                : 'Приостановить доступ'}
                            </button>
                            <button
                              type="button"
                              disabled={archived || Boolean(busy)}
                              onClick={() => {
                                close();
                                setTransferStudent(student);
                              }}
                            >
                              Перевести в другой класс
                            </button>
                            <button
                              type="button"
                              className="danger"
                              disabled={archived}
                              onClick={async () => {
                                close();
                                if (
                                  !window.confirm(
                                    `Удалить ${student.displayLabel} из класса? Его вход будет закрыт.`,
                                  )
                                )
                                  return;
                                await action(
                                  `remove:${student.id}`,
                                  'Не удалось удалить ученика из класса.',
                                  async () => {
                                    confirmedClassroomResult(
                                      await api.removeClassroomSeat(classroomId, student.id),
                                      'Не удалось удалить ученика из класса.',
                                    );
                                    setNotice(`${student.displayLabel} удалён из класса.`);
                                    await reload();
                                  },
                                );
                              }}
                            >
                              Удалить из класса
                            </button>
                          </>
                        )}
                      </Dropdown>
                    </div>
                  ))}
                </div>
              </>
            )}
          </section>
        ) : null}

        {tab === 'projects' ? (
          <>
            {!archived ? (
              <Suspense fallback={null}>
                <StudentPublicationReviewQueue key={classroomId} scope={{ classroomId }} />
              </Suspense>
            ) : null}
            <ClassroomStudentProjects classroomId={classroomId} onOpenProject={onOpenProject} />
          </>
        ) : null}
        {tab === 'activities' ? (
          <ClassroomLearning
            classroomId={classroomId}
            archived={archived}
            onOpenProject={(projectId, moduleKey) => onOpenProject(projectId, moduleKey)}
          />
        ) : null}
        {tab === 'gradebook' ? (
          <ClassroomGradebook classroomId={classroomId} onOpenStudent={openStudentProfile} />
        ) : null}
        {tab === 'moderation' ? <ClassroomStudentHistory classroomId={classroomId} /> : null}
        {tab === 'teachers' ? (
          <section className="classroom-tab-panel classroom-teacher-panel">
            <div className="classroom-teacher-heading">
              <div>
                <h2>Преподаватели</h2>
              </div>
              {classroom.teacherRole === 'owner' ? (
                <button
                  type="button"
                  className="portal-create-button"
                  disabled={busy === 'teacher-invite'}
                  onClick={async () => {
                    await action('teacher-invite', 'Не удалось создать приглашение.', async () => {
                      const result = confirmedClassroomResult(
                        await api.createClassroomTeacherInvitation(classroomId),
                        'Не удалось создать приглашение.',
                      );
                      setTeacherInviteLink(
                        new URL(result.invitation.invitePath, window.location.origin).href,
                      );
                      setNotice('Ссылка для коллеги создана и действует 7 дней.');
                      await reloadTeacherTeam();
                    });
                  }}
                >
                  <PlusIcon /> Пригласить коллегу
                </button>
              ) : null}
            </div>

            {classroom.teacherRole === 'co_teacher' ? (
              <div className="classroom-teacher-role-note">
                <strong>Вы — коллега-преподаватель</strong>
                <span>
                  Вы можете вести этот класс наравне с основным преподавателем. Состав команды и
                  приглашения изменяет владелец класса.
                </span>
              </div>
            ) : null}

            {teacherInviteLink ? (
              <div className="classroom-teacher-invite-link" role="status">
                <div>
                  <strong>Ссылка для приглашения</strong>
                  <span>
                    Отправьте её одному преподавателю. Ссылка перестанет работать после принятия.
                  </span>
                </div>
                <div>
                  <input
                    value={teacherInviteLink}
                    readOnly
                    aria-label="Ссылка для приглашения преподавателя"
                  />
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => void copy(teacherInviteLink, 'Ссылка для коллеги скопирована.')}
                  >
                    Копировать
                  </button>
                </div>
              </div>
            ) : null}

            {teacherTeam.kind === 'loading' || teacherTeam.kind === 'idle' ? (
              <div className="classroom-teacher-loading" role="status">
                Загружаем команду класса…
              </div>
            ) : null}
            {teacherTeam.kind === 'error' ? (
              <div className="classroom-teacher-error" role="alert">
                <p>{teacherTeam.message}</p>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => void reloadTeacherTeam()}
                >
                  Повторить
                </button>
              </div>
            ) : null}
            {teacherTeam.kind === 'ready' ? (
              <>
                {staffProfile ? (
                  <ClassroomStaffProfile
                    classroomId={classroomId}
                    accountId={staffProfile}
                    onClose={() => setStaffProfile(null)}
                  />
                ) : null}
                {classroom.workspaceKind !== 'personal' ? (
                  <ClassroomParticipantManagers
                    classroomId={classroomId}
                    onOpen={setStaffProfile}
                  />
                ) : null}
                <div className="classroom-teacher-list" aria-label="Преподаватели класса">
                  {teacherTeam.teachers.map((teacher) => (
                    <article className="classroom-teacher-card" key={teacher.accountId}>
                      <span className="classroom-teacher-avatar" aria-hidden="true">
                        <img
                          src={
                            teacher.avatarDataUrl ?? defaultAvatarForAccount(teacher.accountId).src
                          }
                          alt=""
                        />
                      </span>
                      <div>
                        <button
                          type="button"
                          className="participant-staff-name"
                          onClick={() => setStaffProfile(teacher.accountId)}
                        >
                          <strong>{teacher.displayName}</strong>
                        </button>
                        <span>
                          {teacher.role === 'owner' ? 'Основной преподаватель' : 'Преподаватель'}
                        </span>
                      </div>
                      <em className={teacher.role === 'owner' ? 'owner' : undefined}>
                        {teacher.role === 'owner' ? 'Владелец' : 'Совместный доступ'}
                      </em>
                      {classroom.teacherRole === 'owner' && teacher.role === 'co_teacher' ? (
                        <button
                          type="button"
                          className="classroom-teacher-remove"
                          disabled={busy === `teacher:${teacher.accountId}`}
                          onClick={async () => {
                            if (
                              !window.confirm(
                                `Закрыть ${teacher.displayName} доступ к этому классу?`,
                              )
                            )
                              return;
                            await action(
                              `teacher:${teacher.accountId}`,
                              'Не удалось удалить преподавателя.',
                              async () => {
                                confirmedClassroomResult(
                                  await api.removeClassroomTeacher(classroomId, teacher.accountId),
                                  'Не удалось удалить преподавателя.',
                                );
                                setNotice('Коллега удалён из класса.');
                                await reloadTeacherTeam();
                              },
                            );
                          }}
                        >
                          Удалить
                        </button>
                      ) : null}
                    </article>
                  ))}
                </div>

                {classroom.teacherRole === 'owner' && teacherTeam.invitations.length > 0 ? (
                  <div className="classroom-teacher-pending">
                    <h3>Ожидают принятия</h3>
                    {teacherTeam.invitations.map((invitation) => (
                      <div key={invitation.id}>
                        <span>
                          <strong>Приглашение для коллеги</strong>
                          <small>Действует до {time.longDateTime(invitation.expiresAt)}</small>
                        </span>
                        <button
                          type="button"
                          className="btn-ghost"
                          disabled={busy === `invitation:${invitation.id}`}
                          onClick={async () => {
                            await action(
                              `invitation:${invitation.id}`,
                              'Не удалось отозвать приглашение.',
                              async () => {
                                confirmedClassroomResult(
                                  await api.revokeClassroomTeacherInvitation(
                                    classroomId,
                                    invitation.id,
                                  ),
                                  'Не удалось отозвать приглашение.',
                                );
                                setTeacherInviteLink(null);
                                setNotice('Приглашение отозвано.');
                                await reloadTeacherTeam();
                              },
                            );
                          }}
                        >
                          Отозвать
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}

                {classroom.teacherRole === 'owner' && teacherTeam.teachers.length === 1 ? (
                  <div className="classroom-teacher-empty">
                    <strong>Вы пока ведёте класс самостоятельно</strong>
                    <span>Пригласите до пяти коллег по защищённой ссылке.</span>
                  </div>
                ) : null}
              </>
            ) : null}
          </section>
        ) : null}

        {sharing ? (
          <ClassShareScreen
            title={classroom.title}
            joinCode={classroom.joinCode}
            joinUrl={classLink}
            busy={busy === 'code'}
            error={shareError}
            onCopyCode={() => void copy(classroom.joinCode as string, 'Код скопирован.', 'sharing')}
            onCopyLink={() => void copy(classLink as string, 'Ссылка скопирована.', 'sharing')}
            onRotate={async () => {
              const identity = shareIdentity.current;
              const view = profileView.current;
              await action(
                'code',
                'Не удалось сменить код класса.',
                async () => {
                  const result = confirmedClassroomResult(
                    await api.rotateClassroomJoinCode(classroomId),
                    'Не удалось сменить код класса.',
                  );
                  if (!loadScope.current.active || profileView.current.classroomId !== classroomId)
                    return;
                  confirmClassroom(result.classroom);
                  if (profileView.current !== view || shareIdentity.current !== identity) return;
                  setNotice(
                    'Код класса обновлён. Старые карточки больше не подходят — распечатайте новые.',
                  );
                  closeSharing();
                  setAccessCardIds([]);
                },
                false,
                true,
              );
            }}
            onRevoke={async () => {
              const identity = shareIdentity.current;
              const view = profileView.current;
              await action(
                'code',
                'Не удалось закрыть вход.',
                async () => {
                  const result = confirmedClassroomResult(
                    await api.revokeClassroomJoinCode(classroomId),
                    'Не удалось закрыть вход.',
                  );
                  if (!loadScope.current.active || profileView.current.classroomId !== classroomId)
                    return;
                  confirmClassroom(result.classroom);
                  if (profileView.current !== view || shareIdentity.current !== identity) return;
                  setNotice('Вход по коду закрыт.');
                },
                false,
                true,
              );
            }}
            onClose={closeSharing}
          />
        ) : null}

        {transferStudent && (
          <ClassroomTransferDialog
            key={classroomId + transferStudent.id}
            classroomId={classroomId}
            student={transferStudent}
            onClose={() => setTransferStudent(null)}
            onSaved={(status) => {
              setTransferStudent(null);
              setNotice(
                status === 'approved' ? 'Ученик переведён.' : 'Заявка на перевод отправлена.',
              );
              void reload();
            }}
          />
        )}
        {dialog === 'single' ? (
          <StudentDialog
            student={null}
            onClose={() => setDialog(null)}
            onSaved={async (input) => {
              const result = await api.addClassroomSeat(classroomId, {
                displayLabel: input.displayLabel,
                safeMode: input.safeMode,
              });
              if (!result.ok) return result.error.message || 'Не удалось добавить ученика.';
              setDialog(null);
              setNotice(
                `${result.data.student.displayLabel} добавлен. Код доступен в списке и карточке доступа.`,
              );
              await reload();
              return null;
            }}
          />
        ) : null}
        {dialog === 'batch' ? (
          <BatchDialog
            classroomId={classroomId}
            onClose={() => setDialog(null)}
            onCommitted={async (created, skipped) => {
              setNotice(
                `Добавлено учеников: ${created}.${skipped > 0 ? ` Не добавлено строк: ${skipped}.` : ''}`,
              );
              await reload();
            }}
            onOpenCards={(seatIds) => {
              setDialog(null);
              setAccessCardIds(seatIds);
            }}
          />
        ) : null}
      </main>
      {editing && !archived ? (
        <StudentDialog
          key={editing.id}
          student={editing}
          onClose={() => setEditing(null)}
          onSaved={(input) => updateStudent({ ...editing, ...input }, true)}
        />
      ) : null}
      {accessCardIds !== null ? (
        <StudentAccessCards
          classroomTitle={classroom.title}
          classCode={classroom.joinCode}
          students={students}
          initialStudentIds={accessCardIds}
          onClose={() => setAccessCardIds(null)}
        />
      ) : null}
      {codeEditor && !archived && codeEditor.loginMethod === 'student_code' ? (
        <StudentCodeDialog
          key={codeEditor.id}
          classroomId={classroomId}
          student={codeEditor}
          onForbidden={() => {
            if (profileView.current !== renderedProfileView) return;
            maskCodes();
            setPage({ kind: 'error', message: 'Доступ к классу закрыт.' });
          }}
          onClose={() => setCodeEditor((current) => (current === codeEditor ? null : current))}
          onSaved={async (studentCode) => {
            if (!loadScope.current.active || profileView.current.classroomId !== classroomId)
              return;
            const seatId = codeEditor.id;
            // The confirmed code is authoritative even when the following GET fails.
            // Preserve Account/Seat admission semantics and all canonical counters.
            setPage((current) =>
              current.kind === 'ready' && current.classroom.id === classroomId
                ? {
                    ...current,
                    students: current.students.map((student) =>
                      student.id === seatId && student.loginMethod === 'student_code'
                        ? { ...student, studentCode, loginHandle: studentCode }
                        : student,
                    ),
                  }
                : current,
            );
            setProfileRevisions((current) => ({
              ...current,
              [seatId]: (current[seatId] ?? 0) + 1,
            }));
            if (profileView.current === renderedProfileView) {
              maskCodes();
              setNotice('Код ученика изменён. Старый код больше не действует.');
            }
            await reload();
          }}
        />
      ) : null}
      {openStudent !== null && studentNavigation !== null ? (
        <ClassroomStudentPage
          classSafeMode={classroom.safeModeDefault}
          classroomId={classroomId}
          classroomTitle={classroom.title}
          seatId={openStudent}
          navigation={studentNavigation}
          profileRevision={profileRevisions[openStudent] ?? 0}
          seatActions={{
            busy:
              Boolean(busy) || editing !== null || codeEditor !== null || accessCardIds !== null,
            readOnly: archived,
            studentCode:
              students.find((student) => student.id === openStudent)?.loginMethod ===
              'student_code',
            canOpenCard: Boolean(classroom.joinCode),
            error: null,
            onSettings: () => {
              const student = students.find((entry) => entry.id === openStudent);
              if (student && !archived && !busy && student.status !== 'suspended')
                setEditing(student);
            },
            onCode: () => {
              const student = students.find((entry) => entry.id === openStudent);
              if (
                student?.loginMethod === 'student_code' &&
                !archived &&
                !busy &&
                student.status !== 'suspended'
              )
                setCodeEditor(student);
            },
            onAccessCard: () => {
              const student = students.find((entry) => entry.id === openStudent);
              if (
                student &&
                !archived &&
                !busy &&
                classroom.joinCode &&
                student.status !== 'suspended'
              )
                setAccessCardIds([student.id]);
            },
            onSuspend: () => {
              const student = students.find((entry) => entry.id === openStudent);
              if (student && !archived && !busy)
                void updateStudent({
                  ...student,
                  status: student.status === 'suspended' ? 'active' : 'suspended',
                });
            },
            onSafeMode: async (safeMode) => {
              const student = students.find((entry) => entry.id === openStudent);
              if (!student || archived || busy || student.status === 'suspended')
                return 'Изменения недоступны.';
              return updateStudent({ ...student, safeMode }, true);
            },
          }}
          onNavigateStudent={openStudentProfile}
          onBack={() => {
            maskCodes();
            setEditing(null);
            setActionError(null);
            setOpenStudent(null);
            void reload();
          }}
          onOpenProject={(projectId, moduleKey) => onOpenProject(projectId, moduleKey, openStudent)}
        />
      ) : null}
    </ClassroomActionFeedbackProvider>
  );
}
import { DepartedStudents } from '../components/StudentTransferHistory';
import { ClassroomJoinRequests } from '../components/ClassroomJoinRequests';
