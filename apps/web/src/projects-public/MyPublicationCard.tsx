import { useState } from 'react';
import { api } from '../api';
import { PortalLink } from '../components/PortalLink';
import type { ProjectCardMenuItem } from '../modules/ProjectCard';
import { ProjectCardMenu } from '../modules/ProjectCardMenu';
import { ProjectModuleIcon } from '../modules/ProjectModuleIcon';
import type { MyPublication } from './api';
import { publicationHref, publicModuleName } from './presentation';
import { PublicationPreview } from './PublicationPreview';
import { PublicationDialog } from './PublicationCardEditor';
import '../modules/project-card.css';

// A public revision may still exist after the private row leaves the seven-day trash list.
function RestoreSource({ projectId, onRestored }: { projectId: string; onRestored: () => void }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function restore() {
    setBusy(true);
    setFailed(false);
    const result = await api.changeProjectStatus(projectId, 'active').catch(() => null);
    setBusy(false);
    if (
      result?.ok &&
      result.data.project?.id === projectId &&
      result.data.project.status === 'active'
    ) {
      onRestored();
    } else {
      setFailed(true);
    }
  }
  return (
    <>
      <button
        type="button"
        className="project-card-context publication-restore-source"
        disabled={busy}
        onClick={() => void restore()}
      >
        {busy ? 'Восстанавливаем…' : 'Восстановить проект'}
      </button>
      {failed && (
        <span className="publication-restore-error" role="alert">
          Не удалось восстановить проект. Повторите попытку.
        </span>
      )}
    </>
  );
}

export function MyPublicationCard({
  item,
  inline,
  loading,
  onEdit,
  onWithdraw,
  onRestored,
}: {
  readonly item: MyPublication;
  readonly inline: boolean;
  readonly loading: boolean;
  readonly onEdit: () => void;
  readonly onWithdraw: () => void;
  readonly onRestored: () => void;
}) {
  const [details, setDetails] = useState(false);
  const Title = inline ? 'h2' : 'h3';
  const active = !item.removed && item.state === 'public';
  const visible = active && !item.hidden && !!item.publicPath;
  const href = publicationHref(item.publicationId);
  const moduleName = publicModuleName(item.moduleKey);
  const trashed = active && item.sourceStatus === 'trashed';
  const status = visible
    ? 'В каталоге'
    : item.removed
      ? 'Публикация удалена администратором'
      : item.hidden
        ? 'Скрыта модератором'
        : 'Доступ ограничен';
  const actions: ProjectCardMenuItem[] = [];
  if (active && item.canEdit)
    actions.push({ label: 'Изменить карточку', disabled: loading, onSelect: onEdit });
  if (active)
    actions.push({
      label: 'Снять с публикации',
      danger: true,
      disabled: loading,
      onSelect: onWithdraw,
    });

  return (
    <li className="project-card" data-testid="my-publication-card">
      <div className="project-card-frame">
        <span className="project-card-labels">
          <span
            className={
              visible ? 'project-card-kind kind-public' : 'project-card-kind kind-restricted'
            }
          >
            {status}
          </span>
          {trashed && <span className="project-card-learning-state">Проект в корзине</span>}
        </span>
        <span className="project-card-module-icon" title={moduleName}>
          <ProjectModuleIcon moduleKey={item.moduleKey} size={24} />
        </span>
        {visible ? (
          <PortalLink
            className="project-card-surface"
            href={href}
            aria-label={`Открыть публикацию «${item.title}»`}
          >
            {/* Use the public revision for the image and the interactive 3D source.
                A newer private snapshot may already exist, or the source may be in trash. */}
            <PublicationPreview
              key={item.revisionId}
              publication={{
                ...item,
                preview: {
                  url:
                    '/api/public-projects/' +
                    encodeURIComponent(item.publicationId) +
                    '/image?revision=' +
                    encodeURIComponent(item.revisionId),
                },
              }}
            />
          </PortalLink>
        ) : (
          <div className="project-card-surface publication-unavailable">
            {item.removed && item.reason ? (
              <span>Комментарий модератора — {item.reason}</span>
            ) : (
              <>
                <ProjectModuleIcon moduleKey={item.moduleKey} size={44} />
                <span>Предпросмотр недоступен</span>
              </>
            )}
          </div>
        )}
      </div>
      <div className="project-card-body">
        <div className="project-card-caption">
          <div className="project-card-heading">
            <Title className="project-card-title" title={item.title}>
              {visible ? <PortalLink href={href}>{item.title}</PortalLink> : item.title}
            </Title>
            {trashed && <RestoreSource projectId={item.projectId} onRestored={onRestored} />}
          </div>
          {actions.length > 0 && <ProjectCardMenu title={item.title} items={actions} />}
        </div>
        <div className="project-card-summary">
          {visible && (!item.canEdit || item.reason) ? (
            <button type="button" className="project-card-context" onClick={() => setDetails(true)}>
              {item.reason ? 'Комментарий' : 'Согласование'}
            </button>
          ) : (
            <span
              className="project-card-time"
              title={`${moduleName} · Версия ${item.versionNo} · Публикация ${item.revisionNo}`}
            >
              Версия {item.versionNo}
            </span>
          )}
          {item.removed ? null : visible ? (
            <PortalLink href={href} className="project-card-primary">
              Открыть
            </PortalLink>
          ) : (
            <button type="button" className="project-card-primary" onClick={() => setDetails(true)}>
              Подробнее
            </button>
          )}
        </div>
      </div>
      {details && (
        <PublicationDialog title={item.title} busy={false} onClose={() => setDetails(false)}>
          <p>{status}</p>
          <p>
            {moduleName} · Версия {item.versionNo} · Публикация {item.revisionNo}
          </p>
          {item.reason && <p>Комментарий модератора — {item.reason}</p>}
          {active && item.sourceStatus === 'archived' && (
            <p>Проект в архиве. Восстановите его в разделе «Мои проекты», чтобы заменить версию.</p>
          )}
          {visible && !item.canEdit && (
            <p>
              Прямое редактирование карточки недоступно. Для ученических работ изменения проходят
              согласование.
            </p>
          )}
        </PublicationDialog>
      )}
    </li>
  );
}
