// EV3 45544 in the wheel support frame. The GLB pitches the chassis by
// atan(3/104) about the axle, raising the pivot to 53.37 mm and the lowered
// lips to 19.3–26.8 mm. Retain the shared 112 mm pickup plane of both solvers.
export const forkPivot = { x: 0.048, z: 0.0534 };
export const forkPad = {
  x: 0.061,
  y: 0.026,
  z: -0.0304,
  length: 0.006,
  width: 0.02,
  height: 0.008,
};
export const forkFront = forkPivot.x + forkPad.x + forkPad.length / 2;
const inner = forkPad.y - forkPad.width / 2;
const padZ = forkPivot.z + forkPad.z;

export interface ForkPatch {
  x: number;
  y: number;
  low: number;
  high: number;
}

// Intersect the actual near face with each pad separately. A projected
// bounding box alone can touch at a single corner, or fit between the lips.
export function forkPatches(
  kind: 'box' | 'can',
  x: number,
  y: number,
  bottom: number,
  face: { flat: boolean; heading: number; width: number; depth: number; height: number },
) {
  if (!face.flat || Math.abs(bottom) > 0.004) return;
  const low = Math.max(bottom, padZ - forkPad.height / 2);
  const high = Math.min(bottom + face.height, padZ + forkPad.height / 2);
  if (high <= low) return;
  const round = kind === 'can';
  const swap = Math.abs(Math.sin(face.heading)) > Math.SQRT1_2;
  const angle = round ? 0 : face.heading - (swap ? Math.PI / 2 : 0);
  const c = Math.abs(Math.cos(angle));
  const s = Math.sin(angle) * Math.sign(Math.cos(angle));
  const dx = (swap ? face.depth : face.width) / 2;
  const dy = (swap ? face.width : face.depth) / 2;
  const extent = round ? dx : dx * Math.abs(s) + dy * c;
  if (Math.abs(y) + extent > 0.028) return;
  const patches: ForkPatch[] = [];
  for (const side of [-1, 1]) {
    const outer = side * (y - dx * s) + dy * c;
    if (outer <= inner) return;
    // The curved wall of a can first touches the two inner edges.
    const py = side * (round ? inner : (inner + outer) / 2);
    const px = round ? x - Math.sqrt(dx * dx - (py - y) ** 2) : x - (dx + (py - y) * s) / c;
    // A small solver skin is allowed, never the gap to the chassis envelope.
    if (!Number.isFinite(px) || px < forkFront - 0.002 || px > forkFront + 0.0005) return;
    patches.push({ x: px, y: py, low, high });
  }
  return patches;
}
