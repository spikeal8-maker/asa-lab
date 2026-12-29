import { generateStudioBlockPython } from './studio-blocks.js';
import { lowerStudioCpp, type SensorComparison } from './studio-cpp.js';
import {
  compileStudioDrive,
  lowerCommand,
  studioSensors,
  STUDIO_DRIVE_MAX_SOURCE_LENGTH,
  type StudioDriveProgram,
} from './studio-drive.js';

// Controller targets. Physical shaft speeds are measured separately in the runtime.
import { STUDIO_MOTION_RPM } from './studio-motor.js';
export { STUDIO_MOTION_RPM } from './studio-motor.js';

type OpticalSample = { kind: 'outside' } | { kind: 'floor' | 'mark'; color: string };
type Action =
  | { kind: 'lift'; degrees: number }
  | { kind: 'drive'; left?: number; right?: number }
  | { kind: 'wait'; us: number }
  | { kind: 'repeat'; count: number; body: Action[] }
  | { kind: 'optical'; color?: string; negate: boolean; yes: Action[]; no: Action[] }
  | { kind: 'sense'; op: SensorComparison; cm: number; yes: Action[]; no: Action[] };

function compare(value: number, op: SensorComparison, limit: number) {
  switch (op) {
    case '<':
      return value < limit;
    case '>':
      return value > limit;
    case '<=':
      return value <= limit;
    case '>=':
      return value >= limit;
    case '==':
      return value === limit;
  }
}

