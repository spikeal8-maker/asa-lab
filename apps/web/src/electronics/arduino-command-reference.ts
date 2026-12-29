import {
  ARDUINO_LANGUAGE_FEATURE_SUPPORT,
  ARDUINO_TEXT_COMMAND_SUPPORT,
  type ArduinoSupportStatus,
  type ArduinoLanguageFeature,
  type ArduinoTextCommand,
} from '@asa-lab/electronics';

export type ArduinoCommandCategory =
  | 'basics'
  | 'control'
  | 'logic'
  | 'types'
  | 'program'
  | 'io'
  | 'time'
  | 'math'
  | 'serial'
  | 'constant';

export interface ArduinoCommandReferenceEntry {
  readonly id: string;
  readonly command: string;
  readonly title: string;
  readonly signature: string;
  readonly category: ArduinoCommandCategory;
  readonly status: ArduinoSupportStatus;
  readonly summary: string;
  readonly limits: string;
  readonly example: string;
}

export const ARDUINO_SNIPPET_MIME = 'application/x-asa-arduino-snippet';
export const ARDUINO_EDITOR_PADDING_TOP = 10;

export interface ArduinoSnippetDropTarget {
  readonly lineIndex: number;
  readonly position: number;
  readonly top: number;
}

export const ARDUINO_COMMAND_CATEGORY_LABELS: Readonly<Record<ArduinoCommandCategory, string>> = {
  basics: 'Основы C++',
  control: 'Условия и циклы',
  logic: 'Сравнения и логика',
  types: 'Типы и переменные',
  program: 'Программа',
  io: 'Ввод и вывод',
  time: 'Время и звук',
  math: 'Математика',
  serial: 'Serial',
  constant: 'Константы',
};

const ARDUINO_COMMAND_CATEGORY_SEARCH_TERMS: Readonly<Record<ArduinoCommandCategory, string>> = {
  basics: 'основы c++ комментарий строка скобки точка запятая',
  control: 'условие если иначе цикл for while switch управление',
  logic: 'сравнение больше меньше равно не равно и или не логика',
  types: 'тип данные переменная число целое дробное boolean строка const',
  program: 'программа скетч setup loop',
  io: 'ввод вывод gpio pin',
  time: 'время таймер звук tone',
  math: 'математика число диапазон',
  serial: 'serial последовательный uart монитор порта',
  constant: 'константы уровни режимы',
};

type ArduinoCommandReferenceMetadata = Omit<
  ArduinoCommandReferenceEntry,
  'id' | 'command' | 'title' | 'status' | 'summary'
>;

const ARDUINO_COMMAND_TITLES = {
  setup: 'Настройка при запуске',
  loop: 'Повторяющаяся программа',
  pinMode: 'Режим цифрового вывода',
  digitalWrite: 'Запись цифрового уровня',
  digitalRead: 'Чтение цифрового входа',
  analogRead: 'Чтение аналогового входа',
  analogWrite: 'Запись ШИМ-уровня',
  delay: 'Пауза в миллисекундах',
  delayMicroseconds: 'Пауза в микросекундах',
  tone: 'Включить звуковой тон',
  noTone: 'Остановить звуковой тон',
  'Servo.h': 'Подключить библиотеку Servo',
  'Servo.attach': 'Подключить сервопривод к выводу',
  'Servo.write': 'Задать угол сервопривода',
  'Servo.read': 'Прочитать заданный угол',
  'Servo.detach': 'Отключить сервопривод',
  readUltrasonicCm: 'Измерить расстояние',
  map: 'Перенести число в диапазон',
  constrain: 'Ограничить число',
  abs: 'Модуль числа',
  min: 'Меньшее из двух чисел',
  max: 'Большее из двух чисел',
  millis: 'Время симуляции',
  micros: 'Микросекундное время',
  pulseIn: 'Длительность импульса',
  random: 'Случайное число',
  randomSeed: 'Начальное значение случайных чисел',
  'Serial.begin': 'Открыть последовательный порт',
  'Serial.end': 'Закрыть последовательный порт',
  'Serial.print': 'Напечатать без переноса',
  'Serial.println': 'Напечатать и перейти на новую строку',
  'Serial.available': 'Проверить входящие данные',
  'Serial.read': 'Прочитать входящий байт',
  'Serial.peek': 'Посмотреть первый байт',
  'Serial.write': 'Отправить байт или строку',
  'Serial.setTimeout': 'Настроить ожидание данных',
  'Serial.readString': 'Прочитать строку до паузы',
  'Serial.readStringUntil': 'Прочитать строку до разделителя',
  'Serial.parseInt': 'Прочитать целое число',
  'Serial.parseFloat': 'Прочитать дробное число',
  digitalPinToInterrupt: 'Найти номер прерывания по выводу',
  attachInterrupt: 'Обрабатывать сигнал на входе',
  detachInterrupt: 'Отключить внешнее прерывание',
  interrupts: 'Разрешить прерывания',
  noInterrupts: 'Приостановить обработку прерываний',
  'TimerOne.h': 'Подключить таймер Timer1',
  'Timer1.initialize': 'Задать период таймера',
  'Timer1.attachInterrupt': 'Вызвать функцию по таймеру',
  'Timer1.detachInterrupt': 'Отключить обработчик таймера',
  'Timer1.start': 'Запустить таймер с начала периода',
  'Timer1.stop': 'Остановить таймер',
  RISING: 'Переход от LOW к HIGH',
  FALLING: 'Переход от HIGH к LOW',
  CHANGE: 'Любое изменение уровня',
  HIGH: 'Высокий логический уровень',
  LOW: 'Низкий логический уровень',
  INPUT: 'Цифровой вход',
  INPUT_PULLUP: 'Вход с подтяжкой',
  OUTPUT: 'Цифровой выход',
  LED_BUILTIN: 'Встроенный светодиод',
} as const satisfies Readonly<Record<ArduinoTextCommand, string>>;

