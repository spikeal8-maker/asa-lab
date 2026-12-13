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
  topLayer = false,
  onClose,
}: {
  readonly title: string;
  readonly label?: string;
  readonly byline?: ReactNode;
  readonly children: ReactNode;
  readonly busy?: boolean;
  /** While a native user card is open, a body overlay would be inert behind it. */
  readonly topLayer?: boolean;
  readonly onClose: () => void;
}): JSX.Element {
  const dialog = useRef<HTMLDivElement>(null);
  const nativeDialog = useRef<HTMLDialogElement>(null);
  const [tools, setTools] = useState<HTMLDivElement | null>(null);
  useDialogFocus(!topLayer, dialog);
  useEffect(() => {
    const node = nativeDialog.current;
    if (!topLayer || !node) return;
    const opener = document.activeElement;
    const overflow = document.body.style.overflow;
    // The parent dialog can also disappear on revocation. Release only our lock.
    const lockScroll = overflow !== 'hidden';
    node.showModal();
    if (lockScroll) document.body.style.overflow = 'hidden';
    return () => {
      node.close();
      if (lockScroll) document.body.style.overflow = overflow;
      if (opener instanceof HTMLElement && opener.isConnected)
        opener.focus({ preventScroll: true });
    };
  }, [topLayer]);
  useEffect(() => {
    if (topLayer) return;
    function escape(event: KeyboardEvent): void {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.fullscreenElement && !busy)
        onClose();
    }
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [busy, onClose, topLayer]);
  const content = (
    <>
      <header className="work-preview-head">
        <div>
          <h2>{title}</h2>
          {byline && <p>{byline}</p>}
        </div>
        {/* Loading viewer controls must not change the first tab stop. */}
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
        <div className="work-preview-tools" ref={setTools} />
      </header>
      <DialogTools.Provider value={tools}>{children}</DialogTools.Provider>
    </>
  );
  return createPortal(
    topLayer ? (
      <dialog
        ref={nativeDialog}
        className="modal work-preview work-preview-native"
        aria-label={label}
        aria-modal="true"
        onCancel={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!busy && !document.fullscreenElement) onClose();
        }}
        onClose={(event) => event.stopPropagation()}
      >
        {content}
      </dialog>
    ) : (
      <div className="modal-backdrop work-preview-backdrop" role="presentation">
        <div
          ref={dialog}
          className="modal work-preview"
          role="dialog"
          aria-modal="true"
          aria-label={label}
        >
          {content}
        </div>
      </div>
    ),
    document.body,
  );
}
