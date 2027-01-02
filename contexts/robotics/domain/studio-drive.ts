import { studioAxleError, studioRobotGeometry } from './studio-geometry.js';
import { rangeSockets, usesStudioPing, pingRangeError } from './studio-range.js';
import type { RoboticsProject } from './document.js';
import { createInitialRoboticsProject } from './default-project.js';
import { withStudioSwitch } from './studio-arduino-switch.js';
import { measureRoboticsDistance } from './world.js';
import { generateStudioBlockPython, type StudioBlockWorkspace } from './studio-blocks.js';
import { lowerStudioCpp, type SensorComparison, type SensorCondition } from './studio-cpp.js';

export interface StudioDriveProgram {
  readonly active: boolean;
  readonly source: string;
  /** Only an explicitly unedited draft may follow the blocks when switching to Python. */
  readonly pythonEdited?: boolean;
  readonly cppSource?: string;
  readonly cppEdited?: boolean;
  readonly mode?: 'blocks' | 'python' | 'cpp';
  readonly workspace?: StudioBlockWorkspace;
  readonly pythonBlocks?: StudioBlockWorkspace;
  readonly cppBlocks?: StudioBlockWorkspace;
  /** Mode is separate from the graph. Legacy projects with only poses remain playable. */
  readonly armModes?: Partial<
    Record<import('./studio-assembly.js').StudioArmPreset, 'poses' | 'blocks' | 'python' | 'cpp'>
  >;
  readonly armText?: Partial<
    Record<
      import('./studio-assembly.js').StudioArmPreset,
      Partial<
        Record<'python' | 'cpp', string> &
          Record<'pythonBlocks' | 'cppBlocks', StudioBlockWorkspace>
      >
    >
  >;
  readonly armWorkspaces?: Partial<
    Record<import('./studio-assembly.js').StudioArmPreset, StudioBlockWorkspace>
  >;
  readonly savedFields?: readonly Pick<RoboticsProject['world'], 'field' | 'initialPose'>[];
}

export const STUDIO_DRIVE_MAX_SOURCE_LENGTH = 8192;
export const STUDIO_DRIVE_EXAMPLE = `motors.set("all", "forward", 100)
wait(0.8)
motors.stop()
`;

export const STUDIO_SONAR_DRIVE_EXAMPLE = `from asa_robot import motors, sensors, wait

def loop():
    if sensors.distance_cm() > 60:
        motors.wheels(25, 25)
    else:
        motors.stop()
    wait(0.06)
`;

export const STUDIO_EV3_MARK_EXAMPLE = `from asa_robot import motors, sensors, wait

# Нарисуйте перед роботом поперечную линию толщиной от 1 см.
def loop():
    if sensors.on_mark():
        motors.stop()
    else:
        motors.wheels(15, 15)
    wait(0.01)
`;

// D2/D13 remain the echo/trigger pins of the starter HC-SR04.
const channels = {
  left: { enable: 5, first: 4, second: 7, en: 'ENA', in1: 'IN1', in2: 'IN2' },
  right: { enable: 6, first: 8, second: 12, en: 'ENB', in1: 'IN3', in2: 'IN4' },
} as const;
type Side = keyof typeof channels;
const sides = ['left', 'right'] as const;
const configure = sides.flatMap((side) => {
  const { enable, first, second } = channels[side];
  return [enable, first, second].map((pin) => `pinMode(${pin}, OUTPUT);`);
});
const stoppedOutputs = drive({ left: 0, right: 0 });
const stoppedSketch = `void setup() { ${[...configure, ...stoppedOutputs].join(' ')} }\nvoid loop() { delay(20); }`;

function drive(powers: Partial<Record<Side, number>>): string[] {
  const directions: string[] = [];
  const enables: string[] = [];
  // Studio sets the direction pins of both bridges before writing either PWM.
  for (const side of sides) {
    const percent = powers[side];
    if (percent === undefined) continue;
    const { enable, first, second } = channels[side];
    directions.push(`digitalWrite(${first}, ${percent > 0 ? 'HIGH' : 'LOW'});`);
    directions.push(`digitalWrite(${second}, ${percent < 0 ? 'HIGH' : 'LOW'});`);
    enables.push(`analogWrite(${enable}, ${Math.round((255 * Math.abs(percent)) / 100)});`);
  }
  return [...directions, ...enables];
}
// Exact preamble emitted by Studio's simple Python generator for a wheeled robot.
// These declarations have no side effects in the supported motor vocabulary.
const studioPreamble = [
  'import math',
  'import random',
  'from collections import defaultdict',
  'from asa_robot import (motors, sensors, wait, millis, pusher)',
  '_vars = defaultdict(float)',
];

