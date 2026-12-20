import { call } from '../api-call';

export type AuthorItemKind = 'activity' | 'course';
export type AuthorAction = 'archive' | 'trash' | 'restore' | 'purge';

export interface AuthorItem {
  id: string;
  title: string;
  draftRevision: number;
}

export interface StoredAuthorItem extends AuthorItem {
  area: 'archive' | 'trash';
  changedAt: string;
}

const base = { activity: '/api/learning/activities', course: '/api/courses' };

export function listAuthorBins(kind: AuthorItemKind, signal: AbortSignal) {
  return call<{ items: StoredAuthorItem[] }>(`${base[kind]}/lifecycle/list`, { signal });
}

export function changeAuthorItem(kind: AuthorItemKind, item: AuthorItem, action: AuthorAction) {
  return call<{ id: string; action: AuthorAction }>(
    `${base[kind]}/${encodeURIComponent(item.id)}/lifecycle`,
    {
      method: 'POST',
      body: JSON.stringify({
        action,
        expectedRevision: item.draftRevision,
        ...(action === 'purge' ? { confirmPurgeId: item.id } : {}),
      }),
    },
  );
}
