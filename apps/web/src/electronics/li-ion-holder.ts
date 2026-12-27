import type { ProductionCatalogItem } from './production-manifest-adapter';

// Keep the existing electrical identity and BAT terminals. The selector id is
// never persisted as a new catalogue/model identity.
export const liIonHolders = [1, 2].map((count) => ({
  id: 'li-ion-18650-' + count,
  holder: 'battery-holder-aa-' + count,
  label: count + ' × 18650 · ' + (3.7 * count).toLocaleString('ru-RU') + ' В',
  value: 3.7 * count,
  // Educational series resistance, not a measured DC discharge curve.
  // KBS INR18650E IS-2600, Rev 8.20.24, p. 1 (46 ± 5 mΩ at 1 kHz).
  resistance: 0.05 * count,
}));

// Wired holders, projected onto the workbench in mm. SparkFun dimensions:
// https://www.sparkfun.com/battery-holder-1x18650-wire-leads.html
// https://www.sparkfun.com/battery-holder-2x18650-wire-leads.html
const height = 74.5;
const cache = new WeakMap<ProductionCatalogItem, ProductionCatalogItem>();

// Original drawing in mm. The left cell in the series pair faces the other
// way. Keep the printing legible in the same direction on both sleeves.
function cell(x: number, reversed: boolean): string {
  return `<g transform="translate(${x} 38)">
    <g transform="rotate(${reversed ? 180 : 0})">
      <path fill="url(#metal)" d="M-3 -34h6v2h-6zM-5 32h10v1h-10z"/>
      <path fill="none" stroke="url(#metal)" stroke-width=".55" d="M-5 33l10 .6-10 .7 10 .7"/>
      <rect x="-9.1" y="-32.5" width="18.2" height="65" rx="1.1" fill="url(#wrap)"/>
      <path stroke="#073942" opacity=".45" stroke-width=".35" d="M-9 -30.6h18M-9 31.5h18"/>
      <path stroke="#d9fffe" opacity=".4" stroke-width=".35" d="M-9 -31h18M-9 31.1h18"/>
      <path fill="none" stroke="#033d4c" stroke-width="1" stroke-linecap="round"
        d="M-2 -25h4m-2 -2v4M-2 25h4"/>
    </g>
    <g transform="rotate(-90)" fill="#072f40" font-family="Arial,sans-serif" text-anchor="middle">
      <text y="-.65" font-size="6.3" font-weight="700" letter-spacing=".22">18650</text>
      <text y="5" font-size="4.3" font-weight="600">3,7 В</text>
    </g>
  </g>`;
}

// No user-supplied markup or URLs. The same image serves the body, hit
// mask, selection outline and offline editor, without a separate overlay.
function image(width: number, pair: boolean, negative: number, positive: number): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">
    <defs>
      <linearGradient id="wrap">
        <stop stop-color="#116073"/><stop offset=".12" stop-color="#23a7ad"/>
        <stop offset=".32" stop-color="#81e0d6"/><stop offset=".5" stop-color="#51d5ca"/>
        <stop offset=".77" stop-color="#33c2bf"/><stop offset="1" stop-color="#096072"/>
      </linearGradient>
      <linearGradient id="metal">
        <stop stop-color="#6d7980"/><stop offset=".36" stop-color="#f9faf7"/>
        <stop offset=".72" stop-color="#b8c3c7"/><stop offset="1" stop-color="#69747c"/>
      </linearGradient>
    </defs>
    <path stroke="#171c22" stroke-width="1.4" d="M${negative} .9v3"/>
    <path stroke="#dc3437" stroke-width="1.4" d="M${positive} .9v3"/>
    <rect y="2.6" width="${width}" height="71.9" rx=".95" fill="#292f36"/>
    <rect x=".65" y="3.4" width="${width - 1.3}" height="70.25" rx=".6" fill="#101820"/>
    ${pair ? cell(width / 2 - 9.65, true) + cell(width / 2 + 9.65, false) : cell(width / 2, false)}
    <path fill="#292f36" d="M0 25q2.1 1.8 2.1 6v14q0 4.2-2.1 6ZM${width} 25q-2.1 1.8-2.1 6v14q0 4.2 2.1 6Z"/>
  </svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

export function lithiumGeometry(base: ProductionCatalogItem): ProductionCatalogItem {
  const cached = cache.get(base);
  if (cached) return cached;
  const pack = liIonHolders.find((variant) => variant.holder === base.key);
  if (!pack) return base;
  const pair = base.key === 'battery-holder-aa-2';
  const width = pair ? 40.8 : 21.5;
  const dx = (width - base.physicalSizeMm.width) / 2;
  const terminals = Object.fromEntries(
    Object.entries(base.terminals).map(([id, pin]) => [id, { ...pin, xMm: pin.xMm + dx }]),
  );
  const holder = {
    ...base,
    label: 'Батарейный отсек ' + pack.label,
    variantLabel: pack.label,
    defaultValue: pack.value,
    defaultStateProperties: {
      ...base.defaultStateProperties,
      cellFormat: '18650',
      internalResistanceOhm: pack.resistance,
      maxContinuousCurrentAmp: 2.55,
    },
    asset: image(width, pair, terminals['BAT-']!.xMm, terminals['BAT+']!.xMm),
    physicalSizeMm: { width, height },
    viewBox: { x: 0, y: 0, width, height },
    terminals,
  };
  cache.set(base, holder);
  return holder;
}
