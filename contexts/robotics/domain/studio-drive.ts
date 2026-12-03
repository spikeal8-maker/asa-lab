import type { RoboticsProject } from './document.js';
import { createInitialRoboticsProject } from './default-project.js';
import { measureRoboticsDistance } from './world.js';

export interface StudioDriveProgram {
  readonly active: boolean;
  readonly source: string;
}

export const STUDIO_DRIVE_MAX_SOURCE_LENGTH = 8192;
export const STUDIO_DRIVE_EXAMPLE = `motors.set("all", "forward", 100)
wait(0.8)
motors.stop()
`;

const stoppedSketch =
  'void setup() { pinMode(5, OUTPUT); pinMode(6, OUTPUT); }\nvoid loop() { delay(20); }';
const outputPins = { left: [5], right: [6], all: [5, 6] } as const;
// Exact preamble emitted by Studio's simple Python generator for a wheeled robot.
// These declarations have no side effects in the supported motor vocabulary.
const studioPreamble = [
  'import math',
  'import random',
  'from collections import defaultdict',
  'from asa_robot import (motors, sensors, wait, millis, pusher)',
  '_vars = defaultdict(float)',
];

function lowerCommand(text: string): string[] {
  if (text === 'pass') return [];
  const call = /^(wait|motors\.(?:set|wheels|stop|turn))\s*\(([^()]*)\)$/.exec(text);
  if (!call) throw new Error('Используйте motors.set, motors.wheels, motors.stop или wait.');
  const args = call[2]!.trim() ? call[2]!.split(',').map((arg) => arg.trim()) : [];
  function numeric(value: string | undefined): number {
    if (!value || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) || !Number.isFinite(Number(value)))
      throw new Error('Ожидается конечное число.');
    return Number(value);
  }
  function power(value: string | undefined): number {
    const number = numeric(value);
    if (number < 0) throw new Error('Для заднего хода нужен реверсивный драйвер моторов.');
    if (number > 100) throw new Error('Мощность мотора должна быть от 0 до 100%.');
    return Math.round((255 * number) / 100);
  }
  function write(pin: number, pwm: number): string {
    if (pwm === 0 || pwm === 255) return `digitalWrite(${pin}, ${pwm === 0 ? 'LOW' : 'HIGH'});`;
    return `analogWrite(${pin}, ${pwm});`;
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
      return [write(5, power(args[0])), write(6, power(args[1]))];
    case 'motors.turn':
      throw new Error(
        'Для разворота на месте нужен реверсивный драйвер. Используйте разные мощности колёс.',
      );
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
      if (!stopping && !/^(['"])forward\1$/.test(args[1]!))
        throw new Error(
          'Для штатной схемы доступно направление "forward". Для заднего хода нужен реверсивный драйвер.',
        );
      const pwm = stopping ? 0 : power(args[2]);
      return outputPins[side].map((pin) => write(pin, pwm));
    }
  }
}

// Studio v17 executes top-level statements once, and setup/loop on the model clock.
// Lower only the supported motor vocabulary; user input never becomes arbitrary C++.
export function compileStudioDrive(
  source: string,
): { ok: true; sketch: string } | { ok: false; message: string } {
  if (source.length > STUDIO_DRIVE_MAX_SOURCE_LENGTH)
    return { ok: false, message: 'Программа слишком длинная.' };
  const lines = source
    .split(/\r\n|\r|\n/)
    .map((line, i) => {
      const code = line.replace(/#.*/, '').trimEnd();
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
    for (const line of lines) {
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
          continue;
        }
        if (/^from asa_robot import (?:motors|wait)(?:\s*,\s*(?:motors|wait))*$/.test(line.text))
          continue;
        if (functions.has('setup')) throw new Error('Перенесите начальные команды в setup().');
        topLevel = true;
      } else {
        if (!section || (bodyIndent && bodyIndent !== line.indent))
          throw new Error('Проверьте отступ команды.');
        bodyIndent = line.indent;
      }
      (section === 'loop' ? loop : setup).push(...lowerCommand(line.text));
    }
    if (section && !bodyIndent) throw new Error('В теле функции нужна команда или pass.');
    if (!loop.length) setup.push('digitalWrite(5, LOW);', 'digitalWrite(6, LOW);');
    const body = (lines: string[]) => lines.map((line) => '  ' + line).join('\n');
    const sketch = `void setup()\n{\n  pinMode(5, OUTPUT);\n  pinMode(6, OUTPUT);\n${body(setup)}\n}\n\nvoid loop()\n{\n${body(loop.length ? loop : ['delay(20);'])}\n}\n`;
    return { ok: true, sketch };
  } catch (error) {
    return {
      ok: false,
      message: `Строка ${lineNumber}. ${error instanceof Error ? error.message : 'Ошибка команды.'}`,
    };
  }
}

export function prepareStudioDriveProject(
  project: RoboticsProject,
):
  | { ok: true; project: RoboticsProject }
  | { ok: false; project: RoboticsProject; message: string } {
  if (!project.studioDrive?.active) return { ok: true, project };
  const preset = createInitialRoboticsProject();
  const bindings = preset.world.bindings;
  const compatible = Object.entries(bindings).every(
    ([key, id]) => project.world.bindings[key as keyof typeof bindings] === id,
  );
  const compiled = compileStudioDrive(project.studioDrive.source);
  const measurement = measureRoboticsDistance(project.world, project.world.initialPose);
  const circuit = {
    ...preset.circuit,
    components: preset.circuit.components.map((component): typeof component => {
      if (component.id === bindings.boardId)
        return {
          ...component,
          stateProperties: {
            arduinoCodeMode: 'text',
            arduinoSource: compiled.ok && compatible ? compiled.sketch : stoppedSketch,
            arduinoInputPins: [],
            arduinoSerialOpen: false,
            arduinoBaudRate: 9600,
          },
        };
      if (component.id === bindings.distanceSensorId)
        return {
          ...component,
          stateProperties: {
            ...component.stateProperties,
            echoAvailable: measurement.status === 'ok',
            ...(measurement.status === 'ok' ? { distanceMeters: measurement.distanceMeters } : {}),
          },
        };
      return component;
    }),
  };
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
