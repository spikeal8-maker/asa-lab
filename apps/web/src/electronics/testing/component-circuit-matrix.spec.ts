/* @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { beforeAll, expect, it } from 'vitest';
import { parseElectronicsDocument, analyseCircuit } from '@asa-lab/electronics';
import {
  configureProductionLibrary,
  type OwnerCatalogManifest,
} from '../production-manifest-adapter';
import { addComponentToDocument } from '../workbench-document';
import { assemblies, buildAssembly } from '../assemblies';
import type { SchematicDocument, SchematicComponent } from '../../api';

const manifest = JSON.parse(
  readFileSync('apps/web/public/assets/electronics/component-database/catalog.json', 'utf8'),
) as OwnerCatalogManifest;
beforeAll(() => configureProductionLibrary(manifest));
const blank: SchematicDocument = {
  schemaVersion: 4,
  components: [],
  connections: [],
  simulation: { running: false, maxIterations: 24 },
  viewport: { x: 0, y: 0, zoom: 1 },
};
function solve(doc: SchematicDocument, ms = 5) {
  const parsed = parseElectronicsDocument(JSON.parse(JSON.stringify(doc)));
  if (!parsed.ok) throw Error(parsed.message);
  const result = analyseCircuit(parsed.document, { simulationTimeMs: ms });
  expect(result.status).toBe('solved');
  expect(result.quality.passed).toBe(true);
  return (id: string) => {
    const part = result.components.find((p) => p.componentId === id);
    if (!part) throw Error('Missing component result: ' + id);
    expect(Number.isFinite(part.current)).toBe(true);
    return part;
  };
}
const supplies = [
  'battery-3v',
  'battery-9v',
  ...[1, 2, 3, 4, 6, 8].map((n) => 'battery-holder-aa-' + n),
];
const loads = ['dc-motor', 'gearmotor', 'vibration-motor', 'incandescent-lamp'];
const sensors = ['pir-sensor', 'temperature-sensor', 'soil-moisture-sensor'];
const boards = ['breadboard-small', 'breadboard-medium', 'breadboard-large'];
const junctions = ['diode-do35', 'diode-do41', 'led-5mm', 'rgb-led', 'seven-segment-display'];
const keys = ['switch-spst', 'switch-spdt', 'button-tactile-6mm'];
const transistors = ['transistor-npn', 'transistor-pnp', 'transistor-fet'];
const ids = [
  ...supplies,
  ...loads,
  ...sensors,
  ...boards,
  ...junctions,
  ...keys,
  ...transistors,
  'potentiometer',
  'photoresistor',
  'electrolytic-capacitor',
  'multimeter',
  'regulated-power-supply',
  'resistor-axial',
  'piezo-disc',
  'piezo-passive-buzzer',
  'signal-generator',
  'oscilloscope',
  'servo-motor',
  'ultrasonic-hc-sr04',
  'ultrasonic-sensor',
  'l298n-motor-driver',
  'arduino-uno',
];
it('accounts for every contact-bearing catalog entry', () => {
  expect(ids.slice().sort()).toEqual(
    manifest.components
      .filter((c) => c.pins.length)
      .map((c) => c.componentId)
      .sort(),
  );
});
for (const alternate of [false, true])
  it.each(ids)('%s · ' + (alternate ? 'alternate' : 'primary'), (type) => {
    let doc: SchematicDocument = { ...blank, connections: [] };
    function add(id: string, key: string, patch: Partial<SchematicComponent> = {}) {
      const next = addComponentToDocument(
        doc,
        key,
        { x: 200 + doc.components.length * 260, y: 300 },
        id,
      );
      doc = next.document;
      Object.assign(next.component, {
        ...patch,
        stateProperties: { ...next.component.stateProperties, ...patch.stateProperties },
      });
      return next.component;
    }
    function wire(a: string, p: string, b: string, q: string) {
      for (const [id, pin] of [
        [a, p],
        [b, q],
      ] as const)
        expect(doc.components.find((c) => c.id === id)?.pinIds).toContain(pin);
      doc = {
        ...doc,
        connections: [
          ...doc.connections,
          {
            id: 'c' + doc.connections.length,
            from: { componentId: a, terminal: p },
            to: { componentId: b, terminal: q },
            color: '#203344',
          },
        ],
      };
    }
    const ohms = alternate ? 2200 : 1000;
    if (supplies.includes(type) || type === 'resistor-axial' || type === 'regulated-power-supply') {
      const src = add(
        's',
        type === 'resistor-axial' ? 'battery-3v' : type,
        type === 'regulated-power-supply'
          ? { state: true, stateProperties: { outputEnabled: true } }
          : {},
      );
      const holder = type.startsWith('battery-holder');
      add('r', 'resistor-axial', { value: ohms });
      wire('s', holder ? 'BAT+' : 'positive', 'r', 'lead-1');
      wire('r', 'lead-2', 's', holder ? 'BAT-' : 'negative');
      const part = solve(doc);
      const v = Math.abs(part('r').voltageDrop);
      expect(v).toBeGreaterThan(src.value * 0.95);
      expect(v).toBeLessThanOrEqual(src.value + 0.001);
      expect(Math.abs(part('r').current)).toBeCloseTo(v / ohms, 7);
      return;
    }
    if (
      [
        'signal-generator',
        'oscilloscope',
        'servo-motor',
        'arduino-uno',
        'ultrasonic-sensor',
        'ultrasonic-hc-sr04',
        'piezo-disc',
        'piezo-passive-buzzer',
        'l298n-motor-driver',
      ].includes(type)
    ) {
      const recipe =
        type === 'servo-motor'
          ? 'servo'
          : type === 'arduino-uno'
            ? alternate
              ? 'tone'
              : 'blink'
            : type === 'ultrasonic-sensor'
              ? 'ping'
              : type === 'ultrasonic-hc-sr04'
                ? 'hc'
                : type === 'l298n-motor-driver'
                  ? 'reverse'
                  : type === 'piezo-disc'
                    ? 'tone'
                    : type === 'piezo-passive-buzzer'
                      ? 'bell'
                      : alternate
                        ? 'triangle'
                        : 'sine';
      doc = buildAssembly(
        blank,
        assemblies.find((a) => a.id === recipe)!,
      );
      for (const c of doc.components) {
        if (c.kind === 'button')
          c.state = recipe === 'bell' ? alternate : c.id === (alternate ? 'right' : 'left');
        if (c.id === 'sensor')
          c.stateProperties = { ...c.stateProperties, distanceMeters: alternate ? 2 : 1 };
        if (c.id === 'uno' && alternate && typeof c.stateProperties?.arduinoSource === 'string')
          c.stateProperties.arduinoSource = c.stateProperties.arduinoSource
            .replace('440', '880')
            .replace('write(45)', 'write(120)');
      }
      const part = solve(doc);
      if (recipe === 'reverse') expect(Math.sign(part('motor').motorRpm!)).toBe(alternate ? -1 : 1);
      else if (recipe === 'tone') expect(part('piezo').frequencyHz).toBe(alternate ? 880 : 440);
      else if (recipe === 'bell') expect(part('bz').frequencyHz).toBe(alternate ? 2300 : 0);
      else if (recipe === 'blink') expect(part('led').brightness).toBeGreaterThan(0);
      else if (recipe === 'servo') expect(part('arm').terminalVoltages['vcc']).toBeGreaterThan(4.5);
      else if (recipe === 'hc' || recipe === 'ping')
        expect(part('sensor').terminalVoltages['vcc']).toBeGreaterThan(4.5);
      else expect(part('scope').oscilloscopeFrequencyHz).toBe(100);
      return;
    }
    const source = sensors.includes(type)
      ? 'battery-holder-aa-3'
      : alternate
        ? 'battery-holder-aa-2'
        : 'battery-holder-aa-3';
    add('s', source);
    const p = (pin: string) => wire('s', 'BAT+', 'x', pin);
    const n = (pin: string) => wire('s', 'BAT-', 'x', pin);
    function series(pin: string, value = ohms) {
      add('r', 'resistor-axial', { value });
      wire('s', 'BAT+', 'r', 'lead-1');
      wire('r', 'lead-2', 'x', pin);
    }
    if (boards.includes(type)) {
      add('x', type);
      series('A1');
      n(alternate ? 'F1' : 'E1');
      const part = solve(doc);
      const expected = alternate ? 0 : Math.abs(part('s').voltageDrop) / ohms;
      expect(expected).toBeCloseTo(alternate ? 0 : 0.0045, 5);
      expect(Math.abs(part('r').current)).toBeCloseTo(expected, 7);
    } else if (junctions.includes(type)) {
      const rgb = type === 'rgb-led',
        seven = type === 'seven-segment-display';
      add('x', type);
      series(
        rgb ? (alternate ? 'green' : 'red') : seven ? (alternate ? 'top-5' : 'top-4') : 'anode',
        alternate ? 220 : 470,
      );
      n(rgb ? 'common' : seven ? 'bottom-3' : 'cathode');
      const part = solve(doc);
      expect(Math.abs(part('r').current)).toBeGreaterThan(0.00005);
      expect(Math.abs(part('r').current)).toBeLessThan(0.02);
      if (seven) expect(part('x').branchBrightness?.[alternate ? 'b' : 'a']).toBeGreaterThan(0);
    } else if (keys.includes(type)) {
      const button = type === 'button-tactile-6mm',
        spdt = type === 'switch-spdt';
      add('x', type, {
        state: button || spdt ? alternate : !alternate,
        stateProperties: spdt
          ? { selectedThrow: alternate ? 'right' : 'left' }
          : {
              contactState: button
                ? alternate
                  ? 'pressed'
                  : 'released'
                : alternate
                  ? 'closed'
                  : 'open',
            },
      });
      series(button ? 'SW-A1' : 'common');
      n(button ? 'SW-B1' : spdt ? 'throw-right' : 'throw-left');
      expect(Math.abs(solve(doc)('r').current) > 0.0001).toBe(alternate);
    } else if (sensors.includes(type)) {
      const tmp = type === 'temperature-sensor';
      add(
        'x',
        type,
        type === 'pir-sensor' ? { stateProperties: { motionDetected: alternate } } : {},
      );
      p(tmp ? 'pin-1' : 'vcc');
      n(tmp ? 'pin-3' : 'gnd');
      add('r', 'resistor-axial', { value: alternate ? 100000 : 47000 });
      wire('x', tmp ? 'pin-2' : 'signal', 'r', 'lead-1');
      wire('r', 'lead-2', 's', 'BAT-');
      if (type === 'pir-sensor') {
        add('pilot', 'resistor-axial', { value: 1000 });
        add('indicator', 'led-5mm');
        wire('x', 'signal', 'pilot', 'lead-1');
        wire('pilot', 'lead-2', 'indicator', 'anode');
        wire('indicator', 'cathode', 's', 'BAT-');
      }
      const part = solve(doc);
      expect(part('x').sensorPowerState).toBe('powered');
      expect(Number.isFinite(part('r').voltageDrop)).toBe(true);
      if (type === 'pir-sensor') {
        expect(Math.abs(part('r').voltageDrop) > 2).toBe(alternate);
        expect(Number(part('indicator').brightness) > 0).toBe(alternate);
        expect(Math.abs(part('s').current)).toBeCloseTo(
          Math.abs(part('pilot').current) + Math.abs(part('r').current),
          7,
        );
      }
    } else if (transistors.includes(type)) {
      const fet = type === 'transistor-fet',
        pnp = type === 'transistor-pnp';
      add('x', type);
      add('b', 'resistor-axial', { value: 10000 });
      wire('b', 'lead-1', 's', pnp === alternate ? 'BAT+' : 'BAT-');
      wire('b', 'lead-2', 'x', fet ? 'gate' : 'base');
      if (pnp) {
        p('emitter');
        add('r', 'resistor-axial', { value: ohms });
        wire('x', 'collector', 'r', 'lead-1');
        wire('r', 'lead-2', 's', 'BAT-');
      } else {
        series(fet ? 'drain' : 'collector');
        n(fet ? 'source' : 'emitter');
      }
      if (fet) {
        doc = {
          ...doc,
          connections: doc.connections.map((c) =>
            c.to.terminal === 'drain'
              ? { ...c, to: { componentId: 'indicator', terminal: 'anode' } }
              : c,
          ),
        };
        add('indicator', 'led-5mm');
        wire('indicator', 'cathode', 'x', 'drain');
      }
      expect(Math.abs(solve(doc)('r').current) > 0.0001).toBe(!alternate);
    } else if (type === 'multimeter') {
      add('x', type);
      p('v-ohm-ma');
      n('com');
      expect(Math.abs(solve(doc)('x').measuredValue!)).toBeCloseTo(alternate ? 3 : 4.5, 2);
    } else if (type === 'potentiometer') {
      add('x', type, { wiperPosition: alternate ? 0.25 : 0.75 });
      p('terminal-1');
      n('terminal-2');
      const v = solve(doc)('x').terminalVoltages['wiper']!;
      expect(v).toBeGreaterThan(0);
      expect(v).toBeLessThan(alternate ? 3 : 4.5);
    } else if (type === 'photoresistor') {
      add('x', type, { stateProperties: { illumination: alternate ? 1 : 0 } });
      series('lead-1');
      n('lead-2');
      expect(Math.abs(solve(doc)('r').current) > 0.0001).toBe(alternate);
    } else if (type === 'electrolytic-capacitor') {
      add('x', type);
      series('positive');
      n('negative');
      const initial = Math.abs(solve(doc, 1)('r').current);
      expect(initial).toBeGreaterThan(Math.abs(solve(doc, 100)('r').current));
    } else {
      expect(loads).toContain(type);
      add('x', type);
      const lamp = type === 'incandescent-lamp';
      p(lamp ? 'L1' : 'positive');
      n(lamp ? 'L2' : 'negative');
      expect(Math.abs(solve(doc)('x').current)).toBeGreaterThan(0);
    }
  });
