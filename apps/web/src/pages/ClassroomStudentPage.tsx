import { AvatarMedals, type AvatarAwards } from '../games/AvatarHonors';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { api, type ClassroomStudentSeat, type ModuleSummary, type ProjectFeedback } from '../api';
import {
  participantsApi,
  type ParticipantProfile,
  type ParticipantWorks,
} from '../classroom-participants-api';
import { ClassroomWorkCard } from '../components/ClassroomWorkCard';
import { isDrawableFigure, ProjectPreviewFigure } from '../modules/ProjectPreviewFigure';
import { classroomWorkScope, WorkPreview } from '../components/WorkPreview';
import { ClassroomActivityList } from '../components/ClassroomActivityList';
import { SystemTabs } from '../components/SystemTabs';
import { useSchoolTime } from '../components/school-time';
import { seatAvatar } from '../creator-portal/default-avatars';
import { SeatAwardPanel, SeatAwardRow } from '../components/SeatAwards';
import {
  ParticipantRating,
  ParticipantMeritsAndAvatars,
  ParticipantGradeHistory,
} from '../components/ClassroomParticipantPanels';
import { newClientId } from '../client-id';
import { onSessionLoggedOut } from '../session-fetch';
import { ParticipantAssignmentsList } from '../components/ParticipantAssignmentsList';
import type { ClassroomStudentNavigation } from '../components/classroom-student-navigation';
import { canonicalLearningLabel } from '../learning/canonical-learning-presentation';
import '../modules/project-card.css';
import './classroom-student.css';
import { ClassroomProjectSettings } from '../components/ClassroomProjectSettings';
import { SAFE_MODE_PUBLICATION_HELP } from '../components/ClassroomFields';
import { ClassroomGamesSettings } from '../components/ClassroomGamesSettings';
import { CrmUserCard } from '../admin/CrmUserCard';
import { registerAuxiliarySettingsDraft } from '../components/settings-navigation';
import '../modules/classroom-mobile.css';

export const BADGE_LABELS: Readonly<Record<string, string>> = {
  excellent: 'Отлично',
  good: 'Хорошо',
  progress: 'Есть прогресс',
  redo: 'Нужно доделать',
};
function markTone(
  entry: ProjectFeedback | null,
  edited: boolean,
): 'excellent' | 'good' | 'progress' | 'redo' | 'teacher' | undefined {
  const badge = entry?.badge;
  if (badge === 'excellent' || badge === 'good' || badge === 'progress' || badge === 'redo')
    return badge;
  return edited ? 'teacher' : undefined;
}
const WORKS_PAGE_SIZE = 30;

function workAwaitsReview(work: ParticipantWorks['items'][number]): boolean {
  if (!work.canonicalState) return work.awaitingReview === true;
  return ['submitted', 'waiting_review'].includes(work.canonicalState.workflowState);
}

const TABS = [
  { key: 'all', label: 'Все работы', module: null },
  { key: 'grades', label: 'Оценки', module: null },
  { key: 'assignments', label: 'Задания', module: null },
  { key: 'three-d', label: '3D', module: 'three-d' },
  { key: 'electronics', label: 'Электроника', module: 'electronics' },
  { key: 'blocks', label: 'Scratch', module: 'blocks' },
  { key: 'merits', label: 'Заслуги', module: null },
  { key: 'activity', label: 'Активность', module: null },
  { key: 'crm', label: 'Карточка и ИИ', module: null },
  { key: 'settings', label: 'Настройки', module: null },
] as const;
type Tab = (typeof TABS)[number]['key'];
type SettingsCategory = 'identity' | 'access' | 'safety' | 'games' | 'projects';

