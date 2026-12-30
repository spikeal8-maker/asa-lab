/** Studio's simple vocabulary. A missing initial value means no socket. */
export const studioSteps = {
  lesson_go: { label: 'Вперёд', unit: 'см', initial: 20 },
  lesson_back: { label: 'Назад', unit: 'см', initial: 10 },
  lesson_left: { label: 'Повернуть влево', unit: '°', initial: 90 },
  lesson_right: { label: 'Повернуть вправо', unit: '°', initial: 90 },
  lesson_power: { label: 'Мощность для поворота колеса', unit: '%', initial: 35 },
  lesson_go_s: { label: 'Вперёд', unit: 'с', initial: 1 },
  lesson_back_s: { label: 'Назад', unit: 'с', initial: 1 },
  lesson_left_s: { label: 'Влево', unit: 'с', initial: 1 },
  lesson_right_s: { label: 'Вправо', unit: 'с', initial: 1 },
  lesson_grip: { label: 'Сжать захват', unit: '', initial: null },
  lesson_release: { label: 'Разжать захват', unit: '', initial: null },
} as const;
type Step = keyof typeof studioSteps;
export function isStudioStep(type: string): type is Step {
  return Object.prototype.hasOwnProperty.call(studioSteps, type);
}

interface Feedback {
  left: { turns: number; rpm: number };
  right: { turns: number; rpm: number };
}
export interface ChassisDimensions {
  wheelRadiusMeters: number;
  wheelTrackMeters: number;
}

/** One command yields a pair of motor setpoints per physics tick. Never write the pose. */
export function* travel(
  step: Exclude<Step, 'lesson_power' | 'lesson_grip' | 'lesson_release'>,
  amount: number,
  maxRpm: number,
  chassis: ChassisDimensions | undefined,
  read: () => Feedback,
  clock: () => number,
  leadSeconds = 0.097,
): Generator<readonly [number, number], void> {
  const turn = step.includes('right') || step.includes('left');
  const timed = step.endsWith('_s');
  if (!Number.isFinite(amount) || amount < 0)
    throw Error('Укажите неотрицательное число. Для обратного хода выберите «Назад».');
  if (amount === 0) return;
  const l = step.includes('left') || step.includes('back') ? -1 : 1;
  const r = turn ? -l : l;
  const start = clock();
  if (timed) {
    while (clock() - start + 1e-8 < amount) yield [l * maxRpm, r * maxRpm];
    return;
  }
  if (!chassis || !(chassis.wheelRadiusMeters > 0 && chassis.wheelTrackMeters > 0))
    throw Error('Для движения нужны размеры колёс и колеи робота.');
  const circumference = 2 * Math.PI * chassis.wheelRadiusMeters;
  const target = turn ? (amount * Math.PI * chassis.wheelTrackMeters) / 360 : amount / 100;
  const initial = read();
  const originL = initial.left.turns,
    originR = initial.right.turns;
  let lastAdvance = start,
    best = 0;
  // Measure each segment from its own encoders, even after a reverse or a spin.
  for (;;) {
    const { left, right } = read();
    const distance =
      (((left.turns - originL) * l + (right.turns - originR) * r) * circumference) / 2;
    const gap = target - distance;
    if (gap <= 0.00018) break;
    if (distance > best + 0.0001) {
      best = distance;
      lastAdvance = clock();
    }
    if (
      clock() - lastAdvance > 2 ||
      clock() - start > 5 + (4 * target * 60) / (maxRpm * circumference)
    )
      throw Error('Не удалось закончить движение. Проверьте колёса, препятствия и мощность.');
    // Allow 97 ms for drivetrain coast. Limit acceleration and approach speed.
    const velocity = (Math.max(0, left.rpm * l + right.rpm * r) * circumference) / 120;
    const approach = Math.min(0.8 * Math.sqrt(1.9 * gap), (gap - velocity * leadSeconds) * 7);
    const ramp = Math.max(0.08, Math.min(1, (clock() - start) / 0.18));
    const rpm = Math.min(maxRpm * ramp, Math.max(1.25, (60 * approach) / circumference));
    yield [rpm * l, rpm * r];
  }
  const brake = clock();
  while (clock() - brake < 0.5) yield [0, 0];
}

/** Relative angle, measured at the wheel. The other motor keeps its setpoint. */
export function* rotateWheel(
  angle: number,
  maxRpm: number,
  read: () => Feedback['left'],
  clock: () => number,
  leadSeconds = 0.097,
) {
  if (!Number.isFinite(angle) || Math.abs(angle) > 36000)
    throw Error('Задайте угол колеса в пределах 100 оборотов.');
  const direction = Math.sign(angle);
  const target = Math.abs(angle);
  const origin = read().turns;
  const start = clock();
  let best = 0,
    last = start;
  while (true) {
    const wheel = read();
    const progress = (wheel.turns - origin) * 360 * direction;
    const remaining = target - progress;
    if (remaining <= 0.3) break;
    if (progress - best > 0.1) {
      best = progress;
      last = clock();
    }
    if (clock() - last > 2 || clock() - start > 5 + (4 * target) / (6 * maxRpm))
      throw Error(
        'Колесо не повернулось на заданный угол. Проверьте мотор, нагрузку и препятствия.',
      );
    // One rpm is six degrees per second. Slow down before the target
    // using the measured speed and the same coast interval as travel().
    const coast = Math.max(0, wheel.rpm * direction) * 6 * leadSeconds;
    yield direction * Math.min(maxRpm, Math.max(0.8, ((remaining - coast) * 7) / 6));
  }
}
