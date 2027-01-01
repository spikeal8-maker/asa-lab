import type { Project } from '../api';
import { isGameModule, projectEntries } from '../games/game-catalog';
import type { CadEditor } from './cad-launch';

// Return within a teacher session. Never put pupil names or searches in shareable URLs.
export interface ClassProjectFilters {
  scope: string;
  module: string;
  assignment: string;
  sort: string;
  search: string;
  archive: boolean;
  offset: number;
}

export type CreatorPortalSection =
  | 'home'
  | 'projects'
  | 'games'
  | 'ai'
  | 'learning'
  | 'knowledge'
  | 'collections'
  | 'gallery'
  | 'challenges'
  | 'classes'
  | 'help'
  | 'account';

export type ProjectListView = {
  kind: 'my-projects';
  workKind?: 'personal' | 'learning';
  publications?: true;
  collection?: 'active' | 'completed' | 'learning_archive';
  module?: string;
  search?: string;
  sort?: 'recent' | 'oldest' | 'title';
  status?: 'active' | 'archived' | 'trashed';
  cursor?: string;
};

export type PublicProjectListView = {
  kind: 'public-projects';
  search?: string;
  module?: string;
  sort?: 'newest' | 'oldest' | 'likes' | 'copies';
};

export type PublicProjectView =
  | PublicProjectListView
  | { kind: 'public-project'; publicationId: string }
  | { kind: 'gallery-work'; projectId: string };

function publicProjectListView(query: string | undefined): PublicProjectListView {
  const params = new URLSearchParams(query);
  const search = params.get('q')?.trim().slice(0, 120);
  const module = params.get('module');
  const sort = params.get('sort');
  return {
    kind: 'public-projects',
    ...(search ? { search } : {}),
    ...(module && /^[a-z][a-z0-9-]{0,63}$/.test(module) ? { module } : {}),
    ...(sort === 'oldest' || sort === 'likes' || sort === 'copies' ? { sort } : {}),
  };
}

function projectListQuery(view: ProjectListView): string {
  if (view.publications) return 'kind=publications';
  const query = new URLSearchParams();
  if (view.workKind) query.set('kind', view.workKind);
  if (view.collection && view.collection !== 'active') query.set('collection', view.collection);
  if (view.module) query.set('filter', view.module);
  if (view.search) query.set('search', view.search);
  if (view.sort && view.sort !== 'recent') query.set('sort', view.sort);
  if (view.status && view.status !== 'active') query.set('status', view.status);
  if (view.cursor) query.set('cursor', view.cursor);
  return query.toString();
}

function projectListView(query: string | undefined): ProjectListView {
  const params = new URLSearchParams(query);
  const module = params.get('filter');
  const workKind = params.get('kind');
  if (workKind === 'publications') return { kind: 'my-projects', publications: true };
  const collection = params.get('collection');
  const search = params.get('search')?.slice(0, 255);
  const sort = params.get('sort');
  const status = params.get('status');
  const cursor = params.get('cursor');
  return {
    kind: 'my-projects',
    ...(workKind === 'personal' || workKind === 'learning' ? { workKind } : {}),
    ...(workKind === 'learning' && (collection === 'completed' || collection === 'learning_archive')
      ? { collection }
      : {}),
    ...(module && /^[a-z][a-z0-9-]{0,63}$/.test(module) ? { module } : {}),
    ...(search ? { search } : {}),
    ...(sort === 'oldest' || sort === 'title' ? { sort } : {}),
    ...(workKind !== 'learning' && (status === 'archived' || status === 'trashed')
      ? { status }
      : {}),
    ...(cursor && cursor.length <= 2048 ? { cursor } : {}),
  };
}

