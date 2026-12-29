import { captureDeviceModelDefinition } from './models/device-model.js';
import { analyseArduinoProgramSyntax, cachedArduinoSyntaxKey } from './arduino-program-runtime.js';
import { parseArduinoVoidFunctions } from './arduino-user-functions.js';
import { arduinoServoDeclarationNames } from './arduino-servo-runtime.js';

import {
  SUPPORTED,
  LIMITED,
  UNSUPPORTED,
  type ArduinoBlockSupport,
  type ArduinoSupportStatus,
} from './arduino-block-support.js';
export {
  ARDUINO_BLOCK_SUPPORT,
  arduinoBlockSupport,
  type ArduinoBlockType,
  type ArduinoBlockSupport,
  type ArduinoSupportStatus,
} from './arduino-block-support.js';

export interface ArduinoSourceSupportDiagnostic {
  readonly code:
    | 'preprocessor'
    | 'member-call'
    | 'unsupported-call'
    | 'unknown-call'
    | 'syntax-error'
    | 'unsupported-syntax'
    | 'bounded-text'
    | 'pwm-pins'
    | 'bounded-timing'
    | 'runtime-clock';
  readonly status: Exclude<ArduinoSupportStatus, 'supported'>;
  readonly line: number;
  readonly column: number;
  readonly start: number;
  readonly length: number;
  readonly message: string;
}

