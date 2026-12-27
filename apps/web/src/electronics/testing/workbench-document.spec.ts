import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { parseElectronicsDocument } from '@asa-lab/electronics';
import { buildNetlist } from '@asa-lab/electronics/simulation';
import type { SchematicDocument } from '../../api';
import {
  configureProductionLibrary,
  productionBreadboard,
  type OwnerCatalogManifest,
} from '../production-manifest-adapter';
import {
  catalogEntry,
  componentPointPosition,
  renderedSize,
  terminalPosition,
} from '../component-catalog';
import {
  addComponentToDocument,
  componentsBoundToBreadboard,
  connectTerminals,
  duplicateComponentInDocument,
  insertWireVertex,
  mirrorSelectionInDocument,
  moveComponentInDocument,
  moveWireSegment,
  moveWireVertex,
  reconnectWireEndpoint,
  removeWireVertex,
  removeSelectionFromDocument,
  removeSelectedWireBends,
  routeSelectedWireOrthogonally,
  rotateSelectionInDocument,
  sceneBounds,
  snapComponentToBreadboard,
  terminalPositionInDocument,
  updateSelectedWireColor,
  updateSelectionName,
  updateSelectionState,
  updateSelectionVariant,
  updateSelectionValue,
  updateSelectionProperties,
  updateWiperPosition,
} from '../workbench-document';
import {
  completeOrthogonalRoute,
  lockOrthogonalBend,
  lockOrthogonalPoint,
  magneticWirePoint,
  wirePoints,
} from '../workbench-geometry';

import {
  WIRE_COLORS,
  WIRE_COLOR_NAMES,
  QUICK_WIRE_COLORS,
  EXTRA_WIRE_COLORS,
} from '../workbench-model';

const EMPTY: SchematicDocument = {
  schemaVersion: 4,
  components: [],
  connections: [],
  viewport: { x: 0, y: 0, zoom: 1 },
  simulation: { running: false, maxIterations: 24 },
};

const activeTypes = [
  ['battery-holder-aa-2', 'source'],
  ['resistor-axial', 'resistor'],
  ['led-5mm', 'led'],
  ['button-tactile-6mm', 'button'],
  ['switch-spdt', 'switch'],
  ['potentiometer', 'potentiometer'],
  ['diode-do35', 'diode'],
  ['incandescent-lamp', 'lamp'],
] as const;

beforeAll(() => {
  const root = resolve(process.cwd(), 'apps/web/public/assets/electronics/component-database');
  configureProductionLibrary(
    JSON.parse(readFileSync(resolve(root, 'catalog.json'), 'utf8')) as OwnerCatalogManifest,
  );
});

it.each(['ultrasonic-sensor', 'ultrasonic-hc-sr04'])(
  'fits the target sector without enlarging the drag bounds of %s',
  (type) => {
    const { component } = addComponentToDocument(EMPTY, type, { x: 400, y: 400 }, 'sensor');
    for (const rotation of [0, 90, 180, 270] as const) {
      for (const mirrorY of [true, false]) {
        const part = { ...component, rotation, stateProperties: { mirrorY } };
        const doc = { ...EMPTY, components: [part] };
        const body = sceneBounds(doc)!;
        const full = sceneBounds(doc, true)!;
        const size = renderedSize(catalogEntry(type)!, rotation);
        expect(body).toEqual({
          minX: part.position.x,
          minY: part.position.y,
          maxX: part.position.x + size.width,
          maxY: part.position.y + size.height,
        });
        const edge = (rotation / 90 + (mirrorY ? 2 : 0)) % 4;
        const extensions = [
          body.minY - full.minY,
          full.maxX - body.maxX,
          full.maxY - body.maxY,
          body.minX - full.minX,
        ];
        expect(extensions[edge]).toBeGreaterThan(100);
      }
    }
  },
);

it('preserves an optical link on reopen, remaps a copied pair and clears a deleted lamp', () => {
  const document: SchematicDocument = {
    ...EMPTY,
    components: [
      { id: 'lamp', kind: 'lamp', value: 6, position: { x: 0, y: 0 } },
      {
        id: 'ldr',
        kind: 'photoresistor',
        value: 0,
        position: { x: 100, y: 0 },
        stateProperties: {
          illumination: 0.2,
          lightSourceComponentId: 'lamp',
          lightSourceDistanceCm: 25,
        },
      },
    ],
  };
  const reopened = parseElectronicsDocument(JSON.parse(JSON.stringify(document)));
  expect(reopened.ok).toBe(true);
  if (!reopened.ok) throw new Error(reopened.message);
  expect(reopened.document.components[1]?.stateProperties).toEqual(
    document.components[1]?.stateProperties,
  );
  const copiedSensor = duplicateComponentInDocument(document, {
    kind: 'component',
    id: 'ldr',
    ids: ['ldr'],
  })!;
  expect(copiedSensor.component.stateProperties?.['lightSourceComponentId']).toBe('lamp');
  const copiedPair = duplicateComponentInDocument(document, {
    kind: 'component',
    id: 'ldr',
    ids: ['ldr', 'lamp'],
  })!;
  const copiedLamp = copiedPair.components.find((component) => component.kind === 'lamp')!;
  const ldr = copiedPair.components.find((component) => component.kind === 'photoresistor')!;
  expect(ldr.stateProperties).toMatchObject({
    lightSourceComponentId: copiedLamp.id,
    lightSourceDistanceCm: 25,
  });
  const removed = removeSelectionFromDocument(copiedPair.document, {
    kind: 'component',
    id: 'lamp',
    ids: ['lamp'],
  });
  expect(removed.components.find((component) => component.id === 'ldr')?.stateProperties).toEqual({
    illumination: 0.2,
    lightSourceDistanceCm: 25,
  });
  expect(removed.components.find((component) => component.id === ldr.id)?.stateProperties).toEqual(
    ldr.stateProperties,
  );
});

