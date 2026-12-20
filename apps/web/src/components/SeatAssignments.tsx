import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type SeatAssignment } from '../api';
import { StudentAssignmentList } from './StudentAssignmentList';
import './classroom-assignments.css';

export function SeatAssignments({
  onOpenProject,
  reloadSignal = 0,
  onLoad,
}: {
  readonly onOpenProject: (projectId: string, moduleKey: string) => void;
  readonly reloadSignal?: number;
  /** undefined: pending, null: failed, number: successfully loaded row count. */
  readonly onLoad?: (count: number | null | undefined) => void;
}): JSX.Element | null {
  const [items, setItems] = useState<SeatAssignment[] | null>(null);
  const live = useRef(false);
  const request = useRef(0);
  const [loadError, setLoadError] = useState(false);

  const reload = useCallback(async () => {
    if (!live.current) return;
    const current = ++request.current;
    onLoad?.(undefined);
    try {
      const result = await api.seatAssignments();
      if (!live.current || current !== request.current) return;
      setLoadError(!result.ok);
      if (result.ok) setItems(result.data.items);
      onLoad?.(result.ok ? result.data.items.length : null);
    } catch {
      if (!live.current || current !== request.current) return;
      setLoadError(true);
      onLoad?.(null);
    }
  }, [onLoad]);

  useEffect(() => {
    live.current = true;
    void reload();
    return () => {
      live.current = false;
      request.current++;
    };
  }, [reload, reloadSignal]);

  const loadAlert = loadError && !onLoad ? <p role="alert">Не удалось загрузить задания.</p> : null;
  if (items === null || items.length === 0) return loadAlert;

  return (
    <section className="seat-assignments" aria-labelledby="seat-assignments-title">
      <h2 id="seat-assignments-title">Задания от преподавателя</h2>
      {loadAlert}

      <StudentAssignmentList
        source="seat"
        items={items}
        onOpenProject={onOpenProject}
        reload={reload}
      />
    </section>
  );
}