export const ARDUINO_TEXT_COMMAND_SUPPORT = {
  setup: SUPPORTED('Выполняет команды один раз после Reset.'),
  loop: SUPPORTED('Повторяет команды после setup().'),
  pinMode: SUPPORTED('Поддерживаются INPUT, INPUT_PULLUP и OUTPUT на D0–D13 и A0–A5.'),
  digitalWrite: SUPPORTED('Устанавливает цифровой уровень на D0–D13 и A0–A5.'),
  digitalRead: SUPPORTED('Считывает электрический уровень с D0–D13 и A0–A5.'),
  analogRead: SUPPORTED('Считывает A0–A5 как значение 0–1023.'),
  analogWrite: LIMITED(
    'ШИМ выдаёт импульсы 0 и 5 В на D3, D5, D6, D9, D10 и D11. На остальных цифровых выводах порог равен 128.',
  ),
  delay: SUPPORTED('Задержка управляет виртуальным временем симуляции.'),
  delayMicroseconds: SUPPORTED('Задержка управляет виртуальным временем симуляции.'),
  tone: LIMITED('Создаёт сигнал 0/5 В заданной частоты; такты таймера AVR не воспроизводятся.'),
  noTone: LIMITED('Останавливает звуковой сигнал на выводе.'),
  'Servo.h': LIMITED('Подключает встроенный адаптер Servo.'),
  'Servo.attach': LIMITED('Подключает объект Servo к выводу и запускает импульсы 50 Гц.'),
  'Servo.write': LIMITED('Задаёт угол через длительность импульса.'),
  'Servo.read': LIMITED('Возвращает заданный угол Servo.'),
  'Servo.detach': LIMITED('Отключает Servo и оставляет вывод LOW.'),
  map: SUPPORTED(
    'Целочисленный map Arduino: аргументы и результат long; деление усекается к нулю.',
  ),
  constrain: SUPPORTED('Числовое ограничение диапазона поддерживается.'),
  abs: SUPPORTED('Абсолютное значение поддерживается.'),
  min: SUPPORTED('Минимум поддерживается.'),
  max: SUPPORTED('Максимум поддерживается.'),
  millis: LIMITED('Возвращает время симуляции в миллисекундах.'),
  micros: LIMITED('Возвращает время симуляции в микросекундах.'),
  pulseIn: LIMITED('Измеряет длительность HIGH/LOW импульса.'),
  readUltrasonicCm: LIMITED(
    'Измеряет расстояние через trigger/echo; использует pinMode(), digitalWrite(), delayMicroseconds() и pulseIn().',
  ),
  random: SUPPORTED('AVR 1.8.6: повторяемая последовательность; max исключён.'),
  randomSeed: SUPPORTED('Начальное состояние random; ноль сохраняет последовательность.'),
  'Serial.begin': LIMITED('Задаёт скорость порта; побитовый сигнал UART не воспроизводится.'),
  'Serial.print': LIMITED(
    'Выводит текст или число. Для целых доступны DEC, BIN, OCT, HEX, для дробей от 0 до 9 знаков.',
  ),
  'Serial.println': LIMITED(
    'Выводит значение с переводом строки. Монитор хранит 256 последних записей.',
  ),
  'Serial.available': LIMITED('Возвращает число доступных байтов. Входной буфер вмещает 256 байт.'),
  'Serial.read': LIMITED(
    'Удаляет один байт из очереди или возвращает −1. Символ UTF-8 может занять несколько байтов.',
  ),
  'Serial.end': SUPPORTED('Закрывает порт и очищает очередь приёма.'),
  'Serial.peek': SUPPORTED('Показывает первый байт без удаления или −1 для пустого буфера.'),
  'Serial.write': LIMITED('Передаёт один байт или строку и возвращает число байтов.'),
  'Serial.setTimeout': SUPPORTED('Меняет время ожидания очередного байта в миллисекундах.'),
  'Serial.readString': LIMITED('Читает до таймаута. Строка вмещает до 1024 байт.'),
  'Serial.readStringUntil': LIMITED(
    'Читает до байта-разделителя или таймаута. Удаляет разделитель из очереди.',
  ),
  'Serial.parseInt': LIMITED('Читает целое до первого разделителя. Доступен вызов без аргументов.'),
  'Serial.parseFloat': LIMITED('Читает число с десятичной точкой. Доступен вызов без аргументов.'),
  digitalPinToInterrupt: SUPPORTED('На Uno D2 даёт 0, D3 даёт 1, другие выводы дают −1.'),
  attachInterrupt: LIMITED(
    'Для D2 и D3 поддержаны LOW, CHANGE, RISING и FALLING. Обработчик void без параметров выполняется без вложенных прерываний.',
  ),
  detachInterrupt: SUPPORTED('Отключает обработчик выбранного внешнего прерывания.'),
  interrupts: SUPPORTED('Разрешает выполнение обработчиков прерываний.'),
  noInterrupts: SUPPORTED('Приостанавливает обработчики до interrupts().'),
  'TimerOne.h': LIMITED('Подключает модель периодического таймера Timer1 без регистров AVR.'),
  'Timer1.initialize': LIMITED('Устанавливает период в микросекундах модельного времени.'),
  'Timer1.attachInterrupt': LIMITED('Вызывает функцию void без параметров каждый период таймера.'),
  'Timer1.detachInterrupt': LIMITED('Снимает обработчик периодического таймера.'),
  'Timer1.start': LIMITED('Запускает новый период таймера.'),
  'Timer1.stop': LIMITED('Останавливает периодический таймер.'),
  RISING: SUPPORTED('Переход с LOW на HIGH.'),
  FALLING: SUPPORTED('Переход с HIGH на LOW.'),
  CHANGE: SUPPORTED('Любое изменение уровня.'),
  HIGH: SUPPORTED('Высокий логический уровень поддерживается.'),
  LOW: SUPPORTED('Низкий логический уровень поддерживается.'),
  INPUT: SUPPORTED('Режим цифрового входа поддерживается.'),
  INPUT_PULLUP: SUPPORTED('Внутренняя подтяжка моделируется как 20 кОм.'),
  OUTPUT: SUPPORTED('Режим цифрового выхода поддерживается.'),
  LED_BUILTIN: SUPPORTED('Соответствует цифровому выводу D13.'),
} as const satisfies Readonly<Record<string, ArduinoBlockSupport>>;

