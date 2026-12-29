import type { ArduinoNumericType } from './arduino-values.js';

export interface ArduinoFunctionParameter {
  readonly name: string;
  readonly type: ArduinoNumericType;
  readonly constant: boolean;
}

export interface ArduinoVoidFunction {
  readonly name: string;
  readonly parameters: readonly ArduinoFunctionParameter[];
  readonly body: string;
  readonly bodyOffset: number;
  readonly line: number;
}

export interface ArduinoFunctionMessage {
  readonly message: string;
  readonly start: number;
  readonly length: number;
}

const BUILTINS = new Set(
  'pinmode digitalwrite analogwrite digitalread analogread delay delaymicroseconds millis micros tone notone pulsein readultrasoniccm map constrain abs min max random randomseed digitalpintointerrupt attachinterrupt detachinterrupt interrupts nointerrupts'.split(
    ' ',
  ),
);
const ULTRASONIC = `float readUltrasonicCm(int triggerPin, int echoPin) {
pinMode(triggerPin, OUTPUT); digitalWrite(triggerPin, LOW); delayMicroseconds(2);
digitalWrite(triggerPin, HIGH); delayMicroseconds(10); digitalWrite(triggerPin, LOW);
pinMode(echoPin, INPUT); return pulseIn(echoPin, HIGH) * 0.01723; }`;
const compact = (text: string) => text.replace(/\s+/g, '');
const KEYWORDS = new Set(
  'alignas alignof and and_eq asm auto bitand bitor bool break case catch char char16_t char32_t class compl const constexpr const_cast continue decltype default delete do double dynamic_cast else enum explicit export extern false float for friend goto if inline int long mutable namespace new noexcept not not_eq nullptr operator or or_eq private protected public register reinterpret_cast return short signed sizeof static static_assert static_cast struct switch template this thread_local throw true try typedef typeid typename union unsigned using virtual void volatile wchar_t while xor xor_eq boolean byte'.split(
    ' ',
  ),
);

export function reservedArduinoFunctionIdentifier(name: string): boolean {
  return (
    KEYWORDS.has(name) ||
    /^(?:HIGH|LOW|INPUT|OUTPUT|INPUT_PULLUP|LED_BUILTIN|CHANGE|RISING|FALLING|Timer1|Serial|Servo|A[0-5]|D\d{1,2})$/.test(
      name,
    )
  );
}

/** Preserve offsets while hiding braces/declarations inside comments or string literals. */
export function maskArduinoFunctionSyntax(source: string): string {
  let out = '';
  let quote = '';
  let comment = '';
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    const next = source[i + 1];
    if (comment) {
      out += c === '\n' ? '\n' : ' ';
      if (comment === 'line' && c === '\n') comment = '';
      else if (comment === 'block' && c === '*' && next === '/') {
        out += ' ';
        i++;
        comment = '';
      }
    } else if (quote) {
      out += c === '\n' ? '\n' : ' ';
      if (c === '\\' && next !== undefined) {
        out += next === '\n' ? '\n' : ' ';
        i++;
      } else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") {
      quote = c;
      out += ' ';
    } else if (c === '/' && (next === '/' || next === '*')) {
      comment = next === '/' ? 'line' : 'block';
      out += '  ';
      i++;
    } else out += c;
  }
  return out.replace(/^[\t ]*#[^\r\n]*/gm, (line) => ' '.repeat(line.length));
}

function parameters(text: string, prototype: boolean): readonly ArduinoFunctionParameter[] | null {
  if (!text.trim() || text.trim() === 'void') return [];
  const result: ArduinoFunctionParameter[] = [];
  for (const part of text.split(',')) {
    const match =
      /^(const\s+)?(unsigned\s+long|unsigned\s+int|int|long|float|double|bool|boolean|byte|char)(?:\s+([A-Za-z_]\w*))?$/.exec(
        part.trim(),
      );
    if (
      !match ||
      (!prototype && !match[3]) ||
      (match[3] &&
        (reservedArduinoFunctionIdentifier(match[3]) || result.some((p) => p.name === match[3])))
    )
      return null;
    const type = match[2]!.replace(/\s+/g, ' ');
    result.push({
      name: match[3] ?? `parameter${result.length}`,
      type: (type === 'boolean' ? 'bool' : type) as ArduinoNumericType,
      constant: Boolean(match[1]),
    });
  }
  return result;
}

