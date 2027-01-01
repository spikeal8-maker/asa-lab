// 45544 GLB in the axle support frame, with the tyre/caster pitch applied.
// Use the same solids for the moving collision shapes and load pickup.
export const forkPivot = { x: 0.04729, z: 0.05337 };
export const forkBarRadius = 0.0024;
export const forkPad = {
  x: 0.0649,
  y: 0.0265,
  z: -0.03013,
  length: 0.007,
  width: 0.019,
  height: 0.007,
};
const armX = forkPad.x + forkPad.length / 2;
export const forkFront = forkPivot.x + armX;
const inner = forkPad.y - forkPad.width / 2;
const padZ = forkPivot.z + forkPad.z;

// Front face centre follows the lever. Its projection onto the vertical
// side of a crate changes height and reach at the same time.
export function forkPose(degrees: number) {
  const angle = (degrees * Math.PI) / 180;
  const c = Math.cos(angle),
    s = Math.sin(angle);
  const x = armX * c - forkPad.z * s;
  const rise = armX * s + forkPad.z * (c - 1);
  return {
    x: forkPivot.x + x,
    rise,
    // Bound the rectangular pad around its rotated centre. The contact
    // lever uses the front edge, which is not the centre of this interval.
    z: padZ + forkPad.x * s + forkPad.z * (c - 1),
    halfHeight: (forkPad.height / 2) * Math.abs(c) + (forkPad.length / 2) * Math.abs(s),
    front:
      forkPivot.x +
      forkPad.x * c -
      forkPad.z * s +
      (forkPad.length / 2) * Math.abs(c) +
      (forkPad.height / 2) * Math.abs(s),
  };
}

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
  angleDegrees = 0,
) {
  const pad = forkPose(angleDegrees);
  if (!face.flat || Math.abs(bottom - pad.rise) > 0.004) return;
  const low = Math.max(bottom, pad.z - pad.halfHeight);
  const high = Math.min(bottom + face.height, pad.z + pad.halfHeight);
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
    if (!Number.isFinite(px) || px < pad.front - 0.002 || px > pad.front + 0.0005) return;
    patches.push({ x: px, y: py, low, high });
  }
  return patches;
}
