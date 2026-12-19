import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ModuleRegistry } from '@asa-lab/module-sdk';
import type { SchematicDocument, SolveResult } from '../../apps/web/src/api';
import {
  createClassroomElectronicsSimulation,
  createClassroomFreeElectronicsSimulation,
  createPublicArtifactAdapters,
} from '../../apps/api/src/public-project-artifact';
import { catalogEntry } from '../../apps/web/src/electronics/component-catalog';
import { addComponentToDocument } from '../../apps/web/src/electronics/workbench-document';
import {
  configureProductionLibrary,
  productionCatalog,
} from '../../apps/web/src/electronics/production-manifest-adapter';
import { publicSimulationDocument } from '../../apps/web/src/projects-public/electronics-public-runtime';
import { evaluateSimulationWorkerRequest } from '../../apps/web/src/electronics/simulation-worker-evaluator';
import {
  ELECTRONICS_SIMULATION_ENGINE_REVISION,
  ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
} from '../../apps/web/src/electronics/simulation-worker-protocol';
import { parseElectronicsDocument } from '../../contexts/electronics/domain/document';
import { resetElectronicsTimedState } from '../../contexts/electronics/timed-state';

const provenance = { publicationId: '123e4567-e89b-42d3-a456-426614174001', revisionNumber: 1 };
const registry = {
  get: () => ({
    provider: {
      validate: (input: unknown) => {
        const parsed = parseElectronicsDocument(input);
        return parsed.ok
          ? { ok: true, payload: parsed.document }
          : { ok: false, diagnostics: [{ message: parsed.message }] };
      },
    },
  }),
} as unknown as ModuleRegistry;

