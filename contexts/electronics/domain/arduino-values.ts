import { captureDeviceModelDefinition } from './models/device-model.js';

/** Uno / ATmega328P, Arduino AVR Boards 1.8.6 (GNU++11, AVR GCC 7.3).
 * Signed overflow and non-finite results are explicit simulation faults, not UB emulation.
 */
export type ArduinoNumericType =
  'bool' | 'char' | 'byte' | 'int' | 'unsigned int' | 'long' | 'unsigned long' | 'float' | 'double';
export interface ArduinoValue {
  readonly type: ArduinoNumericType;
  readonly value: number;
}
export const STRING_BYTE_LIMIT = 1024;
// Bound both allocation and imported continuations before materializing any cells.
export const ARRAY_CELL_LIMIT = 2048;
export interface ArduinoArray {
  readonly dimensions: readonly number[];
  readonly values: readonly (number | null)[];
}
export function isByteString(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= STRING_BYTE_LIMIT && !/[\u0100-\uffff]/.test(value)
  );
}
export type ArduinoBinding =
  | {
      readonly type: 'String';
      readonly constant: boolean;
      readonly value: string;
    }
  | {
      readonly type: ArduinoNumericType;
      readonly constant: boolean;
      readonly value: number | null;
      readonly array?: ArduinoArray;
    };
export type ArduinoScope = Map<string, ArduinoBinding>;
export type ArduinoScopeSnapshot = Readonly<Record<string, ArduinoBinding>>;

export class ArduinoArithmeticError extends Error {}

const integerProfile = (bits: number, signed: boolean) => {
  const range = 2 ** bits;
  return Object.freeze({
    bits,
    signed,
    range,
    minimum: signed ? -range / 2 : 0,
    maximum: signed ? range / 2 - 1 : range - 1,
  });
};
const integers = Object.freeze({
  bool: integerProfile(1, false),
  char: integerProfile(8, true),
  byte: integerProfile(8, false),
  int: integerProfile(16, true),
  'unsigned int': integerProfile(16, false),
  long: integerProfile(32, true),
  'unsigned long': integerProfile(32, false),
});
export const ARDUINO_NUMERIC_TYPES: readonly ArduinoNumericType[] = [
  ...(Object.keys(integers) as Array<keyof typeof integers>),
  'float',
  'double',
];

const numericTypesDefinitionIsOriginal = captureDeviceModelDefinition(ARDUINO_NUMERIC_TYPES);

/** Package-internal admission; the public array and ordinary runtime validation stay live. */
export function arduinoNumericTypesHaveOriginalDefinition(): boolean {
  return numericTypesDefinitionIsOriginal();
}

const floating = (type: ArduinoNumericType): boolean => type === 'float' || type === 'double';
export const zeroValue = (type: ArduinoNumericType = 'int'): ArduinoValue => ({ type, value: 0 });

function numericNumber(type: ArduinoNumericType, value: number): number {
  const result = floating(type) ? Math.fround(value) : value;
  if (!Number.isFinite(result))
    throw new ArduinoArithmeticError('Результат вычисления не является конечным числом.');
  return Object.is(result, -0) ? 0 : result;
}

export function numericValue(type: ArduinoNumericType, value: number): ArduinoValue {
  return { type, value: numericNumber(type, value) };
}

function convertedNumber(value: ArduinoValue, type: ArduinoNumericType): number {
  if (type === 'bool') return numericNumber(type, Number(value.value !== 0));
  if (floating(type)) return numericNumber(type, value.value);
  const {
    bits,
    signed,
    range = 2 ** bits,
    minimum = signed ? -range / 2 : 0,
    maximum = signed ? range / 2 - 1 : range - 1,
  } = integers[type as keyof typeof integers];
  const result = Math.trunc(value.value);
  // Float-to-integer out of range is not the well-defined unsigned integer conversion.
  if (floating(value.type) && (result < minimum || result > maximum))
    throw new ArduinoArithmeticError(
      `Число вне диапазона ${type} при преобразовании из ${value.type}.`,
    );
  // Every in-range truncated integer (at most 32 bits) is already exactly the
  // original modulo/sign-wrapped result. All other inputs keep that fallback.
  if (result >= minimum && result <= maximum) return numericNumber(type, result);
  const wrapped = ((result % range) + range) % range;
  // AVR GCC's implementation-defined signed narrowing uses the low bits.
  return numericNumber(type, signed && wrapped >= range / 2 ? wrapped - range : wrapped);
}

export function convertValue(
  value: ArduinoValue,
  type: ArduinoNumericType,
  validateOnly = false,
): ArduinoValue {
  if (validateOnly) return zeroValue(type);
  return { type, value: convertedNumber(value, type) };
}

export function promotedType(type: ArduinoNumericType): ArduinoNumericType {
  return type === 'bool' || type === 'char' || type === 'byte' ? 'int' : type;
}

