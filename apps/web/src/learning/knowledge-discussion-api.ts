import { useCallback, useEffect, useRef, useState } from 'react';
import { call } from '../api-call';
import { onSessionLoggedOut } from '../session-fetch';
import { subscribeTelemetry, telemetryContext } from '../telemetry-context';
import type { Kind } from './knowledge-desk';

export type Comment = {
  id: string;
  authorName: string;
  body: string;
  date: string;
  edited: boolean;
  revision: number;
  mine: boolean;
  reported: boolean;
  canReport: boolean;
  canDelete: boolean;
};
export type Flagged = Comment & {
  editionId: string;
  title: string;
  kind: Kind;
  reportCount: number;
  reasons: string[];
};
type Totals = { likeCount: number; liked: boolean; commentCount: number };
type Batch = { items: Comment[]; nextBefore: string | null };
export type Discussion = Batch & Totals & { canLike: boolean; canComment: boolean; admin: boolean };
export type Reports = { items: Flagged[]; nextBefore: string | null };
type Receipt = Totals & { item?: Comment };
type Target = { commentId: string; revision: number };
export type Change =
  | { action: 'like'; liked: boolean }
  | { action: 'add'; body: string; mutationId: string }
  | (Target & { action: 'edit'; body: string })
  | (Target & { action: 'report'; reason: string })
  | (Target & { action: 'delete' | 'dismiss' });

const endpoint = (id: string) => '/api/knowledge-desk/community/' + encodeURIComponent(id);
const failures: Record<number, string> = {
  0: 'Нет связи с сервером. Повторите попытку.',
  401: 'Войдите заново, чтобы открыть обсуждение.',
  403: 'Настройки доступа изменились. Обновите обсуждение.',
  404: 'Комментарий или публикация больше недоступны.',
  409: 'Комментарий изменился. Обновите обсуждение перед повторной отправкой.',
  429: 'Слишком много действий. Попробуйте чуть позже.',
};

// Both lists use an opaque cursor. Serialize paging and mutations so an older
// GET cannot overwrite a confirmed vote, edit or moderation decision.
export function useCommunity<T extends Batch>(id: string) {
  const [page, setPage] = useState<T>();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ at: string; status: number; text: string }>();
  const [retired, setRetired] = useState(false);
  const pending = useRef<AbortController>();
  const run = useCallback(
    async <R>(path: string, at: string, change?: Change) => {
      if (pending.current) return;
      const request = new AbortController();
      pending.current = request;
      setBusy(true);
      setProblem(undefined);
      const timer = window.setTimeout(() => request.abort(), 15000);
      try {
        const result = await call<R>(path, {
          signal: request.signal,
          cache: 'no-store',
          ...(change ? { method: 'POST', body: JSON.stringify(change) } : {}),
        });
        if (request !== pending.current) return;
        if (result.ok && result.data) return result.data;
        const status = result.status;
        const forget =
          status === 401 || (status === 403 && id === 'reports') || (!change && status === 404);
        if (forget) setPage(undefined);
        setProblem({
          at: forget ? 'load' : at,
          status,
          text:
            failures[status] ?? (result.ok ? 'Не удалось прочитать ответ.' : result.error.message),
        });
        return;
      } finally {
        clearTimeout(timer);
        if (pending.current === request) {
          pending.current = undefined;
          setBusy(false);
        }
      }
    },
    [id],
  );

  const load = useCallback(
    async (before?: string | null) => {
      const data = await run<T>(
        endpoint(id) + (before ? '?before=' + encodeURIComponent(before) : ''),
        'load',
      );
      if (!data) return;
      if (!Array.isArray(data.items) || (id !== 'reports' && !('canComment' in data))) {
        setProblem({ at: 'load', status: 0, text: 'Не удалось прочитать список комментариев.' });
        return;
      }
      setPage((old) => {
        if (!old || !before) return data;
        const seen = new Set(old.items.map((row) => row.id));
        return { ...data, items: [...old.items, ...data.items.filter((row) => !seen.has(row.id))] };
      });
    },
    [id, run],
  );

  useEffect(() => {
    const continuity = telemetryContext().continuity;
    const cancel = () => {
      pending.current?.abort();
      pending.current = undefined;
    };
    function retire() {
      cancel();
      setPage(undefined);
      setRetired(true);
    }
    const off = subscribeTelemetry((session) => {
      if (session.continuity !== continuity) retire();
    });
    const logout = onSessionLoggedOut(retire);
    void load();
    return () => {
      cancel();
      off();
      logout();
    };
  }, [load]);

  async function send(edition: string, command: Change) {
    const at = 'commentId' in command ? command.commentId : command.action;
    return run<Receipt>(endpoint(edition), at, command);
  }
  return { page, setPage, busy, retired, problem, load, send };
}
