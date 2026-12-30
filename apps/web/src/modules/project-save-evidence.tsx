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
import { sendEditorOpen } from './editor-activity';
import { fetchWithSessionRefresh } from '../session-fetch';

const EditorOpened = createContext<((ready: boolean) => void) | null>(null);

export function useReportEditorOpen(ready: boolean) {
  const opened = useContext(EditorOpened);
  useEffect(() => {
    if (!ready || !opened) return;
    opened(true);
    return () => opened(false);
  }, [ready, opened]);
}

/** The editor's confirmed revision, never a fresh read of a different tab's draft. */
const Evidence = createContext<number | null>(null);
const Report = createContext<Dispatch<SetStateAction<number | null>> | null>(null);
export function ProjectSaveEvidence({
  children,
  projectId,
  onReadyChange,
}: {
  readonly children: ReactNode;
  readonly projectId?: string;
  readonly onReadyChange?: (ready: boolean) => void;
}) {
  const [revision, setRevision] = useState<number | null>(null);
  // One receipt per keyed editor, even if its document is restored, saved or reloaded.
  const recorded = useRef<string | null>(null);
  const opened = useCallback(
    (ready: boolean) => {
      onReadyChange?.(ready);
      if (!ready || !projectId || recorded.current === projectId) return;
      recorded.current = projectId;
      void sendEditorOpen(projectId, fetchWithSessionRefresh);
    },
    [onReadyChange, projectId],
  );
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