export type CreatorPortalView =
  | { kind: 'home' }
  | ProjectListView
  | { kind: 'games' }
  | { kind: 'ai' }
  | { kind: 'learning' }
  | { kind: 'knowledge' }
  | { kind: 'knowledge-course'; courseId: string }
  | { kind: 'collections' }
  | { kind: 'attending' }
  | PublicProjectView
  | { kind: 'challenges' }
  | { kind: 'classrooms'; tab?: 'projects'; filters?: ClassProjectFilters }
  /** `seatId` opens the class already showing one learner, which is where a
   *  teacher came from when they went into that learner's work. */
  | { kind: 'classroom'; classroomId: string; classroomTitle: string; seatId?: string }
  | { kind: 'teacher-invite'; token: string }
  | { kind: 'help' }
  | { kind: 'account' }
  | { kind: 'classroom-projects'; classroomId: string; classroomTitle: string }
  | {
      kind: 'editor';
      projectId: string;
      moduleKey?: string;
      cadEditor?: CadEditor;
      returnTo:
        | { kind: 'home' }
        | ProjectListView
        | { kind: 'games' }
        | { kind: 'learning' }
        | { kind: 'classrooms'; tab: 'projects'; filters?: ClassProjectFilters }
        | { kind: 'classroom'; classroomId: string; classroomTitle: string; seatId?: string }
        | { kind: 'classroom-projects'; classroomId: string; classroomTitle: string };
    };

export type CreatorPortalReturnView = Extract<CreatorPortalView, { kind: 'editor' }>['returnTo'];

const classroomUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Only identifiers cross the CAD page boundary. Lab resolves the learner in the teacher's class. */
function cadReturnPath(view: CreatorPortalReturnView): string {
  if (view.kind === 'home') return '/home';
  if (view.kind === 'classrooms') return '/classrooms?tab=projects';
  if (view.kind !== 'classroom' && view.kind !== 'classroom-projects') return '/projects';
  if (!classroomUuid.test(view.classroomId)) return '/projects';
  const path = `/classrooms/${view.classroomId}`;
  if (view.kind === 'classroom-projects') return `${path}/projects`;
  return view.seatId && classroomUuid.test(view.seatId) ? `${path}?seat=${view.seatId}` : path;
}

export interface PortalNavigationItem {
  readonly section: CreatorPortalSection;
  readonly label: string;
}

export type CreatorHomeState = 'loading' | 'error' | 'empty' | 'ready';

const PORTAL_ROUTES: ReadonlyArray<{
  readonly path: string;
  readonly view: Exclude<
    CreatorPortalView,
    | { kind: 'editor' }
    | { kind: 'classroom' }
    | { kind: 'classroom-projects' }
    | { kind: 'teacher-invite' }
  >;
}> = [
  { path: '/home', view: { kind: 'home' } },
  { path: '/projects', view: { kind: 'my-projects' } },
  { path: '/games', view: { kind: 'games' } },
  { path: '/ai', view: { kind: 'ai' } },
  { path: '/learning', view: { kind: 'learning' } },
  { path: '/knowledge', view: { kind: 'knowledge' } },
  { path: '/collections', view: { kind: 'collections' } },
  { path: '/explore', view: { kind: 'public-projects' } },
  { path: '/attending', view: { kind: 'attending' } },
  { path: '/challenges', view: { kind: 'challenges' } },
  { path: '/classrooms', view: { kind: 'classrooms' } },
  { path: '/help', view: { kind: 'help' } },
  { path: '/account', view: { kind: 'account' } },
];

