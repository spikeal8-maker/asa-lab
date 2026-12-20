import './study-report.css';
import { newClientId } from '../client-id';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { call } from '../api-call';
import { LESSON_VIDEO_EVENT, type LessonVideoProgress } from '../learning/lesson-video';
import { LessonVideoResumeContext } from './LessonVideo';

type Positions = Record<string, { positionSeconds: number }>;
type StudyResult = { positions: Positions; writable: boolean };

type HelpState = { status: 'none' | 'requested' | 'withdrawn' | 'resolved'; revision: number };

function LessonHelp({ path }: { readonly path: string }) {
  const [help, setHelp] = useState<HelpState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const reading = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    reading.current = controller;
    void call<HelpState>(path, { signal: controller.signal, cache: 'no-store' }).then((result) => {
      if (controller.signal.aborted) return;
      if (result.ok) {
        setHelp(result.data);
        setError('');
      } else setError('Не удалось проверить запрос помощи.');
    });
    return () => controller.abort();
  }, [path, refresh]);
  const requested = help?.status === 'requested';
  async function change() {
    if (!help || busy) return;
    // A slow status read must never replace the confirmed response to a click.
    reading.current?.abort();
    setBusy(true);
    const result = await call<HelpState>(path, {
      method: 'PUT',
      body: JSON.stringify({ requested: !requested, revision: help.revision }),
    });
    setBusy(false);
    if (result.ok) {
      setHelp(result.data);
      setError('');
    } else {
      setHelp(null);
      setError(
        result.status === 409
          ? 'Запрос уже изменён. Обновите статус.'
          : 'Не удалось подтвердить изменение запроса.',
      );
    }
  }
  return (
    <details
      className="lesson-help"
      onToggle={(event) => {
        if (event.currentTarget.open && !busy && requested) setRefresh((r) => r + 1);
      }}
    >
      <summary>
        {requested
          ? 'Помощь запрошена'
          : help?.status === 'resolved'
            ? 'Вопрос разобран'
            : 'Нужна помощь'}
      </summary>
      <p>
        Найдите первый непонятный шаг. Если смотрите видео, поставьте его на паузу и запомните
        минуту, чтобы показать преподавателю.
      </p>
      <p>
        Преподаватели класса увидят ваше имя, урок и время запроса. Личная переписка не передаётся.
        За обращение нет штрафа, оценка и выполнение не изменятся.
      </p>
      {error ? (
        <p role="alert">
          {error}{' '}
          <button type="button" className="btn-secondary" onClick={() => setRefresh((r) => r + 1)}>
            Обновить статус
          </button>
        </p>
      ) : help ? (
        <div>
          <p role="status">
            {requested
              ? 'Преподаватель увидит запрос в отчёте по уроку.'
              : help.status === 'withdrawn'
                ? 'Запрос снят.'
                : help.status === 'resolved'
                  ? 'Преподаватель отметил вопрос как разобранный.'
                  : ''}
          </p>
          <button
            type="button"
            className="btn-secondary"
            disabled={busy}
            onClick={() => void change()}
          >
            {busy ? 'Сохраняем…' : requested ? 'Снять запрос' : 'Попросить помощи'}
          </button>
        </div>
      ) : (
        <p role="status">Проверяем статус…</p>
      )}
    </details>
  );
}

