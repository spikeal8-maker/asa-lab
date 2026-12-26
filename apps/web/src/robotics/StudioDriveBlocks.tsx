import {
  availableCommands,
  blockTemplate,
  choices,
  isAssignment,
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
    readonly hasSerial: boolean;
    readonly onHistory: (canUndo: boolean, canRedo: boolean) => void;
    readonly onChange: (value: StudioBlockWorkspace) => void;
  }
>(function StudioDriveBlocks(
  {
    value,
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
  const available = availableCommands({
    arm,
    ev3,
    tt,
    ping,
    lineCount,
    rear,
    distanceSensor,
    colorSensor,
    hasSerial,
    axes,
  });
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
    if (!available.some(([type]) => type === command))
      setCommand(arm ? 'lesson_joint_set' : 'lesson_go');
  }, [command, available, arm]);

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
