import { describe, expect, it } from 'vitest';
import { parseElectronicsDocument, type SchematicComponent } from '../domain/document.js';
import {
  analyseCircuit,
  compileQualityTopology,
  verifyCircuitQuality,
} from '../domain/simulation.js';
import {
  PIR_SENSOR_MODEL,
  PIR_SENSOR_PROFILE,
  type PirSensorState,
} from '../domain/models/pir-sensor-model.js';

function pir(motionDetected = false): SchematicComponent {
  return {
    id: 'pir',
    kind: 'visual',
    value: 0,
    position: { x: 0, y: 0 },
    componentTypeId: 'pir-sensor',
    variantId: 'pir-sensor',
    pinIds: ['vcc', 'signal', 'gnd'],
    stateProperties: { motionDetected },
  };
}

function loadedPir(feed: number, reverse = false) {
  const position = { x: 0, y: 0 };
  const parsed = parseElectronicsDocument({
    schemaVersion: 2,
    viewport: { x: 0, y: 0, zoom: 1 },
    simulation: { running: false, maxIterations: 24 },
    components: [
      { id: 's', kind: 'source', value: 5, position },
      { id: 'r', kind: 'resistor', value: feed, position },
      { id: 'load', kind: 'resistor', value: 1000, position },
      pir(true),
    ],
    connections: [
      ['s', reverse ? 'b' : 'a', 'r', 'a'],
      ['r', 'b', 'pir', 'vcc'],
      ['pir', 'signal', 'load', 'a'],
      ['load', 'b', 'pir', 'gnd'],
      ['pir', 'gnd', 's', reverse ? 'a' : 'b'],
    ].map(([componentId, terminal, id, pin], i) => ({
      id: 'w' + i,
      from: { componentId, terminal },
      to: { componentId: id, terminal: pin },
      color: '#e3212b',
      vertices: [],
    })),
  });
  if (!parsed.ok) throw Error(parsed.message);
  const result = analyseCircuit(parsed.document);
  const topology = compileQualityTopology(parsed.document);
  expect(verifyCircuitQuality(parsed.document, topology, result, {})).toEqual(result.quality);
  return result;
}
function stateAt(
  motionDetected: boolean,
  supplyVolt: number,
  previous: PirSensorState = PIR_SENSOR_MODEL.initialIterationState(
    PIR_SENSOR_MODEL.normalize(pir(motionDetected)),
  ),
) {
  const instance = PIR_SENSOR_MODEL.normalize(pir(motionDetected));
  return PIR_SENSOR_MODEL.evaluateIteration(instance, previous, {
    supplyVolt,
    outputVolt: 0,
  }).state;
}

