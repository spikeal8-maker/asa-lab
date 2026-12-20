import { Component, lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '../api';
import { newClientId } from '../client-id';
import {
  roboticsEvidence,
  robotSnapshotId,
  withRobotSnapshot,
  type RobotChoice,
  type RobotReview,
  type RobotSnapshot,
} from '../learning/robotics-evidence';
import './robotics-evidence.css';

const RoboticsReviewViewer = lazy(() => import('../robotics/RoboticsReviewViewer'));

// A model or graphics failure must not unmount the teacher's review and feedback.
class RobotReviewBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return this.state.failed ? (
      <p role="alert">Не удалось показать модель. Закройте просмотр и откройте снимок ещё раз.</p>
    ) : (
      this.props.children
    );
  }
}

export function RoboticsEvidence({
  activityRunId,
  attemptId,
  answer,
  disabled,
  onChange,
}: {
  readonly activityRunId: string;
  readonly attemptId: string;
  readonly answer: string;
  readonly disabled: boolean;
  readonly onChange: (next: string) => void;
}) {
  const [items, setItems] = useState<RobotChoice[]>([]);
  const [snapshots, setSnapshots] = useState<RobotSnapshot[]>([]);
  const [selected, setSelected] = useState('');
  const [reload, setReload] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const current = useRef({ answer, disabled, onChange });
  current.current = { answer, disabled, onChange };
  const createKey = useRef('');
  const choice = items.find((item) => item.id === selected);
  const linked = robotSnapshotId(answer);
  const busy = disabled || pending;
  useEffect(() => {
    let live = true;
    setPending(true);
    setError('');
    void roboticsEvidence.list(activityRunId, attemptId).then((result) => {
      if (!live) return;
      setPending(false);
      if (!result.ok) {
        setError('Не удалось получить проекты. Обновите список.');
        return;
      }
      const projects = result.data.items;
      setItems(projects);
      setSnapshots(result.data.snapshots ?? []);
      setSelected((id) =>
        projects.some((project) => project.id === id) ? id : (projects[0]?.id ?? ''),
      );
    });
    return () => {
      live = false;
    };
  }, [activityRunId, attemptId, reload]);
  async function create() {
    if (busy) return;
    setPending(true);
    setStatus('');
    setError('');
    createKey.current ||= newClientId();
    const result = await api.createProject({
      module: 'robotics',
      scope: 'personal',
      automaticTitle: true,
      idempotencyKey: createKey.current,
    });
    if (!mounted.current) return;
    setPending(false);
    if (!result.ok) {
      setError('Не удалось создать проект. Повторите попытку.');
      return;
    }
    createKey.current = '';
    setSelected(result.data.project.id);
    setStatus(
      'Проект создан. Откройте его в новой вкладке, сохраните изменения и обновите список.',
    );
    setReload((n) => n + 1);
  }
  async function attach() {
    if (!choice || busy) return;
    setPending(true);
    setStatus('');
    setError('');
    const result = await roboticsEvidence.attach(activityRunId, attemptId, choice);
    if (!mounted.current) return;
    setPending(false);
    if (!result.ok) {
      setError(result.error.message || 'Не удалось прикрепить снимок.');
      return;
    }
    setSnapshots((previous) => [
      result.data,
      ...previous.filter((s) => s.snapshotId !== result.data.snapshotId),
    ]);
    choose(result.data);
  }
  function choose(snapshot: RobotSnapshot) {
    setError('');
    const next = withRobotSnapshot(current.current.answer, snapshot.snapshotId);
    if (current.current.disabled || next.length > 40000) {
      setError('Проверьте доступ к редактированию и длину ответа. Повторите прикрепление.');
      return;
    }
    current.current.onChange(next);
    setStatus(
      'В ответ добавлен снимок «' +
        snapshot.title +
        '», версия ' +
        snapshot.revision +
        '. Отправьте ответ преподавателю.',
    );
  }
  return (
    <section className="robot-proof">
      <strong>Проект робота</strong>
      <p>
        Сохраните проект и обновите список. К ответу можно приложить текущую версию робота,
        программы и поля. Преподаватель увидит снимок после сдачи. Публикация не нужна.
      </p>
      <div>
        <button
          className="btn-secondary"
          type="button"
          disabled={busy}
          onClick={() => void create()}
        >
          Создать проект робота
        </button>
        <button
          className="btn-secondary"
          type="button"
          disabled={busy}
          onClick={() => setReload((n) => n + 1)}
        >
          Обновить список
        </button>
      </div>
      {items.length ? (
        <label>
          Сохранённый проект
          <select value={selected} disabled={busy} onChange={(e) => setSelected(e.target.value)}>
            {items.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title} · Версия {item.revision} ·{' '}
                {new Date(item.updatedAt).toLocaleString('ru-RU')}
              </option>
            ))}
          </select>
        </label>
      ) : !pending && !error ? (
        <p>Пока нет сохранённых проектов роботов в этом профиле.</p>
      ) : null}
      <div>
        {choice ? (
          <>
            <a
              target="_blank"
              rel="noopener noreferrer"
              href={'/#/projects/' + encodeURIComponent(choice.id) + '?module=robotics'}
            >
              Открыть проект ↗
            </a>
            <button
              className="btn-secondary"
              type="button"
              disabled={busy}
              onClick={() => void attach()}
            >
              {linked ? 'Заменить снимок' : 'Прикрепить снимок'}
            </button>
          </>
        ) : null}
        {linked ? (
          <button
            className="btn-secondary"
            type="button"
            disabled={busy}
            onClick={() => {
              onChange(withRobotSnapshot(answer, null));
              setStatus('Ссылка на снимок убрана из ответа.');
            }}
          >
            Убрать снимок
          </button>
        ) : null}
      </div>
      {snapshots.length ? (
        <details>
          <summary>Снимки этой попытки · {snapshots.length} из 4</summary>
          <p>В работу войдёт только выбранный снимок. После сдачи остальные будут удалены.</p>
          {snapshots.map((snapshot) => (
            <button
              key={snapshot.snapshotId}
              type="button"
              className="btn-secondary"
              disabled={busy || snapshot.snapshotId === linked}
              onClick={() => choose(snapshot)}
            >
              {snapshot.snapshotId === linked ? 'Выбран' : 'Выбрать'} · {snapshot.title} · Версия{' '}
              {snapshot.revision}
            </button>
          ))}
        </details>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
      {pending || status ? <p role="status">{pending ? 'Загрузка…' : status}</p> : null}
    </section>
  );
}

