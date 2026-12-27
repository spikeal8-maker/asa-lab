import {
  type ReactNode,
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { lessonDocument } from '../learning/interactive-document';
import { unpackInteractive, maxPackage, packageSuffix } from '../learning/interactive-package';
import './interactive-lesson.css';

import { LessonActor } from '../learning/lesson-actor';
type DraftTarget = { append: (result: string) => boolean };
const DraftContext = createContext<{
  run: string;
  target: DraftTarget | null;
  register: (value: DraftTarget | null) => void;
} | null>(null);
// The activity owns both the exercise and the draft. A click cannot reach
// another assignment, and the control waits for the editable attempt.
export function LessonAnswer({ run, children }: { run: string; children?: ReactNode }) {
  const [target, register] = useState<DraftTarget | null>(null);
  return (
    <DraftContext.Provider value={{ run, target, register }}>{children}</DraftContext.Provider>
  );
}
export function useLessonResult(run: string, enabled: boolean, insert: (value: string) => boolean) {
  const owner = useContext(DraftContext);
  const register = owner?.run === run ? owner.register : null;
  const current = useRef(insert);
  useLayoutEffect(() => {
    current.current = insert;
  });
  useLayoutEffect(() => {
    if (!register || !enabled) return;
    register({ append: (value) => current.current(value) });
    return () => register(null);
  }, [enabled, register, run]);
}
export function AddLessonResult({ result }: { result: string }) {
  const owner = useContext(DraftContext);
  const [notice, setNotice] = useState('');
  if (!owner?.run) return null;
  return (
    <>
      <button
        type="button"
        disabled={!owner.target}
        onClick={() => {
          const accepted = owner.target?.append(result);
          setNotice(
            accepted
              ? 'Результат добавлен в черновик. Проверьте и отправьте ответ.'
              : 'Не удалось добавить результат. Проверьте доступность и длину ответа.',
          );
        }}
      >
        Добавить к ответу
      </button>
      <small role="status">
        {owner.target ? notice : 'Сначала откройте черновик письменного ответа.'}
      </small>
    </>
  );
}
const prefix = 'asa:lesson:v1:';
export function InteractiveLesson({
  file,
  src,
  name,
  id,
}: {
  file?: File;
  src?: string;
  name: string;
  id: string;
}) {
  const actor = useContext(LessonActor);
  const answer = useContext(DraftContext)?.run ?? '';
  const key = actor && src ? prefix + JSON.stringify([actor, answer, src, id]) : '';
  const [page, setPage] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [height, setHeight] = useState(240);
  const [notice, setNotice] = useState('');
  const [result, setResult] = useState('');
  const frame = useRef<HTMLIFrameElement>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  function showResult(data: unknown) {
    setResult(
      data == null ? '' : (typeof data === 'string' ? data : JSON.stringify(data)).slice(0, 4000),
    );
  }
  useEffect(() => {
    if (!key) return;
    try {
      const saved = localStorage.getItem(key);
      if (saved && saved.length <= 16384) showResult(JSON.parse(saved).result);
    } catch {
      /* Opening the lesson will explain when storage is unavailable. */
    }
  }, [key]);
  async function start() {
    setNotice('');
    setLoading(true);
    const ctrl = new AbortController();
    abort.current = ctrl;
    try {
      let blob: Blob | undefined = file;
      if (!blob && src) {
        const response = await fetch(src, {
          credentials: 'same-origin',
          cache: 'no-store',
          signal: ctrl.signal,
        });
        if (
          !response.ok ||
          Number(response.headers.get('content-length')) > maxPackage ||
          response.headers.get('content-type')?.split(';')[0] !== 'text/plain'
        )
          throw new Error();
        blob = await response.blob();
      }
      if (!blob) throw new Error();
      const source = await unpackInteractive(blob);
      let initial = '{}';
      if (key)
        try {
          const saved = localStorage.getItem(key);
          if (saved && saved.length <= 16384 && JSON.parse(saved)?.constructor === Object)
            initial = saved;
        } catch {
          setNotice('Браузер не разрешил восстановить прогресс.');
        }
      if (ctrl.signal.aborted) return;
      showResult(JSON.parse(initial).result);
      setPage(lessonDocument(source, initial));
    } catch {
      if (!ctrl.signal.aborted)
        setNotice('Не удалось открыть упражнение. Проверьте файл и подключение.');
    } finally {
      if (!ctrl.signal.aborted) setLoading(false);
    }
  }
  useLayoutEffect(() => {
    if (!page) return;
    const message = (e: MessageEvent) => {
      if (
        !frame.current ||
        e.source !== frame.current.contentWindow ||
        e.origin !== 'null' ||
        e.data?.lesson !== 1
      )
        return;
      const { kind, value } = e.data;
      if (kind === 'ready') {
        // The fixed runner has an opaque origin. Only the exact registered
        // window may receive the document; no account or credential is sent.
        frame.current.contentWindow?.postMessage({ exercise: page }, '*');
        return;
      }
      if (kind === 'height' && Number.isFinite(value))
        setHeight(Math.max(160, Math.min(1400, value)));
      if (kind === 'problem') setNotice('Ошибка в коде упражнения. Обратитесь к автору материала.');
      if (kind === 'state' && typeof value === 'string' && value.length <= 16384) {
        try {
          const state = JSON.parse(value);
          if (!state || typeof state !== 'object' || Array.isArray(state)) return;
          showResult(state.result);
          if (key) localStorage.setItem(key, value);
        } catch {
          setNotice('Не удалось сохранить прогресс на этом устройстве.');
        }
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setExpanded(false);
    };
    window.addEventListener('message', message);
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('message', message);
      window.removeEventListener('keydown', escape);
    };
  }, [page, key]);
  return (
    <section
      className={'interactive-lesson' + (expanded ? ' is-full' : '')}
      aria-label="Интерактивное упражнение"
    >
      <header>
        <div>
          <small>Интерактивный HTML</small>
          <strong>{name.slice(0, -packageSuffix.length)}</strong>
        </div>
        {!page ? (
          <button type="button" onClick={() => void start()} disabled={loading}>
            {loading ? 'Открываем…' : 'Запустить упражнение'}
          </button>
        ) : (
          <>
            <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              {expanded ? 'Свернуть' : 'На весь экран'}
            </button>
            <button
              type="button"
              onClick={() => {
                setPage('');
                setExpanded(false);
              }}
            >
              Закрыть
            </button>
          </>
        )}
      </header>
      {page && (
        <iframe
          ref={frame}
          title="Интерактивный HTML"
          src="/api/learning/activities/interactive-frame/runner"
          style={{ height }}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; fullscreen 'none'"
        />
      )}
      {result && (
        <div className="interactive-result">
          <strong>Результат упражнения</strong>
          <output>{result}</output>
          <AddLessonResult key={result} result={result} />
        </div>
      )}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