describe('PIR deterministic digital motion model', () => {
  it('validates only boolean motionDetected and defaults to no motion', () => {
    expect(PIR_SENSOR_MODEL.validate(pir())).toEqual([]);
    expect(PIR_SENSOR_MODEL.normalize(pir()).parameters.motionDetected).toBe(false);
    expect(PIR_SENSOR_MODEL.normalize(pir(true)).parameters.motionDetected).toBe(true);
    expect(
      PIR_SENSOR_MODEL.validate({
        ...pir(),
        stateProperties: { motionDetected: 'yes' },
      }),
    ).toEqual([expect.objectContaining({ code: 'invalid_motion_state' })]);
  });

  it.each([
    [5, 'powered', 'digital-high', 3.3],
    [3.3, 'powered', 'digital-high', 3.3],
    [2.5, 'undervoltage', 'high-impedance', 0],
    [7, 'overvoltage', 'high-impedance', 0],
    [0, 'unpowered', 'high-impedance', 0],
    [-5, 'reversed', 'high-impedance', 0],
  ] as const)(
    'classifies %s V as %s with %s output',
    (supplyVolt, power, output, targetVoltageVolt) => {
      expect(stateAt(true, supplyVolt)).toEqual({ power, output, targetVoltageVolt });
    },
  );

  it('drives LOW when powered without motion and HIGH only when powered with motion', () => {
    expect(stateAt(false, 5)).toMatchObject({ output: 'digital-low', targetVoltageVolt: 0 });
    expect(stateAt(true, 5)).toMatchObject({
      output: 'digital-high',
      targetVoltageVolt: PIR_SENSOR_PROFILE.logicHighVolt,
    });
  });

  it('uses high impedance while unpowered and a bounded source while powered', () => {
    const instance = PIR_SENSOR_MODEL.normalize(pir(true));
    const conductances: number[] = [];
    const controlled: number[][] = [];
    const offsets: number[] = [];
    const context = {
      node: (_component: SchematicComponent, terminal: string) =>
        ({ vcc: 0, signal: 1, gnd: 2 })[terminal] ?? 0,
      stampConductance: (_a: number, _b: number, value: number) => conductances.push(value),
      stampOffset: (_a: number, _b: number, value: number) => offsets.push(value),
      stampVccs: (...entry: number[]) => controlled.push(entry),
    };

    PIR_SENSOR_MODEL.stampDc(context, instance, PIR_SENSOR_MODEL.initialIterationState(instance));
    expect(conductances).toEqual([1e-9]);
    expect(offsets).toEqual([]);

    conductances.length = 0;
    PIR_SENSOR_MODEL.stampDc(context, instance, stateAt(true, 5));
    expect(conductances).toEqual([1e-9]);
    expect(controlled).toEqual([[1, 0, 1, 2, 1 / PIR_SENSOR_PROFILE.outputResistanceOhm]]);
    expect(offsets).toEqual([
      PIR_SENSOR_PROFILE.logicHighVolt / PIR_SENSOR_PROFILE.outputResistanceOhm,
    ]);
  });

  it.each([0, 2.1, 3.3, 4.2])(
    'conserves current without backfeeding VCC at OUT = %s V',
    (outputVolt) => {
      const instance = PIR_SENSOR_MODEL.normalize(pir(true));
      const point = { supplyVolt: 5, outputVolt };
      const state = PIR_SENSOR_MODEL.evaluateIteration(instance, stateAt(true, 5), point).state;
      const result = PIR_SENSOR_MODEL.observe(instance, state, point);
      const { vcc, signal, gnd } = result.terminalCurrents;
      expect(vcc! + signal! + gnd!).toBeCloseTo(0, 12);
      expect(vcc).toBeCloseTo(
        Math.max(0, (3.3 - outputVolt) / PIR_SENSOR_PROFILE.outputResistanceOhm) + 5e-9,
        12,
      );
      expect(result.power).toBeGreaterThanOrEqual(0);
    },
  );

  it('stays off for the present solve if a HIGH drives VCC below 3 V', () => {
    const instance = PIR_SENSOR_MODEL.normalize(pir(true));
    const idle = { supplyVolt: 3.001, outputVolt: 0 };
    const high = PIR_SENSOR_MODEL.evaluateIteration(
      instance,
      PIR_SENSOR_MODEL.initialIterationState(instance),
      idle,
    ).state;
    const low = PIR_SENSOR_MODEL.evaluateIteration(instance, high, {
      supplyVolt: 2.998274,
      outputVolt: 2.725,
    }).state;
    const retry = PIR_SENSOR_MODEL.evaluateIteration(instance, low, idle);
    expect(retry.changed).toBe(false);
    expect(retry.state.output).toBe('high-impedance');
    expect(PIR_SENSOR_MODEL.observe(instance, retry.state, idle).diagnostics[0]?.code).toBe(
      'pir_sensor_power',
    );
    expect(stateAt(true, 5).output).toBe('digital-high');
  });

  it.each([1, 600, 680, 750, 5000 / 3, 2200])(
    'loads a 5 V rail through %s ohms into a 1 kΩ output',
    (feed) => {
      const result = loadedPir(feed);
      expect(result.quality.passed, JSON.stringify(result.diagnostics)).toBe(true);
      const sensor = result.components.find((c) => c.componentId === 'pir')!;
      if (feed <= 680) {
        expect(sensor.sensorPowerState).toBe('powered');
        const current = Math.min(3.3 / 1100, 5 / (1100 + feed));
        expect(sensor.sensorSupplyVoltageVolt).toBeCloseTo(5 - current * feed, 4);
        expect(sensor.sensorOutputVoltageVolt).toBeCloseTo(1000 * current, 4);
        expect(sensor.current).toBeCloseTo(current, 6);
      } else {
        expect(sensor.sensorPowerState).toBe('undervoltage');
        expect(sensor.sensorOutputVoltageVolt).toBeCloseTo(0, 6);
        expect(result.diagnostics.map((d) => d.code)).toContain('pir_sensor_power');
      }
    },
  );

  it('keeps the polarity warning for a physically reversed PIR', () => {
    const result = loadedPir(1, true);
    expect(result.quality.passed).toBe(true);
    expect(result.components.find((c) => c.componentId === 'pir')?.sensorPowerState).toBe(
      'reversed',
    );
  });

  it('restores output after power returns and reports the current motion truth', () => {
    const instance = PIR_SENSOR_MODEL.normalize(pir(true));
    const unpowered = stateAt(true, 0);
    const restored = PIR_SENSOR_MODEL.evaluateIteration(instance, unpowered, {
      supplyVolt: 5,
      outputVolt: 0,
    }).state;
    const observation = PIR_SENSOR_MODEL.observe(instance, restored, {
      supplyVolt: 5,
      outputVolt: 3.3,
    });
    expect(restored).toMatchObject({ power: 'powered', output: 'digital-high' });
    expect(observation).toMatchObject({
      sensorMotionDetected: true,
      sensorPowerState: 'powered',
      sensorOutputRegion: 'digital-high',
      sensorOutputVoltageVolt: 3.3,
      sensorSupplyVoltageVolt: 5,
    });
  });
});
