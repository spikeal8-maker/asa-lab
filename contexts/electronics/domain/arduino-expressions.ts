import type { RuntimeState, ArduinoTerminalVoltages } from './arduino-program-runtime.js';
import {
  combine,
  expressionBinding,
  makeString,
  quotedValue,
  requireNumber,
  serialReadResult,
  stringBytes,
  stringMethod,
  textValue,
  type ExpressionValue,
} from './arduino-text.js';
import { draw } from './arduino-random.js';
import { interruptMode } from './arduino-user-functions.js';
import {
  ADC_OBSERVATION,
  unconnectedAdcReading,
  type ObservedArduinoInputs,
} from './arduino-adc-observation.js';
import { type Terminal } from './document.js';
import { advanceArduinoPulseWait, beginArduinoPulseWait } from './arduino-pulse-runtime.js';
import { readArduinoServo } from './arduino-servo-runtime.js';
import {
  advanceArduinoSerialRead,
  SERIAL_READ_METHODS,
  appendArduinoSerialBytes,
  arduinoSerialAvailable,
  initialArduinoSerialState,
  readArduinoSerial,
} from './arduino-serial-runtime.js';
import { microsecondsFromMilliseconds } from './arduino-waveform-runtime.js';
import {
  assignBinding,
  binaryValue,
  bindingFor,
  commonType,
  convertValue,
  numericValue,
  parseNumericLiteral,
  readBinding,
  unaryValue,
  zeroValue,
  type ArduinoNumericType,
  type ArduinoValue,
} from './arduino-values.js';

export interface Token {
  readonly kind: 'number' | 'identifier' | 'operator' | 'punctuation' | 'quoted';
  readonly value: string;
}

export type ExpressionSyntax =
  | { readonly kind: 'literal'; readonly value: ArduinoValue }
  | { readonly kind: 'binding'; readonly name: string }
  | { readonly kind: 'unary'; readonly operator: string; readonly operand: ExpressionSyntax }
  | {
      readonly kind: 'binary';
      readonly operator: string;
      readonly left: ExpressionSyntax;
      readonly right: ExpressionSyntax;
    }
  | { readonly kind: 'call'; readonly name: string; readonly args: readonly ExpressionSyntax[] }
  | {
      readonly kind: 'conditional';
      readonly condition: ExpressionSyntax;
      readonly whenTrue: ExpressionSyntax;
      readonly whenFalse: ExpressionSyntax;
    };
export interface PreparedExpression {
  readonly tokens: readonly Token[];
  readonly syntax?: ExpressionSyntax;
}
export function removeComments(source: string, offsets?: number[]): string {
  let output = '';
  const emit = (text: string, start: number): void => {
    output += text;
    for (let offset = 0; offset < text.length; offset += 1) offsets?.push(start + offset);
  };
  let quote: '"' | "'" | null = null;
  let lineComment = false;
  let blockComment = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index] ?? '';
    const next = source[index + 1] ?? '';
    if (lineComment) {
      if (character === '\n') {
        lineComment = false;
        emit('\n', index);
      }
      continue;
    }
    if (blockComment) {
      emit(character === '\n' ? '\n' : ' ', index);
      if (character === '*' && next === '/') {
        blockComment = false;
        index += 1;
      }
      continue;
    }
    if (quote) {
      emit(character, index);
      if (character === '\\') {
        emit(next, index + 1);
        index += 1;
      } else if (character === quote) {
        quote = null;
      }
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      emit(character, index);
      continue;
    }
    if (character === '/' && next === '/') {
      lineComment = true;
      index += 1;
      continue;
    }
    if (character === '/' && next === '*') {
      emit(' ', index);
      blockComment = true;
      index += 1;
      continue;
    }
    emit(character, index);
  }
  return output;
}

