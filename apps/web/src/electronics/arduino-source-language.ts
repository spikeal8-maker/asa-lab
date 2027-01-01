import {
  ARDUINO_LANGUAGE_FEATURE_SUPPORT,
  arduinoTextCommandSupport,
  type ArduinoSupportStatus,
  type ArduinoTextCommand,
} from '@asa-lab/electronics';

export type ArduinoSourceTokenKind =
  | 'plain'
  | 'keyword'
  | 'type'
  | 'builtin'
  | 'constant'
  | 'number'
  | 'string'
  | 'comment'
  | 'preprocessor';

export type ArduinoSourceToken = {
  readonly kind: ArduinoSourceTokenKind;
  readonly text: string;
};

export type ArduinoCompletion = {
  readonly label: string;
  readonly detail: string;
  readonly insertText: string;
  readonly expressionText?: string;
  readonly example: string;
  readonly lineComplete: boolean;
  readonly support: ArduinoSupportStatus;
};

const KEYWORDS = new Set([
  'volatile',
  'break',
  'case',
  'continue',
  'default',
  'do',
  'else',
  'for',
  'goto',
  'if',
  'return',
  'sizeof',
  'switch',
  'while',
]);

const TYPES = new Set([
  'bool',
  'boolean',
  'byte',
  'char',
  'const',
  'double',
  'float',
  'int',
  'long',
  'short',
  'signed',
  'String',
  'unsigned',
  'void',
  'word',
]);

const CONSTANTS = new Set([
  'A0',
  'A1',
  'A2',
  'A3',
  'A4',
  'A5',
  'CHANGE',
  'BIN',
  'DEC',
  'FALLING',
  'false',
  'HIGH',
  'HEX',
  'INPUT',
  'INPUT_PULLUP',
  'LED_BUILTIN',
  'LOW',
  'OCT',
  'OUTPUT',
  'PI',
  'RISING',
  'true',
]);

const BUILTINS = new Set([
  'digitalPinToInterrupt',
  'interrupts',
  'Timer1',
  'initialize',
  'start',
  'stop',
  'peek',
  'readString',
  'readStringUntil',
  'parseInt',
  'parseFloat',
  'analogRead',
  'analogReference',
  'analogWrite',
  'attachInterrupt',
  'begin',
  'delay',
  'delayMicroseconds',
  'detachInterrupt',
  'digitalRead',
  'digitalWrite',
  'end',
  'loop',
  'map',
  'micros',
  'millis',
  'noInterrupts',
  'noTone',
  'pinMode',
  'print',
  'println',
  'pulseIn',
  'random',
  'randomSeed',
  'read',
  'Serial',
  'setTimeout',
  'setup',
  'shiftIn',
  'shiftOut',
  'tone',
  'write',
]);

type ArduinoCompletionDefinition = Omit<ArduinoCompletion, 'support'>;

// Keep the standalone example and the call used inside an expression in sync.
function valueSnippet(binding: string, expressionText: string) {
  return { insertText: `${binding} = ${expressionText};`, expressionText };
}