export function commonType(a: ArduinoNumericType, b: ArduinoNumericType): ArduinoNumericType {
  if (a === 'double' || b === 'double') return 'double';
  if (a === 'float' || b === 'float') return 'float';
  const left = promotedType(a) as keyof typeof integers;
  const right = promotedType(b) as keyof typeof integers;
  if (left === right) return left;
  const x = integers[left],
    y = integers[right];
  if (x.bits === y.bits) return x.signed ? right : left;
  return x.bits > y.bits ? left : right;
}

export function unaryValue(
  operator: string,
  operand: ArduinoValue,
  validateOnly = false,
): ArduinoValue {
  if (operator === '!')
    return validateOnly ? zeroValue('bool') : numericValue('bool', Number(!operand.value));
  const value = convertValue(operand, promotedType(operand.type), validateOnly);
  return operator === '+' ? value : binaryValue('-', zeroValue(value.type), value, validateOnly);
}

export function binaryValue(
  operator: string,
  a: ArduinoValue,
  b: ArduinoValue,
  validateOnly = false,
): ArduinoValue {
  const type = commonType(a.type, b.type);
  const comparison = ['==', '!=', '<', '<=', '>', '>='].includes(operator);
  if (operator === '%' && floating(type))
    throw new SyntaxError('Остаток % требует целочисленных операндов.');
  if (validateOnly) return zeroValue(comparison ? 'bool' : type);
  const left = convertedNumber(a, type),
    right = convertedNumber(b, type);
  if (comparison) {
    const result =
      operator === '=='
        ? left === right
        : operator === '!='
          ? left !== right
          : operator === '<'
            ? left < right
            : operator === '<='
              ? left <= right
              : operator === '>'
                ? left > right
                : left >= right;
    return numericValue('bool', Number(result));
  }
  if ((operator === '/' || operator === '%') && right === 0)
    throw new ArduinoArithmeticError('Деление или остаток от деления на ноль.');
  if (floating(type)) {
    return numericValue(
      type,
      operator === '+'
        ? left + right
        : operator === '-'
          ? left - right
          : operator === '*'
            ? left * right
            : left / right,
    );
  }
  // Exact intermediate multiplication also for uint32: JS number loses low bits above 2^53.
  const x = BigInt(left),
    y = BigInt(right);
  const result =
    operator === '+'
      ? x + y
      : operator === '-'
        ? x - y
        : operator === '*'
          ? x * y
          : operator === '/'
            ? x / y
            : x % y;
  const { bits, signed } = integers[type as keyof typeof integers];
  if (signed) {
    const minimum = -(2n ** BigInt(bits - 1)),
      maximum = -minimum - 1n;
    if (
      result < minimum ||
      result > maximum ||
      ((operator === '/' || operator === '%') && x === minimum && y === -1n)
    )
      throw new ArduinoArithmeticError(`Переполнение знакового ${type} в операции ${operator}.`);
    return numericValue(type, Number(result));
  }
  return numericValue(type, Number(BigInt.asUintN(bits, result)));
}

export function parseNumericLiteral(literal: string): ArduinoValue {
  const real = /^(?:(?:\d+\.\d*|\.\d+)(?:e[+-]?\d+)?|\d+e[+-]?\d+)(f|l)?$/i.exec(literal);
  if (real) {
    if (real[1]?.toLowerCase() === 'l')
      throw new SyntaxError('long double пока не поддерживается.');
    return numericValue(
      real[1] ? 'float' : 'double',
      Number(real[1] ? literal.slice(0, -1) : literal),
    );
  }
  const integer = /^(0[xX][\da-fA-F]+|0[bB][01]+|0[0-7]*|[1-9]\d*)(u|l|ul|lu)?$/i.exec(literal);
  if (!integer) throw new SyntaxError(`Недопустимый числовой литерал «${literal}».`);
  const digits = integer[1]!,
    suffix = integer[2]?.toLowerCase() ?? '';
  const decimal = !digits.startsWith('0');
  const value =
    digits.length > 1 && /^0[0-7]+$/.test(digits) ? Number.parseInt(digits, 8) : Number(digits);
  const candidates: ArduinoNumericType[] = suffix.includes('u')
    ? suffix.includes('l')
      ? ['unsigned long']
      : ['unsigned int', 'unsigned long']
    : suffix.includes('l')
      ? decimal
        ? ['long']
        : ['long', 'unsigned long']
      : decimal
        ? ['int', 'long']
        : ['int', 'unsigned int', 'long', 'unsigned long'];
  for (const type of candidates) {
    const { bits, signed } = integers[type as keyof typeof integers];
    if (value <= 2 ** (bits - Number(signed)) - 1) return numericValue(type, value);
  }
  throw new SyntaxError(`Литерал «${literal}» требует неподдерживаемого 64-битного типа.`);
}

export function bindingFor(scopes: readonly ArduinoScope[], name: string): ArduinoBinding {
  for (let index = scopes.length - 1; index >= 0; index--) {
    const binding = scopes[index]!.get(name);
    if (binding) return binding;
  }
  throw new SyntaxError(`Переменная «${name}» не объявлена в этой области.`);
}

