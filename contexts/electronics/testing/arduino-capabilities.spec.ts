import { describe, expect, it } from 'vitest';
import {
  ARDUINO_BLOCK_SUPPORT,
  ARDUINO_LANGUAGE_FEATURE_SUPPORT,
  ARDUINO_TEXT_COMMAND_SUPPORT,
  analyseArduinoSourceSupport,
  arduinoBlockSupport,
  arduinoSourceHasUnsupportedFeatures,
} from '../domain/arduino-capabilities';

describe('Arduino capability contract', () => {
  it('isolates diagnostics between repeated solves and rechecks edited source', () => {
    const source = 'void setup(){} void loop(){ analogWrite(3, 128); }';
    const first = analyseArduinoSourceSupport(source);
    expect(first[0]?.code).toBe('averaged-pwm');
    const next = analyseArduinoSourceSupport(source);
    expect(next).toEqual(first);
    expect(next).not.toBe(first);
    expect(next[0]).not.toBe(first[0]);
    expect(arduinoSourceHasUnsupportedFeatures(source.replace('analogWrite', 'unavailable'))).toBe(
      true,
    );
    expect(analyseArduinoSourceSupport(source.replace('analogWrite(3, 128)', 'delay(1)'))).toEqual(
      [],
    );
    expect(analyseArduinoSourceSupport(source)).toEqual(first);
  });

  it('publishes the bounded Arduino C++ language subset', () => {
    expect(ARDUINO_LANGUAGE_FEATURE_SUPPORT.if.status).toBe('supported');
    expect(ARDUINO_LANGUAGE_FEATURE_SUPPORT.comparison.status).toBe('supported');
    expect(ARDUINO_LANGUAGE_FEATURE_SUPPORT['logical-or'].status).toBe('supported');
    expect(ARDUINO_LANGUAGE_FEATURE_SUPPORT.for.status).toBe('limited');
    expect(ARDUINO_LANGUAGE_FEATURE_SUPPORT['type-int'].status).toBe('supported');
    expect(ARDUINO_LANGUAGE_FEATURE_SUPPORT['type-text'].status).toBe('unsupported');
    expect(ARDUINO_LANGUAGE_FEATURE_SUPPORT.switch.status).toBe('limited');
  });

  it('classifies representative blocks from the one shared registry', () => {
    expect(arduinoBlockSupport('asa_digital_write').status).toBe('supported');
    expect(arduinoBlockSupport('asa_wait').status).toBe('supported');
    expect(arduinoBlockSupport('asa_analog_write').status).toBe('limited');
    expect(arduinoBlockSupport('asa_serial_print').status).toBe('limited');
    expect(arduinoBlockSupport('asa_serial_available').status).toBe('limited');
    expect(arduinoBlockSupport('asa_serial_read').status).toBe('limited');
    expect(Object.keys(ARDUINO_BLOCK_SUPPORT).length).toBeGreaterThan(50);
    expect(ARDUINO_TEXT_COMMAND_SUPPORT['Serial.println'].status).toBe('limited');
  });

  it('publishes bounded Serial TX and RX members without generic member support', () => {
    expect(ARDUINO_TEXT_COMMAND_SUPPORT['Serial.begin'].status).toBe('limited');
    expect(ARDUINO_TEXT_COMMAND_SUPPORT['Serial.print'].status).toBe('limited');
    expect(ARDUINO_TEXT_COMMAND_SUPPORT['Serial.println'].status).toBe('limited');
    expect(ARDUINO_TEXT_COMMAND_SUPPORT['Serial.available'].status).toBe('limited');
    expect(ARDUINO_TEXT_COMMAND_SUPPORT['Serial.read'].status).toBe('limited');

    const tx = analyseArduinoSourceSupport(`
      void setup() {
        Serial.begin(9600);
        Serial.print(12);
        Serial.println("hello");
        Serial.println();
      }
      void loop() { delay(100); }
    `);
    expect(tx.some((entry) => entry.status === 'unsupported')).toBe(false);
    expect(tx).toContainEqual(
      expect.objectContaining({ code: 'bounded-timing', status: 'limited', line: 3 }),
    );

    const rx = analyseArduinoSourceSupport(
      'void loop(){if(Serial.available()){int value=Serial.read();}}',
    );
    expect(rx.some((entry) => entry.status === 'unsupported')).toBe(false);
    expect(rx).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'bounded-timing', status: 'limited' }),
      ]),
    );
    expect(analyseArduinoSourceSupport('void loop(){servo.write(90);}')).toContainEqual(
      expect.objectContaining({ code: 'member-call', status: 'unsupported' }),
    );
  });

  it('treats the implemented delay timeline as supported', () => {
    expect(ARDUINO_TEXT_COMMAND_SUPPORT.delay.status).toBe('supported');
    expect(ARDUINO_TEXT_COMMAND_SUPPORT.delayMicroseconds.status).toBe('supported');
    expect(
      analyseArduinoSourceSupport(`
        void loop() {
          digitalWrite(13, HIGH);
          delay(1000);
          digitalWrite(13, LOW);
          delayMicroseconds(500);
        }
      `),
    ).toEqual([]);
  });

  it('publishes micros as a limited canonical runtime clock without unsupported-call', () => {
    expect(ARDUINO_TEXT_COMMAND_SUPPORT.micros.status).toBe('limited');
    const diagnostics = analyseArduinoSourceSupport(`
      void loop() {
        unsigned long t = micros();
      }
    `);

    expect(diagnostics.some((entry) => entry.code === 'unsupported-call')).toBe(false);
    expect(diagnostics).toContainEqual(
      expect.objectContaining({ code: 'runtime-clock', status: 'limited' }),
    );
  });

  it('publishes pulseIn as a limited blocking primitive without claiming HC-SR04 support', () => {
    expect(ARDUINO_TEXT_COMMAND_SUPPORT.pulseIn.status).toBe('limited');
    expect(arduinoBlockSupport('asa_pulse_in').status).toBe('limited');
    expect(arduinoBlockSupport('asa_ultrasonic').status).toBe('limited');
    expect(ARDUINO_TEXT_COMMAND_SUPPORT.readUltrasonicCm.status).toBe('limited');
    const diagnostics = analyseArduinoSourceSupport(`
      void loop() {
        unsigned long duration = pulseIn(2, HIGH, 1000);
      }
    `);

    expect(diagnostics.some((entry) => entry.code === 'unsupported-call')).toBe(false);
    expect(diagnostics).toContainEqual(
      expect.objectContaining({ code: 'bounded-timing', status: 'limited' }),
    );
  });

  it('accepts the supported digital and analog input slice', () => {
    const diagnostics = analyseArduinoSourceSupport(`
      void setup() { pinMode(13, OUTPUT); }
      void loop() {
        if (digitalRead(2) == HIGH) {
          analogWrite(9, map(analogRead(A0), 0, 1023, 0, 255));
        }
      }
    `);

    expect(diagnostics.some((entry) => entry.status === 'unsupported')).toBe(false);
    expect(diagnostics).toContainEqual(
      expect.objectContaining({ code: 'averaged-pwm', status: 'limited' }),
    );
  });

  it('supports exact Servo.h adapter while keeping unknown libraries and members fail-closed', () => {
    const supported = analyseArduinoSourceSupport(`#include <Servo.h>
Servo servo_9;
void loop() {
  servo_9.write(90);
  mysteryCommand(2);
}`);
    expect(supported).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'bounded-timing', status: 'limited', line: 1 }),
        expect.objectContaining({ code: 'bounded-timing', status: 'limited', line: 4 }),
        expect.objectContaining({ code: 'unknown-call', status: 'unsupported', line: 5 }),
      ]),
    );
    expect(supported.some((entry) => entry.code === 'preprocessor')).toBe(false);
    expect(supported.some((entry) => entry.code === 'member-call')).toBe(false);
    expect(arduinoSourceHasUnsupportedFeatures('#include <Servo.h>')).toBe(false);

    const unsupported = analyseArduinoSourceSupport(`#include <Unknown.h>
void loop(){foo.write(90);}`);
    expect(unsupported).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'preprocessor', status: 'unsupported', line: 1 }),
        expect.objectContaining({ code: 'member-call', status: 'unsupported', line: 2 }),
      ]),
    );
  });

  it('does not mistake comments and string contents for commands', () => {
    const diagnostics = analyseArduinoSourceSupport(`
      // Serial.println("ignored");
      void loop() {
        /* mysteryCommand(); */
        digitalWrite(13, HIGH);
      }
    `);

    expect(diagnostics).toEqual([]);
  });

  it('shows supported-subset syntax errors as blocking code diagnostics', () => {
    const diagnostics = analyseArduinoSourceSupport(`
      void setup() { pinMode(13, OUTPUT); }
      void loop() {
        digitalWrite(13, HIGH)
      }
    `);

    expect(diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'syntax-error',
        status: 'unsupported',
        line: 4,
        message: expect.stringContaining('точкой с запятой'),
      }),
    );
  });

  it('fails closed for unsupported control syntax', () => {
    const diagnostics = analyseArduinoSourceSupport('void loop() { goto missing; }');

    expect(diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'unsupported-syntax', status: 'unsupported' }),
      ]),
    );
  });

  it('fails closed for unsupported text types', () => {
    const diagnostics = analyseArduinoSourceSupport(`
      String message = "ready";
      char marker = 'A';
      void loop() {
        if (digitalRead(2)) { digitalWrite(13, HIGH); }
        else if (digitalRead(3)) { digitalWrite(13, LOW); }
      }
    `);

    expect(diagnostics.filter((entry) => entry.code === 'unsupported-syntax')).toHaveLength(2);
    expect(diagnostics.every((entry) => entry.status === 'unsupported')).toBe(true);
  });
});
