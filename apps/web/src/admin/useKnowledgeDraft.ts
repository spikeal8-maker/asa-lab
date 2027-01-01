import { useEffect, useRef, useState } from 'react';
import { registerEditorLeaveGuard } from '../creator-portal/portal-navigation-guard';
import { command, decisions, type Draft, type Entry } from '../learning/knowledge-desk';

type Revision = { id: string; revision: number };
type Saved = { draft: Draft; version?: Revision | undefined; time?: string };
type Intent = 'auto' | 'save' | 'publish';

export function useKnowledgeDraft(
  initial: Draft,
  entry: Entry | undefined,
  uploading: boolean,
  done: (message: string, id?: string) => void,
) {
  const [draft, update] = useState(initial);
  const [draftKey] = useState(() =>
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
      n.toString(16).padStart(2, '0'),
    ).join(''),
  );
  const [saved, setSaved] = useState<Saved>({ draft: initial, version: entry });
  const [pending, setPending] = useState<Intent>();
  const [error, setError] = useState('');
  const [blocked, setBlocked] = useState(false);
  function setDraft(value: Parameters<typeof update>[0]) {
    update(value);
    if (!blocked) setError('');
  }
  const sending = useRef(false);
  const course = draft.kind === 'course';
  // A returned or published edition changes visibility when edited. Only save
  // a private draft automatically, never an editorial decision.
  const privateDraft = !course && (!entry || (entry.isAuthor && entry.state === 'draft'));
  const changed =
    draft.title !== saved.draft.title ||
    draft.summary !== saved.draft.summary ||
    draft.body !== saved.draft.body ||
    (draft.cover ?? '') !== (saved.draft.cover ?? '');
  const busy = !!pending || uploading;
  const empty = !draft.title.trim() && !draft.summary.trim() && !draft.body.trim() && !draft.cover;
  const incomplete =
    Array.from(draft.title.trim()).length < 3
      ? 'Укажите заголовок длиной от трёх символов.'
      : !course && Array.from(draft.body.trim().slice(0, 20)).length < 10
        ? 'Добавьте в публикацию хотя бы 10 знаков текста.'
        : '';
  useEffect(() => {
    if (!changed && !busy) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    const unregister = registerEditorLeaveGuard({
      needsSave: () => true,
      request: (proceed) => {
        if (!busy && window.confirm('Выйти без сохранения изменений?')) proceed();
      },
    });
    window.addEventListener('beforeunload', warn);
    return () => {
      unregister();
      window.removeEventListener('beforeunload', warn);
    };
  }, [changed, busy]);

  async function save(intent: Intent) {
    if (busy || sending.current) return;
    if (intent === 'auto' && (!privateDraft || !changed || empty || blocked)) return;
    if (empty) return setError('Добавьте заголовок, текст или обложку для сохранения черновика.');
    if (((!privateDraft && entry?.state !== 'revision') || intent === 'publish') && incomplete)
      return setError(incomplete);
    if (draft.body.length > 50000) return setError('В публикации можно оставить до 50 000 знаков.');
    sending.current = true;
    setPending(intent);
    setError('');
    try {
      let version = saved.version;
      // Use the acknowledged snapshot, even if typing continued during the
      // request. The next interval will see any newer keystrokes as unsaved.
      if (changed || !version || (!saved.time && intent === 'save')) {
        let result = await command(course ? 'describe' : version ? 'edit' : 'create', {
          ...draft,
          ...(version ? { id: version.id, revision: version.revision } : { draftKey }),
        });
        if (!version && result.ok && result.data.needsEdit) {
          result = await command('edit', {
            ...draft,
            id: result.data.id,
            revision: result.data.revision,
          });
        }
        if (!result.ok) {
          setBlocked([401, 403, 409].includes(result.status));
          setError(
            result.status === 403 || result.status === 401
              ? 'Сохранить не удалось. Проверьте вход и права автора. Текст остался в форме, его можно скопировать.'
              : result.error.message,
          );
          return;
        }
        setBlocked(false);
        const id = version?.id ?? result.data.id;
        if (!privateDraft) {
          done(course ? decisions.describe : decisions.edit, id);
          return;
        }
        const revision = result.data.revision;
        if (!revision) {
          done('Черновик сохранён. Откройте его для продолжения.', id);
          return;
        }
        version = { id, revision };
        setSaved({
          draft,
          version,
          time: new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }),
        });
      }
      if (intent === 'publish') {
        const result = await command('publish', {
          id: version.id,
          revision: version.revision,
          reason: '',
        });
        if (result.ok) done(decisions.publish, version.id);
        else setError(result.error.message + ' Черновик сохранён.');
      }
    } finally {
      sending.current = false;
      setPending(undefined);
    }
  }

  const latest = useRef(save);
  useEffect(() => {
    latest.current = save;
  });
  useEffect(() => {
    if (!privateDraft) return;
    const timer = window.setInterval(() => void latest.current('auto'), 60_000);
    return () => window.clearInterval(timer);
  }, [privateDraft]);

  return {
    draft,
    setDraft,
    saved,
    changed,
    error,
    setError,
    busy,
    pending,
    privateDraft,
    save,
    incomplete,
  };
}
