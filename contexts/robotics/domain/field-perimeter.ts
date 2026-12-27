import type { RoboticsWorldDocument } from './world-document.js';

type Field = RoboticsWorldDocument['field'];
export const isRoundTable = (field: Field) =>
  field.table === 'circle' && field.widthMeters === field.heightMeters;

export function roundGap(field: Field, x: number, y: number) {
  const radius = field.widthMeters / 2;
  return radius - Math.hypot(x - radius, y - radius);
}

/** Shared tangent boxes, metres. The analytic surface is the inner face.
 * Overlap the outer corners so a small fast ball cannot slip through a seam. */
export function addRoundBorder(
  field: Field,
  thickness: number,
  wall: (x: number, y: number, width: number, depth: number, angle: number) => void,
) {
  const radius = field.widthMeters / 2,
    offset = radius + thickness / 2;
  const count = 96;
  const span = 2 * (radius + thickness) * Math.tan(Math.PI / count);
  for (let i = 0; i < count; i++) {
    const angle = (i * 2 * Math.PI) / count;
    wall(
      radius + offset * Math.cos(angle),
      radius + offset * Math.sin(angle),
      thickness,
      span,
      angle,
    );
  }
}

export function roundRay(field: Field, x: number, y: number, dx: number, dy: number) {
  const radius = field.widthMeters / 2;
  const ox = x - radius,
    oy = y - radius,
    length = dx * dx + dy * dy;
  if (length < 1e-12) return;
  const dot = dx * ox + dy * oy;
  const disc = dot * dot + length * (radius * radius - ox * ox - oy * oy);
  if (disc < 0) return;
  const t = (-dot + Math.sqrt(disc)) / length;
  return t >= 0 ? t : undefined;
}
