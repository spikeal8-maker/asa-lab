export const pendingKey = 'asa.flow.pending.v1';
const ownerKey = 'asa.flow.owner.v1';
const retryKey = 'asa.flow.retry.v1';
const workshopIds = new Set(['code', 'track', 'assembly', 'games', 'ai', 'cad', 'electro']);

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export type Pending = {
  raw: string;
  draft: { id: string; title: string; values: unknown[] } | null;
  prompt: string;
};

export function readPending(store: Store): Pending | null {
  try {
    const raw = store.getItem(pendingKey);
    if (!raw || raw.length > 256_000) return null;
    const item = JSON.parse(raw);
    const draft = item?.draft;
    if (
      draft !== null &&
      (draft?.app !== 'asa.create.drafts.v2' ||
        !workshopIds.has(draft.id) ||
        typeof draft.title !== 'string' ||
        draft.title.length > 160 ||
        typeof draft.date !== 'string' ||
        !Array.isArray(draft.values))
    )
      return null;
    if (item.prompt !== undefined && (typeof item.prompt !== 'string' || item.prompt.length > 8000))
      return null;
    const prompt = item.prompt?.trim() || '';
    return draft || prompt ? { raw, draft, prompt } : null;
  } catch {
    return null;
  }
}

export function dismissPending(store: Store, item: Pending) {
  if (store.getItem(pendingKey) !== item.raw) return;
  store.removeItem(pendingKey);
  store.removeItem(retryKey);
  store.removeItem(ownerKey);
}

// Only a click on the signed-in confirmation panel arms a prompt. Neither a
// stored draft nor an arbitrary URL can trigger this path on their own.
let staged: { owner: string; item: Pending; until: number } | null = null;

export function clearGuestSession(storage?: Store) {
  staged = null;
  try {
    const store = storage ?? window.sessionStorage;
    for (const key of [pendingKey, ownerKey, retryKey, 'asa.flow.autosave.v3'])
      store.removeItem(key);
  } catch {
    // Storage may be disabled by the browser. Logout must still succeed.
  }
}

export function claimPending(store: Store, owner: string): Pending | null {
  if (!owner) return null;
  const previous = store.getItem(ownerKey);
  if (previous !== null && previous !== owner) {
    clearGuestSession(store);
    return null;
  }
  const item = readPending(store);
  if (item) store.setItem(ownerKey, owner);
  return item;
}

export function stagePrompt(owner: string, item: Pending) {
  staged = { owner, item, until: Date.now() + 120_000 };
}

export function takePrompt(store: Store, owner: string | null, seatId?: string): string {
  const transfer = staged;
  staged = null;
  if (
    !transfer ||
    seatId !== undefined ||
    owner !== transfer.owner ||
    Date.now() > transfer.until ||
    store.getItem(pendingKey) !== transfer.item.raw
  )
    return '';
  dismissPending(store, transfer.item);
  return transfer.item.prompt;
}

type Project = {
  id: string;
  moduleKey: string;
  status: string;
  scope: string;
  classroomId: string | null;
};
type Access<T> = { ok: true; data: T } | { ok: false; error: { message: string } };
type Draft = { projectId: string; revision: number; document: unknown };
type ProjectApi = {
  createProject(input: {
    scope: 'personal';
    module: 'robotics';
    title: string;
    idempotencyKey: string;
  }): Promise<Access<{ project: Project }>>;
  openProject(id: string): Promise<Access<{ project: Project; draft: Draft }>>;
  saveDraft(id: string, document: unknown, revision: number): Promise<Access<{ draft: Draft }>>;
};

function checkProject(project: Project) {
  if (
    project.scope !== 'personal' ||
    project.classroomId !== null ||
    project.moduleKey !== 'robotics' ||
    project.status !== 'active'
  ) {
    throw new Error('Для маршрута нужен личный проект робототехники.');
  }
}

// Creation and draft replacement are separate API operations. Pin the retry
// key before the first write, so even a lost response cannot duplicate a project.
export async function transferTrack(input: {
  store: Store;
  item: Pending;
  owner: string;
  api: ProjectApi;
  newId: () => string;
  assertActive: () => void;
  document: unknown;
  classify: (document: unknown) => 'empty' | 'saved' | 'changed';
}): Promise<string> {
  const { store, item, owner, api, document, classify, assertActive } = input;
  function current() {
    assertActive();
    if (store.getItem(pendingKey) !== item.raw)
      throw new Error('Черновик изменился. Обновите страницу.');
  }
  current();
  let old;
  try {
    old = JSON.parse(store.getItem(retryKey) || 'null');
  } catch {
    throw new Error('Не удалось восстановить перенос. Откройте исходный маршрут.');
  }
  const retry =
    old?.owner === owner && old.raw === item.raw && typeof old.key === 'string' && old.key
      ? old
      : null;
  const idempotencyKey = retry?.key ?? input.newId();
  const ticket = retry || { owner, raw: item.raw, key: idempotencyKey };
  store.setItem(retryKey, JSON.stringify(ticket));

  const created = await api.createProject({
    scope: 'personal',
    module: 'robotics',
    title: 'Маршрут TT',
    idempotencyKey,
  });
  if (!created.ok) throw new Error(created.error.message);
  current();
  checkProject(created.data.project);
  const id = created.data.project.id;
  const opened = await api.openProject(id);
  if (!opened.ok) throw new Error(opened.error.message);
  current();
  checkProject(opened.data.project);
  const { project, draft } = opened.data;
  if (project.id !== id || draft.projectId !== id || !Number.isSafeInteger(draft.revision))
    throw new Error('Не удалось проверить версию проекта.');
  const state = classify(draft.document);
  if (state === 'changed') throw new Error('Проект уже изменён. Ваши правки сохранены.');
  if (state === 'empty') {
    if (
      ticket.projectId !== undefined &&
      (ticket.projectId !== id || ticket.baseRevision !== draft.revision)
    )
      throw new Error('Версия проекта изменилась. Откройте исходный маршрут.');
    store.setItem(
      retryKey,
      JSON.stringify({
        ...ticket,
        projectId: id,
        baseRevision: draft.revision,
      }),
    );
    const saved = await api.saveDraft(id, document, draft.revision);
    if (!saved.ok) throw new Error(saved.error.message);
    current();
    if (saved.data.draft.projectId !== id || classify(saved.data.draft.document) !== 'saved')
      throw new Error('Не удалось подтвердить запись маршрута. Повторите перенос.');
  }
  dismissPending(store, item);
  return id;
}
