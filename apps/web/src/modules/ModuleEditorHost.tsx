import type { CheckersStart } from '../checkers/use-checkers-project';
import { lazy, Suspense, useEffect, useRef, useState, type ComponentType } from 'react';
import { api, type PublicUser } from '../api';
import { loadChessEditor } from '../chess/load-chess-editor';
import { chessRouteFromHash, chessRouteToHash } from '../chess/chess-navigation';
import { loadCheckersEditor } from '../checkers/load-checkers-editor';
import {
  creatorViewToHref,
  threeDEditorHash,
  type CreatorPortalReturnView,
} from '../creator-portal/navigation';
import { loadSchematicEditor } from '../electronics/load-schematic-editor';
import { EditorErrorBoundary } from './EditorErrorBoundary';
import { loadEditorChunk } from './lazy-editor';
import { AssignmentBrief } from '../components/AssignmentBrief';
import { ProjectSaveEvidence } from './project-save-evidence';
import { AppBootShell } from '../components/AppBootShell';
import { beginDiagnosticContext } from '../client-diagnostics';
import { isGameModule } from '../games/game-catalog';
import { gameAccessApi, gameAccessMessage } from '../games/game-access-api';
import { BlocksEditor } from '../blocks/BlocksEditor';
import { analyticsSessionTransport } from '../analytics-runtime';
import { actorKey, isTelemetryModule, type TelemetryActor } from '../telemetry-contract';
import { trackInputActivity } from '../activity-lifecycle';
import { trackEditorActivity } from './editor-activity';
import { useEditorAvatar } from '../components/editor-chrome/EditorAvatar';

interface ModuleEditorProps {
  initialCheckers?: CheckersStart | undefined;
  onClassicChange?: (enabled: boolean) => void;
  returnTo?: CreatorPortalReturnView;
  projectId: string;
  onBack: () => void;
  user: PublicUser;
  readonly seatLearner?: boolean;
  readonly telemetryActor?: TelemetryActor | null;
}

interface ModuleEditorHostProps extends ModuleEditorProps {
  /** Work is only ever set for a class seat, so nobody else asks for it. */
  readonly seatLearner?: boolean;
  onModuleResolved?: (projectId: string, moduleKey: string) => void;
  /** Known for every newly generated editor URL. Historical URLs omit it and
   * are resolved once through Project Core for backwards compatibility. */
  moduleKey?: string;
  returnTo: CreatorPortalReturnView;
}

function BlocksEditorAdapter(props: ModuleEditorProps): JSX.Element {
  const avatar = useEditorAvatar(props.user);
  return (
    <BlocksEditor
      projectId={props.projectId}
      recoveryPrincipalKey={props.user.id}
      telemetryActor={props.telemetryActor ?? null}
      onBack={props.onBack}
      onHomeClick={() => {
        window.location.hash = '/home';
      }}
      accountLabel={props.user.displayName}
      accountInitials={avatar.text}
      avatarUrl={avatar.src}
      onAccountClick={() => {
        window.location.hash = '/account';
      }}
    />
  );
}

const EDITORS: Readonly<Record<string, ComponentType<ModuleEditorProps>>> = {
  blocks: BlocksEditorAdapter,
  electronics: lazy(loadSchematicEditor),
  robotics: lazy(() =>
    loadEditorChunk({
      reloadMarker: 'asa-robotics:lazy-reload',
      exhaustedMessage: 'Не удалось загрузить обновлённый редактор робототехники.',
      unavailableMessage: 'Не удалось безопасно перезапустить загрузку редактора робототехники.',
      load: async () => {
        const [{ RoboticsEditor }, { loadProductionLibrary }] = await Promise.all([
          import('../robotics/RoboticsEditor'),
          import('../electronics/production-manifest-adapter'),
        ]);
        await loadProductionLibrary();
        return { default: RoboticsEditor };
      },
    }),
  ),
  chess: lazy(loadChessEditor),
  checkers: lazy(loadCheckersEditor),
  'three-d': lazy(() => import('./LegacyModel')),
};

type HostState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | {
      kind: 'ready';
      moduleKey: string;
      projectTitle: string | null;
      initialCheckers?: CheckersStart | undefined;
    };

function canonicalEditorHash(
  moduleKey: string,
  projectId: string,
  returnTo: CreatorPortalReturnView,
): string | null {
  if (moduleKey === 'three-d') return threeDEditorHash(projectId, returnTo);
  if (moduleKey === 'chess') {
    return chessRouteToHash(projectId, chessRouteFromHash(window.location.hash, projectId));
  }
  return null;
}

/** Shared editor host. Project Core selects a module by manifest key; the host
 * mounts the registered subject editor without putting subject branches in App. */
