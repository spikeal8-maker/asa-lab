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
