import { useRef, type CSSProperties, type ReactNode } from 'react';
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

const LEARNING_STATES: Readonly<
  Record<NonNullable<Project['learningWork']>['workflowState'], string>
> = {
  not_applicable: 'Состояние недоступно',
  not_started: 'В работе',
  in_progress: 'В работе',
  submitted: 'Сдано, ждёт проверки',
  waiting_review: 'Сдано, ждёт проверки',
  changes_requested: 'Требуется доработка',
  completed: 'Выполнено',
  invalidated: 'Участие завершено',
  unavailable: 'Состояние недоступно',
};

function ProjectContext({ project, timeLabel }: { project: Project; timeLabel: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const work = project.isLearningWork ? project.learningWork : undefined;
  const source = project.copiedFrom;
  const summary = source
    ? 'Копия · ' + source.author
    : work?.taskTitle
      ? 'Задание · ' + work.taskTitle
      : work?.lessonTitle
        ? 'Урок · ' + work.lessonTitle
        : work?.courseTitle || work?.classroomTitle || 'Сведения об учебной работе';
  return (
    <>
      <button
        type="button"
        className="project-card-context"
        aria-haspopup="dialog"
        title={summary}
        onClick={() => dialog.current?.showModal()}
      >
        {summary}
      </button>
      <dialog className="project-card-info" ref={dialog} aria-label="Сведения о работе">
        <h3>Проект «{project.title}»</h3>
        {project.isLearningWork && <p>Приватный учебный проект</p>}
        {work && (
          <dl>
            {work.classroomTitle && (
              <>
                <dt>Класс</dt>
                <dd>{work.classroomTitle}</dd>
              </>
            )}
            {work.courseTitle && (
              <>
                <dt>Курс</dt>
                <dd>{work.courseTitle}</dd>
              </>
            )}
            {work.lessonTitle && (
              <>
                <dt>Урок</dt>
                <dd>{work.lessonTitle}</dd>
              </>
            )}
            {work.taskTitle && (
              <>
                <dt>Задание</dt>
                <dd>{work.taskTitle}</dd>
              </>
            )}
          </dl>
        )}
        {source && (
          <p className="project-card-origin">
            Копия работы «{source.title}», автор {source.author}
          </p>
        )}
        {timeLabel && <p>Изменён {timeLabel}</p>}
        <button className="btn-secondary" type="button" onClick={() => dialog.current?.close()}>
          Закрыть
        </button>
      </dialog>
    </>
  );
}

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
  const learning = project.isLearningWork === true;
  const work = learning ? project.learningWork : undefined;
  const state =
    work?.collectionState === 'learning_archive'
      ? 'В учебном архиве'
      : work
        ? LEARNING_STATES[work.workflowState]
        : null;
  const hasContext = learning || !!project.copiedFrom;
  const updated = new Date(project.updatedAt);
  const timeLabel =
    customTimeLabel ??
    (Number.isNaN(updated.getTime()) ? '' : shortDate.format(updated).replace(/ г\.$/, ''));
  const badge = learning ? 'learning' : project.isPublished ? 'public' : 'personal';
  const label = learning ? 'Учебная работа' : project.isPublished ? 'Опубликован' : 'Личный';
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
        <span className="project-card-labels">
          <span className={'project-card-kind kind-' + badge}>{label}</span>
          {state && <span className="project-card-learning-state">{state}</span>}
        </span>
        {footerAction && (
          <button
            type="button"
            title={footerAction.label}
            className={
              'project-card-mark project-card-feedback is-action tone-' + (footerTone ?? 'teacher')
            }
            onClick={footerAction.onSelect}
          >
            {footerLabel}
          </button>
        )}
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
              <div className="project-card-heading">
                <h2 className="project-card-title" title={project.title}>
                  {open ? (
                    <PortalLink href={open.href} onNavigate={open.onNavigate}>
                      {project.title}
                    </PortalLink>
                  ) : (
                    project.title
                  )}
                </h2>
                {hasContext && <ProjectContext project={project} timeLabel={timeLabel} />}
              </div>
              {menuItems.length > 0 && <ProjectCardMenu title={project.title} items={menuItems} />}
            </div>
            <div className="project-card-summary">
              {learningCollectionAction ? (
                <button
                  type="button"
                  className="project-card-learning-collection"
                  title={learningCollectionAction.label}
                  aria-label={learningCollectionAction.label}
                  disabled={learningCollectionAction.disabled === true}
                  onClick={learningCollectionAction.onSelect}
                >
                  <span>{learningCollectionAction.label}</span>
                  <span aria-hidden="true">
                    {work?.collectionState === 'learning_archive' ? 'Вернуть' : 'В архив'}
                  </span>
                </button>
              ) : (
                <time
                  className="project-card-time"
                  dateTime={project.updatedAt}
                  title={'Изменён ' + timeLabel}
                >
                  {timeLabel}
                </time>
              )}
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
          </>
        )}
      </div>
    </li>
  );
}
