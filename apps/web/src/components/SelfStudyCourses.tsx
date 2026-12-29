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
        <h2>Самостоятельно</h2>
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
                {item.lastTitle ? <span>Последний урок · {item.lastTitle}</span> : null}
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
            {course.authorName ? <strong>{course.authorName}</strong> : null}
            <span>Версия {course.versionNumber}</span>
            <span>Уроков · {lessons.length}</span>
            {age ? <span>{age}</span> : null}
            {minuteCount ? (
              <span>
                {lessons.every((l) => l.estimatedMinutes) ? 'Около' : 'От'} {minuteCount} мин
              </span>
            ) : null}
            {study?.canEnroll && !study.enrolled ? <span>Бесплатно · в своём темпе</span> : null}
          </div>
          {modules.length ? <p>Инструменты · {modules.join(', ')}</p> : null}
          {practice && !study?.isAuthor && <p>Практика для самопроверки, без оценки.</p>}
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
          {outlineOpen ? 'Скрыть программу' : 'Программа курса'} · {index + 1} из {lessons.length}
        </button>
        <nav aria-label="Программа курса" id="study-course-outline">
          <h2>Программа</h2>
          {course.sections.map((section) => (
            <section key={section.id}>
              <h3>{section.title}</h3>
              {section.summary ? <p>{section.summary}</p> : null}
              {section.lessons.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  disabled={saving}
                  aria-current={lesson.id === entry.id ? 'step' : undefined}
                  onClick={() => void open(entry)}
                >
                  <strong>{entry.title}</strong>
                  <small>
                    {read.has(entry.id)
                      ? '✓ Материал изучен'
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
                <strong role="status">✓ Материал изучен</strong>
              ) : (
                <button
                  type="button"
                  className="btn-primary"
                  disabled={saving}
                  onClick={() => void open(lesson, true)}
                >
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