const COMPLETION_DEFINITIONS = {
  'Serial.end': {
    label: 'Serial.end',
    detail: 'Закрывает порт и очищает очередь приёма.',
    insertText: 'Serial.end();',
    example: 'Serial.end();',
    lineComplete: true,
  },
  'Serial.peek': {
    label: 'Serial.peek',
    detail: 'Показывает первый байт без удаления или −1 для пустого буфера.',
    ...valueSnippet('int nextByte', 'Serial.peek()'),
    example: 'int nextByte = Serial.peek();',
    lineComplete: true,
  },
  'Serial.write': {
    label: 'Serial.write',
    detail: 'Передаёт один байт или строку и возвращает число байтов.',
    insertText: 'Serial.write(65);',
    expressionText: 'Serial.write(65)',
    example: 'Serial.write(65);',
    lineComplete: true,
  },
  'Serial.setTimeout': {
    label: 'Serial.setTimeout',
    detail: 'Меняет время ожидания очередного байта в миллисекундах.',
    insertText: 'Serial.setTimeout(100);',
    example: 'Serial.setTimeout(100);',
    lineComplete: true,
  },
  'Serial.read': {
    label: 'Serial.read',
    detail: 'Прочитать входящие данные',
    ...valueSnippet('int incoming', 'Serial.read()'),
    example: 'Serial.read()',
    lineComplete: true,
  },
  'Serial.readString': {
    label: 'Serial.readString',
    detail: 'Читает до таймаута. Строка вмещает до 1024 байт.',
    ...valueSnippet('String line', 'Serial.readString()'),
    example: 'String line = Serial.readString();',
    lineComplete: true,
  },
  'Serial.readStringUntil': {
    label: 'Serial.readStringUntil',
    detail: 'Читает до байта-разделителя или таймаута. Удаляет разделитель из очереди.',
    ...valueSnippet('String line', "Serial.readStringUntil('\\n')"),
    example: "String line = Serial.readStringUntil('\\n');",
    lineComplete: true,
  },
  'Serial.parseInt': {
    label: 'Serial.parseInt',
    detail: 'Читает целое до первого разделителя. Доступен вызов без аргументов.',
    ...valueSnippet('long value', 'Serial.parseInt()'),
    example: 'long value = Serial.parseInt();',
    lineComplete: true,
  },
  'Serial.parseFloat': {
    label: 'Serial.parseFloat',
    detail: 'Читает число с десятичной точкой. Доступен вызов без аргументов.',
    ...valueSnippet('float value', 'Serial.parseFloat()'),
    example: 'float value = Serial.parseFloat();',
    lineComplete: true,
  },
  digitalPinToInterrupt: {
    label: 'digitalPinToInterrupt',
    detail: 'На Uno D2 даёт 0, D3 даёт 1, другие выводы дают −1.',
    ...valueSnippet('int irq', 'digitalPinToInterrupt(2)'),
    example: 'int irq = digitalPinToInterrupt(2);',
    lineComplete: true,
  },
  attachInterrupt: {
    label: 'attachInterrupt',
    detail:
      'Для D2 и D3 поддержаны LOW, CHANGE, RISING и FALLING. Обработчик void без параметров выполняется без вложенных прерываний.',
    insertText: 'attachInterrupt(digitalPinToInterrupt(2), onEdge, RISING);',
    example: 'attachInterrupt(digitalPinToInterrupt(2), onEdge, RISING);',
    lineComplete: true,
  },
  detachInterrupt: {
    label: 'detachInterrupt',
    detail: 'Отключает обработчик выбранного внешнего прерывания.',
    insertText: 'detachInterrupt(digitalPinToInterrupt(2));',
    example: 'detachInterrupt(digitalPinToInterrupt(2));',
    lineComplete: true,
  },
  interrupts: {
    label: 'interrupts',
    detail: 'Разрешает выполнение обработчиков прерываний.',
    insertText: 'interrupts();',
    example: 'interrupts();',
    lineComplete: true,
  },
  noInterrupts: {
    label: 'noInterrupts',
    detail: 'Приостанавливает обработчики до interrupts().',
    insertText: 'noInterrupts();',
    example: 'noInterrupts();',
    lineComplete: true,
  },
  'TimerOne.h': {
    label: 'TimerOne.h',
    detail: 'Подключает модель периодического таймера Timer1 без регистров AVR.',
    insertText: '#include <TimerOne.h>',
    example: '#include <TimerOne.h>',
    lineComplete: true,
  },
  'Timer1.initialize': {
    label: 'Timer1.initialize',
    detail: 'Устанавливает период в микросекундах модельного времени.',
    insertText: 'Timer1.initialize(1000);',
    example: 'Timer1.initialize(1000);',
    lineComplete: true,
  },
  'Timer1.attachInterrupt': {
    label: 'Timer1.attachInterrupt',
    detail: 'Вызывает функцию void без параметров каждый период таймера.',
    insertText: 'Timer1.attachInterrupt(onTick);',
    example: 'Timer1.attachInterrupt(onTick);',
    lineComplete: true,
  },
  'Timer1.detachInterrupt': {
    label: 'Timer1.detachInterrupt',
    detail: 'Снимает обработчик периодического таймера.',
    insertText: 'Timer1.detachInterrupt();',
    example: 'Timer1.detachInterrupt();',
    lineComplete: true,
  },
  'Timer1.start': {
    label: 'Timer1.start',
    detail: 'Запускает новый период таймера.',
    insertText: 'Timer1.start();',
    example: 'Timer1.start();',
    lineComplete: true,
  },
  'Timer1.stop': {
    label: 'Timer1.stop',
    detail: 'Останавливает периодический таймер.',
    insertText: 'Timer1.stop();',
    example: 'Timer1.stop();',
    lineComplete: true,
  },
  RISING: {
    label: 'RISING',
    detail: 'Переход с LOW на HIGH.',
    insertText: 'RISING',
    example: 'attachInterrupt(0, onEdge, RISING);',
    lineComplete: false,
  },
  FALLING: {
    label: 'FALLING',
    detail: 'Переход с HIGH на LOW.',
    insertText: 'FALLING',
    example: 'attachInterrupt(0, onEdge, FALLING);',
    lineComplete: false,
  },
  CHANGE: {
    label: 'CHANGE',
    detail: 'Любое изменение уровня.',
    insertText: 'CHANGE',
    example: 'attachInterrupt(0, onEdge, CHANGE);',
    lineComplete: false,
  },
  'Servo.h': {
    label: 'Servo.h',
    detail: 'Подключить встроенный адаптер Servo',
    insertText: '#include <Servo.h>\nServo servo;',
    example: '#include <Servo.h> / Servo servo;',
    lineComplete: true,
  },
  'Servo.attach': {
    label: 'Servo.attach',
    detail: 'Подключить объявленный объект servo к выводу',
    insertText: 'servo.attach(9);',
    example: 'servo.attach(9);',
    lineComplete: true,
  },
  'Servo.write': {
    label: 'Servo.write',
    detail: 'Задать угол объекта servo',
    insertText: 'servo.write(90);',
    example: 'servo.write(90);',
    lineComplete: true,
  },
  'Servo.read': {
    label: 'Servo.read',
    detail: 'Прочитать заданный угол объекта servo',
    ...valueSnippet('int angle', 'servo.read()'),
    example: 'servo.read()',
    lineComplete: true,
  },
  'Servo.detach': {
    label: 'Servo.detach',
    detail: 'Отключить объект servo',
    insertText: 'servo.detach();',
    example: 'servo.detach();',
    lineComplete: true,
  },
  readUltrasonicCm: {
    label: 'readUltrasonicCm',
    detail: 'Измерить расстояние через trigger/echo',
    ...valueSnippet('int distance', 'readUltrasonicCm(7, 8)'),
    example: 'readUltrasonicCm(7, 8)',
    lineComplete: true,
  },
  setup: {
    label: 'setup',
    detail: 'Настройка при запуске',
    insertText: 'void setup() {\n  pinMode(13, OUTPUT);\n}',
    example: 'void setup() { … }',
    lineComplete: true,
  },
  loop: {
    label: 'loop',
    detail: 'Повторяющаяся программа',
    insertText: 'void loop() {\n  digitalWrite(13, HIGH);\n}',
    example: 'void loop() { … }',
    lineComplete: true,
  },
  pinMode: {
    label: 'pinMode',
    detail: 'Настроить цифровой вывод',
    insertText: 'pinMode(13, OUTPUT);',
    example: 'pinMode(13, OUTPUT);',
    lineComplete: true,
  },
  digitalWrite: {
    label: 'digitalWrite',
    detail: 'Записать цифровой уровень',
    insertText: 'digitalWrite(13, HIGH);',
    example: 'digitalWrite(13, HIGH);',
    lineComplete: true,
  },
  digitalRead: {
    label: 'digitalRead',
    detail: 'Считать цифровой вход',
    ...valueSnippet('int state', 'digitalRead(2)'),
    example: 'int state = digitalRead(2);',
    lineComplete: true,
  },
  analogRead: {
    label: 'analogRead',
    detail: 'Считать аналоговый вход',
    ...valueSnippet('int value', 'analogRead(A0)'),
    example: 'int value = analogRead(A0);',
    lineComplete: true,
  },
  analogWrite: {
    label: 'analogWrite',
    detail: 'Записать ШИМ-уровень',
    insertText: 'analogWrite(9, 128);',
    example: 'analogWrite(9, 128);',
    lineComplete: true,
  },
  delay: {
    label: 'delay',
    detail: 'Пауза в миллисекундах',
    insertText: 'delay(1000);',
    example: 'delay(1000);',
    lineComplete: true,
  },
  delayMicroseconds: {
    label: 'delayMicroseconds',
    detail: 'Пауза в микросекундах',
    insertText: 'delayMicroseconds(50);',
    example: 'delayMicroseconds(50);',
    lineComplete: true,
  },
  tone: {
    label: 'tone',
    detail: 'Включить звуковой тон',
    insertText: 'tone(8, 440, 500);',
    example: 'tone(8, 440, 500);',
    lineComplete: true,
  },
  noTone: {
    label: 'noTone',
    detail: 'Остановить звуковой тон',
    insertText: 'noTone(8);',
    example: 'noTone(8);',
    lineComplete: true,
  },
  map: {
    label: 'map',
    detail: 'Перенести число в диапазон',
    ...valueSnippet('int pwm', 'map(value, 0, 1023, 0, 255)'),
    example: 'map(value, 0, 1023, 0, 255)',
    lineComplete: true,
  },
  constrain: {
    label: 'constrain',
    detail: 'Ограничить число границами',
    ...valueSnippet('value', 'constrain(value, 0, 255)'),
    example: 'constrain(value, 0, 255)',
    lineComplete: true,
  },
  abs: {
    label: 'abs',
    detail: 'Получить модуль числа',
    ...valueSnippet('int magnitude', 'abs(value)'),
    example: 'abs(value)',
    lineComplete: true,
  },
  min: {
    label: 'min',
    detail: 'Выбрать меньшее число',
    ...valueSnippet('int lower', 'min(left, right)'),
    example: 'min(left, right)',
    lineComplete: true,
  },
  max: {
    label: 'max',
    detail: 'Выбрать большее число',
    ...valueSnippet('int upper', 'max(left, right)'),
    example: 'max(left, right)',
    lineComplete: true,
  },
  millis: {
    label: 'millis',
    detail: 'Прочитать время симуляции',
    ...valueSnippet('unsigned long now', 'millis()'),
    example: 'unsigned long now = millis();',
    lineComplete: true,
  },
  micros: {
    label: 'micros',
    detail: 'Прочитать микросекундное время',
    ...valueSnippet('unsigned long now', 'micros()'),
    example: 'unsigned long now = micros();',
    lineComplete: true,
  },
  pulseIn: {
    label: 'pulseIn',
    detail: 'Измерить длительность импульса',
    ...valueSnippet('long width', 'pulseIn(7, HIGH)'),
    example: 'long width = pulseIn(7, HIGH);',
    lineComplete: true,
  },
  random: {
    label: 'random',
    detail: 'Получить случайное число',
    ...valueSnippet('long value', 'random(0, 100)'),
    example: 'random(0, 100)',
    lineComplete: true,
  },
  randomSeed: {
    label: 'randomSeed',
    detail: 'Задать начальное случайное число',
    insertText: 'randomSeed(42);',
    example: 'randomSeed(42);',
    lineComplete: true,
  },
  'Serial.begin': {
    label: 'Serial.begin',
    detail: 'Открыть последовательный порт',
    insertText: 'Serial.begin(9600);',
    example: 'Serial.begin(9600);',
    lineComplete: true,
  },
  'Serial.print': {
    label: 'Serial.print',
    detail: 'Напечатать без переноса',
    insertText: 'Serial.print(value);',
    example: 'Serial.print(value);',
    lineComplete: true,
  },
  'Serial.println': {
    label: 'Serial.println',
    detail: 'Напечатать с новой строки',
    insertText: 'Serial.println(value);',
    example: 'Serial.println(value);',
    lineComplete: true,
  },
  'Serial.available': {
    label: 'Serial.available',
    detail: 'Проверить входящие данные',
    ...valueSnippet('int available', 'Serial.available()'),
    example: 'Serial.available()',
    lineComplete: true,
  },
  HIGH: {
    label: 'HIGH',
    detail: 'Высокий логический уровень',
    insertText: 'HIGH',
    example: 'digitalWrite(13, HIGH);',
    lineComplete: false,
  },
  LOW: {
    label: 'LOW',
    detail: 'Низкий логический уровень',
    insertText: 'LOW',
    example: 'digitalWrite(13, LOW);',
    lineComplete: false,
  },
  INPUT: {
    label: 'INPUT',
    detail: 'Режим цифрового входа',
    insertText: 'INPUT',
    example: 'pinMode(2, INPUT);',
    lineComplete: false,
  },
  INPUT_PULLUP: {
    label: 'INPUT_PULLUP',
    detail: 'Вход со встроенной подтяжкой',
    insertText: 'INPUT_PULLUP',
    example: 'pinMode(2, INPUT_PULLUP);',
    lineComplete: false,
  },
  OUTPUT: {
    label: 'OUTPUT',
    detail: 'Режим цифрового выхода',
    insertText: 'OUTPUT',
    example: 'pinMode(13, OUTPUT);',
    lineComplete: false,
  },
  LED_BUILTIN: {
    label: 'LED_BUILTIN',
    detail: 'Встроенный светодиод платы',
    insertText: 'LED_BUILTIN',
    example: 'digitalWrite(LED_BUILTIN, HIGH);',
    lineComplete: false,
  },
} as const satisfies Readonly<Record<ArduinoTextCommand, ArduinoCompletionDefinition>>;