export function tokenize(expression: string): readonly Token[] {
  const tokens: Token[] = [];
  for (let index = 0; index < expression.length;) {
    const character = expression[index] ?? '';
    if (/\s/.test(character)) {
      index += 1;
      continue;
    }
    if (character === '"' || character === "'") {
      const end = quotedEnd(expression, index);
      if (end === expression.length) throw new SyntaxError('Закройте кавычки.');
      tokens.push({ kind: 'quoted', value: expression.slice(index, end + 1) });
      index = end + 1;
      continue;
    }
    const number =
      /^(?:0[xX][\da-fA-F]+(?:[uU][lL]?|[lL][uU]?)?|0[bB][01]+(?:[uU][lL]?|[lL][uU]?)?|(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?(?:[uU][lL]?|[lL][uU]?|[fF])?)/.exec(
        expression.slice(index),
      );
    if (number) {
      tokens.push({ kind: 'number', value: number[0] });
      index += number[0].length;
      continue;
    }
    const identifier = /^[A-Za-z_][A-Za-z0-9_]*/.exec(expression.slice(index));
    if (identifier) {
      tokens.push({ kind: 'identifier', value: identifier[0] });
      index += identifier[0].length;
      continue;
    }
    const operator = ['++', '--', '&&', '||', '==', '!=', '<=', '>='].find((candidate) =>
      expression.startsWith(candidate, index),
    );
    if (operator) {
      tokens.push({ kind: 'operator', value: operator });
      index += operator.length;
      continue;
    }
    if ('+-*/%!<>'.includes(character)) {
      tokens.push({ kind: 'operator', value: character });
      index += 1;
      continue;
    }
    if ('(),.?:[]'.includes(character)) {
      tokens.push({ kind: 'punctuation', value: character });
      index += 1;
      continue;
    }
    throw new SyntaxError(`Недопустимый символ «${character}» в выражении.`);
  }
  return tokens;
}

export function lexicalValue(token: Token): ArduinoValue | undefined {
  if (token.kind === 'number') return parseNumericLiteral(token.value);
  if (token.value === 'true' || token.value === 'false')
    return numericValue('bool', Number(token.value === 'true'));
  const constants: Readonly<Record<string, number>> = {
    HIGH: 1,
    LOW: 0,
    INPUT: 0,
    OUTPUT: 1,
    INPUT_PULLUP: 2,
    LED_BUILTIN: 13,
    HEX: 16,
    DEC: 10,
    OCT: 8,
    BIN: 2,
  };
  if (Object.hasOwn(constants, token.value)) return numericValue('int', constants[token.value]!);
  const analog = /^A([0-5])$/.exec(token.value);
  if (analog) return numericValue('byte', 14 + Number(analog[1]));
  const digital = /^D(\d{1,2})$/.exec(token.value);
  return digital ? numericValue('int', Number(digital[1])) : undefined;
}

// Syntax only: never retain bindings, input samples, current time or evaluated calls.
// Conditional Arduino macros and member calls keep the original token evaluator,
// including its repeated reads, suppression and continuation semantics.
export function prepareExpression(tokens: readonly Token[]): PreparedExpression {
  if (
    tokens.some(
      (token, index) =>
        token.kind === 'quoted' ||
        ['.', '[', 'char', 'String', '++', '--'].includes(token.value) ||
        (['min', 'max', 'abs', 'constrain'].includes(token.value) &&
          tokens[index + 1]?.value === '('),
    )
  )
    return { tokens };
  const precedence: Readonly<Record<string, number>> = {
    '||': 1,
    '&&': 2,
    '==': 3,
    '!=': 3,
    '<': 4,
    '<=': 4,
    '>': 4,
    '>=': 4,
    '+': 5,
    '-': 5,
    '*': 6,
    '/': 6,
    '%': 6,
  };
  let index = 0;
  let nodes = 0;
  const countNode = (): void => {
    // Long flat expressions use the original iterative parser, not a deep AST.
    if (++nodes > 256) throw new SyntaxError();
  };
  const take = (value: string): boolean => {
    if (tokens[index]?.value !== value) return false;
    index++;
    return true;
  };
  const primary = (): ExpressionSyntax => {
    countNode();
    const token = tokens[index++];
    if (!token) throw new SyntaxError();
    if (['!', '-', '+'].includes(token.value))
      return { kind: 'unary', operator: token.value, operand: primary() };
    if (token.value === '(') {
      const node = conditional();
      if (!take(')')) throw new SyntaxError();
      return node;
    }
    if (token.kind !== 'number' && token.kind !== 'identifier') throw new SyntaxError();
    if (token.kind === 'identifier' && take('(')) {
      const args: ExpressionSyntax[] = [];
      if (!take(')')) {
        do {
          args.push(conditional());
        } while (take(','));
        if (!take(')')) throw new SyntaxError();
      }
      return { kind: 'call', name: token.value, args };
    }
    const value = lexicalValue(token);
    return value ? { kind: 'literal', value } : { kind: 'binding', name: token.value };
  };
  const binary = (minimum: number): ExpressionSyntax => {
    let left = primary();
    while (index < tokens.length) {
      const operator = tokens[index]!.value;
      const priority = precedence[operator] ?? 0;
      if (priority < minimum) break;
      index++;
      countNode();
      left = { kind: 'binary', operator, left, right: binary(priority + 1) };
    }
    return left;
  };
  const conditional = (): ExpressionSyntax => {
    const condition = binary(1);
    if (!take('?')) return condition;
    countNode();
    const whenTrue = conditional();
    if (!take(':')) throw new SyntaxError();
    return { kind: 'conditional', condition, whenTrue, whenFalse: conditional() };
  };
  try {
    const syntax = conditional();
    return index === tokens.length ? { tokens: [], syntax } : { tokens };
  } catch {
    // The original validator alone owns supported syntax and diagnostic priority.
    return { tokens };
  }
}

// Keep expressions intact, including calls with commas and quoted punctuation.
// Only the outer dimension may contain a second level of braces.
export function arrayInitializer(source: string, row = false): (string | string[])[] {
  if (!source.startsWith('{') || !source.endsWith('}'))
    throw new SyntaxError('Для инициализации массива укажите значения в фигурных скобках.');
  const items: (string | string[])[] = [];
  let start = 1;
  let depth = 0;
  for (let i = 1; i < source.length; i++) {
    const c = source[i];
    if (c === '"' || c === "'") {
      i = quotedEnd(source, i);
      continue;
    }
    if (i === source.length - 1 || (c === ',' && !depth)) {
      const item = source.slice(start, i).trim();
      if (!item && i === source.length - 1) break;
      if (!item) throw new SyntaxError('Пропущено значение в массиве.');
      if (item.startsWith('{')) {
        if (row) throw new SyntaxError('Слишком много измерений массива.');
        items.push(arrayInitializer(item, true) as string[]);
      } else items.push(item);
      start = i + 1;
    } else if (c === '(' || c === '{') depth++;
    else if (c === ')' || c === '}') depth--;
  }
  if (depth !== 0) throw new SyntaxError('Проверьте скобки в инициализаторе массива.');
  return items;
}

export function quotedEnd(source: string, start: number): number {
  for (let index = start + 1; index < source.length; index++) {
    if (source[index] === '\\') index++;
    else if (source[index] === source[start]) return index;
  }
  return source.length;
}

export const MAX_ADVANCE_STATEMENTS = 16_384;
const DEFAULT_PULSE_IN_TIMEOUT_US = 1_000_000;
// Leave enough floating-point precision for lossless microsecond <-> ms state serialization.
export const MAX_CLOCK_MICROSECONDS = 2 ** 50 - 1;
export class ArduinoPulseWaitSignal {
  constructor(readonly wakeAtMicroseconds: number) {}
}

export class ArduinoUltrasonicAdapterWaitSignal {
  constructor(readonly wakeAtMicroseconds: number) {}
}

export function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

export function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, finite(value)));
}

