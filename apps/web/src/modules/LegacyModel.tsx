import { lazy, Suspense, useState, useEffect } from 'react';
import { api, type PublicUser } from '../api';
import { call } from '../api-call';
import { newClientId } from '../client-id';
import { creatorViewToHref } from '../creator-portal/navigation';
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
const editor = (id: string) =>
  creatorViewToHref({
    kind: 'editor',
    moduleKey: 'cad',
    projectId: id,
    returnTo: { kind: 'my-projects' },
  });
type Props = { projectId: string; user: PublicUser; onBack(): void; seatLearner?: boolean };
const waiting = <p role="status">Открываем модель…</p>;

// Old bookmarks are still valid. Do not post or replace a draft merely because
// somebody followed a link. A converted file has a separate identity and history.
export default function LegacyModel(props: Props) {
  const { projectId, seatLearner } = props;
  const [classic, enableClassic] = useState(false);
  const [model, show] = useState<ObservationFreeProjectPreview>();
  const [copyId, setCopy] = useState<string>();
  const [error, report] = useState('');
  const [busy, lock] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    const signal = abort.signal;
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
      const [result, mappings] = await Promise.all([
        call<ObservationFreeProjectPreview>(
          '/api/projects/' + encodeURIComponent(projectId) + '/preview',
          { signal },
        ),
        call<{ copies: Copy[] }>('/api/projects/cad/legacy-copies', { signal }),
      ]);
      if (signal.aborted) return;
      if (!result.ok || result.data.projectId !== projectId || result.data.moduleKey !== 'three-d')
        throw Error('Нет доступа к исходной модели.');
      const pair =
        mappings.ok &&
        mappings.data.copies.find(
          (c) =>
            c.sourceProjectId === projectId &&
            c.sourceRevision === c.currentRevision &&
            c.currentRevision === result.data.revision,
        );
      if (pair) setCopy(pair.cadProjectId);
      show(result.data);
    })().catch((e: unknown) => {
      if (!signal.aborted) report(e instanceof Error ? e.message : 'Не удалось открыть модель.');
    });
    return () => abort.abort();
  }, [projectId]);

  if (classic)
    return (
      <Suspense fallback={waiting}>
        <Classic {...props} />
      </Suspense>
    );
  async function convert() {
    if (!model || busy) return;
    lock(true);
    report('');
    const result = await call<Copy & { notes?: string[] }>(
      '/api/projects/' + encodeURIComponent(projectId) + '/cad-copy',
      {
        method: 'POST',
        headers: { 'idempotency-key': newClientId() },
        body: JSON.stringify({ sourceRevision: model.revision }),
        retryAfterRefresh: 'idempotent',
      },
    );
    lock(false);
    if (!result.ok) {
      report(result.error.message || 'Копия не создана. Исходная модель сохранена.');
      return;
    }
    if (
      result.data.sourceProjectId !== projectId ||
      !result.data.cadProjectId ||
      result.data.sourceRevision !== model.revision
    ) {
      report('Копия не подтверждена. Проверьте список проектов.');
      return;
    }
    setCopy(result.data.cadProjectId);
    if (result.data.notes?.length) report(result.data.notes.join(' '));
    else window.location.assign(editor(result.data.cadProjectId));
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
                <a href={editor(copyId)} className="btn-primary">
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
