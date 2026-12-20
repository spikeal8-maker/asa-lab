import { STUDIO_RANGE_PORTS } from '@asa-lab/robotics/world-document';
export const commands = [
  [
    'motors.set("left", "forward", 100)',
    'Выберите мотор (left, right или all), направление (forward — вперёд, backward — назад) и мощность от 0 до 100%.',
  ],
  [
    'motors.wheels(100, -50)',
    'Задать мощность левого и правого колёс от −100 до 100%. Отрицательное значение включает обратный ход.',
  ],
  [
    'motors.turn("right", 40)',
    'Развернуться на месте влево (left) или вправо (right) с мощностью от 0 до 100%.',
  ],
  ['wait(0.8)', 'Подождать 0,8 секунды модельного времени.'],
  ['motors.stop()', 'Отключить оба мотора.'],
  [
    'if sensors.distance_cm() > 60:',
    'Сравнить показание переднего дальномера с порогом в сантиметрах. При отсутствии эха датчик Studio возвращает 999.',
  ],
  ['motors.set("all", "forward", 45)', 'Двигаться прямо на 45% мощности обоих моторов.'],
  ['motors.set("all", "backward", 30)', 'Включить задний ход.'],
  ['motors.stop("right")', 'Остановить только правый мотор.'],
  ['motors.stop("left")', 'Остановить только левый мотор.'],
  ['motors.wheels(20, 45)', 'Повернуть по дуге влево. Радиус зависит от соотношения скоростей.'],
  ['motors.turn("left", 35)', 'Развернуться влево вокруг центра шасси.'],
  ['motors.wheels(35, 35)\nwait(1)\nmotors.stop()', 'Проехать одну секунду и остановиться.'],
  [
    'motors.turn("right", 40)\nwait(0.4)\nmotors.stop()',
    'Короткий поворот направо с остановкой. Подберите время для своего шасси.',
  ],
  [
    'if sensors.distance_cm() < 25:\n    motors.stop()\nelse:\n    motors.wheels(30, 30)',
    'Дальномер. В цикле остановиться ближе 25 см, иначе ехать вперёд.',
  ],
  [
    'for _ in range(4):\n    motors.wheels(45, 45)\n    wait(0.7)\n    motors.turn("right", 40)\n    wait(0.4)\nmotors.stop()',
    'Повторить проезд и поворот четыре раза. Подстройте время поворота под нагрузку.',
  ],
] as const;
export const ev3Commands = [
  ...commands,
  [
    'if sensors.on_mark():',
    'Датчик S3 находится над линией, кривой или цветной областью разметки.',
  ],
  [
    'if sensors.color() == "#ff0000":',
    'Сравнить цвет под S3 с кодом #RRGGBB из панели «Устройства». Используйте == для совпадения или != для отличия.',
  ],
  ['motors.lift(0)', 'Опустить вилку EV3. Подведите её вплотную к лёгкому грузу шириной до 56 мм.'],
  ['motors.lift(105)', 'Поднять вилку к корпусу. Оставьте время на движение.'],
] as const;
export const cppCommands = [
  [
    'motors.set(Motor::Left, Direction::Forward, 100);',
    'Выберите мотор Left, Right или All, направление Forward или Backward и мощность от 0 до 100%.',
  ],
  ['motors.wheels(100, -50);', commands[1][1]],
  [
    'motors.turn(Turn::Right, 40);',
    'Развернуться на месте. Направление — Turn::Left или Turn::Right.',
  ],
  ['wait(0.8);', commands[3][1]],
  ['motors.stop(Motor::All);', commands[4][1]],
  ['if (sensors.distance_cm() > 60) { motors.wheels(25, 25); }', commands[5][1]],
  [
    'motors.set(Motor::All, Direction::Forward, 45);',
    'Двигаться прямо на 45% мощности обоих моторов.',
  ],
  ['motors.set(Motor::All, Direction::Backward, 30);', 'Включить задний ход.'],
  ['motors.stop(Motor::Right);', 'Остановить только правый мотор.'],
  ['motors.stop(Motor::Left);', 'Остановить только левый мотор.'],
  ['motors.wheels(20, 45);', 'Повернуть по дуге влево. Радиус зависит от соотношения скоростей.'],
  ['motors.turn(Turn::Left, 35);', 'Развернуться влево вокруг центра шасси.'],
  ['motors.wheels(35, 35);\nwait(1);\nmotors.stop();', 'Проехать одну секунду и остановиться.'],
  [
    'motors.turn(Turn::Right, 40);\nwait(0.4);\nmotors.stop();',
    'Короткий поворот направо с остановкой. Подберите время для своего шасси.',
  ],
  [
    'if (sensors.distance_cm() < 25) {\n  motors.stop();\n} else {\n  motors.wheels(30, 30);\n}',
    'Дальномер. В цикле остановиться ближе 25 см, иначе ехать вперёд.',
  ],
  [
    'for (int i = 0; i < 4; i++) {\n  motors.wheels(45, 45);\n  wait(0.7);\n  motors.turn(Turn::Right, 40);\n  wait(0.4);\n}\nmotors.stop();',
    'Повторить проезд и поворот четыре раза. Подстройте время поворота под нагрузку.',
  ],
] as const;
export const cppSerialCommands = [
  ...cppCommands,
  [
    'Serial.println("Готово");',
    'Вывести строку в последовательный монитор. Вызовите Serial.begin(9600) в setup().',
  ],
] as const;

