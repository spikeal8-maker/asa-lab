// Published ASA Robotics Studio v29 9d5fdcbb93c1c218506fce6fa7d40175994a6fd5.
// Keep product dimensions separate from descriptions and manufacturing notes.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFile } from 'node:fs/promises';
import { argv } from 'node:process';
const source = (p) => import(pathToFileURL(resolve(argv[2], 'src', p)).href);
const { PART_CATALOG } = await source('catalog.js');
const { importedCadModels } = await source('asset-data.js');
const mm = (n) => Number((Number(n || 0) * 1000).toFixed(1)).toLocaleString('ru-RU');
const sizes = {};
for (const part of Object.values(PART_CATALOG)) {
  const size = part.dimensions || importedCadModels[part.cadId]?.dimensions;
  const dimensions = part.diameter
    ? 'Ø ' + mm(part.diameter) + ' мм' + (part.width ? ' · ' + mm(part.width) + ' мм' : '')
    : size?.length === 3
      ? size.map(mm).join(' × ') + ' мм'
      : [part.width, part.depth, part.height].filter(Boolean).map(mm).join(' × ') +
        (part.width ? ' мм' : '');
  if (dimensions) sizes[part.id] = dimensions;
}
if (!sizes['breadboard-mini170']) throw Error('Missing Studio dimensions');
await writeFile(
  'apps/web/src/robotics/assets/studio-part-dimensions.json',
  JSON.stringify(sizes, null, 2) + '\n',
);
