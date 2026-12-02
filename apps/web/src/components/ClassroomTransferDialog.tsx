import { useEffect, useRef, useState } from 'react';
import { api, type Classroom, type ClassroomStudentSeat } from '../api';

export function ClassroomTransferDialog({
  classroomId,
  student,
  onClose,
  onSaved,
}: {
  classroomId: string;
  student: ClassroomStudentSeat;
  onClose: () => void;
  onSaved: (status: 'pending' | 'approved') => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef<{ code: string; id: string } | null>(null);
  const [ownClasses, setOwnClasses] = useState<Classroom[]>([]);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    const element = dialog.current;
    element?.showModal();
    let mounted = true;
    void api
      .listClassrooms()
      .then((result) => {
        if (mounted && result.ok) {
          setOwnClasses(
            result.data.items.filter(
              (item) =>
                item.id !== classroomId &&
                item.status === 'active' &&
                item.joinCodeStatus === 'active' &&
                item.joinCode,
            ),
          );
        }
      })
      .catch(() => {
        /* The destination can still be entered by its code. */
      });

    return () => {
      mounted = false;
      active.current = false;
      element?.close();
    };
  }, [classroomId]);
  return (
    <dialog
      className="classroom-transfer-dialog"
      ref={dialog}
      aria-labelledby="student-transfer-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          const value = code.trim();
          if (!value || busy) return;
          if (request.current?.code !== value)
            request.current = { code: value, id: crypto.randomUUID() };
          setBusy(true);
          setError('');
          try {
            const result = await api.transferClassroomStudent(
              classroomId,
              student.id,
              value,
              request.current.id,
            );
            if (!active.current) return;
            if (result.ok) onSaved(result.data.status);
            else setError(result.error.message);
          } catch {
            if (active.current) setError('Не удалось подтвердить перевод. Повторите попытку.');
          } finally {
            if (active.current) setBusy(false);
          }
        }}
      >
        <h2 id="student-transfer-title">Перевод ученика</h2>
        <p>{student.displayLabel}</p>
        <label>
          Код нового класса{' '}
          <input
            required
            list="student-transfer-class-codes"
            maxLength={32}
            autoComplete="off"
            disabled={busy}
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
        </label>
        <datalist id="student-transfer-class-codes">
          {ownClasses.map((item) => (
            <option key={item.id} value={item.joinCode!}>
              {item.title}
            </option>
          ))}
        </datalist>
        <p>
          В свой класс ученик перейдёт сразу. Для перевода к другому учителю потребуется его
          подтверждение.
        </p>
        {error && <p role="alert">{error}</p>}
        <button type="button" className="btn-secondary" disabled={busy} onClick={onClose}>
          Отмена
        </button>
        <button type="submit" className="btn-primary" disabled={busy || !code.trim()}>
          Перевести
        </button>
      </form>
    </dialog>
  );
}
