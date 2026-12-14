import { readFileSync } from 'node:fs';
import atlas from '../assets/studio-field-catalog.json';
import { describe, expect, it } from 'vitest';
import { fieldCatalogCards } from '../field-catalog-view';
import { FIELD_CATALOG } from '../field-object-presets';

describe('Studio field object palette', () => {
  it('only offers calibrated Studio objects, including after a search', () => {
    const studio = FIELD_CATALOG.filter((item) => item.studio);
    expect(
      fieldCatalogCards('', '', true)
        .map((c) => c.id)
        .sort(),
    ).toEqual(studio.map((c) => c.id).sort());
    expect(fieldCatalogCards('lab', '', true)).toEqual([]);
    expect(fieldCatalogCards('ball', 'мяч', true).every((c) => c.studio)).toBe(true);
  });
  it('orders the first rows as balls, cans and blocks without losing calibrated Lab samples', () => {
    const cards = fieldCatalogCards('', '');
    expect(cards.slice(0, 11).map(({ kind }) => kind)).toEqual([
      'ball',
      'ball',
      'ball',
      'ball',
      'ball',
      'ball',
      'can',
      'can',
      'can',
      'can',
      'box',
    ]);
    expect(cards).toHaveLength(FIELD_CATALOG.length);
    expect(fieldCatalogCards('lab', '')).toEqual(FIELD_CATALOG.filter((item) => !item.studio));
    expect(cards.every((card) => FIELD_CATALOG.includes(card))).toBe(true);
  });

  it('packs exactly one frame per calibrated object and stamp in a bounded WebP', () => {
    const ids = [
      ...FIELD_CATALOG.map((item) => item.id),
      'stamp-straight',
      'stamp-straight-inverse',
      'stamp-turn',
      'stamp-turn-inverse',
      'stamp-cross',
      'stamp-cross-inverse',
      'stamp-t-junction',
      'stamp-t-junction-inverse',
      'stamp-diagonal',
      'stamp-diagonal-inverse',
      'stamp-edge-corner',
      'stamp-edge-corner-inverse',
      'stamp-zone-start',
      'stamp-zone-checkpoint',
      'stamp-zone-finish',
    ];
    expect(fieldCatalogCards('', '', true)).toHaveLength(26);
    expect([...atlas.ids].sort()).toEqual(ids.sort());
    expect(atlas.rows * atlas.columns).toBeGreaterThanOrEqual(ids.length);
    const webp = readFileSync(new URL('../assets/studio-field-catalog.webp', import.meta.url));
    expect(webp.toString('ascii', 8, 12)).toBe('WEBP');
    expect(webp.length).toBeLessThanOrEqual(120 * 1024);
  });

  it('combines category, Russian words and decimal dimensions', () => {
    expect(fieldCatalogCards('props', '  ЛЕГКИЙ   2 см ').map(({ id }) => id)).toEqual(['foam-20']);
    expect(fieldCatalogCards('ball', 'теннис 2.7').map(({ id }) => id)).toEqual([
      'ball-table-tennis',
    ]);
    expect(fieldCatalogCards('books', 'теннис')).toEqual([]);
    expect(fieldCatalogCards('structures', 'доска').map(({ id }) => id)).toEqual(['wall-board']);
  });
});
