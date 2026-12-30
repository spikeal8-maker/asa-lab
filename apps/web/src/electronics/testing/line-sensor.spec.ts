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
import { addComponentToDocument, updateSelectionProperties } from '../workbench-document';
import { applyRuntimeComponentOverrides } from '../workbench-runtime-controls';
import {
  isLineSensor,
  lineReflectance,
  lineSensorPosition,
  lineSensorReading,
} from '../line-sensor';
import { nextComponentSelection } from '../workbench-model';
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
function sample(left: number, right: number, loaded = false, open = false, doc = pair()) {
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
    expect(card.label).toBe('Датчик линии AO');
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
    expect(parts).toContain('Датчик линии AO');
    expect(parts).not.toContain('кОм Датчик линии');
    expect(parts).toContain('Потенциометр');
    const switched = updateSelectionProperties(
      document,
      nextComponentSelection(null, 'left', false),
      { lineSensor: 'digital-v1', lineThresholdPercent: 60 },
    )!;
    expect(switched.connections).toEqual(document.connections);
    expect(switched.components[0]?.pinIds).toEqual(document.components[0]?.pinIds);
    const digitalDrawing = renderToStaticMarkup(
      createElement(SchematicView, {
        document: switched,
        controller: {} as Parameters<typeof SchematicView>[0]['controller'],
      }),
    );
    expect(digitalDrawing).toContain('>DO<');
    expect(digitalDrawing).not.toContain('>AO<');
    const mixed = renderToStaticMarkup(createElement(BomView, { document: switched }));
    expect(mixed).toContain('Датчик линии AO');
    expect(mixed).toContain('Датчик линии DO');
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
  it('switches one probe to DO without affecting the other and applies each saved threshold at the next sample', () => {
    const first = updateSelectionProperties(pair(), nextComponentSelection(null, 'left', false), {
      lineSensor: 'digital-v1',
      lineThresholdPercent: 63,
    })!;
    expect(sample(62, 0, false, false, first)).toMatchObject({ l: 1018, r: 921 });
    expect(sample(63, 100, false, false, first)).toMatchObject({ l: 5, r: 102 });
    const both = updateSelectionProperties(first, nextComponentSelection(null, 'right', false), {
      lineSensor: 'digital-v1',
      lineThresholdPercent: 37,
    })!;
    expect(sample(63, 36, false, false, both)).toMatchObject({ l: 5, r: 1018 });
    expect(sample(62, 37, false, false, both)).toMatchObject({ l: 1018, r: 5 });
    expect(sample(0, 0, false, true, both)).toMatchObject({ l: 0, r: 1018 });
    expect(lineSensorReading({ 'terminal-1': 0, 'terminal-2': 0, wiper: 0 }).logic).toBe('—');
  });
  it('solves the real output load and power connection', () => {
    expect(sample(50, 0, true)).toMatchObject({ l: 409, r: 921 });
    expect(sample(0, 0, false, true)).toMatchObject({ l: 0, r: 921 });
  });

  it('offers two searchable probes with matching headers and distinct, loadable drawings', () => {
    const card = catalogCards(workbenchCatalog(), 'sensors', 'цифровой').find(
      (c) => c.family.familyId === 'line-sensor-digital',
    )!;
    expect(card.label).toBe('Датчик линии DO');
    const found = catalogCards(workbenchCatalog(), 'all', 'датчик линии').map(
      (c) => c.family.familyId,
    );
    expect(found).toEqual(expect.arrayContaining(['line-sensor', 'line-sensor-digital']));
    const doc = pair();
    const digital = addComponentToDocument(
      doc,
      card.variant.componentTypeId,
      { x: 130, y: 190 },
      'probe',
    ).component;
    expect(digital.stateProperties).toMatchObject({
      lineSensor: 'digital-v1',
      lineThresholdPercent: 50,
    });
    const entry = catalogEntry(digital)!;
    expect(entry.asset).not.toEqual(catalogEntry('line-sensor')!.asset);
    const xml = new DOMParser().parseFromString(
      decodeURIComponent(entry.asset.split(',')[1]!),
      'image/svg+xml',
    );
    expect(xml.querySelector('parsererror')).toBeNull();
    expect(xml.documentElement.textContent).toContain('DO');
    expect(entry.terminals['wiper']?.label).toBe('DO');
    for (const pin of digital.pinIds!) {
      expect(terminalPosition(digital, digital.position, pin)).toEqual(
        terminalPosition(doc.components[0]!, doc.components[0]!.position, pin),
      );
    }
    const markup = renderToStaticMarkup(
      createElement(ComponentPreview, { entry, asset: entry.asset, preview: entry.preview }),
    );
    expect(markup).toContain('data-output="DO"');
    expect(markup).not.toContain('potentiometer-angle');
  });

  it('commits only one change per threshold drag, discards cancelled and unchanged gestures and accepts keyboard input immediately', () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    const component = addComponentToDocument(
      pair(),
      'line-sensor-digital',
      { x: 130, y: 190 },
      'probe',
    ).component;
    const onProperties = vi.fn();
    const render = (threshold: number) =>
      act(() =>
        root.render(
          createElement(LineSensorControls, {
            component: {
              ...component,
              stateProperties: { ...component.stateProperties, lineThresholdPercent: threshold },
            },
            onProperties,
            onPosition: vi.fn(),
            running: false,
            expanded: false,
            voltages: undefined,
          }),
        ),
      );
    try {
      render(50);
      const range = host.querySelector('input')!;
      const dispatch = (name: string) =>
        act(() => {
          range.dispatchEvent(new Event(name, { bubbles: true }));
        });
      const change = (value: number) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
          range,
          String(value),
        );
        dispatch('input');
      };
      dispatch('pointerdown');
      change(1);
      change(99);
      change(42);
      expect(range.value).toBe('42');
      expect(onProperties).not.toHaveBeenCalled();
      dispatch('pointercancel');
      dispatch('focusout');
      expect(range.value).toBe('50');
      expect(onProperties).not.toHaveBeenCalled();
      dispatch('pointerdown');
      change(61);
      change(50);
      dispatch('pointerup');
      expect(onProperties).not.toHaveBeenCalled();
      dispatch('pointerdown');
      change(60);
      change(73);
      change(58);
      dispatch('pointerup');
      dispatch('focusout');
      expect(onProperties).toHaveBeenCalledTimes(1);
      expect(onProperties).toHaveBeenCalledWith({ lineThresholdPercent: 58 });
      render(58);
      change(59);
      expect(onProperties).toHaveBeenCalledTimes(2);
      expect(onProperties).toHaveBeenLastCalledWith({ lineThresholdPercent: 59 });
    } finally {
      act(() => root.unmount());
    }
  });

  it('changes the output before start, then displays DO relative to the measured ground while running', () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    let doc = pair();
    const onProperties = vi.fn((patch: Readonly<Record<string, string | number>>) => {
      doc = updateSelectionProperties(doc, nextComponentSelection(null, 'left', false), patch)!;
    });
    const render = (running = false, output = 0.225) =>
      act(() =>
        root.render(
          createElement(LineSensorControls, {
            component: doc.components[0]!,
            onProperties,
            onPosition: vi.fn(),
            running,
            expanded: true,
            voltages: { wiper: output, 'terminal-1': 0.2, 'terminal-2': 5.2 },
          }),
        ),
      );
    const switchTo = (profile: string) => {
      const selector = host.querySelector('select')!;
      selector.value = profile;
      act(() => {
        selector.dispatchEvent(new Event('change', { bubbles: true }));
      });
      render();
    };
    try {
      render();
      switchTo('digital-v1');
      expect(onProperties).toHaveBeenLastCalledWith({
        lineSensor: 'digital-v1',
        lineThresholdPercent: 50,
      });
      const range = host.querySelector('input')!;
      expect([range.min, range.max, range.value]).toEqual(['1', '99', '50']);
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(range, '63');
      act(() => {
        range.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(onProperties).toHaveBeenLastCalledWith({ lineThresholdPercent: 63 });
      switchTo('reflectance-v1');
      expect(host.querySelector('input')).toBeNull();
      switchTo('digital-v1');
      expect(host.querySelector('input')?.value).toBe('63');
      render(true);
      expect(host.querySelector('select')).toBeNull();
      expect(host.querySelector('input')?.getAttribute('aria-label')).toBe('Отражение поверхности');
      expect(host.textContent).toContain('DO · LOW · 0.025 В');
      render(true, 5.175);
      expect(host.textContent).toContain('DO · HIGH · 4.975 В');
    } finally {
      act(() => root.unmount());
    }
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
              component: pair().components[0]!,
              onProperties: vi.fn(),
              expanded,
              running,
              onPosition,
              voltages: expanded ? { wiper: 2.5, 'terminal-1': 0.1, 'terminal-2': 5.1 } : undefined,
            }),
          ),
        );
      render(false, false);
      expect(host.querySelector('select')?.value).toBe('reflectance-v1');
      expect(host.querySelector('input')).toBeNull();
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
