import { createStudioBlockWorkspace, type StudioBlockWorkspace } from './studio-blocks.js';

// TT preset from Studio 7dfb84163d2822e83e573729babe1a11630e0802:
// programExampleWorkspaceV21(id, {robot: robotPresetConfig('user'), control: 'simple'}).
// Times in the campus examples belong to the TT assembly supplied with these lessons.
type ExampleCommand =
  | readonly ['comment' | 'print', string]
  | readonly ['wait', number]
  | readonly ['stop']
  | readonly ['both', 'FORWARD' | 'BACKWARD', number]
  | readonly ['turn', 'LEFT' | 'RIGHT', number]
  | readonly ['wheels', number, number]
  | readonly ['repeat', number, readonly ExampleCommand[]];

export interface StudioDriveExample {
  readonly id: string;
  readonly title: string;
  readonly category: string;
  readonly goal: string;
  readonly difficulty: string;
  readonly preparation: string;
  readonly algorithm: string;
  readonly result: string;
  readonly stopping: string;
  readonly commands: readonly ExampleCommand[];
}

export const STUDIO_DRIVE_EXAMPLES: readonly StudioDriveExample[] = [
  {
    id: 'square',
    title: 'Квадрат · четыре стороны',
    category: 'Базовые примеры',
    goal: 'Построить квадрат из движения и поворотов по времени.',
    difficulty: '3 из 5 · Циклы',
    preparation:
      'В центре пустого поля, носом к верхнему краю; оставьте не менее 1,5 м свободного места впереди и справа. Для этого опыта новое поле 2,4 × 1,2 м нужно заранее увеличить. Время поворота зависит от сборки.',
    algorithm:
      'Четыре раза ехать 2 секунды и поворачивать вправо 0,52 секунды. Время нужно подбирать для своей сборки.',
    result:
      'Получается приблизительный квадрат; точность зависит от скорости, колёс и разброса моторов.',
    stopping:
      'В простом режиме после четвёртого поворота оба мотора получают ноль. В Arduino после четырёх сторон есть секундная остановка, затем квадрат повторяется до ручного «Стоп». Финиш не останавливает моторы самостоятельно.',
    commands: [
      ['comment', 'Четыре стороны. Подберите время поворота и движения для своей сборки.'],
      [
        'repeat',
        4,
        [
          ['both', 'FORWARD', 30],
          ['wait', 2],
          ['turn', 'RIGHT', 30],
          ['wait', 0.52],
        ],
      ],
      ['stop'],
    ],
  },
  {
    id: 'drive-ramp',
    title: 'Плавный разгон и остановка',
    category: 'Базовые примеры',
    goal: 'Сравнить движение на четырёх ступенях мощности.',
    difficulty: '1 из 5 · Последовательность',
    preparation:
      'На пустом поле у короткого края, носом вдоль длинной стороны; оставьте 1,5 м свободного прямого пути. Здесь разгон моторов, рельеф не нужен.',
    algorithm:
      'Последовательно подать 15%, 25%, 35% и 45% на 0,6 секунды каждую, затем обнулить команды. В Arduino используются PWM D5/D6 и выводы направления фиксированной схемы.',
    result: 'Робот ускоряется четырьмя ступенями и затем прекращает тягу.',
    stopping:
      'После четвёртой выдержки обоим моторам задаётся ноль; ступени не повторяются. Финиш не останавливает моторы самостоятельно.',
    commands: [
      ['comment', 'Четыре ступени скорости, затем нулевая команда обоим моторам.'],
      ['both', 'FORWARD', 15],
      ['wait', 0.6],
      ['both', 'FORWARD', 25],
      ['wait', 0.6],
      ['both', 'FORWARD', 35],
      ['wait', 0.6],
      ['both', 'FORWARD', 45],
      ['wait', 0.6],
      ['stop'],
    ],
  },
  {
    id: 'v24-forward-time',
    title: 'Вперёд · команды по порядку',
    category: 'По времени',
    goal: 'Проехать около 50 см вперёд и остановиться.',
    difficulty: '1 из 5 · Последовательность',
    preparation:
      'Старт A1. Подготовьте расстановку этого задания на совместимом поле и поставьте робота на его стартовую метку. Для штатного результата нужен разброс моторов 0%; положение датчиков должно соответствовать заданию.',
    algorithm:
      'Подать одинаковую мощность на колёса, выдержать рассчитанное для штатной сборки время пути 50 см, обнулить команды.',
    result: 'Робот проезжает примерно 50 см вперёд от A1; точность зависит от сборки и питания.',
    stopping:
      'После выдержки времени оба мотора получают ноль. Финиш не останавливает моторы самостоятельно.',
    commands: [
      ['comment', 'A1. Проехать около 50 см вперёд и остановиться.'],
      ['both', 'FORWARD', 35],
      ['wait', 2.7914826680777445],
      ['stop'],
      ['wait', 0.3],
      ['stop'],
      ['print', 'Программа завершена: v24-forward-time'],
    ],
  },
  {
    id: 'v24-reverse-time',
    title: 'Назад · команды по порядку',
    category: 'По времени',
    goal: 'Проехать около 40 см назад и остановиться.',
    difficulty: '1 из 5 · Последовательность',
    preparation:
      'Старт A1. Подготовьте расстановку этого задания на совместимом поле и поставьте робота на его стартовую метку. Для штатного результата нужен разброс моторов 0%; положение датчиков должно соответствовать заданию.',
    algorithm:
      'Задать задний ход, выдержать рассчитанное для штатной сборки время пути 40 см, остановить моторы.',
    result: 'Робот отъезжает примерно на 40 см назад от A1.',
    stopping:
      'По окончании выдержки оба мотора получают ноль. Финиш не останавливает моторы самостоятельно.',
    commands: [
      ['comment', 'A1. Проехать около 40 см назад и остановиться.'],
      ['both', 'BACKWARD', 35],
      ['wait', 2.2411861344621955],
      ['stop'],
      ['wait', 0.3],
      ['stop'],
      ['print', 'Программа завершена: v24-reverse-time'],
    ],
  },
  {
    id: 'v24-pivot-time',
    title: 'Поворот налево · по времени',
    category: 'Повороты',
    goal: 'Повернуться примерно на 90° налево, затем проехать 30 см.',
    difficulty: '1 из 5 · Последовательность',
    preparation:
      'Старт A2. Подготовьте расстановку этого задания на совместимом поле и поставьте робота на его стартовую метку. Для штатного результата нужен разброс моторов 0%; положение датчиков должно соответствовать заданию.',
    algorithm:
      'Вращать колёса в противоположные стороны заданное время, остановиться, затем проехать 30 см вперёд по времени.',
    result: 'При штатной сборке робот поворачивается налево примерно на 90° и смещается на 30 см.',
    stopping:
      'После прямого участка времени команды обоим моторам обнуляются. Финиш не останавливает моторы самостоятельно.',
    commands: [
      ['comment', 'A2. Повернуться примерно на 90° налево, затем проехать 30 см.'],
      ['wheels', -35, 35],
      ['wait', 0.5811167623056942],
      ['stop'],
      ['wait', 0.3],
      ['both', 'FORWARD', 35],
      ['wait', 1.6908896008466467],
      ['stop'],
      ['wait', 0.3],
      ['stop'],
      ['print', 'Программа завершена: v24-pivot-time'],
    ],
  },
  {
    id: 'v24-square-sequence',
    title: 'Квадрат · без цикла',
    category: 'Маршруты',
    goal: 'Четыре отдельно записанные стороны по 80 см и повороты по времени.',
    difficulty: '1 из 5 · Последовательность',
    preparation:
      'Старт A2. Подготовьте расстановку этого задания на совместимом поле и поставьте робота на его стартовую метку. Для штатного результата нужен разброс моторов 0%; положение датчиков должно соответствовать заданию.',
    algorithm:
      'Выполнить четыре отдельно записанные стороны по 80 см и правые повороты; каждый этап ограничен временем и заканчивается остановкой.',
    result:
      'При штатной сборке робот проходит четыре угла и возвращается близко к началу квадрата.',
    stopping:
      'После четвёртой стороны и поворота обе мощности становятся нулевыми. Финиш не останавливает моторы самостоятельно.',
    commands: [
      ['comment', 'A2. Четыре отдельно записанные стороны по 80 см и повороты по времени.'],
      ['both', 'FORWARD', 35],
      ['wait', 4.442372268924391],
      ['stop'],
      ['wait', 0.3],
      ['wheels', 35, -35],
      ['wait', 0.5811167623056942],
      ['stop'],
      ['wait', 0.3],
      ['both', 'FORWARD', 35],
      ['wait', 4.442372268924391],
      ['stop'],
      ['wait', 0.3],
      ['wheels', 35, -35],
      ['wait', 0.5811167623056942],
      ['stop'],
      ['wait', 0.3],
      ['both', 'FORWARD', 35],
      ['wait', 4.442372268924391],
      ['stop'],
      ['wait', 0.3],
      ['wheels', 35, -35],
      ['wait', 0.5811167623056942],
      ['stop'],
      ['wait', 0.3],
      ['both', 'FORWARD', 35],
      ['wait', 4.442372268924391],
      ['stop'],
      ['wait', 0.3],
      ['wheels', 35, -35],
      ['wait', 0.5811167623056942],
      ['stop'],
      ['wait', 0.3],
      ['stop'],
      ['print', 'Программа завершена: v24-square-sequence'],
    ],
  },
];

