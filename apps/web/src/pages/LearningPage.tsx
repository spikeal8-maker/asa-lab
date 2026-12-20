import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { api, type ClassroomStudentSession, type LearnerResult, type SeatCourseRun } from '../api';
import { SeatAssignments } from '../components/SeatAssignments';
import { SeatCourses } from '../components/SeatCourses';
import { SelfStudyCourses } from '../components/SelfStudyCourses';
import { useSchoolTime } from '../components/school-time';
import {
  directReading,
  learnerActions,
  actionReason,
  learningActionHref,
  type LearningAction,
} from '../learning/learner-next-action';
import {
  SeatQuizzes,
  type SeatQuizDrafts,
  type SeatQuizDraftStore,
} from '../components/SeatQuizzes';
import { SeatResults } from '../components/SeatResults';
import { AttendedClassesPage } from './AttendedClassesPage';
import { canonicalLearningLabel } from '../learning/canonical-learning-presentation';
import { useLearningDestination } from '../learning/use-learning-destination';
import { subscribeTelemetry, telemetryContext } from '../telemetry-context';
import { PersonalProgress } from '../creator-portal/PersonalProgress';
import {
  usePersonalProgress,
  usePersonalRead,
  type OwnProgressActor,
} from '../creator-portal/personal-progress';
import './my-learning-workspace.css';

const sections = [
  ['overview', 'Обзор'],
  ['assignments', 'Задания'],
  ['courses', 'Курсы'],
  ['results', 'Результаты'],
  ['classes', 'Классы'],
  ['completed', 'Завершённое'],
  ['self', 'Самостоятельно'],
] as const;
type LearningSection = (typeof sections)[number][0];

export function hasCourseAssignment(runs: SeatCourseRun[], assignment: string): boolean {
  return runs.some((run) =>
    run.sections.some((section) =>
      section.lessons.some(
        (lesson) =>
          lesson.classroomAssignmentId === assignment ||
          lesson.activityOccurrences.some(
            (occurrence) => occurrence.classroomAssignmentId === assignment,
          ),
      ),
    ),
  );
}

export function learningSection(hash: string): LearningSection {
  const query = new URLSearchParams(hash.split('?')[1] ?? '');
  const explicit = sections.find(([id]) => id === query.get('view'));
  if (explicit) return explicit[0];
  if (query.has('journalColumn') || query.has('journalMonth')) return 'results';
  if (query.has('courseRun') || query.has('lesson')) return 'courses';
  if (query.has('assignment') || query.has('attempt')) return 'assignments';
  if (query.has('joinRequest') || query.has('learner')) return 'classes';
  return 'overview';
}

function sectionHref(section: LearningSection): string {
  const query = new URLSearchParams(window.location.hash.split('?')[1] ?? '');
  // A section choice starts at that section, without the previous work's focus.
  for (const key of ['assignment', 'attempt', 'courseRun', 'lesson']) query.delete(key);
  query.set('view', section);
  return `#/learning?${query}`;
}

/** An entity link resolves its actual course, standalone task or quiz destination. */
function assignmentHref(assignment: string): string {
  const query = new URLSearchParams(window.location.hash.split('?')[1] ?? '');
  for (const key of [
    'view',
    'assignment',
    'attempt',
    'courseRun',
    'lesson',
    'joinRequest',
    'journalColumn',
    'journalMonth',
  ])
    query.delete(key);
  query.set('assignment', assignment);
  return `#/learning?${query}`;
}

