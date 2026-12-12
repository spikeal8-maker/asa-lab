import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useDialogFocus } from '../components/settings-navigation';
import '../components/work-preview.css';
import './project-playback-stage.css';

const DialogTools = createContext<HTMLDivElement | null>(null);

/** Only move the controls. The scene and its camera stay mounted across
 * fullscreen changes and when the dialog header first becomes available. */
export function ProjectPlaybackTools({
  children,
  fullscreen,
}: {
  readonly children: JSX.Element;
  readonly fullscreen: boolean;
}): JSX.Element {
  const header = useContext(DialogTools);
  return header && !fullscreen ? createPortal(children, header) : children;
}

/** The same stage surrounds a saved classroom document and an authorized public artifact. */
export function ProjectPlaybackStage({ children }: { readonly children: ReactNode }): JSX.Element {
  return <div className="project-playback-stage">{children}</div>;
}

export function ProjectPreviewDialog({
  title,
  label = title,
  byline,
  children,
  busy = false,
  onClose,
}: {
  readonly title: string;
  readonly label?: string;
  readonly byline?: ReactNode;
  readonly children: ReactNode;
  readonly busy?: boolean;
  readonly onClose: () => void;
}): JSX.Element {
  const dialog = useRef<HTMLDivElement>(null);
  const [tools, setTools] = useState<HTMLDivElement | null>(null);
  useDialogFocus(true, dialog);
  useEffect(() => {
    function escape(event: KeyboardEvent): void {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.fullscreenElement && !busy)
        onClose();
    }
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [busy, onClose]);
  return createPortal(
    <div className="modal-backdrop work-preview-backdrop" role="presentation">
      <div
        ref={dialog}
        className="modal work-preview"
        role="dialog"
        aria-modal="true"
        aria-label={label}
      >
        <header className="work-preview-head">
          <div>
            <h2>{title}</h2>
            {byline && <p>{byline}</p>}
          </div>
          <div className="work-preview-tools" ref={setTools} />
          <button
            type="button"
            className="work-preview-close"
            aria-label="Закрыть"
            title="Закрыть"
            onClick={onClose}
            disabled={busy}
          >
            <span aria-hidden="true">×</span>
          </button>
        </header>
        <DialogTools.Provider value={tools}>{children}</DialogTools.Provider>
      </div>
    </div>,
    document.body,
  );
}