const REFERENCE_METADATA = {
  'Servo.h': {
    signature: '#include <Servo.h>',
    category: 'io',
    limits:
      'Подключите Servo.h и объявите объект перед setup(). Используется встроенная модель Servo. Загрузка произвольных библиотек недоступна.',
    example: '#include <Servo.h>\nServo servo;',
  },
  'Servo.attach': {
    signature: 'servo.attach(pin)',
    category: 'io',
    limits: 'После подключения Servo.h и объявления servo: pin — цифровой вывод, сигнал 50 Гц.',
    example: 'servo.attach(9);',
  },
  'Servo.write': {
    signature: 'servo.write(angle)',
    category: 'io',
    limits: 'После attach(): angle — угол 0–180°, импульс 544–2400 мкс.',
    example: 'servo.write(90);',
  },
  'Servo.read': {
    signature: 'servo.read()',
    category: 'io',
    limits: 'Возвращает заданный угол, а не измерение положения физического вала.',
    example: 'int angle = servo.read();',
  },
  'Servo.detach': {
    signature: 'servo.detach()',
    category: 'io',
    limits: 'Останавливает сигнал Servo и оставляет вывод в состоянии LOW.',
    example: 'servo.detach();',
  },
  readUltrasonicCm: {
    signature: 'readUltrasonicCm(triggerPin, echoPin)',
    category: 'io',
    limits:
      'Встроенная команда ASA для датчика с раздельными Trigger и Echo. Измеряет время импульса через pulseIn. Нельзя вызывать из обработчика прерывания.',
    example: 'int distance = readUltrasonicCm(7, 8);',
  },
  setup: {
    signature: 'void setup()',
    category: 'program',
    limits:
      'Вызывается один раз до loop() при каждом запуске или сбросе. Объявите функцию без аргументов с типом void.',
    example: 'void setup() {\n  pinMode(13, OUTPUT);\n  digitalWrite(13, HIGH);\n}',
  },
  loop: {
    signature: 'void loop()',
    category: 'program',
    limits:
      'Начинается после завершения setup(). Планировщик ограничивает число операций за один шаг симуляции.',
    example:
      'void loop() {\n  digitalWrite(13, HIGH);\n  delay(500);\n  digitalWrite(13, LOW);\n  delay(500);\n}',
  },
  pinMode: {
    signature: 'pinMode(pin, mode)',
    category: 'io',
    limits: 'pin — D0–D13 или A0–A5; mode — INPUT, INPUT_PULLUP или OUTPUT.',
    example: 'pinMode(2, INPUT_PULLUP);',
  },
  digitalWrite: {
    signature: 'digitalWrite(pin, level)',
    category: 'io',
    limits: 'pin — D0–D13 или A0–A5; level — LOW или HIGH.',
    example: 'digitalWrite(13, HIGH);',
  },
  digitalRead: {
    signature: 'digitalRead(pin)',
    category: 'io',
    limits: 'pin — D0–D13 или A0–A5; результат LOW или HIGH.',
    example: 'int pressed = digitalRead(2);',
  },
  analogRead: {
    signature: 'analogRead(pin)',
    category: 'io',
    limits: 'Аналоговые входы A0–A5; результат 0–1023.',
    example: 'Serial.begin(9600);\nint value = analogRead(A0);\nSerial.println(value);',
  },
  analogWrite: {
    signature: 'analogWrite(pin, value)',
    category: 'io',
    limits:
      'ШИМ переключает выход между 0 и 5 В. Частота на D5 и D6 равна 980 Гц, на D3, D9, D10 и D11 — 490 Гц. Значение 0 задаёт LOW, 255 задаёт HIGH. На остальных цифровых выводах уровень меняется при значении 128.',
    example: 'analogWrite(9, 128);',
  },
  delay: {
    signature: 'delay(milliseconds)',
    category: 'time',
    limits:
      'Укажите целое число от 0 до 4294967295 мс. Прерывания продолжают работать во время паузы. В обработчике прерывания задержка недоступна.',
    example: 'delay(1000);',
  },
  delayMicroseconds: {
    signature: 'delayMicroseconds(microseconds)',
    category: 'time',
    limits: 'Целое число от 0 до 65535 мкс. Нельзя использовать внутри обработчика прерывания.',
    example: 'delayMicroseconds(50);',
  },
  tone: {
    signature: 'tone(pin, frequency[, duration])',
    category: 'time',
    limits: 'D0–D13; 1–20000 Гц; поддерживаемая звуковая нагрузка.',
    example: 'tone(8, 440, 500);',
  },
  noTone: {
    signature: 'noTone(pin)',
    category: 'time',
    limits: 'Останавливает tone() на указанном цифровом выводе.',
    example: 'noTone(8);',
  },
  map: {
    signature: 'map(value, fromLow, fromHigh, toLow, toHigh)',
    category: 'math',
    limits: 'Целочисленное линейное преобразование диапазона.',
    example: 'int sensor = analogRead(A0);\nint pwm = map(sensor, 0, 1023, 0, 255);',
  },
  constrain: {
    signature: 'constrain(value, minimum, maximum)',
    category: 'math',
    limits: 'Ограничивает число указанными границами.',
    example: 'int value = analogRead(A0);\nvalue = constrain(value, 0, 255);',
  },
  abs: {
    signature: 'abs(value)',
    category: 'math',
    limits: 'Числовое абсолютное значение.',
    example: 'int offset = analogRead(A0) - 512;\nint magnitude = abs(offset);',
  },
  min: {
    signature: 'min(left, right)',
    category: 'math',
    limits: 'Возвращает меньшее числовое значение.',
    example: 'int limited = min(analogRead(A0), 255);',
  },
  max: {
    signature: 'max(left, right)',
    category: 'math',
    limits: 'Возвращает большее числовое значение.',
    example: 'int limited = max(analogRead(A0) - 512, 0);',
  },
  millis: {
    signature: 'millis()',
    category: 'time',
    limits: 'Время текущего шага симуляции, не счётчик инструкций AVR.',
    example: 'unsigned long now = millis();',
  },
  micros: {
    signature: 'micros()',
    category: 'time',
    limits: 'Время симуляции в мкс; точность тактов AVR не моделируется.',
    example: 'unsigned long now = micros();',
  },
  pulseIn: {
    signature: 'pulseIn(pin, level[, timeout])',
    category: 'time',
    limits:
      'Возвращает длительность импульса HIGH или LOW в микросекундах. При превышении времени ожидания возвращает 0. Нельзя вызывать из обработчика прерывания.',
    example: 'long width = pulseIn(7, HIGH, 1000);',
  },
  random: {
    signature: 'random() / random([min,] max)',
    category: 'math',
    limits: 'AVR 1.8.6: повторяемая последовательность; max исключён.',
    example: 'long value = random(0, 100);',
  },
  randomSeed: {
    signature: 'randomSeed(seed)',
    category: 'math',
    limits: 'unsigned long; ноль не меняет последовательность.',
    example: 'randomSeed(42);',
  },
  'Serial.begin': {
    signature: 'Serial.begin(baudRate)',
    category: 'serial',
    limits:
      'Скорость задаётся положительным целым числом до 4294967295. Монитор передаёт байты без моделирования отдельных битов UART.',
    example: 'Serial.begin(9600);',
  },
  'Serial.end': {
    signature: 'Serial.end()',
    category: 'serial',
    limits:
      'Очищает непрочитанные байты. История вывода остаётся в мониторе. Для продолжения снова вызовите Serial.begin().',
    example: 'Serial.begin(9600);\nSerial.end();',
  },
  'Serial.print': {
    signature: 'Serial.print(value[, format])',
    category: 'serial',
    limits:
      'Для целого укажите DEC, HEX, OCT или BIN, для дробного числа — от 0 до 9 знаков после точки. Текст и char выводятся без второго аргумента. В истории остаётся до 256 записей.',
    example: 'Serial.begin(9600);\nSerial.print(255, HEX);',
  },
  'Serial.println': {
    signature: 'Serial.println([value[, format]])',
    category: 'serial',
    limits:
      'Для целых доступны DEC, HEX, OCT и BIN. У дробного числа можно задать от 0 до 9 знаков после точки. Без аргументов выводится только перенос строки.',
    example: 'Serial.begin(9600);\nSerial.println(3.125, 3);',
  },
  'Serial.available': {
    signature: 'Serial.available()',
    category: 'serial',
    limits:
      'После Serial.begin() возвращает число байтов в очереди приёма, максимум 256. Одна буква в UTF-8 может занять несколько байтов.',
    example: 'int pending = Serial.available();\nSerial.println(pending);',
  },
  'Serial.read': {
    signature: 'Serial.read()',
    category: 'serial',
    limits:
      'После Serial.begin() извлекает первый байт из очереди. Если данных нет, сразу возвращает −1. Сохраните результат в int, чтобы отличить −1 от 255.',
    example: 'int incoming = Serial.read();\nSerial.println(incoming);',
  },
  'Serial.peek': {
    signature: 'Serial.peek()',
    category: 'serial',
    limits:
      'После Serial.begin() возвращает байт от 0 до 255, сохраняя его в очереди. При пустой очереди сразу возвращает −1.',
    example: 'int nextByte = Serial.peek();\nSerial.println(nextByte);',
  },
  'Serial.write': {
    signature: 'Serial.write(value)',
    category: 'serial',
    limits:
      'Принимает один байт или строку и возвращает число отправленных байтов. Монитор показывает текст в UTF-8. Вариант с буфером и длиной недоступен.',
    example: 'Serial.begin(9600);\nSerial.write(65);',
  },
  'Serial.setTimeout': {
    signature: 'Serial.setTimeout(ms)',
    category: 'serial',
    limits:
      'От 0 до 4294967295 мс времени симуляции. По умолчанию 1000 мс. При чтении строки или числа отсчёт начинается заново после каждого байта.',
    example: 'Serial.begin(9600);\nSerial.setTimeout(100);',
  },
  'Serial.readString': {
    signature: 'Serial.readString()',
    category: 'serial',
    limits:
      'Возвращает до 1024 байт UTF-8 после паузы, заданной через Serial.setTimeout(). При отсутствии данных вернёт пустую строку. Нельзя вызывать из обработчика прерывания.',
    example:
      'Serial.begin(9600);\nSerial.setTimeout(100);\nString message = Serial.readString();\nSerial.println(message);',
  },
  'Serial.readStringUntil': {
    signature: 'Serial.readStringUntil(delimiter)',
    category: 'serial',
    limits:
      'Поглощает один байт разделителя, оставляя его за пределами строки. По тайм-ауту возвращает уже прочитанное. Лимит строки 1024 байта. Нельзя вызывать из обработчика прерывания.',
    example:
      "Serial.begin(9600);\nString line = Serial.readStringUntil('\\n');\nSerial.println(line);",
  },
  'Serial.parseInt': {
    signature: 'Serial.parseInt()',
    category: 'serial',
    limits:
      'Пропускает текст до цифры или минуса и читает десятичное число типа long. Оставляет следующий разделитель во входной очереди. По тайм-ауту без числа возвращает 0. Только без аргументов и вне обработчика прерывания.',
    example: 'Serial.begin(9600);\nlong count = Serial.parseInt();\nSerial.println(count);',
  },
  'Serial.parseFloat': {
    signature: 'Serial.parseFloat()',
    category: 'serial',
    limits:
      'Читает десятичную дробь с точкой, без экспоненты. Следующий разделитель остаётся в очереди. По тайм-ауту без числа возвращает 0. Только без аргументов и вне обработчика прерывания.',
    example:
      'Serial.begin(9600);\nfloat reading = Serial.parseFloat();\nSerial.println(reading, 2);',
  },
  digitalPinToInterrupt: {
    signature: 'digitalPinToInterrupt(pin)',
    category: 'io',
    limits:
      'На Uno вывод D2 даёт номер 0, D3 даёт 1, остальные выводы дают −1. В attachInterrupt передавайте номер прерывания.',
    example: 'int irq = digitalPinToInterrupt(2);',
  },
  attachInterrupt: {
    signature: 'attachInterrupt(interrupt, handler, mode)',
    category: 'io',
    limits:
      'На Uno доступны D2 и D3. Задайте LOW, CHANGE, RISING или FALLING. Перед setup() объявите функцию void onEdge() без параметров. В обработчике нельзя ждать через delay, pulseIn или чтение строки и числа из Serial.',
    example:
      'pinMode(2, INPUT_PULLUP);\nattachInterrupt(digitalPinToInterrupt(2), onEdge, FALLING);',
  },
  detachInterrupt: {
    signature: 'detachInterrupt(interrupt)',
    category: 'io',
    limits: 'Снимает обработчик INT0 на D2 или INT1 на D3. Режим самого вывода сохраняется.',
    example: 'detachInterrupt(digitalPinToInterrupt(2));',
  },
  interrupts: {
    signature: 'interrupts()',
    category: 'control',
    limits:
      'Возобновляет вызовы обработчиков после noInterrupts(). Для каждого источника может ожидать один вызов.',
    example: 'noInterrupts();\nint sample = digitalRead(2);\ninterrupts();',
  },
  noInterrupts: {
    signature: 'noInterrupts()',
    category: 'control',
    limits:
      'Отключает вызовы внешних прерываний и таймера. Несколько событий одного источника могут объединиться. Завершайте короткий участок кода командой interrupts().',
    example: 'noInterrupts();\nint level = digitalRead(2);\ninterrupts();',
  },
  'TimerOne.h': {
    signature: '#include <TimerOne.h>',
    category: 'time',
    limits:
      'Поместите подключение и обработчик перед setup(). Встроенный адаптер поддерживает один периодический обработчик. Регистры AVR и сторонний код не загружаются.',
    example: '#include <TimerOne.h>\nvolatile unsigned long ticks = 0;\nvoid onTick() { ticks++; }',
  },
  'Timer1.initialize': {
    signature: 'Timer1.initialize([microseconds])',
    category: 'time',
    limits:
      'Задаёт целый период от 1 до 4294967295 мкс времени симуляции. По умолчанию период равен одной секунде. Отсчёт начинается заново.',
    example: 'Timer1.initialize(1000);',
  },
  'Timer1.attachInterrupt': {
    signature: 'Timer1.attachInterrupt(handler[, microseconds])',
    category: 'time',
    limits:
      'Подключите TimerOne.h и объявите void onTick() перед setup(). Обработчик должен завершаться без ожиданий и вызовов delay. Вторым аргументом можно задать период в мкс.',
    example: 'Timer1.initialize(1000);\nTimer1.attachInterrupt(onTick);',
  },
  'Timer1.detachInterrupt': {
    signature: 'Timer1.detachInterrupt()',
    category: 'time',
    limits: 'Снимает обработчик Timer1, сохраняя период и ход таймера.',
    example: 'Timer1.detachInterrupt();',
  },
  'Timer1.start': {
    signature: 'Timer1.start()',
    category: 'time',
    limits:
      'Перезапускает отсчёт на полный заданный период. Обработчик должен быть подключён отдельно.',
    example: 'Timer1.start();',
  },
  'Timer1.stop': {
    signature: 'Timer1.stop()',
    category: 'time',
    limits:
      'Приостанавливает отсчёт Timer1. Сохраняет период и обработчик для нового запуска через Timer1.start().',
    example: 'Timer1.stop();',
  },
  RISING: {
    signature: 'RISING',
    category: 'constant',
    limits:
      'Срабатывает при переходе от LOW к HIGH. Если кнопка соединяет вход с подтяжкой и землю, это отпускание. Объявите void onEdge() перед setup().',
    example:
      'pinMode(2, INPUT_PULLUP);\nattachInterrupt(digitalPinToInterrupt(2), onEdge, RISING);',
  },
  FALLING: {
    signature: 'FALLING',
    category: 'constant',
    limits:
      'Срабатывает при переходе от HIGH к LOW. Если кнопка соединяет вход с подтяжкой и землю, это нажатие. Объявите void onEdge() перед setup().',
    example:
      'pinMode(2, INPUT_PULLUP);\nattachInterrupt(digitalPinToInterrupt(2), onEdge, FALLING);',
  },
  CHANGE: {
    signature: 'CHANGE',
    category: 'constant',
    limits:
      'Срабатывает при обоих переходах. Одно нажатие с отпусканием даёт два события. Объявите void onEdge() перед setup().',
    example:
      'pinMode(2, INPUT_PULLUP);\nattachInterrupt(digitalPinToInterrupt(2), onEdge, CHANGE);',
  },
  HIGH: {
    signature: 'HIGH',
    category: 'constant',
    limits: 'Высокий цифровой уровень.',
    example: 'digitalWrite(13, HIGH);',
  },
  LOW: {
    signature: 'LOW',
    category: 'constant',
    limits: 'Низкий цифровой уровень.',
    example: 'digitalWrite(13, LOW);',
  },
  INPUT: {
    signature: 'INPUT',
    category: 'constant',
    limits: 'Высокоомный цифровой вход.',
    example: 'pinMode(2, INPUT);',
  },
  INPUT_PULLUP: {
    signature: 'INPUT_PULLUP',
    category: 'constant',
    limits: 'Внутренняя подтяжка моделируется как 20 кОм.',
    example: 'pinMode(2, INPUT_PULLUP);',
  },
  OUTPUT: {
    signature: 'OUTPUT',
    category: 'constant',
    limits: 'Режим цифрового выхода.',
    example: 'pinMode(13, OUTPUT);',
  },
  LED_BUILTIN: {
    signature: 'LED_BUILTIN',
    category: 'constant',
    limits: 'Встроенный светодиод Uno на D13.',
    example: 'digitalWrite(LED_BUILTIN, HIGH);',
  },
} as const satisfies Readonly<Record<ArduinoTextCommand, ArduinoCommandReferenceMetadata>>;