export const cppEv3Commands = [
  ...cppCommands,
  ['motors.lift(0);', 'Опустить вилку EV3. Угол 105° поднимает её к корпусу.'],
  ['motors.lift(105);', 'Поднять вилку. Оставьте время на движение.'],
  [
    'if (sensors.on_mark()) { motors.stop(); }',
    'Остановить робот, когда датчик S3 окажется над разметкой.',
  ],
] as const;

// Insert whole statements. A drop on setup/loop or a closing brace must
// stay inside the function. Preserve nested indentation and selected text.
export function insertStudioCommand(
  source: string,
  cpp: boolean,
  code: string,
  from: number,
  to: number,
  dropLine?: number,
) {
  // A named command is a top-level declaration even when dropped inside loop().
  const definition = /^(?:def|void) (\w+)\(/.exec(code);
  if (definition) {
    const existing = source.split('\n').findIndex((row) => row.startsWith(definition[0]));
    if (existing >= 0) {
      const start = source
        .split('\n')
        .slice(0, existing)
        .reduce((sum, s) => sum + s.length + 1, 0);
      return { text: source, caret: start + definition[0].length };
    }
    const offset = source.search(/^(?:def|void) (?:setup|loop)\(/m);
    const at = offset < 0 ? 0 : offset;
    const inserted = code + '\n\n';
    return { text: source.slice(0, at) + inserted + source.slice(at), caret: at + code.length };
  }
  const rows = source.split('\n');
  const header = cpp ? /^\s*void\s+(loop|setup)\s*\(\s*\)\s*\{/ : /^def\s+(loop|setup)\s*\(\s*\):/;
  const first = rows.findIndex((row) => header.test(row));
  let line = dropLine ?? source.slice(0, from).split('\n').length - 1;
  if (first >= 0 && line <= first) line = first + 1;
  if (header.test(rows[line] ?? '')) line++;
  if (cpp && first >= 0) {
    const last = rows.reduce((at, row, i) => (/^}/.test(row) ? i : at), -1);
    if (last > first) line = Math.min(last, line);
  }
  const row = rows[line] ?? '';
  const base = rows.slice(0, line).reduce((n, text) => n + text.length + 1, 0);
  const indent = row.match(/^[ \t]*/)?.[0] ?? '';
  const unit = cpp ? '  ' : '    ';
  let padding = indent;
  if (cpp && /^\s*}/.test(row)) padding += unit;
  else if (first >= 0 && !padding && line > first) padding = unit;
  const selected = dropLine === undefined && to > from && from >= base;
  const start = selected ? from : Math.min(base, source.length);
  const end = selected ? to : start;
  const snippet = code.endsWith(':') ? code + '\n    motors.stop()' : code;
  const prefix = selected ? '' : (base > source.length ? '\n' : '') + padding;
  const addition = prefix + snippet.replaceAll('\n', '\n' + padding) + (selected ? '' : '\n');
  return {
    text: source.slice(0, start) + addition + source.slice(end),
    caret: start + addition.length,
  };
}

type Suggestion = readonly [string, string];
/** Only offer executable snippets after a bare prefix at the start of a statement. */
export function studioCompletions(
  source: string,
  caret: number,
  commands: readonly Suggestion[],
  manual = false,
) {
  const current = source.slice(0, caret).split('\n').at(-1) ?? '';
  const prefix = current.trimStart();
  if (
    !/^[\w.]*$/.test(prefix) ||
    (!manual && prefix.length < 2) ||
    /^[\w.(]/.test(source.slice(caret))
  )
    return;
  const start = caret - prefix.length;
  const options = commands
    .filter(([code]) => code.toLowerCase().startsWith(prefix.toLowerCase()))
    .slice(0, 6);
  if (!options.length) return;
  return { start, caret, options, index: 0 };
}

export function studioTemplates(
  cpp: boolean,
  model: string | undefined,
  lineCount: number,
  arm = false,
): Suggestion[] {
  const items: Suggestion[] = [];
  const add = (py: string, c: string, help: string) => items.push([cpp ? c : py, help]);
  const call = (s: string, help: string) => add(s, s + ';', help);
  const show = (py: string, help: string, c = py) =>
    add('print(' + py + ')', 'Serial.println(' + c + ');', help);
  add('speed = 35', 'int speed = 35;', 'Переменная мощности. Подставьте speed вместо числа.');
  add(
    'count = 0\ncount += 1',
    'int count = 0;\ncount += 1;',
    'Создать счётчик и увеличить на единицу.',
  );
  add('# Начало опыта', '// Начало опыта', 'Оставить пояснение к программе.');
  add(
    'def setup():\n    pass',
    'void setup() { }',
    'Начальные действия, один раз при старте. Перейти к существующей функции или создать её.',
  );
  add(
    'def loop():\n    wait(0.02)',
    'void loop() { wait(0.02); }',
    'Действия на каждом шаге. Перейти к циклу или создать его.',
  );
  add(
    'def pause_for(seconds):\n    wait(seconds)',
    'void pause_for(float seconds) { wait(seconds); }',
    'Определить свою команду. Вызовите pause_for(0.5) из программы.',
  );
  add(
    'if millis() < 1000:\n    wait(0.1)\nelif millis() < 2000:\n    wait(0.2)\nelse:\n    wait(0.5)',
    'if (millis() < 1000) { wait(0.1); } else if (millis() < 2000) { wait(0.2); } else { wait(0.5); }',
    'Выбрать одну из трёх веток по времени опыта.',
  );
  add(
    'while millis() < 500:\n    wait(0.02)',
    'while (millis() < 500) { wait(0.02); }',
    'Цикл с проверкой условия до каждого шага.',
  );
  add(
    'for i in range(5):\n    if i == 2:\n        continue\n    wait(0.1)',
    'for (int i = 0; i < 5; i++) { if (i == 2) { continue; } wait(0.1); }',
    'Счётчик от 0 до 4. Пропустить третий шаг.',
  );
  add(
    'while True:\n    if millis() >= 500:\n        break\n    wait(0.02)',
    'while (true) { if (millis() >= 500) { break; } wait(0.02); }',
    'Выйти из цикла по условию.',
  );
  add(
    'if millis() > 5000:\n    return',
    'if (millis() > 5000) { return; }',
    'Завершить текущий вызов функции.',
  );
  add(
    'value = (12 + 8) * 3 / 2 - 1',
    'float value = (12 + 8) * 3 / 2 - 1;',
    'Вычислить значение с учётом порядка действий.',
  );
  add(
    'value = 0 < 5 and 3 != 2',
    'bool value = 0 < 5 && 3 != 2;',
    'Проверить оба условия одновременно.',
  );
  add(
    'value = not (1 > 2 or 0 == 1)',
    'bool value = !(1 > 2 || 0 == 1);',
    'Отрицание и логическое «или».',
  );
  const assign = (py: string, help: string, c = py) =>
    add('value = ' + py, 'float value = ' + c + ';', help);
  for (const [expr, help] of [
    ['int(3.8)', 'Отбросить дробную часть.'],
    ['float(5)', 'Число для дробных вычислений.'],
    ['abs(-5)', 'Модуль числа.'],
    ['min(15, 30)', 'Меньшее значение.'],
    ['max(15, 30)', 'Большее значение.'],
    ['map(512, 0, 1023, 0, 255)', 'Пересчитать из одного диапазона в другой.'],
    ['constrain(120, 0, 100)', 'Ограничить значение заданными границами.'],
    ['millis()', 'Прошло миллисекунд от старта модели.'],
    ['micros()', 'Время симуляции в микросекундах.'],
  ] as const)
    assign(expr, help);
  assign('random.randint(0, 100)', 'Случайное целое, включая границы.', 'random_int(0, 100)');
  assign('math.fmod(7.5, 2)', 'Остаток от деления.', 'fmod(7.5, 2)');
  call('delay(250)', 'Подождать 250 миллисекунд.');
  call(
    'delayMicroseconds(20000)',
    'Задать задержку в микросекундах. Шаг зависит от частоты симуляции.',
  );
  add(
    'while not input.key_pressed("space"):\n    wait(0.02)',
    'while (!input.keyPressed(Key::Space)) { wait(0.02); }',
    'Дождаться нажатия пробела.',
  );
  add(
    'present = input.pointer_available()',
    'bool present = input.pointerAvailable();',
    'Проверить, есть ли указатель над полем.',
  );
  for (const axis of ['x', 'y'])
    add(
      'if input.pointer_available():\n    ' + axis + ' = input.pointer_' + axis + '()',
      'if (input.pointerAvailable()) { float ' +
        axis +
        ' = input.pointer' +
        axis.toUpperCase() +
        '(); }',
      'Координата ' + axis.toUpperCase() + ' указателя на поле в сантиметрах.',
    );
  if (arm) {
    add(
      'for i in range(3):\n    robot.joint(1, i * 15)\n    wait(0.6)',
      'for (int i = 0; i < 3; i++) { armJoint(1, i * 15); wait(0.6); }',
      'Пошагово повернуть основание.',
    );
    return items;
  }
  add('print("Старт")', 'Serial.println("Старт");', 'Вывести сообщение в монитор.');
  assign(
    'serialAvailable()',
    'Число непрочитанных байтов во входном буфере.',
    'Serial.available()',
  );
  assign('serialRead()', 'Прочитать один байт или получить −1.', 'Serial.read()');
  add(
    'if input.key_pressed("up"):\n    motors.wheels(40, 40)\nelse:\n    motors.stop()',
    'if (input.keyPressed(Key::Up)) { motors.wheels(40, 40); } else { motors.stop(); }',
    'В цикле ехать, пока нажата стрелка вверх.',
  );
  add(
    'distance = sensors.distance_cm()',
    'float distance = sensors.distanceCm();',
    'Считать передний дальномер в сантиметрах.',
  );
  if (model !== 'ev3')
    for (const { port, name, label } of STUDIO_RANGE_PORTS)
      show(
        'sensors.distance_cm("' + name + '")',
        'Дальномер Д' +
          port +
          ' · ' +
          label +
          '. Сантиметры. Можно указать номер разъёма ' +
          port +
          ' вместо имени.',
        'sensors.distanceCm(RangeSensor::' + name[0]!.toUpperCase() + name.slice(1) + ')',
      );
  for (let i = 0; i < lineCount; i++) {
    const sensor = ['left', 'right', 'third'][i]!;
    for (const read of ['reflection', 'line'])
      show(
        'sensors.' + read + '("' + sensor + '")',
        (read === 'line' ? 'Чёрная линия под датчиком ' : 'Отражение от 0 до 1023, датчик ') +
          (i + 1) +
          '.',
        'sensors.' +
          read +
          '(LineSensor::' +
          sensor.charAt(0).toUpperCase() +
          sensor.slice(1) +
          ')',
      );
  }
  if (model === 'user')
    call('pusher.angle(90)', 'Повернуть установленный верхний толкатель SG90 на 90°.');
  for (const [command, label] of [
    ['rpm', 'Скорость, об/мин'],
    ['angle', 'Угол, °'],
    ['turns', 'Обороты'],
    ['torque', 'Крутящий момент, мН·м'],
    ['power', 'Мощность, Вт'],
    ['slip', 'Пробуксовка'],
  ] as const) {
    const studio = ['angle', 'turns', 'power'].includes(command);
    show(
      studio ? 'sensors.motor_' + command + '("left")' : 'motors.' + command + '("left")',
      label + ' · левый двигатель. Для правого укажите right.',
      studio
        ? 'sensors.motor' + command[0]!.toUpperCase() + command.slice(1) + '(Motor::Left)'
        : 'motors.' + command + '(Motor::Left)',
    );
  }
  if (model === 'ev3') {
    show('motors.lift_angle()', 'Угол захвата EV3 в градусах.');
    show('motors.lift_load()', 'Масса груза в граммах.');
    show('motors.lift_blocked()', 'Признак перегрузки подъёмника.');
  }
  return items;
}
