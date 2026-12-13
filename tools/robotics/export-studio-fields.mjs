// Generate from the owner's published Studio 9d5fdcbb93c1c218506fce6fa7d40175994a6fd5.
// Run with the path to its source checkout, with its own dependencies installed.
// Only authored scene data crosses the boundary. Runtime, units and collisions belong to Lab.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFile } from 'node:fs/promises';
import { argv } from 'node:process';
const source = (p) => import(pathToFileURL(resolve(argv[2], 'src', p)).href);
const { FIELD_PRESETS, createFieldPresetV9 } = await source('field-catalog-v9.js');
const { robotPresetConfig } = await source('robot-presets-v14.js');
const { createPusherExperiment } = await source('pusher-experiment-v6.js');
const { getRobotMechanics } = await source('robot-model.js');
const robot = robotPresetConfig('user');
const round = (n) => Math.round(n * 1e6) / 1e6;
// Ramer–Douglas–Peucker. The stroke error stays below a millimetre.
function simplify(points) {
  if (points.length < 3) return points;
  const [x, y] = points[0],
    last = points.at(-1),
    dx = last[0] - x,
    dy = last[1] - y;
  let max = 0.0009,
    index = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const u = points[i][0] - x,
      v = points[i][1] - y;
    const t = Math.max(0, Math.min(1, (u * dx + v * dy) / (dx * dx + dy * dy || 1)));
    const error = Math.hypot(u - t * dx, v - t * dy);
    if (error > max) {
      index = i;
      max = error;
    }
  }
  return index
    ? [...simplify(points.slice(0, index + 1)).slice(0, -1), ...simplify(points.slice(index))]
    : [points[0], last];
}
const data = FIELD_PRESETS.map(({ id, label, description, size }) => {
  const preset = createFieldPresetV9(id, { robot, seed: 1 });
  // Studio renders a generic thumbnail but fits the live experiment to the upper SG90.
  const experiment =
    id === 'pusher'
      ? createPusherExperiment({ ...robot, servoLevel: 'upper' }, { support: 'cup' })
      : null;
  const { field, objects, lines } = experiment
    ? { ...preset, field: { ...preset.field, ...experiment.field }, objects: experiment.objects }
    : preset;
  const axleZ = experiment ? getRobotMechanics(robot).wheelZ : 0;
  const { width, depth, start } = field;
  const xy = (x, z) => [round(x + width / 2), round(depth / 2 - z)];
  const orientation = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  return {
    id,
    label,
    description,
    size,
    width,
    depth,
    grid: field.gridStep || 0.3,
    circle: field.shape === 'circle',
    color: field.color || '#ffffff',
    start: [...xy(start.x, start.z + axleZ), orientation(Math.PI / 2 + start.yaw)],
    objects: objects.map((o) => ({
      variant: o.variantId,
      label: o.label,
      position: xy(o.x, o.z),
      base: o.y || 0,
      angle: orientation(o.rotation || 0),
      w: o.width || 0,
      d: o.depth || 0,
      h: o.height || 0,
      r: o.radius || 0,
      color: o.color,
      mass: o.mass,
    })),
    strokes: lines
      .filter((l) => l.points?.length)
      .map((l) => {
        const pts = l.points.map(([x, z]) => xy(x, z));
        if (l.closed) pts.push(pts[0]);
        return { color: l.color, width: l.width, points: simplify(pts) };
      }),
    texts: lines
      .filter((l) => l.text)
      .map((l) => ({
        text: l.text,
        color: l.color,
        position: xy(l.x, l.z),
        size: l.fontSize || 0.045,
        angle: l.rotation || 0,
      })),
  };
});
if (data.length !== 37) throw new Error('Expected the published Studio field library');
await writeFile('apps/web/src/robotics/assets/studio-fields.json', JSON.stringify(data) + '\n');
