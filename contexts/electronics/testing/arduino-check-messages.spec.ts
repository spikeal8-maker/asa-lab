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
  it.each(Object.entries(before.cases))('%s retains every non-message field', (_, baseline) => {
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
    expect(JSON.stringify(withoutCopy(actual))).toBe(JSON.stringify(withoutCopy(baseline)));
  });

  it('preserves the registry except for the verified GPIO scan and text types', () => {
    const { asa_scan_digits, ...originalBlocks } = ARDUINO_BLOCK_SUPPORT;
    expect(asa_scan_digits.status).toBe('supported');
    const { 'type-char': character, ...language } = ARDUINO_LANGUAGE_FEATURE_SUPPORT;
    expect(character.status).toBe('limited');
    expect(language['type-text'].status).toBe('limited');
    const baseline = before.registries as { language: Record<string, { status: string }> };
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
        language: { ...baseline.language, 'type-text': { status: 'limited' } },
      }),
    );
  });
});