export function digitalTerminalFromPin(pin: number): Terminal | null {
  const rounded = Math.round(pin);
  if (rounded >= 0 && rounded <= 13) return `d${rounded}`;
  if (rounded >= 14 && rounded <= 19) return `a${rounded - 14}`;
  return null;
}

function analogTerminalFromPin(pin: number): Terminal | null {
  const rounded = Math.round(pin);
  if (rounded >= 0 && rounded <= 5) return `a${rounded}`;
  if (rounded >= 14 && rounded <= 19) return `a${rounded - 14}`;
  return null;
}

function groundVoltage(inputs: ArduinoTerminalVoltages): number {
  for (const terminal of ['power-gnd-1', 'power-gnd-2', 'gnd-top'] as const) {
    const value = inputs[terminal];
    if (value !== undefined && Number.isFinite(value)) return value;
  }
  return 0;
}

function referenceVoltage(inputs: ArduinoTerminalVoltages): number {
  const measured = Number(inputs['power-5v']) - groundVoltage(inputs);
  return Number.isFinite(measured) && measured > 0.1 ? measured : 5;
}

export function arduinoAnalogReading(inputs: ArduinoTerminalVoltages, terminal: Terminal): number {
  const context = (inputs as ObservedArduinoInputs)[ADC_OBSERVATION];
  if (context?.unconnected.has(terminal)) return unconnectedAdcReading(context, terminal);
  const voltage = Number(inputs[terminal]) - groundVoltage(inputs);
  return Math.round(
    (clamp(voltage, 0, referenceVoltage(inputs)) / referenceVoltage(inputs)) * 1023,
  );
}

export function arduinoDigitalReading(inputs: ArduinoTerminalVoltages, terminal: Terminal): 0 | 1 {
  const voltage = Number(inputs[terminal]) - groundVoltage(inputs);
  return finite(voltage) >= referenceVoltage(inputs) * 0.5 ? 1 : 0;
}

export class ExpressionParser {
  private index = 0;
  private replayStream: number | undefined;

  constructor(
    private readonly tokens: readonly Token[],
    private readonly state: RuntimeState,
    private suppressed = 0,
  ) {}

  private get validateOnly(): boolean {
    return Boolean(this.state.validateOnly || this.suppressed);
  }

  parse(): ExpressionValue {
    const value = this.parseConditional();
    if (this.current())
      throw new SyntaxError(
        `Лишний элемент «${this.current()!.value}» в выражении. Проверьте точку с запятой.`,
      );
    return value;
  }

  validateUnarySpan(start: number, end: number, type: ExpressionValue['type']): boolean {
    this.index = start;
    const value = this.parseUnary();
    return this.index === end && value.type === type;
  }

  private current(): Token | undefined {
    return this.tokens[this.index];
  }

  private take(value?: string): Token | undefined {
    const token = this.current();
    if (!token || (value !== undefined && token.value !== value)) return undefined;
    this.index += 1;
    return token;
  }

  private parseConditional(): ExpressionValue {
    const condition = this.parseOr();
    if (!this.take('?')) return condition;
    const selected = requireNumber(condition).value !== 0;
    if (!selected) this.suppressed++;
    const whenTrue = this.parseConditional();
    if (!selected) this.suppressed--;
    if (!this.take(':')) throw new SyntaxError('Ожидается : в условном выражении.');
    if (selected) this.suppressed++;
    const whenFalse = this.parseConditional();
    if (selected) this.suppressed--;
    if (textValue(whenTrue) || textValue(whenFalse)) {
      if (!textValue(whenTrue) || !textValue(whenFalse))
        throw new SyntaxError('Несовместимые типы в условном выражении.');
      const chosen = selected ? whenTrue : whenFalse;
      return whenTrue.type === whenFalse.type ? chosen : { type: 'String', value: chosen.value };
    }
    const type =
      whenTrue.type === whenFalse.type ? whenTrue.type : commonType(whenTrue.type, whenFalse.type);
    return convertValue(selected ? whenTrue : whenFalse, type, this.validateOnly);
  }

