import { useState } from 'react';
import type { CourseSection } from '../api';
import { LessonBlocks } from './LessonBlocks';
import { PinnedPracticePreview } from './CanonicalPracticePicker';
import { PinnedManualMaterialPreview } from './CanonicalManualMaterialPicker';
import './seat-courses.css';

// One ephemeral rehearsal per author snapshot. No learner, participation or grade API.
export function CourseStudentPreview({
  sections,
  initialLessonId,
}: {
  readonly initialLessonId?: string | null;
  readonly sections: readonly CourseSection[];
}) {
  const lessons = sections.flatMap((section) => section.lessons);
  const [index, setIndex] = useState(() =>
    Math.max(
      0,
      lessons.findIndex((item) => item.id === initialLessonId),
    ),
  );
  const lesson = lessons[index];
  const [done, setDone] = useState<ReadonlySet<string>>(() => new Set());
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const toggle = (key: string) =>
    setDone((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const steps = lessons.map((item) => [
    JSON.stringify([item.id, null]),
    ...item.blocks
      .filter((block) => block.type === 'activity' && !block.hidden)
      .map((block) => JSON.stringify([item.id, block.id])),
  ]);
  const complete = steps.map((keys) => keys.every((key) => done.has(key)));
  const count = complete.filter(Boolean).length;
  if (!lesson) return <p>Нет доступных уроков. Проверьте видимость разделов.</p>;
  const key = JSON.stringify([lesson.id, null]);
  function practice(versionId: string, step: string) {
    return (
      <PinnedPracticePreview
        key={step}
        versionId={versionId}
        renderRehearsal={(preview) => (
          <div className="course-preview-answer">
            {preview.kind === 'essay' && (
              <label>
                Пробный ответ
                <textarea
                  maxLength={8000}
                  value={answers[step] ?? ''}
                  onChange={(event) => setAnswers({ ...answers, [step]: event.target.value })}
                />
              </label>
            )}
            <button
              type="button"
              className="btn-secondary"
              aria-pressed={done.has(step)}
              onClick={() => toggle(step)}
            >
              {done.has(step) ? 'Снять пробную отметку' : 'Отметить практику выполненной в примере'}
            </button>
          </div>
        )}
      />
    );
  }
  return (
    <section className="seat-course-player course-rehearsal" aria-label="Пробное прохождение">
      <p>Пробные ответы исчезнут при выходе. В журнал они не попадут.</p>
      <strong role="status">
        {count === lessons.length
          ? 'Все уроки пройдены в примере'
          : `Пройдено в примере: ${count} из ${lessons.length}`}
      </strong>
      <div className="seat-course-layout">
        <aside aria-label="Содержание курса">
          {sections.map((section) => (
            <section key={section.id}>
              <strong>{section.title}</strong>
              <ol>
                {section.lessons.map((item) => {
                  const position = lessons.indexOf(item);
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        className={index === position ? 'active' : undefined}
                        aria-current={index === position ? 'step' : undefined}
                        onClick={() => setIndex(position)}
                      >
                        <span>{position + 1}</span>
                        <span>
                          {item.title}
                          <small>{complete[position] ? 'Пройдено' : 'Открыть урок'}</small>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ol>
            </section>
          ))}
        </aside>
        <article className="seat-course-lesson" key={lesson.id}>
          <span className="course-eyebrow">
            Урок {index + 1} из {lessons.length}
          </span>
          <h3>{lesson.title}</h3>
          {lesson.summary && <p>{lesson.summary}</p>}
          <LessonBlocks
            blocks={lesson.blocks}
            legacyContent={lesson.content}
            renderMaterial={(block) => (
              <PinnedManualMaterialPreview versionId={block.learningActivityVersionId} />
            )}
            renderActivity={(block) =>
              practice(block.learningActivityVersionId, JSON.stringify([lesson.id, block.id]))
            }
          />
          {lesson.kind === 'material' ? (
            <button
              type="button"
              className="btn-secondary"
              aria-pressed={done.has(key)}
              onClick={() => toggle(key)}
            >
              {done.has(key) ? 'Снять отметку о прочтении' : 'Материал прочитан'}
            </button>
          ) : lesson.learningActivityVersionId ? (
            practice(lesson.learningActivityVersionId, key)
          ) : (
            <p>Для этой практики нужно выбрать опубликованную версию задания.</p>
          )}
          <nav className="seat-course-step-nav" aria-label="Переход между уроками">
            <button
              type="button"
              className="btn-secondary"
              disabled={!index}
              onClick={() => setIndex(index - 1)}
            >
              ← Назад
            </button>
            <span>
              {index + 1} из {lessons.length}
            </span>
            <button
              type="button"
              className="btn-secondary"
              disabled={index + 1 === lessons.length}
              onClick={() => setIndex(index + 1)}
            >
              Далее →
            </button>
          </nav>
        </article>
      </div>
    </section>
  );
}
