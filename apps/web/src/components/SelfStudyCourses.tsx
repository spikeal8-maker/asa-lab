import { useEffect, useRef, useState } from 'react';
import {
  containsPractice,
  selfStudy,
  type ReadingLesson,
  type ReadingPreview,
  type ReadingSummary,
} from '../learning/self-study';
import { AssignmentView } from './AssignmentView';
import { CLASSROOM_AGE_OPTIONS, topicLabel } from './ClassroomFields';
import { LessonBlocks } from './LessonBlocks';
import { PortalLink } from './PortalLink';
import './self-study-courses.css';

const studyIcons = {
  author: 'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21v-1a7 6 0 0 1 7-6h2a7 6 0 0 1 7 6v1',
  version: 'M4 13V4h9l8 8-9 9-8-8Zm6-5a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
  book: 'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14',
  group:
    'M13 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0ZM3 20v-1a6.5 5 0 0 1 13 0v1M16 5a3 3 0 0 1 0 6m2 3a5 5 0 0 1 3 5v1',
  time: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l3 2',
  open: 'M7 10V7a5 5 0 0 1 9.6-2M5 10h14v11H5zM12 14v3',
  tools: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM17 14v6m-3-3h6',
  practice: 'M4 16 16 4q2-2 4 0t0 4L8 20l-5 1 1-5ZM14 6l4 4M4 16l4 4m5 0h8',
  task: 'M9 5H5v16h14V5h-4M9 3h6v4H9zM8.5 14l2.5 2.5 5-6',
  outline: 'M4 5h1m4 0h11M4 12h1m4 0h11M4 19h1m4 0h11',
  section: 'M3 19V5h7l2 3h9v11zM3 11h18',
  video: 'M3 5h18v14H3zM10 9l5 3-5 3z',
  done: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM8 12l3 3 5-6',
};

function StudyIcon({ name }: { name: keyof typeof studyIcons }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      className="study-icon"
      data-icon={name}
      viewBox="0 0 24 24"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={studyIcons[name]} />
    </svg>
  );
}

function lessonIcon(lesson: ReadingLesson) {
  if (lesson.kind === 'assignment') return 'task';
  if (containsPractice(lesson)) return 'practice';
  if (lesson.blocks.some((block) => block.type === 'video' && !block.hidden)) return 'video';
  return 'book';
}

function ReadingProgress({ count, total }: { count: number; total: number }) {
  return total > 0 ? (
    <div className="study-progress">
      <span>
        Материалы изучены · {count} из {total}
      </span>
      <progress max={total} value={count} aria-label="Изучено материалов" />
    </div>
  ) : null;
}