  private parseOr(): ExpressionValue {
    let value = this.parseAnd();
    while (this.take('||')) {
      const skip = requireNumber(value).value !== 0;
      if (skip) this.suppressed++;
      const right = this.parseAnd();
      if (skip) this.suppressed--;
      const truth = requireNumber(right).value !== 0;
      value = numericValue('bool', Number(skip || truth));
    }
    return value;
  }

  private parseAnd(): ExpressionValue {
    let value = this.parseEquality();
    while (this.take('&&')) {
      const skip = requireNumber(value).value === 0;
      if (skip) this.suppressed++;
      const right = this.parseEquality();
      if (skip) this.suppressed--;
      const truth = requireNumber(right).value !== 0;
      value = numericValue('bool', Number(!skip && truth));
    }
    return value;
  }

  private parseEquality(): ExpressionValue {
    let value = this.parseComparison();
    while (this.current()?.value === '==' || this.current()?.value === '!=') {
      const operator = this.take()?.value;
      const right = this.parseComparison();
      value = combine(operator!, value, right, this.validateOnly);
    }
    return value;
  }

  private parseComparison(): ExpressionValue {
    let value = this.parseAdditive();
    while (['<', '<=', '>', '>='].includes(this.current()?.value ?? '')) {
      const operator = this.take()?.value;
      const right = this.parseAdditive();
      value = combine(operator!, value, right, this.validateOnly);
    }
    return value;
  }

  private parseAdditive(): ExpressionValue {
    let value = this.parseMultiplicative();
    while (this.current()?.value === '+' || this.current()?.value === '-') {
      const operator = this.take()?.value;
      const right = this.parseMultiplicative();
      value = combine(operator!, value, right, this.validateOnly);
    }
    return value;
  }

  private parseMultiplicative(): ExpressionValue {
    let value = this.parseUnary();
    while (['*', '/', '%'].includes(this.current()?.value ?? '')) {
      const operator = this.take()?.value;
      const right = this.parseUnary();
      value = combine(operator!, value, right, this.validateOnly);
    }
    return value;
  }

  // Only identifiers wrapped in parentheses retain scalar lvalue identity.
  private lvalue(index = this.index): { name: string; end: number } | undefined {
    if (this.tokens[index]?.value === '(') {
      const inner = this.lvalue(index + 1);
      return inner && this.tokens[inner.end]?.value === ')'
        ? { name: inner.name, end: inner.end + 1 }
        : undefined;
    }
    const token = this.tokens[index];
    return token?.kind === 'identifier' ? { name: token.value, end: index + 1 } : undefined;
  }

  private arrayIndices(): ArduinoValue[] {
    const indices: ArduinoValue[] = [];
    while (this.take('[')) {
      indices.push(requireNumber(this.parseConditional()));
      if (!this.take(']')) throw new SyntaxError('Ожидается ] после индекса массива.');
    }
    return indices;
  }

  private increment(
    name: string,
    operator: string,
    prefix: boolean,
    indices?: readonly ArduinoValue[],
  ): ArduinoValue {
    const binding = bindingFor(this.state.scopes, name);
    if (binding.constant) throw new SyntaxError(`Нельзя изменять const «${name}».`);
    if (binding.type === 'bool')
      throw new SyntaxError(
        'Инкремент bool не поддерживается; используйте присваивание true/false.',
      );
    const old = readBinding(this.state.scopes, name, this.validateOnly, indices);
    // Validation and short-circuit suppression must never write a binding.
    if (this.validateOnly) return old;
    assignBinding(
      this.state.scopes,
      name,
      binaryValue(operator === '++' ? '+' : '-', old, numericValue('int', 1)),
      false,
      indices,
    );
    return prefix ? readBinding(this.state.scopes, name, false, indices) : old;
  }

  private parseUnary(): ExpressionValue {
    const replay = this.validateOnly ? undefined : this.state.evaluationReplay;
    if (!replay) return this.readUnary();
    if (this.replayStream === undefined) {
      this.replayStream = replay.streams.findIndex(
        (stream) =>
          stream.length === this.tokens.length &&
          stream.every((token, index) => token === this.tokens[index]!.value),
      );
      if (this.replayStream < 0) {
        this.replayStream = replay.streams.length;
        replay.streams.push(this.tokens.map((token) => token.value));
      }
    }
    const stream = this.replayStream;
    const key = replay.cursor++;
    const parent = replay.stack[replay.stack.length - 1] ?? -1;
    if (key < replay.parents.length && replay.parents[key] !== parent)
      throw new SyntaxError('Некорректная граница продолжения выражения.');
    replay.parents[key] = parent;
    const cached = replay.entries[key];
    if (cached) {
      if (
        cached.stream !== stream ||
        cached.start !== this.index ||
        cached.end > this.tokens.length
      )
        throw new SyntaxError('Некорректное продолжение выражения.');
      this.index = cached.end;
      replay.cursor = cached.next;
      return cached.value;
    }
    if (key >= MAX_ADVANCE_STATEMENTS)
      throw new SyntaxError('Превышен лимит продолжения выражения.');
    // Reserve unfinished ancestors too, so JSON preserves occurrence identities.
    replay.entries[key] = null;
    const start = this.index;
    replay.stack.push(key);
    try {
      const value = this.readUnary();
      replay.entries[key] = { stream, start, end: this.index, next: replay.cursor, value };
      return value;
    } finally {
      replay.stack.pop();
    }
  }

