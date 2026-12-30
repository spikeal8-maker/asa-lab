/* @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseElectronicsDocument } from '@asa-lab/electronics';
import { beforeAll, expect, it } from 'vitest';
import type { SchematicDocument } from '../../api';
import { AssemblyCatalog } from '../AssemblyCatalog';
import { assemblies, buildAssembly } from '../assemblies';
import { AssemblyPlacementError, placeAssembly } from '../assembly-placement';
import {
  configureProductionLibrary,
  type OwnerCatalogManifest,
} from '../production-manifest-adapter';
import { sceneBounds } from '../workbench-document';

beforeAll(() =>
  configureProductionLibrary(
    JSON.parse(
      readFileSync('apps/web/public/assets/electronics/component-database/catalog.json', 'utf8'),
    ) as OwnerCatalogManifest,
  ),
);

const blank: SchematicDocument = {
  schemaVersion: 4,
  components: [],
  connections: [],
  simulation: { running: false, maxIterations: 24 },
  viewport: { x: 90, y: -27, zoom: 1.25 },
};
const note = {
  id: 'uno',
  text: 'Ученическая схема',
  position: { x: 1500, y: 200 },
  size: { width: 260, height: 72 },
  fontSize: 18,
};
const pair = () => assemblies.find((a) => a.id === 'reverse-pair')!;

it.each(['four-digits', 'reverse-pair', 'rover'])(
  'adds another %s as a separate editable circuit',
  (id) => {
    const recipe = assemblies.find((a) => a.id === id)!;
    const src = buildAssembly(blank, recipe);
    expect(placeAssembly(blank, recipe)).toEqual(src);
    const initial: SchematicDocument = {
      ...src,
      schemaVersion: 5,
      annotations: [{ ...note, id: 'student-note' }],
    };
    const unchanged = JSON.stringify(initial);
    const next = placeAssembly(initial, recipe);
    expect(JSON.stringify(initial)).toBe(unchanged);
    expect(next.annotations).toBe(initial.annotations);
    expect(next.viewport).toBe(initial.viewport);
    expect(next.components.slice(0, src.components.length)).toEqual(src.components);
    expect(next.connections.slice(0, src.connections.length)).toEqual(src.connections);
    const inserted = {
      ...blank,
      components: next.components.slice(src.components.length),
      connections: next.connections.slice(src.connections.length),
    };
    expect(parseElectronicsDocument(inserted).ok).toBe(true);
    expect(parseElectronicsDocument(JSON.parse(JSON.stringify(next))).ok).toBe(true);
    expect(inserted.components.length).toBe(src.components.length);
    const a = sceneBounds(initial, true)!;
    const b = sceneBounds(inserted, true)!;
    expect(b.minX > a.maxX || b.minY > a.maxY || b.maxX < a.minX || b.maxY < a.minY).toBe(true);
    const first = inserted.components[0]!.position;
    const origin = src.components[0]!.position;
    const shift = (p: { x: number; y: number }) => ({
      x: p.x + (first.x - origin.x),
      y: p.y + (first.y - origin.y),
    });
    const ids = new Map(src.components.map(({ id }, i) => [id, inserted.components[i]!.id]));
    for (const [i, part] of src.components.entries()) {
      expect(inserted.components[i]).toEqual({
        ...part,
        id: ids.get(part.id),
        position: shift(part.position),
      });
    }
    for (const [i, wire] of src.connections.entries()) {
      expect(inserted.connections[i]).toMatchObject({
        from: { ...wire.from, componentId: ids.get(wire.from.componentId) },
        to: { ...wire.to, componentId: ids.get(wire.to.componentId) },
        color: wire.color,
        vertices: wire.vertices?.map(shift),
      });
    }
  },
);
it('keeps a document occupied only by annotations and avoids an out-of-range placement', () => {
  const base: SchematicDocument = {
    ...blank,
    schemaVersion: 5,
    annotations: [{ ...note, position: { x: 99999, y: 400 } }],
  };
  const doc = placeAssembly(base, pair());
  expect(doc.annotations).toEqual(base.annotations);
  expect(parseElectronicsDocument(doc).ok).toBe(true);
});
it('does not partially insert a group that exceeds the document size limit', () => {
  const validPart = buildAssembly(blank, pair()).components[0]!;
  const base = {
    ...blank,
    components: Array.from({ length: 300 }, (_, i) => ({ ...validPart, id: 'p' + i })),
  };
  expect(parseElectronicsDocument(base).ok).toBe(true);
  expect(() => placeAssembly(base, pair())).toThrow(AssemblyPlacementError);
  expect(base.components.length).toBe(300);
  expect(base.connections).toEqual([]);
});
it.each([
  [false, false, 'Сборка появится рядом'],
  [true, false, 'Остановите моделирование'],
  [false, true, 'Дождитесь завершения'],
] as const)(
  'shows a reason for disabled placement (running=%s, busy=%s)',
  (running, busy, notice) => {
    const panel = renderToStaticMarkup(
      createElement(AssemblyCatalog, {
        running,
        busy,
        empty: false,
        install: () => {},
        query: '',
      }),
    );
    const root = new DOMParser().parseFromString(panel, 'text/html');
    expect(root.body.textContent).toContain(notice);
    const buttons = root.querySelectorAll<HTMLButtonElement>('[data-assembly]');
    expect(Array.from(buttons, (b) => b.dataset.assembly)).toEqual(
      expect.arrayContaining(['four-digits', 'reverse-pair', 'rover']),
    );
    for (const b of buttons) expect(b.disabled).toBe(running || busy);
  },
);