it('deleting a breadboard preserves the circuit and clears only bindings to deleted boards', () => {
  const document: SchematicDocument = {
    ...EMPTY,
    components: [
      { id: 'board-a', kind: 'breadboard', value: 0, position: { x: 0, y: 0 }, pinIds: ['H1'] },
      { id: 'board-b', kind: 'breadboard', value: 0, position: { x: 100, y: 0 }, pinIds: ['H1'] },
      {
        id: 'resistor',
        kind: 'resistor',
        value: 1000,
        position: { x: 10, y: 10 },
        pinIds: ['a', 'b'],
        holeBindings: {
          a: { breadboardComponentId: 'board-a', holeId: 'H1' },
          b: { breadboardComponentId: 'board-b', holeId: 'H1' },
        },
      },
      { id: 'led', kind: 'led', value: 2, position: { x: 50, y: 10 } },
    ],
    connections: [
      {
        id: 'wire',
        from: { componentId: 'resistor', terminal: 'a' },
        to: { componentId: 'led', terminal: 'a' },
      },
    ],
  };
  expect(parseElectronicsDocument(document).ok).toBe(true);
  const removed = removeSelectionFromDocument(document, {
    kind: 'component',
    id: 'board-a',
    ids: ['board-a'],
  });
  expect(parseElectronicsDocument(removed).ok).toBe(true);
  expect(removed.components.find((item) => item.id === 'resistor')?.holeBindings).toEqual({
    b: document.components[2]!.holeBindings!.b,
  });
  expect(removed.connections).toEqual(document.connections);
  expect(removed.components.map((item) => item.id)).toEqual(['board-b', 'resistor', 'led']);
  expect(document.components[2]!.holeBindings?.a).toBeDefined();
  expect(parseElectronicsDocument(JSON.parse(JSON.stringify(removed))).ok).toBe(true);
});