export type ArduinoTextCommand = keyof typeof ARDUINO_TEXT_COMMAND_SUPPORT;

export const originalTextCommandTable = captureDeviceModelDefinition(ARDUINO_TEXT_COMMAND_SUPPORT);

// A private display request may retain its source analysis across worker
// slices. The public command table is mutable, even inside an existing entry.
const serialDefinitions = (
  ['Serial.begin', 'Serial.print', 'Serial.println', 'Serial.available', 'Serial.read'] as const
).map((command) => {
  const definition = ARDUINO_TEXT_COMMAND_SUPPORT[command];
  return { command, definition, status: definition.status, summary: definition.summary };
});

export function serialDefinitionsAreOriginal(): boolean {
  return serialDefinitions.every(
    ({ command, definition, status, summary }) =>
      Object.getOwnPropertyDescriptor(ARDUINO_TEXT_COMMAND_SUPPORT, command)?.value ===
        definition &&
      Object.getOwnPropertyDescriptor(definition, 'status')?.value === status &&
      Object.getOwnPropertyDescriptor(definition, 'summary')?.value === summary,
  );
}

/**
 * The supported Arduino C++ subset is wider than the function registry above.
 * Keep language constructs here so the reference panel and tests use the same
 * product truth as the bounded program runtime.
 */
export const ARDUINO_LANGUAGE_FEATURE_SUPPORT = {
  array: LIMITED(
    'Одномерные и двумерные числовые массивы до 2048 элементов. Выход за границы останавливает программу.',
  ),
  volatile: SUPPORTED('Обработчики и основная программа читают общее значение переменной.'),
  comment: SUPPORTED('Однострочные и блочные комментарии игнорируются при расчёте.'),
  statement: SUPPORTED(
    'Простые команды с точкой с запятой и тела поддерживаемых функций и условий исполняются.',
  ),
  'type-int': SUPPORTED(
    'int — 16 бит; unsigned int — 16 бит без знака. Знаковое переполнение останавливает расчёт с ошибкой.',
  ),
  'type-long': SUPPORTED(
    'long — 32 бита; unsigned long — 32 бита с переходом через ноль при переполнении.',
  ),
  'type-float': SUPPORTED(
    'float и double округляются до 32 бит как у Uno; нечисловые и бесконечные результаты останавливают расчёт.',
  ),
  'type-bool': SUPPORTED('bool и boolean хранят true/false; числовое преобразование даёт 1/0.'),
  'type-byte': SUPPORTED('byte — 8 бит без знака; присваивание целого выполняется по модулю 256.'),
  'type-char': SUPPORTED(
    'На Arduino Uno char хранит один байт со знаком от −128 до 127. Для букв из нескольких байтов используйте String.',
  ),
  'type-text': LIMITED(
    'Строка String в симуляторе вмещает до 1024 байт UTF-8. length() и индексы считают байты, поэтому одна буква может занимать несколько позиций.',
  ),
  constant: SUPPORTED(
    'const требует начального значения и запрещает последующие присваивания и инкремент.',
  ),
  assignment: SUPPORTED(
    'Значения переменных сохраняются через паузы; локальные переменные доступны внутри своего блока. Сложные типы не поддерживаются.',
  ),
  if: SUPPORTED('Условие вычисляется, и исполняется подходящая ветвь.'),
  'if-else': SUPPORTED('Исполняется ровно одна ветвь if/else.'),
  for: SUPPORTED('Повторяет тело for с проверкой условия и изменением счётчика.'),
  while: SUPPORTED('Повторяет тело while, пока условие истинно.'),
  switch: LIMITED('Целочисленные switch/case/default; объявления ветвей — в блоках.'),
  'do-while': SUPPORTED('Выполняет тело do/while, затем проверяет условие повторения.'),
  comparison: SUPPORTED('Поддерживаются <, <=, > и >=.'),
  equality: SUPPORTED('Поддерживаются == и !=.'),
  'logical-and': SUPPORTED('Логическое И &&: правая часть не вычисляется при ложной левой.'),
  'logical-or': SUPPORTED('Логическое ИЛИ ||: правая часть не вычисляется при истинной левой.'),
  'logical-not': SUPPORTED('Логическое НЕ ! поддерживается.'),
  arithmetic: SUPPORTED(
    'Арифметика учитывает типы Uno и целочисленное деление; деление на ноль и знаковое переполнение дают явную ошибку.',
  ),
} as const satisfies Readonly<Record<string, ArduinoBlockSupport>>;