/** The sole existing generated numeric helper is admitted by its complete verified body. */
export function parseArduinoVoidFunctions(source: string): {
  readonly functions: readonly ArduinoVoidFunction[];
  readonly messages: readonly ArduinoFunctionMessage[];
} {
  const clean = maskArduinoFunctionSyntax(source);
  const found = new Map<string, ArduinoVoidFunction>();
  const signatures = new Map<string, readonly ArduinoFunctionParameter[]>();
  const messages: ArduinoFunctionMessage[] = [];
  let start = 0;
  const add = (message: string, offset: number, length: number) =>
    messages.push({ message, start: offset, length: Math.max(1, length) });
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (c !== ';' && c !== '{') continue;
    const prefix = clean.slice(start, i);
    const header = /([A-Za-z_]\w*)\s*\(([\s\S]*)\)\s*$/.exec(prefix);
    let end = i;
    if (c === '{') {
      let depth = 1;
      for (end = i + 1; end < clean.length; end++) {
        if (clean[end] === '{') depth++;
        if (clean[end] === '}' && --depth === 0) break;
      }
      if (end >= clean.length) {
        // The existing structural validator owns unterminated-brace diagnostics.
        break;
      }
    }
    if (header) {
      const name = header[1]!;
      const returns = prefix.slice(0, header.index).trim();
      // An initializer or ordinary top-level statement is not a prototype.
      if (returns && !/[=;()]/.test(returns) && name !== 'setup' && name !== 'loop') {
        const offset = start + header.index;
        const rawDefinition = clean.slice(start, end + 1).trim();
        if (
          c === '{' &&
          name === 'readUltrasonicCm' &&
          compact(rawDefinition) === compact(ULTRASONIC)
        ) {
          start = end + 1;
          i = end;
          continue;
        }
        const params = parameters(header[2]!, c === ';');
        if (returns !== 'void')
          add(
            `Функция ${name}(): поддерживаются функции void без возвращаемого значения.`,
            offset,
            name.length,
          );
        else if (reservedArduinoFunctionIdentifier(name) || BUILTINS.has(name.toLowerCase()))
          add(`Имя функции ${name}() зарезервировано.`, offset, name.length);
        else if (!params)
          add(
            `Функция ${name}(): нужны именованные скалярные параметры без ссылок, указателей и значений по умолчанию.`,
            offset,
            name.length,
          );
        else {
          const prior = signatures.get(name);
          if (
            prior &&
            (prior.length !== params.length || prior.some((p, n) => p.type !== params[n]!.type))
          )
            add(`Несовместимые объявления функции ${name}().`, offset, name.length);
          else {
            signatures.set(name, params);
            if (c === '{') {
              if (found.has(name))
                add(`Повторное определение функции ${name}().`, offset, name.length);
              else
                found.set(name, {
                  name,
                  parameters: params,
                  body: source.slice(i + 1, end),
                  bodyOffset: i + 1,
                  line: 1 + (source.slice(0, i + 1).match(/\n/g)?.length ?? 0),
                });
            }
          }
        }
      }
    }
    start = end + 1;
    i = end;
  }
  for (const name of signatures.keys())
    if (!found.has(name)) add(`Функция ${name}() объявлена, но не определена.`, 0, name.length);
  if (found.size > 128) add('Слишком много функций Arduino (не более 128).', 0, 1);
  return { functions: [...found.values()].slice(0, 128), messages };
}

// Uno INT0 / INT1 and a periodic TimerOne adapter. Only values travel in
// checkpoints. Callback names are resolved against the compiled sketch.
type ExternalLine = {
  pin: 'd2' | 'd3';
  mode: number;
  handler: string;
  high: boolean;
  pending: boolean;
};
type PeriodicTimer = {
  period: number;
  next: number | null;
  handler: string | null;
  pending: boolean;
};
export interface ArduinoInterruptState {
  enabled: boolean;
  external: ExternalLine[];
  timer: PeriodicTimer | null;
  // Absolute foreground wake during delay, separate from the next IRQ wake.
  parkedUntilUs: number | null;
  eligibleAtUs: number;
}

export function validArduinoInterrupts(
  state: ArduinoInterruptState,
  handlers: readonly string[],
  maxTime: number,
): boolean {
  const validTime = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= maxTime;
  const timer = state?.timer;
  return (
    !!state &&
    typeof state.enabled === 'boolean' &&
    validTime(state.eligibleAtUs) &&
    (state.parkedUntilUs === null || validTime(state.parkedUntilUs)) &&
    Array.isArray(state.external) &&
    state.external.length <= 2 &&
    Array.from(state.external).every(
      (line, i) =>
        line &&
        (line.pin === 'd2' || line.pin === 'd3') &&
        (i === 0 || state.external[i - 1]!.pin < line.pin) &&
        Number.isInteger(line.mode) &&
        line.mode >= 0 &&
        line.mode <= 3 &&
        typeof line.high === 'boolean' &&
        typeof line.pending === 'boolean' &&
        handlers.includes(line.handler),
    ) &&
    (timer === null ||
      (!!timer &&
        Number.isSafeInteger(timer.period) &&
        timer.period > 0 &&
        timer.period <= 0xffffffff &&
        (timer.next === null ||
          (Number.isSafeInteger(timer.next) &&
            timer.next >= 0 &&
            timer.next <= maxTime + timer.period)) &&
        (timer.handler === null || handlers.includes(timer.handler)) &&
        typeof timer.pending === 'boolean' &&
        (!timer.pending || (timer.handler !== null && timer.next !== null))))
  );
}

export const interruptMode = (name: string) =>
  name === 'CHANGE' ? 1 : name === 'FALLING' ? 2 : name === 'RISING' ? 3 : undefined;

