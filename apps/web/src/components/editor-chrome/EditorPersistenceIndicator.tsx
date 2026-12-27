import { useEffect, useRef, useState } from 'react';

export type EditorPersistenceStatus = 'saved' | 'dirty' | 'saving' | 'error';
export type EditorPersistenceIssue =
  'conflict' | 'offline' | 'auth' | 'server' | 'local-only' | 'merge-pending';

export interface EditorPersistencePresentation {
  readonly label: string;
  readonly detail: string;
}

export const EDITOR_PERSISTENCE_TIMING = {
  pendingDelayMs: 900,
  savedVisibilityMs: 1_400,
} as const;

export function editorPersistencePresentation(
  status: EditorPersistenceStatus,
  issue: EditorPersistenceIssue | null,
  localCopySaved = false,
): EditorPersistencePresentation {
  if (status === 'dirty') {
    if (issue === 'merge-pending') {
      return {
        label: 'Ждёт отправки',
        detail: localCopySaved
          ? 'Изменения объединены в браузере. Сервер ещё не подтвердил общую версию.'
          : 'Изменения объединены только в открытом редакторе. Не закрывайте его до сохранения.',
      };
    }
    return {
      label: 'Ждёт отправки',
      detail: localCopySaved
        ? 'Последние изменения сохранены в этом браузере. Ожидается отправка на сервер.'
        : 'Изменения ожидают отправки на сервер и пока находятся только в открытом редакторе.',
    };
  }
  if (status === 'saving') {
    return {
      label: 'Сохраняем…',
      detail: localCopySaved
        ? 'Копия сохранена в браузере. Ждём подтверждения сервера.'
        : 'Ждём подтверждения сервера. Не закрывайте редактор.',
    };
  }
  if (status === 'saved') {
    return { label: 'Сохранено', detail: 'Сервер подтвердил текущую версию проекта.' };
  }
  if (issue === 'offline') {
    return {
      label: 'Нет связи',
      detail: localCopySaved
        ? 'Последние изменения сохранены в браузере. Повторим отправку после восстановления связи.'
        : 'Последние изменения только в открытом редакторе. Получите аварийную копию перед закрытием.',
    };
  }
  if (issue === 'auth') {
    return {
      label: 'Нужно войти',
      detail: localCopySaved
        ? 'Последние изменения сохранены в браузере. Войдите тем же пользователем для сохранения на сервере.'
        : 'Последние изменения только в открытом редакторе. Получите аварийную копию перед повторным входом.',
    };
  }
  if (issue === 'conflict') {
    return {
      label: 'Конфликт версий',
      detail: localCopySaved
        ? 'Последние изменения сохранены в браузере. На сервере уже сохранили другую версию. Автоматическая отправка остановлена.'
        : 'На сервере другая версия. Последние изменения только в открытом редакторе. Не закрывайте его без копии.',
    };
  }
  return {
    label: 'Не удалось сохранить',
    detail: localCopySaved
      ? 'Последние изменения сохранены в браузере. Серверное сохранение ещё не подтверждено.'
      : 'Последние изменения только в открытом редакторе. Получите аварийную копию перед закрытием.',
  };
}

export function EditorPersistenceIndicator({
  status,
  issue,
  className,
  localCopySaved = false,
  expanded = false,
}: {
  readonly status: EditorPersistenceStatus;
  readonly issue: EditorPersistenceIssue | null;
  readonly className: string;
  readonly localCopySaved?: boolean;
  readonly expanded?: boolean;
}): JSX.Element {
  const [visibleStatus, setVisibleStatus] = useState<EditorPersistenceStatus | null>(
    status === 'error' ? 'error' : null,
  );
  const visibleStatusRef = useRef(visibleStatus);

  useEffect(() => {
    let timer: number | null = null;
    const show = (next: EditorPersistenceStatus | null): void => {
      visibleStatusRef.current = next;
      setVisibleStatus(next);
    };
    if (status === 'error') {
      show('error');
    } else if (status === 'dirty' || status === 'saving') {
      if (visibleStatusRef.current === 'dirty' || visibleStatusRef.current === 'saving') {
        show(status);
      } else {
        show(null);
        timer = window.setTimeout(() => show(status), EDITOR_PERSISTENCE_TIMING.pendingDelayMs);
      }
    } else if (visibleStatusRef.current === 'dirty' || visibleStatusRef.current === 'saving') {
      show('saved');
      timer = window.setTimeout(() => show(null), EDITOR_PERSISTENCE_TIMING.savedVisibilityMs);
    } else {
      show(null);
    }
    return () => {
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [status]);

  // Never retain a success or in-flight message for a different current state.
  const displayedStatus = expanded || visibleStatus === status ? status : null;
  const presentation = displayedStatus
    ? editorPersistencePresentation(displayedStatus, issue, localCopySaved)
    : null;

  const announce = { role: 'status', 'aria-live': 'polite' } as const;
  const label = (
    <span
      className={`${className}${displayedStatus ? ` ${displayedStatus}` : ' quiet'}`}
      data-persistence-status={displayedStatus ?? 'quiet'}
      title={presentation?.detail}
      {...(expanded ? {} : announce)}
      aria-hidden={presentation ? undefined : true}
    >
      {displayedStatus === 'saved' ? (
        <span className="editor-persistence-check" aria-hidden="true">
          ✓
        </span>
      ) : null}
      {presentation?.label ?? ''}
    </span>
  );

  if (!expanded || !presentation) return label;
  return (
    <span {...announce} className="editor-persistence-expanded">
      {label}
      <span className="editor-persistence-detail">{presentation.detail}</span>
    </span>
  );
}
