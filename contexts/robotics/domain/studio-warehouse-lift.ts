// The same axle-frame solids are consumed by the rigid-body solver and the
// Three.js assembly. Distances are in metres, masses in kg. This is a new
// educational rack attachment, not the geometry of the Technic lever.
export const openGap = 0.058;
export const liftTravel = (degrees: number) => degrees * 0.001;
export function warehouseParts(model: 'user' | 'round', upperDeck = true) {
  const tt = model === 'user',
    deck = tt ? 0.047 : 0.0302;
  const parts: {
    name: string;
    x: number;
    y: number;
    z: number;
    length: number;
    width: number;
    height: number;
    mass: number;
    colour: number;
    moving: boolean;
    side: number;
  }[] = [];
  const steel = 0x9eaebd,
    black = 0x263344,
    orange = 0xe68c22;
  function box(
    name: string,
    x: number,
    y: number,
    z: number,
    l: number,
    w: number,
    h: number,
    grams: number,
    colour: number,
    moving = false,
    side = 0,
  ) {
    parts.push({
      name,
      x: x / 1000,
      y: y / 1000,
      z: z / 1000,
      length: l / 1000,
      width: w / 1000,
      height: h / 1000,
      mass: grams / 1000,
      colour,
      moving,
      side,
    });
  }
  const rear = tt ? -95 : -73;
  const base = upperDeck ? (tt ? 81 : 69.2) : deck * 1000;
  box('counterweight', rear, 0, 119, 30, 78, 26, 155, black);
  for (const side of [-1, 1]) {
    const y = side * 34;
    box('rear-brace', rear, side * (tt ? 27 : 26), (106 + base) / 2, 7, 6, 106 - base, 3, steel);
    box('foot', 76, y, deck * 1000 + 3, 44, 8, 6, 2, black);
    box('rack', 94, y, 79, 8, 8, 148, 5, steel);
    box('guide', 101, y, 22, 6, 9, 25, 2, orange, true);
    box('finger', 126, y, 22, 44, 10, 20, 3, black, true, side);
  }
  box('motor', 94, 0, 148, 14, 76, 16, 14, orange);
  box('slide', 102, 0, 22, 4, 60, 16, 4, steel, true);
  return parts;
}

// Both 20 mm pads must overlap a pair of opposed faces. An edge, a tilted
// item or a box adjacent to one finger cannot establish a two-sided grip.
export function jawContact(
  kind: 'box' | 'can',
  x: number,
  y: number,
  z: number,
  angle: number,
  face: { flat: boolean; heading: number; width: number; depth: number; height: number },
) {
  if (!face.flat) return;
  const swap = kind === 'box' && Math.abs(Math.sin(face.heading)) > Math.SQRT1_2;
  const tilt = kind === 'can' ? 0 : face.heading - (swap ? Math.PI / 2 : 0);
  const c = Math.abs(Math.cos(tilt)),
    s = Math.sin(tilt) * Math.sign(Math.cos(tilt));
  if (Math.abs(s) > 0.08) return;
  const half = (swap ? face.width : face.depth) / 2;
  const reach = (swap ? face.depth : face.width) / 2;
  if (half < 0.009 || half + Math.abs(y) > openGap / 2 + 0.0002 || Math.abs(y) > 0.002) return;
  const mid = 0.022 + liftTravel(angle);
  const low = Math.max(mid - 0.01, z - face.height / 2),
    high = Math.min(mid + 0.01, z + face.height / 2);
  if (high - low < 0.009) return;
  const points = [];
  for (const side of [-1, 1]) {
    const center = x - side * half * s;
    const a = Math.max(0.104, center - reach * c),
      b = Math.min(0.148, center + reach * c);
    if (b - a < 0.014) return;
    for (const px of kind === 'can' ? [center] : [a + 0.002, b - 0.002]) {
      if (px < 0.104 || px > 0.148) return;
      const py = y + side * half * c + ((px - center) * s) / c;
      if (Math.abs(Math.abs(py) - half) > 0.0021) return;
      points.push({ x: px, y: py, low, high });
    }
  }
  return { points, gap: half * 2 };
}

// Estimated rack drive, 2 N peak on a 10 mm pinion. Both pads squeeze
// at 2 N each. A smoother load may slip before the motor reaches stall.
export const rackForce = 2;
export const clampForce = (coefficient: number) => Math.min(rackForce, 4 * coefficient);
export const carriageKg = 0.014;
