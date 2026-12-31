import { describe, expect, it } from 'vitest';
import { parseElectronicsDocument } from '@asa-lab/electronics';
import {
  advanceElectronicsToHorizon,
  projectElectronicsArduinoSerial,
} from '@asa-lab/electronics/engine';
import {
  ARDUINO_COMPLETIONS,
  arduinoCompletionsAt,
  insertArduinoCompletion,
  tokenizeArduinoSource,
} from '../arduino-source-language';

function complete(marked: string, key: 'Enter' | 'Tab') {
  const cursor = marked.indexOf('|');
  const source = marked.replace('|', '');
  const match = arduinoCompletionsAt(source, cursor);
  if (!match) throw new Error(marked);
  return insertArduinoCompletion(source, match.from, cursor, match.items[0]!, key);
}

describe('Arduino source language support', () => {
  it('highlights Arduino C++ syntax without treating comments inside strings as comments', () => {
    const lines = tokenizeArduinoSource(
      '#include <Arduino.h>\nvoid setup() {\n  Serial.println("https://asa-lab.ru"); // ready\n}',
    );
    expect(lines[0]).toEqual([{ kind: 'preprocessor', text: '#include <Arduino.h>' }]);
    expect(lines[1]).toEqual(
      expect.arrayContaining([
        { kind: 'type', text: 'void' },
        { kind: 'builtin', text: 'setup' },
      ]),
    );
    expect(lines[2]).toEqual(
      expect.arrayContaining([
        { kind: 'builtin', text: 'Serial' },
        { kind: 'builtin', text: 'println' },
        { kind: 'string', text: '"https://asa-lab.ru"' },
        { kind: 'comment', text: '// ready' },
      ]),
    );
  });

  it('offers Arduino API completions for plain and Serial prefixes', () => {
    expect(arduinoCompletionsAt('  digitalWri', 12)?.items[0]?.label).toBe('digitalWrite');
    expect(arduinoCompletionsAt('Serial.pr', 9)?.items.map((item) => item.label)).toEqual([
      'Serial.print',
      'Serial.println',
    ]);
    expect(arduinoCompletionsAt('x', 1)).toBeNull();
  });

  it('replaces the whole Servo API prefix and exposes the implemented distance adapter', () => {
    const source = '  servo.wr';
    const completion = arduinoCompletionsAt(source, source.length);
    expect(completion?.from).toBe(2);
    expect(completion?.items[0]?.label).toBe('Servo.write');
    const result = insertArduinoCompletion(
      source,
      completion!.from,
      source.length,
      completion!.items[0]!,
      'Tab',
    );
    expect(result.source).toBe('  servo.write(90);');
    expect(arduinoCompletionsAt('servo.re', 8)?.items.map((item) => item.label)).toEqual([
      'Servo.read',
    ]);
    expect(arduinoCompletionsAt('other.re', 8)).toBeNull();
    expect(arduinoCompletionsAt('readUltra', 9)?.items[0]?.label).toBe('readUltrasonicCm');
  });

  it('completes a statement and moves Enter to a correctly indented new line', () => {
    const source = 'void loop() {\n  dela\n}\n';
    const cursor = source.indexOf('dela') + 4;
    const delay = ARDUINO_COMPLETIONS.find((item) => item.label === 'delay');
    expect(delay).toBeDefined();

    const insertion = insertArduinoCompletion(source, cursor - 4, cursor, delay!, 'Enter');
    expect(insertion.source).toBe('void loop() {\n  delay(1000);\n  \n}\n');
    expect(insertion.source.slice(0, insertion.cursor)).toBe('void loop() {\n  delay(1000);\n  ');
  });

  it.each([
    ['int x = analogR|;', 'int x = analogRead(A0)|;'],
    ['if (digitalR| == LOW)', 'if (digitalRead(2)| == LOW)'],
    ['int x = analogR|(A3);', 'int x = analogRead|(A3);'],
    ['unsigned long t = mill|', 'unsigned long t = millis()|'],
    ['return micro|;', 'return micros()|;'],
    ['int delta = 2 + servo.re|;', 'int delta = 2 + servo.read()|;'],
    ['Serial.println(Serial.re|);', 'Serial.println(Serial.read()|);'],
    ['if (Serial.pe| >= 0)', 'if (Serial.peek()| >= 0)'],
    ['int bytes = Serial.wr|;', 'int bytes = Serial.write(65)|;'],
    ['long count = Serial.parseI|;', 'long count = Serial.parseInt()|;'],
    ['float value = Serial.parseF|;', 'float value = Serial.parseFloat()|;'],
    ['String line = Serial.readS|;', 'String line = Serial.readString()|;'],
    ['String line = Serial.readStringU|;', "String line = Serial.readStringUntil('\\n')|;"],
    ['int irq = digitalP|;', 'int irq = digitalPinToInterrupt(2)|;'],
    ['int cm = readUltra|;', 'int cm = readUltrasonicCm(7, 8)|;'],
    ['long width = pul|;', 'long width = pulseIn(7, HIGH)|;'],
    ['int pwm = map|;', 'int pwm = map(value, 0, 1023, 0, 255)|;'],
    ['int n = flag ? 1 : ab|;', 'int n = flag ? 1 : abs(value)|;'],
    ['int n = flag ? min| : 0;', 'int n = flag ? min(left, right)| : 0;'],
    ['int n = val[max|];', 'int n = val[max(left, right)|];'],
    ['int n[] = { ran| };', 'int n[] = { random(0, 100)| };'],
    ['analogWrite(9, cons|);', 'analogWrite(9, constrain(value, 0, 255)|);'],
    ['int x = // sensor\n  analogR|;', 'int x = // sensor\n  analogRead(A0)|;'],
    ['int x = /* A0 */ analogR|;', 'int x = /* A0 */ analogRead(A0)|;'],
  ])('inserts a call without a declaration or line break in %s', (marked, expected) => {
    for (const key of ['Enter', 'Tab'] as const) {
      expect(complete(marked, key)).toEqual({
        source: expected.replace('|', ''),
        cursor: expected.indexOf('|'),
      });
    }
  });

  it('previews the expression but keeps the full template at a statement boundary', () => {
    const source = 'int x = analogR';
    const item = arduinoCompletionsAt(source, source.length)!.items[0]!;
    expect(item.example).toBe('analogRead(A0)');
    const raw = ARDUINO_COMPLETIONS.find((entry) => entry.label === item.label)!;
    expect(insertArduinoCompletion(source, 8, source.length, raw, 'Enter').source).toBe(
      'int x = analogRead(A0)',
    );
    expect(complete('  analogR|', 'Enter').source).toBe('  int value = analogRead(A0);\n  ');
    expect(complete('void loop() { Serial.re|', 'Tab').source).toBe(
      'void loop() { int incoming = Serial.read();',
    );
  });

  it.each(['Enter', 'Tab'] as const)('runs an Uno sketch completed via %s', (key) => {
    let source = `void setup() { Serial.begin(9600); pinMode(2, INPUT); }
void loop() {
  delay(1);
  int sample = analogR|;
  unsigned long stamp = mill|;
  if (digitalR| == LOW && Serial.av| > 0) {
    Serial.println(sample);
    Serial.println(stamp);
    Serial.println(Serial.re|);
  }
  delay(10);
}`;
    for (let index = 0; index < 5; index++) source = complete(source, key).source;
    const parsed = parseElectronicsDocument({
      schemaVersion: 4,
      components: [
        {
          id: 'uno',
          kind: 'visual',
          componentTypeId: 'arduino-uno',
          value: 5,
          position: { x: 0, y: 0 },
          pinIds: ['d2', 'd13', 'a0', 'power-5v', 'power-3v3', 'power-gnd-1'],
          stateProperties: { arduinoSource: source },
        },
        {
          id: 'pot',
          kind: 'potentiometer',
          value: 10000,
          wiperPosition: 0.75,
          position: { x: 200, y: 0 },
        },
        { id: 'pull', kind: 'resistor', value: 10000, position: { x: 300, y: 0 } },
      ],
      connections: [
        ['a0', 'pot', 'wiper'],
        ['power-5v', 'pot', 'b'],
        ['power-gnd-1', 'pot', 'a'],
        ['d2', 'pull', 'a'],
        ['power-gnd-1', 'pull', 'b'],
      ].map(([from, componentId, to], index) => ({
        id: 'wire' + index,
        from: { componentId: 'uno', terminal: from },
        to: { componentId, terminal: to },
      })),
    });
    if (!parsed.ok) throw new Error(parsed.message);
    const result = advanceElectronicsToHorizon(parsed.document, {
      requestedHorizonMicroseconds: 2400,
      inputEvents: [{ atMicroseconds: 50, targetId: 'uno', operation: 'serialRx', payload: 'A' }],
    });
    expect(result.diagnostics, source).toEqual([]);
    expect(result.executionStatus).toBe('ready');
    const serial = projectElectronicsArduinoSerial(result.state)[0]!;
    expect(serial.tx.map((entry) => entry.text)).toEqual(['767\n', '1\n', '65\n']);
    expect(serial.rxPendingBytes).toBe(0);
  });

  it('accepts with Tab in place and keeps constants inside unfinished calls', () => {
    const delay = ARDUINO_COMPLETIONS.find((item) => item.label === 'delay');
    const high = ARDUINO_COMPLETIONS.find((item) => item.label === 'HIGH');
    expect(delay).toBeDefined();
    expect(high).toBeDefined();

    expect(insertArduinoCompletion('dela', 0, 4, delay!, 'Tab')).toEqual({
      source: 'delay(1000);',
      cursor: 12,
    });
    expect(insertArduinoCompletion('digitalWrite(13, HI);', 17, 19, high!, 'Enter')).toEqual({
      source: 'digitalWrite(13, HIGH);',
      cursor: 21,
    });
  });
});