function published(arduino: boolean, pressed: boolean): SchematicDocument {
  const components: SchematicDocument['components'] = [
    arduino
      ? {
          id: 's',
          kind: 'visual',
          componentTypeId: 'arduino-uno',
          value: 5,
          position: { x: 0, y: 0 },
          pinIds: ['d2', 'd13', 'power-gnd-1', 'power-5v', 'power-3v3'],
          stateProperties: {
            arduinoCodeMode: 'text',
            arduinoInputPins: ['2'],
            arduinoWorkspace: '{}',
            arduinoSource:
              'void setup(){pinMode(2,INPUT_PULLUP);pinMode(13,OUTPUT);}void loop(){if(digitalRead(2)==LOW){digitalWrite(13,HIGH);}else{digitalWrite(13,LOW);}delay(1);}',
          },
        }
      : {
          id: 's',
          kind: 'source',
          componentTypeId: 'battery-holder-aa-2',
          value: 3,
          position: { x: 0, y: 0 },
          pinIds: ['BAT+', 'BAT-'],
          stateProperties: { cells: 2, internalResistanceOhm: 1.7, maxContinuousCurrentAmp: 0.8 },
        },
    {
      id: 'r',
      kind: 'resistor',
      componentTypeId: 'resistor-axial',
      value: 550,
      position: { x: 100, y: 0 },
      pinIds: ['lead-1', 'lead-2'],
      stateProperties: { powerRatingWatt: 0.5, tolerancePercent: 1, resistanceUnit: 'Ом' },
    },
    {
      id: 'l',
      kind: 'led',
      componentTypeId: 'led-5mm',
      value: 2,
      position: { x: 200, y: 0 },
      pinIds: ['anode', 'cathode'],
      stateProperties: { ledColour: 'green', ledBrightness: 73, ledFault: 'none' },
    },
    {
      id: 'b',
      kind: 'button',
      componentTypeId: 'button-tactile-6mm',
      value: 0,
      state: pressed,
      position: { x: 300, y: 0 },
      pinIds: ['SW-A1', 'SW-A2', 'SW-B1', 'SW-B2'],
      internalConnections: [
        ['SW-A1', 'SW-A2'],
        ['SW-B1', 'SW-B2'],
      ],
    },
  ];
  const ends = arduino
    ? [
        ['s', 'd13', 'r', 'lead-1'],
        ['r', 'lead-2', 'l', 'anode'],
        ['l', 'cathode', 's', 'power-gnd-1'],
        ['s', 'd2', 'b', 'SW-A1'],
        ['b', 'SW-B1', 's', 'power-gnd-1'],
      ]
    : [
        ['s', 'BAT+', 'b', 'SW-A1'],
        ['b', 'SW-B1', 'r', 'lead-1'],
        ['r', 'lead-2', 'l', 'anode'],
        ['l', 'cathode', 's', 'BAT-'],
      ];
  const parsed = parseElectronicsDocument({
    schemaVersion: 4,
    components,
    connections: ends.map(([a, pinA, b, pinB], i) => ({
      id: `w${i}`,
      from: { componentId: a, terminal: pinA },
      to: { componentId: b, terminal: pinB },
    })),
    viewport: { x: 100, y: -50, zoom: 2 },
    simulation: { running: false, maxIterations: 48 },
  });
  if (!parsed.ok) throw Error(parsed.message);
  return JSON.parse(JSON.stringify(parsed.document)) as SchematicDocument;
}
/** Execute exactly the evaluator used by the canonical Worker; no public solver. */
function solve(document: SchematicDocument): SolveResult {
  let state = resetElectronicsTimedState();
  for (let i = 0; i < 64; i++) {
    const response = evaluateSimulationWorkerRequest({
      protocolVersion: ELECTRONICS_SIMULATION_WORKER_PROTOCOL,
      engineRevision: ELECTRONICS_SIMULATION_ENGINE_REVISION,
      projectSessionId: 'parity',
      generationId: 1,
      requestId: `parity-${i}`,
      kind: 'advance',
      document,
      state,
      requestedHorizonMicroseconds: 25000,
    });
    if (!response.ok || response.kind !== 'advance') throw Error(JSON.stringify(response));
    if (response.advance.executionStatus === 'fault')
      throw Error(JSON.stringify(response.advance.diagnostics));
    if (response.advance.executionStatus === 'ready') {
      expect(response.advance.committedHorizonMicroseconds).toBe(25000);
      expect(response.advance.result?.solved).toBe(true);
      expect(response.advance.result?.quality?.passed).toBe(true);
      return response.advance.result!;
    }
    state = response.advance.state;
  }
  throw Error('Canonical Worker parity evaluation did not finish within its bounded test budget');
}
function physical(result: SolveResult, arduino: boolean) {
  const led = result.components.find((c) => c.componentId === 'l')!;
  expect(Number.isFinite(led.current)).toBe(true);
  expect(Number.isFinite(led.voltageDrop)).toBe(true);
  const board = result.components.find((c) => c.componentId === 's');
  const gpio = arduino
    ? { d13: board?.terminalVoltages.d13, d2: board?.terminalVoltages.d2 }
    : null;
  if (gpio) for (const voltage of Object.values(gpio)) expect(Number.isFinite(voltage)).toBe(true);
  return {
    current: led.current,
    voltage: led.voltageDrop,
    brightness: led.brightness,
    lit: led.lit,
    gpio,
  };
}
describe('published projection uses the same electrical calculation as the editor', () => {
  function projections(document: SchematicDocument) {
    const publicView = createPublicArtifactAdapters(registry).get('electronics')!(
      document,
      provenance,
    );
    if (publicView?.schemaVersion !== 3) throw Error('Expected executable public projection');
    const saved = createClassroomFreeElectronicsSimulation(
      registry,
      document,
      provenance.publicationId,
      6,
    );
    const submitted = createClassroomElectronicsSimulation(
      registry,
      document,
      provenance.publicationId,
      '123e4567-e89b-42d3-a456-426614174002',
    );
    if (!saved || !submitted) throw Error('Expected saved and submitted projections');
    return [publicView, saved.simulation, submitted.simulation].map(publicSimulationDocument);
  }

  function loadCatalogue() {
    configureProductionLibrary(
      JSON.parse(
        readFileSync('apps/web/public/assets/electronics/component-database/catalog.json', 'utf8'),
      ),
    );
  }

  it('keeps every enabled editor variant and its physical inputs in all three preview paths', () => {
    loadCatalogue();
    const entries = productionCatalog();
    expect(entries.length).toBeGreaterThan(0);
    const empty = { ...published(false, false), components: [], connections: [] };
    for (const { key } of entries) {
      const { document, component } = addComponentToDocument(
        empty,
        key,
        { x: 450, y: 300 },
        'part',
      );
      if (key === 'arduino-uno') {
        // A newly placed Uno has no saved program. Never invent one for a viewer.
        expect(
          createPublicArtifactAdapters(registry).get('electronics')!(document, provenance)?.status,
        ).toBe('display');
        component.stateProperties = {
          arduinoCodeMode: 'text',
          arduinoSource: 'void setup(){} void loop(){}',
        };
      }
      if (key === 'ultrasonic-hc-sr04')
        component.stateProperties = {
          ...component.stateProperties,
          distanceMeters: 1.5,
          echoAvailable: false,
        };
      if (key === 'l298n-motor-driver')
        component.stateProperties = {
          ...component.stateProperties,
          enaJumperInstalled: false,
          lowDropoutRegulator: false,
        };
      if (key === 'servo-motor')
        component.stateProperties = { ...component.stateProperties, servoLoadPercent: 75 };
      const expected = structuredClone(component);
      // Discard editor hints and cached output readings. The common worker
      // must recompute them from the saved inputs on every new playback.
      for (const field of [
        'simulationStatus',
        'ledBrightness',
        'ledFault',
        'red',
        'green',
        'blue',
        'lampLevel',
        'contactState',
        'selectedThrow',
      ])
        delete expected.stateProperties?.[field];
      expected.stateProperties ??= {};
      try {
        for (const view of projections(document)) {
          expect(view.components).toEqual([expected]);
          expect(catalogEntry(view.components[0]!)?.key).toBe(key);
        }
      } catch (cause) {
        throw new Error(`Preview lost editor component ${key}`, { cause });
      }
    }
  });

  it('keeps the incident light settings and the local lamp reference on a photoresistor', () => {
    loadCatalogue();
    const lamp = addComponentToDocument(
      published(false, true),
      'incandescent-lamp',
      { x: 400, y: 200 },
      'lamp',
    );
    const { document, component } = addComponentToDocument(
      lamp.document,
      'photoresistor',
      { x: 600, y: 200 },
      'sensor',
    );
    for (const lightSourceComponentId of ['lamp', '']) {
      component.stateProperties = {
        ...component.stateProperties,
        lightSourceComponentId,
        lightSourceDistanceCm: 7.5,
      };
      for (const view of projections(document))
        expect(view.components.find((c) => c.id === 'sensor')).toEqual(component);
    }
  });

  it('keeps the circuit closed through the internal strip of a large breadboard', () => {
    loadCatalogue();
    const { document, component } = addComponentToDocument(
      published(false, true),
      'breadboard-large',
      { x: 900, y: 400 },
      'board',
    );
    const [a, b] = component.internalConnections![0]!;
    const connection = document.connections[2]!;
    const to = connection.to;
    connection.to = { componentId: component.id, terminal: a };
    document.connections.push({ id: 'via', from: { componentId: component.id, terminal: b }, to });
    const expected = physical(solve(document), false);
    expect(expected.brightness).toBeGreaterThan(0);
    for (const view of projections(document)) {
      expect(physical(solve(view), false)).toEqual(expected);
    }
  });

  it.each([false, true])(
    'preserves editor results for public, saved and submitted versions: Arduino=%s',
    (arduino) => {
      const observations = [];
      for (const pressed of [false, true]) {
        const full = published(arduino, pressed);
        const expected = physical(solve(full), arduino);
        for (const projected of projections(full)) {
          expect(projected.simulation.maxIterations).toBe(full.simulation.maxIterations);
          expect(physical(solve(projected), arduino)).toEqual(expected);
        }
        observations.push(expected);
      }
      // Both input states actually change the shared engine's physical output;
      // matching two permanently dark/inert circuits cannot satisfy this test.
      expect(observations[0]!.brightness).toBe(0);
      expect(observations[1]!.brightness).toBeGreaterThan(0);
      expect(observations[1]!.current).not.toBe(observations[0]!.current);
      if (arduino) expect(observations[1]!.gpio!.d13).not.toBe(observations[0]!.gpio!.d13);
      else {
        const changed = published(false, true);
        changed.components[0]!.stateProperties!.internalResistanceOhm = 50;
        expect(physical(solve(changed), false).current).not.toBe(observations[1]!.current);
      }
    },
  );
});
