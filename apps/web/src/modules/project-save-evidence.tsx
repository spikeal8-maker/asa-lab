import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useLayoutEffect,
  useState,
  type ReactNode,
  type Dispatch,
  type SetStateAction,
} from 'react';
import { newClientId } from '../client-id';
import { fetchWithSessionRefresh } from '../session-fetch';

const EditorOpened = createContext<(() => void) | null>(null);

async function sendEditorOpen(projectId: string): Promise<void> {
  try {
    // A best-effort receipt must not invalidate shared project reads or delay editing.
    const receipt = await fetchWithSessionRefresh(
      '/api/projects/' + encodeURIComponent(projectId) + '/editor-opened',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ openId: newClientId() }),
        priority: 'low',
        signal: AbortSignal.timeout(6000),
      },
    );
    // Finish the small response in the background, including empty replies.
    await receipt.arrayBuffer();
  } catch {
    // Do not queue a receipt for replay under a different account.
  }
}

export function useReportEditorOpen(ready: boolean) {
  const opened = useContext(EditorOpened);
  useEffect(() => {
    if (ready) opened?.();
  }, [ready, opened]);
}

/** The editor's confirmed revision, never a fresh read of a different tab's draft. */
const Evidence = createContext<number | null>(null);
const Report = createContext<Dispatch<SetStateAction<number | null>> | null>(null);
export function ProjectSaveEvidence({
  children,
  projectId,
}: {
  readonly children: ReactNode;
  readonly projectId?: string;
}) {
  const [revision, setRevision] = useState<number | null>(null);
  // One receipt per keyed editor, even if its document is restored, saved or reloaded.
  const recorded = useRef<string | null>(null);
  const opened = useCallback(() => {
    if (!projectId || recorded.current === projectId) return;
    recorded.current = projectId;
    void sendEditorOpen(projectId);
  }, [projectId]);
  return (
    <EditorOpened.Provider value={opened}>
      <Report.Provider value={setRevision}>
        <Evidence.Provider value={revision}>{children}</Evidence.Provider>
      </Report.Provider>
    </EditorOpened.Provider>
  );
}
export function useConfirmedProjectRevision() {
  return useContext(Evidence);
}
export function useReportProjectSaveEvidence(revision: number | null, saved: boolean) {
  // The host may know the module before it has loaded a valid document. A
  // restored local draft also has a server revision, but is not yet saved.
  useReportEditorOpen(revision !== null && Number.isSafeInteger(revision) && revision >= 0);
  const report = useContext(Report);
  useLayoutEffect(() => {
    report?.(saved ? revision : null);
    return () => report?.(null);
  }, [report, revision, saved]);
}
