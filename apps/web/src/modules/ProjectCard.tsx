import type { CSSProperties, ReactNode } from 'react';
import type { ModuleSummary, Project } from '../api';
import { PortalLink } from '../components/PortalLink';
import { ProjectCardMenu } from './ProjectCardMenu';
import { ModuleGlyph, moduleAccent } from './ModuleGlyph';
import { ProjectPreview } from './ProjectPreviewFigure';
import { ProjectLibraryIcon } from './ProjectLibraryIcon';
import { ProjectModuleIcon } from './ProjectModuleIcon';
import { ProjectCover } from './OwnProjectPreview';
import './project-card.css';

const shortDate = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

export interface ProjectCardMenuItem {
  readonly action?: 'publication';
  readonly label: string;
  readonly onSelect: () => void;
  readonly disabled?: boolean;
  readonly danger?: boolean;
}

export interface ProjectCardOpen {
  readonly href: string;
  readonly onNavigate: () => void;
}

export function ProjectCard({
  className,
  project,
  module,
  timeLabel: customTimeLabel,
  showLearningBadge = false,
  learningDetail,
  learningStateLabel,
  learningCollectionAction,
  footerLabel,
  footerTone,
  footerAction,
  open,
  primaryLabel,
  primaryAction,
  menuItems = [],
  editing,
}: {
  readonly className?: string;
  readonly project: Project;
  readonly module?: ModuleSummary | undefined;
  readonly timeLabel?: string;
  readonly showLearningBadge?: boolean;
  readonly learningDetail?: string | undefined;
  readonly learningStateLabel?: string | undefined;
  readonly learningCollectionAction?: ProjectCardMenuItem | undefined;
  readonly footerLabel: string;
  /**
   * Turns the footer line into a coloured mark. A teacher's verdict has to be
   * legible from across a grid of thirty cards; grey body text is not.
   */
  readonly footerTone?: 'excellent' | 'good' | 'progress' | 'redo' | 'teacher' | undefined;
  /** Makes the mark a button — used where the verdict has a note behind it. */
  readonly footerAction?: { readonly label: string; readonly onSelect: () => void } | undefined;
  /** Present while the project can be opened in its editor. */
  readonly open?: ProjectCardOpen | undefined;
  readonly primaryLabel?: string;
  /** Used instead of the editor link — an archived project is restored, not edited. */
  readonly primaryAction?: ProjectCardMenuItem | undefined;
  readonly menuItems?: readonly ProjectCardMenuItem[];
  /** Replaces the title and date while the project is being renamed. */
  readonly editing?: ReactNode;
}): JSX.Element {
  const subject = module?.displayName ?? project.moduleKey;
  const learning = showLearningBadge || project.isLearningWork === true;
  const updated = new Date(project.updatedAt);
  const timeLabel =
    customTimeLabel ??
    (Number.isNaN(updated.getTime()) ? '' : shortDate.format(updated).replace(/ г\.$/, ''));
  const badge = project.isPublished ? 'public' : learning ? 'learning' : 'personal';
  const label = project.isPublished ? 'Опубликован' : learning ? 'Учебная работа' : 'Личный';
  const actionLabel =
    primaryLabel ??
    (learning
      ? project.learningWork?.allowedActions?.continue === true
        ? 'Продолжить'
        : 'Посмотреть'
      : project.moduleKey === 'three-d'
        ? 'Открыть'
        : 'Изменить');

  const preview = (
    <ProjectPreview
      project={project}
      module={module}
      fallback={
        <span className="project-card-glyph">
          {module ? (
            <ModuleGlyph module={module} size={56} />
          ) : (
            <span className="project-card-unknown" aria-hidden="true">
              ?
            </span>
          )}
        </span>
      }
    />
  );

  return (
    <li
      className={`project-card${className ? ` ${className}` : ''}`}
      style={{ '--module-accent': moduleAccent(project.moduleKey) } as CSSProperties}
      data-testid="project-card"
    >
      <div className="project-card-frame">
        <span className={'project-card-kind kind-' + badge}>
          <ProjectLibraryIcon name={badge} size={13} />
          {label}
        </span>
        {[
          'three-d',
          'electronics',
          'blocks',
          'robotics',
          'ai',
          'cad',
          'drawing',
          'vector',
          'programming',
        ].includes(project.moduleKey) ? (
          <span className="project-card-module-icon" title={subject}>
            <ProjectModuleIcon moduleKey={project.moduleKey} size={24} />
          </span>
        ) : null}
        {open ? (
          <ProjectCover
            project={project}
            className="project-card-surface"
            editor={open}
            publication={menuItems.find((item) => item.action === 'publication')}
            hideViewIcon
            redundantEditorLink
          >
            {preview}
          </ProjectCover>
        ) : (
          <div className="project-card-surface">{preview}</div>
        )}
      </div>
      <div className="project-card-body">
        {editing ?? (
          <>
            <div className="project-card-caption">
              <h2 className="project-card-title" title={project.title}>
                {open ? (
                  <PortalLink href={open.href} onNavigate={open.onNavigate}>
                    {project.title}
                  </PortalLink>
                ) : (
                  project.title
                )}
              </h2>
              {menuItems.length > 0 && <ProjectCardMenu title={project.title} items={menuItems} />}
            </div>
            <div className="project-card-summary">
              <time
                className="project-card-time"
                dateTime={project.updatedAt}
                title={'Изменён ' + timeLabel}
              >
                {timeLabel}
              </time>
              {open ? (
                <PortalLink
                  className="project-card-primary"
                  href={open.href}
                  onNavigate={open.onNavigate}
                >
                  {actionLabel === 'Изменить' && <ProjectLibraryIcon name="edit" size={14} />}
                  {actionLabel}
                </PortalLink>
              ) : null}
              {primaryAction ? (
                <button
                  type="button"
                  className="project-card-primary"
                  disabled={primaryAction.disabled === true}
                  onClick={primaryAction.onSelect}
                >
                  {primaryAction.label}
                </button>
              ) : null}
            </div>
            {showLearningBadge ? (
              <div className="project-card-learning">
                {learningDetail ? (
                  <p className="project-card-learning-detail">{learningDetail}</p>
                ) : null}
                {learningStateLabel ? (
                  <p className="project-card-learning-state">{learningStateLabel}</p>
                ) : null}
                {learningCollectionAction ? (
                  <button
                    type="button"
                    className="project-card-learning-collection"
                    disabled={learningCollectionAction.disabled === true}
                    onClick={learningCollectionAction.onSelect}
                  >
                    {learningCollectionAction.label}
                  </button>
                ) : null}
              </div>
            ) : null}
            {/* Where it came from, when it was taken from the gallery. Set once
                at copy time and never removable, so a borrowed model cannot be
                handed in as one's own — the teacher reads it on the same card. */}
            {project.copiedFrom ? (
              <p
                className="project-card-origin"
                title={`Скопировано из «${project.copiedFrom.title}»`}
              >
                Копия работы «{project.copiedFrom.title}», автор {project.copiedFrom.author}
              </p>
            ) : null}
          </>
        )}
        <p
          className={`project-card-footer${!footerTone && !footerAction && (!footerLabel || footerLabel === 'Личный проект') ? ' is-redundant' : ''}`}
        >
          {/* When the mark leads somewhere — a teacher's note behind a verdict —
              it is a button. A learner should not have to find a hover menu to
              read why they got "Нужно доделать". */}
          {footerAction ? (
            <button
              type="button"
              className={`project-card-mark is-action tone-${footerTone ?? 'teacher'}`}
              onClick={footerAction.onSelect}
            >
              {footerLabel}
            </button>
          ) : (
            <span className={footerTone ? `project-card-mark tone-${footerTone}` : undefined}>
              {footerLabel}
            </span>
          )}
        </p>
      </div>
    </li>
  );
}