  private readUnary(): ExpressionValue {
    if (
      this.current()?.value === '(' &&
      this.tokens[this.index + 1]?.value === 'char' &&
      this.tokens[this.index + 2]?.value === ')'
    ) {
      this.index += 3;
      return convertValue(requireNumber(this.parseUnary()), 'char', this.validateOnly);
    }
    if (['++', '--'].includes(this.current()?.value ?? '')) {
      const operator = this.take()!.value;
      const target = this.lvalue();
      if (!target) throw new SyntaxError('Инкремент требует изменяемую скалярную переменную.');
      this.index = target.end;
      const indices = this.current()?.value === '[' ? this.arrayIndices() : undefined;
      return this.increment(target.name, operator, true, indices);
    }
    if (['!', '-', '+'].includes(this.current()?.value ?? '')) {
      const operator = this.take()!.value;
      return unaryValue(operator, requireNumber(this.parseUnary()), this.validateOnly);
    }
    const target = this.lvalue();
    if (target && ['++', '--'].includes(this.tokens[target.end]?.value ?? '')) {
      this.index = target.end + 1;
      return this.increment(target.name, this.tokens[target.end]!.value, false);
    }
    return this.parsePrimary();
  }

  private parsePrimary(): ExpressionValue {
    let value = this.parseAtom();
    while (textValue(value)) {
      if (this.take('[')) {
        const index = this.parseConditional();
        if (!this.take(']')) throw new SyntaxError('Ожидается ].');
        return stringMethod(value.value, 'charAt', [index]);
      }
      if (!this.take('.')) break;
      const method = this.take();
      if (value.type !== 'String' || method?.kind !== 'identifier' || !this.take('('))
        throw new SyntaxError('Ожидается вызов метода String.');
      const args: ExpressionValue[] = [];
      if (this.current()?.value !== ')') {
        do {
          args.push(this.parseConditional());
        } while (this.take(','));
      }
      if (!this.take(')')) throw new SyntaxError('Ожидается ).');
      value = stringMethod(value.value, method.value, args, this.validateOnly);
    }
    return value;
  }

  private serialCall(): ExpressionValue {
    const token = this.take();
    if (token?.kind !== 'identifier' || !this.take('('))
      throw new SyntaxError('Ожидается вызов метода Serial.');
    const method = token.value;
    const argument = this.current()?.value === ')' ? undefined : this.parseConditional();
    const needsArgument = method === 'readStringUntil' || method === 'write';
    if (!this.take(')') || needsArgument !== (argument !== undefined))
      throw new SyntaxError(`Serial.${method}() получил неверное число аргументов.`);
    const state = this.state.serial ?? initialArduinoSerialState();
    if (method === 'available') {
      return numericValue(
        'int',
        this.validateOnly
          ? 0
          : arduinoSerialAvailable(
              state,
              microsecondsFromMilliseconds(this.state.simulationTimeMs),
            ),
      );
    }
    if (method === 'read' || method === 'peek') {
      if (this.validateOnly) return numericValue('int', -1);
      const read = readArduinoSerial(
        this.state.serial ?? undefined,
        microsecondsFromMilliseconds(this.state.simulationTimeMs),
      );
      if (method === 'read') this.state.serial = read.state ?? null;
      return numericValue('int', read.value);
    }
    if (method === 'write') {
      const bytes = textValue(argument!)
        ? stringBytes(argument!)
        : String.fromCharCode(
            convertValue(requireNumber(argument!), 'byte', this.validateOnly).value,
          );
      if (!this.validateOnly)
        this.state.serial = appendArduinoSerialBytes(
          state,
          microsecondsFromMilliseconds(this.state.simulationTimeMs),
          bytes,
          false,
        );
      return numericValue('unsigned int', state.begun ? bytes.length : 0);
    }
    const reader = SERIAL_READ_METHODS.find((name) => name === method);
    if (!reader) throw new SyntaxError(`Неизвестный метод Serial.${method}().`);
    const stopByte =
      argument && convertValue(requireNumber(argument), 'byte', this.validateOnly).value;
    if (this.validateOnly) return serialReadResult(reader, '');
    if (!this.state.evaluationReplay)
      throw new SyntaxError('Ожидающее чтение Serial разрешено только внутри программы.');
    const step = advanceArduinoSerialRead(
      state,
      reader,
      stopByte,
      microsecondsFromMilliseconds(this.state.simulationTimeMs),
      MAX_CLOCK_MICROSECONDS,
    );
    this.state.serial = step.state;
    if (step.wakeAt !== undefined) throw new ArduinoPulseWaitSignal(step.wakeAt);
    return serialReadResult(reader, step.bytes);
  }