describe('saved legacy wire segment editing', () => {
  function legacyDocument(): SchematicDocument {
    return {
      ...populated(),
      connections: [
        {
          id: 'legacy-wire',
          from: { componentId: 'source', terminal: 'BAT+' },
          to: { componentId: 'resistor', terminal: 'lead-1' },
          color: '#149447',
        },
        {
          id: 'untouched-wire',
          from: { componentId: 'resistor', terminal: 'lead-2' },
          to: { componentId: 'led', terminal: 'anode' },
          vertices: [{ x: 420, y: 340 }],
        },
      ],
    };
  }

  it.each([0, 1, 2])('moves visible legacy segment %i without changing topology', (index) => {
    const document = legacyDocument();
    const before = structuredClone(document);
    const wire = document.connections[0]!;
    const from = terminalPositionInDocument(document, document.components[0]!, 'BAT+')!;
    const to = terminalPositionInDocument(document, document.components[1]!, 'lead-1')!;
    const route = wirePoints(from, to);
    expect(route).toHaveLength(4);
    expect(route[1]!.x).toBe(route[2]!.x);
    const first = route[1]!;
    const second = route[2]!;
    const expected = [
      [
        { x: Math.round(from.x), y: Math.round(from.y + 35) },
        { x: Math.round(first.x), y: Math.round(first.y + 35) },
        second,
      ],
      [
        { x: Math.round(first.x + 40), y: Math.round(first.y) },
        { x: Math.round(second.x + 40), y: Math.round(second.y) },
      ],
      [
        first,
        { x: Math.round(second.x), y: Math.round(second.y + 35) },
        { x: Math.round(to.x), y: Math.round(to.y + 35) },
      ],
    ][index];
    const changed = moveWireSegment(document, wire.id, index, { x: 40, y: 35 });
    expect(changed).toEqual({
      ...document,
      connections: [{ ...wire, vertices: expected }, document.connections[1]],
    });
    expect(changed.components).toBe(document.components);
    expect(changed.connections[1]).toBe(document.connections[1]);
    expect(buildNetlist(changed)).toEqual(buildNetlist(document));
    expect(document).toEqual(before);
    expect(wire).not.toHaveProperty('vertices');
  });

  it('keeps an explicitly straight wire straight until its only segment is dragged', () => {
    const source = legacyDocument();
    const wire = { ...source.connections[0]!, vertices: [] };
    const document = { ...source, connections: [wire, source.connections[1]!] };
    const from = terminalPositionInDocument(document, document.components[0]!, 'BAT+')!;
    const to = terminalPositionInDocument(document, document.components[1]!, 'lead-1')!;
    expect(wirePoints(from, to, wire.vertices)).toEqual([from, to]);
    expect(moveWireSegment(document, wire.id, 1, { x: 40, y: 35 })).toBe(document);
    const changed = moveWireSegment(document, wire.id, 0, { x: 0, y: 35 });
    expect(changed).not.toBe(document);
    expect(changed.connections[0]?.vertices).toHaveLength(2);
    expect(buildNetlist(changed)).toEqual(buildNetlist(document));
    expect(wire.vertices).toEqual([]);
  });

  it.each([
    undefined,
    [],
    [
      { x: 260, y: 180 },
      { x: 260, y: 340 },
    ],
  ])('does not materialize or save a route for zero movement (%j)', (vertices) => {
    const source = legacyDocument();
    const wire = {
      ...source.connections[0]!,
      ...(vertices === undefined ? {} : { vertices }),
    };
    const document = { ...source, connections: [wire, source.connections[1]!] };
    expect(moveWireSegment(document, wire.id, 0, { x: 0, y: 0 })).toBe(document);
    expect(moveWireSegment(document, wire.id, -1, { x: 40, y: 35 })).toBe(document);
    expect(moveWireSegment(document, wire.id, 49, { x: 40, y: 35 })).toBe(document);
  });

  it('preserves existing bends and the 48-vertex bound', () => {
    const source = legacyDocument();
    const vertices = Array.from({ length: 48 }, (_, index) => ({
      x: 260 + index * 10,
      y: index % 2 === 0 ? 180 : 340,
    }));
    const wire = { ...source.connections[0]!, vertices };
    const document = { ...source, connections: [wire, source.connections[1]!] };
    expect(moveWireSegment(document, wire.id, 0, { x: 40, y: 35 })).toBe(document);
    const changed = moveWireSegment(document, wire.id, 1, { x: 40, y: 35 });
    expect(changed.connections[0]?.vertices).toHaveLength(48);
    expect(changed.connections[0]?.vertices?.slice(2)).toEqual(vertices.slice(2));
    expect(changed.connections[0]?.vertices?.slice(0, 2)).not.toEqual(vertices.slice(0, 2));
    expect(buildNetlist(changed)).toEqual(buildNetlist(document));
    expect(document.connections[0]?.vertices).toBe(vertices);
  });
});

function populated(): SchematicDocument {
  return activeTypes.reduce(
    (document, [componentTypeId, id], index) =>
      addComponentToDocument(document, componentTypeId, { x: 120 + index * 180, y: 180 }, id)
        .document,
    EMPTY,
  );
}