function arrayOffset(
  name: string,
  array: ArduinoArray | undefined,
  indices: readonly ArduinoValue[] | undefined,
  check: boolean,
): number {
  if (!array || !indices || indices.length !== array.dimensions.length)
    throw new SyntaxError(`Неверное число индексов для «${name}».`);
  let offset = 0;
  for (let i = 0; i < indices.length; i++) {
    const index = indices[i]!;
    const size = array.dimensions[i]!;
    if (floating(index.type)) throw new SyntaxError('Индекс массива должен быть целым числом.');
    if (!check && (index.value < 0 || index.value >= size))
      throw new ArduinoArithmeticError(
        `Индекс ${index.value} вне границ массива «${name}» (0…${size - 1}).`,
      );
    offset = offset * size + index.value;
  }
  return offset;
}

export function readBinding(
  scopes: readonly ArduinoScope[],
  name: string,
  validateOnly: boolean,
  indices?: readonly ArduinoValue[],
): ArduinoValue {
  const binding = bindingFor(scopes, name);
  if (binding.type === 'String') throw new SyntaxError('Ожидалось число вместо String.');
  if (binding.array || indices) {
    const offset = arrayOffset(name, binding.array, indices, validateOnly);
    if (validateOnly) return zeroValue(binding.type);
    const value = binding.array!.values[offset];
    if (value == null)
      throw new ArduinoArithmeticError(`Элемент массива «${name}» прочитан до присваивания.`);
    return numericValue(binding.type, value);
  }
  if (validateOnly) return zeroValue(binding.type);
  if (binding.value === null)
    throw new ArduinoArithmeticError(`Переменная «${name}» прочитана до присваивания.`);
  return numericValue(binding.type, binding.value);
}

export function assignBinding(
  scopes: readonly ArduinoScope[],
  name: string,
  value: ArduinoValue,
  validateOnly: boolean,
  indices?: readonly ArduinoValue[],
): void {
  const binding = bindingFor(scopes, name);
  if (binding.type === 'String') throw new SyntaxError('Нельзя записать число в String.');
  if (binding.constant) throw new SyntaxError(`Нельзя изменять const «${name}».`);
  const scope = [...scopes].reverse().find((entry) => entry.has(name))!;
  if (binding.array || indices) {
    const offset = arrayOffset(name, binding.array, indices, validateOnly);
    if (validateOnly) return;
    // A published continuation and suspended callers may retain the prior binding.
    const values = binding.array!.values.slice();
    values[offset] = convertValue(value, binding.type).value;
    scope.set(name, { ...binding, array: { dimensions: binding.array!.dimensions, values } });
    return;
  }
  scope.set(name, { ...binding, value: convertValue(value, binding.type, validateOnly).value });
}

export function serializeScopes(scopes: readonly ArduinoScope[]): readonly ArduinoScopeSnapshot[] {
  return scopes.map((scope) =>
    Object.fromEntries([...scope].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
  );
}

export function scopeNumbers(scopes: readonly ArduinoScope[]): Readonly<Record<string, number>> {
  return Object.fromEntries(
    [...new Map(scopes.flatMap((scope) => [...scope]))]
      .filter(([, binding]) => typeof binding.value === 'number')
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, binding]) => [name, binding.value as number]),
  );
}

function validArray(array: ArduinoArray, type: ArduinoNumericType, constant: boolean): boolean {
  if (!array || !Array.isArray(array.dimensions) || !Array.isArray(array.values)) return false;
  const { dimensions, values } = array;
  if (dimensions.length !== 1 && dimensions.length !== 2) return false;
  let size = 1;
  for (const n of dimensions) {
    if (!Number.isSafeInteger(n) || n < 1 || n > ARRAY_CELL_LIMIT) return false;
    size *= n;
  }
  if (size > ARRAY_CELL_LIMIT || values.length !== size) return false;
  for (const value of values) {
    if (value === null && !constant) continue;
    if (typeof value !== 'number' || !Number.isFinite(value)) return false;
    if (convertValue(numericValue(type, value), type).value !== value) return false;
  }
  return true;
}

export function validScopes(value: unknown): value is readonly ArduinoScopeSnapshot[] {
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    value.length <= 128 &&
    value.every(
      (scope) =>
        scope !== null &&
        typeof scope === 'object' &&
        !Array.isArray(scope) &&
        Object.entries(scope).every(([name, binding]) => {
          if (!/^[A-Za-z_]\w*$/.test(name) || !binding || typeof binding !== 'object') return false;
          const b = binding as ArduinoBinding;
          if (b.type === 'String')
            return !('array' in b) && typeof b.constant === 'boolean' && isByteString(b.value);
          if (!ARDUINO_NUMERIC_TYPES.includes(b.type) || typeof b.constant !== 'boolean')
            return false;
          try {
            if (b.array !== undefined)
              return b.value === null && validArray(b.array, b.type, b.constant);
            if (b.value === null) return !b.constant;
            if (!Number.isFinite(b.value)) return false;
            return convertValue(numericValue(b.type, b.value), b.type).value === b.value;
          } catch {
            return false;
          }
        }),
    )
  );
}
