import { useState } from 'react';
import type { GradebookEntry } from '../api';
import { courseJournalCsv, downloadCourseJournal, reviewState } from '../learning/course-journal';
import './journal-reconciliation.css';

export function transferStatus(entry: GradebookEntry) {
  if (entry.canonicalState?.flags.includes('legacy_unresolved')) return 'Проверить связь с работой';
  if (entry.outcome === 'excused' || entry.canonicalState?.flags.includes('excused'))
    return 'Освобождение';
  if (reviewState(entry) === 'waiting') return 'На проверке';
  if (reviewState(entry) === 'returned') return 'На доработке';
  if (!entry.publishedAt) return 'Результат не опубликован';
  if (!entry.displayGrade?.trim()) return 'Без отметки';
  return 'К сверке';
}

export function JournalReconciliation({
  rows,
  columns,
  cells,
}: {
  readonly rows: [string, string][];
  readonly columns: [string, string][];
  readonly cells: Map<string, GradebookEntry>;
}) {
  const [assignment, setAssignment] = useState('');
  const selected = columns.find(([id]) => id === assignment) ?? columns[0];
  if (!selected) return null;
  const list = rows.flatMap(([seat, name]) => {
    const entry = cells.get(seat + ':' + selected[0]);
    if (!entry || entry.removedFromClass || entry.state === 'not_applicable') return [];
    return [{ seat, name, entry, status: transferStatus(entry) }];
  });
  const names = new Set<string>();
  const repeated = new Set<string>();
  for (const { name } of list) {
    const normalized = name.trim().toLocaleLowerCase('ru');
    if (names.has(normalized)) repeated.add(normalized);
    names.add(normalized);
  }
  const matches = (name: string) => repeated.has(name.trim().toLocaleLowerCase('ru'));
  const ready = list.filter((row) => row.status === 'К сверке' && !matches(row.name));
  const waiting = list.filter((row) => row.status === 'На проверке');
  const returned = list.filter((row) => row.status === 'На доработке');
  return (
    <details className="journal-reconcile">
      <summary>Сверка оценок с МЭШ</summary>
      <p>
        Для ручного переноса в электронный журнал. В файл попадут только видимые участники с
        опубликованной отметкой. Проверьте класс, урок и шкалу. ASA Lab не передаёт эти данные в
        МЭШ.
      </p>
      <label>
        Работа для сверки
        <select value={selected[0]} onChange={(event) => setAssignment(event.target.value)}>
          {columns.map(([id, title], i) => (
            <option key={id} value={id}>
              {i + 1}. {title}
            </option>
          ))}
        </select>
      </label>
      <p>
        К сверке {ready.length} из {list.length} · На проверке {waiting.length} · На доработке{' '}
        {returned.length}
      </p>
      <progress
        aria-label="Опубликованные отметки для сверки"
        value={ready.length}
        max={list.length || 1}
      />
      {repeated.size > 0 && (
        <p role="alert">Совпадающие имена исключены из выгрузки. Сверьте их с составом класса.</p>
      )}
      <ul>
        {list.map((row) => (
          <li key={row.seat}>
            <strong>{row.name}</strong>
            <span>{matches(row.name) ? 'Совпадают имена' : row.status}</span>
            <strong>{row.status === 'К сверке' ? row.entry.displayGrade : '—'}</strong>
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="btn-secondary"
        disabled={!ready.length}
        onClick={() =>
          downloadCourseJournal(
            courseJournalCsv(
              ready.map((row) => [row.seat, row.name]),
              [selected],
              cells,
              transferStatus,
            ),
          )
        }
      >
        Скачать отметки для сверки · CSV
      </button>
    </details>
  );
}
