import { LessonActor } from './learning/lesson-actor';
import { attachSchulteQueue } from './games/schulte-score';
import { usePortalGameNotifications } from './games/game-notifications';
import {
  PresentationProvider,
  usePresentationSessionLifetime,
} from './components/PresentationPreferences';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  setTelemetryContext,
  telemetryActor,
  telemetryContext,
  telemetryRoute,
} from './telemetry-context';
import { api, type ClassroomStudentSession, type SessionPayload } from './api';
const LoginPage = lazy(() =>
  import('./pages/LoginPage').then((module) => ({ default: module.LoginPage })),
);
import { MaxLinkPage } from './pages/MaxLinkPage';
import { AccountConfirmationPage } from './pages/AccountConfirmationPage';
const RegisterPage = lazy(() =>
  import('./pages/RegisterPage').then((module) => ({ default: module.RegisterPage })),
);
const OrganizationLoginPage = lazy(() =>
  import('./pages/OrganizationLoginPage').then((module) => ({
    default: module.OrganizationLoginPage,
  })),
);
const JoinClassPage = lazy(() =>
  import('./pages/JoinClassPage').then((module) => ({ default: module.JoinClassPage })),
);
import { studentSessionPayload } from './creator-portal/student-session';
import type { OwnProgressActor } from './creator-portal/personal-progress';
import type { PublicIntent } from './pages/PublicEntryPage';
import { clearGuestSession } from './guest/guestTransfer';
import { guestDestination } from './guest/entry';
const PublicEntryPage = lazy(() =>
  import('./pages/PublicEntryPage').then((module) => ({ default: module.PublicEntryPage })),
);
const DashboardPage = lazy(() =>
  import('./pages/DashboardPage').then((module) => ({ default: module.DashboardPage })),
);
const MyProjectsPage = lazy(() =>
  import('./pages/MyProjectsPage').then((module) => ({ default: module.MyProjectsPage })),
);
const AiChatWorkspace = lazy(() =>
  import('./ai/AiChatWorkspace').then((module) => ({ default: module.AiChatWorkspace })),
);
const GamesPage = lazy(() =>
  import('./pages/GamesPage').then((module) => ({ default: module.GamesPage })),
);
import { isGameModule } from './games/game-catalog';
const ProjectsPage = lazy(() =>
  import('./pages/ProjectsPage').then((module) => ({ default: module.ProjectsPage })),
);
const ClassroomPage = lazy(() =>
  import('./pages/ClassroomPage').then((module) => ({ default: module.ClassroomPage })),
);
const TeacherInvitePage = lazy(() =>
  import('./pages/TeacherInvitePage').then((module) => ({ default: module.TeacherInvitePage })),
);
const AccountPage = lazy(() =>
  import('./pages/AccountPage').then((module) => ({ default: module.AccountPage })),
);
const SeatAccountPage = lazy(() =>
  import('./pages/SeatAccountPage').then((module) => ({ default: module.SeatAccountPage })),
);
const SeatClassPage = lazy(() =>
  import('./pages/SeatClassPage').then((module) => ({ default: module.SeatClassPage })),
);
const CreatorHomePage = lazy(() =>
  import('./pages/CreatorHomePage').then((module) => ({ default: module.CreatorHomePage })),
);
const AttendedClassesPage = lazy(() =>
  import('./pages/AttendedClassesPage').then((module) => ({ default: module.AttendedClassesPage })),
);
const CreatorResourcePage = lazy(() =>
  import('./pages/CreatorResourcePage').then((module) => ({ default: module.CreatorResourcePage })),
);
const LearningPage = lazy(() =>
  import('./pages/LearningPage').then((module) => ({ default: module.LearningPage })),
);
const AssignmentLibraryPage = lazy(() =>
  import('./pages/AssignmentLibraryPage').then((module) => ({
    default: module.AssignmentLibraryPage,
  })),
);
const PublicProjectsSurface = lazy(() =>
  import('./projects-public/PublicProjectsSurface').then((module) => ({
    default: module.PublicProjectsSurface,
  })),
);
const KnowledgePage = lazy(() =>
  import('./pages/KnowledgePage').then((module) => ({ default: module.KnowledgePage })),
);
const CollectionsPage = lazy(() =>
  import('./pages/CollectionsPage').then((module) => ({ default: module.CollectionsPage })),
);
import type { AdminAccessState } from './admin/AdminPage';
import { adminSessionIdentity, adminProfileMatchesSession } from './admin/admin-session-access';
import { adminApi } from './admin/admin-api';
import {
  adminHref,
  adminNavigationItems,
  adminSectionFromLocation,
  type AdminSection,
} from './admin/admin-navigation';
import { PortalGuestHeader, PortalHeader } from './components/PortalHeader';
import { SchoolTimeProvider, deviceTimeZone } from './components/school-time';
import { seatAvatar } from './creator-portal/default-avatars';
import { QuickProjectCreation } from './creator-portal/QuickProjectCreation';
import { AsaLabWordmark } from './brand/AsaLabBrand';
import { EditorErrorBoundary } from './modules/EditorErrorBoundary';
const ModuleEditorHost = lazy(() =>
  import('./modules/ModuleEditorHost')
    .then((module) => ({ default: module.ModuleEditorHost }))
    .catch(() => {
      throw new Error(
        'Не удалось загрузить рабочую среду. Проверьте соединение и попробуйте снова.',
      );
    }),
);
import { AppBootShell } from './components/AppBootShell';
import { PageDeliveryBoundary } from './components/PageDeliveryBoundary';
import { isMaxLaunchLocation, leaveMaxLaunch, readMaxInitData } from './max-auth';
import { onSessionLoggedOut } from './session-fetch';
import {
  onPortalMutation,
  portalAttentionRoute,
  portalSessionKey,
  setPortalSessionKey,
} from './portal-requests';
import { onAccountVerificationRequired } from './auth-verification';
import { lifecycleCancellation } from './auth-request';
import './auth-verification.css';
import {
  canUseClasses,
  creatorViewFromLocation,
  creatorViewToHref,
  isPublicProjectView,
  sectionForView,
  type CreatorPortalSection,
  type CreatorPortalView,
} from './creator-portal/navigation';
import './brand/brand.css';
import './electronics/portal.css';
import './modules/project-hub.css';
import './modules/classroom-hub.css';
import './account.css';
import './games/game-portal.css';
import { historyEntryIndex, pushSettingsAwareLocation } from './components/settings-navigation';
import {
  createPortalHistoryGuard,
  requestPortalNavigation,
} from './creator-portal/portal-navigation-guard';
import './creator-portal/creator-portal.css';
import './creator-portal/portal-workspace.css';
import './creator-portal/portal-home-shared.css';
import './creator-portal/portal-header-adaptive.css';
import './projects-public/public-projects.css';

const AdminPage = lazy(() =>
  import('./admin/AdminPage').then((module) => ({ default: module.AdminPage })),
);

type SessionState =
  | { kind: 'checking' }
  | { kind: 'anonymous' }
  | { kind: 'authenticated'; session: SessionPayload }
  /** Signed in with a class seat: a learner, not an account holder. */
  | { kind: 'student'; session: ClassroomStudentSession }
  | { kind: 'error'; conflict?: boolean };

type PublicView =
  | { kind: 'entry'; signedOut?: boolean }
  | { kind: 'sign-in' }
  | { kind: 'sign-up' }
  | { kind: 'join-class' }
  | { kind: 'organization-sign-in' };

