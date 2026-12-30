/* @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { beforeAll, expect, it } from 'vitest';
import { parseElectronicsDocument } from '@asa-lab/electronics';
import {
  createElectronicsAdvanceSession,
  type ElectronicsTimedState,
} from '@asa-lab/electronics/engine';
import {
  configureProductionLibrary,
  type OwnerCatalogManifest,
} from '../production-manifest-adapter';
import { assemblies, buildAssembly } from '../assemblies';
import type { SchematicDocument } from '../../api';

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
  viewport: { x: 0, y: 0, zoom: 1 },
};
function rover() {
  const recipe = assemblies.find((a) => a.id === 'rover')!;
  const parsed = parseElectronicsDocument(JSON.parse(JSON.stringify(buildAssembly(blank, recipe))));
  if (!parsed.ok) throw Error(parsed.message);
  return parsed.document;
}
type Change = [string, string, string | number];
const line = (id: 'L' | 'R', dark: boolean): Change => [
  'line' + id,
  'wiperPosition',
  dark ? 0.9 : 0.1,
];
const range = (id: 'front' | 'rear', cm: number): Change => [id, 'distanceMeters', cm / 100];
const serial = (value: string): Change => ['uno', 'serialRx', value];

it('runs the saved sketch from one 2S pack through obstacle, line, arm and serial transitions', () => {
  const document = rover();
  expect(document.components.filter((c) => c.kind === 'source')).toMatchObject([
    { id: 'pack', value: 7.4 },
  ]);
  let state: ElectronicsTimedState | undefined;
  let at = 0;
  function step(ms: number, left: number, right: number, ...events: Change[]) {
    const requestedHorizonMicroseconds = at + ms * 1000;
    const session = createElectronicsAdvanceSession(document, {
      requestedHorizonMicroseconds,
      ...(state ? { state } : {}),
      inputEvents: events.map(([targetId, operation, payload]) => ({
        targetId,
        operation,
        payload,
        atMicroseconds: at + 1,
      })),
    });
    try {
      let f = session.step();
      for (let i = 1; i < 1000 && !f; i++) f = session.step();
      if (f?.executionStatus !== 'ready') throw Error(JSON.stringify(f?.diagnostics));
      expect(f.committedHorizonMicroseconds).toBe(requestedHorizonMicroseconds);
      expect(f.observation.quality.passed).toBe(true);
      expect(f.observation.diagnostics.map((d) => d.code)).toEqual(['circuit_ok']);
      state = structuredClone(f.state);
      at = requestedHorizonMicroseconds;
      const components = f.observation.components;
      const get = (id: string) => components.find((c) => c.componentId === id)!;
      expect([get('wheelL'), get('wheelR')].map((w) => Math.sign(w.outputRpm!))).toEqual([
        left,
        right,
      ]);
      const runtime = JSON.parse(state.continuation!.serializedState).boards[0].runtime as {
        serial: { tx: { text: string }[] };
      };
      return {
        lift: get('lift').servoShaftAngleDegrees!,
        claw: get('claw').servoShaftAngleDegrees!,
        log: runtime.serial.tx.map((t) => t.text).join(''),
      };
    } finally {
      session.dispose();
    }
  }
  const initial = step(230, 1, 1);
  expect(initial.lift).toBeCloseTo(45, 0);
  expect(initial.claw).toBeCloseTo(130, 0);
  expect(step(160, -1, 1, line('L', true)).log).toContain('cm 100/50  A0/A1 920/102  L/R -1/1');
  step(160, 1, -1, line('L', false), line('R', true));
  step(160, 0, 0, line('L', true));
  step(160, -1, -1, line('R', false), line('L', false), range('front', 12));
  expect(step(160, 0, 0, range('rear', 10)).log).toContain('cm 12/10');
  const moving = step(200, 1, 1, serial('UCF'), range('front', 100));
  expect(moving.lift).toBeGreaterThan(initial.lift);
  expect(moving.lift).toBeLessThan(130);
  expect(moving.claw).toBeLessThan(initial.claw);
  expect(moving.claw).toBeGreaterThan(40);
  const grip = step(160, -1, -1, serial('B'), range('rear', 50));
  expect(grip.lift).toBeCloseTo(130, 0);
  expect(grip.claw).toBeCloseTo(40, 0);
  step(160, 0, 0, serial('DOS'));
  step(160, -1, 1, serial('L'));
  const released = step(160, 1, -1, serial('R'));
  expect(released.lift).toBeCloseTo(45, 0);
  expect(released.claw).toBeCloseTo(130, 0);
  step(160, 1, 1, serial('A'));
}, 60000);
