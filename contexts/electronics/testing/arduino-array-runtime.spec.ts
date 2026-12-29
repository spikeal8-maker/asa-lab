import { describe, expect, it } from 'vitest';
import {
  advanceArduinoRuntime,
  advanceClockedArduinoRuntime,
  analyseArduinoProgramSyntax,
  arduinoRuntimeStateMatchesProgram,
} from '../domain/arduino-program-runtime.js';

describe('Arduino numeric arrays', () => {
  it('drives seven shared pins from a two-dimensional digit table across a JSON resume', () => {
    const source = `
      const int N = 7;
      const byte digits[][7] = {{1,1,1,1,1,1,0}, {0,1,1},};
      int pins[N] = {2,3,4,5,6,7,8};
      int digit = 0;
      void setup() { for (int i=0; i<N; i++) pinMode(pins[i], OUTPUT); }
      void loop() {
        for (int i=0; i<N; i++) digitalWrite(pins[i], digits[digit][i]);
        digit = 1 - digit;
        delay(2);
      }`;
    const first = advanceClockedArduinoRuntime(source, {}, 1);
    expect(first.diagnostics).toEqual([]);
    expect(first.state.outputVoltages).toMatchObject({
      d2: 5,
      d3: 5,
      d4: 5,
      d5: 5,
      d6: 5,
      d7: 5,
      d8: 0,
    });
    const state = JSON.parse(JSON.stringify(first.state));
    expect(arduinoRuntimeStateMatchesProgram(source, state)).toBe(true);
    const next = advanceClockedArduinoRuntime(source, {}, 3, state);
    expect(next.diagnostics).toEqual([]);
    expect(next.state.outputVoltages).toMatchObject({
      d2: 0,
      d3: 5,
      d4: 5,
      d5: 0,
      d6: 0,
      d7: 0,
      d8: 0,
    });
  });

  it('evaluates a subscript once, narrows writes and preserves earlier local snapshots', () => {
    const source = `
      byte digits[] = {255, 0x02, 0b11};
      int result;
      void setup() {
        int table[2][2] = {{0,1}, {2,3}};
        int p = 0;
        delay(2);
        table[1][p++] += digits[1];
        digits[0]++;
        digits[table[0][1]] = ++table[1][0];
        result = digits[0] + digits[p] + p;
        delay(2);
      }
      void loop() { delay(100); }`;
    const initial = advanceArduinoRuntime(source).state;
    const snapshot = JSON.stringify(initial);
    const resumed = advanceArduinoRuntime(source, {}, 2, initial);
    expect(resumed.diagnostics).toEqual([]);
    expect(resumed.state.variables.result).toBe(6);
    expect(JSON.stringify(initial)).toBe(snapshot);
    expect(advanceArduinoRuntime(source, {}, 2, JSON.parse(snapshot))).toEqual(resumed);
  });

  it('rejects invalid array shapes and out-of-range stored values in a continuation', () => {
    const source = 'byte a[]={1,2}; void setup(){delay(5);} void loop(){delay(5);}';
    const state = advanceArduinoRuntime(source).state;
    for (const array of [
      { dimensions: [3], values: [1, 2] },
      { dimensions: [1, 2], values: [1, 2] },
      { dimensions: [3], values: [1, 2, 3] },
      { dimensions: [1, 1, 2], values: [1, 2] },
      { dimensions: [2], values: [1, 256] },
    ]) {
      const invalid = JSON.parse(JSON.stringify(state));
      invalid.scopes[0].a.array = array;
      expect(arduinoRuntimeStateMatchesProgram(source, invalid)).toBe(false);
    }
  });

  it.each([
    'const byte a[]={1}; a[0]+=1;',
    'int a[0];',
    'int a[2]={a[1]};',
    'int a[2]={1,++a[0]};',
    'int a[2]={1,a[0]+Serial.parseInt()};',
    'int a[2048][2];',
    'int a[];',
    'int a[2] = ;',
    'int a[2]={1,2,3};',
    'int a[][2]={{1,2,3}};',
    'int a[2][2]; a[1]=0;',
    'int a[2]; a[1.5]=0;',
    'int a; a[0]=1;',
  ])('rejects invalid declarations and access before execution: %s', (body) => {
    expect(analyseArduinoProgramSyntax(`void setup(){${body}} void loop(){}`)).toMatchObject([
      { code: 'compile_error' },
    ]);
  });

  it.each([
    ['int a[2]; int n=a[0];', /до присваивания/],
    ['int a[2]={}; int n=a[-1];', /вне границ/],
    ['int a[2][2]={}; a[0][2]=4;', /вне границ/],
  ])('reports an invalid live access: %s', (body, message) => {
    const source = `void setup(){${body}} void loop(){delay(1);}`;
    expect(advanceArduinoRuntime(source).diagnostics).toMatchObject([
      { code: 'arithmetic_error', message: expect.stringMatching(message) },
    ]);
  });

  it.each(['010', '8', 'N', '2+6'])(
    'restores a global array declared with %s and rejects reshaped data',
    (size) => {
      const code = `const int N=8; byte data[${size}];void setup(){delay(1);}void loop(){delay(100);}`;
      const state = JSON.parse(JSON.stringify(advanceClockedArduinoRuntime(code, {}, 0.5).state));
      expect(arduinoRuntimeStateMatchesProgram(code, state)).toBe(true);
      expect(state.scopes[0].data.array.values).toHaveLength(8);
      state.scopes[0].data.array = { dimensions: [2], values: [1, 2] };
      expect(arduinoRuntimeStateMatchesProgram(code, state)).toBe(false);
    },
  );

  it('checks types without reading suppressed cells or changing String indexing', () => {
    const result = advanceArduinoRuntime(`
      int a[2]; int total;
      void setup() { String s="A"; total = a[1] + (false ? a[-1] : s[0]); }
      void loop() { delay(1); }`);
    expect(result.diagnostics).toEqual([]);
    expect(result.state.variables.total).toBe(65);
  });
});
