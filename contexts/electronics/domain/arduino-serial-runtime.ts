import { ArduinoArithmeticError, STRING_BYTE_LIMIT, isByteString } from './arduino-values.js';

export const SERIAL_READ_METHODS = [
  'readString',
  'readStringUntil',
  'parseInt',
  'parseFloat',
] as const;
export type SerialReadMethod = (typeof SERIAL_READ_METHODS)[number];
interface SerialReadWait {
  readonly method: SerialReadMethod;
  readonly bytes: string;
  readonly stopByte?: number | undefined;
  readonly deadlineMicroseconds: number;
}

function validWait(wait: SerialReadWait): boolean {
  return (
    !!wait &&
    SERIAL_READ_METHODS.includes(wait.method) &&
    Number.isSafeInteger(wait.deadlineMicroseconds) &&
    wait.deadlineMicroseconds >= 0 &&
    isByteString(wait.bytes) &&
    (wait.method === 'readStringUntil'
      ? Number.isInteger(wait.stopByte) &&
        wait.stopByte! >= 0 &&
        wait.stopByte! <= 255 &&
        !wait.bytes.includes(String.fromCharCode(wait.stopByte!))
      : wait.stopByte === undefined) &&
    (wait.method !== 'parseInt' || /^-?\d*$/.test(wait.bytes)) &&
    (wait.method !== 'parseFloat' || /^-?\d*\.?\d*$/.test(wait.bytes))
  );
}

export const ARDUINO_SERIAL_TX_HISTORY_LIMIT = 256 as const;
export const ARDUINO_SERIAL_TX_TEXT_LIMIT = 1024 as const;
export const ARDUINO_SERIAL_RX_BUFFER_LIMIT = 256 as const;
export const ARDUINO_SERIAL_RX_INGRESS_TEXT_LIMIT = 1024 as const;
const MAX_BAUD_RATE = 4_294_967_295;

interface ArduinoSerialTxEntry {
  readonly sequence: number;
  readonly atMicroseconds: number;
  readonly text: string;
}

interface ArduinoSerialRxEntry {
  readonly sequence: number;
  readonly atMicroseconds: number;
  readonly byte: number;
}

export interface ArduinoSerialState {
  readonly version: 1;
  readonly begun: boolean;
  readonly timeoutMs?: number | undefined;
  readonly wait?: SerialReadWait | undefined;
  readonly baudRate?: number | undefined;
  readonly nextTxSequence: number;
  /** Incomplete UTF-8 suffix from one or more byte-sized Serial.print calls. */
  readonly txPrefix?: string | undefined;
  readonly tx: readonly ArduinoSerialTxEntry[];
  readonly nextRxSequence?: number | undefined;
  readonly rx?: readonly ArduinoSerialRxEntry[] | undefined;
}

export function initialArduinoSerialState(): ArduinoSerialState {
  return { version: 1, begun: false, nextTxSequence: 0, tx: [], nextRxSequence: 0, rx: [] };
}