type ArduinoLanguageReferenceMetadata = Omit<
  ArduinoCommandReferenceEntry,
  'id' | 'status' | 'summary'
>;

const LANGUAGE_REFERENCE_METADATA = {
  comment: {
    command: 'comment',
    title: 'Комментарий',
    signature: '// текст или /* текст */',
    category: 'basics',
    limits: 'Комментарий нужен человеку и не меняет электрический расчёт.',
    example: '// Включаем светодиод на D13',
  },
  statement: {
    command: 'statement',
    title: 'Строка команды и блок',
    signature: 'команда;  { команды }',
    category: 'basics',
    limits:
      'Простая команда заканчивается точкой с запятой; фигурные скобки нужны вокруг тела setup, loop, if и поддерживаемых циклов.',
    example: 'digitalWrite(13, HIGH);',
  },
  'type-int': {
    command: 'int',
    title: 'Целое число',
    signature: 'int имя = значение;',
    category: 'types',
    limits:
      'int Uno: от −32768 до 32767. Дробь при присваивании усекается к нулю; знаковое переполнение даёт ошибку.',
    example: 'int sensor = analogRead(A0);',
  },
  'type-long': {
    command: 'long',
    title: 'Большое целое число',
    signature: 'long / unsigned long',
    category: 'types',
    limits:
      '32-битные целые: long со знаком, unsigned long от 0 до 4294967295 с переходом через ноль при переполнении.',
    example: 'unsigned long now = millis();',
  },
  'type-float': {
    command: 'float',
    title: 'Дробное число',
    signature: 'float / double',
    category: 'types',
    limits:
      'На Uno float и double имеют одинаковую 32-битную точность. Например, 5/2 даёт 2, а 5.0/2 — 2.5. Бесконечность и NaN не допускаются.',
    example: 'float voltage = analogRead(A0) * 5.0 / 1023.0;',
  },
  'type-bool': {
    command: 'bool',
    title: 'Логическое значение',
    signature: 'bool имя = true;',
    category: 'types',
    limits:
      'Ноль преобразуется в false, любое ненулевое число — в true. Значение сохраняется между тиками в своей области видимости.',
    example: 'bool pressed = digitalRead(2) == LOW;',
  },
  'type-byte': {
    command: 'byte',
    title: 'Число для байта',
    signature: 'byte имя = значение;',
    category: 'types',
    limits:
      'Целое без знака от 0 до 255. При присваивании целого сохраняются младшие 8 бит: после 255 инкремент даёт 0.',
    example: 'byte brightness = 128;',
  },
  'type-char': {
    command: 'char',
    title: 'Один символ',
    signature: "char marker = 'A';",
    category: 'types',
    limits:
      'Одинарные кавычки задают один байт. char(65) и (char)65 дают букву A. В выражении marker + 1 используется числовой код символа.',
    example: "Serial.begin(9600);\nchar marker = 'A';\nSerial.println(marker);",
  },
  'type-text': {
    command: 'String',
    title: 'Текстовая строка',
    signature: 'String label = "Pin ";',
    category: 'types',
    limits:
      'Максимальный размер — 1024 байта UTF-8. String() создаёт пустую строку. String(n, base) принимает основание 2–36, а String(x, digits) для дроби выводит 0–9 знаков. Соединяйте строки через + или +=, сравнивайте через == или !=. Чтение по индексу [i] и charAt(i) возвращает один байт. Доступны substring, startsWith, endsWith, indexOf, equals, equalsIgnoreCase, toInt и toFloat. Вызывайте trim, replace, remove, concat, toUpperCase и toLowerCase отдельными командами. Смена регистра и equalsIgnoreCase учитывают только латинские буквы ASCII.',
    example:
      'Serial.begin(9600);\nString label = "Pin ";\nlabel += String(13);\nSerial.println(label);',
  },
  array: {
    command: 'array',
    title: 'Массив значений',
    signature: 'тип имя[размер] / тип имя[строки][столбцы]',
    category: 'types',
    limits:
      'Числовые массивы с одним или двумя измерениями вмещают до 2048 элементов. Индексы целые и начинаются с нуля. Первый размер можно опустить при инициализации списком. Чтение за границами массива вызывает ошибку.',
    example:
      'const byte leds[] = {12, 13};\npinMode(leds[1], OUTPUT);\ndigitalWrite(leds[1], HIGH);',
  },
  volatile: {
    command: 'volatile',
    title: 'Общая переменная для прерываний',
    signature: 'volatile тип имя = значение;',
    category: 'types',
    limits:
      'Поместите переменную и обработчик перед setup(). Для чтения многобайтного счётчика без прерываний используйте noInterrupts() и interrupts(). Само слово volatile не защищает от прерывания.',
    example: 'volatile unsigned long edges = 0;\nvoid onEdge() { edges++; }',
  },
  constant: {
    command: 'const',
    title: 'Именованная константа',
    signature: 'const тип имя = значение;',
    category: 'types',
    limits:
      'Начальное значение обязательно; последующее присваивание или инкремент запрещены и дают ошибку проверки.',
    example: 'const int ledPin = 13;',
  },
  assignment: {
    command: 'assignment',
    title: 'Записать или изменить переменную',
    signature: '=  +=  -=  *=  /=',
    category: 'types',
    limits:
      'Тип и значение сохраняются через паузы. Локальная переменная исчезает при выходе из своего блока; Reset начинает программу заново.',
    example: 'int counter = 0;\ncounter += 1;',
  },
  if: {
    command: 'if',
    title: 'Выполнить при условии',
    signature: 'if (условие) { ... }',
    category: 'control',
    limits: 'Тело выполняется, только когда числовое условие не равно нулю.',
    example: 'if (digitalRead(2) == HIGH) {\n  digitalWrite(13, HIGH);\n}',
  },
  'if-else': {
    command: 'if-else',
    title: 'Выбрать одну из двух ветвей',
    signature: 'if (...) { ... } else { ... }',
    category: 'control',
    limits: 'Поддерживаются if, else if и else; выполняется подходящая ветвь.',
    example:
      'if (digitalRead(2) == HIGH) {\n  digitalWrite(13, HIGH);\n} else {\n  digitalWrite(13, LOW);\n}',
  },
  for: {
    command: 'for',
    title: 'Цикл со счётчиком',
    signature: 'for (начало; условие; шаг) { ... }',
    category: 'control',
    limits:
      'Повторяет тело, пока условие истинно; шаг меняет счётчик. Есть защитный лимит операций.',
    example: 'for (int i = 0; i < 3; i += 1) {\n  digitalWrite(13, HIGH);\n}',
  },
  while: {
    command: 'while',
    title: 'Цикл пока условие истинно',
    signature: 'while (условие) { ... }',
    category: 'control',
    limits: 'Повторяет тело, пока условие истинно; есть защитный лимит операций.',
    example: 'int count = 0;\nwhile (count < 3) {\n  count++;\n}',
  },
  switch: {
    command: 'switch',
    title: 'Выбор из нескольких вариантов',
    signature: 'switch (value) { case ... }',
    category: 'control',
    limits: 'Целочисленные варианты и константные метки. Объявления ветвей — в блоках.',
    example: 'switch (1) {\n  case 1: digitalWrite(13, HIGH); break;\n}',
  },
  'do-while': {
    command: 'do-while',
    title: 'Цикл с проверкой в конце',
    signature: 'do { ... } while (...);',
    category: 'control',
    limits:
      'Тело выполняется хотя бы раз. Следите за числом повторений, планировщик ограничивает количество операций за шаг.',
    example: 'int n=0;\ndo {n++;} while(n<3);',
  },
  comparison: {
    command: 'comparison',
    title: 'Больше и меньше',
    signature: '<  <=  >  >=',
    category: 'logic',
    limits: 'Результат сравнения — 1 (истина) или 0 (ложь).',
    example: 'if (analogRead(A0) >= 512) {\n  digitalWrite(13, HIGH);\n}',
  },
  equality: {
    command: 'equality',
    title: 'Равно и не равно',
    signature: '==  !=',
    category: 'logic',
    limits: 'Для сравнения используйте ==; один знак = записывает значение в переменную.',
    example: 'bool released = digitalRead(2) != LOW;',
  },
  'logical-and': {
    command: 'logical-and',
    title: 'Логическое И',
    signature: 'условие1 && условие2',
    category: 'logic',
    limits: 'Истина получается, только когда истинны оба условия.',
    example:
      'int sensor = analogRead(A0);\nif (sensor > 300 && sensor < 700) {\n  digitalWrite(13, HIGH);\n}',
  },
  'logical-or': {
    command: 'logical-or',
    title: 'Логическое ИЛИ',
    signature: 'условие1 || условие2',
    category: 'logic',
    limits: 'Истина получается, когда истинно хотя бы одно условие.',
    example:
      'if (digitalRead(2) == HIGH || digitalRead(7) == HIGH) {\n  digitalWrite(13, HIGH);\n}',
  },
  'logical-not': {
    command: 'logical-not',
    title: 'Логическое НЕ',
    signature: '!условие',
    category: 'logic',
    limits: 'Меняет истину на ложь и ложь на истину.',
    example: 'bool pressed = digitalRead(2) == LOW;\nif (!pressed) {\n  digitalWrite(13, LOW);\n}',
  },
  arithmetic: {
    command: 'arithmetic',
    title: 'Арифметические действия',
    signature: '+  -  *  /  %  ++  --',
    category: 'math',
    limits:
      '++n: новое, n++: прежнее. ++/--: скаляры кроме const/bool. Деление на ноль и знаковое переполнение — ошибка.',
    example: 'int n = 1;\nint previous = n++;\nint current = ++n;',
  },
} as const satisfies Readonly<Record<ArduinoLanguageFeature, ArduinoLanguageReferenceMetadata>>;

