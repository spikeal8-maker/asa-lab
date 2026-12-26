import type * as Scratch from 'scratch-blocks';
import { studioSteps, isStudioStep } from '@asa-lab/robotics/document';
// The robot_* types, field names and DO inputs are Studio's simple drive vocabulary.
export const choices = [
  ...Object.entries(studioSteps).map(
    ([id, spec]) =>
      [
        id as keyof typeof studioSteps,
        spec.label + (spec.unit ? ' · ' + spec.unit : ''),
        'Движение',
      ] as const,
  ),
  ['lesson_mark', 'Над разметкой', 'Датчики'],
  ['lesson_ev3_color', 'Цвет EV3', 'Датчики'],
  ['lesson_joint_set', 'Угол оси', 'Движение'],
  ['lesson_gripper', 'Захват', 'Движение'],
  ['lesson_tool', 'Инструмент', 'Движение'],
  ['lesson_tool_active', 'Включение инструмента', 'Движение'],
  ['robot_motors', 'Оба мотора', 'Движение'],
  ['robot_motor', 'Один мотор', 'Движение'],
  ['robot_turn', 'Разворот', 'Движение'],
  ['robot_wheels', 'Скорость колёс', 'Движение'],
  ['robot_motor_stop', 'Остановка', 'Движение'],
  ['lesson_servo', 'Верхний толкатель TT', 'Движение'],
  ['lesson_lift', 'Подъёмник EV3', 'Движение'],
  ['studio_if_distance', 'Если расстояние', 'Датчики'],
  ['studio_if_mark', 'Если S3 над разметкой', 'Датчики'],
  ['asa_serial_print', 'Вывести на монитор', 'Датчики'],
  ['asa_wait', 'Ожидание', 'Управление'],
  ['lesson_if', 'Если', 'Управление'],
  ['lesson_stride', 'Счётчик с шагом', 'Управление'],
  ['lesson_for', 'Цикл со счётчиком', 'Управление'],
  ['lesson_forever', 'Бесконечный цикл', 'Управление'],
  ['lesson_random', 'Случайное целое', 'Операторы'],
  ['lesson_random_seed', 'Начало случайной серии', 'Операторы'],
  ['lesson_byte', 'Оставить один байт', 'Операторы'],
  ['lesson_bool', 'Проверить на истину', 'Операторы'],
  ['lesson_boolean', 'Истина или ложь', 'Операторы'],
  ['asa_number', 'Число', 'Операторы'],
  ['asa_text', 'Текст', 'Операторы'],
  ['lesson_available', 'Байтов в очереди', 'Датчики'],
  ['lesson_read', 'Считать байт', 'Датчики'],
  ['lesson_write', 'Вывести текст', 'Датчики'],
  ['asa_repeat', 'Повторить', 'Управление'],
  ['studio_math', 'Вычисление', 'Операторы'],
  ['studio_get', 'Значение переменной', 'Переменные'],
  ['studio_set', 'Задать переменную', 'Переменные'],
  ['studio_change', 'Изменить переменную', 'Переменные'],
  ['asa_comment', 'Замечание', 'Комментарии'],
  ['lesson_color', 'Канал цвета', 'Датчики'],
  ['lesson_distance', 'Расстояние', 'Датчики'],
  ['lesson_range', 'Дальномер по разъёму', 'Датчики'],
  ['lesson_reflectance', 'Отражение', 'Датчики'],
  ['lesson_servo_read', 'Угол толкателя', 'Датчики'],
  ['lesson_pulse', 'Длительность эха', 'Датчики'],
  ['lesson_pin_read', 'Прочитать вывод', 'Датчики'],
  ['lesson_pin_mode', 'Настроить вывод', 'Движение'],
  ['lesson_pin_write', 'Записать на вывод', 'Движение'],
  ['lesson_line', 'Линия', 'Датчики'],
  ['lesson_lift_angle', 'Угол подъёмника', 'Датчики'],
  ['lesson_lift_load', 'Груз на вилке', 'Датчики'],
  ['lesson_lift_blocked', 'Перегрузка подъёмника', 'Датчики'],
  ['lesson_motor_angle', 'Угол мотора', 'Датчики'],
  ['lesson_motor_power', 'Мощность на валу', 'Датчики'],
  ['lesson_motor_slip', 'Пробуксовка колеса', 'Датчики'],
  ['lesson_motor_torque', 'Момент на валу', 'Датчики'],
  ['lesson_motor_rpm', 'Скорость колеса', 'Датчики'],
  ['lesson_serial_print', 'Вывести число', 'Датчики'],
  ['lesson_motor_turns', 'Обороты', 'Датчики'],
  ['lesson_key_pressed', 'Клавиша нажата', 'Датчики'],
  ['lesson_pointer_available', 'Указатель на поле', 'Датчики'],
  ['lesson_pointer_x', 'Координата X', 'Датчики'],
  ['lesson_pointer_y', 'Координата Y', 'Датчики'],
  ['lesson_micros', 'Микросекунды', 'Датчики'],
  ['lesson_int', 'Целая часть', 'Операторы'],
  ['lesson_break', 'Выйти из цикла', 'Управление'],
  ['lesson_continue', 'Следующий шаг цикла', 'Управление'],
  ['lesson_return', 'Завершить команду', 'Управление'],
  ['lesson_millis', 'Время', 'Датчики'],
  ['lesson_if_else', 'Если, иначе', 'Управление'],
  ['lesson_while', 'Пока', 'Управление'],
  ['lesson_compare_le', 'Не больше', 'Операторы'],
  ['lesson_compare_ge', 'Не меньше', 'Операторы'],
  ['lesson_compare_ne', 'Не равно', 'Операторы'],
  ['lesson_math_min', 'Минимум', 'Операторы'],
  ['lesson_math_max', 'Максимум', 'Операторы'],
  ['lesson_compare_lt', 'Меньше', 'Операторы'],
  ['lesson_compare_gt', 'Больше', 'Операторы'],
  ['lesson_compare_eq', 'Равно', 'Операторы'],
  ['lesson_logic_or', 'Или', 'Операторы'],
  ['lesson_floor_div', 'Деление вниз', 'Операторы'],
  ['lesson_math_mod', 'Остаток от деления', 'Операторы'],
  ['lesson_abs', 'Модуль', 'Операторы'],
  ['lesson_map', 'Перевести диапазон', 'Операторы'],
  ['lesson_logic_and', 'И', 'Операторы'],
  ['lesson_logic_not', 'Не', 'Операторы'],
  ['lesson_constrain', 'Ограничить', 'Операторы'],
  ['lesson_var_set', 'Задать переменную задания', 'Переменные'],
  ['lesson_var_change', 'Изменить переменную задания', 'Переменные'],
  ['lesson_var_get', 'Переменная задания', 'Переменные'],
] as const;
export type Command = (typeof choices)[number][0];
export type Category = (typeof choices)[number][2];
export function blockTemplate(type: Command, ping = false): Scratch.serialization.blocks.State {
  const shadow = (value: number) => ({ shadow: { type: 'asa_number', fields: { VALUE: value } } });
  if (isStudioStep(type)) {
    const value = studioSteps[type].initial;
    return value === null ? { type } : { type, inputs: { VALUE: shadow(value) } };
  }
  switch (type) {
    case 'lesson_mark':
    case 'lesson_ev3_color':
      return { type };
    case 'asa_number':
      return { type, fields: { VALUE: 0 } };
    case 'asa_text':
      return { type, fields: { VALUE: 'текст' } };
    case 'lesson_boolean':
      return { type, fields: { VALUE: 'TRUE' } };
    case 'lesson_random_seed':
      return { type, inputs: { VALUE: shadow(1) } };
    case 'lesson_random':
      return { type, inputs: { MIN: shadow(1), MAX: shadow(10) } };
    case 'lesson_servo_read':
      return { type };
    case 'lesson_pulse':
      return {
        type,
        inputs: { PIN: shadow(ping ? 9 : 10), LEVEL: shadow(1), TIME: shadow(30000) },
      };
    case 'lesson_pin_read':
      return { type, fields: { MODE: 'ANALOG' }, inputs: { PIN: shadow(0) } };
    case 'lesson_pin_mode':
      return { type, fields: { MODE: 'OUTPUT' }, inputs: { PIN: shadow(4) } };
    case 'lesson_pin_write':
      return { type, fields: { MODE: 'ANALOG' }, inputs: { PIN: shadow(5), VALUE: shadow(128) } };
    case 'lesson_stride':
      return {
        type,
        fields: { NAME: 'i', DIRECTION: 'UP' },
        inputs: { FROM: shadow(0), TO: shadow(10), STEP: shadow(2) },
      };
    case 'lesson_for':
      return {
        type,
        fields: { NAME: 'i', DIRECTION: 'UP' },
        inputs: { FROM: shadow(1), TO: shadow(10) },
      };
    case 'lesson_read':
    case 'lesson_available':
    case 'lesson_forever':
      return { type };
    case 'lesson_servo':
      return { type, inputs: { ANGLE: shadow(110) } };
    case 'lesson_lift':
      return { type, inputs: { ANGLE: shadow(0) } };
    case 'lesson_lift_angle':
    case 'lesson_lift_load':
    case 'lesson_lift_blocked':
      return { type };
    case 'lesson_serial_print':
      return { type, inputs: { TEXT: shadow(0) } };
    case 'lesson_map':
      return {
        type,
        inputs: {
          VALUE: shadow(0),
          MIN: shadow(0),
          MAX: shadow(1023),
          LOW: shadow(0),
          HIGH: shadow(100),
        },
      };
    case 'lesson_joint_set':
      return { type, fields: { JOINT: '1' }, inputs: { ANGLE: shadow(30) } };
    case 'lesson_gripper':
      return { type, inputs: { GRIPPER: shadow(50) } };
    case 'lesson_tool':
      return { type, fields: { TOOL: 'gripper' } };
    case 'lesson_tool_active':
      return { type, fields: { ACTIVE: 'ON' } };
    case 'lesson_line':
    case 'lesson_reflectance':
      return { type, fields: { INDEX: '0' } };
    case 'lesson_motor_power':
    case 'lesson_motor_slip':
    case 'lesson_motor_torque':
    case 'lesson_motor_rpm':
    case 'lesson_motor_angle':
    case 'lesson_motor_turns':
      return { type, fields: { MOTOR: 'LEFT' } };
    case 'lesson_key_pressed':
      return { type, fields: { KEY: 'ArrowUp' } };
    case 'lesson_color':
      return { type, fields: { CHANNEL: 'R' } };
    case 'lesson_range':
      return { type, fields: { PORT: '1' } };
    case 'lesson_distance':
    case 'lesson_break':
    case 'lesson_continue':
    case 'lesson_return':
    case 'lesson_micros':
    case 'lesson_millis':
    case 'lesson_pointer_available':
    case 'lesson_pointer_x':
    case 'lesson_pointer_y':
      return { type };
    case 'lesson_if':
    case 'lesson_while':
    case 'lesson_if_else':
      return { type, inputs: { CONDITION: shadow(0) } };
    case 'lesson_floor_div':
    case 'lesson_math_mod':
    case 'lesson_compare_eq':
    case 'lesson_logic_or':
    case 'lesson_logic_and':
    case 'lesson_compare_le':
    case 'lesson_compare_ge':
    case 'lesson_compare_ne':
    case 'lesson_math_min':
    case 'lesson_math_max':
    case 'lesson_compare_lt':
    case 'lesson_compare_gt':
      return { type, inputs: { A: shadow(0), B: shadow(1) } };
    case 'lesson_byte':
    case 'lesson_bool':
    case 'lesson_int':
    case 'lesson_abs':
    case 'lesson_logic_not':
      return { type, inputs: { VALUE: shadow(0) } };
    case 'lesson_constrain':
      return { type, inputs: { VALUE: shadow(0), MIN: shadow(-100), MAX: shadow(100) } };
    case 'lesson_var_set':
    case 'lesson_var_change':
      return { type, fields: { NAME: 'power' }, inputs: { VALUE: shadow(1) } };
    case 'lesson_var_get':
      return { type, fields: { NAME: 'power' } };
    case 'studio_if_distance':
      return { type, fields: { OP: 'LT' }, inputs: { CM: shadow(30) } };
    case 'studio_if_mark':
      return { type };
    case 'studio_set':
    case 'studio_change':
      return {
        type,
        fields: { NAME: 'SPEED' },
        inputs: { VALUE: shadow(type === 'studio_set' ? 40 : 5) },
      };
    case 'studio_get':
      return { type, fields: { NAME: 'SPEED' } };
    case 'studio_math':
      return { type, fields: { OP: 'ADD' }, inputs: { A: shadow(20), B: shadow(20) } };
    case 'asa_wait':
      return { type, fields: { UNIT: 'SECONDS' }, inputs: { TIME: shadow(0.55) } };
    case 'asa_repeat':
      return { type, inputs: { COUNT: shadow(4) } };
    case 'lesson_write':
    case 'asa_serial_print':
      return {
        type,
        fields: { ENDING: 'LINE' },
        inputs: { TEXT: { shadow: { type: 'asa_text', fields: { VALUE: '' } } } },
      };
    case 'asa_comment':
      return { type, fields: { TEXT: 'Заметка' } };
    case 'robot_wheels':
      return { type, inputs: { LEFT: shadow(40), RIGHT: shadow(40) } };
    case 'robot_motor_stop':
      return { type, fields: { MOTOR: 'ALL' } };
    case 'robot_motors':
      return { type, fields: { DIRECTION: 'FORWARD' }, inputs: { SPEED: shadow(40) } };
    case 'robot_motor':
      return {
        type,
        fields: { MOTOR: 'LEFT', DIRECTION: 'FORWARD' },
        inputs: { SPEED: shadow(40) },
      };
    case 'robot_turn':
      return { type, fields: { DIRECTION: 'LEFT' }, inputs: { SPEED: shadow(40) } };
    default:
      return { type, inputs: { SPEED: shadow(40) } };
  }
}
export function isValue(command: Command) {
  if (isStudioStep(command)) return false;
  if (command.startsWith('lesson_'))
    return ![
      'lesson_random_seed',
      'lesson_break',
      'lesson_continue',
      'lesson_return',
      'lesson_for',
      'lesson_stride',
      'lesson_pin_write',
      'lesson_pin_mode',
      'lesson_forever',
      'lesson_if',
      'lesson_write',
      'lesson_servo',
      'lesson_lift',
      'lesson_serial_print',
      'lesson_joint_set',
      'lesson_gripper',
      'lesson_tool',
      'lesson_tool_active',
      'lesson_while',
      'lesson_if_else',
      'lesson_var_set',
      'lesson_var_change',
    ].includes(command);
  return (
    command === 'asa_number' ||
    command === 'asa_text' ||
    command === 'studio_get' ||
    command === 'studio_math'
  );
}
export function isAssignment(command: Command) {
  return command === 'studio_set' || command === 'studio_change';
}

