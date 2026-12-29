import {
  ARDUINO_NUMERIC_TYPES,
  STRING_BYTE_LIMIT,
  ArduinoArithmeticError,
  binaryValue,
  bindingFor,
  convertValue,
  isByteString,
  numericValue,
  readBinding,
  type ArduinoValue,
  type ArduinoScope,
} from './arduino-values.js';
import {
  parseArduinoSerialStringLiteral,
  splitArduinoSerialArguments,
  formatArduinoSerialNumber,
} from './arduino-serial-runtime.js';

// AVR String stores bytes. Preserve individual UTF-8 bytes through charAt,
// substring, Serial.read and concatenation. Decode only at the UI boundary.
type TextValue = { readonly type: 'String' | 'literal'; readonly value: string };
export type ExpressionValue = ArduinoValue | TextValue;
const encoder = new TextEncoder();
const byte = (value: number) => String.fromCharCode(value & 255);
const integer = (value: number) => numericValue('int', value);
const flag = (value: boolean) => numericValue('bool', Number(value));
function bounded(value: string, type: TextValue['type'] = 'String'): TextValue {
  if (value.length > STRING_BYTE_LIMIT)
    throw new ArduinoArithmeticError('String превышает лимит ' + STRING_BYTE_LIMIT + ' байт.');
  return { type, value };
}

export function textValue(v: ExpressionValue): v is TextValue {
  return v.type === 'String' || v.type === 'literal';
}
export function validExpressionValue(v: ExpressionValue): boolean {
  if (textValue(v)) return isByteString(v.value);
  return (
    ARDUINO_NUMERIC_TYPES.includes(v.type) &&
    Number.isFinite(v.value) &&
    convertValue(v, v.type).value === v.value
  );
}
export function requireNumber(v: ExpressionValue): ArduinoValue {
  if (textValue(v))
    throw new SyntaxError('Ожидалось число. Для String используйте toInt() или toFloat().');
  return v;
}
export function stringBytes(v: ExpressionValue): string {
  if (!textValue(v)) throw new SyntaxError('Ожидалась строка.');
  return v.value;
}
export function quotedValue(source: string): ExpressionValue {
  const isChar = source[0] === "'";
  const decoded = parseArduinoSerialStringLiteral(
    isChar ? '"' + source.slice(1, -1) + '"' : source,
  )!;
  const bytes = encoder.encode(decoded);
  if (isChar) {
    if (bytes.length !== 1) throw new SyntaxError('char должен содержать один байт.');
    return convertValue(integer(bytes[0]!), 'char');
  }
  if (bytes.length > STRING_BYTE_LIMIT) throw new ArduinoArithmeticError('Слишком длинная строка.');
  return bounded(String.fromCharCode(...bytes), 'literal');
}
export function expressionBinding(
  scopes: ArduinoScope[],
  name: string,
  check: boolean,
): ExpressionValue {
  const b = bindingFor(scopes, name);
  return b.type === 'String' ? bounded(b.value) : readBinding(scopes, name, check);
}
export function serialBytes(value: ExpressionValue): string {
  if (textValue(value)) return value.value;
  return value.type === 'char' ? byte(value.value) : formatArduinoSerialNumber(value.value);
}
export function formattedSerialBytes(
  value: ExpressionValue,
  format: ArduinoValue,
  check: boolean,
): string {
  const numeric = requireNumber(value);
  if (check) return '';
  const digits = convertValue(format, 'int').value;
  if (numeric.type === 'float' || numeric.type === 'double') {
    if (digits < 0 || digits > 9)
      throw new ArduinoArithmeticError('Точность Serial должна быть от 0 до 9.');
    return numeric.value.toFixed(digits);
  }
  if (![2, 8, 10, 16].includes(digits))
    throw new ArduinoArithmeticError('Используйте формат BIN, OCT, DEC или HEX.');
  // AVR Print promotes int to long before printing a non-decimal base.
  const n = digits === 10 ? numeric.value : convertValue(numeric, 'unsigned long').value;
  return n.toString(digits).toUpperCase();
}

export function serialReadResult(method: string, bytes: string): ExpressionValue {
  if (method === 'parseInt') {
    const n = Number.parseInt(bytes, 10) || 0;
    if (n < -2147483648 || n > 2147483647)
      throw new ArduinoArithmeticError('Результат Serial.parseInt() вне диапазона long.');
    return numericValue('long', n);
  }
  if (method === 'parseFloat') return numericValue('float', Number.parseFloat(bytes) || 0);
  return bounded(bytes);
}