export const ARDUINO_COMPLETIONS: readonly ArduinoCompletion[] = Object.values(
  COMPLETION_DEFINITIONS,
).map((completion) => ({
  ...completion,
  support: arduinoTextCommandSupport(completion.label).status,
}));

// Type keywords are not API calls. Keep the command registry exhaustive and
// offer keyword insertions without adding parentheses or ending the line.
const SOURCE_COMPLETIONS: readonly ArduinoCompletion[] = [
  ...ARDUINO_COMPLETIONS,
  {
    label: 'volatile',
    detail: 'Переменная, общая с обработчиком прерывания',
    insertText: 'volatile',
    example: 'volatile int count = 0;',
    lineComplete: false,
    support: ARDUINO_LANGUAGE_FEATURE_SUPPORT.volatile.status,
  },
  {
    label: 'char',
    detail: 'Один байт со знаком от −128 до 127',
    insertText: 'char',
    example: "char marker = 'A';",
    lineComplete: false,
    support: ARDUINO_LANGUAGE_FEATURE_SUPPORT['type-char'].status,
  },
  {
    label: 'String',
    detail: 'Строка до 1024 байт UTF-8',
    insertText: 'String',
    example: 'String label = "Pin " + String(13);',
    lineComplete: false,
    support: ARDUINO_LANGUAGE_FEATURE_SUPPORT['type-text'].status,
  },
];