describe('Electronics M1 editor document operations', () => {
  it('snaps a newly placed potentiometer on its first drop', () => {
    let document = addComponentToDocument(
      EMPTY,
      'breadboard-medium',
      { x: 600, y: 500 },
      'board',
    ).document;
    document = addComponentToDocument(
      document,
      'potentiometer',
      { x: 600, y: 500 },
      'pot',
    ).document;
    const boardComponent = document.components.find((item) => item.id === 'board');
    const potentiometer = document.components.find((item) => item.id === 'pot');
    const board = productionBreadboard('breadboard-medium');
    const targetHole = board?.holes.find((hole) => hole.id === 'J8');
    const targetPoint =
      boardComponent && targetHole
        ? componentPointPosition(boardComponent, boardComponent.position, targetHole, 0)
        : null;
    const firstPin = potentiometer
      ? terminalPosition(potentiometer, potentiometer.position, 'terminal-1', 0)
      : null;
    expect(targetPoint).not.toBeNull();
    expect(firstPin).not.toBeNull();
    if (!potentiometer || !targetPoint || !firstPin) return;
    document = moveComponentInDocument(document, 'pot', {
      x: potentiometer.position.x + targetPoint.x - firstPin.x,
      y: potentiometer.position.y + targetPoint.y - firstPin.y,
    });
    document = snapComponentToBreadboard(document, 'pot');
    expect(document.components.find((item) => item.id === 'pot')?.holeBindings).toEqual({
      'terminal-1': { breadboardComponentId: 'board', holeId: 'J8' },
      'terminal-2': { breadboardComponentId: 'board', holeId: 'J10' },
      wiper: { breadboardComponentId: 'board', holeId: 'J9' },
    });
  });

  it('plugs battery lead ends into holes while the battery body stays outside the board group', () => {
    let document = addComponentToDocument(
      EMPTY,
      'breadboard-medium',
      { x: 600, y: 500 },
      'board',
    ).document;
    document = addComponentToDocument(
      document,
      'battery-holder-aa-2',
      { x: 600, y: 500 },
      'battery',
    ).document;
    const boardComponent = document.components.find((item) => item.id === 'board');
    const battery = document.components.find((item) => item.id === 'battery');
    const board = productionBreadboard('breadboard-medium');
    const targetHole = board?.holes.find((hole) => hole.id === 'J8');
    const targetPoint =
      boardComponent && targetHole
        ? componentPointPosition(boardComponent, boardComponent.position, targetHole, 0)
        : null;
    const negative = battery ? terminalPosition(battery, battery.position, 'BAT-', 0) : null;
    expect(targetPoint).not.toBeNull();
    expect(negative).not.toBeNull();
    if (!battery || !boardComponent || !targetPoint || !negative) return;
    const batteryPosition = {
      x: battery.position.x + targetPoint.x - negative.x,
      y: battery.position.y + targetPoint.y - negative.y,
    };
    document = moveComponentInDocument(document, 'battery', batteryPosition);
    document = snapComponentToBreadboard(document, 'battery');
    expect(document.components.find((item) => item.id === 'battery')?.holeBindings).toEqual({
      'BAT-': { breadboardComponentId: 'board', holeId: 'J8' },
      'BAT+': { breadboardComponentId: 'board', holeId: 'J9' },
    });
    expect(componentsBoundToBreadboard(document, 'board')).not.toContain('battery');

    const before = terminalPositionInDocument(
      document,
      document.components.find((item) => item.id === 'battery')!,
      'BAT-',
    );
    document = moveComponentInDocument(document, 'board', {
      x: boardComponent.position.x + 80,
      y: boardComponent.position.y + 40,
    });
    const movedBattery = document.components.find((item) => item.id === 'battery')!;
    const after = terminalPositionInDocument(document, movedBattery, 'BAT-');
    expect(movedBattery.position).toEqual(batteryPosition);
    expect(after).toEqual(before ? { x: before.x + 80, y: before.y + 40 } : null);
  });

  it('plugs both lead ends of both owner piezo variants into breadboard holes', () => {
    for (const componentTypeId of ['piezo-disc', 'piezo-passive-buzzer'] as const) {
      let document = addComponentToDocument(
        EMPTY,
        'breadboard-medium',
        { x: 600, y: 500 },
        'board',
      ).document;
      document = addComponentToDocument(
        document,
        componentTypeId,
        { x: 600, y: 500 },
        'piezo',
      ).document;
      const boardComponent = document.components.find((item) => item.id === 'board');
      const piezo = document.components.find((item) => item.id === 'piezo');
      const board = productionBreadboard('breadboard-medium');
      const targetHole = board?.holes.find((hole) => hole.id === 'J8');
      const targetPoint =
        boardComponent && targetHole
          ? componentPointPosition(boardComponent, boardComponent.position, targetHole, 0)
          : null;
      const positive = piezo
        ? terminalPosition(piezo, piezo.position, 'positive', piezo.rotation ?? 0)
        : null;
      expect(targetPoint).not.toBeNull();
      expect(positive).not.toBeNull();
      if (!piezo || !targetPoint || !positive) continue;
      document = moveComponentInDocument(document, 'piezo', {
        x: piezo.position.x + targetPoint.x - positive.x,
        y: piezo.position.y + targetPoint.y - positive.y,
      });
      document = snapComponentToBreadboard(document, 'piezo');
      expect(
        document.components.find((item) => item.id === 'piezo')?.holeBindings,
        componentTypeId,
      ).toEqual({
        positive: { breadboardComponentId: 'board', holeId: 'J8' },
        negative: { breadboardComponentId: 'board', holeId: 'J11' },
      });
      expect(componentsBoundToBreadboard(document, 'board')).not.toContain('piezo');
    }
  });

  it('keeps piezo mode, wires and breadboard holes when the owner body changes', () => {
    let document = addComponentToDocument(
      EMPTY,
      'breadboard-medium',
      { x: 600, y: 500 },
      'board',
    ).document;
    document = addComponentToDocument(
      document,
      'piezo-passive-buzzer',
      { x: 600, y: 500 },
      'piezo',
    ).document;
    document = addComponentToDocument(
      document,
      'battery-holder-aa-2',
      { x: 300, y: 500 },
      'source',
    ).document;
    document = {
      ...document,
      components: document.components.map((component) =>
        component.id === 'piezo'
          ? { ...component, stateProperties: { ...component.stateProperties, piezoMode: 'active' } }
          : component,
      ),
      connections: [
        {
          id: 'drive-positive',
          from: { componentId: 'source', terminal: 'BAT+' },
          to: { componentId: 'piezo', terminal: 'positive' },
        },
        {
          id: 'drive-negative',
          from: { componentId: 'piezo', terminal: 'negative' },
          to: { componentId: 'source', terminal: 'BAT-' },
        },
      ],
    };
    const boardComponent = document.components.find((component) => component.id === 'board')!;
    const board = productionBreadboard('breadboard-medium')!;
    const targetHole = board.holes.find((hole) => hole.id === 'J8')!;
    const targetPoint = componentPointPosition(
      boardComponent,
      boardComponent.position,
      targetHole,
      0,
    )!;
    const piezo = document.components.find((component) => component.id === 'piezo')!;
    const positive = terminalPosition(piezo, piezo.position, 'positive', 0)!;
    document = moveComponentInDocument(document, 'piezo', {
      x: piezo.position.x + targetPoint.x - positive.x,
      y: piezo.position.y + targetPoint.y - positive.y,
    });
    document = snapComponentToBreadboard(document, 'piezo');
    const switched = updateSelectionVariant(
      document,
      { kind: 'component', id: 'piezo', ids: ['piezo'] },
      'piezo-disc',
    );
    expect(switched?.components.find((component) => component.id === 'piezo')).toMatchObject({
      componentTypeId: 'piezo-disc',
      stateProperties: expect.objectContaining({ piezoMode: 'active', piezoVariant: 'disc' }),
      holeBindings: {
        positive: { breadboardComponentId: 'board', holeId: 'J8' },
        negative: { breadboardComponentId: 'board', holeId: 'J11' },
      },
    });
    expect(switched?.connections).toEqual(document.connections);
  });

  it('keeps free user points by default and applies 90-degree locking only on demand', () => {
    expect(
      wirePoints({ x: 100, y: 100 }, { x: 300, y: 260 }, [
        { x: 150, y: 180 },
        { x: 240, y: 210 },
      ]),
    ).toEqual([
      { x: 100, y: 100 },
      { x: 150, y: 180 },
      { x: 240, y: 210 },
      { x: 300, y: 260 },
    ]);
    expect(lockOrthogonalPoint({ x: 100, y: 100 }, { x: 187, y: 124 })).toEqual({
      x: 190,
      y: 100,
    });
    expect(lockOrthogonalPoint({ x: 100, y: 100 }, { x: 117, y: 184 })).toEqual({
      x: 100,
      y: 180,
    });
    expect(lockOrthogonalBend({ x: 100, y: 100 }, { x: 300, y: 260 }, { x: 280, y: 120 })).toEqual({
      x: 300,
      y: 100,
    });
    expect(magneticWirePoint({ x: 100, y: 100 }, { x: 237, y: 106 })).toEqual({
      x: 237,
      y: 100,
    });
    expect(completeOrthogonalRoute({ x: 100, y: 100 }, { x: 300, y: 260 }, [])).toEqual([
      { x: 300, y: 100 },
    ]);
    expect(
      completeOrthogonalRoute({ x: 100, y: 100 }, { x: 300, y: 260 }, [{ x: 180, y: 100 }]),
    ).toEqual([
      { x: 180, y: 100 },
      { x: 180, y: 260 },
    ]);
    expect(magneticWirePoint({ x: 100, y: 100 }, { x: 106, y: 237 })).toEqual({
      x: 100,
      y: 237,
    });
    expect(magneticWirePoint({ x: 100, y: 100 }, { x: 237, y: 166 })).toEqual({
      x: 237,
      y: 166,
    });
  });

  it('places exactly the eight active simulated component kinds', () => {
    const document = populated();
    expect(activeTypes.map(([, kind]) => kind).sort()).toEqual(
      ['button', 'diode', 'lamp', 'led', 'potentiometer', 'resistor', 'source', 'switch'].sort(),
    );
    expect(document.components.map((component) => component.kind).sort()).toEqual(
      activeTypes.map(([, kind]) => kind).sort(),
    );
    expect(
      document.components.find((component) => component.kind === 'potentiometer'),
    ).toMatchObject({
      value: 1000,
      wiperPosition: 0.5,
    });
  });

  it('places the owner DC motor with its installed model and starts DO-41 upright', () => {
    const motor = addComponentToDocument(EMPTY, 'dc-motor', { x: 300, y: 200 }, 'motor');
    expect(motor.component).toMatchObject({
      kind: 'visual',
      componentTypeId: 'dc-motor',
      pinIds: ['negative', 'positive'],
      rotation: 0,
    });
    expect(catalogEntry(motor.component)).toMatchObject({
      enabled: true,
      simulationSupported: true,
    });

    const diode = addComponentToDocument(EMPTY, 'diode-do41', { x: 300, y: 200 }, 'diode');
    expect(diode.component.rotation).toBe(90);
    expect(renderedSize(catalogEntry(diode.component)!, diode.component.rotation)).toEqual({
      width: 35,
      height: 100,
    });
  });

  it('places the multimeter with its versioned V/A/R profile and physical terminals', () => {
    const placed = addComponentToDocument(EMPTY, 'multimeter', { x: 300, y: 200 }, 'meter');
    expect(placed.component).toMatchObject({
      kind: 'visual',
      componentTypeId: 'multimeter',
      pinIds: ['com', 'v-ohm-ma'],
      value: 0,
      electricalModelId: 'digital-multimeter',
      electricalModelVersion: 1,
      modelProfileId: 'asa-two-terminal-dmm',
      modelProfileVersion: 3,
      stateProperties: { measurementMode: 'dc-voltage', meterRange: 'auto' },
    });
    expect(catalogEntry(placed.component)).toMatchObject({
      enabled: true,
      simulationSupported: true,
    });
  });

  it('rotates, duplicates and deletes a multi-selection without losing internal wires', () => {
    let document = populated();
    const connected = connectTerminals(
      document,
      { componentId: 'source', terminal: 'a' },
      { componentId: 'resistor', terminal: 'a' },
      'wire-1',
      '#e3212b',
      [{ x: 333, y: 222 }],
    );
    expect(connected.kind).toBe('created');
    if (connected.kind !== 'created') return;
    const external = connectTerminals(
      connected.document,
      { componentId: 'resistor', terminal: 'b' },
      { componentId: 'led', terminal: 'a' },
      'wire-external',
      '#149447',
    );
    expect(external.kind).toBe('created');
    if (external.kind !== 'created') return;
    document = external.document;
    const selection = { kind: 'component' as const, id: 'source', ids: ['source', 'resistor'] };
    const rotated = rotateSelectionInDocument(document, selection);
    expect(
      rotated?.components
        .filter((item) => selection.ids.includes(item.id))
        .every((item) => item.rotation === 45),
    ).toBe(true);
    const duplicated = duplicateComponentInDocument(rotated as SchematicDocument, selection);
    expect(duplicated?.document.components).toHaveLength(10);
    expect(duplicated?.document.connections).toHaveLength(3);
    const copiedIds = duplicated!.components.map((item) => item.id);
    expect(new Set(copiedIds).size).toBe(2);
    const copiedWire = duplicated?.document.connections.find(
      (wire) => !document.connections.some((original) => original.id === wire.id),
    );
    expect(copiedWire?.from.componentId).toBe(copiedIds[0]);
    expect(copiedWire?.to.componentId).toBe(copiedIds[1]);
    expect(copiedWire?.vertices).toEqual([{ x: 361, y: 250 }]);
    expect(
      duplicated?.document.connections.some(
        (wire) => copiedIds.includes(wire.from.componentId) && wire.to.componentId === 'led',
      ),
    ).toBe(false);
    const removed = removeSelectionFromDocument(document, selection);
    expect(removed.components.some((item) => selection.ids.includes(item.id))).toBe(false);
    expect(removed.connections).toHaveLength(0);
  });

  it('keeps fifty generations of connected copies valid after serialization and reopen', () => {
    const firstId = 'a'.repeat(64);
    const secondId = 'b'.repeat(64);
    let document: SchematicDocument = {
      ...EMPTY,
      components: [
        {
          id: firstId,
          kind: 'resistor',
          name: 'R'.repeat(120),
          value: 1000,
          position: { x: 0, y: 0 },
        },
        { id: secondId, kind: 'led', value: 2, position: { x: 100, y: 0 } },
      ],
      connections: [
        {
          id: 'w'.repeat(64),
          from: { componentId: firstId, terminal: 'a' },
          to: { componentId: secondId, terminal: 'a' },
        },
      ],
    };
    const original = structuredClone(document);
    let selection = { kind: 'component' as const, id: firstId, ids: [firstId, secondId] };
    for (let generation = 0; generation < 50; generation += 1) {
      const before = structuredClone(document);
      const duplicated = duplicateComponentInDocument(document, selection)!;
      expect(document).toEqual(before);
      const ids = duplicated.components.map((item) => item.id);
      const copiedWire = duplicated.document.connections.at(-1)!;
      expect(copiedWire.from.componentId).toBe(ids[0]);
      expect(copiedWire.to.componentId).toBe(ids[1]);
      expect([...ids, copiedWire.id].every((id) => id.length <= 64)).toBe(true);
      document = JSON.parse(JSON.stringify(duplicated.document)) as SchematicDocument;
      expect(parseElectronicsDocument(document).ok).toBe(true);
      selection = { kind: 'component', id: ids[0]!, ids };
    }
    expect(document.components).toHaveLength(102);
    expect(document.connections).toHaveLength(51);
    expect(new Set(document.components.map((item) => item.id)).size).toBe(102);
    expect(new Set(document.connections.map((item) => item.id)).size).toBe(51);
    expect(document.components.slice(0, 2)).toEqual(original.components);
    expect(document.connections[0]).toEqual(original.connections[0]);
  });

  it('rotates a non-square component by 45 degrees around its unchanged centre', () => {
    const document = populated();
    const source = document.components.find((item) => item.id === 'source');
    expect(source).toBeDefined();
    if (!source) return;
    const entry = catalogEntry(source);
    expect(entry).toBeDefined();
    if (!entry) return;
    const beforeSize = renderedSize(entry, source.rotation ?? 0);
    const beforeCenter = {
      x: source.position.x + beforeSize.width / 2,
      y: source.position.y + beforeSize.height / 2,
    };
    const rotated = rotateSelectionInDocument(document, {
      kind: 'component',
      id: 'source',
      ids: ['source'],
    });
    const next = rotated?.components.find((item) => item.id === 'source');
    expect(next?.rotation).toBe(45);
    if (!next) return;
    const nextEntry = catalogEntry(next);
    expect(nextEntry).toBeDefined();
    if (!nextEntry) return;
    const nextSize = renderedSize(nextEntry, next.rotation ?? 0);
    expect(next.position.x + nextSize.width / 2).toBeCloseTo(beforeCenter.x, 8);
    expect(next.position.y + nextSize.height / 2).toBeCloseTo(beforeCenter.y, 8);
  });

  it('changes component name, value, contact state and potentiometer wiper', () => {
    let document = populated();
    const resistor = { kind: 'component' as const, id: 'resistor', ids: ['resistor'] };
    document = updateSelectionName(document, resistor, 'R load') as SchematicDocument;
    document = updateSelectionValue(document, resistor, 470) as SchematicDocument;
    const switchSelection = { kind: 'component' as const, id: 'switch', ids: ['switch'] };
    document = updateSelectionState(document, switchSelection, true) as SchematicDocument;
    const pot = { kind: 'component' as const, id: 'potentiometer', ids: ['potentiometer'] };
    document = updateWiperPosition(document, pot, 0.75) as SchematicDocument;
    expect(document.components.find((item) => item.id === 'resistor')).toMatchObject({
      name: 'R load',
      value: 470,
    });
    expect(document.components.find((item) => item.id === 'switch')?.state).toBe(true);
    expect(document.components.find((item) => item.id === 'potentiometer')?.wiperPosition).toBe(
      0.75,
    );
  });

  it('mirrors a selected component without changing its owner asset or terminals', () => {
    const document = populated();
    const selection = { kind: 'component' as const, id: 'resistor', ids: ['resistor'] };
    const mirrored = mirrorSelectionInDocument(document, selection, 'horizontal');
    const resistor = mirrored?.components.find((item) => item.id === 'resistor');
    expect(resistor?.stateProperties?.['mirrorX']).toBe(true);
    expect(resistor?.componentTypeId).toBe('resistor-axial');
    expect(resistor?.pinIds).toEqual(
      document.components.find((item) => item.id === 'resistor')?.pinIds,
    );
  });

  it('keeps all twelve toolbar colours through a document round trip without redundant edits', () => {
    const d = populated();
    const start = d.components.find((c) => c.id === 'source')!;
    const end = d.components.find((c) => c.id === 'resistor')!;
    const wire = connectTerminals(
      d,
      { componentId: start.id, terminal: 'BAT+' },
      { componentId: end.id, terminal: end.pinIds![0]! },
      'w',
      '#e3212b',
      [],
    );
    if (wire.kind !== 'created') throw new Error('test wire');
    let document = wire.document;
    const selection = { kind: 'wire', id: 'w' } as const;
    expect(new Set(WIRE_COLORS).size).toBe(12);
    expect(new Set(Object.values(WIRE_COLOR_NAMES)).size).toBe(12);
    expect([...QUICK_WIRE_COLORS, ...EXTRA_WIRE_COLORS]).toEqual(WIRE_COLORS);
    for (const color of WIRE_COLORS) {
      document = updateSelectedWireColor(document, selection, color) ?? document;
      expect(updateSelectedWireColor(document, selection, color.toUpperCase())).toBeNull();
      const saved = parseElectronicsDocument(JSON.parse(JSON.stringify(document)));
      if (!saved.ok) throw Error(saved.message);
      expect(saved.document.connections[0]).toMatchObject({
        color,
        from: wire.wire.from,
        to: wire.wire.to,
        vertices: [],
      });
    }
  });

  it('routes a selected wire once, preserving manual right angles and exact endpoint positions', () => {
    const d = populated();
    const a = d.components.find((c) => c.id === 'source')!;
    const b = d.components.find((c) => c.id === 'resistor')!;
    b.position = { x: b.position.x + 0.4, y: b.position.y + 100.5 };
    const from = { componentId: a.id, terminal: 'BAT+' };
    const to = { componentId: b.id, terminal: b.pinIds![0]! };
    const start = terminalPositionInDocument(d, a, from.terminal)!;
    const end = terminalPositionInDocument(d, b, to.terminal)!;
    const selection = { kind: 'wire', id: 'w' } as const;
    d.connections = [{ id: 'w', from, to, vertices: [], color: '#895434' }];
    const next = routeSelectedWireOrthogonally(d, selection)!;
    const routed = next.connections[0]!;
    expect(routed).toMatchObject({ id: 'w', from, to, color: '#895434' });
    expect(routed.vertices).toEqual(completeOrthogonalRoute(start, end, []));
    expect(routed.vertices).toHaveLength(1);
    expect(routeSelectedWireOrthogonally(next, selection)).toBeNull();
    const viaX = start.x + 22.5;
    d.connections[0]!.vertices = [
      { x: viaX, y: start.y },
      { x: viaX, y: end.y },
    ];
    expect(routeSelectedWireOrthogonally(d, selection)).toBeNull();
    expect(routeSelectedWireOrthogonally(d, null)).toBeNull();
  });

  it('creates, colors, bends, moves, reconnects and straightens a wire', () => {
    let document = populated();
    const created = connectTerminals(
      document,
      { componentId: 'source', terminal: 'a' },
      { componentId: 'resistor', terminal: 'a' },
      'wire-1',
      '#e3212b',
      [
        { x: 260, y: 220 },
        { x: 260, y: 340 },
      ],
    );
    expect(created.kind).toBe('created');
    if (created.kind !== 'created') return;
    document = created.document;
    expect(document.connections[0]?.vertices).toEqual([
      { x: 260, y: 220 },
      { x: 260, y: 340 },
    ]);
    const selection = { kind: 'wire' as const, id: 'wire-1' };
    document = updateSelectedWireColor(document, selection, '#2c62c9') as SchematicDocument;
    document = moveWireVertex(document, 'wire-1', 0, { x: 420, y: 320 });
    expect(document.connections[0]?.vertices?.[0]).toEqual({ x: 420, y: 320 });
    document = reconnectWireEndpoint(document, 'wire-1', 'to', {
      componentId: 'led',
      terminal: 'a',
    }) as SchematicDocument;
    expect(document.connections[0]).toMatchObject({
      color: '#2c62c9',
      to: { componentId: 'led', terminal: 'a' },
    });
    document = removeSelectedWireBends(document, selection) as SchematicDocument;
    expect(document.connections[0]?.vertices).toEqual([]);
  });

  it('removes one selected bend without deleting its wire', () => {
    const created = connectTerminals(
      populated(),
      { componentId: 'source', terminal: 'BAT+' },
      { componentId: 'resistor', terminal: 'lead-1' },
      'wire-bend-delete',
      '#149447',
      [
        { x: 260, y: 220 },
        { x: 260, y: 340 },
      ],
    );
    expect(created.kind).toBe('created');
    if (created.kind !== 'created') return;
    const before = created.document.connections[0]?.vertices?.length ?? 0;
    expect(before).toBeGreaterThan(0);
    const after = removeWireVertex(created.document, 'wire-bend-delete', 0);
    expect(after.connections).toHaveLength(1);
    expect(after.connections[0]?.vertices).toHaveLength(before - 1);
    expect(after.connections[0]?.vertices).toEqual([{ x: 260, y: 340 }]);
  });

  it('adds a control point to the closest wire segment on double click', () => {
    let document = populated();
    const created = connectTerminals(
      document,
      { componentId: 'source', terminal: 'BAT+' },
      { componentId: 'resistor', terminal: 'lead-1' },
      'wire-double-click',
      '#149447',
      [],
    );
    expect(created.kind).toBe('created');
    if (created.kind !== 'created') return;
    const before = created.document.connections[0]?.vertices?.length ?? 0;
    document = insertWireVertex(created.document, 'wire-double-click', { x: 300, y: 210 });
    expect(document.connections[0]?.vertices).toHaveLength(before + 1);
  });
});

