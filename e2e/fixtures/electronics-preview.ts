import { readFileSync } from 'node:fs';
import { expect, type Locator } from '@playwright/test';
import type {
  ElectronicsDocument,
  SchematicComponent,
} from '../../contexts/electronics/domain/document';
import { validateClassroomFreeElectronicsSimulation } from '../../packages/contracts/src/public-project-display-artifact';

const catalog = JSON.parse(
  readFileSync('apps/web/public/assets/electronics/component-database/catalog.json', 'utf8'),
) as { components: { componentId: string; pins: { id: string }[] }[] };

export async function expectFullCodePane(panel: Locator) {
  await expect(panel.locator('pre')).toBeVisible();
  await expect
    .poll(() =>
      panel.evaluate((node) => {
        const pane = node.getBoundingClientRect();
        const scene = node
          .parentElement!.querySelector('.public-electronics-scene')!
          .getBoundingClientRect();
        const heading = node
          .querySelector('.public-electronics-code-heading')!
          .getBoundingClientRect();
        const text = node.querySelector('pre')!.getBoundingClientRect();
        return Math.max(
          Math.abs(scene.top - pane.top),
          Math.abs(scene.bottom - pane.bottom),
          Math.abs(text.top - heading.bottom),
          Math.abs(text.bottom - pane.bottom),
          node.scrollHeight - node.clientHeight,
        );
      }),
    )
    .toBeLessThanOrEqual(2);
}

export function circuit(mode: 'passive' | 'button' | 'blink' | 'blocks'): ElectronicsDocument {
  const component = (
    id: string,
    kind: SchematicComponent['kind'],
    type: string,
    x: number,
    y: number,
    value: number,
    properties = {},
  ): SchematicComponent => ({
    id,
    kind,
    componentTypeId: type,
    variantId: type,
    position: { x, y },
    value,
    pinIds: catalog.components.find((c) => c.componentId === type)!.pins.map((p) => p.id),
    stateProperties: properties,
  });
  const source =
    mode === 'button'
      ? 'void setup(){pinMode(2,INPUT_PULLUP);pinMode(13,OUTPUT);}void loop(){if(digitalRead(2)==LOW){digitalWrite(13,HIGH);}else{digitalWrite(13,LOW);}delay(10);}'
      : 'void setup(){pinMode(13,OUTPUT);}void loop(){digitalWrite(13,HIGH);delay(500);digitalWrite(13,LOW);delay(500);}';
  const components: SchematicComponent[] = [
    mode === 'passive'
      ? component('s', 'source', 'battery-holder-aa-2', 100, 100, 3, { cells: 2 })
      : component(
          's',
          'visual',
          'arduino-uno',
          80,
          100,
          5,
          mode === 'blocks'
            ? undefined
            : { arduinoSource: source, arduinoCodeMode: 'text', arduinoWorkspace: '' },
        ),
    component('r', 'resistor', 'resistor-axial', 520, 140, 330, {
      tolerancePercent: 5,
      resistanceUnit: 'Ом',
      powerRatingWatt: 0.25,
    }),
    component('l', 'led', 'led-5mm', 720, 140, 2, { ledColour: 'red' }),
  ];
  const ends: string[][] = [
    ['s', mode === 'passive' ? 'BAT+' : 'd13', 'r', 'lead-1'],
    ['r', 'lead-2', 'l', 'anode'],
    ['l', 'cathode', 's', mode === 'passive' ? 'BAT-' : 'power-gnd-1'],
  ];
  if (mode === 'passive' || mode === 'button') {
    components.push({
      ...component('b', 'button', 'button-tactile-6mm', 440, 330, 0),
      state: false,
      internalConnections: [
        ['SW-A1', 'SW-A2'],
        ['SW-B1', 'SW-B2'],
      ],
    });
    if (mode === 'passive') {
      ends[0] = ['s', 'BAT+', 'b', 'SW-A1'];
      ends.push(['b', 'SW-B1', 'r', 'lead-1']);
    } else ends.push(['s', 'd2', 'b', 'SW-A1'], ['b', 'SW-B1', 's', 'power-gnd-1']);
  }
  return {
    schemaVersion: 4,
    components,
    connections: ends.map(([from, a, to, b], i) => ({
      id: `w${i}`,
      from: { componentId: from!, terminal: a! },
      to: { componentId: to!, terminal: b! },
      color: '#149447',
    })),
    viewport: { x: 0, y: 0, zoom: 1 },
    simulation: { running: false, maxIterations: 24 },
  };
}

export function savedButtonCircuit(projectId: string, revision: number) {
  const document = circuit('button');
  const components = document.components.map((component) => {
    if (component.id !== 's') return component;
    return {
      ...component,
      stateProperties: {
        arduinoCodeMode: 'text',
        arduinoSource:
          '// Полное сохранённое содержимое\n' + component.stateProperties?.arduinoSource,
      },
    };
  });
  const electronicsSimulation = validateClassroomFreeElectronicsSimulation({
    projectId,
    revision,
    simulation: {
      schemaVersion: 3,
      status: 'simulation',
      viewerFamily: 'electronics',
      capabilities: { readOnly: true, interactive: true, download: false },
      solverIterations: 24,
      components,
      connections: document.connections,
    },
  });
  if (!electronicsSimulation) throw new Error('Invalid saved circuit fixture');
  return { document: { ...document, components }, electronicsSimulation };
}
