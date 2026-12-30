import { trackInputActivity, type ActivityTransport } from '../activity-lifecycle';
import { newClientId } from '../client-id';

/** A loaded document is one visit. Saving, idle recovery and canvas redraws aren't. */
export async function sendEditorOpen(
  projectId: string,
  request: (path: string, init: RequestInit) => Promise<Response>,
): Promise<void> {
  try {
    const receipt = await request(
      '/api/projects/' + encodeURIComponent(projectId) + '/editor-opened',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ openId: newClientId() }),
        priority: 'low',
        keepalive: true,
        signal: AbortSignal.timeout(6000),
      },
    );
    // Finish the small response in the background, including empty replies.
    await receipt.arrayBuffer();
  } catch {
    // Do not queue a receipt for replay under a different account.
  }
}

/** Start the same activity clock as Scratch, after the editor has loaded a
 * valid document. Capture also sees gestures handled by the canvas itself. */
export function trackEditorActivity(projectId: string, api: ActivityTransport) {
  const activity = trackInputActivity(projectId, api);
  activity.setReady(true);
  const input = (event: Event) => {
    if (event.type === 'pointermove' && !(event as PointerEvent).buttons) return;
    activity.input();
  };
  const events = ['pointerdown', 'pointermove', 'wheel', 'keydown', 'input'];
  for (const type of events) window.addEventListener(type, input, { passive: true, capture: true });
  return () => {
    for (const type of events) window.removeEventListener(type, input, true);
    activity.dispose();
  };
}