export class ArduinoInterruptController {
  readonly state: ArduinoInterruptState;
  constructor(previous?: ArduinoInterruptState) {
    this.state = previous
      ? {
          ...previous,
          external: previous.external.map((line) => ({ ...line })),
          timer: previous.timer && { ...previous.timer },
        }
      : { enabled: true, timer: null, external: [], parkedUntilUs: null, eligibleAtUs: 0 };
  }

  // At most one outstanding flag per source. Skip masked timer periods in
  // constant time and keep the original phase, including after a long delay.
  observeTimer(at: number): void {
    const t = this.state.timer;
    if (t && t.next !== null && t.next <= at) {
      t.next += (Math.floor((at - t.next) / t.period) + 1) * t.period;
      if (t.handler !== null) t.pending = true;
    }
  }

  sample(read: (pin: ExternalLine['pin']) => boolean): void {
    for (const line of this.state.external) {
      const high = read(line.pin);
      if (line.mode === 0) line.pending = !high;
      else if (line.high !== high && (line.mode === 1 || high === (line.mode === 3)))
        line.pending = true;
      line.high = high;
    }
  }

  nextWake(earliest: number): number {
    const { enabled, timer, external, eligibleAtUs } = this.state;
    if (!enabled) return Infinity;
    const pending =
      external.some((line) => line.pending || (!line.mode && !line.high)) || timer?.pending;
    return Math.max(
      earliest,
      eligibleAtUs,
      pending ? 0 : timer?.handler && timer.next !== null ? timer.next : Infinity,
    );
  }

  take(at: number): string | undefined {
    const { enabled, external, timer, eligibleAtUs } = this.state;
    if (!enabled || at < eligibleAtUs) return;
    const line = external.find((line) => line.pending);
    if (line) {
      line.pending = false;
      return line.handler;
    }
    if (timer?.pending && timer.handler) {
      timer.pending = false;
      return timer.handler;
    }
    return;
  }
}

// A function name here is a callback, never a call or an integer variable.
export function executeInterruptCommand(
  text: string,
  split: (source: string) => readonly string[],
  evaluate: (expression: string) => number,
  handler: (name: string) => void,
  read: (pin: ExternalLine['pin']) => boolean,
  now: number,
  controller?: ArduinoInterruptController,
): boolean {
  const match =
    /^(?:(Timer1)\s*\.\s*(initialize|attachInterrupt|detachInterrupt|start|stop)|(attachInterrupt|detachInterrupt|interrupts|noInterrupts))\s*\(([\s\S]*)\)$/.exec(
      text,
    );
  if (!match) return false;
  const method = match[2] ?? match[3]!;
  const args = match[4]!.trim() ? split(match[4]!) : [];
  const state = controller?.state;
  const count = (min: number, max = min) => {
    if (args.length < min || args.length > max || args.some((arg) => !arg))
      throw new SyntaxError('Неверные аргументы ' + method + '().');
  };
  if (match[1]) {
    const attach = method === 'attachInterrupt';
    if (attach) {
      count(1, 2);
      handler(args[0]!);
    } else count(0, method === 'initialize' ? 1 : 0);
    const raw = args[attach ? 1 : 0];
    const period = raw === undefined ? undefined : evaluate(raw);
    if (!state) return true;
    if (
      period !== undefined &&
      (!Number.isSafeInteger(period) || period <= 0 || period > 0xffffffff)
    )
      throw new SyntaxError('Период Timer1 должен быть целым числом от 1 до 4294967295 мкс.');
    const timer = (state.timer ??= {
      period: 1_000_000,
      handler: null,
      next: now + 1_000_000,
      pending: false,
    });
    if (method === 'initialize' || period !== undefined) timer.period = period ?? 1_000_000;
    if (method === 'initialize' || method === 'start' || period !== undefined) {
      timer.next = now + timer.period;
      timer.pending = false;
    }
    if (method === 'stop') {
      timer.next = null;
      timer.pending = false;
    }
    if (attach || method === 'detachInterrupt') {
      timer.handler = attach ? args[0]! : null;
      timer.pending = false;
    }
  } else if (method === 'interrupts' || method === 'noInterrupts') {
    count(0);
    if (state) state.enabled = method === 'interrupts';
  } else {
    const attach = method === 'attachInterrupt';
    count(attach ? 3 : 1);
    const index = evaluate(args[0]!);
    if (attach) handler(args[1]!);
    const mode = attach ? evaluate(args[2]!) : 0;
    if (!state) return true;
    if (index !== 0 && index !== 1)
      throw new SyntaxError('Uno поддерживает только INT0 (D2) и INT1 (D3).');
    if (!Number.isInteger(mode) || mode < 0 || mode > 3)
      throw new SyntaxError('Выберите LOW, CHANGE, FALLING или RISING.');
    const pin = index === 0 ? 'd2' : 'd3';
    state.external = state.external.filter((line) => line.pin !== pin);
    if (attach) {
      const high = read(pin);
      state.external.push({ pin, mode, handler: args[1]!, high, pending: mode === 0 && !high });
      state.external.sort((a, b) => (a.pin < b.pin ? -1 : 1));
    }
  }
  return true;
}
