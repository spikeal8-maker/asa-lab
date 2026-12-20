import type { SchematicDocument } from '../api';
import { fitViewportToScreen, clamp, type Viewport } from './workbench-geometry';
import { sceneBounds } from './workbench-document';
import { STAGE_WIDTH, STAGE_HEIGHT, MIN_ZOOM, MAX_ZOOM, DEFAULT_VIEWPORT } from './workbench-model';
export function compactWorkbench(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia?.('(max-width: 980px)').matches ?? window.innerWidth <= 980;
}

const DESKTOP_INITIAL_ZOOM = 1.25;

export function emptyInitialViewport(): Viewport {
  if (compactWorkbench()) return DEFAULT_VIEWPORT;
  const width = STAGE_WIDTH / DESKTOP_INITIAL_ZOOM;
  const height = STAGE_HEIGHT / DESKTOP_INITIAL_ZOOM;
  return {
    x: (STAGE_WIDTH - width) / 2,
    y: (STAGE_HEIGHT - height) / 2,
    zoom: DESKTOP_INITIAL_ZOOM,
  };
}

export function sceneViewport(
  document: SchematicDocument | null,
  stage: Element | null,
  scale: number,
): Viewport {
  const fitted =
    !document || (document.components.length === 0 && !document.annotations?.length)
      ? emptyInitialViewport()
      : (() => {
          const bounds = sceneBounds(document, true);
          const rect = stage?.getBoundingClientRect();
          return bounds && rect
            ? fitViewportToScreen(
                bounds,
                rect,
                STAGE_WIDTH,
                STAGE_HEIGHT,
                MIN_ZOOM,
                MAX_ZOOM,
                compactWorkbench() ? { left: 64, right: 28, top: 28, bottom: 28 } : 28,
              )
            : DEFAULT_VIEWPORT;
        })();
  const factor = Number.isFinite(scale) ? clamp(scale, 0.1, 1) : 1;
  const zoom = clamp(fitted.zoom * factor, MIN_ZOOM, MAX_ZOOM);
  // Preserve the fitted scene center while reducing apparent component size.
  return {
    zoom,
    x: fitted.x + STAGE_WIDTH / (2 * fitted.zoom) - STAGE_WIDTH / (2 * zoom),
    y: fitted.y + STAGE_HEIGHT / (2 * fitted.zoom) - STAGE_HEIGHT / (2 * zoom),
  };
}