// Reuse the Studio grammar and its argument, power and duration validation.
// Keep the original percentages instead of quantising them to an Arduino PWM value.
function command(text: string): string[] {
  const validated = lowerCommand(text);
  if (!validated.length || validated[0]?.startsWith('Serial.')) return [];
  return [text];
}
function action(text: string): Action {
  if (text.startsWith('motors.lift(')) return { kind: 'lift', degrees: Number(text.slice(12, -1)) };
  const call = /^(wait|motors\.(?:wheels|stop|turn|set))\s*\(([^()]*)\)$/.exec(text);
  if (!call) throw new Error('Команда не поддерживается в режиме кинематики.');
  const args = call[2].split(',').map((arg) => arg.trim().replace(/^['"]|['"]$/g, ''));
  if (call[1] === 'wait') return { kind: 'wait', us: Math.round(Number(args[0]) * 1_000_000) };
  if (call[1] === 'motors.wheels')
    return { kind: 'drive', left: Number(args[0]), right: Number(args[1]) };
  if (call[1] === 'motors.turn') {
    const left = Number(args[1]) * (args[0] === 'left' ? -1 : 1);
    return { kind: 'drive', left, right: -left };
  }
  const power = call[1] === 'motors.stop' ? 0 : Number(args[2]) * (args[1] === 'forward' ? 1 : -1);
  if (args[0] === 'left') return { kind: 'drive', left: power };
  if (args[0] === 'right') return { kind: 'drive', right: power };
  return { kind: 'drive', left: power, right: power };
}

// Only the compiler emits these branch markers. A student string is never
// evaluated, interpolated into a script, or treated as a control-flow marker.
function sequence(lines: string[]) {
  let index = 0;
  function body(nested: boolean): Action[] {
    const actions: Action[] = [];
    while (index < lines.length) {
      const line = lines[index];
      if (nested && (line === '}' || line === '} else {')) break;
      index++;
      if (/^Serial\.begin\(\d+\);$/.test(line)) continue;
      const repeat =
        /^for \(int studioRepeat\d+ = 0; studioRepeat\d+ < (\d+); studioRepeat\d+\+\+\) \{$/.exec(
          line,
        );
      const branch = /^if \(studioDistanceCm (<=|>=|==|<|>) ([\d.e+-]+)\) \{$/.exec(line);
      const color = /^if \(studioColor (==|!=) (#[0-9a-f]{6})\) \{$/.exec(line);
      if (repeat) {
        actions.push({ kind: 'repeat', count: Number(repeat[1]), body: body(true) });
      } else if (branch || color || line === 'if (studioMark) {') {
        const yes = body(true);
        const no = lines[index] === '} else {' ? alternate() : [];
        if (branch)
          actions.push({
            kind: 'sense',
            op: branch[1] as SensorComparison,
            cm: Number(branch[2]),
            yes,
            no,
          });
        else
          actions.push({
            kind: 'optical',
            ...(color ? { color: color[2] } : {}),
            negate: color?.[1] === '!=',
            yes,
            no,
          });
      } else {
        actions.push(action(line));
        continue;
      }
      if (lines[index++] !== '}') throw new Error('Не удалось собрать блок команд.');
    }
    return actions;
  }
  function alternate() {
    index++;
    return body(true);
  }
  return body(false);
}

function compile(program: StudioDriveProgram, model: 'ev3' | 'round') {
  if (
    !program?.active ||
    typeof program.source !== 'string' ||
    program.source.length > STUDIO_DRIVE_MAX_SOURCE_LENGTH
  )
    throw new Error('Выберите простую программу допустимой длины.');
  const lower = (text: string) => {
    const lift = /^motors\.lift\s*\(\s*(\d+(?:\.\d+)?)\s*\)$/.exec(text);
    if (!lift) return command(text);
    if (model !== 'ev3' || Number(lift[1]) > 105)
      throw Error('Для подъёмника EV3 выберите угол от 0 до 105°.');
    return ['motors.lift(' + Number(lift[1]) + ')'];
  };
  if (program.mode === 'cpp') {
    if (
      typeof program.cppSource !== 'string' ||
      program.cppSource.length > STUDIO_DRIVE_MAX_SOURCE_LENGTH
    )
      throw new Error('Проверьте текст простой программы C++.');
    const sensors = studioSensors(false, { ev3: model === 'ev3' });
    const { setup, loop } = lowerStudioCpp(program.cppSource, lower, sensors.condition);
    // Studio C++ holds setup outputs if loop() is empty.
    return { setup: sequence(setup), loop: sequence(loop), repeat: true };
  }
  if (program.mode !== undefined && program.mode !== 'python' && program.mode !== 'blocks')
    throw new Error('Для кинематики выберите блоки, Python или простой C++.');
  if (program.mode === 'blocks' && !program.workspace) throw new Error('Не найдена схема блоков.');
  const source =
    program.mode === 'blocks' ? generateStudioBlockPython(program.workspace!) : program.source;
  let setup: Action[] = [],
    loop: Action[] = [],
    repeat = false;
  const result = compileStudioDrive(source, false, {
    ev3: model === 'ev3',
    command: lower,
    receive(start, cycle, hasLoop) {
      setup = sequence(start);
      loop = sequence(cycle);
      repeat = hasLoop;
    },
  });
  if (!result.ok) throw new Error(result.message);
  return { setup, loop, repeat };
}

type Frame = { body: Action[]; index: number; remaining: number };

/**
 * Kinematic wheel controller. Sample step(0, cm) before advancing the world,
 * then call on simulation ticks. The return value is the instantaneous signed
 * wheel RPM at the end of each interval. No browser clocks or I/O are used.
 */
export function createStudioMotion(program: StudioDriveProgram, model: 'ev3' | 'round') {
  if (model !== 'ev3' && model !== 'round')
    throw new Error('Выберите EV3 или круглую платформу N20.');
  const { setup, loop, repeat } = compile(program, model);
  const stack: Frame[] = [{ body: setup, index: 0, remaining: 1 }];
  let lift: number | undefined;
  let leftRpm = 0,
    rightRpm = 0,
    finished = false;
  let time = 0,
    carry = 0,
    resume = 0,
    loopStart = -1;
  const full = STUDIO_MOTION_RPM[model];
  function step(dtSeconds: number, distanceCm: number, readS3?: () => OpticalSample) {
    if (
      !Number.isFinite(dtSeconds) ||
      dtSeconds < 0 ||
      !Number.isFinite(distanceCm) ||
      distanceCm < 0
    )
      throw new Error('Время шага и расстояние должны быть конечными и неотрицательными.');
    const delta = dtSeconds * 1_000_000 + carry;
    const us = Math.round(delta);
    if (!Number.isSafeInteger(time + us)) throw new Error('Шаг времени слишком велик.');
    carry = delta - us;
    time += us;
    // Keep an adversarial nested zero-delay repeat from monopolising the UI.
    let budget = 32_768;
    // All conditions in one tick see the same pose. Skip field sampling when S3 is unused.
    let surface: OpticalSample | undefined;
    while (!finished && resume <= time) {
      if (--budget === 0) {
        finished = true;
        leftRpm = rightRpm = 0;
        throw new Error('Слишком много команд за один шаг. Добавьте ожидание в цикл.');
      }
      const frame = stack[stack.length - 1];
      if (!frame) {
        if (!repeat) {
          leftRpm = rightRpm = 0;
          finished = true;
          break;
        }
        // A loop without waits samples its sensor once every 20 ms of model time.
        if (loopStart === resume) resume += 20_000;
        loopStart = resume;
        stack.push({ body: loop, index: 0, remaining: 1 });
        continue;
      }
      if (frame.index === frame.body.length) {
        if (--frame.remaining > 0) frame.index = 0;
        else stack.pop();
        continue;
      }
      const next = frame.body[frame.index++];
      switch (next.kind) {
        case 'lift':
          lift = next.degrees;
          break;
        case 'drive':
          if (next.left !== undefined) leftRpm = next.left ? (next.left * full) / 100 : 0;
          if (next.right !== undefined) rightRpm = next.right ? (next.right * full) / 100 : 0;
          break;
        case 'wait':
          resume += next.us;
          break;
        case 'repeat':
          if (next.count && next.body.length)
            stack.push({ body: next.body, index: 0, remaining: next.count });
          break;
        case 'sense': {
          const body = compare(distanceCm, next.op, next.cm) ? next.yes : next.no;
          stack.push({ body, index: 0, remaining: 1 });
          break;
        }
        case 'optical': {
          surface ??= readS3?.();
          if (!surface || surface.kind === 'outside')
            throw new Error('Датчик S3 не видит поле. Проверьте положение EV3.');
          const matches = next.color
            ? surface.color.toLowerCase() === next.color
            : surface.kind === 'mark';
          stack.push({
            body: matches !== next.negate ? next.yes : next.no,
            index: 0,
            remaining: 1,
          });
          break;
        }
      }
    }
    return { leftRpm, rightRpm, finished, ...(lift !== undefined ? { lift } : {}) };
  }
  return { step };
}