export const ARDUINO_LANGUAGE_REFERENCE: readonly ArduinoCommandReferenceEntry[] = (
  Object.keys(ARDUINO_LANGUAGE_FEATURE_SUPPORT) as ArduinoLanguageFeature[]
).map((feature) => ({
  id: `language:${feature}`,
  ...LANGUAGE_REFERENCE_METADATA[feature],
  ...ARDUINO_LANGUAGE_FEATURE_SUPPORT[feature],
}));

export const ARDUINO_COMMAND_REFERENCE: readonly ArduinoCommandReferenceEntry[] = (
  Object.keys(ARDUINO_TEXT_COMMAND_SUPPORT) as ArduinoTextCommand[]
).map((command) => ({
  id: `command:${command}`,
  command,
  title: ARDUINO_COMMAND_TITLES[command],
  ...REFERENCE_METADATA[command],
  ...ARDUINO_TEXT_COMMAND_SUPPORT[command],
}));

export const ARDUINO_REFERENCE_ENTRIES: readonly ArduinoCommandReferenceEntry[] = [
  ...ARDUINO_LANGUAGE_REFERENCE,
  ...ARDUINO_COMMAND_REFERENCE,
];

export function arduinoSupportStatusLabel(status: ArduinoSupportStatus): string {
  if (status === 'supported') return 'Работает';
  if (status === 'limited') return 'Работает с ограничениями';
  return 'Не исполняется';
}

