/** Block shapes/fields only: no generator, editor controls or simulation imports. */
import * as ScratchBlocks from 'scratch-blocks';
import { arduinoBlockSupport } from '@asa-lab/electronics/rendering';
import { arduinoBlockTooltip } from './arduino-block-appearance';
import {
  ARDUINO_DIGITAL_PIN_OPTIONS,
  ARDUINO_PWM_PIN_OPTIONS,
  ARDUINO_ANALOG_PIN_OPTIONS,
  ARDUINO_PIN_INPUTS,
} from './arduino-block-schema';

const DIGITAL_PINS = ARDUINO_DIGITAL_PIN_OPTIONS;
const PWM_PINS = ARDUINO_PWM_PIN_OPTIONS;
const ANALOG_PINS = ARDUINO_ANALOG_PIN_OPTIONS;
const LEVELS = [
  ['ВЫСОКИЙ', 'HIGH'],
  ['НИЗКИЙ', 'LOW'],
];

const OUTPUT = '#2465bf';
const INPUT = '#7750b8';
const COMMENT = '#657184';
const CONTROL = '#b95808';
const DATA = '#1a8056';
const VARIABLES = '#ac418d';
const UNSUPPORTED_BLOCK = '#59636b';

let registered = false;

export function registerArduinoBlockDefinitions(): void {
  // ScratchBlocks exports its translations without activating a locale. Its
  // built-in menus call message.replace(), so initialise them before injection
  // (including remounts where the Arduino block definitions already exist).
  ScratchBlocks.ScratchMsgs.setLocale('ru');
  if (registered) return;
  registered = true;
  // Scratch hats offer a next socket. Arduino executes only the DO body.
  ScratchBlocks.Extensions.register('asa_program_root', function (this: ScratchBlocks.Block) {
    this.setNextStatement(false);
  });
  const definitions: Record<string, unknown>[] = [
    ...[
      ['asa_pin', DIGITAL_PINS],
      ['asa_pwm_pin', PWM_PINS],
      ['asa_analog_pin', ANALOG_PINS],
    ].map(([type, options]) => ({
      type,
      message0: '%1',
      args0: [{ type: 'field_dropdown', name: 'VALUE', options }],
      output: 'Number',
      colour: DATA,
    })),
    {
      type: 'asa_setup',
      message0: 'В начале',
      message1: '%1',
      args1: [{ type: 'input_statement', name: 'DO' }],
      colour: '#08796f',
      extensions: ['shape_hat', 'asa_program_root'],
      tooltip: 'Команды, которые выполняются один раз при включении Arduino.',
    },
    {
      type: 'asa_loop',
      message0: 'Долгое время',
      message1: '%1',
      args1: [{ type: 'input_statement', name: 'DO' }],
      colour: '#5251ad',
      extensions: ['shape_hat', 'asa_program_root'],
      tooltip: 'Команды, которые Arduino повторяет непрерывно.',
    },
    {
      type: 'asa_wait',
      message0: 'Ждать %1 %2',
      args0: [
        { type: 'input_value', name: 'TIME', check: 'Number' },
        {
          type: 'field_dropdown',
          name: 'UNIT',
          options: [
            ['с', 'SECONDS'],
            ['мс', 'MILLISECONDS'],
            ['мкс', 'MICROSECONDS'],
          ],
        },
      ],
      previousStatement: null,
      nextStatement: null,
      colour: CONTROL,
      tooltip: 'Приостанавливает программу на указанное время.',
    },
    {
      type: 'asa_repeat',
      message0: 'повторить %1 раз',
      args0: [{ type: 'input_value', name: 'COUNT', check: 'Number' }],
      message1: '%1',
      args1: [{ type: 'input_statement', name: 'DO' }],
      previousStatement: null,
      nextStatement: null,
      colour: CONTROL,
    },
    {
      type: 'asa_forever',
      message0: 'повторять всегда',
      message1: '%1',
      args1: [{ type: 'input_statement', name: 'DO' }],
      previousStatement: null,
      colour: CONTROL,
    },
    {
      type: 'asa_if',
      message0: 'если %1 то',
      args0: [{ type: 'input_value', name: 'CONDITION', check: 'Boolean' }],
      message1: '%1',
      args1: [{ type: 'input_statement', name: 'DO' }],
      previousStatement: null,
      nextStatement: null,
      colour: CONTROL,
    },
    {
      type: 'asa_if_else',
      message0: 'если %1 то',
      args0: [{ type: 'input_value', name: 'CONDITION', check: 'Boolean' }],
      message1: '%1',
      args1: [{ type: 'input_statement', name: 'DO' }],
      message2: 'иначе',
      message3: '%1',
      args3: [{ type: 'input_statement', name: 'ELSE' }],
      previousStatement: null,
      nextStatement: null,
      colour: CONTROL,
    },
    {
      type: 'asa_while',
      message0: 'пока %1',
      args0: [{ type: 'input_value', name: 'CONDITION', check: 'Boolean' }],
      message1: '%1',
      args1: [{ type: 'input_statement', name: 'DO' }],
      previousStatement: null,
      nextStatement: null,
      colour: CONTROL,
    },
    {
      type: 'asa_for',
      message0: '%1, шаг %2 %3 %4 от %5 до %6',
      args0: [
        {
          type: 'field_dropdown',
          name: 'DIRECTION',
          options: [
            ['вверх', 'UP'],
            ['вниз', 'DOWN'],
          ],
        },
        { type: 'input_value', name: 'STEP', check: 'Number' },
        { type: 'input_end_row' },
        { type: 'field_input', name: 'NAME', text: 'i' },
        { type: 'input_value', name: 'FROM', check: 'Number' },
        { type: 'input_value', name: 'TO', check: 'Number' },
      ],
      message1: '%1',
      args1: [{ type: 'input_statement', name: 'DO' }],
      previousStatement: null,
      nextStatement: null,
      colour: CONTROL,
    },
    {
      type: 'asa_builtin_led',
      message0: 'Встроенный LED %1',
      args0: [{ type: 'input_value', name: 'LEVEL' }],
      previousStatement: null,
      nextStatement: null,
      colour: OUTPUT,
    },
    {
      type: 'asa_digital_write',
      message0: 'Вывод %1 → %2',
      args0: [
        { type: 'field_dropdown', name: 'PIN', options: DIGITAL_PINS },
        { type: 'input_value', name: 'LEVEL' },
      ],
      previousStatement: null,
      nextStatement: null,
      colour: OUTPUT,
    },
    {
      type: 'asa_analog_write',
      message0: 'ШИМ %1 → %2',
      args0: [
        { type: 'field_dropdown', name: 'PIN', options: PWM_PINS },
        { type: 'input_value', name: 'VALUE', check: 'Number' },
      ],
      previousStatement: null,
      nextStatement: null,
      colour: OUTPUT,
    },
    {
      type: 'asa_servo_write',
      message0: 'Серво %1 на %2°',
      args0: [
        { type: 'field_dropdown', name: 'PIN', options: DIGITAL_PINS },
        { type: 'input_value', name: 'ANGLE', check: 'Number' },
      ],
      previousStatement: null,
      nextStatement: null,
      colour: OUTPUT,
    },
    {
      type: 'asa_tone',
      message0: 'Тон %1 Гц на %2',
      args0: [
        { type: 'input_value', name: 'FREQUENCY', check: 'Number' },
        { type: 'field_dropdown', name: 'PIN', options: DIGITAL_PINS },
      ],
      previousStatement: null,
      nextStatement: null,
      colour: OUTPUT,
    },
    {
      type: 'asa_play_note',
      message0: 'Звук на %1',
      args0: [{ type: 'field_dropdown', name: 'PIN', options: DIGITAL_PINS }],
      message1: '%1 Гц, %2 с',
      args1: [
        { type: 'input_value', name: 'FREQUENCY', check: 'Number' },
        { type: 'input_value', name: 'DURATION', check: 'Number' },
      ],
      previousStatement: null,
      nextStatement: null,
      colour: OUTPUT,
    },
    {
      type: 'asa_no_tone',
      message0: 'Выключить звук %1',
      args0: [{ type: 'field_dropdown', name: 'PIN', options: DIGITAL_PINS }],
      previousStatement: null,
      nextStatement: null,
      colour: OUTPUT,
    },
    {
      type: 'asa_serial_print',
      message0: 'Serial %1 %2',
      args0: [
        { type: 'input_value', name: 'TEXT' },
        {
          type: 'field_dropdown',
          name: 'ENDING',
          options: [
            ['с новой строки', 'LINE'],
            ['без переноса', 'NONE'],
          ],
        },
      ],
      previousStatement: null,
      nextStatement: null,
      colour: OUTPUT,
    },
    {
      type: 'asa_rgb_write',
      inputsInline: true,
      message0: 'RGB: R %1 G %2 B %3 %4',
      args0: [
        { type: 'field_dropdown', name: 'R_PIN', options: PWM_PINS },
        { type: 'field_dropdown', name: 'G_PIN', options: PWM_PINS },
        { type: 'field_dropdown', name: 'B_PIN', options: PWM_PINS },
        { type: 'input_end_row' },
      ],
      message1: 'яркость R %1 G %2 B %3',
      args1: [
        { type: 'input_value', name: 'R', check: 'Number' },
        { type: 'input_value', name: 'G', check: 'Number' },
        { type: 'input_value', name: 'B', check: 'Number' },
      ],
      previousStatement: null,
      nextStatement: null,
      colour: OUTPUT,
    },
    {
      type: 'asa_lcd_setup',
      message0: 'ЖК: RS %1 E %2 D4 %3 %4',
      args0: [
        ...['RS', 'E', 'D4'].map((name, index) => ({
          type: 'field_dropdown',
          name,
          options: DIGITAL_PINS,
          value: String([12, 11, 5, 4, 3, 2][index]),
        })),
        { type: 'input_end_row' },
      ],
      message1: 'D5 %1 D6 %2 D7 %3',
      args1: ['D5', 'D6', 'D7'].map((name, index) => ({
        type: 'field_dropdown',
        name,
        options: DIGITAL_PINS,
        value: String([4, 3, 2][index]),
      })),
      previousStatement: null,
      nextStatement: null,
      colour: OUTPUT,
    },
    {
      type: 'asa_lcd_print',
      message0: 'печатать на ЖК-экран %1',
      args0: [{ type: 'input_value', name: 'TEXT' }],
      previousStatement: null,
      nextStatement: null,
      colour: OUTPUT,
    },
    {
      type: 'asa_lcd_cursor',
      message0: 'ЖК: столбец %1 строка %2',
      args0: [
        { type: 'input_value', name: 'COLUMN', check: 'Number' },
        { type: 'input_value', name: 'ROW', check: 'Number' },
      ],
      previousStatement: null,
      nextStatement: null,
      colour: OUTPUT,
    },
    {
      type: 'asa_lcd_clear',
      message0: 'Очистить ЖК-экран',
      previousStatement: null,
      nextStatement: null,
      colour: OUTPUT,
    },
    {
      type: 'asa_lcd_i2c_setup',
      message0: 'ЖК-экран I2C %1 %2',
      args0: [
        {
          type: 'field_dropdown',
          name: 'SIZE',
          options: [
            ['16 × 2', '16X2'],
            ['20 × 4', '20X4'],
          ],
        },
        { type: 'input_end_row' },
      ],
      message1: 'Адрес %1',
      args1: [
        {
          type: 'field_dropdown',
          name: 'ADDRESS',
          options: [
            ['32 (0x20)', '0x20'],
            ['39 (0x27)', '0x27'],
            ['63 (0x3F)', '0x3F'],
          ],
        },
      ],
      previousStatement: null,
      nextStatement: null,
      colour: OUTPUT,
    },
    {
      type: 'asa_scan_digits',
      message0: '4 разряда %1 · D2–8 и D10–13',
      args0: [{ type: 'input_value', name: 'VALUE', check: 'Number' }],
      previousStatement: null,
      nextStatement: null,
      colour: OUTPUT,
    },
    {
      type: 'asa_7seg_setup',
      message0: 'Индикатор часов %1 %2',
      args0: [
        {
          type: 'field_dropdown',
          name: 'DISPLAY',
          options: [
            ['1', '1'],
            ['2', '2'],
          ],
        },
        { type: 'input_end_row' },
      ],
      message1: 'Адрес I2C %1',
      args1: [
        {
          type: 'field_dropdown',
          name: 'ADDRESS',
          options: [
            ['112 (0x70)', '0x70'],
            ['113 (0x71)', '0x71'],
            ['114 (0x72)', '0x72'],
          ],
        },
      ],
      previousStatement: null,
      nextStatement: null,
      colour: OUTPUT,
    },
    {
      type: 'asa_7seg_print',
      message0: 'Индикатор %1 показать %2',
      args0: [
        {
          type: 'field_dropdown',
          name: 'DISPLAY',
          options: [
            ['1', '1'],
            ['2', '2'],
          ],
        },
        { type: 'input_value', name: 'VALUE', check: 'Number' },
      ],
      previousStatement: null,
      nextStatement: null,
      colour: OUTPUT,
    },
    {
      type: 'asa_7seg_clear',
      message0: 'Очистить индикатор %1',
      args0: [
        {
          type: 'field_dropdown',
          name: 'DISPLAY',
          options: [
            ['1', '1'],
            ['2', '2'],
          ],
        },
      ],
      previousStatement: null,
      nextStatement: null,
      colour: OUTPUT,
    },
    {
      type: 'asa_neopixel_setup',
      message0: 'Лента NeoPixel %1',
      args0: [{ type: 'input_end_row' }],
      message1: 'вывод %1 светодиодов %2',
      args1: [
        { type: 'field_dropdown', name: 'PIN', options: DIGITAL_PINS },
        { type: 'input_value', name: 'COUNT', check: 'Number' },
      ],
      previousStatement: null,
      nextStatement: null,
      colour: OUTPUT,
    },
    {
      type: 'asa_neopixel_set',
      message0: 'Светодиод %1 %2 R %3 G %4 B %5',
      args0: [
        { type: 'input_value', name: 'INDEX', check: 'Number' },
        { type: 'input_end_row' },
        { type: 'input_value', name: 'R', check: 'Number' },
        { type: 'input_value', name: 'G', check: 'Number' },
        { type: 'input_value', name: 'B', check: 'Number' },
      ],
      previousStatement: null,
      nextStatement: null,
      colour: OUTPUT,
    },
    {
      type: 'asa_digital_read',
      message0: 'Цифровой вход %1',
      args0: [{ type: 'field_dropdown', name: 'PIN', options: DIGITAL_PINS }],
      output: 'Boolean',
      colour: INPUT,
    },
    {
      type: 'asa_analog_read',
      message0: 'Вход %1',
      args0: [{ type: 'field_dropdown', name: 'PIN', options: ANALOG_PINS }],
      output: 'Number',
      colour: INPUT,
    },
    {
      type: 'asa_ultrasonic',
      message0: 'см: Trig %1 Echo %2',
      args0: [
        { type: 'field_dropdown', name: 'TRIG', options: DIGITAL_PINS },
        { type: 'field_dropdown', name: 'ECHO', options: DIGITAL_PINS },
      ],
      output: 'Number',
      colour: INPUT,
    },
    {
      type: 'asa_pulse_in',
      message0: 'Импульс %1 %2',
      args0: [
        { type: 'field_dropdown', name: 'PIN', options: DIGITAL_PINS },
        { type: 'input_value', name: 'LEVEL' },
      ],
      output: 'Number',
      colour: INPUT,
    },
    {
      type: 'asa_millis',
      message0: 'время с запуска, мс',
      output: 'Number',
      colour: INPUT,
    },
    {
      type: 'asa_temperature',
      message0: 'температура TMP36 на %1, °C',
      args0: [{ type: 'field_dropdown', name: 'PIN', options: ANALOG_PINS }],
      output: 'Number',
      colour: INPUT,
    },
    {
      type: 'asa_servo_read',
      message0: 'Угол серво %1',
      args0: [{ type: 'field_dropdown', name: 'PIN', options: DIGITAL_PINS }],
      output: 'Number',
      colour: INPUT,
    },
    {
      type: 'asa_serial_available',
      message0: 'Байтов в Serial',
      output: 'Number',
      colour: INPUT,
    },
    {
      type: 'asa_serial_read',
      message0: 'Прочитать из Serial',
      output: 'Number',
      colour: INPUT,
    },
    {
      type: 'asa_ir_read',
      message0: 'ИК-датчик %1',
      args0: [{ type: 'field_dropdown', name: 'PIN', options: DIGITAL_PINS }],
      output: 'Boolean',
      colour: INPUT,
    },
    {
      type: 'asa_number',
      message0: '%1',
      args0: [{ type: 'field_number', name: 'VALUE', value: '0' }],
      output: 'Number',
      colour: DATA,
    },
    {
      type: 'asa_text',
      message0: '%1',
      args0: [{ type: 'field_input', name: 'VALUE', text: 'текст' }],
      output: 'String',
      colour: DATA,
    },
    ...['ADD', 'MINUS', 'MULTIPLY', 'DIVIDE', 'MODULO'].map((operation) => ({
      type: `asa_math_${operation.toLowerCase()}`,
      message0: `%1 ${
        operation === 'ADD'
          ? '+'
          : operation === 'MINUS'
            ? '−'
            : operation === 'MULTIPLY'
              ? '×'
              : operation === 'DIVIDE'
                ? '÷'
                : 'mod'
      } %2`,
      args0: [
        { type: 'input_value', name: 'A', check: 'Number' },
        { type: 'input_value', name: 'B', check: 'Number' },
      ],
      inputsInline: true,
      output: 'Number',
      colour: DATA,
    })),
    ...['LT', 'EQ', 'GT'].map((operation) => ({
      type: `asa_compare_${operation.toLowerCase()}`,
      message0: `%1 ${operation === 'LT' ? '<' : operation === 'EQ' ? '=' : '>'} %2`,
      args0: [
        { type: 'input_value', name: 'A' },
        { type: 'input_value', name: 'B' },
      ],
      inputsInline: true,
      output: 'Boolean',
      colour: DATA,
    })),
    {
      type: 'asa_logic_and',
      message0: '%1 и %2',
      args0: [
        { type: 'input_value', name: 'A', check: 'Boolean' },
        { type: 'input_value', name: 'B', check: 'Boolean' },
      ],
      inputsInline: true,
      output: 'Boolean',
      colour: DATA,
    },
    {
      type: 'asa_logic_or',
      message0: '%1 или %2',
      args0: [
        { type: 'input_value', name: 'A', check: 'Boolean' },
        { type: 'input_value', name: 'B', check: 'Boolean' },
      ],
      inputsInline: true,
      output: 'Boolean',
      colour: DATA,
    },
    {
      type: 'asa_logic_not',
      message0: 'не %1',
      args0: [{ type: 'input_value', name: 'VALUE', check: 'Boolean' }],
      output: 'Boolean',
      colour: DATA,
    },
    {
      type: 'asa_random',
      message0: 'случайное от %1 до %2',
      args0: [
        { type: 'input_value', name: 'MIN', check: 'Number' },
        { type: 'input_value', name: 'MAX', check: 'Number' },
      ],
      output: 'Number',
      colour: DATA,
    },
    {
      type: 'asa_map',
      message0: '%1 %2 из %3…%4 %5 в %6…%7',
      args0: [
        { type: 'input_value', name: 'VALUE', check: 'Number' },
        { type: 'input_end_row' },
        { type: 'input_value', name: 'FROM_LOW', check: 'Number' },
        { type: 'input_value', name: 'FROM_HIGH', check: 'Number' },
        { type: 'input_end_row' },
        { type: 'input_value', name: 'TO_LOW', check: 'Number' },
        { type: 'input_value', name: 'TO_HIGH', check: 'Number' },
      ],
      output: 'Number',
      colour: DATA,
    },
    {
      type: 'asa_constrain',
      message0: 'Ограничить %1 от %2 до %3',
      args0: [
        { type: 'input_value', name: 'VALUE', check: 'Number' },
        { type: 'input_value', name: 'MIN', check: 'Number' },
        { type: 'input_value', name: 'MAX', check: 'Number' },
      ],
      output: 'Number',
      colour: DATA,
    },
    {
      type: 'asa_abs',
      message0: 'abs %1',
      args0: [{ type: 'input_value', name: 'VALUE', check: 'Number' }],
      output: 'Number',
      colour: DATA,
    },
    {
      type: 'asa_level',
      message0: '%1',
      args0: [{ type: 'field_dropdown', name: 'LEVEL', options: LEVELS }],
      output: 'Boolean',
      colour: DATA,
    },
    {
      type: 'asa_var_get',
      message0: '%1',
      args0: [
        {
          type: 'field_variable',
          name: 'NAME',
          variableTypes: [ScratchBlocks.SCALAR_VARIABLE_TYPE],
          defaultType: ScratchBlocks.SCALAR_VARIABLE_TYPE,
        },
      ],
      output: null,
      colour: VARIABLES,
    },
    {
      type: 'asa_var_set',
      message0: '%1 ← %2',
      args0: [
        {
          type: 'field_variable',
          name: 'NAME',
          variableTypes: [ScratchBlocks.SCALAR_VARIABLE_TYPE],
          defaultType: ScratchBlocks.SCALAR_VARIABLE_TYPE,
        },
        { type: 'input_value', name: 'VALUE' },
      ],
      previousStatement: null,
      nextStatement: null,
      colour: VARIABLES,
    },
    {
      type: 'asa_var_change',
      message0: 'изменить %1 на %2',
      args0: [
        {
          type: 'field_variable',
          name: 'NAME',
          variableTypes: [ScratchBlocks.SCALAR_VARIABLE_TYPE],
          defaultType: ScratchBlocks.SCALAR_VARIABLE_TYPE,
        },
        { type: 'input_value', name: 'VALUE', check: 'Number' },
      ],
      previousStatement: null,
      nextStatement: null,
      colour: VARIABLES,
    },
    {
      type: 'asa_comment',
      message0: 'замечание %1',
      args0: [{ type: 'field_input', name: 'TEXT', text: 'описание' }],
      previousStatement: null,
      nextStatement: null,
      colour: COMMENT,
    },
  ];
  // Keep the category colour on each Arduino block. Scratch's colour extensions
  // resolve through the active Blockly theme; if a host restores the workspace
  // before that theme has settled, the renderer falls back to black. An explicit
  // colour is the stable Blockly contract and still uses the genuine Scratch
  // shapes, fields and renderer.
  const annotatedDefinitions = definitions.map((definition) => {
    const blockType = typeof definition['type'] === 'string' ? definition['type'] : '';
    // Untyped variable reporters also need an explicit rounded output shape.
    if ('output' in definition) {
      definition['outputShape'] =
        definition['output'] === 'Boolean'
          ? ScratchBlocks.OUTPUT_SHAPE_HEXAGONAL
          : ScratchBlocks.OUTPUT_SHAPE_ROUND;
      definition['inputsInline'] = true;
    } else if (definition['args0']) {
      definition['inputsInline'] = true;
    }
    for (const [key, argumentsList] of Object.entries(definition)) {
      if (!key.startsWith('args') || !Array.isArray(argumentsList)) continue;
      definition[key] = argumentsList.map((entry: Record<string, unknown>) =>
        typeof entry['name'] === 'string' && ARDUINO_PIN_INPUTS[blockType]?.[entry['name']]
          ? { type: 'input_value', name: entry['name'], check: 'Number' }
          : entry,
      );
    }
    definition['tooltip'] = arduinoBlockTooltip(blockType);
    if (['asa_pin', 'asa_pwm_pin', 'asa_analog_pin', 'asa_level'].includes(blockType)) {
      // Scratch dropdown shadows switch to a named *_selected theme style.
      // A raw hex colour would become an invalid "#40bf4a_selected" style.
      delete definition['colour'];
      definition['style'] = 'operators';
    }
    const support = arduinoBlockSupport(blockType);
    if (support.status === 'supported') return definition;
    return {
      ...definition,
      ...(support.status === 'unsupported' ? { colour: UNSUPPORTED_BLOCK } : {}),
    };
  });
  ScratchBlocks.defineBlocksWithJsonArray(annotatedDefinitions);
}
