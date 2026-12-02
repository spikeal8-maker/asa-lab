import { useState } from 'react';
import { FrozenProjectPreview, type FrozenProject } from './ClassroomSubmittedProjectPreview';
import { call } from '../api-call';

type RecordItem = {
  id: string;
  occurred: string;
  viewable: boolean;
  kind: 'work' | 'grade' | 'result' | 'essay' | 'file';
  title: string;
  value: number | null;
};
type Page = { items: RecordItem[]; nextOffset: number | null };

export function StudentTransferHistory({
  classroomId,
  seatId,
}: {
  classroomId: string;
  seatId: string;
}) {
  const [items, setItems] = useState<RecordItem[]>([]);
  const [next, setNext] = useState<number | null>(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [project, setProject] = useState<{ id: string; submission: FrozenProject } | null>(null);
  const [essay, setEssay] = useState<{ id: string; text: string } | null>(null);
  const answerBase = `/api/learning/file/classes/${encodeURIComponent(classroomId)}/departures/${encodeURIComponent(seatId)}`;
  async function openEssay(id: string) {
    if (essay?.id === id) {
      setEssay(null);
      return;
    }
    setEssay(null);
    setBusy(true);
    setError('');
    try {
      const result = await call<{ text: string }>(`${answerBase}/essays/${encodeURIComponent(id)}`);
      if (result.ok) setEssay({ id, text: result.data.text });
      else setError(result.error.message);
    } catch {
      setError('Не удалось открыть письменный ответ.');
    } finally {
      setBusy(false);
    }
  }
  async function openWork(id: string) {
    setError('');
    setProject(null);
    setBusy(true);
    try {
      const result = await call<FrozenProject>(
        `/api/classrooms/${encodeURIComponent(classroomId)}/participants/${encodeURIComponent(seatId)}/transfer-history/projects/${encodeURIComponent(id)}`,
      );
      if (result.ok) setProject({ id, submission: result.data });
      else setError(result.error.message);
    } catch {
      setError('Не удалось открыть сданную работу.');
    } finally {
      setBusy(false);
    }
  }
  async function load() {
    if (busy || next === null) return;
    setBusy(true);
    setError('');
    try {
      const result = await call<Page>(
        `/api/classrooms/${encodeURIComponent(classroomId)}/participants/${encodeURIComponent(seatId)}/transfer-history?offset=${next}`,
      );
      if (result.ok) {
        setItems((current) => [...current, ...result.data.items]);
        setNext(result.data.nextOffset);
      } else if (result.status === 404) {
        setNext(null);
      } else setError(result.error.message);
    } catch {
      setError('Не удалось загрузить историю.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <details
      onToggle={(event) => {
        if (event.currentTarget.open && next === 0) void load();
      }}
    >
      <summary>История переводов и работ</summary>
      {items.map((item) => (
        <div key={item.kind + item.id}>
          {new Date(item.occurred).toLocaleDateString('ru-RU')} · {item.title}
          {item.kind === 'result' &&
            item.value !== null &&
            ' · ' + (item.value / 100).toLocaleString('ru-RU') + '%'}
          {item.kind === 'grade' && ' · ' + (item.value ?? 'Оценка снята')}
          {item.kind === 'file' && (
            <a href={`${answerBase}/files/${encodeURIComponent(item.id)}`}>Скачать сданный файл</a>
          )}
          {item.kind === 'essay' && (
            <button type="button" disabled={busy} onClick={() => void openEssay(item.id)}>
              {essay?.id === item.id ? 'Закрыть ответ' : 'Прочитать ответ'}
            </button>
          )}
          {essay?.id === item.id && (
            <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{essay.text}</p>
          )}
          {item.kind === 'work' && item.viewable && (
            <button
              type="button"
              disabled={busy}
              onClick={() => (project?.id === item.id ? setProject(null) : void openWork(item.id))}
            >
              {project?.id === item.id ? 'Закрыть просмотр' : 'Посмотреть сдачу'}
            </button>
          )}
          {project?.id === item.id && (
            <FrozenProjectPreview submission={project.submission} initiallyOpen />
          )}
        </div>
      ))}
      {busy && <p role="status">Загрузка…</p>}
      {error && <p role="alert">{error}</p>}
      {next === null && !items.length && <p>Записей нет.</p>}
      {next !== null && !busy && (
        <button type="button" onClick={() => void load()}>
          Загрузить ещё
        </button>
      )}
    </details>
  );
}

type DepartedStudent = { seatId: string; label: string };
export function DepartedStudents({ classroomId }: { classroomId: string }) {
  const [students, setStudents] = useState<DepartedStudent[]>([]);
  const [next, setNext] = useState<number | null>(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function load() {
    if (busy || next === null) return;
    setBusy(true);
    setError('');
    try {
      const result = await call<{ items: DepartedStudent[]; nextOffset: number | null }>(
        `/api/classrooms/${encodeURIComponent(classroomId)}/departed-students?offset=${next}`,
      );
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setStudents((current) => [...current, ...result.data.items]);
      setNext(result.data.nextOffset);
    } catch {
      setError('Не удалось загрузить архив.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <details
      onToggle={(event) => {
        if (event.target === event.currentTarget && event.currentTarget.open && next === 0)
          void load();
      }}
    >
      <summary>Архив переведённых учеников</summary>
      {students.map((student) => (
        <section key={student.seatId}>
          <strong>{student.label}</strong>
          <StudentTransferHistory classroomId={classroomId} seatId={student.seatId} />
        </section>
      ))}
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Загрузка…</p>}
      {!busy && next !== null && (
        <button type="button" onClick={() => void load()}>
          Загрузить ещё
        </button>
      )}
      {next === null && !students.length && <p>Переведённых учеников нет.</p>}
    </details>
  );
}
