import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { ProjectPreviewDialog } from '../modules/ProjectPlaybackStage';
import { publicModuleName } from '../projects-public/presentation';
import { crmApi, type CrmSubject, type CrmDocument } from './crm-user-api';
import { CrmInfo } from './CrmIcons';
import './crm-project-preview.css';

// Only use the document returned by the scoped CRM read. Never request the
// current editor document or a fresh image for a historical version.
const ScratchPlayer = lazy(() =>
  import('../projects-public/PublicScratchPlayer').then((m) => ({
    default: m.PublicScratchPlayer,
  })),
);
const SavedViewer = lazy(() =>
  import('../components/ClassroomSubmittedProjectPreview')
    .then((m) => ({ default: m.FreeProjectPreview }))
    .catch(() => ({ default: ({ snapshot }: { snapshot: ReactNode }) => <>{snapshot}</> })),
);

export function CrmProjectPreview({
  subject,
  projectId,
  versionId,
  onClose,
  onAccessDenied,
}: {
  subject: CrmSubject;
  projectId: string;
  versionId?: string | undefined;
  onClose: () => void;
  onAccessDenied: () => void;
}) {
  const [value, setValue] = useState<CrmDocument | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const denied = useRef(onAccessDenied);
  useEffect(() => {
    denied.current = onAccessDenied;
  }, [onAccessDenied]);
  const { kind, targetId, classroomId } = subject;
  useEffect(() => {
    let active = true;
    setError(null);
    const failed = 'Не удалось получить выбранную версию проекта.';
    void crmApi
      .project({ kind, targetId, classroomId }, projectId, versionId)
      .then((result) => {
        if (!active) return;
        if (!result.ok) {
          if (result.status === 401 || result.status === 403) {
            denied.current();
            return;
          }
          setError(result.error.message || failed);
          return;
        }
        const data = result.data;
        if (
          data?.projectId !== projectId ||
          data.source !== (versionId ? 'saved_version' : 'draft') ||
          !Number.isSafeInteger(data.revision) ||
          data.revision < 1 ||
          typeof data.module !== 'string' ||
          typeof data.title !== 'string'
        ) {
          setError(failed);
          return;
        }
        setValue(data);
      })
      .catch(() => {
        if (active) setError(failed);
      });
    return () => {
      active = false;
    };
  }, [kind, targetId, classroomId, projectId, versionId, attempt]);

  return (
    <ProjectPreviewDialog
      topLayer
      label="Просмотр проекта"
      title={value?.title || 'Просмотр проекта'}
      byline={
        value && (
          <>
            {publicModuleName(value.module)} ·{' '}
            {value.source === 'saved_version' ? 'Сохранённая версия' : 'Черновик'} {value.revision}{' '}
            · Только просмотр
          </>
        )
      }
      onClose={onClose}
    >
      {value ? (
        <CrmDocumentView value={value} subject={subject} versionId={versionId} />
      ) : error ? (
        <div role="alert">
          <p>{error}</p>
          <button type="button" className="btn-secondary" onClick={() => setAttempt((n) => n + 1)}>
            Повторить
          </button>
        </div>
      ) : (
        <p role="status">Загружаем проект…</p>
      )}
    </ProjectPreviewDialog>
  );
}

type SceneProps = { value: CrmDocument; subject?: CrmSubject; versionId?: string | undefined };
function CrmSavedScene({ value, subject, versionId }: SceneProps) {
  const [failed, setFailed] = useState(false);
  const { module: moduleKey, projectId, revision, document, preview } = value;
  const snapshot =
    !failed &&
    value.source === 'draft' &&
    preview?.revision === revision &&
    typeof preview.dataUrl === 'string' &&
    /^data:image\/(?:png|jpeg|webp);base64,/i.test(preview.dataUrl) ? (
      <img
        className="crm-project-preview"
        src={preview.dataUrl}
        alt={'Сохранённый вид проекта «' + value.title + '»'}
        onError={() => setFailed(true)}
      />
    ) : (
      <p className="crm-project-no-image">Для этой версии изображение не сохранено.</p>
    );
  if (moduleKey === 'blocks' && subject && (value.source === 'draft' || versionId)) {
    return (
      <Suspense fallback={<p role="status">Загружаем Scratch…</p>}>
        <ScratchPlayer
          key={projectId + ':' + revision}
          publicationId={projectId}
          revisionId={versionId ?? projectId}
          review={{
            role: 'crm',
            kind: subject.kind,
            targetId: subject.targetId,
            classroomId: subject.classroomId ?? null,
            versionId: versionId ?? null,
            sourceRevision: revision,
          }}
          onUnavailable={() => {}}
          fallback={snapshot}
        />
      </Suspense>
    );
  }
  if (
    moduleKey !== 'cad' &&
    moduleKey !== 'three-d' &&
    moduleKey !== 'electronics' &&
    moduleKey !== 'robotics'
  )
    return snapshot;
  return (
    <Suspense fallback={<p role="status">Открываем просмотр…</p>}>
      <SavedViewer
        project={{
          projectId,
          moduleKey,
          revision,
          document,
          preview: null,
          ...(moduleKey === 'electronics' && value.electronicsSimulation
            ? { electronicsSimulation: value.electronicsSimulation }
            : {}),
        }}
        snapshot={snapshot}
      />
    </Suspense>
  );
}

function CrmProjectData({ value }: { value: CrmDocument }) {
  const root =
    value.document && typeof value.document === 'object'
      ? (value.document as Record<string, unknown>)
      : null;
  const sections = root
    ? Object.entries(root)
        .slice(0, 12)
        .map(([name, data]) => ({
          name,
          count: Array.isArray(data)
            ? `${data.length} элементов`
            : data && typeof data === 'object'
              ? `${Object.keys(data).length} полей`
              : typeof data,
        }))
    : [];
  return (
    <div className="crm-project-data">
      {sections.length ? (
        <dl>
          {sections.map((section) => (
            <div key={section.name}>
              <dt>{section.name}</dt>
              <dd>{section.count}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      <pre className="crm-document">{JSON.stringify(value.document, null, 2)}</pre>
    </div>
  );
}

export function CrmDocumentView({ value, subject, versionId }: SceneProps) {
  function download() {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(value.document, null, 2)], { type: 'application/json' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = `project-${value.projectId}-revision-${value.revision}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <section className="crm-project-content" aria-label="Сохранённые данные проекта">
      <CrmSavedScene value={value} {...(subject ? { subject } : {})} versionId={versionId} />
      <div className="crm-project-info">
        <span>
          Сохранено{' '}
          <time dateTime={value.updatedAt}>
            {new Date(value.updatedAt).toLocaleString('ru-RU')}
          </time>
        </span>
        <div className="crm-project-data-actions">
          <button type="button" className="btn-secondary" onClick={download}>
            Скачать документ JSON
          </button>
          <CrmInfo title="Полные данные проекта — только просмотр" wide>
            <CrmProjectData value={value} />
          </CrmInfo>
        </div>
      </div>
    </section>
  );
}