type Block = StudioBlockWorkspace['blocks']['blocks'][number];
function literal(value: number | string) {
  return {
    shadow: {
      type: typeof value === 'number' ? 'asa_number' : 'asa_text',
      fields: { VALUE: value },
    },
  };
}

export function studioExampleWorkspace(example: StudioDriveExample): StudioBlockWorkspace {
  const graph = createStudioBlockWorkspace();
  let sequence = 0;
  function chain(commands: readonly ExampleCommand[]): Block | undefined {
    let first: Block | undefined;
    let previous: Block | undefined;
    for (const command of commands) {
      const block = instruction(command);
      if (previous) previous.next = { block };
      else first = block;
      previous = block;
    }
    return first;
  }
  function instruction(command: ExampleCommand): Block {
    const id = example.id + '-' + ++sequence;
    switch (command[0]) {
      case 'comment':
        return { id, type: 'asa_comment', fields: { TEXT: command[1] } };
      case 'print':
        return {
          id,
          type: 'asa_serial_print',
          fields: { ENDING: 'LINE' },
          inputs: { TEXT: literal(command[1]) },
        };
      case 'wait':
        return {
          id,
          type: 'asa_wait',
          fields: { UNIT: 'SECONDS' },
          inputs: { TIME: literal(command[1]) },
        };
      case 'stop':
        return { id, type: 'robot_motor_stop', fields: { MOTOR: 'ALL' } };
      case 'both':
        return {
          id,
          type: 'robot_motors',
          fields: { DIRECTION: command[1] },
          inputs: { SPEED: literal(command[2]) },
        };
      case 'turn':
        return {
          id,
          type: 'robot_turn',
          fields: { DIRECTION: command[1] },
          inputs: { SPEED: literal(command[2]) },
        };
      case 'wheels':
        return {
          id,
          type: 'robot_wheels',
          inputs: { LEFT: literal(command[1]), RIGHT: literal(command[2]) },
        };
      case 'repeat': {
        const body = chain(command[2]);
        return {
          id,
          type: 'asa_repeat',
          inputs: { COUNT: literal(command[1]), ...(body ? { DO: { block: body } } : {}) },
        };
      }
    }
  }
  const start = chain(example.commands);
  if (start) {
    graph.blocks.blocks[0]!.inputs = { DO: { block: start } };
    // Presets include wide motor commands and introductory comments under the first hat.
    graph.blocks.blocks[1]!.x = 620;
  }
  return graph;
}
