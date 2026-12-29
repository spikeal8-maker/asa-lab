import { describe, expect, it } from 'vitest';
import {
  ARDUINO_LANGUAGE_FEATURE_SUPPORT,
  ARDUINO_TEXT_COMMAND_SUPPORT,
  type ArduinoTextCommand,
  analyseArduinoSourceSupport,
  parseElectronicsDocument,
} from '@asa-lab/electronics';
import { arduinoCompletionsAt } from '../arduino-source-language';
import { advanceElectronicsToHorizon } from '@asa-lab/electronics/engine';
import {
  ARDUINO_COMMAND_REFERENCE,
  ARDUINO_LANGUAGE_REFERENCE,
  ARDUINO_REFERENCE_ENTRIES,
  arduinoSnippetDropTarget,
  arduinoSupportStatusLabel,
  filterArduinoCommandReference,
  insertArduinoSnippet,
} from '../arduino-command-reference';

function example(command: string) {
  const match = ARDUINO_REFERENCE_ENTRIES.find((entry) => entry.command === command);
  if (!match) throw new Error('Missing Arduino example ' + command);
  return match.example;
}

const edgeModes = ['attachInterrupt', 'RISING', 'FALLING', 'CHANGE'];

function exampleSketch(command: string) {
  const snippet = example(command);
  const idle = 'void loop(){delay(10);}';
  if (command === 'setup') return snippet + '\n' + idle;
  if (command === 'loop') return 'void setup(){pinMode(13,OUTPUT);}\n' + snippet;

  const headers: string[] = [];
  const setup = command === 'array' ? [] : ['pinMode(13,OUTPUT);', 'digitalWrite(13,HIGH);'];
  if (['Serial.read', 'Serial.peek', 'Serial.available'].includes(command)) {
    // Preload the receive queue before the non-blocking call.
    setup.push(example('Serial.begin'), 'delayMicroseconds(100);');
  }
  if (command.startsWith('Servo.')) {
    headers.push(example('Servo.h'));
    if (command !== 'Servo.attach') setup.push(example('Servo.attach'));
  }
  if (command.startsWith('Timer1.')) {
    headers.push(example('TimerOne.h'));
    if (['Timer1.start', 'Timer1.stop', 'Timer1.detachInterrupt'].includes(command))
      setup.push(example('Timer1.attachInterrupt'));
    if (command === 'Timer1.start') setup.push(example('Timer1.stop'));
  }
  if (edgeModes.includes(command) || command === 'detachInterrupt') {
    headers.push(example('volatile'));
    if (command === 'detachInterrupt') setup.push(example('attachInterrupt'));
  }
  if (['volatile', 'Servo.h', 'TimerOne.h'].includes(command)) headers.push(snippet);
  else setup.push(snippet);
  return [...headers, 'void setup() {', ...setup, '}', idle].join('\n');
}

function exampleCircuit(source: string, led: boolean) {
  const wires = [
    ['uno', 'd2', 'key', 'a'],
    ['key', 'b', 'uno', 'power-gnd-1'],
    ['uno', 'power-5v', 'pot', 'b'],
    ['pot', 'a', 'uno', 'power-gnd-1'],
    ['pot', 'wiper', 'uno', 'a0'],
    ['uno', 'd13', 'load', 'a'],
    ...(led
      ? [
          ['load', 'b', 'led', 'anode'],
          ['led', 'cathode', 'uno', 'power-gnd-1'],
        ]
      : [['load', 'b', 'uno', 'power-gnd-1']]),
  ];
  const parsed = parseElectronicsDocument({
    schemaVersion: 4,
    components: [
      {
        id: 'uno',
        kind: 'visual',
        componentTypeId: 'arduino-uno',
        value: 5,
        position: { x: 0, y: 0 },
        pinIds: ['d2', 'd7', 'd8', 'd9', 'd13', 'a0', 'power-5v', 'power-3v3', 'power-gnd-1'],
        stateProperties: { arduinoSource: source },
      },
      { id: 'key', kind: 'button', value: 1, state: false, position: { x: 100, y: 0 } },
      {
        id: 'pot',
        kind: 'potentiometer',
        value: 10000,
        wiperPosition: led ? 0.75 : 0.25,
        position: { x: 200, y: 0 },
      },
      { id: 'load', kind: 'resistor', value: led ? 330 : 1000, position: { x: 300, y: 0 } },
      ...(led
        ? [
            {
              id: 'led',
              kind: 'led',
              componentTypeId: 'led-5mm',
              pinIds: ['anode', 'cathode'],
              value: 2,
              position: { x: 400, y: 0 },
            },
          ]
        : []),
    ],
    connections: wires.map(([partA, pinA, partB, pinB], index) => ({
      id: 'wire' + index,
      from: { componentId: partA, terminal: pinA },
      to: { componentId: partB, terminal: pinB },
    })),
  });
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.document;
}

