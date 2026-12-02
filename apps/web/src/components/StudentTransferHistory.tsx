import { useState } from 'react';
import { call } from '../api-call';

type RecordItem = {
  id: string;
  occurred: string;
  kind: 'work' | 'grade' | 'result';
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
        <p key={item.kind + item.id}>
          {new Date(item.occurred).toLocaleDateString('ru-RU')} · {item.title}
          {item.kind === 'result' &&
            item.value !== null &&
            ' · ' + (item.value / 100).toLocaleString('ru-RU') + '%'}
          {item.kind === 'grade' && ' · ' + (item.value ?? 'Оценка снята')}
        </p>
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