export function isArduinoSerialState(value: unknown): value is ArduinoSerialState {
  if (!value || typeof value !== 'object') return false;
  const state = value as Partial<ArduinoSerialState>;
  if (
    state.version !== 1 ||
    (state.timeoutMs !== undefined &&
      (!Number.isSafeInteger(state.timeoutMs) ||
        state.timeoutMs < 0 ||
        state.timeoutMs > 0xffffffff)) ||
    (state.wait !== undefined && !validWait(state.wait)) ||
    (state.txPrefix !== undefined &&
      (typeof state.txPrefix !== 'string' ||
        !/^(?:[\xc2-\xdf]|[\xe0-\xef][\x80-\xbf]?|[\xf0-\xf4][\x80-\xbf]{0,2})$/.test(
          state.txPrefix,
        ))) ||
    typeof state.begun !== 'boolean' ||
    !Number.isSafeInteger(state.nextTxSequence) ||
    (state.nextTxSequence ?? -1) < 0 ||
    !Array.isArray(state.tx) ||
    state.tx.length > ARDUINO_SERIAL_TX_HISTORY_LIMIT
  )
    return false;
  if (
    state.begun !== (state.baudRate !== undefined) ||
    (state.baudRate !== undefined &&
      (!Number.isSafeInteger(state.baudRate) ||
        state.baudRate <= 0 ||
        state.baudRate > MAX_BAUD_RATE))
  )
    return false;
  const txValid = state.tx.every(
    (entry, index) =>
      entry !== null &&
      typeof entry === 'object' &&
      Number.isSafeInteger(entry.sequence) &&
      entry.sequence >= 0 &&
      entry.sequence < state.nextTxSequence! &&
      (index === 0 || entry.sequence > state.tx![index - 1]!.sequence) &&
      Number.isSafeInteger(entry.atMicroseconds) &&
      entry.atMicroseconds >= 0 &&
      (index === 0 || entry.atMicroseconds >= state.tx![index - 1]!.atMicroseconds) &&
      typeof entry.text === 'string' &&
      entry.text.length <= ARDUINO_SERIAL_TX_TEXT_LIMIT,
  );
  if (!txValid) return false;

  const hasRx = state.rx !== undefined || state.nextRxSequence !== undefined;
  if (!hasRx) return true;
  if (
    !Array.isArray(state.rx) ||
    state.rx.length > ARDUINO_SERIAL_RX_BUFFER_LIMIT ||
    !Number.isSafeInteger(state.nextRxSequence) ||
    (state.nextRxSequence ?? -1) < 0
  )
    return false;
  return state.rx.every(
    (entry, index) =>
      entry !== null &&
      typeof entry === 'object' &&
      Number.isSafeInteger(entry.sequence) &&
      entry.sequence >= 0 &&
      entry.sequence < state.nextRxSequence! &&
      (index === 0 || entry.sequence > state.rx![index - 1]!.sequence) &&
      Number.isSafeInteger(entry.atMicroseconds) &&
      entry.atMicroseconds >= 0 &&
      (index === 0 || entry.atMicroseconds >= state.rx![index - 1]!.atMicroseconds) &&
      Number.isInteger(entry.byte) &&
      entry.byte >= 0 &&
      entry.byte <= 255,
  );
}

export function beginArduinoSerial(
  state: ArduinoSerialState,
  baudRate: number,
): ArduinoSerialState {
  if (!isArduinoSerialState(state)) throw new TypeError('Invalid Arduino Serial state.');
  if (!Number.isSafeInteger(baudRate) || baudRate <= 0 || baudRate > MAX_BAUD_RATE)
    throw new RangeError('Serial.begin() baud rate must be a positive unsigned long.');
  return { ...state, begun: true, baudRate };
}

export function formatArduinoSerialNumber(value: number): string {
  if (!Number.isFinite(value)) throw new RangeError('Serial output must be finite.');
  return Object.is(value, -0) ? '0' : String(value);
}

export function appendArduinoSerialTx(
  state: ArduinoSerialState,
  atMicroseconds: number,
  text: string,
  newline = false,
): ArduinoSerialState {
  if (!isArduinoSerialState(state)) throw new TypeError('Invalid Arduino Serial state.');
  if (!Number.isSafeInteger(atMicroseconds) || atMicroseconds < 0)
    throw new RangeError('Serial TX timestamp must be a non-negative canonical microsecond.');
  if (!state.begun) return state;

  if (state.txPrefix && (text || newline)) {
    text = '\ufffd' + text;
    state = { ...state, txPrefix: undefined };
  }
  const payload = newline
    ? `${text.slice(0, ARDUINO_SERIAL_TX_TEXT_LIMIT - 1)}\n`
    : text.slice(0, ARDUINO_SERIAL_TX_TEXT_LIMIT);
  const entry: ArduinoSerialTxEntry = {
    sequence: state.nextTxSequence,
    atMicroseconds,
    text: payload,
  };
  const tx = [...state.tx, entry];
  if (tx.length > ARDUINO_SERIAL_TX_HISTORY_LIMIT)
    tx.splice(0, tx.length - ARDUINO_SERIAL_TX_HISTORY_LIMIT);
  return { ...state, nextTxSequence: state.nextTxSequence + 1, tx };
}