export function ModuleEditorHost(props: ModuleEditorHostProps): JSX.Element {
  // A receipt belongs to one project and identity. Changing either unmounts the
  // previous editor synchronously, before the next asynchronous check starts.
  const contextKey = JSON.stringify([
    props.projectId,
    props.moduleKey ?? null,
    props.user.id,
    props.seatLearner ?? false,
    actorKey(props.telemetryActor ?? null),
  ]);
  return <ModuleEditorHostContent key={contextKey} {...props} />;
}

function ModuleEditorHostContent(props: ModuleEditorHostProps): JSX.Element {
  const recordedOpen = useRef<string | null>(null);
  // A legacy URL can resolve to a read-only source or to an ASA-CAD document.
  // Neither path starts a classic editor session.
  const [classicOpen, setClassicOpen] = useState(false);
  const [editorReady, setEditorReady] = useState(false);
  const returnToRef = useRef(props.returnTo);
  returnToRef.current = props.returnTo;
  // A nested Chess URL reconstructs this navigation object without changing
  // the admitted project or identity. Other destinations retain their behavior.
  const returnToDependency =
    isGameModule(props.moduleKey) && props.returnTo.kind === 'games' ? 'games' : props.returnTo;
  const [state, setState] = useState<HostState>(() =>
    props.moduleKey && !isGameModule(props.moduleKey)
      ? { kind: 'ready', moduleKey: props.moduleKey, projectTitle: null }
      : { kind: 'loading' },
  );

  useEffect(() => {
    let active = true;
    if (props.moduleKey && !isGameModule(props.moduleKey)) {
      const canonicalHash = canonicalEditorHash(
        props.moduleKey,
        props.projectId,
        returnToRef.current,
      );
      if (canonicalHash && props.moduleKey === 'three-d') {
        const { pathname, search, hash } = window.location;
        if (pathname + search + hash !== '/' + canonicalHash)
          window.history.replaceState(window.history.state, '', '/' + canonicalHash);
      } else if (canonicalHash && window.location.hash !== canonicalHash) {
        window.history.replaceState(null, '', canonicalHash);
      }
      setState({ kind: 'ready', moduleKey: props.moduleKey, projectTitle: null });
      return () => {
        active = false;
      };
    }
    setState({ kind: 'loading' });
    const open = async (): Promise<void> => {
      if (isGameModule(props.moduleKey)) {
        const admission = await gameAccessApi.read(props.moduleKey);
        if (!active) return;
        if (!admission.ok || !admission.data.granted) {
          setState({
            kind: 'error',
            message: admission.ok ? gameAccessMessage(admission.data) : admission.error.message,
          });
          return;
        }
      }
      // Project Core independently rechecks current admission and its original
      // Project ACL. A catalogue receipt alone never mounts a game surface.
      const result = await api.openProject(props.projectId);
      if (!active) return;
      if (!result.ok) {
        setState({ kind: 'error', message: result.error.message || 'Не удалось открыть проект.' });
        return;
      }
      const moduleKey = result.data.project.moduleKey;
      props.onModuleResolved?.(props.projectId, moduleKey);
      const canonicalHash = canonicalEditorHash(moduleKey, props.projectId, returnToRef.current);
      if (canonicalHash && window.location.hash !== canonicalHash) {
        window.history.replaceState(null, '', canonicalHash);
      }
      setState({
        kind: 'ready',
        moduleKey,
        projectTitle: result.data.project.title,
        // The ACL-checked response belongs only to this keyed editor and identity.
        initialCheckers:
          moduleKey === 'checkers' && result.data.project.scope === 'personal'
            ? (result as CheckersStart)
            : undefined,
      });
    };
    void open().catch(() => {
      if (active)
        setState({
          kind: 'error',
          message: 'Не удалось проверить доступ к проекту. Повторите вход.',
        });
    });
    return () => {
      active = false;
    };
  }, [props.moduleKey, props.onModuleResolved, props.projectId, returnToDependency]);

  useEffect(() => {
    if (state.kind !== 'ready') return undefined;
    if (state.moduleKey === 'cad') {
      // A historical project-only hash can resolve to a hosted document.
      // Replace the alias so Back does not reopen the redirect.
      window.location.replace(
        creatorViewToHref({
          kind: 'editor',
          projectId: props.projectId,
          moduleKey: 'cad',
          returnTo: returnToRef.current,
        }),
      );
      return undefined;
    }
    if (
      state.moduleKey === 'electronics' ||
      (state.moduleKey === 'three-d' && classicOpen) ||
      state.moduleKey === 'robotics'
    )
      return beginDiagnosticContext(state.moduleKey);
    return undefined;
  }, [state.kind, state.kind === 'ready' ? state.moduleKey : null, props.projectId, classicOpen]);

  useEffect(() => {
    if (state.kind !== 'ready') return;
    const previousTitle = document.title;
    const moduleTitle =
      state.moduleKey === 'three-d'
        ? 'ASA 3D'
        : state.moduleKey === 'chess'
          ? 'ASA Chess'
          : 'ASA Lab';
    if (state.projectTitle) document.title = `${state.projectTitle} · ${moduleTitle}`;
    return () => {
      document.title = previousTitle;
    };
  }, [state]);

  useEffect(() => {
    if (
      state.kind !== 'ready' ||
      state.moduleKey === 'blocks' ||
      (state.moduleKey === 'three-d' && !classicOpen) ||
      !isTelemetryModule(state.moduleKey) ||
      !Object.hasOwn(EDITORS, state.moduleKey)
    )
      return;
    // A recognized URL can still lead to an unavailable document, a spinner
    // or a read-only legacy preview. Only mounted editors signal readiness.
    if (!isGameModule(state.moduleKey)) {
      if (!editorReady) return;
      return trackEditorActivity(
        props.projectId,
        analyticsSessionTransport(props.telemetryActor ?? null, state.moduleKey),
      );
    }
    const key = `${props.projectId}:${state.moduleKey}:${actorKey(props.telemetryActor ?? null)}`;
    if (recordedOpen.current === key) return;
    recordedOpen.current = key;
    const moduleKey = state.moduleKey;
    const activity = trackInputActivity(
      props.projectId,
      analyticsSessionTransport(props.telemetryActor ?? null, moduleKey),
      90_000,
    );
    activity.setReady(true);
    // A cancellable first observation avoids StrictMode's development probe.
    const startTimer = window.setTimeout(() => activity.input(), 0);
    // BFCache preserves this effect; its old callback is not fresh input on return.
    const cancelStart = (): void => window.clearTimeout(startTimer);
    window.addEventListener('pagehide', cancelStart);
    const interaction = (): void => activity.input();
    window.addEventListener('pointerdown', interaction, { passive: true });
    window.addEventListener('keydown', interaction, { passive: true });
    return () => {
      if (recordedOpen.current === key) recordedOpen.current = null;
      cancelStart();
      window.removeEventListener('pagehide', cancelStart);
      window.removeEventListener('pointerdown', interaction);
      window.removeEventListener('keydown', interaction);
      activity.dispose();
    };
  }, [props.projectId, state, props.telemetryActor, classicOpen, editorReady]);

  const game = isGameModule(props.moduleKey) || props.returnTo.kind === 'games';
  const backLabel = game ? 'К играм' : 'К проектам';
  if (state.kind === 'loading' || (state.kind === 'ready' && state.moduleKey === 'cad')) {
    return <AppBootShell label={game ? 'Открываем игру' : 'Открываем проект'} />;
  }
  if (state.kind === 'error') {
    return (
      <main className="page-center">
        <section className="login-card" role="alert">
          <h1>{game ? 'Игра не открыта' : 'Проект не открыт'}</h1>
          <p>{state.message}</p>
          <button type="button" className="btn-secondary" onClick={props.onBack}>
            {backLabel}
          </button>
        </section>
      </main>
    );
  }

  const Editor = EDITORS[state.moduleKey];
  if (!Editor) {
    return (
      <main className="page-center">
        <section className="login-card" role="alert">
          <h1>Среда пока недоступна</h1>
          <p>
            Проект использует модуль «{state.moduleKey}», для которого в этой версии ASA Lab нет
            подключённого редактора.
          </p>
          <button type="button" className="btn-secondary" onClick={props.onBack}>
            {backLabel}
          </button>
        </section>
      </main>
    );
  }

  return (
    <EditorErrorBoundary onBack={props.onBack} backLabel={backLabel}>
      <ProjectSaveEvidence
        key={props.projectId}
        projectId={props.projectId}
        onReadyChange={setEditorReady}
      >
        {/* What to make, while you are making it. Renders nothing for anyone
          whose project is not work a teacher set. */}
        <AssignmentBrief projectId={props.projectId} />
        <Suspense fallback={<AppBootShell label="Открываем рабочую среду" />}>
          <Editor
            initialCheckers={state.initialCheckers}
            {...(state.moduleKey === 'three-d'
              ? { returnTo: props.returnTo, onClassicChange: setClassicOpen }
              : {})}
            projectId={props.projectId}
            onBack={props.onBack}
            user={props.user}
            seatLearner={props.seatLearner ?? false}
            telemetryActor={props.telemetryActor ?? null}
          />
        </Suspense>
      </ProjectSaveEvidence>
    </EditorErrorBoundary>
  );
}
