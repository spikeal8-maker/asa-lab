import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  analyseArduinoSourceSupport,
  arduinoSourceHasUnsupportedFeatures,
  ARDUINO_BLOCK_SUPPORT,
  ARDUINO_TEXT_COMMAND_SUPPORT,
  ARDUINO_LANGUAGE_FEATURE_SUPPORT,
} from '../domain/arduino-capabilities';
import {
  advanceClockedArduinoRuntime,
  analyseArduinoProgramSyntax,
} from '../domain/arduino-program-runtime';

const before = JSON.parse(
  readFileSync(
    'docs/product/electronics/evidence/arduino-check-863/before/structures.json',
    'utf8',
  ),
) as { cases: Record<string, { source: string }>; registries: unknown };

function withoutCopy(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutCopy);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => key !== 'message' && key !== 'summary')
        .map(([key, child]) => [key, withoutCopy(child)]),
    );
  }
  return value;
}

describe('Arduino check copy preserves the published before behavior', () => {
  it.each(Object.entries(before.cases))(
    '%s preserves execution and diagnostic ranges across capability upgrades',
    (_, baseline) => {
      const source = baseline.source;
      const actual = {
        source,
        diagnostics: analyseArduinoSourceSupport(source),
        syntax: analyseArduinoProgramSyntax(source),
        blocked: arduinoSourceHasUnsupportedFeatures(source),
        runtime: advanceClockedArduinoRuntime(source, {}, 1),
      };
      // Includes ordered diagnostics, original UTF16 ranges, admission and actual
      // numerical/runtime state and events, not merely the displayed counts.
      const original = baseline as typeof baseline & { diagnostics: { code: string }[] };
      const diagnostics = original.diagnostics
        .filter((d) => !['increment', 'bounded-control-flow'].includes(d.code))
        .map((d) => (d.code === 'averaged-pwm' ? { ...d, code: 'pwm-pins' } : d));
      expect(JSON.stringify(withoutCopy(actual))).toBe(
        JSON.stringify(withoutCopy({ ...original, diagnostics })),
      );
    },
  );

  it('checks the complete registry including GPIO, text, arrays, Serial and timers', () => {
    const { asa_scan_digits, ...originalBlocks } = ARDUINO_BLOCK_SUPPORT;
    expect(asa_scan_digits.status).toBe('supported');
    const { 'type-char': character, ...language } = ARDUINO_LANGUAGE_FEATURE_SUPPORT;
    expect(character.status).toBe('supported');
    expect(language['type-text'].status).toBe('limited');
    const baseline = before.registries as {
      commands: Record<string, { status: string }>;
      language: Record<string, { status: string }>;
    };
    expect(baseline.language['type-text']?.status).toBe('unsupported');
    expect(baseline.language).not.toHaveProperty('type-char');
    expect(
      withoutCopy({
        blocks: originalBlocks,
        commands: ARDUINO_TEXT_COMMAND_SUPPORT,
        language,
      }),
    ).toStrictEqual(
      withoutCopy({
        ...baseline,
        commands: {
          ...baseline.commands,
          setup: { status: 'supported' },
          loop: { status: 'supported' },
          'Serial.end': { status: 'supported' },
          'Serial.peek': { status: 'supported' },
          'Serial.write': { status: 'limited' },
          'Serial.setTimeout': { status: 'supported' },
          'Serial.readString': { status: 'limited' },
          'Serial.readStringUntil': { status: 'limited' },
          'Serial.parseInt': { status: 'limited' },
          'Serial.parseFloat': { status: 'limited' },
          digitalPinToInterrupt: { status: 'supported' },
          attachInterrupt: { status: 'limited' },
          detachInterrupt: { status: 'supported' },
          interrupts: { status: 'supported' },
          noInterrupts: { status: 'supported' },
          'TimerOne.h': { status: 'limited' },
          'Timer1.initialize': { status: 'limited' },
          'Timer1.attachInterrupt': { status: 'limited' },
          'Timer1.detachInterrupt': { status: 'limited' },
          'Timer1.start': { status: 'limited' },
          'Timer1.stop': { status: 'limited' },
          RISING: { status: 'supported' },
          FALLING: { status: 'supported' },
          CHANGE: { status: 'supported' },
        },
        language: {
          ...baseline.language,
          'type-text': { status: 'limited' },
          'type-float': { status: 'supported' },
          assignment: { status: 'supported' },
          array: { status: 'limited' },
          volatile: { status: 'supported' },
          for: { status: 'supported' },
          while: { status: 'supported' },
          'do-while': { status: 'supported' },
        },
      }),
    );
  });
});