export function SelfStudyCourses(): JSX.Element {
  const [items, setItems] = useState<ReadingSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let current = true;
    setFailed(false);
    void selfStudy.list().then((result) => {
      if (!current) return;
      if (result.ok) setItems(result.data.items);
      else setFailed(true);
    });
    return () => {
      current = false;
    };
  }, [retry]);
  return (
    <section aria-label="Самостоятельное обучение" className="study-shelf">
      <header>
        <h2>
          <StudyIcon name="book" />
          Самостоятельно
        </h2>
        <PortalLink href="/#/knowledge">Выбрать курс в «Знаниях» →</PortalLink>
      </header>
      {failed ? (
        <p role="alert">
          Не удалось загрузить курсы.{' '}
          <button type="button" className="btn-secondary" onClick={() => setRetry((n) => n + 1)}>
            Повторить
          </button>
        </p>
      ) : items === null ? (
        <p role="status">Загружаем курсы…</p>
      ) : items.length === 0 ? (
        <p>Начните открытый курс в «Знаниях». Здесь появится ссылка на последний открытый урок.</p>
      ) : (
        <ul>
          {items.map((item) => (
            <li key={item.courseId}>
              <PortalLink href={'/#/knowledge/' + encodeURIComponent(item.courseId)}>
                <small>
                  Версия {item.versionNumber} ·{' '}
                  {new Date(item.updatedAt).toLocaleDateString('ru-RU')}
                </small>
                <strong>{item.title}</strong>
                {item.lastTitle ? (
                  <span>
                    <StudyIcon name="book" />
                    Последний урок · {item.lastTitle}
                  </span>
                ) : null}
                <ReadingProgress count={item.readCount} total={item.materialCount} />
                <b>Продолжить →</b>
              </PortalLink>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function moduleLabel(key: string) {
  if (key === 'three-d') return '3D-моделирование';
  if (key === 'blocks') return 'Блочное программирование';
  return topicLabel(key);
}

function ReadingPin({
  course,
  id,
  practice,
}: {
  course: ReadingPreview;
  id: string | undefined;
  practice: boolean;
}) {
  const pin = id ? course.pinnedItems?.[id] : undefined;
  if (!pin)
    return (
      <p className="study-note">
        {practice
          ? 'Условия этого задания доступны при выдаче преподавателем.'
          : 'Не удалось открыть вложенный материал. Сообщите автору курса.'}
      </p>
    );
  return (
    <section className={practice ? 'study-pin study-practice' : 'study-pin'}>
      <small>
        <StudyIcon name={practice ? 'practice' : 'book'} />
        {practice ? 'Практика' : 'Материал'}
        {pin.moduleKey ? ' · ' + moduleLabel(pin.moduleKey) : ''}
      </small>
      <h3>{pin.title}</h3>
      <AssignmentView compact assignment={pin} />
      {practice && pin.moduleKey === 'electronics' ? (
        <a className="study-workshop" href="/#/home" target="_blank" rel="noopener noreferrer">
          Открыть мастерскую ↗
        </a>
      ) : null}
    </section>
  );
}

export function KnowledgeReader({
  course,
  courseId,
  onReload,
}: {
  course: ReadingPreview;
  courseId: string;
  onReload: () => void;
}) {
  const lessons = course.sections.flatMap((section) => section.lessons);
  const [study, setStudy] = useState(course.study);
  const [selected, setSelected] = useState(study?.lastLessonId);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [confirmSwitch, setConfirmSwitch] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const index = Math.max(
    0,
    lessons.findIndex((lesson) => lesson.id === selected),
  );
  const lesson = lessons[index];
  const minuteCount = lessons.reduce((n, l) => n + (l.estimatedMinutes ?? 0), 0);
  const age = CLASSROOM_AGE_OPTIONS.find((option) => option.value === course.ageBand)?.label;
  const practice = lessons.some(containsPractice);
  const read = new Set(study?.readLessonIds);
  const modules = [
    ...new Set(
      Object.values(course.pinnedItems ?? {}).flatMap((item) =>
        item.moduleKey ? [moduleLabel(item.moduleKey)] : [],
      ),
    ),
  ];
  const hasUpdate = study?.enrolled && study.latestNumber > course.versionNumber;
  const missingMaterial = lesson?.blocks.some(
    (block) =>
      block.type === 'manual-material' &&
      block.hidden !== true &&
      !course.pinnedItems?.[block.learningActivityVersionId],
  );
  async function start(upgrade = false) {
    if (!course.versionId || saving || !study?.canEnroll) return;
    setSaving(true);
    setError('');
    const result = upgrade
      ? await selfStudy.start(courseId, study.latestId, course.versionId)
      : await selfStudy.start(courseId, course.versionId);
    if (result.ok) {
      if (upgrade) {
        onReload();
        return;
      }
      setStudy({ ...study, ...result.data, enrolled: true });
      setSelected(result.data.lastLessonId);
      setOutlineOpen(false);
      title.current?.focus();
    } else
      setError(
        result.status === 409
          ? result.error.message
          : 'Не удалось записаться. Проверьте подключение и повторите попытку.',
      );
    setSaving(false);
  }
  async function open(target: ReadingLesson, markRead = false) {
    if (saving) return;
    if (study?.enrolled && course.versionId) {
      setSaving(true);
      setError('');
      const result = await selfStudy.bookmark(courseId, course.versionId, target.id, markRead);
      setSaving(false);
      if (!result.ok) {
        setError(
          result.status === 409
            ? result.error.message
            : 'Изменения не сохранились. Проверьте подключение и повторите попытку.',
        );
        return;
      }
      setStudy({ ...study, ...result.data });
    }
    setSelected(target.id);
    if (!markRead) {
      setOutlineOpen(false);
      title.current?.focus();
    }
  }
  if (!lesson && hasUpdate)
    return (
      <section className="study-update">
        <p>
          Прежняя версия курса снята с публикации. Ваши отметки сохранены в истории. В исправленной
          версии чтение начнётся с первого урока.
        </p>
        <button
          type="button"
          className="btn-primary"
          disabled={saving}
          onClick={() => void start(true)}
        >
          Перейти к версии {study.latestNumber}
        </button>
        {error && <p role="alert">{error}</p>}
      </section>
    );
  if (!lesson) return <p>В опубликованной версии нет доступных уроков.</p>;
  const previous = lessons[index - 1],
    next = lessons[index + 1];
  return (
    <div className="study-reader">
      <section className="study-heading" aria-label="О курсе">
        <div>
          <div className="study-facts">
            {course.authorName ? (
              <strong>
                <StudyIcon name="author" />
                {course.authorName}
              </strong>
            ) : null}
            <span>
              <StudyIcon name="version" />
              Версия {course.versionNumber}
            </span>
            <span>
              <StudyIcon name="book" />
              Уроков · {lessons.length}
            </span>
            {age ? (
              <span>
                <StudyIcon name="group" />
                {age}
              </span>
            ) : null}
            {minuteCount ? (
              <span>
                <StudyIcon name="time" />
                {lessons.every((l) => l.estimatedMinutes) ? 'Около' : 'От'} {minuteCount} мин
              </span>
            ) : null}
            {study?.canEnroll && !study.enrolled ? (
              <span>
                <StudyIcon name="open" />
                Бесплатно · в своём темпе
              </span>
            ) : null}
          </div>
          {modules.length ? (
            <p>
              <StudyIcon name="tools" />
              Инструменты · {modules.join(', ')}
            </p>
          ) : null}
          {practice && !study?.isAuthor && (
            <p>
              <StudyIcon name="practice" />
              Практика для самопроверки, без оценки.
            </p>
          )}
          {study?.isAuthor ? (
            <p>
              Ваш курс в «Знаниях».{' '}
              {study.enrollmentOpen ? 'Бесплатная запись открыта.' : 'Запись закрыта.'}
            </p>
          ) : study?.enrollmentOpen === false && !study.enrolled ? (
            <p>Запись закрыта. Материалы доступны для просмотра.</p>
          ) : study && !study.canEnroll ? (
            <p>Вы можете смотреть уроки. Чтобы сохранять прогресс, войдите в личный аккаунт.</p>
          ) : null}
        </div>
        {study?.enrolled ? (
          <div className="study-status">
            <ReadingProgress count={read.size} total={study.readableIds.length} />
            <PortalLink href="/#/learning?view=self">Моё обучение →</PortalLink>
          </div>
        ) : study?.canEnroll && course.versionId ? (
          <button
            type="button"
            className="btn-primary"
            disabled={saving}
            onClick={() => void start()}
          >
            <StudyIcon name="book" />
            Начать курс
          </button>
        ) : null}
      </section>
      {hasUpdate ? (
        <section className="study-update">
          <p>
            Доступна версия {study.latestNumber}. При переходе чтение начнётся с первого урока.
            Отметки прошлой версии не переносятся.
          </p>
          {confirmSwitch ? (
            <div className="study-actions">
              <button
                type="button"
                className="btn-primary"
                disabled={saving}
                onClick={() => void start(true)}
              >
                Перейти и начать заново
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={saving}
                onClick={() => setConfirmSwitch(false)}
              >
                Остаться на версии {course.versionNumber}
              </button>
            </div>
          ) : (
            <button type="button" className="btn-secondary" onClick={() => setConfirmSwitch(true)}>
              Сменить версию
            </button>
          )}
        </section>
      ) : null}
      {error ? (
        <p role="alert" className="study-error">
          {error}{' '}
          <button type="button" className="btn-secondary" onClick={onReload}>
            Обновить
          </button>
        </p>
      ) : null}
      <div className="study-layout">
        <button
          type="button"
          className="study-outline-toggle"
          aria-expanded={outlineOpen}
          aria-controls="study-course-outline"
          onClick={() => setOutlineOpen(!outlineOpen)}
        >
          <StudyIcon name="outline" />
          {outlineOpen ? 'Скрыть программу' : 'Программа курса'} · {index + 1} из {lessons.length}
        </button>
        <nav aria-label="Программа курса" id="study-course-outline">
          <h2>
            <StudyIcon name="outline" />
            Программа
          </h2>
          {course.sections.map((section) => (
            <section key={section.id}>
              <h3>
                <StudyIcon name="section" />
                {section.title}
              </h3>
              {section.summary ? <p>{section.summary}</p> : null}
              {section.lessons.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  disabled={saving}
                  aria-current={lesson.id === entry.id ? 'step' : undefined}
                  onClick={() => void open(entry)}
                >
                  <StudyIcon name={read.has(entry.id) ? 'done' : lessonIcon(entry)} />
                  <strong>{entry.title}</strong>
                  <small>
                    {read.has(entry.id)
                      ? 'Материал изучен'
                      : entry.kind === 'assignment'
                        ? 'Задание'
                        : 'Материал'}
                    {entry.kind !== 'assignment' && containsPractice(entry) ? ' · Практика' : ''}
                    {entry.estimatedMinutes ? ' · ' + entry.estimatedMinutes + ' мин' : ''}
                  </small>
                </button>
              ))}
            </section>
          ))}
        </nav>
        <article aria-busy={saving}>
          <small>
            <StudyIcon name={lessonIcon(lesson)} />
            {study?.enrolled ? 'Урок' : 'Просмотр'} {index + 1} из {lessons.length}
          </small>
          <h2 ref={title} tabIndex={-1}>
            {lesson.title}
          </h2>
          {lesson.summary ? <p>{lesson.summary}</p> : null}
          <LessonBlocks
            key={lesson.id}
            blocks={lesson.blocks}
            legacyContent={lesson.content}
            mediaScopeKey={courseId + '-' + lesson.id}
            renderActivity={(block) => (
              <ReadingPin course={course} id={block.learningActivityVersionId} practice />
            )}
            renderMaterial={(block) => (
              <ReadingPin course={course} id={block.learningActivityVersionId} practice={false} />
            )}
          />
          {lesson.kind === 'assignment' || lesson.learningActivityVersionId ? (
            <ReadingPin
              key={lesson.id + '-root'}
              course={course}
              id={lesson.learningActivityVersionId}
              practice
            />
          ) : null}
          <div className="study-actions">
            {previous ? (
              <button
                type="button"
                className="btn-secondary"
                disabled={saving}
                onClick={() => void open(previous)}
              >
                ← Назад
              </button>
            ) : null}
            {study?.enrolled && study.readableIds.includes(lesson.id) && !missingMaterial ? (
              read.has(lesson.id) ? (
                <strong role="status">
                  <StudyIcon name="done" />
                  Материал изучен
                </strong>
              ) : (
                <button
                  type="button"
                  className="btn-primary"
                  disabled={saving}
                  onClick={() => void open(lesson, true)}
                >
                  <StudyIcon name="done" />
                  Материал изучен
                </button>
              )
            ) : null}
            {next ? (
              <button
                type="button"
                className="btn-secondary"
                disabled={saving}
                onClick={() => void open(next)}
              >
                Следующий урок →
              </button>
            ) : null}
          </div>
          {study?.enrolled && read.size === study.readableIds.length && read.size > 0 ? (
            <p role="status" className="study-note">
              Все материалы изучены.{practice ? ' Практика не оценивалась.' : ''}
            </p>
          ) : null}
        </article>
      </div>
    </div>
  );
}