export function lowerCommand(text: string): string[] {
  if (text === 'pass') return [];
  const print =
    /^print\(\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')\s*(,\s*end\s*=\s*(?:""|''))?\s*\)$/.exec(
      text,
    );
  if (print) {
    const token = print[1]!;
    let value: string;
    try {
      const json = token.startsWith("'")
        ? '"' +
          token
            .slice(1, -1)
            .replace(/\\'|\\.|"/g, (part) => (part === "\\'" ? "'" : part === '"' ? '\\"' : part)) +
          '"'
        : token;
      value = JSON.parse(json) as string;
    } catch {
      throw new Error('Проверьте строку для вывода в монитор.');
    }
    if (value.length > 512) throw new Error('Строка для монитора слишком длинная.');
    return ['Serial.' + (print[2] ? 'print' : 'println') + '(' + JSON.stringify(value) + ');'];
  }
  const call = /^(wait|motors\.(?:set|wheels|stop|turn))\s*\(([^()]*)\)$/.exec(text);
  if (!call)
    throw new Error('Используйте motors.set, motors.wheels, motors.turn, motors.stop или wait.');
  const args = call[2]!.trim() ? call[2]!.split(',').map((arg) => arg.trim()) : [];
  function numeric(value: string | undefined): number {
    if (
      !value ||
      !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) ||
      !Number.isFinite(Number(value))
    )
      throw new Error('Ожидается конечное число.');
    return Number(value);
  }
  function power(value: string | undefined, signed = false): number {
    const number = numeric(value);
    const minimum = signed ? -100 : 0;
    if (number < minimum || number > 100)
      throw new Error(`Мощность мотора должна быть от ${minimum} до 100%.`);
    return number;
  }
  switch (call[1]) {
    case 'wait': {
      if (args.length !== 1) throw new Error('wait принимает длительность в секундах.');
      const microseconds = Math.round(numeric(args[0]) * 1_000_000);
      if (microseconds < 0 || microseconds > 4_294_967_295)
        throw new Error('Задайте длительность от 0 до 4294 секунд.');
      const milliseconds = Math.floor(microseconds / 1000);
      return [
        ...(milliseconds || !microseconds ? [`delay(${milliseconds});`] : []),
        ...(microseconds % 1000 ? [`delayMicroseconds(${microseconds % 1000});`] : []),
      ];
    }
    case 'motors.wheels':
      if (args.length !== 2)
        throw new Error('motors.wheels принимает две мощности: левую и правую.');
      return drive({ left: power(args[0], true), right: power(args[1], true) });
    case 'motors.turn': {
      const direction = /^(['"])(left|right)\1$/.exec(args[0] ?? '')?.[2];
      if (args.length !== 2 || !direction)
        throw new Error('motors.turn принимает направление "left" или "right" и мощность.');
      const percent = power(args[1]);
      return drive({
        left: direction === 'left' ? -percent : percent,
        right: direction === 'right' ? -percent : percent,
      });
    }
    default: {
      const stopping = call[1] === 'motors.stop';
      if (stopping ? args.length > 1 : args.length !== 3)
        throw new Error(
          stopping
            ? 'motors.stop принимает имя мотора или пустые скобки.'
            : 'motors.set принимает мотор, направление и мощность.',
        );
      const side = /^(['"])(left|right|all)\1$/.exec(args[0] ?? '"all"')?.[2];
      if (side !== 'all' && side !== 'left' && side !== 'right')
        throw new Error('Выберите мотор "left", "right" или "all".');
      if (stopping) return side === 'all' ? stoppedOutputs : drive({ [side]: 0 });
      const direction = /^(['"])(forward|backward)\1$/.exec(args[1]!)?.[2];
      if (!direction) throw new Error('Выберите направление "forward" или "backward".');
      const percent = power(args[2]) * (direction === 'forward' ? 1 : -1);
      return drive(side === 'all' ? { left: percent, right: percent } : { [side]: percent });
    }
  }
}

// Each compilation owns its pin configuration. Both simple languages use the same
// distance sampling sequence on the TT and the same branch markers in the simulator.
export function studioSensors(ping: boolean, motion?: { ev3: boolean }) {
  let usesSonar = false;
  function condition(test: SensorCondition): string[] {
    if (test.kind === 'mark') {
      if (!motion?.ev3) throw new Error('Датчик цвета S3 доступен только на EV3.');
      return ['if (studioMark) {'];
    }
    if (!Number.isFinite(test.cm) || test.cm < 0 || test.cm > 999)
      throw new Error('Расстояние задаётся в сантиметрах от 0 до 999.');
    usesSonar = true;
    const branch = 'if (studioDistanceCm ' + test.comparison + ' ' + test.cm + ') {';
    if (motion) return [branch];
    // Studio returns 999 cm when no echo arrives in 30 ms.
    return [
      ...(ping ? ['pinMode(13, OUTPUT);'] : []),
      'digitalWrite(13, LOW);',
      'delayMicroseconds(2);',
      'digitalWrite(13, HIGH);',
      'delayMicroseconds(10);',
      'digitalWrite(13, LOW);',
      ...(ping
        ? ['pinMode(13, INPUT);', 'studioEchoUs = pulseIn(13, HIGH, 30000);']
        : ['studioEchoUs = pulseIn(2, HIGH, 30000);']),
      'studioDistanceCm = studioEchoUs / 58.0;',
      'if (studioEchoUs == 0) {',
      'studioDistanceCm = 999;',
      '}',
      branch,
    ];
  }
  function sketch(setup: string[], loop: string[]): string {
    const sonar = usesSonar && !motion;
    const pins = sonar && !ping ? ['pinMode(13, OUTPUT);', 'pinMode(2, INPUT);'] : [];
    const declarations = sonar
      ? 'unsigned long studioEchoUs = 0;\nfloat studioDistanceCm = 999;\n'
      : '';
    const body = (lines: string[]) => lines.map((line) => '  ' + line).join('\n');
    return (
      declarations +
      'void setup()\n{\n' +
      body([...configure, ...pins, ...setup]) +
      '\n}\n\nvoid loop()\n{\n' +
      body(loop.length ? loop : ['delay(20);']) +
      '\n}\n'
    );
  }
  return { condition, sketch };
}

// Studio v17 executes top-level statements once, and setup/loop on the model clock.
// Lower only the supported motor vocabulary; user input never becomes arbitrary C++.
export function compileStudioDrive(
  source: string,
  ping = false,
  motion?: {
    ev3: boolean;
    command: (text: string) => string[];
    receive: (setup: string[], loop: string[], repeat: boolean) => void;
  },
): { ok: true; sketch: string } | { ok: false; message: string } {
  if (source.length > STUDIO_DRIVE_MAX_SOURCE_LENGTH)
    return { ok: false, message: 'Программа слишком длинная.' };
  const lines = source
    .split(/\r\n|\r|\n/)
    .map((line, i) => {
      const code = line
        .replace(
          /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|#.*/g,
          (_match, quoted: string | undefined) => quoted ?? '',
        )
        .trimEnd();
      return { text: code.trimStart(), indent: code.length - code.trimStart().length, line: i + 1 };
    })
    .filter(({ text }) => text);
  const setup: string[] = [];
  const loop: string[] = [];
  const functions = new Set<string>();
  let section: 'setup' | 'loop' | null = null;
  let bodyIndent = 0;
  let topLevel = false;
  let lineNumber = 1;
  let serial = false;
  let loopIndex = 0;
  let cursor = 0;
  const sensors = studioSensors(ping, motion);
  function suite(destination: string[], indent: number, depth: number) {
    const next = lines[cursor];
    if (!next || next.indent <= indent) throw new Error('Добавьте команды с отступом.');
    while (cursor < lines.length && lines[cursor]!.indent > indent) {
      if (lines[cursor]!.indent !== next.indent) {
        lineNumber = lines[cursor]!.line;
        throw new Error('Проверьте отступ команды.');
      }
      statement(destination, depth);
    }
  }
  function statement(destination: string[], depth: number) {
    const line = lines[cursor++]!;
    lineNumber = line.line;
    if (depth > 8) throw new Error('Превышен предел вложенности.');
    const range =
      /^if +sensors\.distance_cm\(\)\s*(<=|>=|==|<|>)\s*(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*:$/.exec(
        line.text,
      );
    const optical = /^if +sensors\.(?:on_mark|color)\b/.test(line.text);
    if (optical) {
      if (!motion?.ev3) throw new Error('Датчик цвета S3 доступен только на EV3.');
      const color = /^if +sensors\.color\(\)\s*(==|!=)\s*(["'])(#[0-9a-fA-F]{6})\2\s*:$/.exec(
        line.text,
      );
      if (color) destination.push(`if (studioColor ${color[1]} ${color[3].toLowerCase()}) {`);
      else if (/^if +sensors\.on_mark\(\)\s*:$/.test(line.text))
        destination.push(...sensors.condition({ kind: 'mark' }));
      else
        throw new Error(
          'Для S3 используйте if sensors.on_mark(): или if sensors.color() == "#ff0000":',
        );
    }
    if (range) {
      destination.push(
        ...sensors.condition({
          kind: 'distance',
          comparison: range[1] as SensorComparison,
          cm: Number(range[2]),
        }),
      );
    }
    if (range || optical) {
      suite(destination, line.indent, depth + 1);
      const alternate = lines[cursor];
      if (alternate?.indent === line.indent && alternate.text === 'else:') {
        lineNumber = alternate.line;
        cursor++;
        destination.push('} else {');
        suite(destination, line.indent, depth + 1);
      }
      destination.push('}');
      return;
    }
    const repeat =
      /^for (?:_|repeat_\d+) in range\(\s*(\d{1,4})\s*\):$/.exec(line.text) ??
      /^for repeat_\d+ in range\(max\(0, min\(1000, int\((\d{1,4})\)\)\)\):$/.exec(line.text);
    if (!repeat) {
      const commands = motion ? motion.command(line.text) : lowerCommand(line.text);
      if (commands.some((command) => command.startsWith('Serial.'))) serial = true;
      destination.push(...commands);
      return;
    }
    const count = Number(repeat[1]);
    if (count > 1000 || depth >= 8) throw new Error('Превышен предел повторений или вложенности.');
    const variable = 'studioRepeat' + loopIndex++;
    destination.push(`for (int ${variable} = 0; ${variable} < ${count}; ${variable}++) {`);
    suite(destination, line.indent, depth + 1);
    destination.push('}');
  }
  try {
    if (studioPreamble.every((text, index) => lines[index]?.text === text && !lines[index]!.indent))
      lines.splice(0, studioPreamble.length);
    // Studio's generated Python sometimes includes the explicit host entrypoint.
    const tail = lines.slice(-3);
    if (
      tail.length === 3 &&
      tail[0]!.text === 'setup()' &&
      !tail[0]!.indent &&
      tail[1]!.text === 'while True:' &&
      !tail[1]!.indent &&
      tail[2]!.text === 'loop()' &&
      tail[2]!.indent &&
      ['setup', 'loop'].every((name) => lines.some((l) => !l.indent && l.text === `def ${name}():`))
    )
      lines.splice(-3);
    while (cursor < lines.length) {
      const line = lines[cursor]!;
      lineNumber = line.line;
      if (!line.indent) {
        if (section && !bodyIndent) throw new Error('В теле функции нужна команда или pass.');
        section = null;
        bodyIndent = 0;
        const def = /^def (setup|loop)\(\):$/.exec(line.text);
        if (def) {
          section = def[1] as 'setup' | 'loop';
          if (functions.has(section)) throw new Error('Функция объявлена повторно.');
          if (section === 'setup' && topLevel)
            throw new Error('Перенесите начальные команды в setup().');
          functions.add(section);
          cursor++;
          continue;
        }
        if (
          /^from asa_robot import (?:motors|wait|sensors)(?:\s*,\s*(?:motors|wait|sensors))*$/.test(
            line.text,
          )
        ) {
          cursor++;
          continue;
        }
        if (functions.has('setup')) throw new Error('Перенесите начальные команды в setup().');
        topLevel = true;
      } else {
        if (!section || (bodyIndent && bodyIndent !== line.indent))
          throw new Error('Проверьте отступ команды.');
        bodyIndent = line.indent;
      }
      statement(section === 'loop' ? loop : setup, 0);
    }
    if (section && !bodyIndent) throw new Error('В теле функции нужна команда или pass.');
    motion?.receive(setup.slice(), loop.slice(), functions.has('loop'));
    if (!functions.has('loop')) setup.push(...stoppedOutputs);
    if (serial) setup.unshift('Serial.begin(9600);');
    return { ok: true, sketch: sensors.sketch(setup, loop) };
  } catch (error) {
    return {
      ok: false,
      message: `Строка ${lineNumber}. ${error instanceof Error ? error.message : 'Ошибка команды.'}`,
    };
  }
}

export function compileSelectedProgram(
  program: StudioDriveProgram,
  ping = false,
): ReturnType<typeof compileStudioDrive> {
  if (program.mode === 'cpp') {
    if (
      typeof program.cppSource !== 'string' ||
      program.cppSource.length > STUDIO_DRIVE_MAX_SOURCE_LENGTH
    )
      return { ok: false, message: 'Некорректный текст простой программы C++.' };
    try {
      const sensors = studioSensors(ping);
      const { setup, loop } = lowerStudioCpp(program.cppSource, lowerCommand, sensors.condition);
      return { ok: true, sketch: sensors.sketch(setup, loop) };
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : 'Ошибка простой программы C++.',
      };
    }
  }
  if (program.mode !== 'blocks') return compileStudioDrive(program.source, ping);
  if (!program.workspace) return { ok: false, message: 'Не найдена схема блоков.' };
  try {
    return compileStudioDrive(generateStudioBlockPython(program.workspace), ping);
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : 'Некорректная схема блоков.',
    };
  }
}

const driveSlots = {
  chassis: 'основание',
  controller: 'контроллер Arduino Uno',
  driver: 'драйвер L298N',
  motorLeft: 'левый мотор',
  motorRight: 'правый мотор',
  wheelLeft: 'левое колесо',
  wheelRight: 'правое колесо',
  battery: 'источник питания',
  sensor: 'дальномер',
} as const;

/** A missing override inherits the preset. An explicit null means that the part was removed. */
export function studioRoverAssemblyError(
  project: RoboticsProject,
  mode: 'primary' | 'mechanical' = 'primary',
): string | null {
  const assembly = project.studioAssembly;
  const id = assembly?.selected;
  if (id !== 'user' && id !== 'round') return null;
  const rover = assembly?.rovers?.[id];
  for (const [slot, label] of Object.entries(driveSlots)) {
    if (rover?.parts?.[slot] !== null) continue;
    // Only mechanical programs can address a secondary transducer directly.
    // The Arduino sketch and legacy sampler still require the physical primary.
    if (
      slot === 'sensor' &&
      mode === 'mechanical' &&
      rangeSockets(project.world, assembly).some((m) => m.enabled)
    )
      continue;
    return 'Установите ' + label + ' в разделе «Робот».';
  }
  if (rover?.liftKit && assembly) {
    // The rack is an axle-mounted CAD part with fixed pin and pad spacing.
    // Recalibrating a generic Arduino chassis cannot resize that attachment.
    const robot = project.world.robot;
    const standard = studioRobotGeometry(assembly);
    if (
      !project.studioDrive?.active &&
      (
        [
          'bodyLengthMeters',
          'bodyWidthMeters',
          'wheelRadiusMeters',
          'wheelWidthMeters',
          'wheelTrackMeters',
        ] as const
      ).some((key) => Math.abs(robot[key] - standard[key]) > 1e-6)
    )
      return 'Складской захват рассчитан на штатные габариты. Восстановите размеры шасси и колёс или снимите захват.';
    const sideClearance = (standard.wheelTrackMeters - standard.wheelWidthMeters) / 2;
    if (rover.parts?.drivePack?.endsWith('-6wd') && sideClearance < 0.039)
      return 'Передние колёса задевают складской захват. Увеличьте колею или снимите захват.';
  }
  const axleError = studioAxleError(id, rover);
  if (axleError) return axleError;
  // In Arduino the real SPST in the circuit can be switched while the
  // sketch runs. Its contact, not the mechanical preset, controls the rail.
  if (
    project.studioDrive?.active &&
    rover?.parts?.powerSwitch !== null &&
    rover?.powerSwitchOn === false
  )
    return 'Включите питание в разделе «Робот».';
  return null;
}

// Only Studio supplies a mounted transducer. A manual Arduino experiment
// retains its calibrated axial probe and circuit-specific range checks.
function startReading(project: RoboticsProject, height?: number) {
  const { world } = project;
  return measureRoboticsDistance(
    world,
    world.initialPose,
    undefined,
    undefined,
    height,
    undefined,
    project.studioDrive?.active === true,
  );
}

/** The electrical solver may only run a supported assembly, including from the Arduino editor. */
export function studioHardwareError(project: RoboticsProject, rangeHeight?: number): string | null {
  const assembly = project.studioAssembly;
  if (!assembly) return null;
  const error = studioRoverAssemblyError(project);
  if (error) return error;
  if (assembly.selected === 'ev3')
    return 'Для EV3 используйте кинематику. Программа Arduino не управляет блоком EV3.';
  if (assembly.selected !== 'user' && assembly.selected !== 'round')
    return 'Управляйте суставами манипулятора в разделе «Робот». Его основание неподвижно.';
  if (!project.studioDrive?.active) {
    const { leftMotorId, rightMotorId } = project.world.bindings;
    for (const motor of project.circuit.components) {
      if (motor.id !== leftMotorId && motor.id !== rightMotorId) continue;
      if (motor.componentTypeId !== 'gearmotor') continue;
      const n20 = motor.stateProperties?.['motorAssemblyProfileId'] === N20;
      if (n20 !== (assembly.selected === 'round'))
        return (
          'На схеме и на роботе разные двигатели. Выберите шасси ' +
          (n20 ? 'N20' : 'TT') +
          ' или замените моторы на схеме.'
        );
    }
    const sonar = project.circuit.components.find(
      (part) => part.id === project.world.bindings.distanceSensorId,
    );
    if (usesStudioPing(project) && sonar?.componentTypeId !== 'ultrasonic-sensor')
      return 'Установите PING))) на схеме Arduino и назначьте его дальномером.';
    if (!usesStudioPing(project) && sonar?.componentTypeId === 'ultrasonic-sensor')
      return 'Выберите PING))) в сборке или замените дальномер на схеме на HC-SR04.';
  }
  if (usesStudioPing(project)) {
    const sample = startReading(project, rangeHeight);
    return pingRangeError(sample);
  }
  return null;
}

type DriveComponent = RoboticsProject['circuit']['components'][number];
const N20 = 'sparkfun-12125-n20-100to1';
function powerSource(component: DriveComponent, pack: string): DriveComponent {
  if (pack === 'battery-holder-9v-open') {
    return {
      ...component,
      componentTypeId: 'battery-9v',
      variantId: 'battery-9v',
      modelProfileId: 'generic-battery-9v',
      name: 'Крона · 9 В',
      value: 9,
      pinIds: ['positive', 'negative'],
      stateProperties: {},
    };
  }
  if (pack === 'battery-2x18650' || pack === 'battery-2x18650-longmount') {
    // Same physical 2S holder, thermal profile and terminal convention as
    // the electronics workbench. Resistance is a nominal teaching estimate.
    return {
      ...component,
      componentTypeId: 'battery-holder-aa-2',
      variantId: 'battery-holder-aa-2',
      modelProfileId: 'generic-battery-pack-aa-2',
      name: '2 × 18650 · 7,4 В',
      value: 7.4,
      stateProperties: {
        cellFormat: '18650',
        internalResistanceOhm: 0.1,
        maxContinuousCurrentAmp: 2.55,
      },
    };
  }
  const cells = Number(/^battery-([3468])aa$/.exec(pack)?.[1]);
  if (!cells) throw new Error('Для этой батареи нет профиля питания.');
  return {
    ...component,
    componentTypeId: 'battery-holder-aa-' + cells,
    variantId: 'battery-holder-aa-' + cells,
    modelProfileId: 'generic-battery-pack-aa-' + cells,
    name: 'Батарейный отсек ' + cells + '×AA',
    value: 1.5 * cells,
    stateProperties: { cells },
  };
}

export function prepareStudioDriveProject(
  project: RoboticsProject,
  rangeHeight?: number,
  purpose: 'arduino' | 'diagram' | 'legacy-diagram' = 'arduino',
):
  | { ok: true; project: RoboticsProject }
  | { ok: false; project: RoboticsProject; message: string } {
  if (!project.studioDrive?.active) return { ok: true, project };
  const hardwareError = studioHardwareError(project, rangeHeight);
  const model = project.studioAssembly?.selected;
  if (hardwareError && model !== 'user' && model !== 'round')
    return { ok: false, project, message: hardwareError };
  const ping = usesStudioPing(project);
  const rover =
    model === 'round' || model === 'user' ? project.studioAssembly?.rovers?.[model] : undefined;
  const parts = rover?.parts;
  const pack =
    parts?.battery ??
    (model === 'round' ? 'battery-2x18650-longmount' : model ? 'battery-2x18650' : 'battery-4aa');
  const pp3 = pack === 'battery-holder-9v-open';
  const preset = createInitialRoboticsProject();
  const bindings = preset.world.bindings;
  const compatible = Object.entries(bindings).every(
    ([key, id]) => project.world.bindings[key as keyof typeof bindings] === id,
  );
  const compiled =
    purpose !== 'arduino'
      ? { ok: true as const, sketch: stoppedSketch }
      : compileSelectedProgram(project.studioDrive, ping);
  const measurement = startReading(project, rangeHeight);
  type Circuit = RoboticsProject['circuit'];
  const driverId = 'studio-l298n';
  const retained = new Set([...Object.values(bindings), 'battery']);
  const motorIds = new Set([bindings.leftMotorId, bindings.rightMotorId]);
  const connect = (
    componentId: string,
    terminal: string,
    driverTerminal: string,
  ): Circuit['connections'][number] => ({
    id: `studio-wire-${driverTerminal}`,
    from: { componentId, terminal },
    to: { componentId: driverId, terminal: driverTerminal },
  });
  type End = Circuit['connections'][number]['from'];
  function pin(endpoint: End): End {
    if (pp3 && endpoint.componentId === 'battery')
      return { ...endpoint, terminal: endpoint.terminal === 'BAT+' ? 'positive' : 'negative' };
    if (
      ping &&
      endpoint.componentId === bindings.distanceSensorId &&
      endpoint.terminal === 'trigger'
    )
      return { ...endpoint, terminal: 'signal' };
    return endpoint;
  }
  // Keep the canonical component IDs so the field and the Worker bind to the same devices.
  const driver: Circuit['components'][number] = {
    id: driverId,
    kind: 'visual',
    componentTypeId: 'l298n-motor-driver',
    variantId: 'l298n-motor-driver',
    electricalModelId: 'l298n-dual-hbridge',
    electricalModelVersion: 1,
    modelProfileId: 'l298n-red-43mm-v1',
    modelProfileVersion: 1,
    name: 'L298N',
    position: { x: 760, y: 320 },
    value: 0,
    pinIds: [
      '+12V',
      'GND',
      '+5V',
      'OUT1',
      'OUT2',
      'OUT3',
      'OUT4',
      'IN1',
      'IN2',
      'IN3',
      'IN4',
      'ENA',
      'ENB',
    ],
    stateProperties: {
      enaJumperInstalled: false,
      enbJumperInstalled: false,
      regulatorJumperInstalled: false,
    },
  };
  const wired: Circuit = {
    ...preset.circuit,
    connections: [
      ...preset.circuit.connections
        .filter(({ from, to }) =>
          [from, to].every(
            ({ componentId, terminal }) =>
              retained.has(componentId) &&
              !motorIds.has(componentId) &&
              !(ping && componentId === bindings.distanceSensorId && terminal === 'echo'),
          ),
        )
        .map((wire) => ({
          ...wire,
          // Uno's GND header and both power grounds are one net. Keep the
          // rangefinder and battery returns on separate physical sockets.
          from:
            model && wire.from.componentId === bindings.boardId && wire.to.componentId === 'battery'
              ? { ...wire.from, terminal: 'power-gnd-2' }
              : pin(wire.from),
          to: pin(wire.to),
        })),
      connect('battery', pp3 ? 'positive' : 'BAT+', '+12V'),
      connect('battery', pp3 ? 'negative' : 'BAT-', 'GND'),
      connect(bindings.boardId, 'power-5v', '+5V'),
      connect(bindings.leftMotorId, 'positive', 'OUT1'),
      connect(bindings.leftMotorId, 'negative', 'OUT2'),
      connect(bindings.rightMotorId, 'positive', 'OUT3'),
      connect(bindings.rightMotorId, 'negative', 'OUT4'),
      ...sides.flatMap((side) => {
        const { enable, first, second, en, in1, in2 } = channels[side];
        return [
          connect(bindings.boardId, `d${enable}`, en),
          connect(bindings.boardId, `d${first}`, in1),
          connect(bindings.boardId, `d${second}`, in2),
        ];
      }),
    ],
    components: [
      ...preset.circuit.components
        .filter(({ id }) => retained.has(id))
        .map((component): typeof component => {
          if (component.id === bindings.boardId)
            return {
              ...component,
              stateProperties: {
                arduinoCodeMode: 'text',
                arduinoSource:
                  compiled.ok && compatible && !hardwareError ? compiled.sketch : stoppedSketch,
                arduinoInputPins: [],
                arduinoSerialOpen: false,
                arduinoBaudRate: 9600,
              },
            };
          if (component.id === 'battery') return powerSource(component, pack);
          if (motorIds.has(component.id)) {
            const left = component.id === bindings.leftMotorId;
            return {
              ...component,
              name:
                (left ? 'Левый' : 'Правый') + (model === 'round' ? ' · N20 1:100' : ' · TT 1:48'),
              ...(model === 'round'
                ? { modelProfileId: N20, stateProperties: { motorAssemblyProfileId: N20 } }
                : {}),
            };
          }
          if (component.id === bindings.distanceSensorId && ping)
            return {
              ...component,
              componentTypeId: 'ultrasonic-sensor',
              variantId: 'ultrasonic-sensor',
              electricalModelId: 'ping-ultrasonic-distance-sensor',
              modelProfileId: 'ping-3pin-canonical-echo-v1',
              modelProfileVersion: 2,
              name: 'Дальномер PING)))',
              pinIds: ['gnd', 'vcc', 'signal'],
              // PING only accepts 2–300 cm. studioHardwareError blocks the run if the
              // real reading is missing or out of range, but the preview still needs valid pins and state.
              stateProperties: {
                distanceMeters: Math.max(0.02, Math.min(3, measurement.distanceMeters ?? 3)),
              },
            };
          if (component.id === bindings.distanceSensorId)
            return {
              ...component,
              stateProperties: {
                ...component.stateProperties,
                echoAvailable: measurement.status === 'ok',
                ...(measurement.status === 'ok'
                  ? { distanceMeters: measurement.distanceMeters }
                  : {}),
              },
            };
          return component;
        }),
      driver,
    ],
  };
  const circuit =
    model && parts?.powerSwitch !== null
      ? withStudioSwitch(wired, rover?.powerSwitchOn !== false, purpose === 'legacy-diagram')
      : wired;
  if (hardwareError) {
    // The disabled preview must not redraw a deleted motor or leave a dangling wire.
    // Keep the authored Arduino circuit untouched so switching editors is reversible.
    const ids: Record<string, string> = {
      controller: bindings.boardId,
      driver: driverId,
      battery: 'battery',
      motorLeft: bindings.leftMotorId,
      motorRight: bindings.rightMotorId,
      sensor: bindings.distanceSensorId,
    };
    const absent = new Set(
      Object.entries(ids)
        .filter(([slot]) => parts?.[slot] === null)
        .map(([, id]) => id),
    );
    const display = {
      ...circuit,
      components: circuit.components.filter((part) => !absent.has(part.id)),
      connections: circuit.connections.filter(
        ({ from, to }) => !absent.has(from.componentId) && !absent.has(to.componentId),
      ),
    };
    return { ok: false, project: { ...project, circuit: display }, message: hardwareError };
  }
  const prepared = { ...project, circuit };
  if (!compatible)
    return {
      ok: false,
      project: prepared,
      message: 'Для простого кода выберите штатные привязки робота.',
    };
  return compiled.ok
    ? { ok: true, project: prepared }
    : { ok: false, project: prepared, message: compiled.message };
}