  private parseAtom(): ExpressionValue {
    const token = this.take();
    if (!token) throw new SyntaxError('Ожидается выражение.');
    if (token.kind === 'quoted') return quotedValue(token.value);
    if (token.kind === 'number') return parseNumericLiteral(token.value);
    if (token.value === '(') {
      const value = this.parseConditional();
      if (!this.take(')')) throw new SyntaxError('Ожидается закрывающая скобка.');
      return value;
    }
    if (token.kind !== 'identifier') throw new SyntaxError(`Неожиданный элемент «${token.value}».`);
    if (token.value === 'Serial' && this.take('.')) return this.serialCall();
    if (this.state.servo.objects[token.value] && this.take('.')) {
      const method = this.take();
      if (!method || method.kind !== 'identifier' || method.value !== 'read')
        throw new SyntaxError(
          `Для Servo object «${token.value}» в выражении поддерживается только read().`,
        );
      if (!this.take('(') || !this.take(')'))
        throw new SyntaxError(`${token.value}.read() не принимает аргументы.`);
      return numericValue(
        'int',
        this.state.validateOnly ? 0 : readArduinoServo(this.state.servo, token.value),
      );
    }
    if (this.current()?.value === '(') {
      this.take('(');
      const macro = ['min', 'max', 'abs', 'constrain'].includes(token.value);
      const argumentsList: ExpressionValue[] = [];
      const argumentTokens: Array<readonly Token[]> = [];
      if (this.current()?.value !== ')') {
        do {
          const start = this.index;
          if (macro) this.suppressed++;
          argumentsList.push(this.parseConditional());
          if (macro) this.suppressed--;
          argumentTokens.push(this.tokens.slice(start, this.index));
        } while (this.take(','));
      }
      if (!this.take(')')) throw new SyntaxError('Ожидается закрывающая скобка вызова.');
      if (token.value === 'String') return makeString(argumentsList, this.validateOnly);
      const numbers = argumentsList.map(requireNumber);
      if (token.value === 'char') {
        if (numbers.length !== 1) throw new SyntaxError('char() требует один аргумент.');
        return convertValue(numbers[0]!, 'char', this.validateOnly);
      }
      if (macro) return this.macro(token.value, numbers, argumentTokens);
      return this.call(token.value, numbers);
    }
    const mode = interruptMode(token.value);
    if (mode !== undefined) return numericValue('int', mode);
    if (
      this.current()?.value === '[' &&
      bindingFor(this.state.scopes, token.value).type !== 'String'
    ) {
      const indices = this.arrayIndices();
      const change = this.take('++') ?? this.take('--');
      return change
        ? this.increment(token.value, change.value, false, indices)
        : readBinding(this.state.scopes, token.value, this.validateOnly, indices);
    }
    return (
      lexicalValue(token) ?? expressionBinding(this.state.scopes, token.value, this.validateOnly)
    );
  }

  // Arduino.h defines these as conditional macros, not eager JS functions.
  // Parse/type-check every argument, but evaluate only the selected branches,
  // including repeated reads in the selected macro expansion.
  private macro(
    name: string,
    types: readonly ArduinoValue[],
    tokens: readonly (readonly Token[])[],
  ): ArduinoValue {
    validateCallArguments(name, types.length, true);
    const conditionalType = (a: ArduinoNumericType, b: ArduinoNumericType): ArduinoNumericType =>
      a === b ? a : commonType(a, b);
    const type =
      name === 'abs'
        ? conditionalType(types[0]!.type, unaryValue('-', types[0]!, true).type)
        : name === 'constrain'
          ? conditionalType(types[1]!.type, conditionalType(types[2]!.type, types[0]!.type))
          : conditionalType(types[0]!.type, types[1]!.type);
    if (this.validateOnly) return zeroValue(type);
    const read = (index: number): ArduinoValue =>
      requireNumber(new ExpressionParser(tokens[index]!, this.state).parse());
    let value: ArduinoValue;
    if (name === 'abs')
      value = binaryValue('>', read(0), zeroValue()).value ? read(0) : unaryValue('-', read(0));
    else if (name === 'constrain')
      value = binaryValue('<', read(0), read(1)).value
        ? read(1)
        : binaryValue('>', read(0), read(2)).value
          ? read(2)
          : read(0);
    else
      value = binaryValue(name === 'min' ? '<' : '>', read(0), read(1)).value ? read(0) : read(1);
    return convertValue(value, type);
  }

