import { ValuePad } from './StudioCommandBuilder';
import { connectedPorts, sampleInstrument, type LiveInstruments } from './studio-simple';
import {
  simplePalette,
  numberRule,
  type NumberRule,
  keyLabel,
  blockHints,
  liftHint,
  blockTemplate,
  choices,
  isValue,
  slotLabels,
  type Command,
  type Category,
} from './studio-actions';
import { STUDIO_RANGE_PORTS } from '@asa-lab/robotics/world-document';
import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import * as Scratch from 'scratch-blocks';
import {
  studioSteps,
  lessonKeys,
  parseStudioBlockWorkspace,
  type StudioBlockWorkspace,
} from '@asa-lab/robotics/document';
import scratchZoomInUrl from '../../node_modules/scratch-blocks/media/zoom-in.svg?url';
import { ARDUINO_SCRATCH_THEME } from '../electronics/arduino-block-appearance';
import { registerArduinoBlockDefinitions } from '../electronics/arduino-block-definitions';
import { migrateLegacyArduinoWorkspaceState } from '../electronics/arduino-block-schema';
import { StudioIcon } from './StudioIcon';
import './studio-drive-blocks.css';

const symbols = {
  Движение: 'rotate',
  Датчики: 'gauge',
  Комментарии: 'pencil',
  Переменные: 'terminal',
  Операторы: 'code',
  Управление: 'flag',
} as const;
const categories: Category[] = [
  'Движение',
  'Датчики',
  'Управление',
  'Операторы',
  'Переменные',
  'Комментарии',
];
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
  ['1 левый', 'LEFT'],
  ['2 правый', 'RIGHT'],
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
    tooltip: 'Задавайте и изменяйте переменные в начале программы, вне циклов и условий.',
  });
  const names = [['a', 'a']];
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
    ...Object.entries(studioSteps).map(([name, spec]) =>
      motion(
        name,
        spec.label + (spec.initial === null ? '' : ' %1 ' + spec.unit.replace('%', '%%')),
        spec.initial === null ? [] : [numberSlot('VALUE')],
      ),
    ),
    reporter('mark', 'над разметкой?'),
    reporter('ev3_color', 'цвет EV3'),
    reporter('color', 'цвет · %1', [
      dropdown('CHANNEL', [
        ['красный', 'R'],
        ['зелёный', 'G'],
        ['синий', 'B'],
      ]),
    ]),
    reporter('distance', 'дальномер · см'),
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
          ['да', 'TRUE'],
          ['нет', 'FALSE'],
        ]),
      ],
      'operators',
    ),
    {
      ...motion('lesson_write', 'на монитор %1 %2', [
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
    {
      ...motion('lesson_random_seed', 'начало случайной серии %1', [numberSlot('VALUE')]),
      style: 'operators',
    },
    reporter('byte', 'байт %1', [numberSlot('VALUE')], 'operators'),
    reporter('bool', 'истина? %1', [numberSlot('VALUE')], 'operators'),
    reporter('int', 'целая часть %1', [numberSlot('VALUE')], 'operators'),
    ...[
      ['break', 'выйти из цикла'],
      ['continue', 'следующий шаг цикла'],
      ['return', 'завершить команду'],
    ].map(([key, label]) => ({ ...motion('lesson_' + key, label!, []), style: 'control' })),
    reporter('millis', 'время, мс'),
    motion('lesson_servo', 'толкатель · угол %1 °', [numberSlot('ANGLE')]),
    motion('lesson_lift', 'подъёмник до %1', [numberSlot('ANGLE')]),
    reporter('lift_angle', 'положение подъёмника'),
    reporter('lift_load', 'масса груза, г'),
    reporter('lift_blocked', 'перегрузка подъёмника?'),
    reporter('motor_angle', 'угол %1 · °', [dropdown('MOTOR', motorSides)]),
    reporter('motor_power', 'мощность %1 · Вт', [dropdown('MOTOR', motorSides)]),
    reporter('motor_slip', 'буксует %1?', [dropdown('MOTOR', motorSides)]),
    reporter('motor_torque', 'момент %1 · мН·м', [dropdown('MOTOR', motorSides)]),
    reporter('motor_rpm', 'скорость %1 · об/мин', [dropdown('MOTOR', motorSides)]),
    reporter('motor_turns', 'обороты · %1 мотор', [dropdown('MOTOR', motorSides)]),
    reporter('key_pressed', 'клавиша %1 нажата?', [
      dropdown(
        'KEY',
        lessonKeys.map((code) => [keyLabel(code), code]),
      ),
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
    {
      ...motion('lesson_serial_print', 'на монитор · число %1', [numberSlot('TEXT')]),
      style: 'sensing',
    },
    motion('lesson_wheel', 'мотор %1 · на %2 °', [
      dropdown('MOTOR', motorSides),
      numberSlot('ANGLE'),
    ]),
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
    motion('robot_motors', 'оба мотора %1 · %2 %', [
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
    motion('robot_turn', 'разворот %1 · %2 %', [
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
      tooltip: 'Используйте переменную после того, как задали её в начале программы.',
    },
    assignment('studio_set', 'задать %1 равной %2'),
    assignment('studio_change', 'изменить %1 на %2'),
  ]);
}
/** Navigation by keyboard or touch never replaces a connected expression. */
function destinations(board: Scratch.WorkspaceSvg, type: Command) {
  const numeric = isValue(type);

  const targets: { id: string; label: string; connection: Scratch.Connection }[] = [];
  let number = 0;
  for (const block of board.getAllBlocks(true)) {
    if (block.isShadow()) continue;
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
        label: hat
          ? label
          : label +
            ' · ' +
            (input.name === 'DO' && block.type.startsWith('lesson_if')
              ? 'тогда'
              : input.name === 'ELSE'
                ? 'иначе'
                : (slotLabels[input.name] ?? input.name)),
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
  if (block.type === 'lesson_lift' || block.type === 'lesson_lift_angle') {
    // Change the visible label only. Module settings are shared by all
    // workspaces, including a preview of a different robot.
    const field = block.inputList[0]?.fieldRow[0];
    const label =
      block.type === 'lesson_lift'
        ? ev3
          ? 'вилка, °'
          : 'захват, мм'
        : ev3
          ? 'угол вилки, °'
          : 'ход захвата, мм';
    if (field && !field.name && field.getText() !== label) field.setValue(label);
    return;
  }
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
    readonly instruments?: LiveInstruments | undefined;
    readonly value: StudioBlockWorkspace;
    readonly stepId?: string | undefined;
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
    readonly lift?: boolean;
    readonly hasSerial: boolean;
    readonly onHistory: (canUndo: boolean, canRedo: boolean) => void;
    readonly onChange: (value: StudioBlockWorkspace) => void;
  }
>(function StudioDriveBlocks(
  {
    value,
    instruments,
    stepId,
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
    lift = false,
    hasSerial,
    onHistory,
  },
  ref,
) {
  const host = useRef<HTMLDivElement>(null);
  // Dropdown choices belong to this editor, not the global block registry.
  const ports = instruments ? connectedPorts(instruments) : [1];
  const portKey = ports.join(',');
  const vars = new Set<string>();
  function collect(b?: StudioBlockWorkspace['blocks']['blocks'][number]) {
    if (!b) return;
    if (/^lesson_var_|^lesson_(for|stride)$/.test(b.type) && typeof b.fields?.NAME === 'string')
      vars.add(b.fields.NAME);
    for (const input of Object.values(b.inputs ?? {})) collect(input.block);
    collect(b.next?.block);
  }
  value.blocks.blocks.forEach(collect);
  const names = [...vars],
    nameKey = names.join(',');
  const [preferredName, preferName] = useState('');
  const defaultName = names.includes(preferredName) ? preferredName : (names[0] ?? 'a');
  const hw = { axes, lineCount, ev3, lift, rear, ports, names };
  const hardware = useRef(hw);
  hardware.current = hw;
  function configureBlock(block: Scratch.Block) {
    const hw = hardware.current;
    adaptHardware(block, hw.axes, hw.lineCount, hw.ev3, hw.rear);
    const type = block.type;
    const label = choices.find(([id]) => id === type);
    const disconnected = type.startsWith('lesson_lift') && !hw.ev3 && !hw.lift;
    const hint =
      (disconnected
        ? 'Выберите EV3 или установите захват на TT или N20.'
        : type === 'lesson_lift'
          ? liftHint(hw.ev3)
          : blockHints[type as Command]) ??
      (label
        ? label[1] +
          (isValue(label[0])
            ? ' · перетащите на значение в программе.'
            : ' · нажмите или перетащите в программу.')
        : undefined);
    if (hint) block.setTooltip(hint);
    if (block instanceof Scratch.BlockSvg) {
      const root = block.getSvgRoot();
      root.setAttribute('data-studio-type', type);
      if (hint) root.setAttribute('aria-description', hint);
    }
    const key = type.startsWith('lesson_var_')
      ? 'NAME'
      : type === 'lesson_range'
        ? 'PORT'
        : undefined;
    if (!key) return;
    const field = block.getField(key);
    if (!(field instanceof Scratch.FieldDropdown)) return;
    const current = String(field.getValue());
    const options: [string, string][] =
      key === 'NAME'
        ? hw.names.map((n) => [n, n])
        : STUDIO_RANGE_PORTS.filter((p) => hw.ports.includes(p.port)).map((p) => [
            'Д' + p.port + ' · ' + p.label,
            String(p.port),
          ]);
    if (!options.some(([, v]) => v === current))
      options.push([key === 'PORT' ? 'Д' + current + ' · отключён' : current, current]);
    Scratch.Events.disable();
    try {
      field.setOptions(options);
      field.setValue(current);
    } finally {
      Scratch.Events.enable();
    }
  }
  const workspace = useRef<Scratch.WorkspaceSvg | null>(null);
  const latest = useRef({ value, onChange, onHistory });
  latest.current = { value, onChange, onHistory };
  const accepted = useRef(value);
  const nativeStamp = useRef('');
  const loopAnchor = useRef(initialLoop);
  const [target, setTarget] = useState('robot_start');
  const [picked, setPicked] = useState('');
  const [showTargets, setShowTargets] = useState(false);
  const [picking, setPicking] = useState<Command>();
  const [newName, setNewName] = useState<string>();
  const [pad, setPad] = useState<{
    id: string;
    key: string;
    text: boolean;
    value: string;
    rule?: NumberRule | undefined;
  }>();
  const [tip, showTip] = useState<{ text: string; x: number; y: number }>();
  const timer = useRef<number>(undefined);
  useLayoutEffect(() => () => window.clearTimeout(timer.current), []);
  function report(block: Scratch.BlockSvg, hint?: string) {
    const text =
      hint ??
      (instruments &&
        sampleInstrument(
          instruments,
          block.type,
          (key) => String(block.getFieldValue(key) ?? ''),
          rear,
        ));
    if (!text) return false;
    const box = block.getSvgRoot().getBoundingClientRect();
    window.clearTimeout(timer.current);
    showTip({
      text,
      x: Math.max(122, Math.min(window.innerWidth - 122, box.left + box.width / 2)),
      y: Math.max(92, box.top - 7),
    });
    timer.current = window.setTimeout(() => showTip(undefined), hint ? 3500 : 2400);
    return true;
  }
  const [localOpen, setLocalOpen] = useState(() => window.innerWidth > 900);
  const changeOpen = (open: boolean) => {
    setLocalOpen(open);
    onPalette?.(open);
  };
  const [selected, setSelected] = useState<Category>('Движение');
  const palette = (paletteOpen ?? localOpen) ? selected : null;
  const [notice, setNotice] = useState('');
  const groups = simplePalette(
    {
      ports,
      arm,
      ev3,
      lift,
      tt,
      ping,
      lineCount,
      rear,
      distanceSensor,
      colorSensor,
      hasSerial,
      axes,
    },
    selected,
  );
  const available = groups.flat();
  const board = workspace.current;
  const options = board && picking ? destinations(board, picking) : [];
  const places = board && !readOnly ? destinations(board, 'robot_motors') : [];
  const active = places.find((item) => item.id === target);
  const selectedBlock = board?.getBlockById(picked);
  const editable = selectedBlock
    ? [
        selectedBlock,
        ...selectedBlock.getChildren(false).filter((child) => child.isShadow()),
      ].filter((b) => ['asa_number', 'asa_text', 'asa_comment'].includes(b.type))
    : [];
  const nameInput = useRef<HTMLInputElement>(null);
  function nameError(text: string) {
    if (names.includes(text)) return 'Такое имя уже есть.';
    if (!/^[a-zA-Z][a-zA-Z_0-9]{0,31}$/.test(text))
      return 'Используйте латинские буквы и цифры. Начните с буквы.';
    if (
      /^(?:and|or|not|None|in|pass|class|global|import|from|range|elif|lambda|switch|case|default|const|char|unsigned|long|short|auto|do|repeat|new|delete|HIGH|LOW|A[0-5])$/.test(
        text,
      )
    )
      return 'Выберите другое имя.';
    try {
      const graph = structuredClone(value);
      graph.blocks.blocks.push({ type: 'lesson_var_get', fields: { NAME: text } });
      parseStudioBlockWorkspace(graph);
    } catch {
      return 'Выберите другое имя.';
    }
    return '';
  }
  function showNames() {
    let n = 1;
    while (vars.has('v' + n)) n++;
    setNewName('v' + n);
    requestAnimationFrame(() => nameInput.current?.select());
  }
  const padRef = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    if (pad) padRef.current?.showModal();
  }, [pad]);
  function edit(b: Scratch.Block) {
    const key = b.type === 'asa_comment' ? 'TEXT' : 'VALUE';
    const owner = b.getParent();
    const rule =
      b.type === 'asa_number' && owner
        ? numberRule(
            owner.type,
            String(owner.getFieldValue(owner.type === 'asa_wait' ? 'UNIT' : 'JOINT')),
          )
        : undefined;
    setPad({
      id: b.id,
      key,
      rule,
      text: b.type !== 'asa_number',
      value: String(b.getFieldValue(key)),
    });
  }
  function template(type: Command, name?: string) {
    const base = blockTemplate(type, ping);
    if (type.startsWith('lesson_var_')) base.fields = { NAME: name ?? defaultName };
    if (type === 'lesson_range') base.fields = { PORT: String(ports[0] ?? 1) };
    if (!lineCount && rear && (type === 'lesson_line' || type === 'lesson_reflectance'))
      base.fields = { INDEX: '3' };
    return base;
  }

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
    setPicked('');
    setPicking(undefined);
    setShowTargets(false);
    setTarget('robot_start');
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

  const choose = useRef<(type: Command, block?: Scratch.BlockSvg) => void>(undefined);
  choose.current = (type, block) => {
    const sampled = block && isValue(type) && report(block);
    if (readOnly) return;
    const board = workspace.current;
    if (!board) return;
    if (isValue(type)) {
      setPicking(type);
      if (block && !sampled && !destinations(board, type).length)
        report(block, 'Нажмите «На монитор», чтобы вывести результат.');
    } else {
      setPicking(undefined);
      if (type === 'lesson_break' || type === 'lesson_continue') {
        const inLoop = (place: typeof active) => {
          let parent: Scratch.Block | null = place?.connection.getSourceBlock() ?? null;
          while (parent) {
            if (
              [
                'asa_repeat',
                'lesson_forever',
                'lesson_while',
                'lesson_for',
                'lesson_stride',
                'lesson_do_while',
              ].includes(parent.type)
            )
              return true;
            parent = parent.getSurroundParent();
          }
          return false;
        };
        if (!inLoop(active)) {
          const hasLoop = places.some(inLoop);
          if (block)
            report(
              block,
              hasLoop ? 'Сначала выберите цикл внизу.' : 'Сначала добавьте «Повторить» или «Пока».',
            );
          setShowTargets(hasLoop);
          return;
        }
      }
      append(type);
    }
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
      if (found && original) choose.current?.(found[0], original);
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
      if (event instanceof Scratch.Events.Click && event.targetType === 'block' && event.blockId) {
        const b = board.getBlockById(event.blockId);
        if (b?.getInput('DO')) {
          setTarget(b.type.startsWith('robot_') ? b.type : b.id + ':DO');
          setShowTargets(!b.type.startsWith('robot_'));
        }
        if (b) setPicked(b.id);
      }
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

  useLayoutEffect(() => {
    const board = workspace.current;
    const node = readOnly && stepId ? board?.getBlockById(stepId)?.getSvgRoot() : undefined;
    node?.classList.add('studio-active-step');
    return () => {
      node?.classList.remove('studio-active-step');
    };
  }, [stepId, readOnly, value]);

  // Keep the native board and its undo/redo stacks across runs. Only replacing
  // the graph in restore() invalidates the block IDs referenced by history.
  useLayoutEffect(() => {
    const board = workspace.current;
    if (!board) return;
    if (readOnly) {
      board.cancelCurrentGesture();
      board.hideChaff();
      setPad(undefined);
      setPicking(undefined);
      setNewName(undefined);
    }
    board.setIsReadOnly(readOnly);
    reportHistory(board);
  }, [readOnly]);
  useLayoutEffect(() => {
    workspace.current?.getAllBlocks(false).forEach(configureBlock);
  }, [axes, lineCount, ev3, lift, rear, portKey, nameKey]);
  useLayoutEffect(() => {
    // Drop a pending sensor insertion when switching to different hardware.
    setPicking(undefined);
    showTip(undefined);
  }, [arm, ev3, lift, tt, lineCount, rear, portKey]);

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
    const flyout = workspace.current?.getFlyout();
    if (!flyout) return;
    if (!palette) {
      flyout.setVisible(false);
      return;
    }
    if (palette === 'Переменные' && !names.length) {
      flyout.setVisible(false);
      return;
    }
    flyout.show(
      groups.flatMap((group) =>
        group.map((type, index) => ({
          kind: 'block',
          ...template(type),
          gap: index === group.length - 1 ? 28 : 10,
        })),
      ),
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
    lift,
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
    portKey,
    nameKey,
    defaultName,
  ]);

  function append(type: Command, slot?: string, name?: string, valueType?: Command) {
    const board = workspace.current;
    if (!board || readOnly) return;
    const output = isValue(type);
    const destinationsNow = destinations(board, type);
    const input =
      destinationsNow.find(({ id }) => id === (slot ?? target)) ??
      (output ? undefined : destinationsNow.find(({ id }) => id === 'robot_start'));
    let connection: Scratch.Connection | null | undefined = input?.connection;
    if (!output)
      while (connection?.targetBlock()) connection = connection.targetBlock()!.nextConnection;
    if (!connection) return;
    const previous = Scratch.Events.getGroup();
    Scratch.Events.setGroup(previous || true);
    try {
      // append() runs Scratch's neighbour displacement before the connection
      // is made. Stage the new block clear of every existing stack.
      const state = template(type, name);
      if (valueType)
        state.inputs = { TEXT: { ...state.inputs?.['TEXT'], block: template(valueType) } };
      const block = Scratch.serialization.blocks.append(
        { ...state, x: board.getBlocksBoundingBox().right + 64, y: 0 },
        board,
        { recordUndo: true },
      );
      connection.connect(output ? block.outputConnection! : block.previousConnection!);
      setPicked(valueType ? (block.getInputTargetBlock('TEXT')?.id ?? block.id) : block.id);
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
    if (window.innerWidth <= 600) changeOpen(false);
    setPicking(undefined);
    setShowTargets(false);
  }
  function togglePalette(category: Category) {
    const flyout = workspace.current?.getFlyout();
    if (!flyout || readOnly) return;
    setPicking(undefined);
    setNewName(undefined);
    showTip(undefined);
    setSelected(category);
    changeOpen(palette !== category || window.innerWidth > 900);
  }

  return (
    <section
      className="robotics-studio-blocks"
      aria-label="Блоки робота"
      onDoubleClickCapture={(e) => {
        const item = (e.target as Element).closest<SVGGElement>('[data-studio-type]');
        if (!item || !board) return;
        const id = item.getAttribute('data-id') ?? '';
        const block = board.getBlockById(id) ?? board.getFlyout()?.getWorkspace().getBlockById(id);
        if (block) report(block);
      }}
      onKeyDownCapture={(event) => {
        if (event.key === 'Escape') {
          if (!picking && !showTargets && newName === undefined && !pad) changeOpen(false);
          setShowTargets(false);
          setPicking(undefined);
          setNewName(undefined);
          setPad(undefined);
          showTip(undefined);
        }
        if ((event.key === 'Enter' || event.key === ' ') && event.target instanceof Element) {
          const type = event.target.getAttribute('data-studio-command');
          const match = available.find((id) => id === type);
          if (!match) return;
          event.preventDefault();
          event.stopPropagation();
          choose.current?.(
            match,
            workspace.current
              ?.getFlyout()
              ?.getWorkspace()
              .getBlockById(event.target.getAttribute('data-id') ?? '') ?? undefined,
          );
        }
      }}
    >
      <div className="studio-block-categories" role="group" aria-label="Категории блоков">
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
      {!readOnly && palette === 'Переменные' && (
        <div className="studio-variable-tools">
          {newName === undefined ? (
            <button type="button" onClick={showNames} aria-label="Создать переменную">
              ＋ Создать переменную
            </button>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!nameError(newName)) {
                  preferName(newName);
                  append('lesson_var_set', 'robot_start', newName);
                  setNewName(undefined);
                }
              }}
            >
              <input
                ref={nameInput}
                value={newName}
                aria-label="Имя переменной"
                maxLength={32}
                placeholder="Имя"
                onChange={(e) => setNewName(e.target.value)}
              />
              <button type="submit" disabled={!!nameError(newName)}>
                Создать
              </button>
              <button type="button" onClick={() => setNewName(undefined)}>
                Отмена
              </button>
              {nameError(newName) && <small role="alert">{nameError(newName)}</small>}
            </form>
          )}
        </div>
      )}
      <div ref={host} className="robotics-studio-workspace" />
      {!readOnly && (
        <div className="studio-place" role="group" aria-label="Куда добавить команду">
          {picking ? (
            <>
              <button
                type="button"
                onClick={() =>
                  append(
                    picking === 'asa_text' ? 'lesson_write' : 'lesson_serial_print',
                    undefined,
                    undefined,
                    picking,
                  )
                }
              >
                На монитор
              </button>
              {options.length > 0 && <span>Вместо числа</span>}
              {options.map((o) => (
                <button type="button" key={o.id} onClick={() => append(picking, o.id)}>
                  {o.label}
                </button>
              ))}
              <button
                type="button"
                aria-label="Отменить вставку"
                onClick={() => setPicking(undefined)}
              >
                ×
              </button>
            </>
          ) : showTargets ? (
            <>
              {places.map((o) => (
                <button
                  type="button"
                  key={o.id}
                  aria-pressed={o === active}
                  onClick={() => {
                    setTarget(o.id);
                    setShowTargets(false);
                  }}
                >
                  {o.label}
                </button>
              ))}
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => setShowTargets(true)}
                title="Выберите, куда добавлять команды при нажатии"
              >
                {active?.label ?? 'При запуске'} ▾
              </button>
              {editable.map((b) => (
                <button
                  type="button"
                  key={b.id}
                  title="Изменить значение без клавиатуры"
                  onClick={() => edit(b)}
                >
                  ✎ {b.toString(22)}
                </button>
              ))}
            </>
          )}
        </div>
      )}
      {tip && (
        <output role="status" className="studio-value-tip" style={{ left: tip.x, top: tip.y }}>
          {tip.text}
        </output>
      )}
      {pad && (
        <dialog
          ref={padRef}
          aria-label="Значение блока"
          className="studio-actions"
          onCancel={() => setPad(undefined)}
        >
          <ValuePad
            pad={pad}
            onCancel={() => setPad(undefined)}
            onSet={(v) => {
              board?.getBlockById(pad.id)?.setFieldValue(v, pad.key);
              setPad(undefined);
              flush();
            }}
          />
        </dialog>
      )}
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
