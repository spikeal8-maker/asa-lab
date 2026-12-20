import { CourseInsertActions, type CourseSelection } from './CourseInsertActions';
import { useEffect, useState, type JSX } from 'react';
import { api, type AuthoredActivityLearnerPreview } from '../api';
import { TaskBlocks } from './TaskBlocks';

async function loadManual(versionId: string): Promise<AuthoredActivityLearnerPreview> {
  const roots = await api.authoredActivities();
  if (!roots.ok) throw new Error(roots.error.message);
  for (const root of roots.data.items.filter((item) => item.kind === 'manual')) {
    const versions = await api.authorVersions('activity', root.id);
    if (!versions.ok || !versions.data.items.some((version) => version.id === versionId)) continue;
    const preview = await api.previewAuthoredActivityVersion(root.id, versionId);
    if (!preview.ok) throw new Error(preview.error.message);
    if (
      preview.data.source.kind !== 'published' ||
      preview.data.source.id !== versionId ||
      preview.data.moduleKey !== null
    )
      throw new Error('Сервер не подтвердил опубликованную версию материала.');
    return preview.data;
  }
  throw new Error('Закреплённый материал недоступен. Версия не заменена.');
}

export function PinnedManualMaterialPreview({
  versionId,
}: {
  readonly versionId: string;
}): JSX.Element {
  const [preview, setPreview] = useState<AuthoredActivityLearnerPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setPreview(null);
    setError(null);
    void loadManual(versionId).then(
      (value) => {
        if (active) setPreview(value);
      },
      (problem: unknown) => {
        if (active) setError(problem instanceof Error ? problem.message : 'Материал недоступен.');
      },
    );
    return () => {
      active = false;
    };
  }, [versionId]);
  if (error) return <p role="alert">{error}</p>;
  if (!preview) return <p role="status">Загружаем закреплённый материал…</p>;
  return (
    <section className="course-pinned-material" data-testid="course-pinned-material">
      <strong>{preview.assignment.title}</strong>
      <small>Опубликованная версия {preview.source.versionNumber}</small>
      <TaskBlocks blocks={preview.assignment.blocks} />
    </section>
  );
}

export function CanonicalManualMaterialPicker({
  value,
  autoOpen,
  onSelectMany,
  selectionLimit,
  onCancelAutoOpen,
  onChange,
}: CourseSelection & {
  readonly autoOpen?: 'select' | undefined;
  readonly value: string;
  readonly onChange: (versionId: string) => void;
}): JSX.Element {
  const [open, setOpen] = useState(autoOpen === 'select');
  return (
    <div className="course-manual-material-picker">
      {value ? (
        <PinnedManualMaterialPreview versionId={value} />
      ) : (
        <p>Выберите свой опубликованный материал.</p>
      )}
      <button
        type="button"
        className="btn-secondary"
        onClick={() => {
          setOpen(true);
        }}
      >
        {value ? 'Заменить материал' : 'Выбрать материал'}
      </button>
      {open ? (
        <CourseInsertActions
          manual
          selectionLimit={selectionLimit}
          onChange={(id) => {
            onChange(id);
            setOpen(false);
          }}
          onSelectMany={
            onSelectMany
              ? (ids) => {
                  onSelectMany(ids);
                  setOpen(false);
                }
              : undefined
          }
          onClose={() => {
            setOpen(false);
            if (autoOpen === 'select' && !value) onCancelAutoOpen?.();
          }}
        />
      ) : null}
    </div>
  );
}