const serialExamples: Record<string, { input?: string; output: string; remaining?: string }> = {
  char: { output: 'A\n' },
  String: { output: 'Pin 13\n' },
  'Serial.print': { output: 'FF' },
  'Serial.println': { output: '3.125\n' },
  'Serial.write': { output: 'A' },
  'Serial.available': { input: 'AB', output: '2\n', remaining: 'AB' },
  'Serial.read': { input: 'AB', output: '65\n', remaining: 'B' },
  'Serial.peek': { input: 'AB', output: '65\n', remaining: 'AB' },
  'Serial.readString': { input: 'Привет', output: 'Привет\n' },
  'Serial.readStringUntil': { input: 'line\nnext', output: 'line\n', remaining: 'next' },
  'Serial.parseInt': { input: 'n=-42;', output: '-42\n', remaining: ';' },
  'Serial.parseFloat': { input: 'x=2.75;', output: '2.75\n', remaining: ';' },
};

describe('Arduino command reference', () => {
  it('documents every command from the executable support registry', () => {
    expect(ARDUINO_COMMAND_REFERENCE.map((entry) => entry.command).sort()).toEqual(
      Object.keys(ARDUINO_TEXT_COMMAND_SUPPORT).sort(),
    );
    for (const entry of ARDUINO_COMMAND_REFERENCE) {
      expect(entry.signature.length).toBeGreaterThan(0);
      expect(entry.summary.length).toBeGreaterThan(0);
      expect(entry.limits.length).toBeGreaterThan(0);
      expect(entry.example.length).toBeGreaterThan(0);
      expect(entry.status).toBe(
        ARDUINO_TEXT_COMMAND_SUPPORT[entry.command as ArduinoTextCommand].status,
      );
    }
  });

  it('documents the same primitive C++ subset as the runtime contract', () => {
    expect(
      ARDUINO_LANGUAGE_REFERENCE.map((entry) => entry.id.replace('language:', '')).sort(),
    ).toEqual(Object.keys(ARDUINO_LANGUAGE_FEATURE_SUPPORT).sort());
    for (const expected of [
      ['if', 'supported'],
      ['comparison', 'supported'],
      ['logical-and', 'supported'],
      ['type-int', 'supported'],
      ['for', 'supported'],
      ['while', 'supported'],
      ['do-while', 'supported'],
      ['assignment', 'supported'],
      ['type-float', 'supported'],
      ['type-char', 'supported'],
      ['array', 'limited'],
      ['volatile', 'supported'],
      ['type-text', 'limited'],
      ['switch', 'limited'],
    ]) {
      expect(
        ARDUINO_LANGUAGE_REFERENCE.find((entry) => entry.id === `language:${expected[0]}`)?.status,
      ).toBe(expected[1]);
    }
  });

  it('filters by category and Russian or source-language text', () => {
    expect(filterArduinoCommandReference('последовательный', 'all').length).toBeGreaterThan(0);
    expect(
      filterArduinoCommandReference('больше и меньше', 'logic').map((entry) => entry.command),
    ).toEqual(['comparison']);
    expect(
      filterArduinoCommandReference('Serial.println', 'serial').map((entry) => entry.command),
    ).toEqual(['Serial.println']);
    expect(
      filterArduinoCommandReference('', 'constant').every((entry) => entry.category === 'constant'),
    ).toBe(true);
  });

  it('uses plain-language status labels', () => {
    expect(arduinoSupportStatusLabel('supported')).toBe('Работает');
    expect(arduinoSupportStatusLabel('limited')).toBe('Работает с ограничениями');
    expect(arduinoSupportStatusLabel('unsupported')).toBe('Не исполняется');
  });

  it('finds the five existing Servo entries by library aliases without duplicates', () => {
    for (const query of ['Servo', 'библиотеки', 'libraries', 'сервопривод']) {
      const entries = filterArduinoCommandReference(query, 'all');
      expect(entries.map((entry) => entry.command)).toEqual([
        'Servo.h',
        'Servo.attach',
        'Servo.write',
        'Servo.read',
        'Servo.detach',
      ]);
    }
  });

  it.each(['char', 'String'])(
    'offers %s as a distinct bounded type in the reference and completions',
    (label) => {
      const entry = filterArduinoCommandReference(label, 'types').find(
        (item) => item.command === label,
      );
      const status = label === 'char' ? 'supported' : 'limited';
      expect(entry?.status).toBe(status);
      expect(entry?.summary).toContain(label === 'char' ? '−128' : '1024');
      expect(arduinoCompletionsAt(label.slice(0, 3), 3)?.items).toContainEqual(
        expect.objectContaining({ label, support: status, insertText: label }),
      );
    },
  );

  it('finds the timer adapter and all five operations together', () => {
    const commands = filterArduinoCommandReference('TimerOne', 'time').map(
      (entry) => entry.command,
    );
    expect(commands.sort()).toEqual(
      [
        'TimerOne.h',
        'Timer1.initialize',
        'Timer1.attachInterrupt',
        'Timer1.detachInterrupt',
        'Timer1.stop',
        'Timer1.start',
      ].sort(),
    );
  });

  it.each(ARDUINO_REFERENCE_ENTRIES)(
    'executes $id with a 1 kΩ load and with a 330 Ω resistor plus LED',
    ({ command, status }) => {
      const source = exampleSketch(command);
      expect(status).not.toBe('unsupported');
      expect(
        analyseArduinoSourceSupport(source).filter((d) => d.status === 'unsupported'),
        source,
      ).toEqual([]);

      const serial = serialExamples[command];
      const inputEvents = serial?.input
        ? [{ atMicroseconds: 50, targetId: 'uno', operation: 'serialRx', payload: serial.input }]
        : edgeModes.includes(command) || command === 'detachInterrupt'
          ? [
              { atMicroseconds: 100, targetId: 'key', operation: 'state', payload: true },
              { atMicroseconds: 300, targetId: 'key', operation: 'state', payload: false },
            ]
          : [];
      for (const led of [false, true]) {
        const result = advanceElectronicsToHorizon(exampleCircuit(source, led), {
          requestedHorizonMicroseconds: command === 'Serial.readString' ? 101000 : 2400,
          inputEvents,
        });
        expect(result.diagnostics, source).toEqual([]);
        expect(result.executionStatus, source).toBe('ready');
        const runtime = JSON.parse(result.state.continuation!.serializedState).boards[0].runtime;
        if (command === 'Servo.attach' || command === 'Servo.write')
          expect(runtime.servo?.objects.servo).toMatchObject({
            attached: true,
            pin: 'd9',
            commandedAngle: 90,
          });
        if (command === 'Servo.detach') expect(runtime.servo?.objects.servo.attached).toBe(false);
        if (serial) {
          expect(runtime.serial?.tx.map((event: { text: string }) => event.text).join('')).toBe(
            serial.output,
          );
          expect(runtime.serial?.wait).toBeUndefined();
          if (serial.remaining) {
            const bytes = runtime.serial.rx.map((entry: { byte: number }) => entry.byte);
            expect(String.fromCharCode(...bytes)).toBe(serial.remaining);
          }
        }
        if (command === 'Serial.end') expect(runtime.serial.begun).toBe(false);
        if (command === 'Serial.setTimeout') expect(runtime.serial.timeoutMs).toBe(100);
        if (edgeModes.includes(command))
          expect(runtime.variables.edges).toBe(command === 'CHANGE' ? 2 : 1);
        if (command === 'detachInterrupt') expect(runtime.variables.edges).toBe(0);
        if (command.startsWith('Timer1.')) {
          const active = command === 'Timer1.start' || command === 'Timer1.attachInterrupt';
          expect(runtime.variables.ticks).toBe(active ? 2 : 0);
        }
        if (command === 'analogRead') {
          expect(runtime.serial.tx[0].text).toBe(led ? '767\n' : '256\n');
        }
        if (command === 'array') {
          expect(runtime.outputVoltages.d13).toBe(5);
          const components = result.observation?.components;
          expect(components?.find((item) => item.componentId === 'load')?.current).toBeGreaterThan(
            0,
          );
          if (led)
            expect(
              components?.find((item) => item.componentId === 'led')?.brightness,
            ).toBeGreaterThan(0);
        }
      }
    },
  );

  it('inserts a dragged example at the selected code position', () => {
    expect(insertArduinoSnippet('void loop() {\n}\n', 'digitalWrite(13, HIGH);', 14)).toEqual({
      source: 'void loop() {\ndigitalWrite(13, HIGH);\n}\n',
      cursor: 38,
    });
    expect(insertArduinoSnippet('void setup() {}', 'void loop() {}', 15).source).toBe(
      'void setup() {}\nvoid loop() {}',
    );
  });

  it('targets a precise line boundary while dragging', () => {
    const source = 'void setup() {\n}\n\nvoid loop() {\n}\n';
    expect(arduinoSnippetDropTarget(source, 10, 0, 20)).toMatchObject({
      lineIndex: 0,
      position: 0,
      top: 10,
    });
    expect(arduinoSnippetDropTarget(source, 68, 0, 20)).toMatchObject({
      lineIndex: 2,
      position: 17,
      top: 68,
    });
    expect(arduinoSnippetDropTarget(source, 10, 58, 20)).toMatchObject({
      lineIndex: 2,
      position: 17,
      top: 10,
    });
  });
});
