import { useEffect, useRef, useState } from 'react';
import { api, type Project } from '../api';
import { PortalLink } from '../components/PortalLink';
import { ProjectProperties } from '../components/ProjectProperties';
import { creatorViewToHref, threeDEditorHash } from '../creator-portal/navigation';
import { publicProjectsApi, type PublicProject, type PublicationEditor } from './api';
import { PublicationCardEditor } from './PublicationCardEditor';
import { WithdrawPublication } from './MyPublications';

export function PublicationOwnerActions({
  publicationId,
  publication,
  onUpdated,
}: {
  readonly publicationId: string;
  readonly publication?: PublicProject;
  readonly onUpdated: () => void;
}) {
  const [editor, setEditor] = useState<PublicationEditor | null>(null);
  const [dialog, setDialog] = useState<'edit' | 'withdraw' | null>(null);
  const [project, setProject] = useState<Project | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lookupError, setLookupError] = useState(false);
  const [retry, setRetry] = useState(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    const controller = new AbortController();
    setEditor(null);
    setLookupError(false);
    void publicProjectsApi
      .editor(publicationId, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        if (result.ok) setEditor(result.data.editor);
        else if (result.status === 0 || result.status >= 500) setLookupError(true);
      })
      .catch(() => {
        if (!controller.signal.aborted) setLookupError(true);
      });
    return () => {
      alive.current = false;
      controller.abort();
    };
  }, [publicationId, retry]);
  if (!editor)
    return lookupError ? (
      <button type="button" className="btn-secondary" onClick={() => setRetry((n) => n + 1)}>
        Повторить проверку доступа
      </button>
    ) : null;
  const active = editor.sourceStatus === 'active';
  const returnTo = { kind: 'my-projects' } as const;
  const editorHref =
    editor.moduleKey === 'three-d'
      ? '/' + threeDEditorHash(editor.projectId, returnTo)
      : creatorViewToHref({
          kind: 'editor',
          projectId: editor.projectId,
          moduleKey: editor.moduleKey,
          returnTo,
        });
  return (
    <div className="publication-owner-actions">
      {publication && editor.canEdit && (
        <button
          className="btn-secondary"
          type="button"
          disabled={busy}
          onClick={() => setDialog('edit')}
        >
          Изменить карточку
        </button>
      )}
      {active ? (
        <>
          <PortalLink className="btn-secondary" href={editorHref}>
            Редактировать личный проект
          </PortalLink>
          {editor.canEdit && (
            <button
              className="btn-secondary"
              type="button"
              disabled={busy}
              onClick={async () => {
                if (busy) return;
                setBusy(true);
                setError(null);
                try {
                  const result = await api.openProject(editor.projectId);
                  if (!alive.current) return;
                  if (
                    result.ok &&
                    result.data.project.id === editor.projectId &&
                    result.data.project.moduleKey === editor.moduleKey
                  )
                    setProject(result.data.project);
                  else setError('Не удалось открыть настройки публикации. Повторите.');
                } catch {
                  if (alive.current)
                    setError('Не удалось открыть настройки публикации. Повторите.');
                } finally {
                  if (alive.current) setBusy(false);
                }
              }}
            >
              Обновить из личного проекта
            </button>
          )}
        </>
      ) : (
        <span>Личный проект {editor.sourceStatus === 'trashed' ? 'в корзине' : 'в архиве'}</span>
      )}
      {publication && (
        <button
          className="btn-secondary"
          type="button"
          disabled={busy}
          onClick={() => setDialog('withdraw')}
        >
          Снять с публикации
        </button>
      )}
      {dialog === 'edit' && publication && editor.canEdit && (
        <PublicationCardEditor
          item={{ ...publication, moderationVersion: editor.moderationVersion }}
          onClose={() => setDialog(null)}
          onSaved={onUpdated}
          onReload={onUpdated}
        />
      )}
      {dialog === 'withdraw' && publication && (
        <WithdrawPublication
          item={{
            projectId: editor.projectId,
            publicationId,
            revisionId: publication.revisionId,
            title: publication.title,
          }}
          onClose={() => setDialog(null)}
          onUpdated={onUpdated}
        />
      )}

      {error ? <span role="alert">{error}</span> : null}
      {project ? (
        <ProjectProperties
          project={project}
          published={publication}
          initialSection="publication"
          onClose={onUpdated}
          onSaved={onUpdated}
        />
      ) : null}
    </div>
  );
}
