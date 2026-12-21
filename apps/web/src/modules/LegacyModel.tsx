import { lazy, Suspense, useState, useEffect, useRef } from 'react';
import { api, type PublicUser } from '../api';
import { call } from '../api-call';
import { newClientId } from '../client-id';
import { creatorViewToHref, type CreatorPortalReturnView } from '../creator-portal/navigation';
import { checkCadRelease } from '../creator-portal/cad-launch';
import { subscribePortalSession } from '../portal-requests';
import { FreeProjectPreview } from '../components/ClassroomSubmittedProjectPreview';
import type { ObservationFreeProjectPreview } from '../classroom-observation-api';

const Classic = lazy(() =>
  import('../three-d/ThreeDEditor').then((m) => ({ default: m.ThreeDEditor })),
);
type Copy = {
  sourceProjectId: string;
  cadProjectId: string;
  sourceRevision: number;
  currentRevision: number;
};
const editor = (id: string, returnTo: CreatorPortalReturnView = { kind: 'my-projects' }) =>
  creatorViewToHref({
    kind: 'editor',
    moduleKey: 'cad',
    projectId: id,
    returnTo,
  });
function matchesSource(copy: Copy | undefined, model: ObservationFreeProjectPreview) {
  return (
    copy?.sourceProjectId === model.projectId &&
    typeof copy.cadProjectId === 'string' &&
    /^[\w-]+$/.test(copy.cadProjectId) &&
    copy.cadProjectId !== model.projectId &&
    copy.sourceRevision === model.revision &&
    copy.currentRevision === model.revision
  );
}
type Props = {
  projectId: string;
  user: PublicUser;
  onBack(): void;
  seatLearner?: boolean;
  returnTo?: CreatorPortalReturnView;
  onClassicChange?: (enabled: boolean) => void;
};
const waiting = <p role="status">Открываем модель…</p>;

// Old bookmarks are still valid. Do not post or replace a draft merely because
// somebody followed a link. A converted file has a separate identity and history.
export default function LegacyModel(props: Props) {
  const { onClassicChange, ...editorProps } = props;
  const { projectId, seatLearner, returnTo } = editorProps;
  const destination = editor(projectId, returnTo);
  const opening = useRef<AbortSignal>();
  const [classic, enableClassic] = useState(false);
  useEffect(() => {
    if (!classic || !onClassicChange) return;
    onClassicChange(true);
    return () => onClassicChange(false);
  }, [classic, onClassicChange]);
  const [model, show] = useState<ObservationFreeProjectPreview>();
  const [copyId, setCopy] = useState<string>();
  const [error, report] = useState('');
  const [busy, lock] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    const signal = abort.signal;
    opening.current = signal;
    let unsubscribe: (() => void) | undefined;
    void (async () => {
      const modules = await api.listProjectModules();
      if (signal.aborted) return;
      if (!modules.ok) throw Error('Не удалось проверить доступные редакторы.');
      if (
        !modules.data.items.some(
          (m) => m.moduleKey === 'cad' && m.creatable && m.availability === 'active',
        )
      ) {
        enableClassic(true);
        return;
      }
      if (!/^[\w-]+$/.test(projectId)) throw Error('Некорректная ссылка на модель.');
      unsubscribe = subscribePortalSession(() => {
        abort.abort();
        show(undefined);
        setCopy(undefined);
        lock(false);
        report('Сеанс изменился. Откройте проект заново.');
      });
      const result = await call<ObservationFreeProjectPreview>(
        '/api/projects/' + encodeURIComponent(projectId) + '/preview',
        { signal },
      );
      if (signal.aborted) return;
      if (
        !result.ok ||
        result.data?.projectId !== projectId ||
        !Number.isSafeInteger(result.data.revision) ||
        result.data.revision < 1
      )
        throw Error('Нет доступа к исходной модели.');
      if (result.data.moduleKey === 'cad') {
        location.replace(destination);
        return;
      }
      if (result.data.moduleKey !== 'three-d') throw Error('Нет доступа к исходной модели.');
      if (!seatLearner) {
        const mappings = await call<{ copies: Copy[] }>('/api/projects/cad/legacy-copies', {
          signal,
        });
        if (signal.aborted) return;
        const pair =
          mappings.ok &&
          Array.isArray(mappings.data?.copies) &&
          mappings.data.copies.find((copy) => matchesSource(copy, result.data));
        if (pair) setCopy(pair.cadProjectId);
      }
      show(result.data);
    })().catch((e: unknown) => {
      if (!signal.aborted) report(e instanceof Error ? e.message : 'Не удалось открыть модель.');
    });
    return () => {
      unsubscribe?.();
      abort.abort();
    };
  }, [projectId, seatLearner, destination]);

  if (classic)
    return (
      <Suspense fallback={waiting}>
        <Classic {...editorProps} />
      </Suspense>
    );
  async function convert() {
    const signal = opening.current;
    if (!model || busy || !signal || signal.aborted || seatLearner || copyId) return;
    lock(true);
    report('');
    try {
      await checkCadRelease();
    } catch {
      if (!signal.aborted) {
        lock(false);
        report('Не удалось подключить ASA-CAD. Исходная модель сохранена.');
      }
      return;
    }
    if (signal.aborted) return;
    const result = await call<Copy & { notes?: string[] }>(
      '/api/projects/' + encodeURIComponent(projectId) + '/cad-copy',
      {
        method: 'POST',
        signal,
        headers: { 'idempotency-key': newClientId() },
        body: JSON.stringify({ sourceRevision: model.revision }),
        retryAfterRefresh: 'idempotent',
      },
    );
    if (signal.aborted) return;
    lock(false);
    if (!result.ok) {
      report(result.error.message || 'Копия не создана. Исходная модель сохранена.');
      return;
    }
    if (!matchesSource(result.data, model)) {
      report('Копия не подтверждена. Проверьте список проектов.');
      return;
    }
    setCopy(result.data.cadProjectId);
    if (result.data.notes?.length) report(result.data.notes.join(' '));
    else location.assign(editor(result.data.cadProjectId, returnTo));
  }
  function download() {
    if (!model) return;
    const file = new Blob([JSON.stringify(model.document, null, 2)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(file);
    link.download = 'ASA-3D-' + projectId + '.json';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  }
  return (
    <main className="page-center">
      <section style={{ width: 'min(960px,94vw)', margin: 'auto' }}>
        <button type="button" className="btn-secondary" onClick={props.onBack}>
          К проектам
        </button>
        <h1>Исходная 3D-модель</h1>
        {error && <p role="alert">{error}</p>}
        {model ? (
          <>
            <FreeProjectPreview project={model} snapshot={<p>У этой версии нет снимка.</p>} />
            <p>
              {copyId
                ? 'В ASA-CAD редактируется отдельная копия.'
                : 'Оригинал сохранён без изменений.'}
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
              {copyId ? (
                <a href={editor(copyId, returnTo)} className="btn-primary">
                  Открыть копию в ASA-CAD
                </a>
              ) : (
                !seatLearner && (
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={busy}
                    onClick={() => void convert()}
                  >
                    {busy ? 'Проверяем копию…' : 'Создать копию в ASA-CAD'}
                  </button>
                )
              )}
              <button type="button" className="btn-secondary" onClick={download}>
                Скачать оригинал
              </button>
            </div>
          </>
        ) : (
          !error && waiting
        )}
      </section>
    </main>
  );
}
