import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { parseThreeDDocument, type ThreeDDocument } from '@asa-lab/three-d/document';
import type { ThreeDPresentationHandle } from './ThreeDPresentation';
import { bindThreeDCardGestures } from './three-d-card-gestures';
import './three-d-presentation.css';

const Presentation = lazy(() =>
  import('./ThreeDPresentation').then((m) => ({ default: m.ThreeDPresentation })),
);
type Source =
  | {
      readonly kind: 'publication';
      readonly id: string;
      readonly revisionId: string;
      readonly revisionNo: number;
    }
  | { readonly kind: 'project'; readonly id: string; readonly version?: string };

export function ThreeDHoverPreview({
  source,
  children,
}: {
  readonly source: Source;
  readonly children: ReactNode;
}): JSX.Element {
  const host = useRef<HTMLDivElement>(null),
    view = useRef<ThreeDPresentationHandle>(null);
  const [model, setModel] = useState<ThreeDDocument | null>(null),
    [ready, setReady] = useState(false);
  const pointer = useRef({ x: 0, y: 0 });
  const kind = source.kind,
    id = source.id,
    revisionId = source.kind === 'publication' ? source.revisionId : '',
    revisionNo = source.kind === 'publication' ? source.revisionNo : 0,
    version = source.kind === 'project' ? source.version : '';
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let frame = 0;
    let controller: AbortController | null = null;
    return bindThreeDCardGestures(element, {
      stop() {
        cancelAnimationFrame(frame);
        controller?.abort();
        controller = null;
        view.current?.dispose();
        setModel(null);
        setReady(false);
      },
      point(x, y) {
        pointer.current = { x, y };
        if (!view.current) return;
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() =>
          view.current?.pointer(pointer.current.x, pointer.current.y),
        );
      },
      start() {
        const abort = new AbortController();
        controller = abort;
        void (async () => {
          let document: ThreeDDocument;
          if (kind === 'publication') {
            const { publicProjectsApi } = await import('../projects-public/api');
            const result = await publicProjectsApi.artifact(id, revisionId, abort.signal);
            if (!result.ok || result.data.artifact.schemaVersion !== 4) return;
            const artifact = result.data.artifact;
            if (
              artifact.provenance.publicationId !== id ||
              artifact.provenance.revisionNumber !== revisionNo
            )
              return;
            const { publicThreeDDocument } = await import('./public-three-d-document');
            document = publicThreeDDocument(artifact);
          } else {
            const { api } = await import('../api');
            const result = await api.openProject(id, abort.signal);
            if (!result.ok || result.data.project.moduleKey !== 'three-d') return;
            const parsed = parseThreeDDocument(result.data.draft.document);
            if (!parsed.ok || !parsed.value.nodes.length || parsed.value.nodes.length > 256) return;
            document = {
              ...parsed.value,
              nodes: parsed.value.nodes.map((n) => ({ ...n, locked: true })),
              grid: { ...parsed.value.grid, visible: false },
              ruler: { ...parsed.value.ruler, visible: false },
            };
          }
          if (!abort.signal.aborted) setModel(document);
        })().catch(() => {});
      },
    });
  }, [kind, id, revisionId, revisionNo, version]);
  return (
    <div ref={host} className="three-d-hover-preview" data-testid="three-d-hover-preview">
      {children}
      {model && (
        <div className={`three-d-hover-live${ready ? ' is-ready' : ''}`} aria-hidden="true">
          <Suspense fallback={null}>
            <Presentation
              passive
              ref={view}
              document={model}
              onReady={() => {
                setReady(true);
                view.current?.pointer(pointer.current.x, pointer.current.y);
              }}
              onError={() => {
                view.current?.dispose();
                setModel(null);
                setReady(false);
              }}
            />
          </Suspense>
        </div>
      )}
    </div>
  );
}