export function filterArduinoCommandReference(
  query: string,
  category: ArduinoCommandCategory | 'all',
): readonly ArduinoCommandReferenceEntry[] {
  const needle = query.trim().toLocaleLowerCase('ru');
  return ARDUINO_REFERENCE_ENTRIES.filter((entry) => {
    if (category !== 'all' && entry.category !== category) return false;
    if (!needle) return true;
    return [
      entry.command,
      entry.title,
      entry.signature,
      entry.summary,
      entry.limits,
      entry.command.startsWith('Servo') ? 'библиотеки библиотека libraries серво сервопривод' : '',
      entry.command.startsWith('Timer') ? 'TimerOne Timer1 таймер' : '',
      ARDUINO_COMMAND_CATEGORY_LABELS[entry.category],
      ARDUINO_COMMAND_CATEGORY_SEARCH_TERMS[entry.category],
    ]
      .join(' ')
      .toLocaleLowerCase('ru')
      .includes(needle);
  });
}

export function insertArduinoSnippet(
  source: string,
  snippet: string,
  position: number,
): { readonly source: string; readonly cursor: number } {
  const at = Math.max(0, Math.min(source.length, Math.trunc(position)));
  const before = source.slice(0, at);
  const after = source.slice(at);
  const leadingBreak = before.length > 0 && !before.endsWith('\n') ? '\n' : '';
  const trailingBreak = after.length > 0 && !after.startsWith('\n') ? '\n' : '';
  const insertion = `${leadingBreak}${snippet}${trailingBreak}`;
  return {
    source: `${before}${insertion}${after}`,
    cursor: before.length + insertion.length,
  };
}

export function arduinoSnippetDropTarget(
  source: string,
  pointerY: number,
  scrollTop: number,
  fontSize: number,
): ArduinoSnippetDropTarget {
  const lineHeight = Math.max(1, fontSize * 1.45);
  const lineCount = source.split('\n').length;
  const lineIndex = Math.max(
    0,
    Math.min(
      lineCount,
      Math.round((pointerY + scrollTop - ARDUINO_EDITOR_PADDING_TOP) / lineHeight),
    ),
  );
  let position = source.length;
  if (lineIndex < lineCount) {
    position = 0;
    for (let index = 0; index < lineIndex; index += 1) {
      position = source.indexOf('\n', position) + 1;
    }
  }
  return {
    lineIndex,
    position,
    top: ARDUINO_EDITOR_PADDING_TOP + lineIndex * lineHeight - scrollTop,
  };
}
