import { sendEditorOpen, trackEditorActivity } from './editor-activity';

// CAD has a separate document, with no portal telemetry context or auth shell.
// Its same-origin, authenticated session endpoints resolve the actor on the
// server and recheck Project Core access. Never replay a send in a later visit.
async function observe(operation: 'start' | 'touch', body: Record<string, unknown>) {
  const response = await fetch('/api/analytics/v1/module-session/' + operation, {
    method: 'POST',
    credentials: 'same-origin',
    redirect: 'error',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    keepalive: true,
    priority: 'low',
    signal: AbortSignal.timeout(6000),
  });
  const result: unknown = await response.json();
  return (
    response.ok &&
    !!result &&
    typeof result === 'object' &&
    'accepted' in result &&
    result.accepted === true
  );
}

export function observeCadEditor(): () => void {
  const projectId = /^\/cad\/projects\/([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})\/?$/i.exec(
    window.location.pathname,
  )?.[1];
  if (!projectId || window.top !== window) return () => {};

  // ASA-CAD only mounts .cad-app after its authorized document has loaded.
  // This marker is shared by the part, drawing and assembly workspaces.
  // A mode change switches the surface without starting another visit.
  let stop: (() => void) | undefined;
  const observer = new MutationObserver(checkReady);
  function checkReady() {
    if (
      stop ||
      !projectId ||
      !document.querySelector('.asa-editor-root[data-mode] .cad-app[data-document-kind]')
    )
      return;
    observer.disconnect();
    void sendEditorOpen(projectId, fetch);
    stop = trackEditorActivity(projectId, {
      start: (sessionId, projectId) => observe('start', { sessionId, projectId, moduleKey: 'cad' }),
      touch: (sessionId, closed) => observe('touch', { sessionId, closed }),
    });
  }
  observer.observe(document.body, { childList: true, subtree: true });
  checkReady();
  return () => {
    observer.disconnect();
    stop?.();
  };
}

if (typeof window !== 'undefined') observeCadEditor();
