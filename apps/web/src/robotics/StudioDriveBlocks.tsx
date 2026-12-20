import { STUDIO_RANGE_PORTS } from '@asa-lab/robotics/world-document';
import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import * as Scratch from 'scratch-blocks';
import {
  lessonKeys,
  lessonVariables,
  parseStudioBlockWorkspace,
  type StudioBlockWorkspace,
} from '@asa-lab/robotics/document';
import scratchZoomInUrl from '../../node_modules/scratch-blocks/media/zoom-in.svg?url';
import { ARDUINO_SCRATCH_THEME } from '../electronics/arduino-block-appearance';
import { registerArduinoBlockDefinitions } from '../electronics/arduino-block-definitions';
import { migrateLegacyArduinoWorkspaceState } from '../electronics/arduino-block-schema';
import { StudioIcon } from './StudioIcon';
import './studio-drive-blocks.css';

// The robot_* types, field names and DO inputs are Studio's simple drive vocabulary.
const choices = [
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
type Command = (typeof choices)[number][0];
type Category = (typeof choices)[number][2];
const symbols = {
  Движение: 'rotate',
  Датчики: 'gauge',
  Комментарии: 'pencil',
  Переменные: 'terminal',
  Операторы: 'code',
  Управление: 'flag',
} as const;
const categories = [...new Set(choices.map(([, , category]) => category))];
const variableNames = [
  ['скорость', 'SPEED'],
  ['мощность', 'POWER'],
  ['время', 'TIME'],
  ['счётчик', 'COUNT'],
];
const bothDirections = [
  ['вперёд', 'FORWARD'],
  ['назад', 'BACKWARD'],
];
const motorSides = [
  ['левый', 'LEFT'],
  ['правый', 'RIGHT'],
];
const numberSlot = (name: string) => ({ type: 'input_value', name, check: 'Number' });
const dropdown = (name: string, options: string[][]) => ({ type: 'field_dropdown', name, options });
const motion = (type: string, message0: string, args0: object[]) => ({
  type,
  message0,
  args0,
  previousStatement: null,
  nextStatement: null,
  inputsInline: true,
  style: 'motion',
});
function registerDriveBlocks() {
  registerArduinoBlockDefinitions();
  if (Scratch.Blocks['robot_start']) return;
  // Scratch's shape_hat creates a bottom connector. Studio executes only DO.
  Scratch.Extensions.register('studio_drive_hat_body', function () {
    this.setNextStatement(false);
  });
  const lifecycle = (type: string, message0: string) => ({
    type,
    message0,
    message1: '%1',
    args1: [{ type: 'input_statement', name: 'DO' }],
    colour: '#ed9824',
    extensions: ['shape_hat', 'studio_drive_hat_body'],
  });
  const condition = (type: string, message0: string, args0: object[], tooltip: string) => ({
    ...motion(type, message0, args0),
    message1: '%1',
    args1: [{ type: 'input_statement', name: 'DO' }],
    message2: 'иначе',
    message3: '%1',
    args3: [{ type: 'input_statement', name: 'ELSE' }],
    style: 'sensing',
    tooltip,
  });
  const assignment = (type: string, message: string) => ({
    ...motion(type, message, [dropdown('NAME', variableNames), numberSlot('VALUE')]),
    style: 'data',
    tooltip: 'Задавайте и изменяйте переменные в стеке «При запуске», вне циклов и условий.',
  });
  const names = lessonVariables.map((name) => [name, name]);
  const enumField = (name: string, keys: string[]) =>
    dropdown(
      name,
      keys.map((key) => [key, key]),
    );
  const reporter = (type: string, message0: string, args0: object[] = [], style = 'sensing') => ({
    type: 'lesson_' + type,
    message0,
    args0,
    inputsInline: true,
    output: 'Number',
    style,
  });
  const operator = (type: string, sign: string) =>
    reporter(type, '%1 ' + sign + ' %2', [numberSlot('A'), numberSlot('B')], 'operators');
  Scratch.defineBlocksWithJsonArray([
    reporter('color', 'цвет · %1', [
      dropdown('CHANNEL', [
        ['красный', 'R'],
        ['зелёный', 'G'],
        ['синий', 'B'],
      ]),
    ]),
    reporter('distance', 'расстояние, см'),
    reporter('range', 'дальномер %1 · см', [
      dropdown(
        'PORT',
        STUDIO_RANGE_PORTS.map(({ port, label }) => ['Д' + port + ' · ' + label, String(port)]),
      ),
    ]),
    operator('compare_le', '≤'),
    operator('compare_ge', '≥'),
    operator('compare_ne', '≠'),
    reporter('math_min', 'минимум %1 и %2', [numberSlot('A'), numberSlot('B')], 'operators'),
    reporter('math_max', 'максимум %1 и %2', [numberSlot('A'), numberSlot('B')], 'operators'),
    reporter('line', 'линия %1', [
      dropdown('INDEX', [
        ['датчик 1', '0'],
        ['датчик 2', '1'],
        ['датчик 3', '2'],
        ['задний 1', '3'],
        ['задний 2', '4'],
      ]),
    ]),
    reporter('reflectance', 'отражение %1', [
      dropdown('INDEX', [
        ['датчик 1', '0'],
        ['датчик 2', '1'],
        ['датчик 3', '2'],
        ['задний 1', '3'],
        ['задний 2', '4'],
      ]),
    ]),
    reporter('available', 'байтов в очереди'),
    reporter('read', 'считать байт'),
    reporter(
      'random',
      'случайное от %1 до %2',
      [numberSlot('MIN'), numberSlot('MAX')],
      'operators',
    ),
    reporter(
      'boolean',
      '%1',
      [
        dropdown('VALUE', [
          ['истина', 'TRUE'],
          ['ложь', 'FALSE'],
        ]),
      ],
      'operators',
    ),
    {
      ...motion('lesson_write', 'вывести %1 %2', [
        { type: 'input_value', name: 'TEXT', check: 'String' },
        dropdown('ENDING', [
          ['с новой строки', 'LINE'],
          ['без переноса', 'NONE'],
        ]),
      ]),
      style: 'sensing',
    },
    ...[
      motion('lesson_stride', '%1 %2 от %3 до %4 шаг %5', [
        dropdown('NAME', names),
        dropdown('DIRECTION', [
          ['вверх', 'UP'],
          ['вниз', 'DOWN'],
        ]),
        numberSlot('FROM'),
        numberSlot('TO'),
        numberSlot('STEP'),
      ]),
      motion('lesson_for', 'считать %1 %2 от %3 до %4', [
        dropdown('NAME', [
          ['i', 'i'],
          ['j', 'j'],
          ['k', 'k'],
        ]),
        dropdown('DIRECTION', [
          ['вверх', 'UP'],
          ['вниз', 'DOWN'],
        ]),
        numberSlot('FROM'),
        numberSlot('TO'),
      ]),
      motion('lesson_if', 'если %1 то', [numberSlot('CONDITION')]),
      motion('lesson_forever', 'повторять всегда', []),
    ].map((def) => ({
      ...def,
      style: 'control',
      message1: '%1',
      args1: [{ type: 'input_statement', name: 'DO' }],
    })),
    reporter('servo_read', 'угол толкателя SG90, °'),
    reporter('pulse', 'эхо D%1 сигнал %2 до %3 мкс', [
      numberSlot('PIN'),
      numberSlot('LEVEL'),
      numberSlot('TIME'),
    ]),
    reporter('pin_read', 'читать %1 %2', [
      dropdown('MODE', [
        ['аналоговый A', 'ANALOG'],
        ['цифровой D', 'DIGITAL'],
      ]),
      numberSlot('PIN'),
    ]),
    motion('lesson_pin_mode', 'вывод D%1 · %2', [
      numberSlot('PIN'),
      dropdown('MODE', [
        ['выход', 'OUTPUT'],
        ['вход', 'INPUT'],
        ['с подтяжкой', 'INPUT_PULLUP'],
      ]),
    ]),
    motion('lesson_pin_write', '%1 на D%2 · %3', [
      dropdown('MODE', [
        ['ШИМ', 'ANALOG'],
        ['сигнал', 'DIGITAL'],
      ]),
      numberSlot('PIN'),
      numberSlot('VALUE'),
    ]),
    reporter('micros', 'время, мкс'),
    reporter('int', 'целая часть %1', [numberSlot('VALUE')], 'operators'),
    ...[
      ['break', 'выйти из цикла'],
      ['continue', 'следующий шаг цикла'],
      ['return', 'завершить команду'],
    ].map(([key, label]) => ({ ...motion('lesson_' + key, label!, []), style: 'control' })),
    reporter('millis', 'время, мс'),
    motion('lesson_servo', 'толкатель SG90 · угол %1 °', [numberSlot('ANGLE')]),
    motion('lesson_lift', 'подъёмник A · угол %1 °', [numberSlot('ANGLE')]),
    reporter('lift_angle', 'угол подъёмника A, °'),
    reporter('lift_load', 'нагрузка A, г'),
    reporter('lift_blocked', 'перегрузка A?'),
    reporter('motor_angle', 'угол %1 · °', [dropdown('MOTOR', motorSides)]),
    reporter('motor_power', 'мощность %1 · Вт', [dropdown('MOTOR', motorSides)]),
    reporter('motor_slip', 'буксует %1?', [dropdown('MOTOR', motorSides)]),
    reporter('motor_torque', 'момент %1 · мН·м', [dropdown('MOTOR', motorSides)]),
    reporter('motor_rpm', 'скорость %1 · об/мин', [dropdown('MOTOR', motorSides)]),
    reporter('motor_turns', 'обороты · %1 мотор', [dropdown('MOTOR', motorSides)]),
    reporter('key_pressed', 'клавиша %1 нажата?', [
      dropdown('KEY', [
        ['↑ Вверх', 'ArrowUp'],
        ['↓ Вниз', 'ArrowDown'],
        ['← Влево', 'ArrowLeft'],
        ['→ Вправо', 'ArrowRight'],
        ['Пробел', 'Space'],
        ...lessonKeys
          .filter((code) => !code.startsWith('Arrow') && code !== 'Space')
          .map((code) => [code.replace(/^(?:Key|Digit)/, ''), code]),
      ]),
    ]),
    reporter('pointer_available', 'указатель на поле?'),
    reporter('pointer_x', 'указатель X, см'),
    reporter('pointer_y', 'указатель Y, см'),
    reporter('var_get', '%1', [dropdown('NAME', names)], 'data'),
    ...['set', 'change'].map((k) => ({
      ...motion('lesson_var_' + k, k === 'set' ? 'задать %1 значение %2' : 'изменить %1 на %2', [
        dropdown('NAME', names),
        numberSlot('VALUE'),
      ]),
      style: 'data',
    })),
    operator('math_add', '+'),
    operator('math_minus', '−'),
    operator('math_divide', '÷'),
    operator('math_multiply', '×'),
    operator('logic_or', 'или'),
    operator('compare_eq', '='),
    operator('floor_div', '//'),
    operator('math_mod', 'mod'),
    reporter('abs', 'модуль %1', [numberSlot('VALUE')], 'operators'),
    reporter(
      'map',
      '%1 из %2…%3 → %4…%5',
      ['VALUE', 'MIN', 'MAX', 'LOW', 'HIGH'].map(numberSlot),
      'operators',
    ),
    operator('logic_and', 'и'),
    operator('compare_lt', '<'),
    operator('compare_gt', '>'),
    reporter('logic_not', 'не %1', [numberSlot('VALUE')], 'operators'),
    reporter(
      'constrain',
      'ограничить %1 от %2 до %3',
      [numberSlot('VALUE'), numberSlot('MIN'), numberSlot('MAX')],
      'operators',
    ),
    {
      ...condition(
        'lesson_if_else',
        'если %1 то',
        [numberSlot('CONDITION')],
        'Выполнять одну из двух ветвей.',
      ),
      style: 'control',
    },
    {
      ...motion('lesson_while', 'пока %1', [numberSlot('CONDITION')]),
      style: 'control',
      message1: '%1',
      args1: [{ type: 'input_statement', name: 'DO' }],
    },
    motion('lesson_serial_print', 'вывести %1', [numberSlot('TEXT')]),
    motion('lesson_joint_set', 'ось %1 · угол %2 °', [
      enumField('JOINT', ['1', '2', '3', '4', '5']),
      numberSlot('ANGLE'),
    ]),
    motion('lesson_gripper', 'захват %1 %', [numberSlot('GRIPPER')]),
    motion('lesson_tool', 'инструмент %1', [
      dropdown('TOOL', [
        ['захват', 'gripper'],
        ['перо', 'pen'],
        ['присоска', 'suction'],
      ]),
    ]),
    motion('lesson_tool_active', 'инструмент %1', [
      dropdown('ACTIVE', [
        ['включить', 'ON'],
        ['выключить', 'OFF'],
      ]),
    ]),
    lifecycle('robot_start', 'в начале'),
    lifecycle('robot_forever', 'повторять всегда'),
    motion('robot_motors', 'оба мотора %1 · скорость %2 %', [
      dropdown('DIRECTION', bothDirections),
      numberSlot('SPEED'),
    ]),
    motion('robot_motor', 'мотор %1 %2 · %3 %', [
      dropdown('MOTOR', motorSides),
      dropdown('DIRECTION', bothDirections),
      numberSlot('SPEED'),
    ]),
    motion('robot_wheels', 'колёса: левое %1 % правое %2 %', [
      numberSlot('LEFT'),
      numberSlot('RIGHT'),
    ]),
    motion('robot_turn', 'разворот %1 · скорость %2 %', [
      dropdown('DIRECTION', [
        ['налево', 'LEFT'],
        ['направо', 'RIGHT'],
      ]),
      numberSlot('SPEED'),
    ]),
    motion('robot_motor_stop', 'остановить %1', [
      dropdown('MOTOR', [
        ['оба мотора', 'ALL'],
        ['левый мотор', 'LEFT'],
        ['правый мотор', 'RIGHT'],
      ]),
    ]),
    motion('robot_stop', 'остановить оба мотора', []),
    condition(
      'studio_if_distance',
      'если расстояние %1 %2 см',
      [
        dropdown('OP', [
          ['<', 'LT'],
          ['≤', 'LE'],
          ['>', 'GT'],
          ['≥', 'GE'],
          ['=', 'EQ'],
        ]),
        numberSlot('CM'),
      ],
      'Сравнить показание дальномера с расстоянием в сантиметрах.',
    ),
    condition(
      'studio_if_mark',
      'если S3 над разметкой',
      [],
      'Датчик S3 робота EV3 находится над линией или цветной областью.',
    ),
    {
      type: 'studio_math',
      message0: '%1 %2 %3',
      args0: [
        numberSlot('A'),
        dropdown('OP', [
          ['+', 'ADD'],
          ['−', 'SUB'],
          ['×', 'MUL'],
          ['÷', 'DIV'],
        ]),
        numberSlot('B'),
      ],
      inputsInline: true,
      output: 'Number',
      style: 'operators',
      tooltip: 'Выберите действие и вставьте блок в числовую ячейку.',
    },
    {
      type: 'studio_get',
      message0: '%1',
      args0: [dropdown('NAME', variableNames)],
      output: 'Number',
      style: 'data',
      tooltip: 'Используйте переменную после того, как задали её в стеке «При запуске».',
    },
    assignment('studio_set', 'задать %1 равной %2'),
    assignment('studio_change', 'изменить %1 на %2'),
  ]);
}
function blockTemplate(type: Command, ping = false): Scratch.serialization.blocks.State {
  const shadow = (value: number) => ({ shadow: { type: 'asa_number', fields: { VALUE: value } } });
  switch (type) {
    case 'asa_number':
      return { type, fields: { VALUE: 0 } };
    case 'asa_text':
      return { type, fields: { VALUE: 'текст' } };
    case 'lesson_boolean':
      return { type, fields: { VALUE: 'TRUE' } };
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
      return { type };
    case 'robot_wheels':
      return { type, inputs: { LEFT: shadow(40), RIGHT: shadow(40) } };
    case 'robot_motor_stop':
      return { type };
    default:
      return { type, inputs: { SPEED: shadow(40) } };
  }
}
function isValue(command: Command) {
  if (command.startsWith('lesson_'))
    return ![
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
function isAssignment(command: Command) {
  return command === 'studio_set' || command === 'studio_change';
}

const slotLabels: Record<string, string> = {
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

/** Navigation by keyboard or touch never replaces a connected expression. */
function destinations(board: Scratch.WorkspaceSvg, type: Command) {
  const numeric = isValue(type);
  const setupOnly = isAssignment(type);
  const targets: { id: string; label: string; connection: Scratch.Connection }[] = [];
  let number = 0;
  for (const block of board.getAllBlocks(true)) {
    if (block.isShadow() || (setupOnly && block.type !== 'robot_start')) continue;
    const hat = block.type === 'robot_start' || block.type === 'robot_forever';
    const label = hat
      ? block.type === 'robot_start'
        ? 'При запуске'
        : 'Повторять всегда'
      : ++number + '. ' + (choices.find(([type]) => type === block.type)?.[1] ?? block.type);
    for (const input of block.inputList) {
      const connection = input.connection;
      if (!connection) continue;
      if (numeric) {
        const child = connection.targetBlock();
        if (child && !child.isShadow()) continue;
        if (type === 'asa_text') {
          if (input.name !== 'TEXT' || !['lesson_write', 'asa_serial_print'].includes(block.type))
            continue;
        } else if (!connection.getCheck()?.includes('Number')) continue;
      } else if (input.name !== 'DO' && input.name !== 'ELSE') continue;
      targets.push({
        id: hat ? block.type : block.id + ':' + input.name,
        label: hat ? label : label + ' · ' + slotLabels[input.name],
        connection,
      });
    }
  }
  return targets;
}

// Only the two unmodified default anchors participate in responsive layout.
// The Scratch position of a stack moved by the author always wins.
const initialLoop = { x: 226, y: 22 };
function layoutHats(board: Scratch.WorkspaceSvg, width: number, anchor: { x: number; y: number }) {
  const start = board.getBlockById('studio-start');
  const loop = board.getBlockById('studio-forever');
  if (!start || !loop || board.isDragging() || width < 1) return anchor;
  const origin = start.getRelativeToSurfaceXY();
  const current = loop.getRelativeToSurfaceXY();
  if (origin.x !== 22 || origin.y !== 22 || current.x !== anchor.x || current.y !== anchor.y)
    return anchor;
  const size = start.getHeightWidth();
  const side = Math.max(initialLoop.x, origin.x + size.width + 44);
  const compact = width < 570 || (side + loop.getHeightWidth().width) * board.scale + 24 > width;
  const x = compact ? origin.x : side;
  const y = compact ? origin.y + size.height + 36 : origin.y;
  if (x === current.x && y === current.y) return anchor;
  Scratch.Events.disable();
  try {
    loop.moveBy(x - current.x, y - current.y);
    return { x, y };
  } finally {
    Scratch.Events.enable();
  }
}

function adaptHardware(
  block: Scratch.Block,
  axes: number,
  lineCount: number,
  ev3?: boolean,
  rear = 0,
) {
  if (block.type === 'lesson_line' || block.type === 'lesson_reflectance') {
    const index = block.getField('INDEX');
    if (!(index instanceof Scratch.FieldDropdown)) return;
    const current = index.getValue() ?? '0';
    const labels = ev3
      ? ['справа · S3', 'слева · S2']
      : lineCount === 1
        ? ['по центру · 1']
        : lineCount === 3
          ? ['слева · 1', 'по центру · 2', 'справа · 3']
          : ['слева · 1', 'справа · 2'];
    const options = labels
      .slice(0, lineCount)
      .map<[string, string]>((name, n) => [name, String(n)]);
    if (rear >= 1) options.push([rear === 1 ? 'сзади · 4' : 'сзади слева · 4', '3']);
    if (rear === 2) options.push(['сзади справа · 5', '4']);
    if (!options.some(([, v]) => v === current))
      options.push(['отключён · ' + (Number(current) + 1), current]);
    Scratch.Events.disable();
    try {
      index.setOptions(options);
      index.setValue(current);
    } finally {
      Scratch.Events.enable();
    }
    return;
  }
  if (block.type !== 'lesson_joint_set' || axes >= 5) return;
  const joint = block.getField('JOINT');
  if (!(joint instanceof Scratch.FieldDropdown)) return;
  const current = joint.getValue();
  if (!current) return;
  const items: [string, string][] = Array.from({ length: axes }, (_, index) => [
    String(index + 1),
    String(index + 1),
  ]);
  if (Number(current) > axes) items.push(['Нет оси ' + current, current]);
  Scratch.Events.disable();
  try {
    joint.setOptions(items);
    joint.setValue(current);
  } finally {
    Scratch.Events.enable();
  }
}

export interface StudioBlocksHandle {
  flush(): StudioBlockWorkspace;
  undo(): void;
  redo(): void;
}

export const StudioDriveBlocks = forwardRef<
  StudioBlocksHandle,
  {
    readonly value: StudioBlockWorkspace;
    readonly arm?: boolean;
    readonly axes?: number;
    readonly lineCount?: number;
    readonly rear?: number;
    readonly distanceSensor?: boolean;
    readonly colorSensor?: boolean;
    readonly paletteOpen?: boolean;
    readonly onPalette?: (open: boolean) => void;
    readonly tt?: boolean;
    readonly ping?: boolean;
    readonly readOnly: boolean;
    readonly ev3?: boolean | undefined;
    readonly hasSerial: boolean;
    readonly onHistory: (canUndo: boolean, canRedo: boolean) => void;
    readonly onChange: (value: StudioBlockWorkspace) => void;
  }
>(function StudioDriveBlocks(
  {
    value,
    arm = false,
    axes = 5,
    lineCount = 2,
    rear = 0,
    distanceSensor,
    colorSensor,
    paletteOpen,
    onPalette,
    tt = false,
    ping = false,
    readOnly,
    onChange,
    ev3,
    hasSerial,
    onHistory,
  },
  ref,
) {
  const host = useRef<HTMLDivElement>(null);
  // Dropdown choices belong to this editor, not the global block registry.
  const hardware = useRef({ axes, lineCount, ev3, rear });
  hardware.current = { axes, lineCount, ev3, rear };
  function configureBlock(block: Scratch.Block) {
    const hw = hardware.current;
    adaptHardware(block, hw.axes, hw.lineCount, hw.ev3, hw.rear);
  }
  const workspace = useRef<Scratch.WorkspaceSvg | null>(null);
  const latest = useRef({ value, onChange, onHistory });
  latest.current = { value, onChange, onHistory };
  const accepted = useRef(value);
  const nativeStamp = useRef('');
  const loopAnchor = useRef(initialLoop);
  const menu = useRef<HTMLDetailsElement>(null);
  const [target, setTarget] = useState('robot_start');
  const [slot, setSlot] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [command, setCommand] = useState<Command>(arm ? 'lesson_joint_set' : 'robot_motors');
  const [localOpen, setLocalOpen] = useState(() => window.innerWidth > 900);
  const changeOpen = (open: boolean) => {
    setLocalOpen(open);
    onPalette?.(open);
  };
  const [selected, setSelected] = useState<Category>('Движение');
  const palette = (paletteOpen ?? localOpen) && !menuOpen ? selected : null;
  const [notice, setNotice] = useState('');
  const available = choices.filter(
    ([type]) =>
      (lineCount + rear > 0 || !['lesson_line', 'lesson_reflectance'].includes(type)) &&
      (type !== 'lesson_color' || (arm && colorSensor)) &&
      (type !== 'lesson_distance' || !arm || distanceSensor) &&
      (type !== 'lesson_range' || (!arm && !ev3)) &&
      (!type.startsWith('lesson_servo') || tt) &&
      (!(type.startsWith('lesson_pin_') || type === 'lesson_pulse') || (!arm && !ev3)) &&
      (!type.startsWith('lesson_lift') || ev3) &&
      (type !== 'studio_if_mark' || ev3) &&
      (type !== 'asa_serial_print' || (hasSerial && tt)) &&
      (type !== 'lesson_write' || !tt) &&
      (!arm ||
        ![
          'lesson_available',
          'lesson_read',
          'lesson_write',
          'lesson_serial_print',
          'asa_text',
        ].includes(type)) &&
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
  const numeric = isValue(command);
  const options = menuOpen && workspace.current ? destinations(workspace.current, command) : [];

  function snapshot(board: Scratch.WorkspaceSvg) {
    const saved = Scratch.serialization.workspaces.save(board);
    // Resizing the panel is not an edit to the program.
    const loop = (saved.blocks?.blocks as Scratch.serialization.blocks.State[] | undefined)?.find(
      (block) => block.id === 'studio-forever',
    );
    const anchor = loopAnchor.current;
    if (loop && loop.x === Math.round(anchor.x) && loop.y === Math.round(anchor.y))
      Object.assign(loop, initialLoop);
    return { blocks: saved.blocks };
  }
  function reportHistory(board: Scratch.WorkspaceSvg) {
    latest.current.onHistory(board.getUndoStack().length > 0, board.getRedoStack().length > 0);
  }
  function restore(board: Scratch.WorkspaceSvg, graph: StudioBlockWorkspace) {
    Scratch.serialization.workspaces.load({ blocks: graph.blocks }, board);
    board.getAllBlocks(false).forEach(configureBlock);
    // Events reference IDs from the previous graph, which no longer exist.
    board.clearUndo();
    reportHistory(board);
    for (const block of board.getTopBlocks(false)) {
      if (block.type === 'robot_start' || block.type === 'robot_forever') block.setDeletable(false);
    }
    accepted.current = graph;
    loopAnchor.current = initialLoop;
    nativeStamp.current = JSON.stringify(snapshot(board));
  }
  function flush() {
    const board = workspace.current;
    if (!board || board.isReadOnly()) return accepted.current;
    const saved = snapshot(board);
    const stamp = JSON.stringify(saved);
    if (stamp !== nativeStamp.current) {
      try {
        const parsed = parseStudioBlockWorkspace(saved);
        nativeStamp.current = stamp;
        accepted.current = parsed;
        setNotice('');
        latest.current.onChange(parsed);
      } catch (cause) {
        restore(board, accepted.current);
        setNotice(
          cause instanceof Error ? cause.message : 'Не удалось сохранить соединение блоков.',
        );
      }
    }
    return accepted.current;
  }
  function history(redo: boolean) {
    const board = workspace.current;
    if (!board || board.isReadOnly()) return;
    board.undo(redo);
    reportHistory(board);
    flush();
  }
  useImperativeHandle(
    ref,
    () => ({ flush, undo: () => history(false), redo: () => history(true) }),
    [],
  );

  const choose = useRef<(type: Command) => void>(undefined);
  choose.current = (type) => {
    if (readOnly) return;
    setCommand(type);
    if (isAssignment(type)) setTarget('robot_start');
    if (isValue(type)) {
      if (menu.current) menu.current.open = true;
      return;
    }
    append(type);
  };
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    registerDriveBlocks();
    const board = Scratch.inject(element, {
      media: new URL('.', new URL(scratchZoomInUrl, document.baseURI)).href,
      scratchTheme: Scratch.ScratchBlocksTheme.CLASSIC,
      theme: ARDUINO_SCRATCH_THEME,
      toolboxPosition: 'end',
      toolbox: { kind: 'flyoutToolbox', contents: [] },
      trashcan: true,
      sounds: false,
      zoom: {
        controls: true,
        wheel: true,
        startScale: 0.82,
        minScale: 0.45,
        maxScale: 1.5,
      },
      move: { scrollbars: true, drag: true, wheel: true },
    });
    workspace.current = board;
    const flyout = board.getFlyout();
    // Scratch positions a continuous flyout beyond the end of a toolbox-free
    // workspace. Move the real SVG, so createBlock sees the same origin as the pointer.
    if (flyout) {
      // Scratch's fixed 250px clips the right operand of the map block.
      flyout.getWidth = () => Math.min(272, element.clientWidth);
      flyout.getX = () => Math.max(0, element.clientWidth - flyout.getWidth());
      flyout.setVisible(false);
    }
    restore(board, latest.current.value);
    const paletteBoard = flyout?.getWorkspace();
    const activate = (event: Scratch.Events.Abstract) => {
      if (
        !(event instanceof Scratch.Events.Click) ||
        event.targetType !== 'block' ||
        !event.blockId
      )
        return;
      const original = paletteBoard?.getBlockById(event.blockId)?.getRootBlock();
      const found = choices.find(([type]) => type === original?.type);
      if (found) choose.current?.(found[0]);
    };
    paletteBoard?.addChangeListener(activate);
    let fitted = false;

    const layout = () => {
      if (workspace.current !== board || !element.clientWidth || !element.clientHeight) return;
      flyout?.position();
      const previous = loopAnchor.current;
      loopAnchor.current = layoutHats(
        board,
        element.clientWidth -
          (flyout?.isVisible() && element.clientWidth > 600 ? flyout.getWidth() : 0),
        previous,
      );
      const stacked = (previous.x === 22) !== (loopAnchor.current.x === 22);
      if (!fitted || stacked) {
        const bounds = board.getBlocksBoundingBox();
        board.scroll(24 - bounds.left * board.scale, 24 - bounds.top * board.scale);
        fitted = true;
      }
    };
    const publish = (event: Scratch.Events.Abstract) => {
      if (event instanceof Scratch.Events.BlockCreate) {
        for (const id of event.ids ?? []) {
          const block = board.getBlockById(id);
          if (block) configureBlock(block);
        }
      }
      if (
        !event.isUiEvent &&
        workspace.current === board &&
        !board.isReadOnly() &&
        !board.isDragging()
      ) {
        flush();
        reportHistory(board);
        void Scratch.renderManagement.finishQueuedRenders().then(layout);
      }
    };
    board.addChangeListener(publish);
    const observer = new ResizeObserver(() => {
      if (workspace.current === board && element.clientWidth && element.clientHeight) {
        Scratch.svgResize(board);
        void Scratch.renderManagement.finishQueuedRenders().then(layout);
      }
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      paletteBoard?.removeChangeListener(activate);
      board.removeChangeListener(publish);
      workspace.current = null;
      board.dispose();
    };
  }, []);

  // Keep the native board and its undo/redo stacks across runs. Only replacing
  // the graph in restore() invalidates the block IDs referenced by history.
  useLayoutEffect(() => {
    const board = workspace.current;
    if (!board) return;
    if (readOnly) {
      board.cancelCurrentGesture();
      board.hideChaff();
      if (menu.current) menu.current.open = false;
    }
    board.setIsReadOnly(readOnly);
    reportHistory(board);
  }, [readOnly]);
  useLayoutEffect(() => {
    workspace.current?.getAllBlocks(false).forEach(configureBlock);
  }, [axes, lineCount, ev3, rear]);

  useLayoutEffect(() => {
    const board = workspace.current;
    if (board && value !== accepted.current) {
      restore(board, value);
      // Loading an example can change both stack widths without resizing the host.
      void Scratch.renderManagement.finishQueuedRenders().then(() => {
        if (workspace.current === board && host.current)
          loopAnchor.current = layoutHats(
            board,
            host.current.clientWidth -
              (board.getFlyout()?.isVisible() && host.current.clientWidth > 600
                ? board.getFlyout()!.getWidth()
                : 0),
            loopAnchor.current,
          );
      });
    }
  }, [value]);

  useLayoutEffect(() => {
    if (
      (!tt && command.startsWith('lesson_servo')) ||
      ((arm || ev3) && (command.startsWith('lesson_pin_') || command === 'lesson_pulse')) ||
      (!ev3 && (command === 'studio_if_mark' || command.startsWith('lesson_lift'))) ||
      ((!hasSerial || !tt) && command === 'asa_serial_print') ||
      (tt && command === 'lesson_write')
    )
      setCommand('studio_if_distance');
  }, [command, ev3, hasSerial, tt, arm]);

  useLayoutEffect(() => {
    if (menuOpen && numeric)
      menu.current?.querySelector<HTMLSelectElement>('select:enabled')?.focus();
  }, [menuOpen, numeric]);

  useLayoutEffect(() => {
    const flyout = workspace.current?.getFlyout();
    if (!flyout) return;
    if (!palette) {
      flyout.setVisible(false);
      return;
    }
    flyout.show(
      available
        .filter(([, , category]) => category === palette)
        .map(([type]) => ({ kind: 'block', ...blockTemplate(type, ping) })),
    );
    flyout.setVisible(true);
    flyout.position();
    const panel = host.current?.querySelector<SVGElement>(
      '.blocklyFlyout:not(.blocklyTrashcanFlyout)',
    );
    if (panel) {
      panel.style.pointerEvents = readOnly ? 'none' : '';
      panel.toggleAttribute('inert', readOnly);
    }
    const items = flyout.getWorkspace();
    for (const block of items.getTopBlocks(false)) {
      configureBlock(block);
      const node = block.getSvgRoot();
      node.setAttribute('data-studio-command', block.type);
      node.setAttribute('tabindex', readOnly ? '-1' : '0');
      node.setAttribute('role', 'button');
      node.setAttribute('aria-label', 'Добавить блок «' + block.toString(90) + '»');
    }
  }, [
    arm,
    ev3,
    hasSerial,
    palette,
    readOnly,
    tt,
    ping,
    distanceSensor,
    colorSensor,
    axes,
    lineCount,
    rear,
  ]);

  function append(type: Command) {
    const board = workspace.current;
    if (!board || readOnly) return;
    const output = isValue(type);
    const destinationsNow = destinations(board, type);
    const input =
      destinationsNow.find(({ id }) => id === (output ? slot : target)) ?? destinationsNow[0];
    let connection: Scratch.Connection | null | undefined = input?.connection;
    if (!output)
      while (connection?.targetBlock()) connection = connection.targetBlock()!.nextConnection;
    if (!connection) return;
    const previous = Scratch.Events.getGroup();
    Scratch.Events.setGroup(previous || true);
    try {
      // append() runs Scratch's neighbour displacement before the connection
      // is made. Stage the new block clear of every existing stack.
      const block = Scratch.serialization.blocks.append(
        { ...blockTemplate(type, ping), x: board.getBlocksBoundingBox().right + 64, y: 0 },
        board,
        { recordUndo: true },
      );
      connection.connect(output ? block.outputConnection! : block.previousConnection!);
      if (block instanceof Scratch.BlockSvg) {
        block.bringToFront();
        void Scratch.renderManagement.finishQueuedRenders().then(() => {
          if (workspace.current !== board || !board.getBlockById(block.id)) return;
          const bounds = block.getSvgRoot().getBoundingClientRect();
          const viewport = board.getParentSvg().getBoundingClientRect();
          if (
            bounds.right > viewport.right ||
            bounds.bottom > viewport.bottom ||
            bounds.left < viewport.left ||
            bounds.top < viewport.top
          )
            board.centerOnBlock(block.id, true);
        });
      }
    } finally {
      Scratch.Events.setGroup(previous || false);
    }
    flush();
  }
  function togglePalette(category: Category) {
    const flyout = workspace.current?.getFlyout();
    if (!flyout || readOnly) return;
    if (menu.current) menu.current.open = false;
    setSelected(category);
    changeOpen(palette !== category || window.innerWidth > 900);
  }

  return (
    <section
      className="robotics-studio-blocks"
      aria-label="Блоки робота"
      onKeyDownCapture={(event) => {
        if (event.key === 'Escape') {
          if (!menu.current?.open) changeOpen(false);
          if (menu.current) menu.current.open = false;
        }
        if ((event.key === 'Enter' || event.key === ' ') && event.target instanceof Element) {
          const type = event.target.getAttribute('data-studio-command');
          const match = available.find(([id]) => id === type);
          if (!match) return;
          event.preventDefault();
          event.stopPropagation();
          choose.current?.(match[0]);
        }
      }}
    >
      <div className="studio-block-categories" role="group" aria-label="Категории блоков">
        <details
          className="studio-block-insert"
          ref={menu}
          onToggle={(event) => {
            setMenuOpen(event.currentTarget.open);
          }}
        >
          <summary
            aria-label="Вставить блок в стек"
            title="Вставить блок в стек"
            aria-disabled={readOnly}
            onClick={(event) => {
              if (readOnly) event.preventDefault();
            }}
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              aria-hidden="true"
            >
              <path d="M4 4h6v3h4V4h6v6h-3v4h3v6H4zM8 13h5m-2.5-2.5v5" />
            </svg>
          </summary>
          <div className="robotics-studio-block-tools">
            <select
              aria-label={
                command === 'asa_text'
                  ? 'Текстовый вход'
                  : numeric
                    ? 'Числовой вход'
                    : 'Стек программы'
              }
              value={numeric ? slot : target}
              disabled={readOnly || !options.length}
              onChange={(event) => (numeric ? setSlot : setTarget)(event.target.value)}
            >
              {options.map(({ id, label }) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
              {!options.length && (
                <option value="">
                  {command === 'asa_text' ? 'Добавьте вывод текста' : 'Добавьте команду с числом'}
                </option>
              )}
            </select>
            <select
              aria-label="Команда"
              value={command}
              disabled={readOnly}
              onChange={(event) => {
                const next = event.target.value as Command;
                if (isAssignment(next)) setTarget('robot_start');
                setCommand(next);
              }}
            >
              {available.map(([type, label]) => (
                <option key={type} value={type}>
                  {label}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={readOnly || !options.length}
              onClick={() => append(command)}
            >
              Добавить блок
            </button>
            <button
              type="button"
              onClick={() => {
                if (menu.current) menu.current.open = false;
                menu.current?.querySelector('summary')?.focus();
              }}
            >
              Закрыть
            </button>
          </div>
        </details>
        <div className="studio-block-zoom">
          <button
            type="button"
            aria-label="Уменьшить блоки"
            onClick={() => workspace.current?.zoomCenter(-1)}
          >
            −
          </button>
          <button
            type="button"
            aria-label="Показать программу целиком"
            onClick={() => workspace.current?.zoomToFit()}
          >
            ⊡
          </button>
          <button
            type="button"
            aria-label="Увеличить блоки"
            onClick={() => workspace.current?.zoomCenter(1)}
          >
            +
          </button>
        </div>
        {categories.map((category) => (
          <button
            type="button"
            key={category}
            data-category={category}
            aria-pressed={selected === category}
            aria-expanded={palette === category}
            disabled={readOnly}
            onClick={() => togglePalette(category)}
          >
            <StudioIcon name={symbols[category]} width={14} height={14} />
            {category}
          </button>
        ))}
      </div>
      <div ref={host} className="robotics-studio-workspace" />
      {notice ? (
        <p className="robotics-studio-error" role="alert">
          {notice}
        </p>
      ) : null}
    </section>
  );
});

/** Read-only observer for the authored graph. It never writes back into the editor. */
export function StudioProgramMonitor({
  lineCount = 2,
  rear = 0,
  ev3 = false,
  axes = 5,
  workspace,
  arduinoWorkspace,
  source,
}: {
  readonly axes?: number;
  readonly lineCount?: number;
  readonly rear?: number;
  readonly ev3?: boolean;
  readonly workspace: StudioBlockWorkspace | undefined;
  readonly arduinoWorkspace: string;
  readonly source: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    const el = host.current;
    if (!el || !el.clientWidth || (!workspace && !arduinoWorkspace)) {
      setReady(false);
      return;
    }
    registerDriveBlocks();
    let board: Scratch.WorkspaceSvg | undefined;
    let observer: ResizeObserver | undefined;
    try {
      const state = workspace
        ? { blocks: workspace.blocks }
        : migrateLegacyArduinoWorkspaceState(JSON.parse(arduinoWorkspace));
      board = Scratch.inject(el, {
        media: new URL('.', new URL(scratchZoomInUrl, document.baseURI)).href,
        readOnly: true,
        sounds: false,
        trashcan: false,
        // Without a movable viewport Blockly relocates stacks on load and ignores zoomToFit().
        // Keep the viewport available for fitting only, with no user pan controls.
        move: { scrollbars: true, drag: false, wheel: false },
        scratchTheme: Scratch.ScratchBlocksTheme.CLASSIC,
        theme: ARDUINO_SCRATCH_THEME,
        zoom: { controls: false, wheel: false, startScale: 0.6, minScale: 0.12, maxScale: 0.82 },
      });
      const group = Scratch.Events.getGroup();
      const recordUndo = Scratch.Events.getRecordUndo();
      try {
        Scratch.serialization.workspaces.load(state, board);
        if (workspace)
          board
            .getAllBlocks(false)
            .forEach((block) => adaptHardware(block, axes, lineCount, ev3, rear));
      } catch (error) {
        Scratch.Events.setGroup(group);
        Scratch.Events.setRecordUndo(recordUndo);
        Scratch.utils.dom.stopTextWidthCache();
        board.setResizesEnabled(true);
        throw error;
      }
      let anchor = initialLoop;
      const fit = () => {
        if (board && el.clientWidth && el.clientHeight) {
          Scratch.svgResize(board);
          if (workspace) {
            anchor = layoutHats(board, Number.POSITIVE_INFINITY, anchor);
            // The compact observer in Studio spaces the two empty stacks across the pane.
            const loop = board.getBlockById('studio-forever');
            const position = loop?.getRelativeToSurfaceXY();
            if (
              loop &&
              position?.x === initialLoop.x &&
              position.y === initialLoop.y &&
              board.getAllBlocks(false).length === 2 &&
              anchor.x === initialLoop.x
            ) {
              const gap = 440 - anchor.x;
              loop.moveBy(gap, 0);
              anchor = { ...anchor, x: anchor.x + gap };
            }
          }
          board.zoomToFit();
          board.scrollbar?.setVisible(false);
        }
      };
      void Scratch.renderManagement.finishQueuedRenders().then(fit);
      observer = new ResizeObserver(fit);
      observer.observe(el);
      setReady(true);
    } catch {
      board?.dispose();
      board = undefined;
      setReady(false);
    }
    return () => {
      observer?.disconnect();
      board?.dispose();
      board = undefined;
    };
  }, [workspace, arduinoWorkspace, axes, lineCount, ev3, rear]);
  return (
    <div className="studio-code-monitor-body">
      <div className="studio-monitor-scratch" ref={host} aria-label="Блоки наблюдаемой программы" />
      {!ready && (
        <pre className="studio-monitor-source" tabIndex={0} aria-label="Код наблюдаемой программы">
          {source}
        </pre>
      )}
    </div>
  );
}
