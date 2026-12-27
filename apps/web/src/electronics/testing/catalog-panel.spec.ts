import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { parseElectronicsDocument } from '@asa-lab/electronics';
import type { SchematicDocument } from '../../api';
import { addComponentToDocument } from '../workbench-document';
import {
  catalogCards,
  catalogEntry,
  type ComponentCategory,
  familyMatchesCategory,
  filterCatalog,
  workbenchCatalog,
} from '../component-catalog';
import {
  configureProductionLibrary,
  type OwnerCatalogManifest,
} from '../production-manifest-adapter';

beforeAll(() => {
  const file = resolve(
    process.cwd(),
    'apps/web/public/assets/electronics/component-database/catalog.json',
  );
  configureProductionLibrary(JSON.parse(readFileSync(file, 'utf8')) as OwnerCatalogManifest);
});

describe('component library search', () => {
  it('restores the selected shelf and its order when the query is cleared', () => {
    const families = workbenchCatalog();
    const power = families.filter((f) => familyMatchesCategory(f, 'power'));
    expect(power.length).toBeGreaterThan(0);
    expect(filterCatalog(families, 'power', '  ')).toEqual(power);
    expect(filterCatalog(families, 'power', 'резистор')[0]?.familyId).toBe('resistor');
    expect(filterCatalog(families, 'power', '')).toEqual(power);
    expect(filterCatalog(families, 'all', '')).toEqual(families);
  });
  it.each([
    ['HC SR04', 'ultrasonic-sensor'],
    ['hc–sr04', 'ultrasonic-sensor'],
    ['HCSR04', 'ultrasonic-sensor'],
    ['l298n драйвер', 'l298n-motor-driver'],
    ['датчик   движения', 'pir-sensor'],
    ['4 × AA', 'battery-holder-aa'],
    ['4хАА', 'battery-holder-aa'],
    ['18650', 'battery-holder-aa'],
    ['882 макетка', 'breadboard'],
    ['полевой', 'transistor'],
    ['СЕРВОПРИВОД', 'servo'],
    ['желтый мотор', 'gearmotor'],
    ['пищалка', 'piezo'],
    ['ардуино', 'arduino-uno'],
    ['диод', 'diode'],
  ])('finds %s across categories and ranks names ahead of descriptions', (query, id) => {
    const hits = filterCatalog(workbenchCatalog(), 'power', query);
    expect(hits[0]?.familyId).toBe(id);
    expect(hits.filter((family) => family.familyId === id)).toHaveLength(1);
  });
  it('returns every family by its displayed name and does not invent a result for an empty token', () => {
    const families = workbenchCatalog();
    for (const family of families) {
      expect(filterCatalog(families, 'all', family.familyLabel)).toContain(family);
    }
    expect(filterCatalog(families, 'all', 'датчик zzznicht')).toEqual([]);
    expect(filterCatalog(families, 'all', '---')).toEqual([]);
  });
});

describe('component cards in a dedicated shelf', () => {
  const cards = (category: ComponentCategory, query = '') =>
    catalogCards(workbenchCatalog(), category, query);
  const variants = (category: ComponentCategory, familyId: string) =>
    cards(category)
      .filter((card) => card.family.familyId === familyId)
      .map((card) => card.variant.variantId);
  it('keeps overview shelves grouped and expands the actual variants in each category', () => {
    for (const category of ['all', 'basic'] as const) {
      expect(cards(category).map((card) => card.family.familyId)).toEqual(
        workbenchCatalog()
          .filter((f) => familyMatchesCategory(f, category))
          .map((f) => f.familyId),
      );
    }
    expect(variants('prototyping', 'breadboard')).toEqual([
      'breadboard-small',
      'breadboard-medium',
      'breadboard-large',
    ]);
    expect(variants('semiconductors', 'transistor')).toEqual([
      'transistor-npn',
      'transistor-pnp',
      'transistor-fet',
    ]);
    expect(variants('semiconductors', 'diode')).toEqual(['diode-do35', 'diode-do41']);
    expect(variants('sensors', 'ultrasonic-sensor')).toEqual([
      'ultrasonic-sensor',
      'ultrasonic-hc-sr04',
    ]);
    expect(variants('output', 'piezo')).toEqual(['piezo-passive-buzzer', 'piezo-disc']);
    expect(variants('power', 'battery-holder-aa')).toEqual([
      ...[1, 2, 3, 4, 6, 8].map((n) => 'battery-holder-aa-' + n),
      'li-ion-18650-1',
      'li-ion-18650-2',
    ]);
  });

  it.each([
    ['макетка 882', 'breadboard-large'],
    ['170 точек', 'breadboard-small'],
    ['DO 41', 'diode-do41'],
    ['PNP', 'transistor-pnp'],
    ['полевой', 'transistor-fet'],
    ['PING', 'ultrasonic-sensor'],
    ['HC SR04', 'ultrasonic-hc-sr04'],
    ['пьезодиск', 'piezo-disc'],
    ['пьезозуммер', 'piezo-passive-buzzer'],
    ['4хАА', 'battery-holder-aa-4'],
    ['1 × 18650', 'li-ion-18650-1'],
    ['2х18650', 'li-ion-18650-2'],
  ])('picks the actual model for %s across categories', (query, id) => {
    expect(cards('power', query).map((card) => card.variant.variantId)).toEqual([id]);
  });

  it('does not silently substitute the default holder for an unavailable size', () => {
    expect(cards('all', '5×AA')).toEqual([]);
    expect(cards('all', '3×18650')).toEqual([]);
  });

  it('uses the same model, terminals and dimensions on the card, in the document and after parsing', () => {
    const blank: SchematicDocument = {
      schemaVersion: 4,
      components: [],
      connections: [],
      simulation: { running: false, maxIterations: 24 },
      viewport: { x: 0, y: 0, zoom: 1 },
    };
    const families = workbenchCatalog();
    for (const category of new Set(families.map((f) => f.categoryId))) {
      const shelf = catalogCards(families, category, '');
      expect(new Set(shelf.map((c) => c.label)).size).toBe(shelf.length);
      for (const { variant } of shelf) {
        const { entry } = variant;
        if (!variant.enabled) continue;
        const { document, component } = addComponentToDocument(
          blank,
          entry,
          { x: 500, y: 300 },
          'part',
        );
        const parsed = parseElectronicsDocument(JSON.parse(JSON.stringify(document)));
        if (!parsed.ok) throw Error(variant.variantId + ' ' + parsed.message);
        const saved = parsed.document.components[0]!;
        expect(saved.componentTypeId).toBe(entry.key);
        expect(saved.variantId).toBe(entry.key);
        expect(component.pinIds).toEqual(Object.keys(entry.terminals));
        expect(saved.pinIds).toEqual(component.pinIds);
        expect(saved.stateProperties).toEqual(component.stateProperties);
        expect(catalogEntry(component)?.physicalSizeMm).toEqual(entry.physicalSizeMm);
        if (variant.variantId.startsWith('li-ion-')) {
          expect(saved.stateProperties?.['cellFormat']).toBe('18650');
          expect(saved.value).toBe(variant.variantId === 'li-ion-18650-1' ? 3.7 : 7.4);
        }
      }
    }
  });
});