function identifierKind(identifier: string): ArduinoSourceTokenKind {
  if (KEYWORDS.has(identifier)) return 'keyword';
  if (TYPES.has(identifier)) return 'type';
  if (CONSTANTS.has(identifier)) return 'constant';
  if (BUILTINS.has(identifier)) return 'builtin';
  return 'plain';
}

export function tokenizeArduinoSource(source: string): readonly (readonly ArduinoSourceToken[])[] {
  let blockComment = false;
  return source.split('\n').map((line) => {
    const tokens: ArduinoSourceToken[] = [];
    let index = 0;
    const push = (kind: ArduinoSourceTokenKind, text: string): void => {
      if (!text) return;
      const previous = tokens.at(-1);
      if (previous?.kind === kind) {
        tokens[tokens.length - 1] = { kind, text: previous.text + text };
      } else {
        tokens.push({ kind, text });
      }
    };

    if (!blockComment && /^\s*#/.test(line)) {
      return [{ kind: 'preprocessor', text: line }];
    }

    while (index < line.length) {
      if (blockComment) {
        const end = line.indexOf('*/', index);
        if (end < 0) {
          push('comment', line.slice(index));
          index = line.length;
        } else {
          push('comment', line.slice(index, end + 2));
          index = end + 2;
          blockComment = false;
        }
        continue;
      }
      if (line.startsWith('//', index)) {
        push('comment', line.slice(index));
        break;
      }
      if (line.startsWith('/*', index)) {
        blockComment = true;
        continue;
      }
      const character = line[index] as string;
      if (character === '"' || character === "'") {
        const quote = character;
        let end = index + 1;
        while (end < line.length) {
          if (line[end] === '\\') end += 2;
          else if (line[end] === quote) {
            end += 1;
            break;
          } else end += 1;
        }
        push('string', line.slice(index, end));
        index = end;
        continue;
      }
      const remainder = line.slice(index);
      const number = /^(?:0[xX][\dA-Fa-f]+|0[bB][01]+|\d+(?:\.\d+)?)(?:[uUlLfF]+)?/.exec(remainder);
      if (number) {
        push('number', number[0]);
        index += number[0].length;
        continue;
      }
      const identifier = /^[A-Za-z_]\w*/.exec(remainder);
      if (identifier) {
        push(identifierKind(identifier[0]), identifier[0]);
        index += identifier[0].length;
        continue;
      }
      push('plain', character);
      index += 1;
    }
    return tokens;
  });
}