function decodeRouteParameter(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

export function portalNavigation(
  canTeach: boolean,
  options: {
    readonly classes?: boolean;
    readonly contentAuthoring?: boolean;
    readonly seat?: boolean;
  } = {},
): readonly PortalNavigationItem[] {
  // A missing server projection must not invent staff access. The legacy
  // canTeach argument is kept for callers, not used as an authority.
  void canTeach;
  if (options.seat)
    return [
      { section: 'home', label: 'Главная' },
      { section: 'learning', label: 'Моё обучение' },
      { section: 'projects', label: 'Мои проекты' },
      { section: 'games', label: 'Игры' },
      // Discoverability is not an access grant: App keeps the locked seat view.
      { section: 'ai', label: 'ИИ' },
      { section: 'help', label: 'Помощь' },
      { section: 'account', label: 'Настройки учебного профиля' },
    ];
  const classes = options.classes === true;
  return [
    { section: 'home', label: 'Главная' },
    ...(classes ? ([{ section: 'classes', label: 'Классы' }] as const) : []),
    { section: 'projects', label: 'Мои проекты' },
    { section: 'games', label: 'Игры' },
    { section: 'ai', label: 'ИИ' },
    { section: 'collections', label: 'Сохранённое' },
    // Learning is the place where a person studies. Course authoring lives in
    // the teacher-only destination below, so the two labels describe different
    // actions instead of competing for the same meaning.
    { section: 'learning', label: 'Моё обучение' },
    ...(options.contentAuthoring
      ? ([{ section: 'challenges', label: 'Курсы и задания' }] as const)
      : []),
    { section: 'help', label: 'Справка' },
    { section: 'account', label: 'Настройки' },
  ];
}

export function canUseClasses(
  navigation: { readonly classes: boolean },
  _activeWorkspaceKind: string,
): boolean {
  void _activeWorkspaceKind;
  return navigation.classes;
}

export function sectionForView(view: CreatorPortalView, canTeach: boolean): CreatorPortalSection {
  void canTeach;
  if (view.kind === 'account') return 'account';
  if (view.kind === 'ai') return 'ai';
  if (view.kind === 'home') return 'home';
  if (view.kind === 'games' || (view.kind === 'editor' && isGameModule(view.moduleKey)))
    return 'games';
  if (view.kind === 'learning') return 'learning';
  if (view.kind === 'knowledge' || view.kind === 'knowledge-course') return 'knowledge';
  if (view.kind === 'collections') return 'collections';
  if (isPublicProjectView(view)) return 'gallery';
  if (view.kind === 'attending') return 'learning';
  if (view.kind === 'challenges') return 'challenges';
  if (view.kind === 'help') return 'help';
  if (
    view.kind === 'classrooms' ||
    view.kind === 'classroom' ||
    view.kind === 'classroom-projects' ||
    view.kind === 'teacher-invite'
  ) {
    return 'classes';
  }
  return 'projects';
}

export function creatorViewToHash(view: CreatorPortalView): string {
  if (view.kind === 'public-projects') {
    const query = new URLSearchParams();
    if (view.search) query.set('q', view.search);
    if (view.module) query.set('module', view.module);
    if (view.sort && view.sort !== 'newest') query.set('sort', view.sort);
    return `#/explore${query.size ? `?${query}` : ''}`;
  }
  if (view.kind === 'public-project') {
    return `#/public-projects/${encodeURIComponent(view.publicationId)}`;
  }
  if (view.kind === 'my-projects') {
    const query = projectListQuery(view);
    return `#/projects${query ? `?${query}` : ''}`;
  }
  if (view.kind === 'classrooms' && view.tab === 'projects') return '#/classrooms?tab=projects';
  const simpleRoute = PORTAL_ROUTES.find((route) => route.view.kind === view.kind);
  if (simpleRoute) return `#${simpleRoute.path}`;
  if (view.kind === 'classroom') {
    const seat = view.seatId && classroomUuid.test(view.seatId) ? `&seat=${view.seatId}` : '';
    return `#/classrooms/${view.classroomId}?title=${encodeURIComponent(view.classroomTitle)}${seat}`;
  }
  if (view.kind === 'classroom-projects') {
    return `#/classrooms/${view.classroomId}/projects?title=${encodeURIComponent(view.classroomTitle)}`;
  }
  if (view.kind === 'teacher-invite') {
    return `#/teacher-invite/${encodeURIComponent(view.token)}`;
  }
  if (view.kind === 'gallery-work') {
    return `#/gallery/${encodeURIComponent(view.projectId)}`;
  }
  if (view.kind === 'knowledge-course') return `#/knowledge/${encodeURIComponent(view.courseId)}`;
  if (view.kind !== 'editor') return '#/home';
  if (view.returnTo.kind === 'games' && isGameModule(view.moduleKey)) {
    return `#/games/${view.moduleKey}/${encodeURIComponent(view.projectId)}`;
  }
  if (view.returnTo.kind === 'classroom-projects') {
    const query = new URLSearchParams({ title: view.returnTo.classroomTitle });
    if (view.moduleKey) query.set('module', view.moduleKey);
    return `#/classrooms/${view.returnTo.classroomId}/projects/${view.projectId}?${query.toString()}`;
  }
  const returnPath =
    view.returnTo.kind === 'home'
      ? 'home'
      : view.returnTo.kind === 'learning'
        ? 'learning'
        : 'projects';
  const moduleQuery = view.moduleKey ? `?module=${encodeURIComponent(view.moduleKey)}` : '';
  if (view.returnTo.kind === 'classrooms') {
    return `#/projects/${view.projectId}${moduleQuery}${moduleQuery ? '&' : '?'}from=class-projects`;
  }
  const filterQuery =
    view.returnTo.kind === 'my-projects' && projectListQuery(view.returnTo)
      ? `${moduleQuery ? '&' : '?'}${projectListQuery(view.returnTo)}`
      : '';
  return `#/${returnPath}/${view.projectId}${moduleQuery}${filterQuery}`;
}

/**
 * Browser-native destination for a portal view, including modified clicks.
 */
export function creatorViewToHref(view: CreatorPortalView): string {
  if (view.kind === 'editor' && view.moduleKey === 'cad') {
    const query = new URLSearchParams({
      ...(view.cadEditor ? { editor: view.cadEditor } : {}),
      returnTo: cadReturnPath(view.returnTo),
    });
    return `/cad/projects/${encodeURIComponent(view.projectId)}?${query}`;
  }
  if (view.kind === 'editor' && view.moduleKey === 'electronics') {
    return `/projects/${encodeURIComponent(view.projectId)}/electronics/edit?returnTo=${encodeURIComponent(
      creatorViewToHash(view.returnTo),
    )}`;
  }
  return `/${creatorViewToHash(view)}`;
}

/** A 3D project is a standalone editor page. Like Tinkercad's editor URLs, the
 * document identity stays canonical while the dashboard return destination is
 * carried separately and survives a refresh. */
export function threeDEditorHash(projectId: string, returnTo: CreatorPortalReturnView): string {
  const returnHash = creatorViewToHash(returnTo);
  return `#/3d/${encodeURIComponent(projectId)}?returnTo=${encodeURIComponent(returnHash.slice(1))}`;
}

function threeDReturnView(query: string | undefined): CreatorPortalReturnView {
  const returnTo = new URLSearchParams(query ?? '').get('returnTo')?.replace(/^#/, '');
  if (returnTo === '/home') return { kind: 'home' };
  if (returnTo === '/projects') return { kind: 'my-projects' };
  if (returnTo?.startsWith('/projects?')) {
    return projectListView(returnTo.split('?')[1]);
  }
  if (returnTo === '/learning') return { kind: 'learning' };
  if (returnTo === '/classrooms?tab=projects') return { kind: 'classrooms', tab: 'projects' };
  const [path, nestedQuery] = (returnTo ?? '').split('?');
  const classroom = /^\/classrooms\/([^/]+)\/projects$/.exec(path ?? '');
  if (classroom) {
    const classroomId = decodeRouteParameter(classroom[1] as string);
    if (classroomId) {
      return {
        kind: 'classroom-projects',
        classroomId,
        classroomTitle: new URLSearchParams(nestedQuery ?? '').get('title') ?? 'Класс',
      };
    }
  }
  return { kind: 'my-projects' };
}

// Both the old module manifest and dashboard bookmarks are still in use.
// The project preview, not the spelling of the link, identifies a CAD copy.
function threeDRoute(path: string, query?: string): CreatorPortalView | null {
  const match =
    /^\/3d\/([^/]+)\/?$/.exec(path) ?? /^\/projects\/([^/]+)\/three-d(?:\/edit)?\/?$/.exec(path);
  if (!match) return null;
  const projectId = decodeRouteParameter(match[1] as string);
  if (!projectId || projectId === '.' || projectId === '..') return { kind: 'my-projects' };
  return { kind: 'editor', projectId, moduleKey: 'three-d', returnTo: threeDReturnView(query) };
}

function electronicsReturnView(search: string): CreatorPortalReturnView {
  const requested = new URLSearchParams(search).get('returnTo') ?? '#/projects';
  const parsed = creatorViewFromHash(requested.replace(/^\//, ''));
  if (parsed.kind === 'classrooms' && parsed.tab === 'projects')
    return { kind: 'classrooms', tab: 'projects' };
  if (
    parsed.kind === 'home' ||
    parsed.kind === 'my-projects' ||
    parsed.kind === 'learning' ||
    parsed.kind === 'classroom-projects'
  ) {
    return parsed;
  }
  return { kind: 'my-projects' };
}

export function creatorViewFromHash(hash: string): CreatorPortalView {
  const raw = hash.replace(/^#/, '');
  const [path, query] = raw.split('?');
  const title = new URLSearchParams(query ?? '').get('title') ?? 'Класс';
  const requestedModule = new URLSearchParams(query ?? '').get('module');
  const moduleKey =
    requestedModule && /^[a-z0-9-]+$/.test(requestedModule) ? requestedModule : undefined;
  if (path === '/classrooms' && new URLSearchParams(query).get('tab') === 'projects')
    return { kind: 'classrooms', tab: 'projects' };
  if (path === '/explore' || path === '/gallery') return publicProjectListView(query);
  const publication = /^\/public-projects\/([^/]+)$/.exec(path ?? '');
  if (publication) {
    const publicationId = decodeRouteParameter(publication[1] as string);
    return publicationId ? { kind: 'public-project', publicationId } : { kind: 'public-projects' };
  }
  const teacherInvite = /^\/teacher-invite\/([^/]+)$/.exec(path ?? '');
  const gameEditor = /^\/games\/(chess|checkers)\/([^/]+)$/.exec(path ?? '');
  if (gameEditor) {
    const projectId = decodeRouteParameter(gameEditor[2] as string);
    return projectId
      ? {
          kind: 'editor',
          projectId,
          moduleKey: gameEditor[1] as string,
          returnTo: { kind: 'games' },
        }
      : { kind: 'games' };
  }
  if (teacherInvite) {
    const token = decodeRouteParameter(teacherInvite[1] as string);
    return token ? { kind: 'teacher-invite', token } : { kind: 'home' };
  }
  // An old project ID is a legacy unavailable route, never a publication/editor ID.
  const galleryWork = /^\/gallery\/([^/]+)$/.exec(path ?? '');
  const knowledgeCourse = /^\/knowledge\/([^/]+)$/.exec(path ?? '');
  if (knowledgeCourse) {
    const courseId = decodeRouteParameter(knowledgeCourse[1] as string);
    return courseId ? { kind: 'knowledge-course', courseId } : { kind: 'knowledge' };
  }
  if (galleryWork) {
    const projectId = decodeRouteParameter(galleryWork[1] as string);
    return projectId ? { kind: 'gallery-work', projectId } : { kind: 'public-projects' };
  }
  const classEditor = /^\/classrooms\/([^/]+)\/projects\/([^/]+)$/.exec(path ?? '');
  if (classEditor) {
    return {
      kind: 'editor',
      projectId: classEditor[2] as string,
      ...(moduleKey ? { moduleKey } : {}),
      returnTo: {
        kind: 'classroom-projects',
        classroomId: classEditor[1] as string,
        classroomTitle: title,
      },
    };
  }
  const classProjects = /^\/classrooms\/([^/]+)\/projects$/.exec(path ?? '');
  if (classProjects) {
    return {
      kind: 'classroom-projects',
      classroomId: classProjects[1] as string,
      classroomTitle: title,
    };
  }
  const classWorkspace = /^\/classrooms\/([^/]+)$/.exec(path ?? '');
  if (classWorkspace) {
    const seatId = new URLSearchParams(query).get('seat');
    return {
      kind: 'classroom',
      classroomId: classWorkspace[1] as string,
      classroomTitle: title,
      ...(seatId && classroomUuid.test(seatId) ? { seatId } : {}),
    };
  }
  const threeD = threeDRoute(path ?? '', query);
  if (threeD) return threeD;
  const independentCheckersPage =
    /^\/checkers\/([^/]+)(?:\/(?:home|play|network|bots|bot-campaign|local|learning|review|class|teacher))?$/.exec(
      path ?? '',
    );
  if (independentCheckersPage) {
    const projectId = decodeRouteParameter(independentCheckersPage[1] as string);
    return projectId
      ? { kind: 'editor', projectId, moduleKey: 'checkers', returnTo: { kind: 'games' } }
      : { kind: 'games' };
  }
  const independentChessPage =
    /^\/chess\/([^/]+)(?:\/(?:home|play(?:\/(?:game|analysis|versions))?|online|network|puzzles|learning|local|bots|review))?$/.exec(
      path ?? '',
    );
  if (independentChessPage) {
    const projectId = decodeRouteParameter(independentChessPage[1] as string);
    if (!projectId) return { kind: 'my-projects' };
    return {
      kind: 'editor',
      projectId,
      moduleKey: 'chess',
      returnTo: { kind: 'games' },
    };
  }
  const personalEditor = /^\/(home|projects)\/([^/]+)$/.exec(path ?? '');
  if (personalEditor) {
    return {
      kind: 'editor',
      projectId: personalEditor[2] as string,
      ...(moduleKey ? { moduleKey } : {}),
      returnTo:
        personalEditor[1] === 'home'
          ? { kind: 'home' }
          : new URLSearchParams(query).get('from') === 'class-projects'
            ? { kind: 'classrooms', tab: 'projects' }
            : projectListView(query),
    };
  }
  if (path === '/projects') {
    return projectListView(query);
  }
  if (path?.startsWith('/account/')) return { kind: 'account' };
  return PORTAL_ROUTES.find((route) => route.path === path)?.view ?? { kind: 'home' };
}

/** Restore a subject editor from a real browser path or a historical hash. */
export function creatorViewFromLocation(location: {
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
}): CreatorPortalView {
  const threeD = threeDRoute(location.pathname, location.search);
  if (threeD) return threeD;
  const electronicsEditor = /^\/projects\/([^/]+)\/electronics\/edit\/?$/.exec(location.pathname);
  if (electronicsEditor) {
    const projectId = decodeRouteParameter(electronicsEditor[1] as string);
    if (!projectId) return { kind: 'my-projects' };
    return {
      kind: 'editor',
      projectId,
      moduleKey: 'electronics',
      returnTo: electronicsReturnView(location.search),
    };
  }
  return creatorViewFromHash(location.hash);
}

export function isPublicProjectView(view: CreatorPortalView): view is PublicProjectView {
  return (
    view.kind === 'public-projects' ||
    view.kind === 'public-project' ||
    view.kind === 'gallery-work'
  );
}

export function recentProjects(projects: readonly Project[], limit = 4): readonly Project[] {
  return projectEntries(projects)
    .sort((left, right) => {
      const timeDifference =
        new Date(right.updatedAt).getTime() - new Date(left.updatedAt).getTime();
      return timeDifference === 0 ? left.title.localeCompare(right.title, 'ru') : timeDifference;
    })
    .slice(0, limit);
}

export function creatorHomeState(
  projects: readonly Project[] | null,
  error: string | null,
): CreatorHomeState {
  if (error) return 'error';
  if (projects === null) return 'loading';
  if (projects.length === 0) return 'empty';
  return 'ready';
}