export type ArduinoLanguageFeature = keyof typeof ARDUINO_LANGUAGE_FEATURE_SUPPORT;

export function arduinoTextCommandSupport(command: string): ArduinoBlockSupport {
  return (
    ARDUINO_TEXT_COMMAND_SUPPORT[command as ArduinoTextCommand] ??
    UNSUPPORTED('Симулятор пока не исполняет эту команду.')
  );
}

const SUPPORTED_CALLS = new Set([
  'random',
  'randomseed',
  'digitalpintointerrupt',
  'attachinterrupt',
  'detachinterrupt',
  'interrupts',
  'nointerrupts',
  'setup',
  'loop',
  'pinmode',
  'digitalwrite',
  'analogwrite',
  'digitalread',
  'analogread',
  'delay',
  'delaymicroseconds',
  'tone',
  'notone',
  'map',
  'constrain',
  'abs',
  'min',
  'max',
  'millis',
  'micros',
  'pulsein',
  'readultrasoniccm',
]);

// The compiler checks the receiver type, scope, argument types and whether
// a mutating call is a standalone statement. Do not enable generic members.
const STRING_METHODS = new Set([
  'length',
  'charAt',
  'substring',
  'startsWith',
  'endsWith',
  'equals',
  'equalsIgnoreCase',
  'indexOf',
  'toInt',
  'toFloat',
  'trim',
  'toUpperCase',
  'toLowerCase',
  'replace',
  'remove',
  'concat',
]);

const CONTROL_CALLS = new Set(['if', 'while', 'for', 'switch', 'case']);

const UNSUPPORTED_CALL_MESSAGES = new Map<string, string>([
  ['shiftin', 'shiftIn() ещё не исполняется.'],
  ['shiftout', 'shiftOut() ещё не исполняется.'],
]);

function maskCommentsAndStrings(source: string): string {
  let output = '';
  let quote: '"' | "'" | null = null;
  let lineComment = false;
  let blockComment = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index] ?? '';
    const next = source[index + 1] ?? '';
    if (lineComment) {
      if (character === '\n') {
        lineComment = false;
        output += '\n';
      } else output += ' ';
      continue;
    }
    if (blockComment) {
      if (character === '*' && next === '/') {
        output += '  ';
        blockComment = false;
        index += 1;
      } else output += character === '\n' ? '\n' : ' ';
      continue;
    }
    if (quote) {
      if (character === '\\') {
        output += '  ';
        index += 1;
      } else if (character === quote) {
        output += ' ';
        quote = null;
      } else output += character === '\n' ? '\n' : ' ';
      continue;
    }
    if (character === '/' && next === '/') {
      output += '  ';
      lineComment = true;
      index += 1;
      continue;
    }
    if (character === '/' && next === '*') {
      output += '  ';
      blockComment = true;
      index += 1;
      continue;
    }
    if (character === '"' || character === "'") {
      output += ' ';
      quote = character;
      continue;
    }
    output += character;
  }
  return output;
}

function sourcePosition(
  source: string,
  start: number,
): { readonly line: number; readonly column: number } {
  const prefix = source.slice(0, start);
  const lastNewline = prefix.lastIndexOf('\n');
  return {
    line: prefix.split('\n').length,
    column: start - lastNewline,
  };
}

// Do not keep a sketch alive after the compiler evicts it. A caller receives
// detached diagnostics, never the copy held by another circuit.
const syntaxSupport = new WeakMap<object, readonly ArduinoSourceSupportDiagnostic[]>();

