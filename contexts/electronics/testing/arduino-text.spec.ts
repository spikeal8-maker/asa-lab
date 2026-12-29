import { describe, expect, it } from 'vitest';
import {
  advanceClockedArduinoRuntime,
  arduinoRuntimeStateMatchesProgram,
  type ArduinoRuntimeState,
} from '../domain/arduino-program-runtime.js';
import { analyseArduinoSourceSupport } from '../domain/arduino-capabilities.js';
import { enqueueArduinoSerialRx } from '../domain/arduino-serial-runtime.js';

const wrap = (body: string, globals = '') =>
  globals + 'void setup(){ Serial.begin(9600); ' + body + ' } void loop(){ delay(500); }';
function run(source: string, previous?: ArduinoRuntimeState, time = 10) {
  const result = advanceClockedArduinoRuntime(source, {}, time, previous);
  expect(result.diagnostics, source).toEqual([]);
  expect(result.executionStatus).toBe('ready');
  expect(arduinoRuntimeStateMatchesProgram(source, result.state)).toBe(true);
  return result.state;
}
const output = (state: ArduinoRuntimeState) => state.serial?.tx.map((x) => x.text).join('');

describe('Arduino text and character values', () => {
  it('resumes global and local strings across delay and JSON without a second setup', () => {
    const source = wrap(
      "char c = 'A'; String copy = prefix; copy += c++; delay(20); copy += c; Serial.println(copy); Serial.println(c + 1);",
      'const String prefix = "Привет, // мир! ";',
    );
    expect(analyseArduinoSourceSupport(source).filter((d) => d.status === 'unsupported')).toEqual(
      [],
    );
    const first = run(source);
    expect(output(first)).toBe('');
    expect(output(run(source, JSON.parse(JSON.stringify(first)), 30))).toBe(
      'Привет, // мир! AB\n67\n',
    );
  });
  it('uses the AVR char promotion, escapes, casts, default empty String and lengths in bytes', () => {
    const source = wrap(
      String.raw`String text; char c=255; Serial.println(c+0); text+='A'; text+=','; text+='\n'; Serial.print(text); Serial.println((char)66); Serial.println(char(67)); String u="Я"; Serial.println(u.length());`,
    );
    expect(output(run(source))).toBe('-1\nA,\nB\nC\n2\n');
  });
  it('keeps String methods, comparison and numeric I/O in the real execution path', () => {
    const source = wrap(
      'String s="  Pin:"; s.trim(); s.toUpperCase(); s += String(13); s.replace("PIN", "D"); if (s.startsWith("D:") && s.endsWith("13") && s.indexOf(\':\')==1 && s.charAt(0)==\'D\') { String part=s.substring(2); pinMode(13,OUTPUT); digitalWrite(part.toInt(),HIGH); } Serial.println(s); Serial.println(s[0]); Serial.println(String(255,HEX)); Serial.println(String(3.125,3));',
    );
    expect(analyseArduinoSourceSupport(source).filter((d) => d.status === 'unsupported')).toEqual(
      [],
    );
    const state = run(source);
    expect(state.outputVoltages.d13).toBe(5);
    expect(output(state)).toBe('D:13\nD\nff\n3.125\n');
  });
  it('uses the monitor RX queue once per character and retains a command across loop calls', () => {
    const source =
      'String line;void setup(){Serial.begin(9600);}void loop(){if(Serial.available()){ char c=Serial.read(); if(c==\'\\n\'){if(line=="go"){Serial.println(line+"!");} line="";}else{line+=c;}} delay(1);}';
    const first = run(source, undefined, 0.5);
    const serial = enqueueArduinoSerialRx(first.serial!, 500, 'go\n');
    const end = run(source, { ...first, serial });
    expect(output(end)).toBe('go!\n');
    expect(end.serial?.rx).toHaveLength(0);
  });
  it('does not consume another byte after a pending pulse and a serialized worker checkpoint', () => {
    const source = wrap(
      'delayMicroseconds(10); Serial.println(String(char(Serial.read())) + pulseIn(4,HIGH,100));',
    );
    const first = run(source, undefined, 0.005);
    const serial = enqueueArduinoSerialRx(first.serial!, 5, 'AB');
    const pending = run(source, { ...first, serial }, 0.02);
    expect(pending.serial?.rx).toHaveLength(1);
    const after = run(source, JSON.parse(JSON.stringify(pending)), 1);
    expect(output(after)).toBe('A0\n');
    expect(after.serial?.rx).toHaveLength(1);
  });

  it('preserves UTF-8 byte boundaries through delay, snapshots and direct serial literals', () => {
    const source = wrap(
      'String s="Я"; Serial.print(s[0]); Serial.print(""); delay(20); Serial.println(s[1]);',
    );
    const pending = run(source);
    expect(output(run(source, JSON.parse(JSON.stringify(pending)), 30))).toBe('Я\n');
    const long = 'Я'.repeat(600);
    expect(output(run(wrap('Serial.println("' + long + '");')))).toBe(long + '\n');
    expect(output(run(wrap('if (false) { Serial.println(String("1e50").toFloat()); }')))).toBe('');
  });

  it('executes mutation, slicing, conversion and short-circuit paths alongside numeric GPIO', () => {
    const source = wrap(
      'String s="Ab2"; s.toLowerCase(); s.remove(2); s.concat("C"); if(s.equalsIgnoreCase("ABC") && s.equals("abC")){ Serial.println(s.substring(0,2)); } float v=String("2.50").toFloat(); int pin=10+3; pinMode(pin,OUTPUT); digitalWrite(pin,v>2); Serial.print(String(7,BIN)); Serial.println(String(17,OCT));',
    );
    const state = run(source);
    expect(output(state)).toBe('ab\n11121\n');
    expect(state.outputVoltages.d13).toBe(5);
  });
  it('does not treat quoted punctuation as control flow or a for separator', () => {
    const source = wrap(
      "if(true) Serial.print('{'); for(char c=';';c<='<';c++) Serial.print(c); if(true) Serial.print(')');",
    );
    expect(output(run(source))).toBe('{;<)');
  });
  it('selects one String type for both branches regardless of the runtime condition', () => {
    const source = wrap(
      'bool on=true; String s="ab"; Serial.println((on ? "x" : s).length()); on=false; Serial.println((on ? "x" : s).length());',
    );
    expect(output(run(source))).toBe('1\n2\n');
  });
  it('checks declarations, types and bounds and rejects forged restored values', () => {
    const source = wrap('Serial.println(word);', 'String word="ok";');
    const state = run(source);
    const copy = JSON.parse(JSON.stringify(state));
    copy.scopes[0].word.value = 'A'.repeat(4096);
    expect(arduinoRuntimeStateMatchesProgram(source, copy)).toBe(false);
    for (const body of [
      'const String a="x"; a+="y";',
      "char c='too';",
      'int a="x";',
      'String s="x"; digitalWrite(2,s);',
      'String s; s.unsupported();',
      'String s; s.substring();',
      'String s="x"; for(int i=0;i<12;i++){s+=s;}',
    ]) {
      const result = advanceClockedArduinoRuntime(wrap(body), {}, 10);
      expect(result.executionStatus, body).toBe('fault');
    }
  });
});
