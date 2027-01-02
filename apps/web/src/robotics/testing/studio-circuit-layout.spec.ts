import { readFileSync } from 'node:fs';
import { beforeAll, expect, it } from 'vitest';
import { createStudioRoboticsProject, prepareStudioDriveProject } from '@asa-lab/robotics/document';
import type { SchematicDocument } from '../../api';
import { configureProductionLibrary } from '../../electronics/production-manifest-adapter';
import { catalogEntry, renderedSize } from '../../electronics/component-catalog';
import { terminalPositionInDocument } from '../../electronics/circuit-presentation';
import { layoutStudioCircuit } from '../studio-circuit-layout';

beforeAll(() =>
  configureProductionLibrary(
    JSON.parse(
      readFileSync('apps/web/public/assets/electronics/component-database/catalog.json', 'utf8'),
    ),
  ),
);

function diagram(
  selected: 'user' | 'round',
  battery: string,
  sensor: string,
  powerSwitch: 'power-switch' | null,
) {
  const project = createStudioRoboticsProject();
  const prepared = prepareStudioDriveProject(
    {
      ...project,
      studioDrive: { active: true, source: '' },
      studioAssembly: {
        version: 1,
        arms: {},
        selected,
        rovers: { [selected]: { parts: { battery, sensor, powerSwitch } } },
      },
    },
    undefined,
    'diagram',
  );
  const input = structuredClone(prepared.project.circuit) as SchematicDocument;
  const layout = layoutStudioCircuit(input);
  expect(input).toEqual(prepared.project.circuit);
  expect(layoutStudioCircuit(layout)).toEqual(layout);
  expect(layout.components.find((p) => p.id === 'sonar')?.componentTypeId).toBe(
    sensor === 'sensor-ping3' ? 'ultrasonic-sensor' : 'ultrasonic-hc-sr04',
  );
  expect(layout.components.some((p) => p.componentTypeId === 'switch-spst')).toBe(
    powerSwitch !== null,
  );
  if (powerSwitch) {
    expect(layout.connections.find((wire) => wire.id === 'studio-wire-switch')).toMatchObject({
      from: { componentId: 'uno', terminal: 'power-5v' },
      to: { componentId: 'studio-power-switch', terminal: 'common' },
      color: '#d95b19',
    });
    expect(layout.connections.find((wire) => wire.id === 'studio-wire-+5V')).toMatchObject({
      from: { componentId: 'studio-power-switch', terminal: 'throw-left' },
      to: { componentId: 'studio-l298n', terminal: '+5V' },
      color: '#d95b19',
    });
  }
  return layout;
}

