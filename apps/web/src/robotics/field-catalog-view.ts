import { itemFamily, itemFamilies } from './studio-field-items';
import {
  FIELD_CATALOG,
  fieldItemCategory,
  type FieldCatalogItem,
  type FieldItemCategory,
} from './field-object-presets';

// Keep the Studio display order separate from the authored presets and their calibrations.
function paletteOrder(item: FieldCatalogItem) {
  return item.studio ? itemFamilies.indexOf(itemFamily(item.id)) : itemFamilies.length;
}

function searchable(text: string) {
  return text.toLowerCase().replaceAll('ё', 'е').replaceAll('.', ',').replace(/\s+/g, ' ');
}

const rows = [...FIELD_CATALOG]
  .sort((a, b) => paletteOrder(a) - paletteOrder(b))
  .map((item) => ({
    item,
    category: fieldItemCategory(item),
    text: searchable(item.label + ' ' + item.detail),
  }));

export function fieldCatalogCards(
  category: FieldItemCategory | '',
  query: string,
  studioOnly = false,
) {
  const words = searchable(query).trim().split(' ');
  return rows
    .filter(
      (row) =>
        (!studioOnly || row.category !== 'lab') &&
        (!category || category === row.category) &&
        words.every((word) => row.text.includes(word)),
    )
    .map((row) => row.item);
}