export function ReviewedRoboticsEvidence({
  classroomId,
  attemptId,
  text,
}: {
  readonly classroomId: string;
  readonly attemptId: string;
  readonly text: string;
}) {
  const snapshot = robotSnapshotId(text);
  const [review, setReview] = useState<{ key: string; data: RobotReview | null } | null>(null);
  const [opened, setOpened] = useState(false);
  const key = classroomId + '/' + attemptId + '/' + snapshot;
  useEffect(() => {
    let current = true;
    if (snapshot && opened) {
      setReview(null);
      void roboticsEvidence.review(classroomId, attemptId, snapshot).then((result) => {
        if (current) setReview({ key, data: result.ok ? result.data : null });
      });
    }
    return () => {
      current = false;
    };
  }, [key, classroomId, attemptId, snapshot, opened]);
  if (!snapshot) return <p>Подтверждённый снимок робота не приложен.</p>;
  const data = review?.key === key ? review.data : undefined;
  return (
    <section className="robot-proof">
      <button
        type="button"
        className="btn-secondary"
        aria-expanded={opened}
        onClick={() => {
          setReview(null);
          setOpened((value) => !value);
        }}
      >
        {opened ? 'Закрыть просмотр' : 'Проверить снимок робота'}
      </button>
      {opened ? (
        data === undefined ? (
          <p role="status">Проверяем привязку к сданной работе…</p>
        ) : !data ? (
          <p role="alert">
            Не удалось подтвердить снимок для этой попытки. Закройте просмотр и повторите проверку.
          </p>
        ) : (
          <>
            <strong>
              {data.title} · Версия {data.revision} ·{' '}
              {new Date(data.createdAt).toLocaleString('ru-RU')}
            </strong>
            <p>
              Снимок соответствует сохранённой версии. Запустите модель и сравните результат с
              условием задания. Оценку выставляет преподаватель.
            </p>
            <RobotReviewBoundary key={key}>
              <Suspense fallback={<p role="status">Загружаем симулятор…</p>}>
                <RoboticsReviewViewer artifact={data.artifact} />
              </Suspense>
            </RobotReviewBoundary>
          </>
        )
      ) : null}
    </section>
  );
}
