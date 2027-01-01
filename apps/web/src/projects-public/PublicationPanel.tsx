import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { PortalLink } from '../components/PortalLink';
import { useSchoolTime } from '../components/school-time';
import {
  publicationError,
  publicProjectsApi,
  type ProjectPublicationStatus,
  type PublicationMetadata,
} from './api';
import { publicationHref } from './presentation';
import { SharePublicationLink } from './SharePublicationLink';
import './public-projects.css';
import './publication-controls.css';

const StudentPublicationAuthor = lazy(() =>
  import('./StudentPublicationAuthor').then((module) => ({
    default: module.StudentPublicationAuthor,
  })),
);

export function PublicationPanel({
  projectId,
  cover,
  editingRevisionId,
  onUsePublishedDescription,
  moduleKey,
  sourceRevision = null,
  metadata,
  disabled,
  onBusyChange,
  onPublicationChanged,
}: {
  readonly projectId: string;
  readonly cover?: string | null;
  readonly editingRevisionId?: string | undefined;
  readonly onUsePublishedDescription?: ((text: string) => void) | undefined;
  readonly moduleKey?: string;
  readonly sourceRevision?: number | null;
  readonly metadata: PublicationMetadata;
  readonly disabled: boolean;
  readonly onBusyChange: (busy: boolean) => void;
  readonly onPublicationChanged?: ((published: boolean) => void) | undefined;
}): JSX.Element {
  const [status, setStatus] = useState<ProjectPublicationStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<'publish' | 'revoke' | 'consent' | 'description' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<'publish' | 'revoke' | null>(null);
  const confirmRevoke = confirmation === 'revoke';
  const confirmUpdate = confirmation === 'publish';
  const [copiedDescription, setCopiedDescription] = useState<{
    revision: string;
    before: string;
    after: string;
  } | null>(null);
  const request = useRef(0);
  const inFlight = useRef(false);
  const revokeTrigger = useRef<HTMLButtonElement>(null);
  const publishTrigger = useRef<HTMLButtonElement>(null);
  const cancelAction = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (confirmation) cancelAction.current?.focus();
    else {
      restoreFocus.current?.focus();
      restoreFocus.current = null;
    }
  }, [confirmation]);
  const time = useSchoolTime();
  const reload = useCallback(async () => {
    const current = ++request.current;
    setLoading(true);
    setError(null);
    setNotice(null);
    setConfirmation(null);
    const result = await publicProjectsApi.status(projectId);
    if (current !== request.current) return;
    setLoading(false);
    if (!result.ok) {
      setStatus(null);
      setError(publicationError(result, 'Не удалось проверить публикацию.'));
      return;
    }
    if (!result.data || typeof result.data.canPublish !== 'boolean') {
      setStatus(null);
      setError('Не удалось прочитать состояние публикации.');
      return;
    }
    if (
      editingRevisionId &&
      result.data.reasonCode !== 'publication_removed' &&
      (result.data.publication?.revisionId !== editingRevisionId ||
        !result.data.publication.publicPath)
    ) {
      setStatus(null);
      setError('Публикация изменилась или недоступна. Закройте окно и откройте её заново.');
      return;
    }
    setStatus(result.data);
    return result.data;
  }, [projectId, editingRevisionId]);
  useEffect(() => {
    void reload();
    return () => {
      request.current++;
    };
  }, [reload]);

  function applyMutationStatus(next: ProjectPublicationStatus) {
    setStatus((current) =>
      current?.requiresApproval && !next.requiresApproval
        ? { ...next, requiresApproval: true }
        : next,
    );
  }

  async function change(operation: 'publish' | 'revoke'): Promise<void> {
    if (
      inFlight.current ||
      disabled ||
      loading ||
      (operation === 'publish' &&
        (!status?.canPublish ||
          status.reasonCode !== null ||
          status.requiresApproval ||
          (status.publication?.state === 'public' && !confirmUpdate) ||
          confirmRevoke)) ||
      (operation === 'revoke' && (!confirmRevoke || status?.publication?.state !== 'public'))
    )
      return;
    if (operation === 'publish' && !metadata.title.trim()) {
      setError('Введите название проекта перед публикацией.');
      return;
    }
    const revision = status?.publication?.revisionId ?? null;
    if (operation === 'revoke' && !revision) return;
    const current = ++request.current;
    inFlight.current = true;
    setBusy(operation);
    onBusyChange(true);
    setError(null);
    setNotice(null);
    try {
      // Robotics publishes only its view. A previous generic consent must not
      // survive an update merely because its checkbox is now hidden.
      if (operation === 'publish' && moduleKey === 'robotics' && status?.acquisition?.allowed) {
        if (!revision) {
          setError('Не удалось проверить разрешение получения. Проверьте состояние публикации.');
          return;
        }
        const consent = await publicProjectsApi.setAcquisition(
          projectId,
          false,
          status.acquisition.version,
          revision,
        );
        if (current !== request.current) return;
        if (!consent.ok) {
          setError(
            publicationError(
              consent,
              'Не удалось закрыть получение проекта. Проверьте состояние и повторите.',
            ),
          );
          return;
        }
        if (
          consent.data?.acquisition?.allowed !== false ||
          consent.data.publication?.revisionId !== revision
        ) {
          setError('Сервер не подтвердил закрытие получения. Проверьте состояние публикации.');
          return;
        }
        applyMutationStatus(consent.data);
      }
      const result =
        operation === 'publish'
          ? await publicProjectsApi.publish(
              projectId,
              metadata,
              status?.publication?.state === 'public' ? revision : null,
            )
          : await publicProjectsApi.revoke(projectId, revision!);
      if (current !== request.current) return;
      if (!result.ok) {
        setError(
          publicationError(
            result,
            operation === 'publish'
              ? 'Не удалось подтвердить публикацию. Проверьте состояние и повторите.'
              : 'Не удалось подтвердить снятие с публикации. Проверьте состояние и повторите.',
          ),
        );
        return;
      }
      if (!result.data || typeof result.data.canPublish !== 'boolean') {
        setError('Ответ сервера не удалось прочитать. Проверьте состояние публикации.');
        return;
      }
      if (
        operation === 'revoke' &&
        result.data.publication &&
        result.data.publication.state !== 'revoked'
      ) {
        setError('Удаление из каталога не подтверждено. Проверьте состояние публикации.');
        return;
      }
      applyMutationStatus(result.data);
      onPublicationChanged?.(!!result.data.publication?.publicPath);
      setConfirmation(null);
      setNotice(
        operation === 'publish'
          ? result.data.publication?.publicPath
            ? 'Публикация сохранена. Её можно открыть в каталоге.'
            : 'Публикация сохранена. Публичный доступ ограничен.'
          : 'Публикация удалена из каталога. Личный проект сохранён.',
      );
    } catch {
      if (current === request.current)
        setError('Не удалось подтвердить действие. Проверьте состояние публикации и повторите.');
    } finally {
      inFlight.current = false;
      if (current === request.current) {
        setBusy(null);
        onBusyChange(false);
      }
    }
  }

  async function consent(allowed: boolean): Promise<void> {
    if (
      moduleKey === 'robotics' ||
      inFlight.current ||
      disabled ||
      loading ||
      !status?.publication ||
      !status.acquisition
    )
      return;
    inFlight.current = true;
    const current = ++request.current;
    setBusy('consent');
    onBusyChange(true);
    setError(null);
    setNotice(null);
    try {
      const result = await publicProjectsApi.setAcquisition(
        projectId,
        allowed,
        status.acquisition.version,
        status.publication.revisionId,
      );
      if (current !== request.current) return;
      if (!result.ok) {
        setError(
          result.status === 409
            ? 'Разрешение или публикация изменились. Проверьте состояние.'
            : publicationError(result, 'Не удалось изменить разрешение.'),
        );
        return;
      }
      applyMutationStatus(result.data);
      setNotice(
        allowed
          ? 'Получение разрешено автором. Общие ограничения платформы и класса продолжают действовать.'
          : 'Получение новых копий запрещено.',
      );
    } catch {
      if (current === request.current)
        setError('Не удалось подтвердить разрешение. Проверьте состояние.');
    } finally {
      inFlight.current = false;
      if (current === request.current) {
        setBusy(null);
        onBusyChange(false);
      }
    }
  }

  const publication = status?.publication;
  const live = publication?.state === 'public';
  const publicAccess = live && Boolean(publication.publicPath);
  const blocked = disabled || busy !== null || loading;
  const requiresApproval = status?.requiresApproval === true;
  const canUndoCopy =
    copiedDescription &&
    copiedDescription.revision === publication?.revisionId &&
    copiedDescription.after === metadata.description;
  async function usePublishedDescription() {
    if (!publication || !publicAccess || !onUsePublishedDescription || blocked || inFlight.current)
      return;
    const current = ++request.current;
    inFlight.current = true;
    setBusy('description');
    onBusyChange(true);
    setError(null);
    setNotice(null);
    try {
      const result = await publicProjectsApi.get(publication.publicationId);
      if (current !== request.current) return;
      const item = result.ok ? result.data?.publication : null;
      if (
        item?.publicationId !== publication.publicationId ||
        item.revisionId !== publication.revisionId
      ) {
        setError('Не удалось получить эту версию. Проверьте состояние публикации.');
      } else if (item.description && item.description === metadata.description) {
        setNotice('В форме уже используется описание из публикации.');
      } else if (item.description) {
        setCopiedDescription({
          revision: item.revisionId,
          before: metadata.description ?? '',
          after: item.description.trim(),
        });
        onUsePublishedDescription(item.description);
        setNotice('Описание взято из публикации. Проверьте текст перед обновлением.');
      } else setNotice('В публикации нет описания.');
    } catch {
      if (current === request.current) setError('Не удалось загрузить описание.');
    } finally {
      inFlight.current = false;
      if (current === request.current) {
        setBusy(null);
        onBusyChange(false);
      }
    }
  }
  if (!loading && status?.reasonCode === 'publication_removed') {
    return (
      <section
        className="publication-panel"
        aria-labelledby="publication-panel-title"
        data-testid="publication-panel"
      >
        <h3 id="publication-panel-title">В разделе «Проекты»</h3>
        <p className="publication-status" data-testid="publication-status" role="status">
          Администратор удалил публикацию.
        </p>
        {status.moderationReason && (
          <p className="publication-permission" data-testid="publication-moderation-reason">
            Причина удаления — {status.moderationReason}
          </p>
        )}
        <p className="publication-permission" data-testid="publication-permission">
          Работа остаётся в личных проектах. Только администратор может разрешить повторную
          публикацию.
        </p>
        <button
          type="button"
          className="btn-secondary publication-retry"
          onClick={() => void reload()}
        >
          Проверить состояние
        </button>
      </section>
    );
  }
  const reason =
    status?.reasonCode === 'preview_required'
      ? 'Для публикации нужно актуальное изображение. Откройте проект в редакторе, дождитесь сохранения и проверьте состояние снова.'
      : status?.reasonCode === 'learning_work_protected'
        ? 'Оригинальную учебную работу нельзя публиковать.'
        : status?.reasonCode === 'classroom_safe_mode'
          ? 'Безопасный режим запрещает публикацию этой работы.'
          : status && !status.canPublish
            ? 'Публикация этой работы ограничена настройками доступа.'
            : null;

  return (
    <section
      className="publication-panel"
      aria-labelledby="publication-panel-title"
      data-testid="publication-panel"
    >
      {cover && status && !loading && status.reasonCode !== 'preview_required' && (
        <img
          key={cover}
          className="project-publish-cover"
          src={cover}
          alt="Обложка сохранённой версии"
          onError={(event) => {
            event.currentTarget.hidden = true;
          }}
        />
      )}
      <h3 id="publication-panel-title">В разделе «Проекты»</h3>
      {loading ? <p role="status">Проверяем состояние публикации…</p> : null}
      {status && !loading ? (
        <>
          <p
            className={`publication-status${publicAccess ? ' is-public' : ''}`}
            data-testid="publication-status"
          >
            {publicAccess
              ? 'Опубликовано'
              : live
                ? 'Публичный доступ ограничен'
                : publication?.state === 'revoked'
                  ? 'Снято с публикации'
                  : 'Не опубликовано'}
            {publication ? (
              <span>
                Версия проекта {publication.versionNo} · Публикация {publication.revisionNo}
              </span>
            ) : null}
          </p>
          {publicAccess && publication ? (
            <p className="publication-published-at">{time.dateTime(publication.publishedAt)}</p>
          ) : null}
          <div hidden={confirmation !== null}>
            <p className="publication-help">
              {live
                ? 'Здесь можно заменить всю работу последней сохранённой версией. Чтобы исправить только текст, откройте «Мои публикации» и выберите «Изменить карточку».'
                : 'В каталог попадут сохранённая версия и данные из формы. Публикация останется доступна, даже если вы перенесёте личный проект в корзину.'}{' '}
              {moduleKey === 'robotics'
                ? 'В публичном просмотре будут доступны сохранённое поле и конструкция робота.'
                : moduleKey === 'cad'
                  ? 'Посетители смогут рассмотреть модель или листы чертежа.'
                  : moduleKey === 'three-d'
                    ? 'Модель можно будет вращать и приближать.'
                    : moduleKey === 'blocks'
                      ? 'Посетители смогут запустить проект Scratch.'
                      : moduleKey === 'electronics' || !moduleKey
                        ? 'Если есть программа Arduino, она также станет доступна для просмотра и запуска.'
                        : null}
            </p>
            {onUsePublishedDescription && publicAccess && status.canPublish && (
              <button
                type="button"
                className="btn-secondary"
                disabled={blocked}
                onClick={() => {
                  if (canUndoCopy) {
                    onUsePublishedDescription(copiedDescription.before);
                    setCopiedDescription(null);
                    setNotice('Прежний текст возвращён.');
                  } else void usePublishedDescription();
                }}
              >
                {busy === 'description'
                  ? 'Загружаем…'
                  : canUndoCopy
                    ? 'Вернуть прежний текст'
                    : 'Взять описание из публикации'}
              </button>
            )}
            {status.moderationReason ? (
              <p
                className="publication-permission"
                data-testid="publication-moderation-reason"
                role="status"
              >
                Администратор скрыл публикацию. Причина: {status.moderationReason}. Вы можете
                исправить работу и обновить её, но публичный доступ восстановит только администратор
                платформы.
              </p>
            ) : null}
            {reason ? (
              <p className="publication-permission" data-testid="publication-permission">
                {reason}
              </p>
            ) : null}
            {requiresApproval && status.canPublish ? (
              <Suspense fallback={<p role="status">Загружаем заявку…</p>}>
                <StudentPublicationAuthor
                  key={projectId}
                  projectId={projectId}
                  metadata={metadata}
                  sourceRevision={sourceRevision}
                  publicationIsPublic={publicAccess}
                  eligible={
                    moduleKey === 'cad' ||
                    moduleKey === 'three-d' ||
                    moduleKey === 'electronics' ||
                    moduleKey === 'robotics' ||
                    moduleKey === 'blocks'
                  }
                  disabled={blocked}
                  onPublished={async () => {
                    const next = await reload();
                    if (next) onPublicationChanged?.(!!next.publication?.publicPath);
                  }}
                  onBusyChange={onBusyChange}
                />
              </Suspense>
            ) : null}
            {moduleKey !== 'robotics' &&
            moduleKey !== 'cad' &&
            publication &&
            status.acquisition ? (
              <label className="publication-permission">
                <input
                  type="checkbox"
                  checked={status.acquisition.allowed}
                  disabled={blocked}
                  onChange={(event) => void consent(event.currentTarget.checked)}
                />
                <span>Разрешить получение проекта</span>
                <small>
                  Другие пользователи смогут добавить к себе опубликованную версию, если это
                  разрешают лицензия, платформа и класс. Черновик останется приватным.
                </small>
              </label>
            ) : null}
            <div className="publication-panel-actions">
              {!requiresApproval && (
                <button
                  type="button"
                  className="btn-primary"
                  data-testid="publication-publish"
                  disabled={
                    blocked ||
                    confirmRevoke ||
                    !status.canPublish ||
                    status.reasonCode !== null ||
                    !metadata.title.trim()
                  }
                  ref={publishTrigger}
                  aria-expanded={live ? confirmUpdate : undefined}
                  onClick={() => (live ? setConfirmation('publish') : void change('publish'))}
                >
                  {busy === 'publish'
                    ? 'Публикуем…'
                    : live
                      ? 'Обновить публикацию'
                      : 'Опубликовать'}
                </button>
              )}
              {publicAccess && publication ? (
                <PortalLink
                  className="btn-secondary"
                  data-testid="publication-open"
                  href={publicationHref(publication.publicationId)}
                >
                  Открыть публикацию
                </PortalLink>
              ) : null}
              {live ? (
                <button
                  type="button"
                  className="btn-secondary publication-revoke"
                  data-testid="publication-revoke"
                  ref={revokeTrigger}
                  aria-expanded={confirmRevoke}
                  disabled={blocked}
                  onClick={() => setConfirmation('revoke')}
                >
                  Удалить публикацию из каталога
                </button>
              ) : null}
            </div>
            {publicAccess && publication ? (
              <SharePublicationLink
                key={publication.publicationId}
                publicationId={publication.publicationId}
              />
            ) : null}
          </div>
        </>
      ) : null}
      {confirmUpdate && publication ? (
        <div
          className="publication-revoke-prompt"
          role="group"
          aria-label="Замена версии в каталоге"
        >
          <strong>Заменить опубликованную работу?</strong>
          <p>
            Вместо версии {publication.versionNo} в каталоге будет последняя сохранённая версия
            личного проекта. Название, описание, теги и лицензия будут взяты из этой формы. Ссылка
            сохранится.
          </p>
          <div className="publication-panel-actions">
            <button
              type="button"
              className="btn-secondary"
              ref={cancelAction}
              disabled={blocked}
              onClick={() => {
                restoreFocus.current = publishTrigger.current;
                setConfirmation(null);
              }}
            >
              Отмена
            </button>
            <button
              type="button"
              className="btn-primary"
              data-testid="publication-update-confirm"
              disabled={blocked || !metadata.title.trim()}
              onClick={() => void change('publish')}
            >
              {busy === 'publish' ? 'Обновляем…' : 'Заменить работу в каталоге'}
            </button>
          </div>
        </div>
      ) : null}
      {confirmRevoke ? (
        <div
          className="publication-revoke-prompt"
          role="group"
          aria-label="Удаление публикации из каталога"
        >
          <strong>Удалить публикацию из каталога?</strong>
          <p>
            Работа исчезнет из «Проектов», публичная ссылка перестанет открываться. Исходный проект
            и история версий сохранятся.
          </p>
          <div className="publication-panel-actions">
            <button
              type="button"
              className="btn-secondary"
              ref={cancelAction}
              disabled={blocked}
              onClick={() => {
                restoreFocus.current = revokeTrigger.current;
                setConfirmation(null);
              }}
            >
              Оставить публикацию
            </button>
            <button
              type="button"
              className="btn-primary"
              data-testid="publication-revoke-confirm"
              disabled={blocked}
              onClick={() => void change('revoke')}
            >
              {busy === 'revoke' ? 'Удаляем…' : 'Удалить из каталога'}
            </button>
          </div>
        </div>
      ) : null}
      {notice ? (
        <p className="notice-success" role="status">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p className="notice-error" data-testid="publication-error" role="alert">
          {error}
        </p>
      ) : null}
      {error || reason ? (
        <button
          type="button"
          className="btn-secondary publication-retry"
          disabled={blocked}
          onClick={() => void reload()}
        >
          Проверить состояние
        </button>
      ) : null}
    </section>
  );
}