export function analyseArduinoSourceSupport(
  source: string,
): readonly ArduinoSourceSupportDiagnostic[] {
  const syntaxDiagnostics = analyseArduinoProgramSyntax(source);
  // Includes and member calls consult the live command table (Servo, Serial).
  // Re-read it even if the sketch and the compiled instructions are unchanged.
  const key = /[.#]/.test(source) ? undefined : cachedArduinoSyntaxKey(source);
  const known = key && syntaxSupport.get(key);
  if (known) return known.map((entry) => ({ ...entry }));
  const clean = maskCommentsAndStrings(source);
  const servoDeclarations = new Set(arduinoServoDeclarationNames(clean));
  const diagnostics: ArduinoSourceSupportDiagnostic[] = [];
  const dedupe = new Set<string>();
  const add = (
    code: ArduinoSourceSupportDiagnostic['code'],
    status: ArduinoSourceSupportDiagnostic['status'],
    start: number,
    length: number,
    message: string,
  ): void => {
    const key = `${code}:${start}`;
    if (dedupe.has(key)) return;
    dedupe.add(key);
    diagnostics.push({ code, status, start, length, message, ...sourcePosition(source, start) });
  };

  // A syntax error in a call does not turn its declaration into an unknown API.
  const helperNames = new Set(parseArduinoVoidFunctions(source).functions.map((fn) => fn.name));
  for (const syntaxDiagnostic of syntaxDiagnostics) {
    add(
      'syntax-error',
      'unsupported',
      syntaxDiagnostic.start ?? 0,
      syntaxDiagnostic.length ?? 0,
      syntaxDiagnostic.message,
    );
  }

  for (const match of clean.matchAll(/^\s*#\s*(?:include|define|if|ifdef|ifndef|pragma)\b.*$/gim)) {
    const start = match.index ?? 0;
    const include = /^\s*#\s*include\s*<(Servo|TimerOne)\.h>\s*$/.exec(match[0]);
    if (include) {
      add(
        'bounded-timing',
        'limited',
        start,
        Math.max(1, match[0].trim().length),
        ARDUINO_TEXT_COMMAND_SUPPORT[include[1] === 'Servo' ? 'Servo.h' : 'TimerOne.h'].summary,
      );
      continue;
    }
    add(
      'preprocessor',
      'unsupported',
      start,
      Math.max(1, match[0].trim().length),
      'Доступны #include <Servo.h> и #include <TimerOne.h>. Остальные директивы блокируют запуск.',
    );
  }

  const memberCallRanges: Array<{ readonly start: number; readonly end: number }> = [];
  const stringNames = new Set(
    Array.from(clean.matchAll(/\bString\s+([A-Za-z_]\w*)\b/g), (match) => match[1]!),
  );
  for (const match of clean.matchAll(/(\b[A-Za-z_]\w*|\))\s*\.\s*([A-Za-z_]\w*)\s*\(/g)) {
    const start = match.index ?? 0;
    const objectName = match[1]!;
    const method = match[2]!;
    memberCallRanges.push({ start, end: start + match[0].length });
    // The closing parenthesis also covers String(n).length() and chained
    // calls such as word.substring(1).toInt(). Bare functions stay unknown.
    const stringReceiver = objectName === ')' || stringNames.has(objectName);
    if (stringReceiver && STRING_METHODS.has(method)) continue;
    const receiver = stringReceiver
      ? 'String'
      : servoDeclarations.has(objectName)
        ? 'Servo'
        : objectName;
    const command = receiver + '.' + method;
    const support = ARDUINO_TEXT_COMMAND_SUPPORT[command as ArduinoTextCommand];
    if (!support || support.status === 'unsupported') {
      add(
        'member-call',
        'unsupported',
        start,
        Math.max(1, match[0].length - 1),
        support?.summary ?? `Симулятор пока не исполняет ${command}().`,
      );
    } else if (support.status === 'limited') {
      add('bounded-timing', 'limited', start, Math.max(1, match[0].length - 1), support.summary);
    }
  }

  for (const match of clean.matchAll(/\b([A-Za-z_]\w*)\s*\(/g)) {
    const name = match[1] ?? '';
    const lower = name.toLowerCase();
    const start = match.index ?? 0;
    const insideMemberCall = memberCallRanges.some(
      (range) => start >= range.start && start < range.end,
    );
    if (
      insideMemberCall ||
      name === 'char' ||
      name === 'String' ||
      SUPPORTED_CALLS.has(lower) ||
      CONTROL_CALLS.has(lower) ||
      helperNames.has(name)
    )
      continue;
    const knownMessage = UNSUPPORTED_CALL_MESSAGES.get(lower);
    add(
      knownMessage ? 'unsupported-call' : 'unknown-call',
      'unsupported',
      start,
      name.length,
      knownMessage ?? `Симулятор пока не исполняет ${name}().`,
    );
  }

  for (const match of clean.matchAll(/\bgoto\b/gi)) {
    add(
      'unsupported-syntax',
      'unsupported',
      match.index ?? 0,
      match[0].length,
      `Симулятор пока не исполняет ${match[0]}.`,
    );
  }

  // One note per type, even in a sketch with many conversions and methods.
  for (const [pattern, feature] of [[/\bString\b/, 'type-text']] as const) {
    const match = pattern.exec(clean);
    if (match)
      add(
        'bounded-text',
        'limited',
        match.index,
        match[0].length,
        ARDUINO_LANGUAGE_FEATURE_SUPPORT[feature].summary,
      );
  }

  const limitedPatterns: readonly {
    readonly expression: RegExp;
    readonly code: ArduinoSourceSupportDiagnostic['code'];
    readonly message: string;
  }[] = [
    {
      expression: /\banalogWrite\s*\(/gi,
      code: 'pwm-pins',
      message:
        'ШИМ выдаёт импульсы 0 и 5 В на D3, D5, D6, D9, D10 и D11. На остальных цифровых выводах порог равен 128.',
    },
    {
      expression: /\b(?:tone|noTone)\s*\(/gi,
      code: 'bounded-timing',
      message:
        'tone() задаёт частоту сигнала 0/5 В, noTone() выключает его; такты таймера AVR не воспроизводятся.',
    },
    {
      expression: /\bpulseIn\s*\(/gi,
      code: 'bounded-timing',
      message:
        'pulseIn() ждёт импульс HIGH/LOW и возвращает его длительность; по таймауту возвращает 0.',
    },
    {
      expression: /\breadUltrasonicCm\s*\(/gi,
      code: 'bounded-timing',
      message: 'readUltrasonicCm() измеряет расстояние через выводы trigger/echo.',
    },
    {
      expression: /\b(?:millis|micros)\s*\(/gi,
      code: 'runtime-clock',
      message: 'millis() возвращает миллисекунды, micros() — микросекунды времени симуляции.',
    },
  ];
  for (const pattern of limitedPatterns) {
    for (const match of clean.matchAll(pattern.expression)) {
      add(
        pattern.code,
        'limited',
        match.index ?? 0,
        Math.max(1, match[0].trim().length),
        pattern.message,
      );
    }
  }

  diagnostics.sort(
    (left, right) => left.start - right.start || left.code.localeCompare(right.code),
  );
  if (key && diagnostics.length <= 64 && !diagnostics.some((d) => d.status === 'unsupported'))
    syntaxSupport.set(
      key,
      diagnostics.map((entry) => ({ ...entry })),
    );
  return diagnostics;
}

export function arduinoSourceHasUnsupportedFeatures(source: string): boolean {
  return analyseArduinoSourceSupport(source).some(
    (diagnostic) => diagnostic.status === 'unsupported',
  );
}
