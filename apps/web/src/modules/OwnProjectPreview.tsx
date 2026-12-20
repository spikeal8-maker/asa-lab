import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { projectSnapshotUrl, type Project } from '../api';
import { call } from '../api-call';
import type { ObservationFreeProjectPreview } from '../classroom-observation-api';
import { PortalLink } from '../components/PortalLink';
import { ViewIcon } from '../electronics/workbench-icons';
import { ProjectPreviewDialog } from './ProjectPlaybackStage';
import { ProjectActionIcon } from './ProjectActionIcon';
import type { ProjectCardMenuItem } from './ProjectCard';
import { publicProjectsApi } from '../projects-public/api';

const SavedViewer = lazy(() =>
  import('../components/ClassroomSubmittedProjectPreview')
    .then((module) => ({ default: module.FreeProjectPreview }))
    .catch(() => ({ default: () => <p role="status">Не удалось загрузить просмотр.</p> })),
);

interface CoverProps {
  project: Project;
  className: string;
  editor: { href: string; onNavigate: () => void };
  publication?: ProjectCardMenuItem | undefined;
  children: ReactNode;
  redundantEditorLink?: boolean;
}

export function ProjectCover({
  project,
  className,
  editor,
  publication,
  children,
  redundantEditorLink,
}: CoverProps) {
  const [open, setOpen] = useState(false);
  if (
    project.status === 'trashed' ||
    !['electronics', 'three-d', 'cad', 'robotics'].includes(project.moduleKey)
  ) {
    return (
      <PortalLink
        className={className}
        {...editor}
        {...(redundantEditorLink ? { tabIndex: -1, 'aria-hidden': true } : {})}
      >
        {children}
      </PortalLink>
    );
  }
  return (
    <>
      <button
        type="button"
        className={className + ' project-cover-button'}
        aria-label={`Предпросмотр работы ${project.title}`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {children}
        <span
          aria-hidden="true"
          className={
            project.moduleKey === 'cad'
              ? 'project-cover-view cad-open-preview'
              : 'project-cover-view'
          }
        >
          <ViewIcon />
          {project.moduleKey === 'cad' && 'Смотреть'}
        </span>
      </button>
      {open && (
        <OwnProjectDialog
          key={project.id}
          project={project}
          editor={editor}
          publication={
            project.status === 'active' && !project.isLearningWork && !project.privateClassroomCopy
              ? publication
              : undefined
          }
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function editCaption(document: unknown) {
  const file = document as { kind?: string; metadata?: { cadEditor?: string } } | undefined;
  if (!file) return 'Редактировать';
  if (file.metadata?.cadEditor === 'fusion') return 'Открыть в Fusion';
  if (file.metadata?.cadEditor === 'kompas' || file.kind !== 'part') return 'Открыть в КОМПАС';
  return 'Открыть в ASA 3D';
}

function OwnProjectDialog({
  project,
  editor,
  publication,
  onClose,
}: {
  project: Project;
  editor: CoverProps['editor'];
  publication: CoverProps['publication'];
  onClose: () => void;
}) {
  const [saved, setSaved] = useState<ObservationFreeProjectPreview | null>(null);
  const [failed, setFailed] = useState(false);
  const [request, setRequest] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    void call<ObservationFreeProjectPreview>(
      `/api/projects/${encodeURIComponent(project.id)}/preview`,
      {
        signal: abort.signal,
      },
    ).then((result) => {
      if (abort.signal.aborted) return;
      if (
        result.ok &&
        result.data?.projectId === project.id &&
        result.data.moduleKey === project.moduleKey &&
        Number.isSafeInteger(result.data.revision) &&
        result.data.revision > 0
      )
        setSaved(result.data);
      else setFailed(true);
    });
    return () => abort.abort();
  }, [project.id, project.moduleKey, request]);
  const loading = <p role="status">Загружаем работу…</p>;
  const snapshot =
    saved && saved.revision === project.snapshotRevision ? projectSnapshotUrl(project) : null;
  return (
    <ProjectPreviewDialog
      title={project.title}
      label={`Работа: ${project.title}`}
      onClose={onClose}
    >
      {saved ? (
        <Suspense fallback={loading}>
          <SavedViewer
            project={saved}
            snapshot={
              snapshot ? (
                <img alt={project.title} src={snapshot} />
              ) : (
                <p role="status">У этой версии пока нет снимка.</p>
              )
            }
          />
        </Suspense>
      ) : failed ? (
        <div role="alert">
          Не удалось открыть предпросмотр.{' '}
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              setFailed(false);
              setRequest((old) => old + 1);
            }}
          >
            Повторить
          </button>
        </div>
      ) : (
        loading
      )}
      <div className="work-preview-actions own-preview-actions">
        <PortalLink className="own-preview-editor" {...editor}>
          {project.moduleKey === 'cad'
            ? editCaption(saved?.document)
            : project.moduleKey === 'three-d'
              ? 'Открыть модель'
              : 'Открыть в редакторе'}
        </PortalLink>
        {saved && publication && (
          <PreviewPublicationAction
            key={saved.revision}
            project={project}
            action={publication}
            onClose={onClose}
          />
        )}
      </div>
    </ProjectPreviewDialog>
  );
}

/** Mount only inside an open, readable preview. The menu provides navigation,
 * the owner endpoint decides whether to offer publishing or approval. The
 * settings form checks again and the server authorizes each actual write. */
function PreviewPublicationAction({
  project,
  action,
  onClose,
}: {
  project: Project;
  action: ProjectCardMenuItem;
  onClose: () => void;
}) {
  const [label, setLabel] = useState<string | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    setLabel(null);
    void publicProjectsApi
      .status(project.id, abort.signal)
      .then((result) => {
        if (abort.signal.aborted || !result.ok || typeof result.data?.canPublish !== 'boolean')
          return;
        const { canPublish, requiresApproval, reasonCode, publication } = result.data;
        if (project.scope === 'classroom' && requiresApproval !== true) return;
        if (canPublish && reasonCode === null) {
          setLabel(requiresApproval ? 'Согласование публикации' : 'Опубликовать');
        } else if (publication?.state === 'public') {
          // An existing owner can still withdraw a publication after losing the right to publish.
          setLabel('Управление публикацией');
        }
      })
      .catch(() => {
        /* Keep the preview usable if access could not be established. */
      });
    return () => abort.abort();
  }, [project.id, project.scope]);
  if (!label) return null;
  return (
    <button
      type="button"
      className="btn-primary"
      aria-haspopup="dialog"
      disabled={action.disabled}
      onClick={() => {
        onClose();
        action.onSelect();
      }}
    >
      <ProjectActionIcon label="Публикация" />
      {label}
    </button>
  );
}
