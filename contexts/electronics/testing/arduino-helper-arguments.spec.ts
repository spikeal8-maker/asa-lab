import { describe, expect, it } from 'vitest';
import { analyseArduinoSourceSupport } from '../domain/arduino-capabilities.js';
import { analyseArduinoProgramSyntax } from '../domain/arduino-program-runtime.js';

describe('Arduino sketches while editing a helper call', () => {
  const declaration = 'void drive(int level) { digitalWrite(13,level); }';
  it.each([
    ['setup', '1,'],
    ['loop', ',1'],
    ['loop', '1,,2'],
    ['loop', 'min(1,2),   '],
    ['helper', '1, /* still typing */'],
  ])('reports an incomplete argument in %s(%s) at the call site', (fn, args) => {
    const body = 'drive(' + args + ')';
    const source = [
      declaration,
      'void ' + fn + '(){',
      '  if (true) {',
      '    ' + body + ';',
      '  }',
      '}',
      fn === 'helper' ? 'void loop(){helper();}' : '',
    ].join('\n');
    const start = source.indexOf(body);
    const diagnostic = analyseArduinoProgramSyntax(source)[0];
    expect(diagnostic).toMatchObject({
      code: 'compile_error',
      line: 4,
      column: 5,
      start,
      message: expect.stringMatching(/аргумент.*drive/i),
    });
    expect(source.slice(start, start + diagnostic!.length)).toBe(body);
    expect(analyseArduinoSourceSupport(source).filter((d) => d.status === 'unsupported')).toEqual([
      expect.objectContaining({ code: 'syntax-error', start, message: diagnostic!.message }),
    ]);
    expect(analyseArduinoProgramSyntax(source.replace(body, 'drive(1)'))).toEqual([]);
  });

  it('distinguishes a valid empty list and nested expressions from empty arguments', () => {
    const source =
      declaration + '\nvoid pauseNow(){delay(1);}\nvoid loop(){pauseNow(); drive(min(1,2));}';
    expect(analyseArduinoProgramSyntax(source)).toEqual([]);
    expect(analyseArduinoSourceSupport(source).some((d) => d.status === 'unsupported')).toBe(false);
  });

  it('still identifies a truly unknown function and malformed parentheses', () => {
    for (const source of [
      'void loop(){missing(1);}',
      declaration + '\nvoid loop(){drive((1);}',
      declaration + '\nvoid loop(){drive("open);}',
    ])
      expect(analyseArduinoSourceSupport(source).some((d) => d.status === 'unsupported')).toBe(
        true,
      );
  });
});
