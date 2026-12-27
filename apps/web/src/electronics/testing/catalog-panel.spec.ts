import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { familyMatchesCategory, filterCatalog, workbenchCatalog } from '../component-catalog';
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
