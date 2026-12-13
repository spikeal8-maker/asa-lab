import { expect, it } from 'vitest';
import { fitPublicView, panZoomPublicView, wheelZoomFactor } from './public-view-gesture';
const view = { x: 20, y: 30, width: 400, height: 200 };
const rect = { left: 10, top: 50, width: 400, height: 400 };
it('anchors pinch at the fingers including letterboxed content', () => {
  const center = { x: 210, y: 250 };
  const zoom = panZoomPublicView(view, rect, center, center, 0.5, 400);
  expect(zoom).toEqual({ x: 120, y: 80, width: 200, height: 100 });
  expect(panZoomPublicView(zoom, rect, center, center, 2, 400)).toEqual(view);
});
it('pans horizontally and vertically without changing the scale', () => {
  expect(panZoomPublicView(view, rect, { x: 110, y: 150 }, { x: 140, y: 190 }, 1, 400)).toEqual({
    x: -10,
    y: -10,
    width: 400,
    height: 200,
  });
});
it('bounds zoom and ignores a zero-sized viewport', () => {
  expect(
    panZoomPublicView(view, rect, { x: 100, y: 100 }, { x: 100, y: 100 }, 0.0001, 400).width,
  ).toBe(50);
  expect(
    panZoomPublicView(view, rect, { x: 100, y: 100 }, { x: 100, y: 100 }, 1000, 400).width,
  ).toBe(1600);
  expect(
    panZoomPublicView(view, { ...rect, width: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }, 1, 400),
  ).toBe(view);
});

it.each([
  [180000, 120],
  [120, 180000],
])('centres and inspects a %i by %i diagram', (w, h) => {
  const fit = fitPublicView([
    { x: -90000, y: -90000 },
    { x: w - 90000, y: h - 90000 },
  ]);
  expect(fit.x + fit.width / 2).toBe(w / 2 - 90000);
  expect(fit.y + fit.height / 2).toBe(h / 2 - 90000);
  expect(fit.width).toBeGreaterThan(w);
  expect(fit.height).toBeGreaterThan(h);
  const point = { x: 97, y: 169 };
  const enlarged = panZoomPublicView(fit, rect, point, point, 0.00001, fit.width);
  expect(Math.max(enlarged.width, enlarged.height)).toBeCloseTo(160);
});

it('normalizes wheel units and reverses off-centre zoom across the SVG margins', () => {
  expect(wheelZoomFactor(-3, 1, 400)).toBe(wheelZoomFactor(-48, 0, 400));
  expect(wheelZoomFactor(1, 2, 400)).toBe(wheelZoomFactor(400, 0, 400));
  const point = { x: 117, y: 199 };
  const near = panZoomPublicView(view, rect, point, point, wheelZoomFactor(-125, 0, 400), 400);
  const restored = panZoomPublicView(near, rect, point, point, wheelZoomFactor(125, 0, 400), 400);
  expect(near.width).toBeLessThan(view.width);
  expect(restored.x).toBeCloseTo(view.x);
  expect(restored.y).toBeCloseTo(view.y);
  expect(restored.width).toBeCloseTo(view.width);
});
