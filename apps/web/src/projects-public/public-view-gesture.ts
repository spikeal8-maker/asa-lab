export interface ViewBox {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface GesturePoint {
  x: number;
  y: number;
}

/** Bound the actual drawing. SVG centers the box in whichever pane it occupies. */
export function fitPublicView(points: Iterable<GesturePoint>): ViewBox {
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const { x, y } of points) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  if (left === Infinity) return { x: 0, y: 0, width: 320, height: 200 };
  const padding = Math.max(16, Math.max(right - left, bottom - top) * 0.045);
  const width = Math.max(128, right - left + padding * 2);
  const height = Math.max(96, bottom - top + padding * 2);
  return { x: (left + right - width) / 2, y: (top + bottom - height) / 2, width, height };
}

/** Line and page deltas occur on physical wheels. Trackpads usually report pixels. */
export function wheelZoomFactor(delta: number, mode: number, height: number) {
  const pixels = delta * (mode === 1 ? 16 : mode === 2 ? height : 1);
  return Math.exp(Math.max(-0.65, Math.min(0.65, pixels * 0.0025)));
}

export function zoomedWidth(current: ViewBox, fitWidth: number, factor: number) {
  // An eightfold zoom suffices for a small circuit. Longer layouts
  // must still allow inspection of individual components on either axis.
  const longest = fitWidth * Math.max(1, current.height / current.width);
  const maxZoom = Math.max(8, longest / 160);
  return Math.max(fitWidth / maxZoom, Math.min(fitWidth * 4, current.width * factor));
}

/** Keep the point between the fingers anchored, including SVG letterboxing. */
export function panZoomPublicView(
  current: ViewBox,
  rect: { left: number; top: number; width: number; height: number },
  before: GesturePoint,
  after: GesturePoint,
  factor: number,
  fitWidth: number,
): ViewBox {
  const width = zoomedWidth(current, fitWidth, factor);
  const height = (width * current.height) / current.width;
  const scale = Math.min(rect.width / current.width, rect.height / current.height);
  const nextScale = Math.min(rect.width / width, rect.height / height);
  if (!(scale > 0 && nextScale > 0)) return current;
  const x = current.x + (before.x - rect.left - (rect.width - current.width * scale) / 2) / scale;
  const y = current.y + (before.y - rect.top - (rect.height - current.height * scale) / 2) / scale;
  return {
    x: x - (after.x - rect.left - (rect.width - width * nextScale) / 2) / nextScale,
    y: y - (after.y - rect.top - (rect.height - height * nextScale) / 2) / nextScale,
    width,
    height,
  };
}