export function LearningPage({
  seat,
  actor,
  onOpenProject,
}: {
  readonly seat: ClassroomStudentSession | null;
  readonly actor: OwnProgressActor;
  readonly onOpenProject: (projectId: string, moduleKey: string) => void;
}): JSX.Element {
  const [hash, setHash] = useState(() => window.location.hash);
  // Continuity only fences UI work; the read APIs still prove all access.
  const continuity = useSyncExternalStore(
    subscribeTelemetry,
    () => telemetryContext().continuity,
    () => 0,
  );
  useEffect(() => {
    const sync = () => setHash(window.location.hash);
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);
  // Drafts survive section navigation only within the current learner lifetime.
  return (
    <LearningContext
      key={`${continuity}:${seat?.student.seatId ?? 'account'}:${seat?.expiresAt ?? ''}`}
      hash={hash}
      seat={seat}
      actor={actor}
      onOpenProject={onOpenProject}
    />
  );
}

function LearningContext({
  hash,
  seat,
  actor,
  onOpenProject,
}: {
  readonly hash: string;
  readonly seat: ClassroomStudentSession | null;
  readonly actor: OwnProgressActor;
  readonly onOpenProject: (projectId: string, moduleKey: string) => void;
}): JSX.Element {
  const [answers, update] = useState<SeatQuizDrafts>({});
  // A new destination still gets fresh reads and retires pending work.
  return (
    <LearningWorkspace
      key={hash}
      seat={seat}
      actor={actor}
      onOpenProject={onOpenProject}
      quizDrafts={{ answers, update }}
    />
  );
}

function LearningWorkspace({
  seat,
  actor,
  onOpenProject,
  quizDrafts,
}: {
  readonly seat: ClassroomStudentSession | null;
  readonly actor: OwnProgressActor;
  readonly onOpenProject: (projectId: string, moduleKey: string) => void;
  readonly quizDrafts: SeatQuizDraftStore;
}): JSX.Element {
  const [overviewEmpty, setOverviewEmpty] = useState(false);
  const requestedTab = learningSection(window.location.hash);
  const destination = useLearningDestination();
  const explicitView = new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('view');
  const hasExplicitView = sections.some(([id]) => id === explicitView);
  // Only an implicit assignment destination needs course discovery. An explicit
  // section remains authoritative even when a notification's focus is retained.
  const assignment =
    !hasExplicitView && requestedTab === 'assignments' ? destination.assignment : null;
  const [resolved, setResolved] = useState<{ key: string; course: boolean } | null>(null);
  const [lookupFailed, setLookupFailed] = useState(false);
  const [lookupRetry, setLookupRetry] = useState(0);
  const lookupKey = `${seat ? 'seat' : 'account'}:${assignment}`;
  const resolving = assignment !== null && resolved?.key !== lookupKey;
  const tab = !resolving && assignment && resolved?.course ? 'courses' : requestedTab;
  useEffect(() => {
    if (!assignment) return;
    let active = true;
    setLookupFailed(false);
    void (seat ? api.seatCourseRuns() : api.accountCourseRuns())
      .then((result) => {
        if (!active) return;
        if (result.ok)
          setResolved({
            key: lookupKey,
            course: hasCourseAssignment(result.data.items, assignment),
          });
        else setLookupFailed(true);
      })
      .catch(() => {
        if (active) setLookupFailed(true);
      });
    return () => {
      active = false;
    };
  }, [assignment, lookupKey, lookupRetry, seat]);
  const links =
    overviewEmpty && !seat && tab === 'overview'
      ? sections.filter(
          ([id]) => id === 'overview' || id === 'courses' || id === 'classes' || id === 'self',
        )
      : sections;
  const navigation = (
    <div className="learning-workspace-switcher">
      <nav
        aria-label="Разделы моего обучения"
        className="learning-workspace-nav asa-system-tabs"
        onFocusCapture={(event) => {
          const anchor = event.target;
          const rail = event.currentTarget;
          if (!(anchor instanceof HTMLAnchorElement)) return;
          const visible = rail.getBoundingClientRect();
          const focused = anchor.getBoundingClientRect();
          if (focused.left < visible.left) rail.scrollLeft -= visible.left - focused.left + 4;
          else if (focused.right > visible.right)
            rail.scrollLeft += focused.right - visible.right + 4;
        }}
      >
        {links.map(([id, title]) => (
          <a
            key={id}
            href={sectionHref(id)}
            aria-current={tab === id ? 'page' : undefined}
            ref={(node) => {
              if (!node || tab !== id) return;
              const rail = node.parentElement;
              if (rail && node.offsetLeft + node.offsetWidth > rail.clientWidth)
                rail.scrollLeft = node.offsetLeft - 6;
            }}
          >
            {title}
          </a>
        ))}
      </nav>
      <select
        className="learning-more"
        value=""
        aria-label="Ещё разделы обучения"
        onChange={(event) => {
          window.location.hash = event.target.value;
        }}
      >
        <option value="" disabled>
          Ещё
        </option>
        {links.map(([id, title]) => (
          <option key={id} value={sectionHref(id)}>
            {title}
          </option>
        ))}
      </select>
    </div>
  );

  return (
    <main id="main-content" className="portal-content learning-workspace" tabIndex={-1}>
      <header className="learning-workspace-heading">
        <div>
          <h1>Моё обучение</h1>
          {seat ? <p>Класс «{seat.classroom.title}»</p> : null}
        </div>
        <a href={sectionHref('classes')}>{seat ? 'Мой класс' : 'Войти в класс'}</a>
      </header>
      {navigation}
      <div className="learning-workspace-body" key={`${seat ? 'seat' : 'account'}:${tab}`}>
        {resolving ? (
          lookupFailed ? (
            <p role="alert">
              Не удалось найти задание в курсах.{' '}
              <button
                className="btn-secondary"
                onClick={() => setLookupRetry((value) => value + 1)}
              >
                Повторить
              </button>
            </p>
          ) : (
            <p role="status">Загружаем задание…</p>
          )
        ) : tab === 'overview' ? (
          <LearningOverview
            classroomTitle={seat?.classroom.title ?? ''}
            seat={seat !== null}
            actor={actor}
            onEmptyChange={setOverviewEmpty}
          />
        ) : tab === 'self' ? (
          !seat ? (
            <SelfStudyCourses />
          ) : (
            <section className="learning-empty" aria-label="Самостоятельное обучение">
              <h2>Учитесь в своём темпе</h2>
              <p>
                Для вашего учебного профиля доступны занятия преподавателя. Открытые курсы в
                «Знаниях» можно проходить с личной учётной записью.
              </p>
              <a href={sectionHref('courses')}>Перейти к моим курсам</a>
            </section>
          )
        ) : !seat ? (
          <AttendedClassesPage
            actor={actor}
            onOpenProject={onOpenProject}
            mode="learning"
            coursesHref={sectionHref('courses')}
            embedded
            section={tab}
            completedOnly={tab === 'completed'}
          />
        ) : tab === 'results' ? (
          <SeatResults />
        ) : tab === 'courses' ? (
          <SeatCourses actor={actor} onOpenProject={onOpenProject} />
        ) : tab === 'assignments' ? (
          <SeatWorkSection onOpenProject={onOpenProject} quizDrafts={quizDrafts} />
        ) : tab === 'completed' ? (
          <>
            <SeatCourses actor={actor} onOpenProject={onOpenProject} completedOnly />
            <CompletedSeatResults />
          </>
        ) : (
          <section className="learning-empty" aria-label="Мой класс">
            <h2>{seat.classroom.title}</h2>
            <p>Вы вошли по учебному профилю этого класса.</p>
            <a className="btn-secondary" href={sectionHref('results')}>
              Мой рейтинг и заслуги
            </a>
          </section>
        )}
      </div>
    </main>
  );
}

function LearningNextSteps({
  actions,
  now,
  results,
}: {
  readonly actions: readonly LearningAction[];
  readonly now: number;
  readonly results: readonly LearnerResult[];
}) {
  const time = useSchoolTime();
  const first = actions[0];
  if (!first) return null;
  const feedback =
    first.state === 'revise' && first.assignmentId
      ? results.find(
          (item) =>
            item.assignmentId === first.assignmentId &&
            item.canonicalState?.workflowState === 'changes_requested',
        )?.feedback
      : null;
  const context = (item: LearningAction) =>
    [item.classroomTitle, item.courseTitle, item.progress].filter(Boolean).join(' · ');
  const deadline = (item: LearningAction) =>
    item.dueAt ? 'Срок · ' + time.longDateTime(item.dueAt) : 'Без срока';
  // Leave space for a different reason instead of repeating several identical reminders.
  const reasons = new Set([actionReason(first, now)]);
  const secondary = actions
    .slice(1)
    .filter((item) => {
      const reason = actionReason(item, now);
      if (reason === 'Следующий шаг' || reasons.has(reason)) return false;
      reasons.add(reason);
      return true;
    })
    .slice(0, 2);
  return (
    <section aria-labelledby="learning-next-title" className="learning-next">
      <div className="learning-next-main">
        <div>
          <span className="learning-next-reason">{actionReason(first, now)}</span>
          <h2 id="learning-next-title">{first.title}</h2>
          {context(first) ? <p>{context(first)}</p> : null}
          <p>{deadline(first)}</p>
          {feedback ? <blockquote>{feedback}</blockquote> : null}
        </div>
        <a className="learning-next-open" href={learningActionHref(first, window.location.hash)}>
          {first.reading
            ? 'Открыть материал'
            : first.state === 'revise'
              ? 'Исправить работу'
              : first.state === 'resume'
                ? 'Продолжить'
                : 'Начать'}{' '}
          <span aria-hidden="true">→</span>
        </a>
      </div>
      {secondary.map((item) => (
        <a
          className="learning-next-other"
          key={learningActionHref(item, '')}
          href={learningActionHref(item, window.location.hash)}
        >
          <span>{actionReason(item, now)}</span>
          <strong>{item.title}</strong>
          <small>{[item.classroomTitle, deadline(item)].filter(Boolean).join(' · ')}</small>
        </a>
      ))}
    </section>
  );
}

function LearningOverview({
  seat,
  classroomTitle,
  actor,
  onEmptyChange,
}: {
  readonly seat: boolean;
  readonly classroomTitle: string;
  readonly actor: OwnProgressActor;
  readonly onEmptyChange: (empty: boolean) => void;
}): JSX.Element {
  const progress = usePersonalProgress(actor);
  const readAssignments = useCallback(
    (signal: AbortSignal) => (seat ? api.seatAssignments() : api.attendedAssignments(signal)),
    [seat],
  );
  const readCourses = useCallback(
    () => (seat ? api.seatCourseRuns() : api.accountCourseRuns()),
    [seat],
  );
  const readResults = useCallback(() => (seat ? api.seatResults() : api.accountResults()), [seat]);
  const assignments = usePersonalRead(progress.lifetime, readAssignments);
  const courses = usePersonalRead(progress.lifetime, readCourses);
  const results = usePersonalRead(progress.lifetime, readResults);
  const data = {
    assignments: assignments.data?.items ?? null,
    courses: courses.data?.items ?? null,
    results: results.data?.items ?? null,
  };
  const loading = assignments.loading || courses.loading || results.loading;
  const failed = assignments.error || courses.error || results.error;
  const settled =
    assignments.settled && courses.settled && results.settled && progress.summary.settled;
  const empty =
    settled &&
    !loading &&
    !failed &&
    !progress.summary.error &&
    progress.summary.data?.groups.availability === 'available' &&
    progress.groups.length === 0 &&
    data.assignments?.length === 0 &&
    data.courses?.length === 0 &&
    data.results?.length === 0;
  useEffect(() => onEmptyChange(Boolean(empty)), [empty, onEmptyChange]);
  const retry = () => {
    if (assignments.error) assignments.reload();
    if (courses.error) courses.reload();
    if (results.error) results.reload();
  };
  const metricItems = (
    [
      ['assignments', 'Задания', data.assignments],
      ['courses', data.courses?.some(directReading) ? 'Курсы и материалы' : 'Курсы', data.courses],
      ['results', 'Результаты', data.results],
    ] as const
  ).filter(([, , items]) => (items?.length ?? 0) > 0);
  const hasAssignments = (data.assignments?.length ?? 0) > 0;
  const hasResults = (data.results?.length ?? 0) > 0;
  const hasGroups = progress.groups.length > 0;
  const now = Date.now();
  const actions = learnerActions(
    data.assignments ?? [],
    data.courses ?? [],
    actor,
    classroomTitle,
    now,
  );
  return (
    <>
      <LearningNextSteps actions={actions} now={now} results={data.results ?? []} />
      {hasGroups ||
      progress.summary.error ||
      progress.summary.data?.groups.availability === 'unavailable' ? (
        <PersonalProgress actor={actor} progress={progress} mode="learning" />
      ) : null}
      {loading ? <p role="status">Загружаем обзор обучения…</p> : null}
      {failed ? (
        <p role="alert">
          Часть обзора недоступна.{' '}
          <button className="btn-secondary" onClick={retry}>
            Повторить
          </button>
        </p>
      ) : null}
      {empty ? (
        <section className="learning-overview-empty" aria-label="Обучение без назначений">
          <p>
            {seat
              ? 'В вашем учебном профиле пока нет заданий, курсов и результатов.'
              : 'Здесь появятся ваши курсы и задания, когда вы начнёте обучение.'}
          </p>
          {!seat ? (
            <a className="btn-secondary" href="#/knowledge">
              Открыть знания
            </a>
          ) : null}
        </section>
      ) : null}
      {!empty && settled && !loading && !failed && metricItems.length === 0 && hasGroups ? (
        <p className="learning-overview-note">
          Сейчас нет выданных заданий, курсов или опубликованных результатов.
        </p>
      ) : null}
      {metricItems.length > 0 ? (
        <div className="learning-overview-metrics">
          {metricItems.map(([id, title, items]) => (
            <a key={id} href={sectionHref(id)}>
              <span>{title}</span>
              <strong>{items!.length}</strong>
              <small>Открыть раздел →</small>
            </a>
          ))}
        </div>
      ) : null}
      {hasAssignments || hasResults ? (
        <div className="learning-overview-columns">
          {hasAssignments ? (
            <section className="learning-overview-panel" aria-labelledby="learning-overview-work">
              <header>
                <h2 id="learning-overview-work">Ваши задания</h2>
                <a href={sectionHref('assignments')}>Все задания →</a>
              </header>
              <ul>
                {data.assignments?.slice(0, 3).map((item) => (
                  <li key={item.id}>
                    <a href={assignmentHref(item.id)}>{item.title}</a>
                    {'classroomTitle' in item ? <small>{String(item.classroomTitle)}</small> : null}
                    <span>
                      {canonicalLearningLabel(item.canonicalState) ??
                        (item.submittedAt ? 'Сдано' : item.projectId ? 'В работе' : 'Не начато')}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {hasResults ? (
            <section
              className="learning-overview-panel"
              aria-labelledby="learning-overview-results"
            >
              <header>
                <h2 id="learning-overview-results">Опубликованные результаты</h2>
                <a href={sectionHref('results')}>Все результаты →</a>
              </header>
              <ul>
                {data.results?.slice(0, 3).map((item) => (
                  <li key={item.assignmentId}>
                    <a href={assignmentHref(item.assignmentId)}>{item.assignmentTitle}</a>
                    <small>
                      {item.classroomTitle} · попытка {item.attemptNumber}
                    </small>
                    {item.feedback ? <p>{item.feedback}</p> : null}
                    <span>
                      {(item.canonicalState
                        ? item.canonicalState.selectedResult?.displayGrade
                        : item.displayGrade) ?? 'Без оценки'}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

/** Each work component reports its actual visible read to the shared retry boundary. */
function SeatWorkSection({
  onOpenProject,
  quizDrafts,
}: {
  readonly onOpenProject: (projectId: string, moduleKey: string) => void;
  readonly quizDrafts: SeatQuizDraftStore;
}): JSX.Element {
  const [counts, setCounts] = useState<
    readonly [number | null | undefined, number | null | undefined]
  >([undefined, undefined]);
  const [retry, setRetry] = useState(0);
  const workLoaded = useCallback((count: number | null | undefined) => {
    setCounts((current) => [count, current[1]]);
  }, []);
  const quizzesLoaded = useCallback((count: number | null | undefined) => {
    setCounts((current) => [current[0], count]);
  }, []);
  return (
    <>
      {counts.some((count) => count === undefined) ? (
        <p role="status">Загружаем задания и тесты…</p>
      ) : null}
      {counts.some((count) => count === null) ? (
        <p role="alert">
          Часть заданий недоступна.{' '}
          <button className="btn-secondary" onClick={() => setRetry((value) => value + 1)}>
            Повторить
          </button>
        </p>
      ) : null}
      {counts.every((count) => count === 0) ? (
        <div className="learning-overview-empty">
          <p>Заданий и тестов пока нет. Материалы для чтения находятся в разделе «Курсы».</p>
          <a className="btn-secondary" href={sectionHref('courses')}>
            Открыть курсы и материалы
          </a>
        </div>
      ) : null}
      <SeatAssignments onOpenProject={onOpenProject} reloadSignal={retry} onLoad={workLoaded} />
      <SeatQuizzes reloadSignal={retry} onLoad={quizzesLoaded} drafts={quizDrafts} />
    </>
  );
}

function CompletedSeatResults(): JSX.Element {
  const [items, setItems] = useState<LearnerResult[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setFailed(false);
    setItems(null);
    void api
      .seatResults()
      .then((result) => {
        if (!active) return;
        if (result.ok)
          setItems(
            result.data.items.filter((item) => item.canonicalState?.workflowState === 'completed'),
          );
        else setFailed(true);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [retry]);
  return (
    <section className="learning-overview-panel" aria-labelledby="learning-completed-results">
      <header>
        <h2 id="learning-completed-results">Завершённые задания</h2>
        <a href={sectionHref('results')}>Все результаты →</a>
      </header>
      {failed ? (
        <p role="alert">
          Не удалось загрузить завершённые задания.{' '}
          <button className="btn-secondary" onClick={() => setRetry((value) => value + 1)}>
            Повторить
          </button>
        </p>
      ) : items === null ? (
        <p role="status">Загружаем завершённые задания…</p>
      ) : items.length === 0 ? (
        <p>
          Завершённых заданий пока нет. Сданная работа, ожидающая проверки, ещё не считается
          завершённой.
        </p>
      ) : (
        <ul>
          {items.map((item) => (
            <li key={item.assignmentId}>
              <a href={assignmentHref(item.assignmentId)}>{item.assignmentTitle}</a>
              <small>
                {item.classroomTitle} · попытка {item.attemptNumber}
              </small>
              <strong>{item.canonicalState?.selectedResult?.displayGrade ?? 'Без оценки'}</strong>
              {item.feedback ? <p>{item.feedback}</p> : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
