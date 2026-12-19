import { describe, expect, it } from 'vitest';
import type { SchematicComponent } from '../domain/document.js';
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
