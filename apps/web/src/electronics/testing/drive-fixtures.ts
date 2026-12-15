import type { SchematicDocument, SchematicComponent } from '../../api';
import { addComponentToDocument, updateSelectionProperties } from '../workbench-document';
export const motors = ['dc-motor', 'gearmotor', 'vibration-motor'] as const;
type Motor = (typeof motors)[number];
type DriveOptions = {
  supply?: readonly string[];
  voltage?: number;
  limit?: number;
  enabled?: boolean;
  motors?: readonly Motor[];
  mask?: number;
  uno?: boolean;
  servos?: boolean;
  omitInput?: number;
  /** Default fixtures include four physical 10 kΩ resistors. */
  controls?: 'buttons' | 'jumper';
};
export function driveDocument(options: DriveOptions = {}) {
  const {
    supply = ['regulated-power-supply'],
    voltage = 7.5,
    limit = 3,
    enabled = true,
    motors: loads = ['dc-motor'],
    mask = 1,
    uno = false,
    servos = false,
  } = options;
  let doc: SchematicDocument = {
    schemaVersion: 4,
    components: [],
    connections: [],
    simulation: { running: false, maxIterations: 24 },
    viewport: { x: 0, y: 0, zoom: 1 },
  };
  function add(id: string, key: string, patch: Partial<SchematicComponent> = {}) {
    const part = addComponentToDocument(
      doc,
      key,
      { x: 200 + doc.components.length * 230, y: 300 },
      id,
    );
    doc = part.document;
    Object.assign(part.component, {
      ...patch,
      stateProperties: { ...part.component.stateProperties, ...patch.stateProperties },
    });
  }
  function wire(a: string, p: string, b: string, q: string) {
    for (const [id, pin] of [
      [a, p],
      [b, q],
    ] as const) {
      if (!doc.components.find((c) => c.id === id)?.pinIds?.includes(pin))
        throw Error(id + ' ' + pin);
    }
    doc = {
      ...doc,
      connections: [
        ...doc.connections,
        {
          id: 'wire-' + doc.connections.length,
          from: { componentId: a, terminal: p },
          to: { componentId: b, terminal: q },
          color: '#203344',
        },
      ],
    };
  }
  // Keep the existing external bias / bare GPIO circuits electrically unchanged.
  add('driver', 'l298n-motor-driver', {
    stateProperties: {
      regulatorJumperInstalled: true,
      ...(options.controls ? {} : { inputPullDowns: false }),
    },
  });
  let node = 'driver',
    terminal = 'GND';
  for (const [index, type] of supply.entries()) {
    const id = 's' + index;
    const fresh = type.startsWith('fresh-');
    const key = fresh ? 'battery-holder-aa-' + type.slice(6) : type;
    add(
      id,
      key,
      key === 'regulated-power-supply'
        ? {
            state: enabled,
            stateProperties: {
              voltageSetpointVolt: voltage,
              currentLimitAmp: limit,
              outputEnabled: enabled,
            },
          }
        : {},
    );
    if (fresh)
      doc = updateSelectionProperties(
        doc,
        { kind: 'component', id, ids: [id] },
        { aaPackPreset: 'fresh' },
      )!;
    const aa = key.startsWith('battery-holder-aa');
    wire(node, terminal, id, aa ? 'BAT-' : 'negative');
    node = id;
    terminal = aa ? 'BAT+' : 'positive';
  }
  wire(node, terminal, 'driver', '+12V');
  const program = [];
  for (const [i, motor] of loads.entries()) {
    const id = 'm' + i;
    add(id, motor);
    if (motor === 'vibration-motor') {
      add('limit' + i, 'resistor-axial', { value: 33, stateProperties: { powerRatingWatt: 0.5 } });
      wire('driver', 'OUT' + (1 + 2 * i), 'limit' + i, 'lead-1');
      wire('limit' + i, 'lead-2', id, 'positive');
    } else wire('driver', 'OUT' + (1 + 2 * i), id, 'positive');
    wire('driver', 'OUT' + (2 + 2 * i), id, 'negative');
    for (const pin of [1 + 2 * i, 2 + 2 * i]) {
      if (options.omitInput === pin) continue;
      const high = !!(mask & (1 << (pin - 1)));
      if (uno) {
        program.push(
          'pinMode(' +
            (pin + 3) +
            ',OUTPUT); digitalWrite(' +
            (pin + 3) +
            ',' +
            (high ? 'HIGH' : 'LOW') +
            ');',
        );
      } else if (options.controls === 'jumper') {
        if (high) wire('driver', '+5V', 'driver', 'IN' + pin);
      } else {
        add('button' + pin, 'button-tactile-6mm', {
          state: high,
          stateProperties: { contactState: high ? 'pressed' : 'released' },
        });
        wire('driver', '+5V', 'button' + pin, 'SW-A1');
        wire('button' + pin, 'SW-B1', 'driver', 'IN' + pin);
        if (options.controls === 'buttons') continue;
        add('r' + pin, 'resistor-axial', { value: 10000 });
        wire('button' + pin, 'SW-B1', 'r' + pin, 'lead-1');
        wire('r' + pin, 'lead-2', 'driver', 'GND');
      }
    }
  }
  if (uno || servos) {
    const code =
      (servos ? '#include <Servo.h>\nServo a; Servo b;\n' : '') +
      'void setup(){' +
      program.join('') +
      (servos ? 'a.attach(3);b.attach(9);a.write(30);b.write(150);' : '') +
      '} void loop(){delay(1000);}';
    add('uno', 'arduino-uno', { stateProperties: { arduinoSource: code } });
    wire('uno', 'power-gnd-1', 'driver', 'GND');
    if (uno)
      for (let pin = 1; pin <= loads.length * 2; pin++) {
        if (options.omitInput !== pin) wire('uno', 'd' + (pin + 3), 'driver', 'IN' + pin);
      }
    if (servos)
      for (const pin of [3, 9]) {
        const arm = 'arm' + pin;
        add(arm, 'servo-motor');
        wire('uno', 'power-5v', arm, 'vcc');
        wire('uno', 'power-gnd-1', arm, 'gnd');
        wire('uno', 'd' + pin, arm, 'signal');
      }
  }
  return doc;
}
