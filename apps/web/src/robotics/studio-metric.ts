export interface SideMetricScale {
  meters: number;
  cssPixels: number;
  label: string;
  /** Actual render inputs: left/right/top/bottom/zoom/CSS width/CSS height. */
  projection: readonly [number, number, number, number, number, number, number];
}

const metricFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 });

export function metricScale(
  metersPerPixel: number,
  projection: SideMetricScale['projection'],
): SideMetricScale | null {
  const width = projection[5];
  const maxPixels = Math.min(84, width - 32);
  const target = maxPixels * metersPerPixel;
  const power = 10 ** Math.floor(Math.log10(target));
  const meters = [5, 2, 1].map((factor) => factor * power).find((value) => value <= target);
  if (!meters || !Number.isFinite(meters)) return null;
  const cssPixels = meters / metersPerPixel;
  if (!Number.isFinite(cssPixels) || cssPixels <= 0 || cssPixels > maxPixels) return null;
  const unit = meters < 0.01 ? 'мм' : meters < 1 ? 'см' : 'м';
  const value = meters * (unit === 'мм' ? 1000 : unit === 'см' ? 100 : 1);
  if (!Number.isFinite(value) || value < 0.001) return null;
  return {
    meters,
    cssPixels,
    label: metricFormat.format(value) + ' ' + unit,
    projection,
  };
}