function arity(args: readonly ExpressionValue[], min: number, max = min): void {
  if (args.length < min || args.length > max)
    throw new SyntaxError('Неверное число аргументов String.');
}
function asIndex(v: ExpressionValue): number {
  return convertValue(requireNumber(v), 'unsigned int').value;
}
function charOrString(v: ExpressionValue): string {
  return v.type === 'char' ? byte(v.value) : stringBytes(v);
}
export function makeString(args: readonly ExpressionValue[], check: boolean): TextValue {
  arity(args, 0, 2);
  const a = args[0];
  if (!a) return bounded('');
  if (textValue(a)) {
    arity(args, 1);
    return bounded(a.value);
  }
  if (a.type === 'char' && !args[1]) return bounded(byte(a.value));
  const format = args[1] && asIndex(args[1]);
  if (check) return bounded('');
  if (a.type === 'float' || a.type === 'double') {
    if ((format ?? 2) > 9)
      throw new ArduinoArithmeticError('Точность String должна быть от 0 до 9.');
    return bounded(a.value.toFixed(format ?? 2));
  }
  const base = format ?? 10;
  if (base < 2 || base > 36)
    throw new ArduinoArithmeticError('Основание String должно быть от 2 до 36.');
  const n =
    base !== 10 && a.value < 0
      ? convertValue(a, a.type === 'long' ? 'unsigned long' : 'unsigned int').value
      : a.value;
  return bounded(n.toString(base));
}
export function combine(
  op: string,
  a: ExpressionValue,
  b: ExpressionValue,
  check: boolean,
): ExpressionValue {
  if (!textValue(a) && !textValue(b)) return binaryValue(op, a, b, check);
  if (a.type !== 'String' && b.type !== 'String')
    throw new SyntaxError('Используйте String для операций со строками.');
  if (op === '+')
    return bounded(check ? '' : makeString([a], check).value + makeString([b], check).value);
  const left = stringBytes(a),
    right = stringBytes(b);
  switch (op) {
    case '==':
      return flag(left === right);
    case '!=':
      return flag(left !== right);
    case '>':
      return flag(left > right);
    case '>=':
      return flag(left >= right);
    case '<':
      return flag(left < right);
    case '<=':
      return flag(left <= right);
    default:
      throw new SyntaxError('Операция недоступна для String.');
  }
}
const lower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
export function stringMethod(
  s: string,
  method: string,
  args: readonly ExpressionValue[],
  check = false,
): ExpressionValue {
  switch (method) {
    case 'length':
      arity(args, 0);
      return numericValue('unsigned int', s.length);
    case 'charAt':
      arity(args, 1);
      return convertValue(integer(s.charCodeAt(asIndex(args[0]!)) || 0), 'char');
    case 'substring':
      arity(args, 1, 2);
      return bounded(s.substring(asIndex(args[0]!), args[1] && asIndex(args[1])));
    case 'startsWith':
      arity(args, 1, 2);
      return flag(s.startsWith(stringBytes(args[0]!), args[1] && asIndex(args[1])));
    case 'endsWith':
      arity(args, 1);
      return flag(s.endsWith(stringBytes(args[0]!)));
    case 'equals':
      arity(args, 1);
      return flag(s === stringBytes(args[0]!));
    case 'equalsIgnoreCase':
      arity(args, 1);
      return flag(lower(s) === lower(stringBytes(args[0]!)));
    case 'indexOf':
      arity(args, 1, 2);
      return integer(s.indexOf(charOrString(args[0]!), args[1] && asIndex(args[1])));
    case 'toInt': {
      arity(args, 0);
      const n = Number.parseInt(s, 10) || 0;
      return numericValue('long', Math.max(-2147483648, Math.min(2147483647, n)));
    }
    case 'toFloat':
      arity(args, 0);
      return numericValue('float', check ? 0 : Number.parseFloat(s) || 0);
    default:
      throw new SyntaxError('Неизвестный метод String.' + method + '().');
  }
}

export function setText(
  scopes: ArduinoScope[],
  name: string,
  value: ExpressionValue,
  check: boolean,
): void {
  const binding = bindingFor(scopes, name);
  if (binding.type !== 'String' || binding.constant)
    throw new SyntaxError('Требуется изменяемый String.');
  const bytes = stringBytes(value);
  if (check) return;
  for (let i = scopes.length - 1; i >= 0; i--) {
    if (scopes[i]!.has(name)) {
      scopes[i]!.set(name, { ...binding, value: bytes });
      return;
    }
  }
}

export function mutateString(
  statement: string,
  scopes: ArduinoScope[],
  check: boolean,
  evaluate: (arg: string) => ExpressionValue,
): boolean {
  const match =
    /^([A-Za-z_]\w*)\s*\.\s*(trim|toUpperCase|toLowerCase|replace|remove|concat)\s*\(([\s\S]*)\)$/.exec(
      statement,
    );
  if (!match) return false;
  const name = match[1]!;
  const binding = bindingFor(scopes, name);
  if (binding.type !== 'String') throw new SyntaxError('Метод требует String.');
  const args = splitArduinoSerialArguments(match[3]!).map(evaluate);
  let s = binding.value;
  switch (match[2]) {
    case 'trim':
      arity(args, 0);
      s = s.replace(/^[ \t-\r]+|[ \t-\r]+$/g, '');
      break;
    case 'toUpperCase':
      arity(args, 0);
      s = s.replace(/[a-z]/g, (c) => c.toUpperCase());
      break;
    case 'toLowerCase':
      arity(args, 0);
      s = lower(s);
      break;
    case 'concat':
      arity(args, 1);
      s += makeString(args, check).value;
      break;
    case 'remove': {
      arity(args, 1, 2);
      const start = asIndex(args[0]!);
      s = s.slice(0, start) + (args[1] ? s.slice(start + asIndex(args[1])) : '');
      break;
    }
    case 'replace': {
      arity(args, 2);
      const from = charOrString(args[0]!),
        to = charOrString(args[1]!);
      if (!from || check) break;
      const parts = s.split(from);
      if (s.length + (parts.length - 1) * (to.length - from.length) > STRING_BYTE_LIMIT)
        throw new ArduinoArithmeticError('Слишком длинная строка.');
      s = parts.join(to);
      break;
    }
  }
  setText(scopes, name, bounded(s), check);
  return true;
}
