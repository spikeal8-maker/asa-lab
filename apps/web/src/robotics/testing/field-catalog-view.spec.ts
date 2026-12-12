import { describe, expect, it } from 'vitest';
import { fieldCatalogCards } from '../field-catalog-view';
import { FIELD_CATALOG } from '../field-object-presets';

describe('Studio field object palette', () => {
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

  it('combines category, Russian words and decimal dimensions', () => {
    expect(fieldCatalogCards('props', '  ЛЕГКИЙ   2 см ').map(({ id }) => id)).toEqual(['foam-20']);
    expect(fieldCatalogCards('ball', 'теннис 2.7').map(({ id }) => id)).toEqual([
      'ball-table-tennis',
    ]);
    expect(fieldCatalogCards('books', 'теннис')).toEqual([]);
    expect(fieldCatalogCards('structures', 'доска').map(({ id }) => id)).toEqual(['wall-board']);
  });
});
