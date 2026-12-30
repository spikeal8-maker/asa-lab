import { useId, useState, type ReactNode } from 'react';
import type { ProjectCardUsage } from '../api';
import { ProjectModuleIcon } from '../modules/ProjectModuleIcon';
import { PortalLink } from './PortalLink';
import { useSchoolTime } from './school-time';
import { WorkSnapshot } from './WorkPreview';
import './classroom-work-card.css';

type EditorAction = { readonly href?: string; readonly onOpen: () => void };

function activeDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isSafeInteger(seconds) || seconds < 0) return '—';
  if (seconds > 0 && seconds < 60) return '<1 мин';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return String(minutes) + ' мин';
  const hours = String(Math.floor(minutes / 60)) + ' ч';
  return minutes % 60 === 0 ? hours : hours + ' ' + String(minutes % 60) + ' мин';
}

export function ClassroomWorkCard({
  projectId,
  title,
  learner,
  classroom,
  moduleKey,
  moduleLabel,
  status,
  archived,
  createdAt,
  updatedAt,
  usage,
  revision,
  refresh,
  snapshotUrl,
  fallback,
  onPreview,
  editor,
}: {
  readonly projectId: string;
  readonly title: string;
  readonly learner?: string | undefined;
  readonly classroom?: string | undefined;
  readonly moduleKey: string;
  readonly moduleLabel: string;
  readonly status?: ReactNode;
  readonly archived?: boolean | undefined;
  readonly createdAt?: string | undefined;
  readonly updatedAt: string;
  readonly usage?: ProjectCardUsage | undefined;
  readonly revision?: number | null | undefined;
  readonly refresh?: number | undefined;
  readonly snapshotUrl?: string | null | undefined;
  readonly fallback?: ReactNode;
  readonly onPreview: () => void;
  readonly editor?: EditorAction | undefined;
}): JSX.Element {
  const editorLabel = 'Открыть в редакторе: ' + title;
  const previewId = useId();
  const person = [learner, classroom].filter(Boolean).join(' · ');
  const previewLabel = 'Предпросмотр работы ' + title + (person ? ', ' + person : '');
  const time = useSchoolTime();
  const [failedSnapshot, setFailedSnapshot] = useState<string | null>(null);
  const empty = fallback ?? <span>Без снимка</span>;
  const count = usage?.openCount;
  const openings = count != null && Number.isSafeInteger(count) && count >= 0 ? count : '—';
  const badges =
    status || archived ? (
      <span className="classroom-work-card-meta">
        {status}
        {archived ? <span>Архив</span> : null}
      </span>
    ) : null;
  const caption = (
    <>
      <span className="classroom-work-card-title">
        <strong title={title}>{title}</strong>
        {person ? (
          <span className="classroom-work-card-person" title={person}>
            {learner ? <span>{learner}</span> : null}
            {learner && classroom ? ' · ' : null}
            {classroom ? <span>{classroom}</span> : null}
          </span>
        ) : null}
        {!editor ? badges : null}
      </span>
      <span className="classroom-work-card-details" id={previewId + '-details'}>
        <span title={time.date(createdAt)}>
          Создан <time dateTime={createdAt}>{time.shortDate(createdAt)}</time>
        </span>
        <span title={time.date(updatedAt)}>
          Изменён <time dateTime={updatedAt}>{time.shortDate(updatedAt)}</time>
        </span>
        <span title="Открытия редактора автором">
          Открытий <span>{openings}</span>
        </span>
        <span title="Активное время автора за все сеансы">
          Время <span>{activeDuration(usage?.activeSeconds)}</span>
        </span>
      </span>
    </>
  );
  return (
    <li
      className={editor ? 'classroom-work-card has-editor' : 'classroom-work-card'}
      data-project-id={projectId}
    >
      <button
        id={previewId}
        aria-describedby={previewId + '-details'}
        type="button"
        className="classroom-work-card-preview"
        aria-label={previewLabel}
        aria-haspopup="dialog"
        onClick={onPreview}
      >
        <span className="classroom-work-card-picture">
          {snapshotUrl === undefined ? (
            <WorkSnapshot
              projectId={projectId}
              revision={revision}
              refresh={refresh}
              alt=""
              lazy
              fallback={empty}
            />
          ) : snapshotUrl && failedSnapshot !== snapshotUrl ? (
            <img
              src={snapshotUrl}
              alt=""
              loading="lazy"
              decoding="async"
              onError={() => setFailedSnapshot(snapshotUrl)}
            />
          ) : (
            empty
          )}
          {editor ? badges : null}
        </span>
        {!editor ? caption : null}
      </button>
      {editor ? (
        <label className="classroom-work-card-caption" htmlFor={previewId}>
          {caption}
        </label>
      ) : null}
      <span
        className="classroom-work-card-module"
        role="img"
        aria-label={moduleLabel}
        title={moduleLabel}
      >
        <ProjectModuleIcon moduleKey={moduleKey} size={22} />
      </span>
      {editor?.href ? (
        <PortalLink
          className="classroom-work-card-editor"
          aria-label={editorLabel}
          href={editor.href}
          onNavigate={editor.onOpen}
        >
          Открыть в редакторе
        </PortalLink>
      ) : editor ? (
        <button
          className="classroom-work-card-editor"
          type="button"
          aria-label={editorLabel}
          onClick={editor.onOpen}
        >
          Открыть в редакторе
        </button>
      ) : null}
    </li>
  );
}