const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

export function appendArduinoSerialBytes(
  state: ArduinoSerialState,
  atMicroseconds: number,
  bytes: string,
  newline: boolean,
): ArduinoSerialState {
  if (!isArduinoSerialState(state)) throw new TypeError('Invalid Arduino Serial state.');
  if (!state.begun) return state;
  const all = (state.txPrefix ?? '') + bytes;
  // Only a trailing incomplete code point can be completed by the next print.
  const prefix = newline
    ? ''
    : (/(?:[\xc2-\xdf]|[\xe0-\xef][\x80-\xbf]?|[\xf0-\xf4][\x80-\xbf]{0,2})$/.exec(all)?.[0] ?? '');
  const complete = all.slice(0, all.length - prefix.length);
  const text = decoder.decode(Uint8Array.from(complete, (c) => c.charCodeAt(0)));
  const current = state.txPrefix ? { ...state, txPrefix: undefined } : state;
  const next =
    prefix && !text ? current : appendArduinoSerialTx(current, atMicroseconds, text, newline);
  return prefix ? { ...next, txPrefix: prefix } : next;
}

function utf8Bytes(text: string): readonly number[] {
  const bytes: number[] = [];
  for (const character of text) {
    const codePoint = character.codePointAt(0)!;
    if (codePoint <= 0x7f) bytes.push(codePoint);
    else if (codePoint <= 0x7ff) {
      bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
    } else if (codePoint <= 0xffff) {
      bytes.push(
        0xe0 | (codePoint >> 12),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    } else {
      bytes.push(
        0xf0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    }
  }
  return bytes;
}

export function enqueueArduinoSerialRx(
  state: ArduinoSerialState,
  atMicroseconds: number,
  payload: string,
): ArduinoSerialState {
  if (!isArduinoSerialState(state)) throw new TypeError('Invalid Arduino Serial state.');
  if (!Number.isSafeInteger(atMicroseconds) || atMicroseconds < 0)
    throw new RangeError('Serial RX timestamp must be a non-negative canonical microsecond.');
  if (payload.length > ARDUINO_SERIAL_RX_INGRESS_TEXT_LIMIT)
    throw new RangeError('Serial RX payload exceeds the bounded ingress size.');
  if (!state.begun) return state;

  const rx = [...(state.rx ?? [])];
  let nextRxSequence = state.nextRxSequence ?? 0;
  const capacity = ARDUINO_SERIAL_RX_BUFFER_LIMIT - rx.length;
  for (const byte of utf8Bytes(payload).slice(0, capacity)) {
    rx.push({ sequence: nextRxSequence, atMicroseconds, byte });
    nextRxSequence += 1;
  }
  return { ...state, nextRxSequence, rx };
}

/** Arduino Stream renews its timeout per byte. A blocked read yields the
 * interpreter until the next RX event or its virtual deadline. No host timer. */
export function advanceArduinoSerialRead(
  state: ArduinoSerialState,
  method: SerialReadMethod,
  stopByte: number | undefined,
  now: number,
  ceiling: number,
): { state: ArduinoSerialState; bytes: string; wakeAt?: number } {
  const wait = state.wait;
  if (wait && (wait.method !== method || wait.stopByte !== stopByte))
    throw new SyntaxError('Изменились параметры ожидающего чтения Serial.');
  const timeout = (state.timeoutMs ?? 1000) * 1000;
  let deadline = wait?.deadlineMicroseconds ?? Math.min(ceiling, now + timeout);
  const number = method === 'parseInt' || method === 'parseFloat';
  const rx = state.rx ?? [];
  let bytes = wait?.bytes ?? '';
  let used = 0;
  let complete = false;
  while (state.begun && used < rx.length) {
    const entry = rx[used]!;
    if (entry.atMicroseconds > now || entry.atMicroseconds > deadline) break;
    const c = String.fromCharCode(entry.byte);
    if (number) {
      const digit = entry.byte >= 48 && entry.byte <= 57;
      const sign = !bytes && c === '-';
      const dot = method === 'parseFloat' && c === '.' && !bytes.includes('.');
      if (!digit && !sign && !dot) {
        if (bytes) {
          complete = true;
          break; // Leave the first separator for peek/read.
        }
        used++;
        deadline = Math.min(ceiling, now + timeout);
        continue;
      }
    }
    used++;
    if (entry.byte === stopByte) {
      complete = true;
      break;
    }
    if (bytes.length >= STRING_BYTE_LIMIT)
      throw new ArduinoArithmeticError('Превышен лимит чтения Serial.');
    bytes += c;
    deadline = Math.min(ceiling, now + timeout);
  }
  const next = { ...state, rx: rx.slice(used), wait: undefined };
  if (complete || now >= deadline) return { state: next, bytes };
  const wakeAt = Math.min(
    deadline,
    state.begun ? (rx[used]?.atMicroseconds ?? deadline) : deadline,
  );
  return {
    state: { ...next, wait: { method, bytes, stopByte, deadlineMicroseconds: deadline } },
    bytes,
    wakeAt,
  };
}

export function arduinoSerialAvailable(
  state: ArduinoSerialState | undefined,
  atMicroseconds = Infinity,
): number {
  if (!state?.begun || !state.rx) return 0;
  const future = state.rx.findIndex((entry) => entry.atMicroseconds > atMicroseconds);
  return future < 0 ? state.rx.length : future;
}

export function readArduinoSerial(
  state: ArduinoSerialState | undefined,
  atMicroseconds = Infinity,
): {
  readonly state: ArduinoSerialState | undefined;
  readonly value: number;
} {
  if (!state?.begun) return { state, value: -1 };
  if (!isArduinoSerialState(state)) throw new TypeError('Invalid Arduino Serial state.');
  const rx = state.rx ?? [];
  if (!rx.length || rx[0]!.atMicroseconds > atMicroseconds) return { state, value: -1 };
  return { state: { ...state, rx: rx.slice(1) }, value: rx[0]!.byte };
}

export function splitArduinoSerialArguments(source: string): readonly string[] {
  if (!source.trim()) return [];
  const parts: string[] = [];
  let start = 0;
  let depth = 0;
  let quote = '';
  let escaped = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index] ?? '';
    if (quote) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === quote) quote = '';
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === '(') depth += 1;
    else if (character === ')') depth -= 1;
    else if (character === ',' && depth === 0) {
      parts.push(source.slice(start, index).trim());
      start = index + 1;
    }
  }
  if (quote || depth !== 0) throw new SyntaxError('Malformed Serial argument list.');
  parts.push(source.slice(start).trim());
  if (parts.some((part) => part.length === 0)) throw new SyntaxError('Empty Serial argument.');
  return parts;
}

export function parseArduinoSerialStringLiteral(source: string): string | null {
  const value = source.trim();
  if (!value.startsWith('"')) return null;
  if (value.length < 2 || !value.endsWith('"'))
    throw new SyntaxError('Serial string literal must have a closing quote.');
  let result = '';
  for (let index = 1; index < value.length - 1; index += 1) {
    const character = value[index] ?? '';
    if (character !== '\\') {
      result += character;
      continue;
    }
    const escaped = value[++index];
    if (escaped === undefined) throw new SyntaxError('Incomplete escape in Serial string literal.');
    const replacements: Readonly<Record<string, string>> = {
      n: '\n',
      r: '\r',
      t: '\t',
      '"': '"',
      "'": "'",
      '\\': '\\',
    };
    if (!Object.hasOwn(replacements, escaped))
      throw new SyntaxError(`Unsupported escape \\${escaped} in Serial string literal.`);
    result += replacements[escaped]!;
  }
  return result;
}
