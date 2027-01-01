import { call } from '../api-call';

export const kinds = { course: 'Курс', article: 'Статья', news: 'Новость' };
export const states = {
  draft: 'Черновик',
  published: 'Опубликовано',
  hidden: 'Скрыто',
  revision: 'На доработке',
  blocked: 'Заблокировано',
  removed: 'Удалено',
};
export type State = keyof typeof states;
export type Kind = keyof typeof kinds;
export interface Card {
  cover?: string | null;
  circuit?: boolean;
  orderDate?: string;
  id: string;
  kind: Kind;
  title: string;
  summary: string | null;
  authorName: string;
  date: string;
  featured: boolean;
}
export interface Entry extends Card {
  privateDraft?: boolean;
  revision: number;
  confirmed: boolean;
  isAuthor: boolean;
  state: State;
  withdrawn: boolean;
  reports: number;
  authorId: string;
}
export interface Post extends Card {
  body: string;
}
export interface Draft {
  cover?: string;
  kind: Kind;
  title: string;
  summary: string;
  body: string;
}
export const actions = {
  confirm: 'Одобрить',
  withdraw: 'Снять в черновики',
  publish: 'Опубликовать',
  hide: 'Скрыть',
  return: 'Вернуть на доработку',
  block: 'Заблокировать',
  unblock: 'Снять блокировку',
  remove: 'Удалить публикацию',
  restore: 'Восстановить в скрытых',
  feature: 'Рекомендовать',
  unfeature: 'Убрать из рекомендаций',
  dismiss: 'Отклонить жалобы',
};
export type Action = keyof typeof actions;
export const decisions = {
  confirm: 'Одобрено редакцией',
  withdraw: 'Снято в черновики',
  describe: 'Изменено описание курса',
  create: 'Сохранён черновик',
  edit: 'Текст обновлён',
  publish: 'Опубликовано',
  hide: 'Скрыто',
  return: 'Возвращено на доработку',
  block: 'Публикация заблокирована',
  unblock: 'Блокировка снята',
  remove: 'Публикация удалена',
  restore: 'Восстановлено в скрытых',
  feature: 'Редакция рекомендует',
  unfeature: 'Снято с рекомендаций',
  dismiss: 'Жалобы отклонены',
};
export interface Notice {
  id: string;
  kind: Kind;
  title: string;
  state: State;
  action: keyof typeof decisions;
  reason: string;
  date: string;
}
export interface Detail {
  cover?: string | null;
  body: string | null;
  revision: number;
  history: (Notice & { actor: string; revision: number })[];
  reports: { reason: string; date: string; revision: number }[];
}
export function available(entry: Entry, mine = false) {
  const result: Action[] = [];
  const { state, withdrawn } = entry;
  if (mine) {
    if (state === 'published') result.push('withdraw');
    if (state === 'draft' && !withdrawn) result.push('publish');
    return result;
  }
  if (entry.reports) result.push('dismiss');
  if (state === 'removed') return [...result, 'restore'] as Action[];
  if (state === 'blocked') result.push('unblock');
  else {
    if (state === 'published') {
      if (!withdrawn && !entry.confirmed) result.push('confirm');
      if (entry.isAuthor) result.push('withdraw');
      if (!withdrawn) result.push(entry.featured ? 'unfeature' : 'feature');
      result.push('hide');
    } else if (!withdrawn && (state === 'hidden' || (state === 'draft' && entry.isAuthor)))
      result.push('publish');
    if (state !== 'revision') result.push('return');
    result.push('block');
  }
  result.push('remove');
  return result;
}
export function dateLabel(date: string) {
  return new Date(date).toLocaleDateString('ru-RU', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}
export function desk<T>(
  mode: 'mine' | 'own' | 'feed' | 'messages' | 'item' | 'desk' | 'status' | 'detail' | 'settings',
  params: Record<string, string> = {},
) {
  return call<T>('/api/knowledge-desk/' + mode + '?' + new URLSearchParams(params));
}
export interface Access {
  canWrite: boolean;
  canNews: boolean;
  admin: boolean;
  rating: number;
  articleThreshold: number;
  canPublishArticle: boolean;
  viewerName?: string | null;
  requireSummary?: boolean;
  requireCover?: boolean;
}
export function knowledgeMediaUrl(id: string) {
  return '/api/knowledge-desk/media/' + encodeURIComponent(id);
}
export async function uploadKnowledgeMedia(kind: 'image' | 'video' | 'html', file: File) {
  const result = await call<{ id: string }>(knowledgeMediaUrl(kind), {
    method: 'POST',
    headers: { 'Content-Type': 'application/vnd.asa.knowledge-media' },
    body: file,
  });
  if (!result.ok)
    throw new Error(result.status === 413 ? 'Файл слишком большой.' : result.error.message);
  return result.data.id;
}
export function command(action: Action | 'describe' | 'create' | 'edit' | 'report', body: object) {
  return call<{ id: string; revision?: number; needsEdit?: boolean }>(
    '/api/knowledge-desk/' + action,
    {
      method: 'POST',
      body: JSON.stringify(body),
    },
  );
}
