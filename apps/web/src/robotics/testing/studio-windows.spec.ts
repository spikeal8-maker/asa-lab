import { stackWindows, decodeWindows } from '../studio-window-layout';
import { it, expect } from 'vitest';
import { drawingBounds, strokePath } from '../studio-pen';
import { windowBounds } from '../studio-windows';
it('keeps the header and resizer reachable after rotating a phone', () => {
  expect(windowBounds({ w: 800, h: 360, x: 75, y: 300 }, 320, 215)).toEqual({
    x: 6,
    y: 6,
    w: 308,
    h: 203,
  });
});
it('starts a fresh stroke after the tip loses contact', () => {
  const p = { xMeters: 0.3, yMeters: 0.2, headingRadians: 0 };
  expect(strokePath([p, { ...p, xMeters: 0.4 }, { ...p, xMeters: 0.6, penStart: true }], 500)).toBe(
    'M300.00 300.00 L400.00 300.00 M600.00 300.00',
  );
});
it('fits a small drawing with room for the stroke and keeps a single point visible', () => {
  const p = { xMeters: 0.3, yMeters: 0.2, headingRadians: 0 };
  expect(drawingBounds([], 500)).toBeUndefined();
  expect(drawingBounds([p], 500)).toBe('292 292 16 16');
  expect(drawingBounds([p, { ...p, xMeters: 0.4, yMeters: 0.25 }], 500)).toBe('290 240 120 70');
});

it('keeps the stack order and independent phone and desktop positions, even for closed panes', () => {
  const rect = { x: 64, y: 12, w: 260, h: 152 };
  const layout = {
    items: ['robot', 'sensors'],
    desktop: { field: rect, robot: { ...rect, x: 680 } },
    compact: { robot: rect },
  };
  expect(decodeWindows(JSON.stringify(layout))).toEqual(layout);
});
it('recovers from invalid, duplicate or stale preferences without putting tools off screen', () => {
  expect(decodeWindows('{')).toEqual(decodeWindows(null));
  expect(
    decodeWindows(
      '{"items":["bad","pen","pen","constructor"],"desktop":{"pen":{"x":1,"y":2,"w":3,"h":"4"}}}',
    ),
  ).toEqual({ items: ['pen'], desktop: {}, compact: {} });
});

it('raising and reopening an untouched pane preserves its location on both displays', () => {
  const opened = stackWindows(decodeWindows(null), ['sensors', 'pen']);
  const raised = stackWindows(opened, ['pen', 'sensors']);
  const restored = decodeWindows(JSON.stringify(raised));
  expect(restored.desktop).toEqual(opened.desktop);
  expect(restored.compact).toEqual(opened.compact);
  expect(stackWindows(stackWindows(restored, ['pen']), ['sensors', 'pen'])).toEqual(opened);
});
