import { PART_CATALOG } from './assets/studio-constructor/native.js';

const toMilli = (value: number) => Number((value * 1000).toFixed(2)).toLocaleString('ru');
export function StudioPartInfo({ id }: { id: string }) {
  const part = PART_CATALOG[id];
  if (!part) return null;
  const { manufacturer, productUrl, sourceUrl, width, height, depth, mass } = part;
  return (
    <section className="studio-part-facts" aria-label="Характеристики детали">
      {manufacturer && <strong>{manufacturer}</strong>}
      {width && height && depth ? (
        <span>{[width, depth, height].map(toMilli).join(' × ')} мм</span>
      ) : null}
      {mass && mass > 0 ? <span>Масса по каталогу · {toMilli(mass)} г</span> : null}
      {productUrl?.startsWith('https://') && (
        <a href={productUrl} target="_blank" rel="noopener noreferrer">
          {/\.pdf(?:[?#]|$)/i.test(productUrl) ? 'Документация' : 'Страница товара'} ↗
        </a>
      )}
      {sourceUrl?.startsWith('https://') && sourceUrl !== productUrl && (
        <a href={sourceUrl} target="_blank" rel="noopener noreferrer">
          Источник данных ↗
        </a>
      )}
    </section>
  );
}
