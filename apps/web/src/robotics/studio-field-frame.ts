import type { RoboticsPoint } from '@asa-lab/robotics/world-document';

type Extents = { widthMeters: number; heightMeters: number };
type Axis = keyof RoboticsPoint;

// Studio v29 places the origin at the centre, Z (labelled Y) toward
// the viewer. Lab stores metres from the near left corner, Y away.
export function studioAxis(field: Extents, axis: Axis, span = 0) {
  const horizontal = axis === 'xMeters';
  const half = ((horizontal ? field.widthMeters : field.heightMeters) - span) / 2;
  const direction = horizontal ? 1 : -1;
  return {
    min: -half * 100,
    max: half * 100,
    read: (metres: number) => direction * (metres - half) * 100,
    write: (centimetres: number) => half + (direction * centimetres) / 100,
  };
}
const wrap = (rad: number) => Math.atan2(Math.sin(rad), Math.cos(rad));
export const studioCourse = (heading: number) => (wrap(heading - Math.PI / 2) * 180) / Math.PI;
export const labHeading = (course: number) => wrap(((course + 90) * Math.PI) / 180);
