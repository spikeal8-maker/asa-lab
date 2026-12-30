/* @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { parseElectronicsDocument } from '@asa-lab/electronics';
import { advanceElectronicsToHorizon } from '@asa-lab/electronics/engine';
import type { SchematicDocument } from '../../api';
import {
  configureProductionLibrary,
  type OwnerCatalogManifest,
} from '../production-manifest-adapter';
import {
  catalogCards,
  catalogEntry,
  workbenchCatalog,
  terminalPosition,
} from '../component-catalog';
import { addComponentToDocument } from '../workbench-document';
import { applyRuntimeComponentOverrides } from '../workbench-runtime-controls';
import { isLineSensor, lineReflectance, lineSensorPosition } from '../line-sensor';
import { LineSensorControls } from '../LineSensorControls';
import { ComponentPreview } from '../component-preview';
import { SchematicView, BomView } from '../AlternateWorkbenchViews';

beforeAll(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const path = resolve(
    process.cwd(),
    'apps/web/public/assets/electronics/component-database/catalog.json',
  );
  configureProductionLibrary(JSON.parse(readFileSync(path, 'utf8')) as OwnerCatalogManifest);
});
function pair() {
  const blank: SchematicDocument = {
    schemaVersion: 4,
    components: [],
    connections: [],
    simulation: { running: false, maxIterations: 24 },
    viewport: { x: 0, y: 0, zoom: 1 },
  };
  const first = addComponentToDocument(blank, 'line-sensor', { x: 130, y: 190 }, 'left');
  return addComponentToDocument(first.document, 'line-sensor', { x: 240, y: 190 }, 'right')
    .document;
}
function sample(left: number, right: number, loaded = false, open = false) {
  const doc = pair();
  const wires = [
    ['left', 'terminal-1', 'uno', 'power-gnd-1'],
    ['right', 'terminal-1', 'uno', 'power-gnd-1'],
    ...(!open ? [['left', 'terminal-2', 'uno', 'power-5v']] : []),
    ['right', 'terminal-2', 'uno', 'power-5v'],
    ['left', 'wiper', 'uno', 'a0'],
    ['right', 'wiper', 'uno', 'a1'],
    ...(loaded
      ? [
          ['left', 'wiper', 'r', 'a'],
          ['r', 'b', 'uno', 'power-gnd-1'],
        ]
      : []),
  ];
  const parsed = parseElectronicsDocument(
    JSON.parse(
      JSON.stringify({
        ...doc,
        components: [
          ...doc.components,
          {
            id: 'uno',
            kind: 'visual',
            componentTypeId: 'arduino-uno',
            value: 5,
            position: { x: 0, y: 0 },
            pinIds: ['d13', 'a0', 'a1', 'power-5v', 'power-3v3', 'power-gnd-1'],
            stateProperties: {
              arduinoSource:
                'int l=0;int r=0;void setup(){}void loop(){l=analogRead(A0);r=analogRead(A1);delay(1);}',
            },
          },
          ...(loaded
            ? [{ id: 'r', kind: 'resistor', value: 10000, position: { x: 50, y: 0 } }]
            : []),
        ],
        connections: wires.map(([ca, pa, cb, pb], i) => ({
          id: 'c' + i,
          from: { componentId: ca, terminal: pa },
          to: { componentId: cb, terminal: pb },
        })),
      }),
    ),
  );
  if (!parsed.ok) throw Error(parsed.message);
  const result = advanceElectronicsToHorizon(parsed.document, {
    requestedHorizonMicroseconds: 3000,
    inputEvents: [
      {
        atMicroseconds: 200,
        targetId: 'left',
        operation: 'wiperPosition',
        payload: lineSensorPosition(left),
      },
      {
        atMicroseconds: 400,
        targetId: 'right',
        operation: 'wiperPosition',
        payload: lineSensorPosition(right),
      },
    ],
  });
  expect(result.diagnostics).toEqual([]);
  expect(result.executionStatus).toBe('ready');
  return JSON.parse(result.state.continuation!.serializedState).boards[0].runtime.variables;
}
describe('reflective line probes', () => {
  it('uses the same three pins, compact artwork and model after a save, without changing ordinary potentiometers', () => {
    const card = catalogCards(workbenchCatalog(), 'sensors', '').find(
      (row) => row.family.familyId === 'line-sensor',
    )!;
    expect(card.label).toBe('Датчик линии');
    expect(catalogEntry(card.variant.componentTypeId)).toBe(card.variant.entry);
    expect(card.variant.entry.key).toBe('potentiometer');
    expect(
      catalogCards(workbenchCatalog(), 'all', 'отражение').map((c) => c.family.familyId),
    ).toContain('line-sensor');
    const doc = pair();
    const parsed = parseElectronicsDocument(JSON.parse(JSON.stringify(doc)));
    if (!parsed.ok) throw Error(parsed.message);
    const restored: SchematicDocument = JSON.parse(JSON.stringify(parsed.document));
    const part = restored.components[0]!;
    expect(part.stateProperties).toEqual({ resistanceUnit: 'kΩ', lineSensor: 'reflectance-v1' });
    expect(part.stateProperties).toEqual(doc.components[0]!.stateProperties);
    expect(isLineSensor(part)).toBe(true);
    expect(part.pinIds).toEqual(['terminal-1', 'terminal-2', 'wiper']);
    const entry = catalogEntry(part)!;
    expect(entry.asset).toEqual(card.variant.entry.asset);
    expect(entry.physicalSizeMm).toEqual({ width: 12, height: 43 });
    expect(Object.values(entry.terminals).map((p) => p.label)).toEqual(['GND', '+5V', 'AO']);
    expect(
      terminalPosition(part, part.position, 'wiper')!.x -
        terminalPosition(part, part.position, 'terminal-2')!.x,
    ).toBeCloseTo(12.7);
    const pot = addComponentToDocument(doc, 'potentiometer', { x: 400, y: 140 }, 'knob').component;
    expect(isLineSensor(pot)).toBe(false);
    expect(catalogEntry(pot)?.asset).not.toEqual(entry.asset);
  });

  it('labels each probe on the drawing and lists them separately from an ordinary divider', () => {
    const doc = addComponentToDocument(
      pair(),
      'potentiometer',
      { x: 400, y: 140 },
      'knob',
    ).document;
    const document: SchematicDocument = {
      ...doc,
      components: doc.components.map((part) =>
        part.id === 'left' ? { ...part, name: 'Линия слева · A0' } : part,
      ),
      connections: ['terminal-1', 'terminal-2', 'wiper'].map((terminal, i) => ({
        id: 'net' + i,
        from: { componentId: 'left', terminal },
        to: { componentId: 'knob', terminal },
      })),
    };
    const drawing = renderToStaticMarkup(
      createElement(SchematicView, {
        document,
        controller: {} as Parameters<typeof SchematicView>[0]['controller'],
      }),
    );
    for (const label of ['Линия слева · A0', 'GND', '+5V', 'AO']) expect(drawing).toContain(label);
    const parts = renderToStaticMarkup(createElement(BomView, { document }));
    expect(parts).toContain('Датчик линии');
    expect(parts).not.toContain('кОм Датчик линии');
    expect(parts).toContain('Потенциометр');
  });

  it('overlays reflection during simulation without changing the saved document', () => {
    const raw = pair();
    const live = applyRuntimeComponentOverrides(raw, true, {
      left: { wiperPosition: lineSensorPosition(0) },
    })!;
    expect(live.components.map((c) => lineReflectance(c.wiperPosition))).toEqual([0, 100]);
    expect(raw.components.map((c) => lineReflectance(c.wiperPosition))).toEqual([100, 100]);
    for (let i = 0; i <= 100; i++) expect(lineReflectance(lineSensorPosition(i))).toBe(i);
  });

  it('samples both live analogue inputs independently', () => {
    expect(sample(0, 100)).toMatchObject({ l: 921, r: 102 });
    expect(sample(100, 0)).toMatchObject({ l: 102, r: 921 });
    expect(sample(0, 0)).toMatchObject({ l: 921, r: 921 });
    expect(sample(100, 100)).toMatchObject({ l: 102, r: 102 });
  });
  it('solves the real output load and power connection', () => {
    expect(sample(50, 0, true)).toMatchObject({ l: 409, r: 921 });
    expect(sample(0, 0, false, true)).toMatchObject({ l: 0, r: 921 });
  });

  it('renders the sensor and its current background without a knob, and sends real divider positions', () => {
    const entry = catalogEntry('line-sensor')!;
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
      act(() =>
        root.render(
          createElement(ComponentPreview, { entry, asset: entry.asset, preview: entry.preview }),
        ),
      );
      expect(
        host.querySelector('[data-testid="line-sensor-surface"]')?.getAttribute('data-reflectance'),
      ).toBe('100');
      expect(host.querySelector('[data-testid="potentiometer-angle"]')).toBeNull();
      const onPosition = vi.fn();
      const render = (running: boolean, expanded: boolean) =>
        act(() =>
          root.render(
            createElement(LineSensorControls, {
              position: 0.1,
              running,
              onPosition,
              voltages: expanded ? { wiper: 2.5, 'terminal-1': 0.1, 'terminal-2': 5.1 } : undefined,
            }),
          ),
        );
      render(false, false);
      expect(host.querySelector('input')!.disabled).toBe(true);
      render(true, false);
      expect(host.textContent).not.toContain('AO');
      act(() => host.querySelectorAll('button')[0]!.click());
      expect(onPosition).toHaveBeenLastCalledWith(0.9);
      render(true, true);
      expect(host.textContent).toContain('2.40 В');
      act(() => host.querySelectorAll('button')[1]!.click());
      expect(onPosition).toHaveBeenLastCalledWith(0.1);
    } finally {
      act(() => root.unmount());
    }
  });
});