export const slotLabels: Record<string, string> = {
  PIN: 'вывод',
  LEVEL: 'сигнал',
  STEP: 'шаг',
  ANGLE: 'угол',
  GRIPPER: 'раскрытие',
  FROM: 'начало счёта',
  TO: 'конец счёта',
  TEXT: 'значение',
  MIN: 'от',
  MAX: 'до',
  LOW: 'начало',
  HIGH: 'конец',
  CONDITION: 'условие',
  CM: 'расстояние',
  VALUE: 'значение',
  SPEED: 'скорость',
  LEFT: 'левое колесо',
  RIGHT: 'правое колесо',
  TIME: 'время',
  COUNT: 'повторы',
  A: 'слева',
  B: 'справа',
  DO: 'внутри',
  ELSE: 'иначе',
};

export interface Hardware {
  arm: boolean;
  ev3: boolean | undefined;
  tt: boolean;
  ping: boolean;
  lineCount: number;
  rear: number;
  distanceSensor: boolean | undefined;
  colorSensor: boolean | undefined;
  hasSerial: boolean;
  axes: number;
}
export function availableCommands({
  arm,
  ev3,
  tt,
  lineCount,
  rear,
  distanceSensor,
  colorSensor,
  hasSerial,
}: Hardware) {
  return choices.filter(
    ([type]) =>
      (!isStudioStep(type) || arm === (type === 'lesson_grip' || type === 'lesson_release')) &&
      (!['lesson_mark', 'lesson_ev3_color'].includes(type) || ev3) &&
      (lineCount + rear > 0 || !['lesson_line', 'lesson_reflectance'].includes(type)) &&
      (type !== 'lesson_color' || (arm && colorSensor)) &&
      (type !== 'lesson_distance' || !arm || distanceSensor) &&
      (type !== 'lesson_range' || (!arm && !ev3)) &&
      (!type.startsWith('lesson_servo') || tt) &&
      (!(type.startsWith('lesson_pin_') || type === 'lesson_pulse') || (!arm && !ev3)) &&
      (!type.startsWith('lesson_lift') || ev3) &&
      (type !== 'studio_if_mark' || ev3) &&
      (type !== 'asa_serial_print' || (hasSerial && tt)) &&
      (type !== 'lesson_write' || !tt || !hasSerial) &&
      (!arm || !['lesson_available', 'lesson_read'].includes(type)) &&
      (arm
        ? !type.startsWith('robot_') &&
          ![
            'lesson_reflectance',
            'lesson_line',
            'lesson_motor_power',
            'lesson_motor_slip',
            'lesson_motor_torque',
            'lesson_motor_rpm',
            'lesson_motor_angle',
            'lesson_motor_turns',
            'studio_if_distance',
          ].includes(type)
        : !['lesson_joint_set', 'lesson_gripper', 'lesson_tool', 'lesson_tool_active'].includes(
            type,
          )),
  );
}