it('does not strand wires or mounted leads on missing holes after a board change', () => {
  const board = addComponentToDocument(
    EMPTY,
    'breadboard-large',
    { x: 480, y: 260 },
    'board',
  ).document;
  const mounted = addComponentToDocument(board, 'resistor-axial', { x: 100, y: 100 }, 'r');
  mounted.component.holeBindings = { 'lead-1': { breadboardComponentId: 'board', holeId: 'A63' } };
  const selection = { kind: 'component' as const, id: 'board', ids: ['board'] };
  expect(updateSelectionVariant(mounted.document, selection, 'breadboard-small')).toBeNull();
  const wired = {
    ...board,
    connections: [
      {
        id: 'w',
        from: { componentId: 'board', terminal: 'A63' },
        to: { componentId: 'board', terminal: 'E2' },
      },
    ],
  };
  expect(updateSelectionVariant(wired, selection, 'breadboard-small')).toBeNull();
  expect(
    updateSelectionVariant(board, selection, 'breadboard-small')?.components[0]?.pinIds,
  ).toHaveLength(170);
});

it('changes four cells as one edit and only saves real source properties', () => {
  const { document, component } = addComponentToDocument(
    EMPTY,
    'battery-holder-aa-4',
    { x: 0, y: 0 },
    'pack',
  );
  const selection = { kind: 'component' as const, id: 'pack', ids: ['pack'] };
  const fresh = updateSelectionProperties(document, selection, { aaPackPreset: 'fresh' })!;
  const weak = updateSelectionProperties(fresh, selection, { aaPackPreset: 'weak' })!;
  expect(component.value).toBe(6);
  expect(fresh.components[0]).toMatchObject({
    value: 6.4,
    stateProperties: { internalResistanceOhm: 0.4 },
  });
  expect(weak.components[0]).toMatchObject({
    value: 5.6,
    stateProperties: { internalResistanceOhm: 1.2 },
  });
  expect(JSON.stringify(weak)).not.toContain('aaPackPreset');
  expect(parseElectronicsDocument(JSON.parse(JSON.stringify(fresh))).ok).toBe(true);
  expect(updateSelectionProperties(document, selection, { aaPackPreset: 'invalid' })).toBeNull();
  const other = addComponentToDocument(EMPTY, 'battery-9v', { x: 0, y: 0 }, 'pack');
  expect(
    updateSelectionProperties(other.document, selection, { aaPackPreset: 'fresh' }),
  ).toBeNull();
});
