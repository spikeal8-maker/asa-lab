import { useState } from 'react';
import type { AuthoredActivityDraft } from '../api';
import {
  responseNames,
  taskTemplates,
  taskDraft,
  type QuickTask,
} from '../learning/teacher-quick-issue';
import '../pages/teaching-workspace.css';

export function TaskTemplatePicker({
  replace,
  onSelect,
}: {
  readonly replace: boolean;
  readonly onSelect: (
    sample: Pick<QuickTask, 'title' | 'instructions'> & { kind: 'essay' | 'file' },
  ) => void;
}) {
  return (
    <details className="issue-templates">
      <summary>Взять пример задания</summary>
      <div className="issue-kinds">
        {taskTemplates.map(({ label, ...sample }) => (
          <button
            type="button"
            key={label}
            onClick={() => {
              if (replace && !window.confirm('Заменить название и условие выбранным примером?'))
                return;
              onSelect(sample);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <small>
        Примеры можно изменить. Вы проверите присланный текст или файл вручную. Автоматическая
        оценка не выставляется. Строка «Инструмент ASA Lab» подключает соответствующий редактор или
        выбор результата у ученика.
      </small>
    </details>
  );
}

export function TeacherQuickIssue({
  value,
  onChange,
  onAdvanced,
  disabled,
}: {
  readonly value: QuickTask;
  readonly onChange: (task: QuickTask) => void;
  readonly onAdvanced: (draft: AuthoredActivityDraft) => void;
  readonly disabled: boolean;
}): JSX.Element {
  const study = value.kind === 'study';
  return (
    <fieldset className="issue-compose" disabled={disabled}>
      <legend>Что нужно сделать</legend>
      <div className="issue-kinds">
        {(['essay', 'study', 'file'] as const).map((kind) => (
          <button
            key={kind}
            type="button"
            aria-pressed={value.kind === kind}
            onClick={() => onChange({ ...value, kind })}
          >
            {responseNames[kind]}
          </button>
        ))}
        {(['quiz', 'project'] as const).map((kind) => (
          <button
            key={kind}
            type="button"
            aria-label={responseNames[kind]}
            onClick={() => onAdvanced(taskDraft(value, kind))}
          >
            {responseNames[kind]} <span aria-hidden="true">→</span>
          </button>
        ))}
      </div>
      <TaskTemplatePicker
        replace={!!(value.title || value.instructions)}
        onSelect={(sample) => onChange({ ...value, ...sample })}
      />
      <label className="learning-assign-field">
        <span>Название</span>
        <input
          maxLength={study ? 160 : 255}
          required
          value={value.title}
          placeholder={study ? 'Закон Ома для участка цепи' : 'Почему тускнеет светодиод?'}
          onChange={(event) => onChange({ ...value, title: event.target.value })}
        />
      </label>
      <label className="learning-assign-field">
        <span>{study ? 'Материал для чтения' : 'Условие'}</span>
        <textarea
          maxLength={study ? 6000 : 12000}
          rows={4}
          required
          value={value.instructions}
          placeholder={
            study ? 'Вставьте текст, который нужно изучить' : 'Опишите задачу и ожидаемый результат'
          }
          onChange={(event) => onChange({ ...value, instructions: event.target.value })}
        />
      </label>
      {study && (value.title.length > 160 || value.instructions.length > 6000) && (
        <small role="alert">Сократите название до 160 символов, материал до 6000 символов.</small>
      )}
      {study ? (
        <small>Материал появится в «Моём обучении» как урок. Сдавать ответ не нужно.</small>
      ) : (
        <div className="issue-evaluation">
          <label className="learning-assign-field">
            <span>Максимум баллов</span>
            <input
              type="number"
              min={1}
              max={100000}
              step={1}
              value={value.maxPoints}
              placeholder="Без баллов"
              onChange={(event) => onChange({ ...value, maxPoints: event.target.value })}
            />
          </label>
          <small>
            Вы проверяете {value.kind === 'essay' ? 'текст' : 'файл'}. Оставьте поле пустым для
            зачёта без баллов.
          </small>
        </div>
      )}
    </fieldset>
  );
}

export function ReadyTaskPicker({
  placeholder = 'Новое задание',
  items,
  selected,
  disabled,
  onSelect,
}: {
  readonly placeholder?: string;
  readonly items: readonly { versionId: string; title: string }[];
  readonly selected: string;
  readonly disabled: boolean;
  readonly onSelect: (id: string) => void;
}): JSX.Element {
  const [query, setQuery] = useState('');
  const matches = items.filter(
    (entry) =>
      entry.versionId === selected ||
      entry.title.toLocaleLowerCase('ru-RU').includes(query.trim().toLocaleLowerCase('ru-RU')),
  );
  return (
    <div className="issue-ready">
      {items.length > 5 ? (
        <label className="learning-assign-field">
          <span>Найти в своих публикациях</span>
          <input
            type="search"
            disabled={disabled}
            value={query}
            placeholder="Часть названия"
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      ) : null}
      <label className="learning-assign-field">
        <span>Задание</span>
        <select
          disabled={disabled}
          value={selected}
          onChange={(event) => onSelect(event.target.value)}
        >
          <option value="">{placeholder}</option>
          <optgroup label="Из моей библиотеки">
            {matches.map((entry) => (
              <option key={entry.versionId} value={entry.versionId}>
                {entry.title}
              </option>
            ))}
          </optgroup>
        </select>
      </label>
      {!matches.length && (
        <small>Совпадений нет. Измените запрос или напишите новое задание.</small>
      )}
    </div>
  );
}

export function IssueSummary({
  count,
  dueAt,
  whole,
  named,
  title,
  instructions,
  mode,
}: {
  readonly count: number;
  readonly dueAt: string;
  readonly whole: boolean;
  readonly named: boolean;
  readonly title: string;
  readonly instructions: string | null;
  readonly mode: string | undefined;
}): JSX.Element {
  const date = dueAt ? new Date(dueAt) : null;
  const due =
    date && Number.isFinite(date.getTime())
      ? date.toLocaleString('ru-RU', { dateStyle: 'medium', timeStyle: 'short' })
      : 'Без срока';
  return (
    <section className="issue-summary" aria-label="Сводка выдачи">
      <div aria-live="polite">
        <strong>Получателей сейчас · {count}</strong>
        <span>{due}</span>
      </div>
      {mode && <p>{mode}</p>}
      {whole && <p>При выдаче всему классу новые участники получат работу автоматически.</p>}
      {named && <p>При выборе поимённо список получателей фиксируется.</p>}
      {title.trim() && (
        <details>
          <summary>Посмотреть условие</summary>
          <strong>{title}</strong>
          <p className="issue-summary-text">{instructions}</p>
        </details>
      )}
    </section>
  );
}
