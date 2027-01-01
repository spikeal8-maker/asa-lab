import { MANIPULATOR_LIMITS } from './studio-arm-model.js';
import type * as Scratch from 'scratch-blocks';
import { ROBOTICS_BODY_LIMITS } from '@asa-lab/robotics/world-document';
import { lessonKeys, studioSteps, isStudioStep } from '@asa-lab/robotics/document';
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
  ['lesson_wheel', 'Повернуть колесо', 'Движение'],
  ['robot_turn', 'Разворот', 'Движение'],
  ['robot_wheels', 'Скорость колёс', 'Движение'],
  ['robot_motor_stop', 'Остановка', 'Движение'],
  ['lesson_servo', 'Толкатель TT', 'Движение'],
  ['lesson_lift', 'Подъёмник', 'Движение'],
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
  ['lesson_write', 'Текст на монитор', 'Датчики'],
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
  ['lesson_lift_angle', 'Положение подъёмника', 'Датчики'],
  ['lesson_lift_load', 'Масса груза', 'Датчики'],
  ['lesson_lift_blocked', 'Перегрузка подъёмника', 'Датчики'],
  ['lesson_motor_angle', 'Угол мотора', 'Датчики'],
  ['lesson_motor_power', 'Мощность на валу', 'Датчики'],
  ['lesson_motor_slip', 'Пробуксовка колеса', 'Датчики'],
  ['lesson_motor_torque', 'Момент на валу', 'Датчики'],
  ['lesson_motor_rpm', 'Скорость колеса', 'Датчики'],
  ['lesson_serial_print', 'Число на монитор', 'Датчики'],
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
  ['lesson_var_set', 'Задать переменную', 'Переменные'],
  ['lesson_var_change', 'Изменить переменную', 'Переменные'],
  ['lesson_var_get', 'Значение переменной', 'Переменные'],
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
    case 'lesson_wheel':
      return { type, fields: { MOTOR: 'LEFT' }, inputs: { ANGLE: shadow(360) } };
    case 'lesson_servo':
      return { type, inputs: { ANGLE: shadow(110) } };
    case 'lesson_lift':
      return { type, inputs: { ANGLE: shadow(0) } };
    case 'lesson_lift_angle':
    case 'lesson_lift_load':
    case 'lesson_lift_blocked':
      return { type };
    case 'lesson_serial_print':
      return { type, inputs: { TEXT: shadow(1) } };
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
      return {
        type,
        inputs: { CONDITION: { shadow: { type: 'lesson_boolean', fields: { VALUE: 'TRUE' } } } },
      };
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
      return { type, fields: { UNIT: 'SECONDS' }, inputs: { TIME: shadow(1) } };
    case 'asa_repeat':
      return { type, inputs: { COUNT: shadow(4) } };
    case 'lesson_write':
    case 'asa_serial_print':
      return {
        type,
        fields: { ENDING: 'LINE' },
        inputs: { TEXT: { shadow: { type: 'asa_text', fields: { VALUE: 'Старт' } } } },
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
      'lesson_wheel',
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
  SPEED: 'мощность',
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
  ports?: readonly number[] | undefined;
  pusher?: boolean;
  lift?: boolean;
}
export function availableCommands({
  arm,
  ev3,
  lift,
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
      (!type.startsWith('lesson_servo') || (tt && !lift)) &&
      (!(type.startsWith('lesson_pin_') || type === 'lesson_pulse') || (!arm && !ev3)) &&
      (!type.startsWith('lesson_lift') || (!arm && (ev3 || lift))) &&
      (type !== 'studio_if_mark' || ev3) &&
      (type !== 'asa_serial_print' || (hasSerial && tt)) &&
      (type !== 'lesson_write' || !tt || !hasSerial) &&
      (!arm || !['lesson_available', 'lesson_read'].includes(type)) &&
      (arm
        ? !type.startsWith('robot_') &&
          ![
            'lesson_wheel',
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

export type NumberRule = { label: string; min: number; max: number; integer?: boolean };
export function numberRule(command: string, option?: string): NumberRule | undefined {
  switch (command) {
    case 'robot_motors':
    case 'robot_motor':
    case 'robot_turn':
      return { label: 'Мощность, %', min: 0, max: 100 };
    case 'drive':
    case 'spin':
    case 'wheels':
    case 'robot_wheels':
      return { label: 'Мощность, %', min: -100, max: 100 };
    case 'power':
    case 'lesson_power':
      return { label: 'Мощность, %', min: 1, max: 100 };
    case 'push':
    case 'lesson_servo':
      return { label: 'Толкатель, °', min: 0, max: 180 };
    case 'lift':
    case 'lesson_lift':
      return { label: 'Положение подъёмника', min: 0, max: 105 };
    case 'wheel':
    case 'lesson_wheel':
      return { label: 'Угол колеса, °', min: -36000, max: 36000 };
    case 'open':
    case 'lesson_gripper':
      return { label: 'Раскрытие, %', min: 0, max: 100 };
    case 'joint':
    case 'lesson_joint_set': {
      const limits = MANIPULATOR_LIMITS[Number(option) - 1];
      if (limits) return { label: 'Ось ' + option + ', °', min: limits[0], max: limits[1] };
      return;
    }
    case 'repeat':
    case 'range':
    case 'asa_repeat':
      return { label: 'Повторения', min: 0, max: 1000, integer: true };
    case 'ms':
    case 'delay':
      return numberRule('asa_wait', 'MILLISECONDS');
    case 'us':
    case 'delayMicroseconds':
      return numberRule('asa_wait', 'MICROSECONDS');
    case 'wait':
    case 'asa_wait': {
      const [unit, factor] =
        option === 'MICROSECONDS'
          ? (['мкс', 1e6] as const)
          : option === 'MILLISECONDS'
            ? (['мс', 1000] as const)
            : (['с', 1] as const);
      return { label: 'Ожидание, ' + unit, min: 0, max: 600 * factor };
    }
    default:
      return;
  }
}
export function argumentRule(code: string, index: number) {
  const prefix = code.slice(0, index);
  if (prefix.endsWith('load() > '))
    return { label: 'Масса груза, г', min: 0, max: ROBOTICS_BODY_LIMITS.massKg.max * 1000 };
  if (/height\(\) (?:<|>=) $/.test(prefix)) return numberRule('lift');
  const call = /(\w+)\((?:(-?\d+(?:\.\d+)?), )?$/.exec(prefix);
  return call ? numberRule(call[1]!, call[2]) : undefined;
}
const keyLabels: Record<string, string> = {
  up: '↑ Вверх',
  down: '↓ Вниз',
  left: '← Влево',
  right: '→ Вправо',
  space: 'Пробел',
  enter: 'Ввод',
  escape: 'Esc',
};
export function keyLabel(key: string) {
  const short = key.replace(/^(Arrow|Key|Digit)/, '').toLowerCase();
  return keyLabels[short] ?? short.toUpperCase();
}
const keys = lessonKeys.map((key) => {
  const short = key.replace(/^(Arrow|Key|Digit)/, '').toLowerCase();
  return [short, keyLabel(key)] as const;
});
type Argument = {
  index: number;
  value: string;
  text?: boolean;
  choices?: { name: string; options: readonly (readonly [string | number, string])[] } | undefined;
};
const operators = ['+', '-', '*', '/', '%', '<', '<=', '==', '!=', '>=', '>'].map(
  (op) => [op, op] as const,
);
// Offsets always refer to the current card. A digit in key("1") or a message
// is not a numeric argument.
export function commandArguments(h: Hardware, code: string): Argument[] {
  const note = /^(?:# |\/\/ )/.exec(code);
  if (note) return [{ index: note[0].length, value: code.slice(note[0].length), text: true }];
  const args: Argument[] = [];
  // Keep the selected condition in the dropdown when a threshold changes.
  const header = /^if (?:\((.+)\) \{|(.+):)/.exec(code);
  const current = header?.[1] ?? header?.[2];
  if (current) {
    const lift = !h.arm && (h.ev3 || h.lift);
    const options: [string, string][] = [];
    if (code.includes('else')) {
      options.push([current.startsWith('key') ? current : 'key("up")', 'Клавиша нажата']);
      const port = (h.ports ?? [1])[0];
      if (h.arm ? h.distanceSensor : port !== undefined) {
        const distance = 'dist(' + (h.arm || h.ev3 ? '' : port) + ') < 20';
        options.push([current.startsWith('dist') ? current : distance, 'Расстояние меньше, см']);
      }
      if (lift) {
        const loaded = header?.[1]
          ? 'load() > 0 && !stuck() && height() >= 60'
          : 'load() > 0 and not stuck() and height() >= 60';
        options.push([current.startsWith('load') ? current : loaded, 'Груз поднят без перегрузки']);
      }
    } else if (lift) {
      options.push(
        ['stuck()', 'Перегрузка'],
        [current.startsWith('load() >') ? current : 'load() > 100', 'Груз тяжелее, г'],
        [header?.[1] ? '!load()' : 'not load()', 'Нет груза'],
        [
          current.startsWith('height') ? current : 'height() < 60',
          h.ev3 ? 'Угол меньше, °' : 'Ход меньше, мм',
        ],
      );
    }
    if (options.length > 1)
      args.push({
        value: current,
        index: code.indexOf(current),
        choices: { name: 'Условие', options },
      });
  }

  for (const m of code.matchAll(/"([^"]*)"|-?\b\d+(?:\.\d+)?\b/g)) {
    if (m[1] !== undefined) {
      const before = code.slice(0, m.index);
      const choices = before.endsWith('key(')
        ? { name: 'Клавиша', options: keys }
        : before.endsWith('color(')
          ? {
              name: 'Канал',
              options: [
                ['R', 'Красный'],
                ['G', 'Зелёный'],
                ['B', 'Синий'],
              ] as const,
            }
          : undefined;
      args.push({ value: m[1], index: m.index! + 1, text: !choices, choices });
    } else args.push({ value: m[0], index: m.index!, choices: hardwareChoices(h, code, m.index!) });
  }
  const operator = /^show\(-?\d+(?:\.\d+)? (\S+) /.exec(code);
  if (operator)
    args.splice(1, 0, {
      value: operator[1]!,
      index: code.indexOf(' ') + 1,
      choices: { name: 'Оператор', options: operators },
    });
  return args;
}

// The first argument of these calls is a hardware selector, not a free number.
export function hardwareChoices(h: Hardware, code: string, index: number) {
  const prefix = code.slice(0, index);
  const channel = prefix.match(/(\w+)\($/)?.[1];
  if (channel === 'drive' && !/^\d+,/.test(code.slice(index))) return;
  switch (channel) {
    case 'drive':
    case 'wheel':
    case 'stop':
    case 'angle':
    case 'turns':
    case 'rpm':
      return {
        name: 'Мотор',
        options: [
          [1, '1 · Левый'],
          [2, '2 · Правый'],
        ] as const,
      };
    case 'dist':
      return { name: 'Дальномер', options: (h.ports ?? [1]).map((n) => [n, 'Д' + n] as const) };
    case 'line':
    case 'light': {
      const positions = h.ev3
        ? ['S3', 'S2']
        : h.lineCount === 1
          ? ['Центр']
          : h.lineCount === 3
            ? ['Слева', 'Центр', 'Справа']
            : ['Слева', 'Справа'];
      const options = positions
        .slice(0, h.lineCount)
        .map((text, index) => [index + 1, index + 1 + ' · ' + text] as const);
      if (h.rear) options.push([4, h.rear === 1 ? '4 · Сзади' : '4 · Сзади слева']);
      if (h.rear === 2) options.push([5, '5 · Сзади справа']);
      return { name: 'Датчик линии', options };
    }
    case 'joint':
      return {
        name: 'Ось',
        options: Array.from({ length: h.axes }, (_, i) => [i + 1, 'Ось ' + (i + 1)] as const),
      };
    default:
      return;
  }
}
export function liftHint(ev3: boolean | undefined) {
  return ev3
    ? 'Вилка EV3 · 0° опустить и отпустить, 70° перевозить, 105° поднять до упора.'
    : 'Опустите захват до 0 мм. Подъедьте так, чтобы груз шириной 40 мм оказался между губками. Поднимите на 70 мм. Для укладки задайте 0 мм. Губки откроются на опоре.';
}
export function shortCommands(h: Hardware, cpp: boolean) {
  const list: [string, string][] = [];
  const add = (code: string, label: string) => list.push([code + (cpp ? ';' : ''), label]);
  const read = (code: string, label: string) => add('show(' + code + ')', label);
  if (!h.arm) {
    add('drive(40)', 'Оба мотора · %. Добавьте wait(1) и stop(). Минус для заднего хода.');
    add('drive(1, 40)', 'Один мотор · 1 левый, 2 правый');
    add('wheels(40, 30)', 'Левое и правое колесо · %');
    add('spin(35)', 'Разворот на месте · минус влево');
    add('stop()', 'Остановить оба мотора');
    add('stop(1)', 'Остановить один мотор · 1 левый, 2 правый');
    add('power(35)', 'Мощность мотора для команды wheel · %');
    add('wheel(1, 360)', 'Повернуть колесо на угол · 1 левое, 2 правое, минус назад');
    if (h.tt && !h.lift && h.pusher !== false) {
      add('push(90)', 'Толкатель · °');
      read('push_pos()', 'Угол толкателя · °');
    }
    if (h.ev3 || h.lift) {
      add('lift(0)', liftHint(h.ev3));
      read('height()', h.ev3 ? 'Угол подъёмника · °' : 'Ход захвата · мм');
      read('load()', 'Масса груза · г');
      read('stuck()', 'Перегрузка подъёмника');
      list.push([
        cpp ? 'if (stuck()) {\n  stop();\n  return;\n}' : 'if stuck():\n    stop()\n    return',
        'Остановить моторы и выйти, если выполнено условие. Проверьте перегрузку, массу или положение подъёмника.',
      ]);
    }
    if (h.ev3) {
      read('mark()', 'Метка под S3');
      read('color()', 'Цвет под S3');
    }
  } else {
    add('grip()', 'Сжать захват');
    add('release()', 'Разжать захват');
    add('joint(1, 30)', 'Установить угол оси · °');
    add('open(50)', 'Раскрытие захвата · %');
    add('claw()', 'Выбрать захват');
    add('pen()', 'Выбрать перо');
    add('suction()', 'Выбрать присоску');
    add('on()', 'Включить инструмент');
    add('off()', 'Выключить инструмент');
    if (h.colorSensor) read('color("R")', 'Канал датчика цвета');
  }
  add('wait(1)', 'Ждать · с');
  const action = h.arm ? 'joint(1, 30)' : 'wheel(1, 90)';
  list.push(
    cpp
      ? ['repeat(4) {\n  ' + action + ';\n}', 'Повторить несколько раз']
      : ['for i in range(4):\n    ' + action, 'Повторить несколько раз'],
  );
  const ports = h.ports ?? [1];
  if (h.arm ? h.distanceSensor : ports.length) {
    const distance = h.arm || h.ev3 ? 'dist()' : 'dist(' + ports[0] + ')';
    read(distance, h.arm ? 'Дальномер на кисти · см' : 'Расстояние до препятствия · см');
  }
  if (!h.arm) {
    if (h.lineCount || h.rear) {
      const n = h.lineCount ? '1' : '4';
      read('line(' + n + ')', 'Линия под датчиком');
      read('light(' + n + ')', 'Отражённый свет');
    }
    for (const [name, label] of [
      ['angle', 'Угол колеса, °'],
      ['turns', 'Обороты'],
      ['rpm', 'Обороты в минуту'],
    ] as const)
      read(name + '(1)', label + ' · 1 левый, 2 правый');
  }
  if (h.hasSerial) {
    add('show("Старт")', 'Сообщение с новой строки');
    add('show(1)', 'Число на монитор');
  }
  read('key("up")', 'Нажата ли выбранная клавиша');
  read('millis()', 'Время · мс');
  read('rand(1, 6)', 'Случайное число');
  add(cpp ? 'int a = 1' : 'a = 1', 'Задать переменную');
  add('a += 1', 'Прибавить к переменной');
  read('a', 'Вывести значение переменной');
  read('2 + 3', 'Действие или сравнение двух чисел');
  read('abs(-5)', 'Модуль числа');
  read('min(2, 5)', 'Меньшее число');
  read('max(2, 5)', 'Большее число');
  read('int(2.5)', 'Целая часть');
  const onKey = h.arm ? action : 'drive(40)';
  const action2 = h.arm ? 'off()' : 'stop()';
  list.push([
    cpp
      ? 'if (key("up")) {\n  ' + onKey + ';\n} else {\n  ' + action2 + ';\n}'
      : 'if key("up"):\n    ' + onKey + '\nelse:\n    ' + action2,
    h.arm
      ? 'Выполнить при условии · иначе'
      : h.ev3 || h.lift
        ? 'Ехать, если условие выполнено. Для перевозки выберите «Груз поднят без перегрузки». Затем добавьте ожидание и остановку.'
        : 'Удерживайте ↑ на клавиатуре или пульте, чтобы ехать. Отпустите для остановки.',
  ]);
  list.push([
    !h.arm
      ? cpp
        ? 'while (true) {\n  if (key("up")) { drive(40); } else { stop(); }\n  wait(0.02);\n}'
        : 'while True:\n    if key("up"):\n        drive(40)\n    else:\n        stop()\n    wait(0.02)'
      : cpp
        ? 'while (key("up")) {\n  ' + action + ';\n}'
        : 'while key("up"):\n    ' + action,
    h.arm
      ? 'Повторять, пока нажата клавиша. Перед циклом добавьте wait(1), чтобы успеть нажать.'
      : 'Проверять клавишу в цикле. Можно добавить другие условия.',
  ]);
  list.push([cpp ? '// Заметка' : '# Заметка', 'Комментарий']);
  return list;
}
export function commandGroup(code: string): Category {
  if (code.startsWith('//') || code.startsWith('#')) return 'Комментарии';
  if (/^(?:wait|repeat|for|if|while|break|continue|return)\b/.test(code)) return 'Управление';
  if (/^(?:int a |a |show\(a\))/.test(code)) return 'Переменные';
  if (/^show\((?:-?\d+(?:\.\d+)? |(?:abs|min|max|int|rand)\()/.test(code)) return 'Операторы';
  if (code.startsWith('show(')) return 'Датчики';
  return 'Движение';
}

// Keep the complete vocabulary above for opening saved lessons and importing text.
// The toolbox is an explicit curriculum: new hardware primitives never leak into it.
const groups: Record<Category, Command[][]> = {
  Движение: [
    ['robot_motors', 'robot_motor', 'robot_wheels', 'robot_turn', 'robot_motor_stop'],
    ['lesson_power', 'lesson_wheel'],
    ['lesson_servo', 'lesson_lift'],
    ['lesson_joint_set', 'lesson_gripper', 'lesson_grip', 'lesson_release'],
    ['lesson_tool', 'lesson_tool_active'],
  ],
  Датчики: [
    [
      'lesson_range',
      'lesson_distance',
      'lesson_line',
      'lesson_reflectance',
      'lesson_mark',
      'lesson_ev3_color',
      'lesson_color',
    ],
    [
      'lesson_motor_angle',
      'lesson_motor_turns',
      'lesson_motor_rpm',
      'lesson_servo_read',
      'lesson_lift_angle',
      'lesson_lift_load',
      'lesson_lift_blocked',
    ],
    ['lesson_key_pressed', 'lesson_millis'],
    ['lesson_serial_print', 'lesson_write'],
  ],
  Управление: [
    ['asa_wait', 'asa_repeat', 'lesson_while'],
    ['lesson_if', 'lesson_if_else'],
    ['lesson_break', 'lesson_continue', 'lesson_return'],
  ],
  Операторы: [
    [
      'studio_math',
      'lesson_math_mod',
      'lesson_random',
      'lesson_abs',
      'lesson_math_min',
      'lesson_math_max',
      'lesson_int',
    ],
    [
      'lesson_compare_lt',
      'lesson_compare_eq',
      'lesson_compare_gt',
      'lesson_compare_le',
      'lesson_compare_ge',
      'lesson_compare_ne',
    ],
    ['lesson_logic_and', 'lesson_logic_or', 'lesson_logic_not', 'lesson_boolean'],
  ],
  Переменные: [['lesson_var_get', 'lesson_var_set', 'lesson_var_change']],
  Комментарии: [['asa_comment']],
};
export function simplePalette(hw: Hardware, category: Category) {
  const available = new Set(availableCommands(hw).map(([type]) => type));
  return groups[category]
    .map((items) =>
      items.filter((type) => {
        if (type === 'lesson_write' || type === 'lesson_serial_print') return hw.hasSerial;
        if (type.startsWith('lesson_servo') && hw.pusher === false) return false;
        if (type === 'lesson_distance' && !hw.arm && !hw.ev3) return false;
        if (type === 'lesson_range' && hw.ports?.length === 0) return false;
        return available.has(type);
      }),
    )
    .filter((items) => items.length);
}
export const blockHints: Partial<Record<Command, string>> = {
  robot_motors: 'Включает оба мотора. Добавьте ожидание или цикл, затем остановку.',
  robot_motor: 'Управляет одним мотором. Другой продолжает работать как раньше.',
  robot_wheels:
    'Задайте мощность каждого мотора от −100 до 100 %. Отрицательное значение включает задний ход.',
  robot_turn: 'Колёса вращаются в разные стороны. Длительность задаёт ожидание или цикл.',
  robot_motor_stop: 'Останавливает выбранный мотор или оба сразу.',
  lesson_power: 'Мощность от 1 до 100 % для следующих поворотов колеса на заданный угол.',
  lesson_wheel:
    '360° — один оборот колеса. Отрицательный угол вращает назад. Угол измеряет энкодер.',
  lesson_servo: 'Установите угол толкателя в градусах.',
  lesson_range:
    'Расстояние от выбранного дальномера до препятствия в сантиметрах. Нажмите, чтобы посмотреть измерение.',
  lesson_distance: 'Расстояние до препятствия в сантиметрах. Нажмите для измерения.',
  lesson_line: 'Да, если под датчиком тёмная линия.',
  lesson_reflectance: 'Отражённый свет от 0 до 1023. Чем темнее поверхность, тем меньше число.',
  lesson_motor_angle: 'Угол выбранного колеса в градусах с начала запуска.',
  lesson_motor_turns: 'Число оборотов выбранного колеса с начала запуска.',
  lesson_key_pressed:
    'Поставьте в условие «если». Запустите программу и удерживайте кнопку пульта или клавишу клавиатуры.',
  lesson_motor_rpm: 'Текущая скорость колеса в оборотах в минуту.',
  lesson_serial_print: 'Показывает число или показание датчика на мониторе под программой.',
  lesson_write: 'Отправляет текст на монитор под программой.',
  asa_wait: 'Ждёт указанное время. Включённые моторы продолжают вращаться.',
  asa_repeat: 'Повторяет вложенные команды указанное число раз.',
  lesson_while: 'Проверяет условие перед каждым повтором. Перетащите сравнение на условие.',
  lesson_if:
    'Выполняет команды внутри, если условие верно. Замените условие сравнением или показанием датчика.',
  lesson_if_else: 'Если условие верно, выполняется верхняя часть. Иначе выполняется нижняя.',
  lesson_continue: 'Пропускает оставшиеся команды текущего повтора и начинает следующий.',
  lesson_break: 'Завершает ближайший цикл и продолжает программу после него.',
  lesson_return: 'Завершает текущую часть программы.',
  lesson_var_get: 'Вставьте сохранённое число в вычисление или команду.',
  lesson_var_set: 'Запоминает число под выбранным именем.',
  lesson_var_change: 'Прибавляет число к переменной. Для вычитания укажите отрицательное число.',
  asa_comment: 'Пояснение к программе. Робот его пропускает.',
  studio_math: 'Выберите сложение, вычитание, умножение или деление между двумя числами.',
  lesson_compare_lt: 'Да, если левое число меньше правого.',
  lesson_compare_gt: 'Да, если левое число больше правого.',
  lesson_compare_le: 'Да, если левое число меньше правого или равно ему.',
  lesson_compare_ge: 'Да, если левое число больше правого или равно ему.',
  lesson_compare_eq: 'Да, если числа равны.',
  lesson_compare_ne: 'Да, если числа отличаются.',
  lesson_logic_and: 'Да, когда оба условия верны.',
  lesson_logic_or: 'Да, когда верно хотя бы одно условие.',
  lesson_logic_not: 'Меняет «да» на «нет» и наоборот.',
  lesson_boolean: 'Выберите «да» или «нет» или подставьте условие.',
  lesson_math_mod: 'Остаток после деления первого числа на второе.',
  lesson_millis: 'Сколько миллисекунд прошло с начала запуска.',
  lesson_abs: 'Расстояние от числа до нуля, всегда положительное или ноль.',
  lesson_int: 'Отбрасывает дробную часть числа.',
  lesson_random: 'Случайное целое число, включая обе границы.',
  lesson_lift_angle: 'На EV3 это угол вилки в градусах, на TT и N20 ход захвата в миллиметрах.',
  lesson_lift_load: 'Масса груза в граммах. При перегрузке груз может остаться на поле.',
  lesson_lift_blocked: 'Если подъёмник перегружен, остановите моторы и опустите груз.',
  lesson_joint_set: 'Установите нужный угол выбранного сустава манипулятора.',
  lesson_gripper: 'Раскрытие захвата от 0 % (закрыт) до 100 % (открыт).',
};