export function ClassroomStudentPage({
  gameAwards,
  classroomId,
  classroomTitle,
  classSafeMode,
  seatId,
  navigation,
  onNavigateStudent,
  onBack,
  onOpenProject,
  profileRevision = 0,
  seatActions,
}: {
  readonly classroomId: string;
  readonly gameAwards?: AvatarAwards | undefined;
  readonly classroomTitle: string;
  readonly classSafeMode?: boolean;
  readonly seatId: string;
  readonly navigation: ClassroomStudentNavigation | null;
  readonly onNavigateStudent: (seatId: string) => void;
  readonly onBack: () => void;
  readonly onOpenProject: (projectId: string, moduleKey: string) => void;
  readonly profileRevision?: number;
  readonly seatActions?: {
    readonly busy: boolean;
    readonly readOnly: boolean;
    readonly studentCode: boolean;
    readonly canOpenCard: boolean;
    readonly error: string | null;
    readonly onSettings: () => void;
    readonly onCode: () => void;
    readonly onAccessCard: () => void;
    readonly onSuspend: () => void;
    readonly onSafeMode: (value: boolean) => Promise<string | null>;
  };
}): JSX.Element {
  const [profile, setProfile] = useState<ParticipantProfile | null>(null);
  const [loadedScope, setLoadedScope] = useState('');
  const [profileError, setProfileError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('all');
  const [settingsCategory, setSettingsCategory] = useState<SettingsCategory>('identity');
  const gamesDirtyRef = useRef(false);
  const [gamesDirty, setGamesDirty] = useState(false);
  const [archive, setArchive] = useState(false);
  const [works, setWorks] = useState<ParticipantWorks | null>(null);
  const [worksError, setWorksError] = useState<string | null>(null);
  const [workLoading, setWorkLoading] = useState(false);
  const workRequest = useRef(0);
  const [modules, setModules] = useState<readonly ModuleSummary[]>([]);
  const [respondingId, setRespondingId] = useState<string | null>(null);
  const respondingIndex = works?.items.findIndex((work) => work.id === respondingId) ?? -1;
  const responding = works?.items[respondingIndex];
  const [onlyAwaiting, setOnlyAwaiting] = useState(false);
  const [awardKeys, setAwardKeys] = useState<readonly string[]>([]);
  const [roleBusy, setRoleBusy] = useState(false);
  const roleRequest = useRef(0);
  const [safeBusy, setSafeBusy] = useState(false);
  const safeRequest = useRef(0);
  const avatarSection = useRef<HTMLElement>(null);
  const [focusAvatar, setFocusAvatar] = useState(false);
  const [learnerPickerOpen, setLearnerPickerOpen] = useState(false);
  const [learnerSearch, setLearnerSearch] = useState('');
  const [learnerRoster, setLearnerRoster] = useState<{
    classroomId: string;
    items: Pick<ClassroomStudentSeat, 'id' | 'displayLabel' | 'avatarKey'>[];
  } | null>(null);
  const [learnerRosterError, setLearnerRosterError] = useState<string | null>(null);
  const [learnerRosterRetry, setLearnerRosterRetry] = useState(0);
  const rosterRequest = useRef<{
    classroomId: string;
    promise: ReturnType<typeof api.listClassroomRoster>;
  } | null>(null);
  const learnerPicker = useRef<HTMLDivElement>(null);
  const learnerOpener = useRef<HTMLButtonElement | null>(null);
  const learnerSearchInput = useRef<HTMLInputElement>(null);
  const focusAfterNavigation = useRef<string | null>(null);
  const learnerPickerId = useId();
  const protectionDescriptionId = useId();
  const protectionHelpId = useId();
  const helperHelpId = useId();
  const settingsEditorId = useId();
  const generation = useRef(0);
  const profileGeneration = useRef(0);
  const sessionEnded = useRef(false);
  const lastClassroomId = useRef(classroomId);
  const scope = useRef('');
  scope.current = `${classroomId}:${seatId}`;
  const time = useSchoolTime();
  const module = TABS.find((t) => t.key === tab)?.module ?? null;
  const showsWorks = !['assignments', 'merits', 'grades', 'activity', 'settings', 'crm'].includes(
    tab,
  );
  const gamesChanged = useCallback((dirty: boolean) => {
    gamesDirtyRef.current = dirty;
    setGamesDirty(dirty);
  }, []);
  const confirmDiscard = useCallback(
    () =>
      !gamesDirtyRef.current ||
      window.confirm('Разрешения ученика изменены. Выйти без сохранения?'),
    [],
  );
  const changeTab = (nextTab: Tab) => {
    if (nextTab === tab || !confirmDiscard()) return;
    setTab(nextTab);
    setSettingsCategory('identity');
  };
  useEffect(() => registerAuxiliarySettingsDraft(() => gamesDirtyRef.current), []);
  useEffect(() => {
    if (!gamesDirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [gamesDirty]);
  const closeLearnerPicker = useCallback((restoreFocus = true) => {
    setLearnerPickerOpen(false);
    if (restoreFocus) learnerOpener.current?.focus();
  }, []);
  useEffect(() => {
    setLearnerPickerOpen(false);
    setLearnerSearch('');
    setSafeBusy(false);
    safeRequest.current++;
    setFocusAvatar(false);
    setSettingsCategory('identity');
    gamesDirtyRef.current = false;
    setGamesDirty(false);
  }, [classroomId, seatId]);
  useEffect(() => {
    if (tab !== 'merits' || !focusAvatar) return;
    avatarSection.current?.focus();
    avatarSection.current?.scrollIntoView?.({ block: 'start' });
    setFocusAvatar(false);
  }, [tab, focusAvatar]);
  useEffect(() => {
    if (!learnerPickerOpen || sessionEnded.current) return;
    let active = true;
    learnerSearchInput.current?.focus();
    setLearnerRosterError(null);
    // Retain the single class request across pupil changes and menu reopenings.
    if (rosterRequest.current?.classroomId !== classroomId) {
      rosterRequest.current = { classroomId, promise: api.listClassroomRoster(classroomId) };
    }
    const request = rosterRequest.current;
    void request.promise
      .then((result) => {
        if (!result.ok && rosterRequest.current === request) rosterRequest.current = null;
        if (!active || sessionEnded.current) return;
        if (result.ok) {
          setLearnerRoster({
            classroomId,
            items: result.data.items.map(({ id, displayLabel, avatarKey }) => ({
              id,
              displayLabel,
              avatarKey,
            })),
          });
        } else setLearnerRosterError(result.error.message);
      })
      .catch(() => {
        if (rosterRequest.current === request) rosterRequest.current = null;
        if (active && !sessionEnded.current)
          setLearnerRosterError('Не удалось загрузить список учеников.');
      });
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !learnerPicker.current?.contains(event.target))
        closeLearnerPicker();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      closeLearnerPicker();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      active = false;
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [classroomId, learnerPickerOpen, learnerRosterRetry, closeLearnerPicker]);
  useEffect(() => {
    if (!learnerPickerOpen || learnerSearch.trim()) return;
    const current = learnerPicker.current?.querySelector<HTMLButtonElement>(
      'button[aria-current="page"]',
    );
    const list = current?.closest('ul');
    if (!current || !list) return;
    const itemBounds = current.getBoundingClientRect();
    const listBounds = list.getBoundingClientRect();
    if (itemBounds.top < listBounds.top) list.scrollTop += itemBounds.top - listBounds.top;
    else if (itemBounds.bottom > listBounds.bottom)
      list.scrollTop += itemBounds.bottom - listBounds.bottom;
  }, [learnerPickerOpen, learnerRoster, learnerSearch, seatId]);
  const load = useCallback(async () => {
    if (sessionEnded.current || scope.current !== `${classroomId}:${seatId}`) return;
    const token = ++profileGeneration.current;
    setProfileError(null);
    // Same-scope refresh must not unmount active forms or restart the awards panel.
    const result = await participantsApi.profile(classroomId, seatId);
    if (token !== profileGeneration.current || scope.current !== `${classroomId}:${seatId}`) return;
    if (result.ok) {
      setLoadedScope(`${classroomId}:${seatId}`);
      setProfile(result.data);
      setAwardKeys(result.data.builtinAwards.map((award) => award.awardKey));
    } else {
      setProfile(null);
      setProfileError(result.error.message);
    }
  }, [classroomId, seatId]);
  useEffect(() => {
    if (!profileRevision) return;
    // Refresh confirmed settings without resetting the current review/tab state.
    rosterRequest.current = null;
    setLearnerRoster(null);
    setLearnerRosterRetry((value) => value + 1);
    void load();
  }, [profileRevision, load]);
  const awardsChanged = useCallback(
    (keys: readonly string[]) => {
      setAwardKeys(keys);
      void load();
    },
    [load],
  );
  useEffect(() => {
    setProfile(null);
    // Keep the selected project/grade tab while moving through the same class.
    // A different class always resets the context and review filters.
    if (lastClassroomId.current !== classroomId) {
      lastClassroomId.current = classroomId;
      focusAfterNavigation.current = null;
      setTab('all');
      setArchive(false);
      setOnlyAwaiting(false);
    }
    setRespondingId(null);
    setAwardKeys([]);
    setRoleBusy(false);
    void load();
    const refresh = () => {
      void load();
    };
    window.addEventListener('focus', refresh);
    const unsubscribe = onSessionLoggedOut(() => {
      sessionEnded.current = true;
      safeRequest.current++;
      roleRequest.current++;
      profileGeneration.current++;
      generation.current++;
      setProfile(null);
      setWorks(null);
      setRespondingId(null);
      setAwardKeys([]);
      setLearnerPickerOpen(false);
      setLearnerRoster(null);
      rosterRequest.current = null;
      setProfileError('Войдите, чтобы открыть профиль.');
    });
    return () => {
      safeRequest.current++;
      roleRequest.current++;
      profileGeneration.current++;
      window.removeEventListener('focus', refresh);
      unsubscribe();
    };
  }, [load]);
  useEffect(() => {
    let active = true;
    void api.listProjectModules().then((r) => {
      if (active && r.ok) setModules(r.data.items);
    });
    return () => {
      active = false;
    };
  }, []);
  const loadWorks = useCallback(
    async (offset = 0, previewProjectId?: string) => {
      if (sessionEnded.current || scope.current !== `${classroomId}:${seatId}`) return;
      const token = ++generation.current;
      if (!previewProjectId) {
        setWorkLoading(true);
        workRequest.current = offset;
      }
      setWorksError(null);
      const result = await participantsApi.works(classroomId, seatId, module, archive, offset);
      if (generation.current !== token || scope.current !== `${classroomId}:${seatId}`) return;
      setWorkLoading(false);
      if (result.ok) {
        if (previewProjectId) {
          const refreshed = result.data.items.find((work) => work.id === previewProjectId);
          if (refreshed)
            setWorks((old) =>
              old
                ? {
                    ...old,
                    items: old.items.map((work) =>
                      work.id === previewProjectId ? refreshed : work,
                    ),
                  }
                : old,
            );
          else setRespondingId((id) => (id === previewProjectId ? null : id));
          return;
        }
        if (offset === 0)
          setRespondingId((id) => (result.data.items.some((work) => work.id === id) ? id : null));
        setWorks((old) =>
          offset && old
            ? {
                ...result.data,
                items: [...old.items, ...result.data.items].filter(
                  (w, i, all) => all.findIndex((other) => other.id === w.id) === i,
                ),
              }
            : result.data,
        );
      } else {
        if ([401, 403, 404].includes(result.status)) {
          setWorks(null);
          setRespondingId(null);
          workRequest.current = 0;
        }
        setWorksError(result.error.message);
      }
    },
    [classroomId, seatId, module, archive, tab],
  );
  useEffect(() => {
    setWorks(null);
    if (showsWorks) void loadWorks();
    return () => {
      generation.current++;
    };
  }, [loadWorks, showsWorks]);
  useEffect(() => {
    if (!respondingId || respondingIndex < 0) return;
    const offset = Math.floor(respondingIndex / WORKS_PAGE_SIZE) * WORKS_PAGE_SIZE;
    const refresh = () => void loadWorks(offset, respondingId);
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [loadWorks, respondingId, respondingIndex]);

  const activeStudent =
    profile?.student.id === seatId && loadedScope === `${classroomId}:${seatId}`
      ? profile.student
      : null;
  const protectionEnabled = classSafeMode || activeStudent?.safeMode;
  const accessSuspended = activeStudent?.status === 'suspended';
  const protectionStatus = accessSuspended
    ? 'Доступ приостановлен'
    : protectionEnabled
      ? 'Защита включена'
      : 'Защита выключена';
  const matchingLearners = (
    learnerRoster?.classroomId === classroomId ? learnerRoster.items : []
  ).filter((entry) =>
    entry.displayLabel.toLocaleLowerCase().includes(learnerSearch.trim().toLocaleLowerCase()),
  );

  const navigationRow = (
    <div
      className="classroom-student-navrow classroom-student-identity-rail"
      role="group"
      aria-label="Ученик и навигация"
    >
      <div className="classroom-student-class-context">
        <button
          type="button"
          className="classroom-student-back"
          aria-label="← К классу"
          title={classroomTitle}
          onClick={() => {
            if (confirmDiscard()) onBack();
          }}
        >
          <span aria-hidden="true">←</span>
          <span className="classroom-student-back-label">К классу</span>
        </button>
        <div className="classroom-student-class-title">
          <span className="classroom-student-class-name" title={classroomTitle}>
            {classroomTitle}
          </span>
          {activeStudent ? (
            <span
              className="classroom-student-mobile-protection"
              aria-hidden="true"
              title={protectionStatus}
            >
              {accessSuspended ? 'Нет доступа' : protectionEnabled ? 'Защита вкл.' : 'Защита выкл.'}
            </span>
          ) : null}
        </div>
      </div>
      <nav className="classroom-student-navigation" aria-label="Переход по ученикам">
        <button
          type="button"
          className="classroom-student-previous"
          aria-label={
            navigation
              ? `Предыдущий ученик: ${navigation.previous.displayLabel}`
              : 'Предыдущий ученик'
          }
          title={navigation?.previous.displayLabel}
          disabled={!navigation || navigation.total < 2}
          onClick={() => {
            if (navigation && confirmDiscard()) onNavigateStudent(navigation.previous.id);
          }}
        >
          <span aria-hidden="true">‹</span>
          {navigation ? (
            <span className="student-pager-name">
              {navigation.previous.displayLabel.trim().split(/\s+/).slice(0, 2).join(' ')}
            </span>
          ) : null}
        </button>
        {activeStudent ? (
          <div className="classroom-student-heading-row">
            <div
              className="classroom-student-picker"
              ref={learnerPicker}
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) closeLearnerPicker(false);
              }}
            >
              <h1 className="classroom-student-picker-heading">
                <button
                  type="button"
                  className="classroom-student-person classroom-student-picker-opener"
                  ref={(element) => {
                    learnerOpener.current = element;
                    if (element && focusAfterNavigation.current === seatId) {
                      focusAfterNavigation.current = null;
                      element.focus();
                    }
                  }}
                  aria-label={`Выбрать ученика: ${activeStudent.displayLabel}`}
                  aria-describedby={protectionDescriptionId}
                  aria-haspopup="dialog"
                  aria-expanded={learnerPickerOpen}
                  aria-controls={learnerPickerId}
                  onClick={() => {
                    setLearnerSearch('');
                    setLearnerPickerOpen((open) => !open);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'ArrowDown') {
                      event.preventDefault();
                      setLearnerPickerOpen(true);
                      learnerSearchInput.current?.focus();
                    }
                  }}
                >
                  <span className="game-award-host">
                    <img
                      className="classroom-student-avatar"
                      src={
                        profile?.metrics.avatarUrl ??
                        seatAvatar(activeStudent.id, activeStudent.avatarKey).src
                      }
                      alt=""
                      width={48}
                      height={48}
                    />
                    <AvatarMedals awards={gameAwards?.seats?.[activeStudent.id]} />
                  </span>
                  <span className="classroom-student-picker-text">
                    <span
                      className="classroom-student-picker-name"
                      title={activeStudent.displayLabel}
                    >
                      {activeStudent.displayLabel}
                    </span>
                    <span className="classroom-student-rail-state">
                      {navigation ? (
                        <span
                          className="classroom-student-navigation-position"
                          aria-label={`Ученик ${navigation.position} из ${navigation.total}`}
                        >
                          {navigation.position}/{navigation.total}
                        </span>
                      ) : null}
                      <span
                        id={protectionDescriptionId}
                        title={protectionStatus}
                        className={`classroom-student-rail-protection${accessSuspended ? ' classroom-student-suspended' : ''}`}
                      >
                        {protectionStatus}
                      </span>
                    </span>
                  </span>
                  <span className="classroom-student-picker-chevron" aria-hidden="true">
                    ▾
                  </span>
                </button>
              </h1>
              {learnerPickerOpen ? (
                <div
                  className="classroom-student-picker-popup"
                  id={learnerPickerId}
                  role="dialog"
                  aria-label="Ученики класса"
                  onKeyDown={(event) => {
                    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
                    const controls = Array.from(
                      event.currentTarget.querySelectorAll<HTMLInputElement | HTMLButtonElement>(
                        'input, button',
                      ),
                    );
                    const index = controls.indexOf(
                      event.target as HTMLInputElement | HTMLButtonElement,
                    );
                    if (index < 0) return;
                    // Home/End remain native text-editing keys in the search field.
                    if (index === 0 && (event.key === 'Home' || event.key === 'End')) return;
                    event.preventDefault();
                    const next =
                      event.key === 'Home'
                        ? 1
                        : event.key === 'End'
                          ? controls.length - 1
                          : (index + (event.key === 'ArrowDown' ? 1 : -1) + controls.length) %
                            controls.length;
                    controls[next]?.focus();
                    controls[next]?.scrollIntoView?.({ block: 'nearest' });
                  }}
                >
                  <input
                    ref={learnerSearchInput}
                    type="search"
                    aria-label="Найти ученика по имени или фамилии"
                    placeholder="Имя или фамилия"
                    value={learnerSearch}
                    onChange={(event) => setLearnerSearch(event.target.value)}
                  />
                  {learnerRosterError ? (
                    <>
                      <p role="alert">{learnerRosterError}</p>
                      <button
                        type="button"
                        onClick={() => setLearnerRosterRetry((retry) => retry + 1)}
                      >
                        Повторить
                      </button>
                    </>
                  ) : learnerRoster?.classroomId !== classroomId ? (
                    <p role="status">Загружаем учеников…</p>
                  ) : (
                    <>
                      <ul aria-label="Список учеников">
                        {matchingLearners.map((entry) => (
                          <li key={entry.id}>
                            <button
                              type="button"
                              aria-current={entry.id === seatId ? 'page' : undefined}
                              onClick={() => {
                                if (!confirmDiscard()) return;
                                closeLearnerPicker();
                                focusAfterNavigation.current =
                                  entry.id !== seatId ? entry.id : null;
                                onNavigateStudent(entry.id);
                              }}
                            >
                              <span className="game-award-host">
                                <img
                                  src={seatAvatar(entry.id, entry.avatarKey).src}
                                  alt=""
                                  width={28}
                                  height={28}
                                />
                                <AvatarMedals awards={gameAwards?.seats?.[entry.id]} />
                              </span>
                              <span className="classroom-student-picker-label">
                                {entry.displayLabel}
                              </span>
                              {entry.id === seatId ? (
                                <span
                                  className="classroom-student-picker-active"
                                  aria-label="Текущий ученик"
                                >
                                  ✓
                                </span>
                              ) : null}
                            </button>
                          </li>
                        ))}
                      </ul>
                      {matchingLearners.length === 0 ? (
                        <p role="status">Ученики не найдены</p>
                      ) : null}
                    </>
                  )}
                </div>
              ) : null}
            </div>
          </div>
        ) : (
          <span className="classroom-student-rail-loading" role="status">
            Загружаем ученика…
          </span>
        )}
        <button
          type="button"
          className="classroom-student-next"
          aria-label={
            navigation ? `Следующий ученик: ${navigation.next.displayLabel}` : 'Следующий ученик'
          }
          title={navigation?.next.displayLabel}
          disabled={!navigation || navigation.total < 2}
          onClick={() => {
            if (navigation && confirmDiscard()) onNavigateStudent(navigation.next.id);
          }}
        >
          {navigation ? (
            <span className="student-pager-name">
              {navigation.next.displayLabel.trim().split(/\s+/).slice(0, 2).join(' ')}
            </span>
          ) : null}
          <span aria-hidden="true">›</span>
        </button>
      </nav>
    </div>
  );
  const profileReady =
    profile?.student.id === seatId && loadedScope === [classroomId, seatId].join(':');
  const sectionRail = (
    <div
      className="classroom-student-section-rail"
      data-has-action={tab === 'merits' ? 'true' : 'false'}
      role="group"
      aria-label="Разделы ученика"
    >
      <label className="classroom-student-section-select">
        <span className="classroom-student-visually-hidden">Раздел профиля</span>
        <select
          aria-label="Раздел профиля"
          value={tab}
          disabled={!profileReady}
          onChange={(event) => changeTab(event.target.value as Tab)}
        >
          {TABS.map((item) => (
            <option key={item.key} value={item.key}>
              {item.label}
            </option>
          ))}
        </select>
      </label>
      {tab !== 'merits' && profileReady && (
        <span className="classroom-student-compact-role">
          {profile.metrics.role === 'helper' ? 'Помощник' : 'Учащийся'}
        </span>
      )}
      {tab === 'merits' ? (
        <button
          className="classroom-student-section-action"
          type="button"
          aria-label="Перейти к аватарам класса"
          title="Аватары класса"
          disabled={!profileReady}
          onClick={() => setFocusAvatar(true)}
        >
          <span aria-hidden="true">◉</span>
        </button>
      ) : null}
    </div>
  );
  if (!profileReady)
    return (
      <main className="portal-content classroom-student" id="main-content" tabIndex={-1}>
        {navigationRow}
        {sectionRail}
        {profileError ? (
          <section role="alert">
            <p>{profileError}</p>
            <button
              type="button"
              onClick={() => {
                sessionEnded.current = false;
                void load();
              }}
            >
              Повторить
            </button>
            <button type="button" onClick={onBack}>
              К классу
            </button>
          </section>
        ) : (
          <p role="status">Загружаем профиль участника…</p>
        )}
      </main>
    );
  const { student, metrics, settings } = profile;
  const readOnly = profile.status !== 'active' || Boolean(seatActions?.readOnly);
  const previewReadOnly = readOnly || responding?.status === 'archived';
  const settingsLocked = readOnly || student.status === 'suspended';
  const controlsBusy = roleBusy || safeBusy || Boolean(seatActions?.busy);
  const isHelper = metrics.role === 'helper';
  const updateRole = (): void => {
    if (settingsLocked || controlsBusy || sessionEnded.current) return;
    const token = ++roleRequest.current;
    const currentScope = scope.current;
    const isCurrent = () =>
      token === roleRequest.current && scope.current === currentScope && !sessionEnded.current;
    const role = isHelper ? 'student' : 'helper';
    setRoleBusy(true);
    setProfileError(null);
    void participantsApi
      .mutate(classroomId, 'role', { seatId, role }, newClientId())
      .then(async (result) => {
        if (!isCurrent()) return;
        if (result.ok) await load();
        else setProfileError(result.error.message);
      })
      .catch(() => {
        if (isCurrent()) setProfileError('Не удалось сохранить роль ученика.');
      })
      .finally(() => {
        if (isCurrent()) setRoleBusy(false);
      });
  };
  const updateSafeMode = (value: boolean): void => {
    if (!seatActions || settingsLocked || controlsBusy) return;
    const currentScope = scope.current;
    const token = ++safeRequest.current;
    setSafeBusy(true);
    setProfileError(null);
    void (async () => {
      try {
        const error = await seatActions.onSafeMode(value);
        if (scope.current !== currentScope || sessionEnded.current || safeRequest.current !== token)
          return;
        if (error) setProfileError(error);
        else await load();
      } catch {
        if (
          scope.current === currentScope &&
          !sessionEnded.current &&
          safeRequest.current === token
        )
          setProfileError('Не удалось сохранить защиту ученика.');
      } finally {
        if (
          scope.current === currentScope &&
          !sessionEnded.current &&
          safeRequest.current === token
        )
          setSafeBusy(false);
      }
    })();
  };
  const visible = (works?.items ?? []).filter((work) => !onlyAwaiting || workAwaitsReview(work));
  return (
    <main
      className="portal-content classroom-student"
      id="main-content"
      tabIndex={-1}
      data-student-section={tab}
      data-settings-category={tab === 'settings' ? settingsCategory : 'none'}
    >
      <div className="classroom-student-header">
        {navigationRow}
        <div
          className="classroom-student-work-summary"
          role="group"
          aria-label="Сводка ученика"
          tabIndex={0}
        >
          <span className="classroom-student-login" data-empty={!student.lastLoginAt}>
            {student.lastLoginAt ? (
              <>
                Последний вход{' '}
                <strong>
                  <time
                    dateTime={student.lastLoginAt}
                    title={time.date(student.lastLoginAt) + ' · ' + time.timeZone}
                  >
                    {time.dateTime(student.lastLoginAt)}
                  </time>
                </strong>
              </>
            ) : (
              'Нет данных о входе'
            )}
          </span>
          <span>
            Работ <strong>{metrics.totalWorks}</strong>
          </span>
          <span>
            Сдано <strong>{profile.submittedCount}</strong>
          </span>
          <span title="Ожидают проверки">
            Ждут <strong>{profile.awaitingReview}</strong>
          </span>
          <span title={metrics.score === null ? 'Рейтинг выключен' : undefined}>
            Рейтинг{' '}
            <strong>
              {metrics.score ?? '—'}
              {metrics.rank !== null ? ' №' + metrics.rank : null}
            </strong>
          </span>
          <span className="classroom-student-summary-role">
            {isHelper ? 'Помощник' : 'Учащийся'}
          </span>
        </div>
      </div>
      {sectionRail}
      <SystemTabs
        items={TABS.map((item) => ({ id: item.key, label: item.label }))}
        active={tab}
        onChange={changeTab}
        label="Разделы профиля"
        className="participant-tabs"
        selectedState="pressed"
      />
      {tab === 'settings' ? (
        <section
          className="classroom-student-settings-entry"
          role="region"
          aria-label="Настройки ученика"
        >
          <h2>Настройки ученика</h2>
          <div
            className="classroom-student-settings-categories"
            role="group"
            aria-label="Категории настроек ученика"
          >
            {(
              [
                ['identity', 'Данные и роль'],
                ['access', 'Коды и доступ'],
                ['safety', 'Защита ученика'],
                ['games', 'Игровые разрешения'],
                ['projects', 'Публикация и скачивание'],
              ] as const
            ).map(([key, label]) => (
              <button
                type="button"
                key={key}
                className="classroom-student-settings-category"
                aria-pressed={settingsCategory === key}
                aria-controls={settingsEditorId}
                onClick={() => {
                  if (settingsCategory !== key && confirmDiscard()) setSettingsCategory(key);
                }}
              >
                <span>{label}</span>
              </button>
            ))}
          </div>
          <div
            id={settingsEditorId}
            className="classroom-student-settings-editor"
            role="group"
            aria-label="Активный редактор ученика"
          >
            {settingsCategory === 'identity' ? (
              <>
                <div className="classroom-student-settings-profile">
                  <img
                    alt=""
                    width={42}
                    height={42}
                    src={metrics.avatarUrl ?? seatAvatar(student.id, student.avatarKey).src}
                  />
                  <div>
                    <h3>{student.displayLabel}</h3>
                    <span>
                      {isHelper ? 'Помощник' : 'Учащийся'} · {classroomTitle}
                    </span>
                  </div>
                </div>
                <div className="classroom-student-settings-actions">
                  <button
                    type="button"
                    disabled={!seatActions || settingsLocked || controlsBusy}
                    onClick={() => seatActions?.onSettings()}
                  >
                    Изменить имя и аватар
                  </button>
                  <button
                    type="button"
                    disabled={settingsLocked || controlsBusy}
                    onClick={() => {
                      changeTab('merits');
                      setFocusAvatar(true);
                    }}
                  >
                    Аватары и заслуги класса
                  </button>
                </div>
                <div className="classroom-student-helper">
                  <div>
                    <h3>Помощник в классе</h3>
                    <p id={helperHelpId} className="classroom-student-settings-note">
                      Помощник может объяснить задание одноклассникам или показать пример на своей
                      работе. Роль действует только в этом классе. Оценки, чужие работы и управление
                      доступом остаются у учителя.
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-describedby={helperHelpId}
                    disabled={settingsLocked || controlsBusy}
                    onClick={updateRole}
                    aria-busy={roleBusy}
                  >
                    {isHelper ? 'Снять роль помощника' : 'Назначить помощником'}
                  </button>
                </div>
                {isHelper ? (
                  <div className="classroom-student-settings-helper-classes">
                    <strong>Где ученик назначен помощником</strong>
                    {(profile.helperClasses ?? []).length === 0 ? (
                      <p>Нет доступных общих классов.</p>
                    ) : (
                      <ul>
                        {profile.helperClasses.map((entry) => (
                          <li key={entry.id}>
                            <a href={`#/classrooms/${entry.id}`}>{entry.title}</a>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ) : null}
              </>
            ) : null}
            {settingsCategory === 'access' ? (
              <>
                <p className="classroom-student-settings-fact">
                  Доступ: {student.status === 'suspended' ? 'приостановлен' : 'активен'}
                </p>
                <div className="classroom-student-settings-actions">
                  {seatActions?.studentCode ? (
                    <button
                      type="button"
                      disabled={settingsLocked || controlsBusy}
                      onClick={() => seatActions.onCode()}
                    >
                      Изменить Student Code
                    </button>
                  ) : (
                    <p className="classroom-student-settings-note">
                      {seatActions
                        ? 'Вход через аккаунт — Student Code не используется.'
                        : 'Управление Student Code недоступно.'}
                    </p>
                  )}
                  <button
                    type="button"
                    disabled={
                      !seatActions || settingsLocked || controlsBusy || !seatActions.canOpenCard
                    }
                    onClick={() => seatActions?.onAccessCard()}
                  >
                    Карточка доступа
                  </button>
                  <button
                    type="button"
                    disabled={!seatActions || readOnly || controlsBusy}
                    onClick={() => seatActions?.onSuspend()}
                  >
                    {student.status === 'suspended' ? 'Вернуть доступ' : 'Приостановить доступ'}
                  </button>
                </div>
              </>
            ) : null}
            {settingsCategory === 'safety' ? (
              <>
                <label className="classroom-student-settings-safety">
                  <input
                    type="checkbox"
                    aria-label={`Защита ученика в настройках: ${student.displayLabel}`}
                    aria-describedby={protectionHelpId}
                    checked={student.safeMode}
                    disabled={!seatActions || settingsLocked || controlsBusy}
                    onChange={(event) => updateSafeMode(event.target.checked)}
                  />
                  Защита ученика {student.safeMode ? 'включена' : 'выключена'}
                </label>
                <p id={protectionHelpId} className="classroom-student-settings-note">
                  Защита действует, если включена здесь или для всего класса.{' '}
                  {SAFE_MODE_PUBLICATION_HELP}
                </p>
              </>
            ) : null}
            {settingsCategory === 'projects' ? (
              <ClassroomProjectSettings
                classroomId={classroomId}
                seatId={seatId}
                readOnly={settingsLocked || controlsBusy}
                onDirtyChange={gamesChanged}
              />
            ) : null}
            {settingsCategory === 'games' ? (
              <ClassroomGamesSettings
                key={`${classroomId}:${seatId}:games`}
                classroomId={classroomId}
                seatId={seatId}
                readOnly={settingsLocked || controlsBusy}
                onDirtyChange={gamesChanged}
              />
            ) : null}
          </div>
          {!seatActions || settingsLocked ? (
            <small role="status">
              {readOnly
                ? 'Класс в архиве. Изменения недоступны.'
                : 'Изменения недоступны для этого ученика.'}
            </small>
          ) : null}
          {seatActions?.error && seatActions.error !== profileError ? (
            <p role="alert">{seatActions.error}</p>
          ) : null}
          {profileError ? (
            <p role="alert">
              {profileError}{' '}
              <button type="button" onClick={() => void load()}>
                Обновить
              </button>
            </p>
          ) : null}
        </section>
      ) : null}
      {showsWorks ? (
        <section className="classroom-student-section" aria-labelledby="student-works">
          <div className="classroom-student-works-head">
            <h2 id="student-works">{TABS.find((t) => t.key === tab)?.label}</h2>
            <div
              className="classroom-student-works-toolbar"
              role="group"
              aria-label="Фильтры работ"
            >
              <details className="classroom-student-visibility-details">
                <summary
                  aria-label="Информация о доступных преподавателю работах"
                  title="Что видит преподаватель"
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.currentTarget.parentElement?.removeAttribute('open');
                      event.stopPropagation();
                    }
                  }}
                >
                  <span className="classroom-student-visibility-icon" aria-hidden="true">
                    i
                  </span>
                </summary>
                <div className="classroom-student-visibility-popover" role="note">
                  <strong>Что видит преподаватель</strong>
                  {works ? (
                    <p>
                      {works.visibleWorks < works.totalWorks
                        ? `Доступно ${works.visibleWorks} из ${works.totalWorks} работ. Остальные личные работы закрыты для преподавателя.`
                        : `Доступны все ${works.totalWorks} работ ученика.`}
                    </p>
                  ) : (
                    <p>Сведения о доступных работах загружаются.</p>
                  )}
                  <p>
                    На странице показаны только загруженные работы, которые разрешено просматривать.
                    Фильтр «Ждут» не проверяет ещё не загруженные страницы.
                  </p>
                </div>
              </details>
              <label className="classroom-student-archive-filter">
                <input
                  type="checkbox"
                  aria-label="Включая архив"
                  checked={archive}
                  onChange={(event) => setArchive(event.target.checked)}
                />
                <span>Архив</span>
              </label>
              <label className="classroom-student-filter">
                <span className="classroom-student-visually-hidden">Статус работ</span>
                <select
                  aria-label="Статус работ"
                  aria-describedby="student-filter-scope"
                  title="Отбор по загруженным работам"
                  value={onlyAwaiting ? 'awaiting' : 'all'}
                  onChange={(event) => setOnlyAwaiting(event.target.value === 'awaiting')}
                >
                  <option value="all">Все</option>
                  <option value="awaiting" aria-label="Ждут проверки">
                    Ждут
                  </option>
                </select>
                <small id="student-filter-scope" className="classroom-student-visually-hidden">
                  Только среди загруженных работ
                </small>
              </label>
            </div>
          </div>
          {onlyAwaiting && works?.hasMore && visible.length > 0 ? (
            <p className="classroom-student-filter-scope" role="note">
              «Ждут»: только загруженные работы. Есть ещё страницы.
            </p>
          ) : null}
          {worksError ? (
            <p role="alert">
              {worksError}{' '}
              <button type="button" onClick={() => void loadWorks(workRequest.current)}>
                Повторить
              </button>
            </p>
          ) : null}
          {workLoading ? <p role="status">Загружаем работы…</p> : null}
          {works && !workLoading && !worksError && visible.length === 0 ? (
            <p className="classroom-student-empty">
              {onlyAwaiting
                ? `Среди загруженных работ нет ожидающих проверки.${works.hasMore ? ' Загрузите ещё работы.' : ''}`
                : 'Нет доступных работ по этому фильтру.'}
            </p>
          ) : null}
          <ul className="classroom-work-card-list">
            {visible.map((work) => {
              const awaiting = workAwaitsReview(work);
              const label =
                (awaiting && work.canonicalState
                  ? 'Ждёт проверки'
                  : canonicalLearningLabel(work.canonicalState)) ??
                (awaiting
                  ? 'Ждёт ответа'
                  : work.feedback?.badge
                    ? (BADGE_LABELS[work.feedback.badge] ?? 'Отклик есть')
                    : work.lastEditedByTeacher
                      ? 'Правил педагог'
                      : work.assignment || work.originActivityRunId
                        ? 'По заданию'
                        : 'Своя работа');
              const tone = awaiting ? 'redo' : markTone(work.feedback, work.lastEditedByTeacher);
              const figure = work.preview?.descriptor.figure;
              return (
                <ClassroomWorkCard
                  key={work.id}
                  projectId={work.id}
                  title={work.title}
                  learner={student.displayLabel}
                  author={{
                    seatId: student.id,
                    avatarKey: student.avatarKey,
                    avatarUrl: metrics.avatarUrl,
                  }}
                  moduleKey={work.moduleKey}
                  moduleLabel={
                    modules.find((entry) => entry.moduleKey === work.moduleKey)?.displayName ??
                    work.moduleKey
                  }
                  status={
                    <span
                      data-assigned={Boolean(work.assignment || work.originActivityRunId)}
                      className={tone ? `project-card-mark tone-${tone}` : undefined}
                    >
                      {label}
                    </span>
                  }
                  archived={work.status === 'archived'}
                  updatedAt={work.updatedAt}
                  createdAt={work.createdAt}
                  usage={work.usage}
                  revision={work.snapshotRevision}
                  fallback={
                    figure && isDrawableFigure(figure) ? (
                      <ProjectPreviewFigure figure={figure} label={work.title} />
                    ) : null
                  }
                  onPreview={() => setRespondingId(work.id)}
                  editor={{
                    href: `#/projects/${work.id}`,
                    onOpen: () => onOpenProject(work.id, work.moduleKey),
                  }}
                />
              );
            })}
          </ul>
          {works?.hasMore ? (
            <button
              type="button"
              className="classroom-student-more"
              disabled={workLoading}
              onClick={() => void loadWorks(works.offset + WORKS_PAGE_SIZE)}
            >
              Ещё работы
            </button>
          ) : null}
        </section>
      ) : null}
      {tab === 'crm' ? (
        <CrmUserCard
          key={`${classroomId}:${seatId}`}
          kind="student"
          targetId={seatId}
          classroomId={classroomId}
          onAccessDenied={onBack}
        />
      ) : null}
      {tab === 'assignments' ? (
        <ParticipantAssignmentsList
          key={`${classroomId}:${seatId}`}
          classroomId={classroomId}
          seatId={seatId}
          readOnly={readOnly}
          onOpenProject={onOpenProject}
        />
      ) : null}
      {tab === 'merits' ? (
        <>
          <SeatAwardRow keys={awardKeys} size="small" />
          <SeatAwardPanel
            classroomId={classroomId}
            seatId={seatId}
            readOnly={readOnly}
            onChanged={awardsChanged}
            awardApi={participantsApi}
          />
          <section ref={avatarSection} tabIndex={-1} aria-label="Аватары класса">
            <h2>Аватары класса</h2>
            <p>Изображения для этого класса. Стандартный аватар выбирается в настройках ученика.</p>
            <ParticipantMeritsAndAvatars
              key={`${classroomId}:${seatId}`}
              classroomId={classroomId}
              seatId={seatId}
              profile={profile}
              readOnly={readOnly}
              mutationsDisabled={settingsLocked}
              onChanged={load}
            />
          </section>
        </>
      ) : null}
      {tab === 'grades' ? (
        <ParticipantGradeHistory
          key={`${classroomId}:${seatId}`}
          classroomId={classroomId}
          seatId={seatId}
          variant="teacherProfile"
          compact
        />
      ) : null}
      {tab === 'activity' ? (
        <section className="classroom-student-section">
          <h2>Активность</h2>
          <ParticipantRating metrics={metrics} settings={settings} />
          <p>
            Последняя активность{' '}
            {student.lastActiveAt ? (
              <time dateTime={student.lastActiveAt}>{time.longDateTime(student.lastActiveAt)}</time>
            ) : (
              'не зафиксирована'
            )}
          </p>
          <ClassroomActivityList entries={profile.activity} emptyText="Пока никаких действий." />
        </section>
      ) : null}
      {responding ? (
        <WorkPreview
          key={`${classroomId}:${seatId}:${responding.id}:${previewReadOnly}`}
          previewScope={classroomWorkScope(
            responding.moduleKey,
            classroomId,
            seatId,
            Boolean(
              responding.originActivityRunId || responding.canonicalState || responding.assignment,
            ),
            !previewReadOnly,
          )}
          allowGallerySharing={
            !previewReadOnly &&
            classSafeMode === false &&
            student.safeMode === false &&
            responding.status === 'active' &&
            responding.assignment === null &&
            !responding.originActivityRunId &&
            !responding.canonicalState &&
            !responding.submittedAt &&
            !responding.awaitingReview
          }
          projectId={responding.id}
          snapshotRevision={responding.snapshotRevision}
          moduleKey={responding.moduleKey}
          learnerName={student.displayLabel}
          workTitle={responding.title}
          submittedAt={responding.submittedAt ?? null}
          assignment={responding.assignment}
          onReviewed={async () => {
            await Promise.all([loadWorks(), load()]);
          }}
          onClose={() => setRespondingId(null)}
          onOpenEditor={() => {
            const work = responding;
            setRespondingId(null);
            onOpenProject(work.id, work.moduleKey);
          }}
          {...(previewReadOnly
            ? { readOnly: true as const }
            : {
                onGraded: () => {
                  setRespondingId(null);
                  void loadWorks();
                  void load();
                },
              })}
        />
      ) : null}
    </main>
  );
}