function check(doc: SchematicDocument) {
  const bounds = doc.components.map((part) => {
    const { x, y } = part.position;
    const { width, height } = renderedSize(catalogEntry(part)!, part.rotation);
    return { id: part.id, x, y, right: x + width, bottom: y + height };
  });
  const segments = doc.connections.flatMap((wire) => {
    function pin(end: typeof wire.from) {
      return terminalPositionInDocument(
        doc,
        doc.components.find((p) => p.id === end.componentId)!,
        end.terminal,
      )!;
    }
    const points = [pin(wire.from), ...wire.vertices!, pin(wire.to)];
    return points.slice(1).map((b, i) => {
      const a = points[i]!;
      return {
        id: wire.id,
        wire,
        switchLead:
          (i === 0 && wire.from.componentId === 'studio-power-switch') ||
          (i === points.length - 2 && wire.to.componentId === 'studio-power-switch'),
        x: Math.min(a.x, b.x),
        y: Math.min(a.y, b.y),
        right: Math.max(a.x, b.x),
        bottom: Math.max(a.y, b.y),
      };
    });
  });
  const pins = doc.components.flatMap((part) =>
    (part.pinIds ?? []).map((terminal) => ({
      componentId: part.id,
      terminal,
      point: terminalPositionInDocument(doc, part, terminal)!,
    })),
  );
  const issues: string[] = [];
  const crossings: string[] = [];
  const logicSwitch = doc.connections.some(
    (wire) => wire.to.componentId === 'studio-power-switch' && wire.from.componentId === 'uno',
  );
  for (const [i, a] of bounds.entries()) {
    for (const b of bounds.slice(i + 1)) {
      if (a.x <= b.right && a.right >= b.x && a.y <= b.bottom && a.bottom >= b.y)
        issues.push('parts ' + a.id + '/' + b.id);
    }
  }
  for (const [i, a] of segments.entries()) {
    if ((a.x === a.right) === (a.y === a.bottom)) issues.push('invalid ' + a.id);
    for (const { componentId, terminal, point } of pins) {
      if (
        [a.wire.from, a.wire.to].some(
          (p) => p.componentId === componentId && p.terminal === terminal,
        )
      )
        continue;
      if (
        point &&
        point.x >= a.x - 5.8 &&
        point.x <= a.right + 5.8 &&
        point.y >= a.y - 5.8 &&
        point.y <= a.bottom + 5.8
      )
        issues.push(a.id + ' too close to ' + componentId + '.' + terminal);
    }
    for (const b of bounds) {
      if (logicSwitch && b.id === 'studio-power-switch' && !a.switchLead) {
        const x = (b.x + b.right) / 2;
        const y = (b.y + b.bottom) / 2;
        if (Math.hypot(Math.max(a.x - x, x - a.right, 0), Math.max(a.y - y, y - a.bottom, 0)) < 55)
          issues.push(a.id + ' too close to the switch actuator');
      }
      if (a.wire.from.componentId === b.id || a.wire.to.componentId === b.id) continue;
      if (a.x <= b.right && a.right >= b.x && a.y <= b.bottom && a.bottom >= b.y)
        issues.push('part ' + a.id + '/' + b.id);
    }
    for (const b of segments.slice(i + 1)) {
      if (a.id === b.id) continue;
      const x = Math.max(a.x, b.x),
        y = Math.max(a.y, b.y);
      const dx = Math.min(a.right, b.right) - x,
        dy = Math.min(a.bottom, b.bottom) - y;
      if (dx < 0 || dy < 0) continue;
      const label = a.id + '/' + b.id + ' ' + Math.round(x) + ',' + Math.round(y);
      if (dx > 0 || dy > 0) issues.push('overlap ' + label);
      else if (
        ![a.wire.from, a.wire.to].some((p) =>
          [b.wire.from, b.wire.to].some(
            (q) => p.componentId === q.componentId && p.terminal === q.terminal,
          ),
        )
      )
        crossings.push(label);
    }
  }
  return { issues, crossings };
}

const packs = [
  ['user', 'battery-2x18650'],
  ['user', 'battery-3aa'],
  ['user', 'battery-4aa'],
  ['user', 'battery-6aa'],
  ['user', 'battery-8aa'],
  ['round', 'battery-holder-9v-open'],
  ['round', 'battery-2x18650-longmount'],
] as const;
it.each(packs)('preserves legacy battery-side switch routing on %s %s', (model, battery) => {
  const doc = diagram(model, battery, 'sensor-hcsr04', 'power-switch');
  const feed = doc.connections.find((wire) => wire.id === 'studio-wire-+12V')!;
  const logic = doc.connections.find((wire) => wire.id === 'studio-wire-+5V')!;
  const input = doc.connections.find((wire) => wire.id === 'studio-wire-switch')!;
  const legacy = layoutStudioCircuit({
    ...doc,
    connections: doc.connections.map((wire) => {
      if (wire === input) return { ...wire, from: feed.from };
      if (wire === feed) return { ...wire, from: logic.from };
      if (wire === logic) return { ...wire, from: input.from };
      return wire;
    }),
  });
  expect(legacy.components.find((p) => p.id === 'studio-power-switch')).toMatchObject({
    position: { x: 879, y: 351 },
    rotation: 180,
  });
  expect(legacy.connections.find((wire) => wire.id === feed.id)).toMatchObject({
    color: '#cf263e',
    vertices: [
      { x: expect.any(Number), y: 290 },
      { x: 938, y: 290 },
      { x: 938, y: expect.any(Number) },
    ],
  });
  expect(check(legacy)).toEqual({ issues: [], crossings: [] });
});
for (const sensor of ['sensor-hcsr04', 'sensor-ping3']) {
  for (const powerSwitch of ['power-switch', null] as const) {
    it.each(packs)(
      'routes %s %s ' + sensor + (powerSwitch ? ' with' : ' without') + ' switch',
      (model, battery) => {
        const doc = diagram(model, battery, sensor, powerSwitch);
        expect(check(doc)).toEqual({ issues: [], crossings: [] });
      },
    );
  }
}