const PUBLIC_ROUTES: { readonly path: string; readonly view: PublicView }[] = [
  { path: '/sign-in', view: { kind: 'sign-in' } },
  { path: '/sign-up', view: { kind: 'sign-up' } },
  { path: '/join-class', view: { kind: 'join-class' } },
  { path: '/organization-sign-in', view: { kind: 'organization-sign-in' } },
];

function publicViewToHash(view: PublicView): string {
  return `#${PUBLIC_ROUTES.find((route) => route.view.kind === view.kind)?.path ?? '/'}`;
}

function publicViewFromHash(): PublicView {
  if (isMaxLaunchLocation()) return { kind: 'sign-in' };
  const path = window.location.hash.replace(/^#/, '').split('?')[0] ?? '';
  return PUBLIC_ROUTES.find((route) => route.path === path)?.view ?? { kind: 'entry' };
}

const guestLabEnabled =
  (import.meta as ImportMeta & { env?: { VITE_ASA_GUEST_LAB?: string } }).env
    ?.VITE_ASA_GUEST_LAB !== '0';

export function App(): JSX.Element {
  const [session, setSession] = useState<SessionState>({ kind: 'checking' });
  const portalScope = portalSessionKey(session);
  const winOwner =
    session.kind === 'authenticated'
      ? 'account:' + session.session.account.id
      : session.kind === 'student'
        ? 'student_seat:' + session.session.student.seatId
        : '';
  useEffect(() => {
    if (!winOwner) return;
    const stopSchulte = attachSchulteQueue(winOwner);
    let disposed = false;
    let stop: (() => void) | undefined;
    const start = () => {
      void import('./games/bot-score')
        .then(({ attachWinQueue }) => {
          if (!disposed && !stop) stop = attachWinQueue(winOwner);
        })
        .catch(() => {
          /* Retry loading the bot queue on reconnect. */
        });
    };
    start();
    window.addEventListener('online', start);
    return () => {
      disposed = true;
      stopSchulte();
      window.removeEventListener('online', start);
      stop?.();
    };
  }, [winOwner]);
  usePresentationSessionLifetime(
    session.kind === 'checking'
      ? undefined
      : session.kind === 'student'
        ? session.session.student.seatId
        : null,
    session.kind === 'student' ? session.session.expiresAt : undefined,
  );
  const [publicView, setPublicViewState] = useState<PublicView>(() => publicViewFromHash());
  const accountIdentity = session.kind === 'authenticated' ? session.session.account.id : null;
  const accountIdentityRef = useRef(accountIdentity);
  accountIdentityRef.current = accountIdentity;
  const verificationFlight = useRef<{ accountId: string; promise: Promise<void> } | null>(null);
  const acceptAccountSession = useCallback((payload: SessionPayload): void => {
    setSession({ kind: 'authenticated', session: payload });
  }, []);
  const showSignIn = useCallback((): void => {
    setSession({ kind: 'anonymous' });
    setPublicViewState({ kind: 'sign-in' });
  }, []);
  const refreshAccountVerification = useCallback(async (): Promise<void> => {
    const expectedAccount = accountIdentityRef.current;
    if (!expectedAccount) return;
    if (verificationFlight.current?.accountId === expectedAccount) {
      return verificationFlight.current.promise;
    }
    const flight = { accountId: expectedAccount, promise: Promise.resolve() };
    flight.promise = (async () => {
      const identity = await api.me();
      if (accountIdentityRef.current !== expectedAccount) return;
      if (identity.ok && identity.data.authenticated) {
        acceptAccountSession(identity.data);
      } else if (identity.ok || identity.status === 401) {
        showSignIn();
      }
    })().finally(() => {
      if (verificationFlight.current === flight) verificationFlight.current = null;
    });
    verificationFlight.current = flight;
    return flight.promise;
  }, [acceptAccountSession, showSignIn]);

  useEffect(
    () => onAccountVerificationRequired(() => void refreshAccountVerification()),
    [refreshAccountVerification],
  );

  const verificationDueAt =
    session.kind === 'authenticated' ? session.session.verification?.dueAt : null;
  const verificationReason =
    session.kind === 'authenticated' ? session.session.verification?.reason : null;
  useEffect(() => {
    if (!accountIdentity) return;
    const checkVisible = () => {
      if (document.visibilityState !== 'hidden') void refreshAccountVerification();
    };
    window.addEventListener('focus', checkVisible);
    document.addEventListener('visibilitychange', checkVisible);
    let timer: number | undefined;
    if (verificationReason === 'grace_period' && verificationDueAt) {
      const delay = Date.parse(verificationDueAt) - Date.now();
      if (Number.isFinite(delay)) {
        timer = window.setTimeout(
          checkVisible,
          Math.min(Math.max(delay + 100, 100), 2_147_000_000),
        );
      }
    }
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      window.removeEventListener('focus', checkVisible);
      document.removeEventListener('visibilitychange', checkVisible);
    };
  }, [accountIdentity, refreshAccountVerification, verificationDueAt, verificationReason]);

  /**
   * Сколько работ ждёт ответа во всех классах — цифра рядом с «Классами».
   *
   * Ради неё преподаватель и открывает продукт утром: без неё приходится
   * заходить в каждый класс по очереди, чтобы выяснить, есть ли что проверять.
   *
   * Хук стоит здесь, до всех ветвлений: он должен вызываться на каждом рендере
   * одинаково, а «спрашивать ли сервер» решается внутри.
   */
  const [awaitingReview, setAwaitingReview] = useState(0);

  const [view, setViewState] = useState<CreatorPortalView>(() =>
    creatorViewFromLocation(window.location),
  );
  // Robotics runs locally; polling unrelated game invitations inside its editor
  // creates needless 5-second requests and wastes shared server capacity.
  usePortalGameNotifications(
    (session.kind === 'authenticated' || session.kind === 'student') &&
      !(view.kind === 'editor' && view.moduleKey === 'robotics')
      ? portalScope
      : '',
    view.kind === 'editor' && view.moduleKey !== 'chess' && view.moduleKey !== 'checkers',
  );
  const actor = telemetryActor(session);
  const actorIdentity =
    actor?.kind === 'account'
      ? `account:${actor.accountId}:${actor.workspaceId}`
      : actor?.kind === 'student'
        ? `student:${actor.seatId}:${actor.classId}`
        : '';
  const telemetryBinding = useMemo(() => actor, [actorIdentity]);
  const telemetryReady =
    ['authenticated', 'student', 'anonymous'].includes(session.kind) &&
    !(session.kind === 'authenticated' && session.session.verification?.required);
  const telemetryEntry = telemetryRoute(view, window.location.pathname.startsWith('/admin'));
  useLayoutEffect(() => {
    setPortalSessionKey(portalScope);
  }, [portalScope]);
  useLayoutEffect(() => {
    setTelemetryContext(telemetryBinding, telemetryReady, telemetryEntry);
    if (telemetryReady && telemetryBinding)
      void import('./analytics-runtime')
        .then((runtime) => runtime.observeAnalytics())
        .catch(() => undefined);
  }, [telemetryBinding, telemetryReady, telemetryEntry]);
  const viewRef = useRef(view);
  viewRef.current = view;
  const learningLeaveGuard = useRef<(() => boolean) | null>(null);
  const registerLearningLeaveGuard = useCallback((guard: (() => boolean) | null) => {
    learningLeaveGuard.current = guard;
  }, []);
  const mayLeaveLearning = useCallback(
    () => viewRef.current.kind !== 'challenges' || (learningLeaveGuard.current?.() ?? true),
    [],
  );
  const [pendingTeacherInvite, setPendingTeacherInvite] = useState<string | null>(() => {
    const initial = creatorViewFromLocation(window.location);
    return initial.kind === 'teacher-invite' ? initial.token : null;
  });
  const [accountPanel, setAccountPanel] = useState<
    'profile' | 'school' | 'security' | 'capabilities'
  >('profile');
  const [adminSection, setAdminSection] = useState<AdminSection | null>(() =>
    adminSectionFromLocation(window.location),
  );
  const adminRoute = adminSection !== null;
  const adminSession = session.kind === 'authenticated' ? session.session : null;
  const adminIdentity = adminSessionIdentity(adminSession);
  const adminIdentityRef = useRef(adminIdentity);
  const adminContextVersion = useRef(0);
  if (adminIdentityRef.current !== adminIdentity) {
    adminIdentityRef.current = adminIdentity;
    adminContextVersion.current += 1;
  }
  const adminEpoch = adminContextVersion.current;
  const [storedAdminAccess, setStoredAdminAccess] = useState<{
    identity: string | null;
    epoch: number;
    access: AdminAccessState;
  }>({ identity: null, epoch: 0, access: { kind: 'idle' } });
  const adminAccess: AdminAccessState =
    storedAdminAccess.identity === adminIdentity && storedAdminAccess.epoch === adminEpoch
      ? storedAdminAccess.access
      : { kind: 'checking' };
  const setAdminAccess = useCallback(
    (access: AdminAccessState): void => {
      setStoredAdminAccess({ identity: adminIdentity, epoch: adminEpoch, access });
    },
    [adminIdentity, adminEpoch],
  );
  const [maxVerificationDue, setMaxVerificationDue] = useState(false);
  const adminAccessRequest = useRef(0);
  const maxLaunchData = useRef<string | null>(null);
  const maxLaunchAttempt = useRef<AbortController | null>(null);
  const [pendingMaxLink, setPendingMaxLink] = useState<string | null>(null);
  const [maxLaunchMessage, setMaxLaunchMessage] = useState<string | null>(null);

  const acceptedLocation = useRef(window.location.href);
  const acceptedHistoryIndex = useRef(historyEntryIndex() ?? 0);
  const acceptLocation = useCallback((href?: string) => {
    if (href !== undefined) {
      const { pathname, search, hash } = window.location;
      if (pathname + search + hash !== href) pushSettingsAwareLocation(href);
    }
    acceptedLocation.current = window.location.href;
    acceptedHistoryIndex.current = historyEntryIndex() ?? acceptedHistoryIndex.current;
  }, []);
  useEffect(() => {
    if (view.kind !== 'public-projects' || window.location.hash.split('?')[0] !== '#/gallery')
      return;
    window.history.replaceState(window.history.state, '', creatorViewToHref(view));
    acceptedLocation.current = window.location.href;
  }, [view]);
  // Used only after approval (including the acknowledged workspace switch).
  const applyView = useCallback(
    (next: CreatorPortalView) => {
      if (next.kind === 'editor' && next.moduleKey === 'cad') {
        // Navigation was approved. The CAD document needs a full page load
        // to receive its isolation headers and keep the current portal session.
        window.location.assign(creatorViewToHref(next));
        return;
      }
      setAdminSection(null);
      viewRef.current = next;
      setViewState(next);
      acceptLocation(creatorViewToHref(next));
    },
    [acceptLocation],
  );
  const setView = useCallback(
    (next: CreatorPortalView) =>
      requestPortalNavigation(
        () => next.kind === 'challenges' || mayLeaveLearning(),
        () => applyView(next),
      ),
    [applyView, mayLeaveLearning],
  );

  const handleModuleResolved = useCallback(
    (projectId: string, moduleKey: string): void => {
      setViewState((current) => {
        if (
          current.kind !== 'editor' ||
          current.projectId !== projectId ||
          current.moduleKey === moduleKey
        ) {
          return current;
        }
        const normalized: CreatorPortalView = { ...current, moduleKey };
        if (moduleKey === 'electronics') {
          // History restoration must land on the canonical editor, not its old
          // hash alias. Preserve the route index even without the Navigation API.
          window.history.replaceState(window.history.state, '', creatorViewToHref(normalized));
          acceptLocation();
        }
        return normalized;
      });
    },
    [acceptLocation],
  );

  const setPublicView = useCallback((next: PublicView) => {
    setPublicViewState(next);
    const hash = publicViewToHash(next);
    if (window.location.hash !== hash) window.history.pushState(null, '', hash);
  }, []);

  const goToPublicHome = useCallback(() => {
    setPendingTeacherInvite(null);
    setView({ kind: 'home' });
    setPublicView({ kind: 'entry' });
  }, [setPublicView, setView]);

  useEffect(() => {
    const { sync, accept } = createPortalHistoryGuard({
      accepted: { location: acceptedLocation, index: acceptedHistoryIndex },
      currentView: viewRef,
      mayLeaveLearning,
      applyLocation: () => {
        const nextView = creatorViewFromLocation(window.location);
        viewRef.current = nextView;
        setViewState(nextView);
        setAdminSection(adminSectionFromLocation(window.location));
        if (nextView.kind === 'teacher-invite') setPendingTeacherInvite(nextView.token);
        setPublicViewState(publicViewFromHash());
      },
    });
    window.addEventListener('settings-route', accept);
    window.addEventListener('popstate', sync);
    window.addEventListener('hashchange', sync);
    return () => {
      window.removeEventListener('popstate', sync);
      window.removeEventListener('hashchange', sync);
      window.removeEventListener('settings-route', accept);
    };
  }, [mayLeaveLearning]);

  /**
   * A class seat is a way of being signed in, not a state of the join page.
   * Asking about it here means a learner who reloads — on any address, after
   * an editor has rewritten the one in the bar — comes back to their own work
   * instead of to the front door.
   */
  const resolveStudent = useCallback(async (): Promise<void> => {
    const seat = await api.classroomStudentMe();
    if (!seat.ok && seat.error.code === 'request_cancelled') return;
    setSession(
      seat.ok && seat.data.authenticated
        ? { kind: 'student', session: seat.data }
        : { kind: 'anonymous' },
    );
  }, []);

  const checkSession = useCallback(async () => {
    // Retire the previous scope before starting its replacement identity read.
    // The following React layout effects must observe this same checking epoch,
    // otherwise an anonymous/error -> checking commit cancels its own /me.
    setPortalSessionKey(portalSessionKey({ kind: 'checking' }));
    setTelemetryContext(null, false, telemetryContext().route);
    setSession({ kind: 'checking' });
    const isMaxLaunch = isMaxLaunchLocation();
    if (isMaxLaunch && !maxLaunchAttempt.current) {
      const attempt = new AbortController();
      maxLaunchAttempt.current = attempt;
      setPublicViewState({ kind: 'sign-in' });
      const launchData = await readMaxInitData(window.location, attempt.signal);
      if (attempt.signal.aborted) return;
      maxLaunchData.current = launchData;
      if (!launchData) {
        setMaxLaunchMessage(
          'Вернитесь на страницу входа ASA Lab и нажмите «Войти через MAX». В боте останется нажать «Начать».',
        );
      } else {
        const maxResult = await api.maxSession(launchData, attempt.signal);
        if (attempt.signal.aborted) return;
        if (maxResult.ok) {
          maxLaunchData.current = null;
          leaveMaxLaunch();
          setSession({ kind: 'authenticated', session: maxResult.data });
          return;
        }
        if (maxResult.status === 409 && maxResult.error.code === 'max_link_required') {
          setPendingMaxLink(launchData);
        } else if (maxResult.error.code === 'max_init_data_expired') {
          setMaxLaunchMessage(
            'Ссылка MAX устарела. Вернитесь на страницу входа и откройте бота ещё раз.',
          );
        } else if (maxResult.error.code === 'max_auth_disabled') {
          setMaxLaunchMessage('Вход через MAX пока не подключён. Войдите по почте.');
        } else {
          setMaxLaunchMessage(
            'MAX не смог подтвердить вход. Вернитесь на страницу входа и откройте бота ещё раз.',
          );
        }
      }
    }
    const signal = isMaxLaunch ? maxLaunchAttempt.current?.signal : undefined;
    const result = await api.me(signal);
    if (signal?.aborted) return;
    if (
      !result.ok &&
      (result.error.code === 'request_cancelled' || result.error.code === 'auth_cancelled')
    )
      return;
    if (result.ok) {
      if (result.data.authenticated) {
        setSession({ kind: 'authenticated', session: result.data });
      } else if (isMaxLaunch || result.data.noStudentSession === true) {
        setSession({ kind: 'anonymous' });
      } else {
        await resolveStudent();
      }
    } else if (result.status === 401) {
      if (isMaxLaunch) setSession({ kind: 'anonymous' });
      else await resolveStudent();
    } else {
      setSession({
        kind: 'error',
        conflict: result.status === 409 && result.error.code === 'session_conflict',
      });
    }
  }, [resolveStudent]);

  useEffect(() => {
    // StrictMode replays mount effects. Do not race a MAX exchange with a second /me.
    if (!maxLaunchAttempt.current) void checkSession();
  }, [checkSession]);

  useEffect(
    () =>
      onSessionLoggedOut(() => {
        if (maxLaunchAttempt.current) {
          maxLaunchAttempt.current.abort();
          maxLaunchData.current = null;
          setPendingMaxLink(null);
          setMaxLaunchMessage(null);
          if (isMaxLaunchLocation()) leaveMaxLaunch();
        }
        clearGuestSession();
        setSession({ kind: 'anonymous' });
        setAdminAccess({ kind: 'idle' });
        setPublicViewState({ kind: 'entry', signedOut: true });
      }),
    [setAdminAccess],
  );

  useEffect(() => {
    if (
      session.kind !== 'authenticated' ||
      !session.session.verification?.policyEnabled ||
      session.session.verification.required
    ) {
      setMaxVerificationDue(false);
      return;
    }
    let cancelled = false;
    void api.maxStatus().then((result) => {
      if (!cancelled) {
        setMaxVerificationDue(result.ok && result.data.available && result.data.promptDue);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [session]);

  const platformAdminCapability =
    session.kind === 'authenticated' &&
    session.session.capabilities.some(
      (entry) => entry.capability === 'platform_admin' && entry.state === 'verified',
    );
  const verificationRequired =
    session.kind === 'authenticated' && session.session.verification?.required === true;
  const sessionKind = session.kind;
  const loadAdminAccess = useCallback(async (): Promise<void> => {
    const request = ++adminAccessRequest.current;
    if (sessionKind === 'student') {
      setAdminAccess({ kind: 'denied' });
      return;
    }
    if (sessionKind !== 'authenticated') {
      setAdminAccess({ kind: 'idle' });
      return;
    }
    // The restricted payload deliberately has no product capabilities. A real
    // admin response is needed to offer the policy recovery action on the gate.
    if (!platformAdminCapability && !verificationRequired) {
      setAdminAccess({ kind: 'denied' });
      return;
    }

    setStoredAdminAccess((current) =>
      current.identity === adminIdentity &&
      current.epoch === adminEpoch &&
      current.access.kind === 'granted'
        ? current
        : { identity: adminIdentity, epoch: adminEpoch, access: { kind: 'checking' } },
    );
    const result = await adminApi.me();
    if (
      request !== adminAccessRequest.current ||
      adminIdentityRef.current !== adminIdentity ||
      adminContextVersion.current !== adminEpoch
    )
      return;
    if (result.ok) {
      if (!adminSession || !adminProfileMatchesSession(result.data, adminSession)) {
        setAdminAccess({ kind: 'denied' });
        return;
      }
      setAdminAccess({ kind: 'granted', profile: result.data });
    } else if (result.status === 401) {
      setSession({ kind: 'anonymous' });
      setAdminAccess({ kind: 'idle' });
    } else if (result.status === 403) {
      setAdminAccess({ kind: 'denied' });
    } else {
      setAdminAccess({
        kind: 'error',
        message:
          result.status === 0
            ? 'Сервер недоступен. Проверьте соединение и повторите.'
            : 'Сервер не смог подтвердить административные права.',
      });
    }
  }, [
    adminIdentity,
    adminEpoch,
    adminSession,
    adminSection,
    platformAdminCapability,
    sessionKind,
    verificationRequired,
    setAdminAccess,
  ]);

  useEffect(() => {
    void loadAdminAccess();
    return () => {
      adminAccessRequest.current += 1;
    };
  }, [loadAdminAccess]);

  const openAdminSection = useCallback(
    (section: AdminSection, afterApproval?: () => void): void => {
      requestPortalNavigation(mayLeaveLearning, () => {
        afterApproval?.();
        setAdminSection(section);
        acceptLocation(adminHref(section));
      });
    },
    [acceptLocation, mayLeaveLearning],
  );

  /**
   * Where this teacher keeps time, asked once.
   *
   * The browser is the only thing that knows where the person is sitting, so it
   * reports its zone the first time an account arrives without one. After that
   * the answer belongs to the account: a teacher marking work on holiday reads
   * their own school's times, not the hotel's. `true` is that promise — the
   * server writes only into an empty setting.
   */
  /** Work a learner still owes, for the dot on their class. */
  const [unfinished, setUnfinished] = useState(0);
  const [attentionRevision, setAttentionRevision] = useState(0);
  const attentionIdentity = portalScope;
  const attentionRoute = portalAttentionRoute(view);
  const learnerAttention =
    session.kind === 'student'
      ? 'seat'
      : session.kind === 'authenticated' &&
          !session.session.verification?.required &&
          !session.session.navigation.classroomManagement
        ? 'account'
        : null;
  const teacherAttention =
    session.kind === 'authenticated' &&
    !session.session.verification?.required &&
    session.session.navigation.classroomManagement;
  useEffect(
    () =>
      onPortalMutation((path) => {
        if (
          /^\/api\/(?:class-join|classrooms|learning|courses)(?:\/|$)/.test(path) &&
          !path.startsWith('/api/learning/notifications')
        )
          setAttentionRevision((revision) => revision + 1);
      }),
    [],
  );
  useEffect(() => {
    setUnfinished(0);
    setAwaitingReview(0);
  }, [attentionIdentity]);
  useEffect(() => {
    const controller = new AbortController();
    if (learnerAttention === 'seat') {
      void api.seatAssignmentCounts(controller.signal).then((result) => {
        if (!controller.signal.aborted && result.ok) setUnfinished(result.data.unfinished);
      });
    } else if (learnerAttention === 'account') {
      void api.attendedAssignments(controller.signal).then((result) => {
        if (!controller.signal.aborted && result.ok)
          setUnfinished(
            result.data.items.filter((item) => item.status === 'open' && !item.submittedAt).length,
          );
      });
    }
    return () => controller.abort(lifecycleCancellation());
  }, [learnerAttention, attentionIdentity, attentionRoute, attentionRevision]);

  /**
   * Сколько работ ждёт ответа во всех классах преподавателя.
   *
   * Спрашиваем только у того, кто классы ведёт: у остальных этот запрос
   * отвечает отказом и засоряет консоль ошибкой на ровном месте. Сам вызов
   * хука безусловен, как и требуется.
   */
  useEffect(() => {
    if (!teacherAttention) {
      setAwaitingReview(0);
      return;
    }
    const controller = new AbortController();
    void api.awaitingReviewTotal(controller.signal).then((result) => {
      if (!controller.signal.aborted && result.ok) setAwaitingReview(result.data.total);
    });
    return () => controller.abort(lifecycleCancellation());
  }, [teacherAttention, attentionIdentity, attentionRoute, attentionRevision]);

  const zoneReported = useRef(false);
  useEffect(() => {
    if (
      session.kind !== 'authenticated' ||
      session.session.verification?.required ||
      session.session.timeZone !== null
    )
      return;
    if (zoneReported.current) return;
    zoneReported.current = true;
    void api.setAccountTimeZone(deviceTimeZone(), true).then((result) => {
      if (!result.ok) return;
      setSession((current) =>
        current.kind === 'authenticated'
          ? {
              kind: 'authenticated',
              session: { ...current.session, timeZone: result.data.timeZone },
            }
          : current,
      );
    });
  }, [session]);

  if (session.kind === 'checking') {
    return <AppBootShell />;
  }
  if (session.kind === 'error') {
    return (
      <main className="page-center">
        <section className="login-card" role="alert">
          <h1 className="brand-heading">
            <AsaLabWordmark />
          </h1>
          <p>
            {session.conflict
              ? 'В этом браузере обнаружены два разных входа. Завершите их и войдите заново.'
              : 'Не удалось проверить активную сессию.'}
          </p>
          {session.conflict ? (
            <button
              type="button"
              className="btn-primary"
              onClick={async () => {
                await api.classroomStudentLogout();
                await api.logout();
                await checkSession();
              }}
            >
              Завершить входы
            </button>
          ) : (
            <button type="button" className="btn-primary" onClick={() => void checkSession()}>
              Повторить
            </button>
          )}
        </section>
      </main>
    );
  }
  if (session.kind === 'authenticated' && session.session.verification?.required) {
    if (adminSection === 'confirmations') {
      return (
        <div className="auth-admin-recovery">
          <header>
            <h1>Настройки подтверждения входа</h1>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setView({ kind: 'home' })}
            >
              К подтверждению аккаунта
            </button>
          </header>
          <Suspense fallback={<AppBootShell label="Открываем настройки подтверждения" />}>
            <AdminPage
              access={adminAccess}
              section="confirmations"
              onNavigate={openAdminSection}
              onRetry={() => void loadAdminAccess()}
              onBack={() => setView({ kind: 'home' })}
              onAccessDenied={() => setAdminAccess({ kind: 'denied' })}
            />
          </Suspense>
        </div>
      );
    }
    if (!pendingMaxLink) {
      return (
        <AccountConfirmationPage
          session={session.session}
          verification={session.session.verification}
          onSessionChanged={acceptAccountSession}
          onSignedOut={showSignIn}
          {...(adminAccess.kind === 'granted' &&
          adminAccess.profile.scopes.some(
            (scope) =>
              scope.kind === 'platform' &&
              scope.role === 'platform_admin' &&
              scope.permissions.includes('administration.operations.read'),
          )
            ? { onAdminSettings: () => openAdminSection('confirmations') }
            : {})}
        />
      );
    }
  }
  if (session.kind === 'authenticated' && pendingMaxLink) {
    return (
      <MaxLinkPage
        session={session.session}
        initData={pendingMaxLink}
        onLinked={() => {
          setPendingMaxLink(null);
          maxLaunchData.current = null;
          leaveMaxLaunch();
          void refreshAccountVerification();
          setView({ kind: 'home' });
        }}
        onCancel={() => {
          setPendingMaxLink(null);
          maxLaunchData.current = null;
          leaveMaxLaunch();
          setView({ kind: 'home' });
        }}
      />
    );
  }
  if (session.kind === 'anonymous') {
    const signedIn = (payload: SessionPayload): void => {
      setSession({ kind: 'authenticated', session: payload });
      if (!pendingMaxLink && (maxLaunchData.current || isMaxLaunchLocation())) {
        setMaxLaunchMessage(null);
        maxLaunchData.current = null;
        leaveMaxLaunch();
      }
      if (pendingTeacherInvite) {
        setView({ kind: 'teacher-invite', token: pendingTeacherInvite });
        return;
      }
      setView(view.kind === 'editor' || isPublicProjectView(view) ? view : { kind: 'home' });
    };

    if (
      (pendingMaxLink || maxLaunchMessage) &&
      publicView.kind !== 'sign-up' &&
      publicView.kind !== 'organization-sign-in'
    ) {
      const leaveMaxSignIn = () => {
        setPendingMaxLink(null);
        setMaxLaunchMessage(null);
        maxLaunchData.current = null;
        leaveMaxLaunch();
        setPublicViewState({ kind: 'entry' });
      };
      return (
        <PageDeliveryBoundary
          key="auth-max-sign-in"
          label="Открываем вход"
          backLabel="На главную"
          onBack={leaveMaxSignIn}
        >
          <LoginPage
            onSignedIn={signedIn}
            onCreateAccount={() => setPublicView({ kind: 'sign-up' })}
            onOrganizationLogin={() => setPublicView({ kind: 'organization-sign-in' })}
            contextMessage={
              pendingMaxLink
                ? 'Войдите в существующий аккаунт. Затем вы сможете подтвердить привязку MAX.'
                : (maxLaunchMessage ?? '')
            }
            onBack={leaveMaxSignIn}
          />
        </PageDeliveryBoundary>
      );
    }

    if (view.kind === 'teacher-invite' && publicView.kind === 'entry') {
      return (
        <PageDeliveryBoundary
          key={view.token}
          label="Открываем приглашение"
          backLabel="На главную"
          onBack={() => {
            setPendingTeacherInvite(null);
            setView({ kind: 'home' });
            setPublicView({ kind: 'entry' });
          }}
        >
          <TeacherInvitePage
            token={view.token}
            authenticated={false}
            onSignIn={() => {
              setPendingTeacherInvite(view.token);
              setPublicView({ kind: 'sign-in' });
            }}
            onRegister={() => {
              setPendingTeacherInvite(view.token);
              setPublicView({ kind: 'sign-up' });
            }}
            onBack={() => {
              setPendingTeacherInvite(null);
              setView({ kind: 'home' });
              setPublicView({ kind: 'entry' });
            }}
          />
        </PageDeliveryBoundary>
      );
    }

    if (publicView.kind === 'sign-up') {
      return (
        <PageDeliveryBoundary
          key="auth-sign-up"
          label="Открываем регистрацию"
          backLabel="На главную"
          onBack={goToPublicHome}
        >
          <RegisterPage
            onRegistered={signedIn}
            {...(pendingMaxLink
              ? {
                  maxInitData: pendingMaxLink,
                  onMaxRegistered: (payload: SessionPayload) => {
                    setPendingMaxLink(null);
                    setMaxLaunchMessage(null);
                    maxLaunchData.current = null;
                    leaveMaxLaunch();
                    signedIn(payload);
                  },
                }
              : {})}
            onBackToLogin={() => setPublicView({ kind: 'sign-in' })}
            onHome={goToPublicHome}
          />
        </PageDeliveryBoundary>
      );
    }
    if (publicView.kind === 'join-class') {
      return (
        <PageDeliveryBoundary
          key={window.location.hash}
          label="Открываем вход в класс"
          backLabel="На главную"
          onBack={goToPublicHome}
        >
          <JoinClassPage
            onBack={() => setPublicView({ kind: 'sign-in' })}
            onHome={goToPublicHome}
            onSignedIn={() => void checkSession()}
          />
        </PageDeliveryBoundary>
      );
    }
    if (publicView.kind === 'organization-sign-in') {
      return (
        <PageDeliveryBoundary
          key="auth-organization-sign-in"
          label="Открываем вход через организацию"
          backLabel="На главную"
          onBack={goToPublicHome}
        >
          <OrganizationLoginPage
            onSignedIn={signedIn}
            onBack={() => setPublicView({ kind: 'sign-in' })}
            onHome={goToPublicHome}
          />
        </PageDeliveryBoundary>
      );
    }
    if (publicView.kind === 'sign-in') {
      return (
        <PageDeliveryBoundary
          key="auth-sign-in"
          label="Открываем вход"
          backLabel="На главную"
          onBack={goToPublicHome}
        >
          <LoginPage
            onSignedIn={signedIn}
            onCreateAccount={() => setPublicView({ kind: 'sign-up' })}
            onClassCodeLogin={() => setPublicView({ kind: 'join-class' })}
            onOrganizationLogin={() => setPublicView({ kind: 'organization-sign-in' })}
            onBack={() => {
              if (isPublicProjectView(view)) {
                setPublicViewState({ kind: 'entry' });
                setView(view);
              } else setPublicView({ kind: 'entry' });
            }}
            onHome={goToPublicHome}
          />
        </PageDeliveryBoundary>
      );
    }
    if (isPublicProjectView(view)) {
      return (
        <SchoolTimeProvider timeZone={null}>
          <div
            className="portal-shell public-projects-guest"
            data-build-revision={__ASA_BUILD_REVISION__}
          >
            <a
              className="skip-link"
              href="#main-content"
              onClick={(event) => {
                event.preventDefault();
                document.getElementById('main-content')?.focus();
              }}
            >
              Перейти к содержанию
            </a>
            <PortalGuestHeader
              onHome={goToPublicHome}
              onProjects={() => setView({ kind: 'public-projects' })}
              onSignIn={() => setPublicView({ kind: 'sign-in' })}
            />
            <Suspense
              fallback={
                <main className="portal-content" aria-busy="true">
                  <p role="status">Загружаем проекты…</p>
                </main>
              }
            >
              <PublicProjectsSurface view={view} onNavigate={setView} authenticated={false} />
            </Suspense>
          </div>
        </SchoolTimeProvider>
      );
    }
    return (
      <PageDeliveryBoundary
        label="Открываем ASA Lab"
        backLabel="Войти"
        onBack={() => setPublicView({ kind: 'sign-in' })}
      >
        <PublicEntryPage
          signedOut={publicView.kind === 'entry' && !!publicView.signedOut}
          guestDestination={
            !pendingTeacherInvite && !isMaxLaunchLocation()
              ? guestDestination(window.location, guestLabEnabled)
              : null
          }
          onChoose={(intent: PublicIntent) => {
            if (intent === 'sign-up') setPublicView({ kind: 'sign-up' });
            else if (intent === 'class-code') setPublicView({ kind: 'join-class' });
            else setPublicView({ kind: 'sign-in' });
          }}
        />
      </PageDeliveryBoundary>
    );
  }

  // The same class link must work for an already authenticated Account.
  // Keep its session; admission still goes through the server approval flow.
  if (session.kind === 'authenticated' && publicView.kind === 'join-class') {
    const leaveJoin = (kind: 'home' | 'attending') => {
      setPublicViewState({ kind: 'entry' });
      setView({ kind });
    };
    return (
      <PageDeliveryBoundary
        key={window.location.hash}
        label="Открываем вход в класс"
        backLabel="На главную"
        onBack={() => leaveJoin('home')}
      >
        <JoinClassPage
          accountDisplayName={session.session.account.displayName}
          onBack={() => leaveJoin('home')}
          onHome={() => leaveJoin('home')}
          onSignedIn={() => leaveJoin('attending')}
        />
      </PageDeliveryBoundary>
    );
  }

  // A learner signed in with a class seat reaches the portal through the same
  // door as everyone else: the same shell, the same pages, the same editors.
  // What a seat cannot do is expressed as capabilities it does not hold, so
  // nothing below this line has to ask which kind of person is signed in.
  const isSeatLearner = session.kind === 'student';
  const progressActor: OwnProgressActor =
    session.kind === 'student'
      ? {
          kind: 'seat',
          seatId: session.session.student.seatId,
          classroomId: session.session.classroom.id,
          displayName: session.session.student.displayName,
          avatarKey: session.session.student.avatarKey,
        }
      : {
          kind: 'account',
          accountId: session.session.account.id,
          displayName: session.session.account.displayName,
        };
  const portalSession: SessionPayload =
    session.kind === 'student' ? studentSessionPayload(session.session) : session.session;

  const hasTeachingCapability = portalSession.capabilities.some(
    (entry) =>
      entry.capability === 'educator' &&
      (entry.state === 'verified' || entry.state === 'provisional'),
  );
  const canTeachHere = canUseClasses(portalSession.navigation, portalSession.activeWorkspace.kind);
  const canManageClasses = canTeachHere && portalSession.navigation.classroomManagement;
  const canAuthor = portalSession.navigation.contentAuthoring === true && !isSeatLearner;

  const navigate = (section: CreatorPortalSection): void => {
    if (section === 'account') setAccountPanel(maxVerificationDue ? 'security' : 'profile');
    const kind =
      section === 'projects'
        ? 'my-projects'
        : section === 'gallery'
          ? 'public-projects'
          : section === 'classes'
            ? 'classrooms'
            : section;
    setView({ kind });
  };

  const renderPortalHeader = (active: CreatorPortalSection): JSX.Element => (
    <PortalHeader
      session={portalSession}
      progressActor={progressActor}
      active={active}
      seatLearner={isSeatLearner}
      classroomBadge={canManageClasses ? awaitingReview : undefined}
      unfinishedCount={unfinished}
      maxVerificationDue={!isSeatLearner && maxVerificationDue}
      {...(session.kind === 'student'
        ? {
            seatSession: session.session,
            onSeatChanged: (updated: ClassroomStudentSession) => {
              const seatId = session.session.student.seatId;
              const expiresAt = session.session.expiresAt;
              setSession((current) =>
                current.kind === 'student' &&
                current.session.student.seatId === seatId &&
                current.session.expiresAt === expiresAt &&
                updated.student.seatId === seatId
                  ? { kind: 'student', session: updated }
                  : current,
              );
            },
            seatAvatarUrl: seatAvatar(
              session.session.student.seatId,
              session.session.student.avatarKey,
            ).src,
          }
        : {})}
      canTeach={hasTeachingCapability}
      {...(adminAccess.kind === 'granted'
        ? {
            adminNavigation: {
              active: adminRoute,
              activeSection: adminSection ?? 'overview',
              items: adminNavigationItems(adminAccess.profile),
              onOpen: () => openAdminSection('overview'),
              onNavigate: openAdminSection,
            },
          }
        : {})}
      onNavigate={navigate}
      onBeforeExit={mayLeaveLearning}
      onSessionChanged={(updated) => setSession({ kind: 'authenticated', session: updated })}
      onWorkspaceChanged={() => applyView({ kind: 'home' })}
      onLoggedOut={() => {
        clearGuestSession();
        setSession({ kind: 'anonymous' });
        if (isPublicProjectView(view)) setPublicViewState({ kind: 'entry' });
        else setPublicView({ kind: 'entry', signedOut: true });
      }}
    />
  );

  if (view.kind === 'editor') {
    const game = isGameModule(view.moduleKey) || view.returnTo.kind === 'games';
    const onBack = (): void =>
      setView(
        isGameModule(view.moduleKey) &&
          (view.returnTo.kind === 'home' || view.returnTo.kind === 'my-projects')
          ? { kind: 'games' }
          : view.returnTo,
      );
    const editor = (
      <SchoolTimeProvider timeZone={portalSession.timeZone}>
        <EditorErrorBoundary
          key={view.projectId}
          onBack={onBack}
          backLabel={game ? 'К играм' : 'К проектам'}
        >
          <Suspense
            fallback={<AppBootShell label={game ? 'Открываем игру' : 'Открываем проект'} />}
          >
            <ModuleEditorHost
              projectId={view.projectId}
              {...(view.moduleKey ? { moduleKey: view.moduleKey } : {})}
              onBack={onBack}
              onModuleResolved={handleModuleResolved}
              returnTo={view.returnTo}
              seatLearner={isSeatLearner}
              telemetryActor={telemetryBinding}
              user={portalSession.user}
            />
          </Suspense>
        </EditorErrorBoundary>
      </SchoolTimeProvider>
    );
    if (!game) return editor;
    return (
      <PresentationProvider
        key={
          session.kind === 'student'
            ? `seat:${session.session.student.seatId}:${session.session.expiresAt}`
            : `account:${portalSession.user.id}`
        }
        actor={portalSession.user.id}
        seat={isSeatLearner}
        {...(session.kind === 'student' ? { expiresAt: session.session.expiresAt } : {})}
      >
        <QuickProjectCreation
          key={`${portalSession.user.id}:${portalSession.activeWorkspace.workspaceId}`}
          contextKey={`${portalSession.user.id}:${portalSession.activeWorkspace.workspaceId}`}
          seatLearner={isSeatLearner}
          onCreated={(project, cadEditor) =>
            setView({
              kind: 'editor',
              projectId: project.id,
              moduleKey: project.moduleKey,
              ...(cadEditor ? { cadEditor } : {}),
              returnTo: { kind: 'home' },
            })
          }
        >
          <div className="portal-shell asa-chess-portal">
            {renderPortalHeader('games')}
            <div className="asa-chess-portal-content">{editor}</div>
          </div>
        </QuickProjectCreation>
      </PresentationProvider>
    );
  }

  const active = sectionForView(view, hasTeachingCapability);

  const portal = (
    <PresentationProvider
      key={
        session.kind === 'student'
          ? `seat:${session.session.student.seatId}:${session.session.expiresAt}`
          : `account:${portalSession.user.id}`
      }
      actor={portalSession.user.id}
      seat={isSeatLearner}
      {...(session.kind === 'student' ? { expiresAt: session.session.expiresAt } : {})}
    >
      <SchoolTimeProvider timeZone={portalSession.timeZone}>
        <QuickProjectCreation
          key={`${portalSession.user.id}:${portalSession.activeWorkspace.workspaceId}`}
          contextKey={`${portalSession.user.id}:${portalSession.activeWorkspace.workspaceId}`}
          seatLearner={isSeatLearner}
          onCreated={(project, cadEditor) =>
            setView({
              kind: 'editor',
              projectId: project.id,
              moduleKey: project.moduleKey,
              ...(cadEditor ? { cadEditor } : {}),
              returnTo: view.kind === 'my-projects' ? view : { kind: 'home' },
            })
          }
        >
          <div
            className={`portal-shell${adminRoute ? ' portal-admin-context' : ''}`}
            data-build-revision={__ASA_BUILD_REVISION__}
          >
            <a
              className="skip-link"
              href="#main-content"
              onClick={(event) => {
                event.preventDefault();
                document.getElementById('main-content')?.focus();
              }}
            >
              Перейти к содержанию
            </a>
            {renderPortalHeader(active)}
            {adminRoute ? (
              <Suspense
                fallback={
                  <main className="portal-content admin-page" aria-busy="true">
                    <span className="sr-only">Загрузка администрирования</span>
                  </main>
                }
              >
                <AdminPage
                  access={adminAccess}
                  section={adminSection ?? 'overview'}
                  onNavigate={openAdminSection}
                  onRetry={() => void loadAdminAccess()}
                  onBack={() => setView({ kind: 'home' })}
                  onAccessDenied={() => setAdminAccess({ kind: 'denied' })}
                />
              </Suspense>
            ) : (
              <Suspense
                fallback={
                  <main className="portal-content" aria-busy="true">
                    <span className="sr-only">Загрузка раздела</span>
                  </main>
                }
              >
                {/* Главная одна для всех. Учащийся видит ту же страницу, что и любой
            другой: разница только в том, чего у него нет — не в том, что ему
            подсунули другую страницу. Всё классное живёт в «Классах». */}
                {view.kind === 'home' ? (
                  <PageDeliveryBoundary
                    label="Открываем главную"
                    backLabel="Мои проекты"
                    onBack={() => setView({ kind: 'my-projects' })}
                    embedded
                  >
                    <CreatorHomePage
                      session={portalSession}
                      actor={progressActor}
                      onNavigate={navigate}
                      onAllProjects={(module) =>
                        setView({ kind: 'my-projects', ...(module ? { module } : {}) })
                      }
                      onOpenWork={(publicationId) =>
                        setView({ kind: 'public-project', publicationId })
                      }
                      onOpenCourse={(courseId) => setView({ kind: 'knowledge-course', courseId })}
                      onOpenProject={(projectId, moduleKey) =>
                        setView({
                          kind: 'editor',
                          projectId,
                          moduleKey,
                          returnTo: { kind: 'home' },
                        })
                      }
                    />
                  </PageDeliveryBoundary>
                ) : null}
                {view.kind === 'my-projects' ? (
                  <MyProjectsPage
                    view={view}
                    onView={setView}
                    onOpenProject={(projectId, moduleKey) =>
                      setView({
                        kind: 'editor',
                        projectId,
                        moduleKey,
                        returnTo: view,
                      })
                    }
                  />
                ) : null}
                {view.kind === 'games' ? (
                  <GamesPage
                    onOpenGame={(projectId, moduleKey) =>
                      setView({ kind: 'editor', projectId, moduleKey, returnTo: { kind: 'games' } })
                    }
                  />
                ) : null}
                {/* "Задачи" is a teacher's own library of work now, not a leaflet. A
            learner has no library — the tasks they were given live in their
            class — so they still get the informational page. */}
                {view.kind === 'challenges' && canAuthor ? (
                  <AssignmentLibraryPage
                    canTeach={canManageClasses}
                    onRegisterLeaveGuard={registerLearningLeaveGuard}
                  />
                ) : null}
                {isPublicProjectView(view) ? (
                  <PublicProjectsSurface
                    view={view}
                    onNavigate={setView}
                    authenticated={true}
                    {...(!isSeatLearner
                      ? { onMyProjects: () => setView({ kind: 'my-projects' }) }
                      : {})}
                  />
                ) : null}
                {view.kind === 'knowledge' || view.kind === 'knowledge-course' ? (
                  <KnowledgePage
                    {...(view.kind === 'knowledge-course' ? { courseId: view.courseId } : {})}
                    onOpen={(courseId) => setView({ kind: 'knowledge-course', courseId })}
                    onBack={() => setView({ kind: 'knowledge' })}
                  />
                ) : null}
                {/* Коллекции перестали быть заглушкой: это подборки работ из галереи,
            отложенных себе. Ни Задания, ни Проекты они не дублируют — там
            формулировки и своё, а здесь ссылки на чужое. */}
                {view.kind === 'collections' ? (
                  <CollectionsPage
                    onOpenWork={(projectId) => setView({ kind: 'gallery-work', projectId })}
                  />
                ) : null}
                {view.kind === 'ai' ? <AiChatWorkspace accountId={accountIdentity} /> : null}
                {view.kind === 'learning' ? (
                  <LearningPage
                    seat={session.kind === 'student' ? session.session : null}
                    actor={progressActor}
                    onOpenProject={(projectId, moduleKey) =>
                      setView({
                        kind: 'editor',
                        projectId,
                        moduleKey,
                        returnTo: { kind: 'learning' },
                      })
                    }
                  />
                ) : null}
                {(view.kind === 'challenges' && !canAuthor) || view.kind === 'help' ? (
                  <CreatorResourcePage
                    section={view.kind === 'challenges' ? 'challenges' : view.kind}
                    onNavigate={navigate}
                  />
                ) : null}
                {/* A learner has one class and no register: the door marked Classes
            opens onto the work set for them. */}
                {view.kind === 'classrooms' && session.kind === 'student' ? (
                  <SeatClassPage
                    seat={session.session}
                    onOpenProject={(projectId, moduleKey) =>
                      setView({
                        kind: 'editor',
                        projectId,
                        moduleKey,
                        returnTo: { kind: 'my-projects' },
                      })
                    }
                  />
                ) : null}
                {/* Учатся не только дети. Преподаватель проходит курс коллеги, студент
            берёт факультатив, взрослый учится ради себя — и всем им незачем
            второй вход по выданному логину и вторая полка работ. */}
                {view.kind === 'attending' ||
                (view.kind === 'classrooms' && !canManageClasses && !isSeatLearner) ? (
                  <AttendedClassesPage
                    onOpenProject={(projectId, moduleKey) =>
                      setView({
                        kind: 'editor',
                        projectId,
                        moduleKey,
                        returnTo: { kind: 'my-projects' },
                      })
                    }
                  />
                ) : null}
                {view.kind === 'classrooms' && canManageClasses ? (
                  <DashboardPage
                    showProjects={view.tab === 'projects'}
                    initialFilters={view.filters}
                    onProjectsTab={(open) =>
                      setView(
                        open ? { kind: 'classrooms', tab: 'projects' } : { kind: 'classrooms' },
                      )
                    }
                    onOpenStudentProject={(projectId, moduleKey, filters) =>
                      setView({
                        kind: 'editor',
                        projectId,
                        moduleKey,
                        returnTo: { kind: 'classrooms', tab: 'projects', filters },
                      })
                    }
                    onAttendClasses={() => setView({ kind: 'attending' })}
                    onOpenProjects={(classroomId, classroomTitle) =>
                      setView({ kind: 'classroom', classroomId, classroomTitle })
                    }
                  />
                ) : null}
                {(view.kind === 'classroom' || view.kind === 'classroom-projects') &&
                !canManageClasses ? (
                  <main id="main-content" className="portal-content" tabIndex={-1}>
                    <h1>Доступ к управлению классом закрыт</h1>
                    <p>Ваши занятия и работы находятся в «Моём обучении».</p>
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={() => setView({ kind: 'learning' })}
                    >
                      Моё обучение
                    </button>
                  </main>
                ) : null}
                {view.kind === 'classroom' && canManageClasses ? (
                  <ClassroomPage
                    classroomId={view.classroomId}
                    onBack={() => setView({ kind: 'classrooms' })}
                    onNavigateClassroom={(classroomId, classroomTitle) =>
                      setView({ kind: 'classroom', classroomId, classroomTitle })
                    }
                    onOpenProjects={(classroomTitle) =>
                      setView({
                        kind: 'classroom-projects',
                        classroomId: view.classroomId,
                        classroomTitle,
                      })
                    }
                    {...(view.seatId ? { openSeatId: view.seatId } : {})}
                    /* Leaving a learner's model returns to that learner, not to the
               teacher's own project list — which is where this used to land,
               and is nobody's idea of "back". */
                    onOpenProject={(projectId, moduleKey, seatId) =>
                      setView({
                        kind: 'editor',
                        projectId,
                        moduleKey,
                        returnTo: {
                          kind: 'classroom',
                          classroomId: view.classroomId,
                          classroomTitle: view.classroomTitle,
                          ...(seatId ? { seatId } : {}),
                        },
                      })
                    }
                  />
                ) : null}
                {view.kind === 'classroom-projects' && canManageClasses ? (
                  <ProjectsPage
                    classroomId={view.classroomId}
                    classroomTitle={view.classroomTitle}
                    onBack={() => setView({ kind: 'classrooms' })}
                    onOpenProject={(projectId, moduleKey) =>
                      setView({ kind: 'editor', projectId, moduleKey, returnTo: view })
                    }
                  />
                ) : null}
                {/* An invitation to start teaching belongs to a grown-up who might. A
            child signed in on a class seat is shown their work here, and asking
            them to "выберите роль «Педагог»" under it is noise at best. */}
                {!hasTeachingCapability &&
                !isSeatLearner &&
                (view.kind === 'classroom' || view.kind === 'classroom-projects') ? (
                  <main className="portal-content" id="main-content" tabIndex={-1}>
                    <section className="creator-access-message">
                      <p className="portal-eyebrow">Классы</p>
                      <h1>Хотите вести занятия?</h1>
                      <p>
                        Подключите преподавание в разделе «Возможности». Доступ к чужим классам это
                        не предоставляет.
                      </p>
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => {
                          setAccountPanel('capabilities');
                          setView({ kind: 'account' });
                        }}
                      >
                        Возможности
                      </button>
                    </section>
                  </main>
                ) : null}
                {view.kind === 'teacher-invite' ? (
                  <PageDeliveryBoundary
                    key={view.token}
                    label="Открываем приглашение"
                    backLabel="Вернуться к классам"
                    onBack={() => {
                      setPendingTeacherInvite(null);
                      setView({ kind: 'classrooms' });
                    }}
                    embedded
                  >
                    <TeacherInvitePage
                      token={view.token}
                      authenticated
                      onAccepted={(classroom) => {
                        setPendingTeacherInvite(null);
                        setView({
                          kind: 'classroom',
                          classroomId: classroom.id,
                          classroomTitle: classroom.title,
                        });
                      }}
                      onBack={() => {
                        setPendingTeacherInvite(null);
                        setView({ kind: 'classrooms' });
                      }}
                      onOpenProfile={() => {
                        setAccountPanel('profile');
                        setView({ kind: 'account' });
                      }}
                    />
                  </PageDeliveryBoundary>
                ) : null}
                {/* Settings, in the same shell for both. A seat owns fewer of them:
            its picture, and not the name its teacher keeps the register by. */}
                {view.kind === 'account' && !isSeatLearner ? (
                  <AccountPage
                    session={portalSession}
                    onSessionChanged={(updated) =>
                      setSession({ kind: 'authenticated', session: updated })
                    }
                    onOpenClasses={() => navigate('classes')}
                    initialPanel={accountPanel}
                  />
                ) : null}
                {view.kind === 'account' && session.kind === 'student' ? (
                  <SeatAccountPage seat={session.session} />
                ) : null}
              </Suspense>
            )}
          </div>
        </QuickProjectCreation>
      </SchoolTimeProvider>
    </PresentationProvider>
  );
  return <LessonActor.Provider value={actorIdentity}>{portal}</LessonActor.Provider>;
}