  call(name: string, argumentsList: readonly ArduinoValue[]): ArduinoValue {
    validateCallArguments(name, argumentsList.length, true);
    if (this.state.scopes.some((scope) => scope.has(name)))
      throw new SyntaxError(`«${name}» — переменная, а не функция.`);
    const lower = name.toLowerCase();
    if (lower === 'random')
      return this.validateOnly ? zeroValue('long') : draw(this.state, argumentsList);
    if (lower === 'analogread') {
      if (this.validateOnly) return zeroValue();
      const terminal = analogTerminalFromPin(convertValue(argumentsList[0]!, 'byte').value);
      return numericValue('int', terminal ? arduinoAnalogReading(this.state.inputs, terminal) : 0);
    }
    if (lower === 'digitalpintointerrupt') {
      const pin = argumentsList[0]!.value;
      return numericValue('int', pin === 2 || pin === 3 ? pin - 2 : -1);
    }
    if (lower === 'digitalread') {
      if (this.validateOnly) return zeroValue();
      const terminal = digitalTerminalFromPin(convertValue(argumentsList[0]!, 'byte').value);
      return numericValue('int', terminal ? arduinoDigitalReading(this.state.inputs, terminal) : 0);
    }
    if (lower === 'map') {
      const [value, fromLow, fromHigh, toLow, toHigh] = argumentsList.map((arg) =>
        convertValue(arg, 'long', this.validateOnly),
      );
      const binary = (operator: string, a: ArduinoValue, b: ArduinoValue): ArduinoValue =>
        binaryValue(operator, a, b, this.validateOnly);
      return binary(
        '+',
        binary(
          '/',
          binary('*', binary('-', value!, fromLow!), binary('-', toHigh!, toLow!)),
          binary('-', fromHigh!, fromLow!),
        ),
        toLow!,
      );
    }
    if (lower === 'millis')
      return this.validateOnly
        ? zeroValue('unsigned long')
        : numericValue('unsigned long', Math.floor(this.state.simulationTimeMs) % 4294967296);
    if (lower === 'micros')
      return this.validateOnly
        ? zeroValue('unsigned long')
        : numericValue(
            'unsigned long',
            microsecondsFromMilliseconds(this.state.simulationTimeMs) % 4294967296,
          );
    if (lower === 'readultrasoniccm') {
      if (this.validateOnly) return zeroValue('float');
      const triggerTerminal = digitalTerminalFromPin(convertValue(argumentsList[0]!, 'byte').value);
      const echoTerminal = digitalTerminalFromPin(convertValue(argumentsList[1]!, 'byte').value);
      if (!triggerTerminal || !echoTerminal) return zeroValue('float');
      const nowMicroseconds = microsecondsFromMilliseconds(this.state.simulationTimeMs);
      const pending = this.state.ultrasonicAdapter;
      if (
        pending &&
        (pending.triggerTerminal !== triggerTerminal || pending.echoTerminal !== echoTerminal)
      )
        throw new SyntaxError('Продолжение readUltrasonicCm() не соответствует текущему вызову.');
      if (!pending) {
        this.state.actions.push(
          { kind: 'pin-mode', terminal: triggerTerminal, mode: 'OUTPUT' },
          { kind: 'write', terminal: triggerTerminal, targetVoltage: 0 },
        );
        this.state.ultrasonicAdapter = {
          triggerTerminal,
          echoTerminal,
          phase: 'trigger-low-delay',
        };
        throw new ArduinoUltrasonicAdapterWaitSignal(
          Math.min(MAX_CLOCK_MICROSECONDS, nowMicroseconds + 2),
        );
      }
      if (pending.phase === 'trigger-low-delay') {
        this.state.actions.push({
          kind: 'write',
          terminal: triggerTerminal,
          targetVoltage: 5,
        });
        this.state.ultrasonicAdapter = {
          triggerTerminal,
          echoTerminal,
          phase: 'trigger-high-delay',
        };
        throw new ArduinoUltrasonicAdapterWaitSignal(
          Math.min(MAX_CLOCK_MICROSECONDS, nowMicroseconds + 10),
        );
      }
      if (pending.phase === 'trigger-high-delay') {
        this.state.actions.push(
          { kind: 'write', terminal: triggerTerminal, targetVoltage: 0 },
          { kind: 'pin-mode', terminal: echoTerminal, mode: 'INPUT' },
        );
        this.state.ultrasonicAdapter = { triggerTerminal, echoTerminal, phase: 'pulse' };
        throw new ArduinoUltrasonicAdapterWaitSignal(
          Math.min(MAX_CLOCK_MICROSECONDS, nowMicroseconds + 1),
        );
      }
      const duration = this.call('pulseIn', [argumentsList[1]!, numericValue('byte', 1)]);
      this.state.ultrasonicAdapter = null;
      return numericValue('float', duration.value * 0.01723);
    }
    if (lower === 'pulsein') {
      if (this.validateOnly) return zeroValue('unsigned long');
      const terminal = digitalTerminalFromPin(convertValue(argumentsList[0]!, 'byte').value);
      const target = convertValue(argumentsList[1]!, 'byte').value;
      if (target !== 0 && target !== 1)
        throw new SyntaxError('pulseIn() принимает только HIGH или LOW как состояние импульса.');
      if (!terminal) return zeroValue('unsigned long');
      const timeoutMicroseconds = argumentsList[2]
        ? convertValue(argumentsList[2], 'unsigned long').value
        : DEFAULT_PULSE_IN_TIMEOUT_US;
      const nowMicroseconds = microsecondsFromMilliseconds(this.state.simulationTimeMs);
      const targetHigh = target === 1;
      const targetActive =
        (arduinoDigitalReading(this.state.inputs, terminal) !== 0) === targetHigh;
      const pending = this.state.pulseWait;
      if (
        pending &&
        (pending.terminal !== terminal ||
          pending.targetHigh !== targetHigh ||
          pending.timeoutMicroseconds !== timeoutMicroseconds)
      )
        throw new SyntaxError('Продолжение pulseIn() не соответствует текущему вызову.');
      const step = pending
        ? advanceArduinoPulseWait(
            pending,
            pending.completedAtUs ?? nowMicroseconds,
            pending.completedAtUs === undefined && targetActive,
          )
        : beginArduinoPulseWait(
            terminal,
            targetHigh,
            timeoutMicroseconds,
            nowMicroseconds,
            Math.min(MAX_CLOCK_MICROSECONDS, nowMicroseconds + timeoutMicroseconds),
            targetActive,
          );
      if (step.status === 'done') {
        this.state.pulseWait = null;
        return numericValue('unsigned long', step.durationMicroseconds % 4294967296);
      }
      this.state.pulseWait = step.state;
      throw new ArduinoPulseWaitSignal(step.state.deadlineMicroseconds);
    }
    throw new SyntaxError(`Команда «${name}» не поддерживается.`);
  }
}