export function LessonStudyTracker({
  courseRunId,
  lessonId,
  account,
  disabled = false,
  children,
}: {
  readonly courseRunId: string;
  readonly lessonId: string;
  readonly account: boolean;
  readonly disabled?: boolean;
  readonly children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [positions, setPositions] = useState<Positions>({});
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    const element = root.current;
    if (!element || disabled) return;
    const path =
      '/api/class-join/' +
      (account ? 'account' : 'me') +
      '/course-runs/' +
      encodeURIComponent(courseRunId) +
      '/lessons/' +
      encodeURIComponent(lessonId) +
      '/study';
    const session = newClientId();
    const videos = new Map<string, LessonVideoProgress>();
    let lastEvent = performance.now(),
      lastTick = lastEvent,
      activeMs = 0;
    let foreground = document.visibilityState === 'visible' && document.hasFocus();
    let ready = false,
      disposed = false,
      stopped = false,
      sending = false;
    let seq = 0,
      confirmed = 0;
    const tick = () => {
      const now = performance.now();
      if (foreground) {
        activeMs += Math.min(10000, Math.max(0, Math.min(now, lastEvent + 90000) - lastTick));
      }
      lastTick = now;
    };
    const interaction = () => {
      tick();
      lastEvent = lastTick;
    };
    const send = async (final = false) => {
      if (stopped || (!ready && sending) || (!final && sending)) return;
      tick();
      const seconds = Math.floor(activeMs / 1000);
      if (ready && seconds === confirmed && !videos.size) return;
      const batch = ready ? [...videos.values()].slice(0, 12) : [];
      const current = ready ? ++seq : 0;
      sending = true;
      const result = await call<StudyResult>(path, {
        method: 'POST',
        keepalive: final,
        body: JSON.stringify({
          session,
          seq: current,
          seconds: current === 0 ? 0 : seconds,
          videos: batch,
        }),
      });
      sending = false;
      if (disposed) return;
      setOffline(!result.ok);
      if (!result.ok) return;
      if (!ready) setPositions(result.data.positions);
      ready = true;
      stopped = !result.data.writable;
      if (current > 0) {
        confirmed = seconds;
        for (const video of batch)
          if (videos.get(video.blockId) === video) videos.delete(video.blockId);
      }
    };
    const visibility = () => {
      tick();
      foreground = document.visibilityState === 'visible' && document.hasFocus();
      if (foreground) lastEvent = lastTick;
      else void send(true);
    };
    const video = (event: Event) => {
      const data = (event as CustomEvent<LessonVideoProgress>).detail;
      if (!data?.durationSeconds) return;
      videos.set(data.blockId, data);
      if (foreground) interaction();
    };
    const flush = () => void send(true);
    const events = ['pointerdown', 'pointermove', 'keydown', 'scroll', 'touchstart'];
    for (const name of events)
      element.addEventListener(name, interaction, { capture: true, passive: true });
    element.addEventListener(LESSON_VIDEO_EVENT, video);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('focus', visibility);
    window.addEventListener('blur', visibility);
    window.addEventListener('pagehide', flush);
    window.addEventListener('online', flush);
    const start = window.setTimeout(() => void send(), 0);
    const clock = window.setInterval(tick, 5000);
    const save = window.setInterval(() => void send(), 20000);
    return () => {
      clearTimeout(start);
      clearInterval(clock);
      clearInterval(save);
      for (const name of events) element.removeEventListener(name, interaction, true);
      element.removeEventListener(LESSON_VIDEO_EVENT, video);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('focus', visibility);
      window.removeEventListener('blur', visibility);
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('online', flush);
      if (ready) flush();
      disposed = true;
    };
  }, [courseRunId, lessonId, account, disabled]);
  return (
    <div ref={root} style={{ display: 'contents' }}>
      <LessonVideoResumeContext.Provider value={positions}>
        {children}
      </LessonVideoResumeContext.Provider>
      {!disabled && (
        <LessonHelp
          key={JSON.stringify([account, courseRunId, lessonId])}
          path={
            '/api/class-join/' +
            (account ? 'account' : 'me') +
            '/course-runs/' +
            encodeURIComponent(courseRunId) +
            '/lessons/' +
            encodeURIComponent(lessonId) +
            '/help'
          }
        />
      )}
      {!disabled && (
        <small role={offline ? 'status' : undefined}>
          {offline
            ? 'Нет подтверждения сохранения времени. Повторим при восстановлении связи.'
            : 'Преподавателю видны открытие, активное время и доступные данные плеера. Чтение отмечается отдельно.'}
        </small>
      )}
    </div>
  );
}
