import { it, expect } from 'vitest';
import { strokePath } from '../studio-pen';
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