function expectsValue(source: string, from: number): boolean {
  let before = source.slice(0, from).trimEnd();
  // An expression can continue across lines and comments. Only tokenize when
  // the last visible text could be a comment, keeping ordinary typing cheap.
  if (before.endsWith('*/') || before.slice(before.lastIndexOf('\n') + 1).includes('//')) {
    before = tokenizeArduinoSource(before)
      .flat()
      .filter((token) => token.kind !== 'comment')
      .map((token) => token.text)
      .join(' ')
      .trimEnd();
  }
  return /(?:\breturn|[=([,?+*/%!~&|^<>-]|=\s*\{|\?[^?;{}]*:)$/.test(before);
}

function expressionCompletion(item: ArduinoCompletion, after: string): ArduinoCompletion {
  const call = item.expressionText;
  if (!call) return item;
  // Keep the pupil's arguments when completing the name of an existing call.
  const insertText = /^[\t ]*\(/.test(after) ? call.slice(0, call.indexOf('(')) : call;
  return { ...item, insertText, example: call, lineComplete: false };
}

export function arduinoCompletionsAt(
  source: string,
  cursor: number,
  limit = 7,
): { readonly from: number; readonly items: readonly ArduinoCompletion[] } | null {
  const beforeCursor = source.slice(0, cursor);
  const match = /(?<![\w.])(?:(?:Serial|Servo|Timer1)\.)?[A-Za-z_]\w*$/i.exec(beforeCursor);
  if (!match || match[0].length < 2) return null;
  const prefix = match[0].toLowerCase();
  const items = SOURCE_COMPLETIONS.filter((item) =>
    item.label.toLowerCase().startsWith(prefix),
  ).slice(0, limit);
  if (!items.length) return null;
  const from = cursor - match[0].length;
  if (items.some((item) => item.expressionText) && expectsValue(source, from)) {
    const after = source.slice(cursor);
    return { from, items: items.map((item) => expressionCompletion(item, after)) };
  }
  return { from, items };
}

export function insertArduinoCompletion(
  source: string,
  from: number,
  cursor: number,
  completion: ArduinoCompletion,
  key: 'Enter' | 'Tab',
): { readonly source: string; readonly cursor: number } {
  const safeFrom = Math.max(0, Math.min(source.length, Math.trunc(from)));
  const safeCursor = Math.max(safeFrom, Math.min(source.length, Math.trunc(cursor)));
  // Callers can also pass an unfiltered registry entry directly.
  if (completion.lineComplete && completion.expressionText && expectsValue(source, safeFrom))
    completion = expressionCompletion(completion, source.slice(safeCursor));
  const lineStart = source.lastIndexOf('\n', safeFrom - 1) + 1;
  const indentation = /^[\t ]*/.exec(source.slice(lineStart, safeFrom))?.[0] ?? '';
  const lineEnd = source.indexOf('\n', safeCursor);
  const currentLineEnd = lineEnd < 0 ? source.length : lineEnd;
  const afterCursorOnLine = source.slice(safeCursor, currentLineEnd);
  const completesLine =
    key === 'Enter' && completion.lineComplete && afterCursorOnLine.trim().length === 0;

  if (completesLine) {
    const rest = lineEnd < 0 ? '' : source.slice(lineEnd);
    const insertion = `${completion.insertText}\n${indentation}`;
    return {
      source: `${source.slice(0, safeFrom)}${insertion}${rest}`,
      cursor: safeFrom + insertion.length,
    };
  }

  return {
    source: `${source.slice(0, safeFrom)}${completion.insertText}${source.slice(safeCursor)}`,
    cursor: safeFrom + completion.insertText.length,
  };
}