export function evaluate(expression: string, state: RuntimeState): number {
  return evaluateValue(expression, state).value;
}

export function evaluateValue(expression: string, state: RuntimeState): ArduinoValue {
  return requireNumber(evaluateAny(expression, state));
}

export function evaluateAny(expression: string, state: RuntimeState): ExpressionValue {
  const prepared = state.expressions?.[expression];
  if (prepared?.syntax && !state.evaluationReplay) return evaluateSyntax(prepared.syntax, state);
  const tokens = prepared?.syntax
    ? tokenize(expression)
    : (prepared?.tokens ?? tokenize(expression));
  state.prepareExpression?.(expression, tokens);
  return new ExpressionParser(tokens, state).parse();
}

function evaluateSyntax(
  node: ExpressionSyntax,
  state: RuntimeState,
  suppressed = false,
): ArduinoValue {
  const validateOnly = Boolean(state.validateOnly || suppressed);
  if (node.kind === 'literal') return node.value;
  if (node.kind === 'binding') return readBinding(state.scopes, node.name, validateOnly);
  if (node.kind === 'unary')
    return unaryValue(node.operator, evaluateSyntax(node.operand, state, suppressed), validateOnly);
  if (node.kind === 'conditional') {
    const selected = evaluateSyntax(node.condition, state, suppressed).value !== 0;
    const whenTrue = evaluateSyntax(node.whenTrue, state, suppressed || !selected);
    const whenFalse = evaluateSyntax(node.whenFalse, state, suppressed || selected);
    const type =
      whenTrue.type === whenFalse.type ? whenTrue.type : commonType(whenTrue.type, whenFalse.type);
    return convertValue(selected ? whenTrue : whenFalse, type, validateOnly);
  }
  if (node.kind === 'call') {
    if (
      state.ownedClockCalls &&
      node.args.length === 0 &&
      (node.name === 'millis' || node.name === 'micros')
    )
      return state.ownedClockCalls.adapters[suppressed ? 1 : 0].call(
        node.name,
        state.ownedClockCalls.arguments,
      );
    const args = node.args.map((arg) => evaluateSyntax(arg, state, suppressed));
    return new ExpressionParser([], state, Number(suppressed)).call(node.name, args);
  }
  const left = evaluateSyntax(node.left, state, suppressed);
  const skip =
    node.operator === '||' ? left.value !== 0 : node.operator === '&&' && left.value === 0;
  const right = evaluateSyntax(node.right, state, suppressed || skip);
  if (node.operator === '||') return numericValue('bool', Number(skip || right.value !== 0));
  if (node.operator === '&&') return numericValue('bool', Number(!skip && right.value !== 0));
  return binaryValue(node.operator, left, right, validateOnly);
}

export function validateCallArguments(name: string, count: number, expression = false): void {
  const valueCalls: Readonly<Record<string, readonly [number, number]>> = {
    random: [0, 2],
    digitalPinToInterrupt: [1, 1],
    digitalRead: [1, 1],
    analogRead: [1, 1],
    millis: [0, 0],
    micros: [0, 0],
    pulseIn: [2, 3],
    readUltrasonicCm: [2, 2],
    map: [5, 5],
    constrain: [3, 3],
    abs: [1, 1],
    min: [2, 2],
    max: [2, 2],
  };
  const commandCalls: Readonly<Record<string, readonly [number, number]>> = {
    randomSeed: [1, 1],
    pinMode: [2, 2],
    digitalWrite: [2, 2],
    analogWrite: [2, 2],
    delay: [1, 1],
    delayMicroseconds: [1, 1],
    tone: [2, 3],
    noTone: [1, 1],
  };
  const range = valueCalls[name] ?? (expression ? undefined : commandCalls[name]);
  if (!range) throw new SyntaxError(`Команда «${name}» не поддерживается в этом выражении.`);
  if (count < range[0] || count > range[1])
    throw new SyntaxError(`Неверное число аргументов ${name}().`);
}