export function shortCommands(h: Hardware, cpp: boolean) {
  const list: [string, string][] = [];
  const add = (code: string, label: string) => list.push([code + (cpp ? ';' : ''), label]);
  const read = (code: string, label: string) => add('show(' + code + ')', label);
  for (const [id, spec] of Object.entries(studioSteps)) {
    if (h.arm !== (spec.initial === null)) continue;
    add(
      id.slice(7) + '(' + (spec.initial ?? '') + ')',
      spec.label + (spec.unit ? ' · ' + spec.unit : ''),
    );
  }
  if (!h.arm) {
    add('stop()', 'Остановить оба мотора');
    add('stop(1)', 'Остановить один мотор · 1 левый, 2 правый');
    add('drive(40)', 'Ехать до остановки · %');
    add('drive(1, 40)', 'Мощность мотора · 1 левый, 2 правый');
    add('wheels(40, 30)', 'Левое и правое колесо · %');
    add('spin(35)', 'Поворот на месте · минус влево');
    if (h.tt) {
      add('push(90)', 'Толкатель · °');
      read('push_pos()', 'Угол толкателя · °');
    }
    if (h.ev3) {
      add('lift(105)', 'Подъёмник EV3 · °');
      read('height()', 'Угол подъёмника · °');
      read('load()', 'Нагрузка · г');
      read('stuck()', 'Перегрузка');
      read('mark()', 'Метка под S3');
      read('color()', 'Цвет под S3');
    }
  } else {
    add('joint(1, 30)', 'Установить угол оси 1 · °');
    add('open(50)', 'Раскрытие захвата · %');
    add('claw()', 'Выбрать захват');
    add('pen()', 'Выбрать перо');
    add('suction()', 'Выбрать присоску');
    add('on()', 'Включить инструмент');
    add('off()', 'Выключить инструмент');
    if (h.colorSensor) read('color("R")', 'Красный канал датчика');
  }
  add('wait(1)', 'Ждать · с');
  const action = h.arm ? 'joint(1, 30)' : 'go(20)';
  list.push(
    cpp
      ? ['repeat(4) {\n  ' + action + ';\n}', 'Повторить четыре раза']
      : ['for i in range(4):\n    ' + action, 'Повторить четыре раза'],
  );
  if (!h.arm || h.distanceSensor) {
    read('dist()', 'Расстояние · см');
    if (!h.arm && !h.ev3) read('dist(2)', 'Дальномер № 2 · см');
    const stop = h.arm ? 'off()' : 'stop()';
    list.push([
      cpp ? 'if (dist() < 15) {\n  ' + stop + ';\n}' : 'if dist() < 15:\n    ' + stop,
      'Если препятствие ближе 15 см',
    ]);
  }
  if (!h.arm) {
    if (h.lineCount || h.rear) {
      const n = h.lineCount ? '' : '4';
      read('line(' + n + ')', 'Линия под датчиком');
      read('light(' + n + ')', 'Отражённый свет');
    }
    for (const [name, label] of [
      ['turns', 'Обороты'],
      ['angle', 'Угол'],
      ['torque', 'Момент, мН·м'],
      ['rpm', 'Обороты в минуту'],
      ['watts', 'Мощность на валу, Вт'],
      ['slip', 'Пробуксовка'],
    ] as const)
      read(name + '(1)', label + ' · 1 левый, 2 правый');
  }
  if (h.hasSerial) {
    add('show("Старт")', 'Сообщение с новой строки');
    add('say("Старт")', 'Продолжить строку');
    if (!h.arm) {
      read('ready()', 'Байтов в очереди');
      read('read()', 'Считать байт');
    }
  }
  read('key("up")', 'Нажата стрелка вверх');
  read('touch()', 'Касание поля');
  read('x()', 'Координата X');
  read('y()', 'Координата Y');
  read('millis()', 'Время · мс');
  read('rand(1, 6)', 'Случайное число');
  add(cpp ? 'int a = 1' : 'a = 1', 'Задать переменную');
  add('a += 1', 'Увеличить переменную на один');
  read('a', 'Вывести значение переменной');
  read('abs(-5)', 'Модуль числа');
  read('min(2, 5)', 'Меньшее число');
  read('max(2, 5)', 'Большее число');
  read('int(2.5)', 'Целая часть');
  read('micros()', 'Время · мкс');
  const action2 = h.arm ? 'off()' : 'stop()';
  list.push([
    cpp
      ? 'if (touch()) {\n  ' + action + ';\n} else {\n  ' + action2 + ';\n}'
      : 'if touch():\n    ' + action + '\nelse:\n    ' + action2,
    'Касание поля · две ветки',
  ]);
  list.push([
    cpp ? 'while (key("up")) {\n  ' + action + ';\n}' : 'while key("up"):\n    ' + action,
    'Повторять, пока нажата стрелка вверх',
  ]);
  read('limit(5, 0, 10)', 'Ограничить число');
  read('map(50, 0, 100, 0, 255)', 'Перевести проценты в диапазон 0…255');
  read('bool(1)', 'Проверить на истину');
  read('byte(260)', 'Оставить один байт · 0…255');
  read(cpp ? 'div(7, 2)' : '7 // 2', 'Деление с округлением вниз');
  add('seed(1)', 'Начать случайную серию с заданного числа');
  add('ms(100)', 'Ждать · мс');
  add('us(500)', 'Ждать · мкс');
  if (!h.arm && !h.ev3) {
    add('pin(4, "out")', 'Настроить вывод · out выход, in вход, pull с подтяжкой');
    add('write(4, 1)', 'Цифровой выход · 1 или 0 после настройки');
    add('pwm(5, 128)', 'ШИМ · значение от 0 до 255');
    read('adc(0)', 'Аналоговый вход A0…A5');
    read('bit(4)', 'Цифровой вход D4');
    read('echo(' + (h.ping ? 9 : 10) + ', 1, 30000)', 'Эхо дальномера · мкс');
  }
  return list;
}
