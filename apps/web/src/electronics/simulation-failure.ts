import type { SimulationResult } from '@asa-lab/electronics';
import type { ElectronicsTimedObservation } from '@asa-lab/electronics/engine';
import type { SolveResult } from '../api';
import type {
  ElectronicsSimulationWorkerResponse,
  SimulationTimedAdvancePayload,
} from './simulation-worker-protocol';

type ProtocolFailureCode = Extract<ElectronicsSimulationWorkerResponse, { ok: false }>['code'];

export type SimulationWorkerErrorCode =
  | ProtocolFailureCode
  | 'worker-start'
  | 'worker-runtime'
  | 'worker-message'
  | 'worker-post'
  | 'worker-timeout'
  | 'invalid-response'
  | 'stale-response'
  | 'cancelled';

export class SimulationWorkerError extends Error {
  constructor(
    readonly code: SimulationWorkerErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'SimulationWorkerError';
  }
}

export type SimulationFailureCategory =
  'unsupported' | 'nonconvergent' | 'electrical' | 'physical' | 'runtime' | 'technical';

export class SimulationFailure extends Error {
  constructor(
    readonly category: SimulationFailureCategory,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'SimulationFailure';
  }
}

export interface SimulationStatusMessage {
  readonly category: SimulationFailureCategory | 'circuit-state';
  readonly code: string;
  readonly text: string;
}

/** Preflight is diagnostic only: passive no-source circuits still reach a ready frame. */
export function preflightFailure(result: SolveResult): SimulationFailure | null {
  if (result.status !== 'unsupported' && result.status !== 'nonconvergent') return null;
  const diagnostic = result.diagnostics.find((entry) => entry.severity === 'error');
  return new SimulationFailure(
    result.status,
    diagnostic?.code ?? result.status,
    diagnostic?.message ?? 'Расчёт схемы не дал достоверного результата.',
  );
}

export function timedAdvanceFailure(advance: SimulationTimedAdvancePayload): SimulationFailure {
  const diagnostic = advance.diagnostics[0];
  const code = diagnostic?.code ?? 'timed_advance_failed';
  const category: SimulationFailureCategory =
    code === 'physical_advance_failed'
      ? 'physical'
      : code === 'electrical_sample_failed' || code === 'electrical_quality_failed'
        ? 'electrical'
        : code === 'clocked_profile_unsupported'
          ? 'unsupported'
          : code === 'arduino_execution_failed'
            ? 'runtime'
            : 'technical';
  return new SimulationFailure(
    category,
    code,
    diagnostic?.message || 'Не удалось завершить шаг моделирования.',
  );
}

export function workerFailure(reason: unknown): SimulationFailure {
  if (reason instanceof SimulationFailure) return reason;
  if (reason instanceof SimulationWorkerError)
    return new SimulationFailure('technical', reason.code, reason.message);
  return new SimulationFailure(
    'technical',
    'worker-failure',
    reason instanceof Error ? reason.message : 'Вычислительный модуль остановился.',
  );
}

function technicalFailureText(code: string, detail = ''): string {
  switch (code) {
    case 'startup-timeout':
      return detail || 'Моделирование не подготовилось вовремя. Повторите запуск.';
    case 'worker-timeout':
      return 'Вычислительный модуль не ответил вовремя. Запустите моделирование снова.';
    case 'protocol-mismatch':
    case 'solver-mismatch':
      return 'Версия вычислительного модуля не совпадает. Попробуйте запустить снова.';
    case 'worker-start':
      return 'Не удалось запустить вычислительный модуль. Запустите моделирование снова.';
    case 'worker-post':
      return 'Не удалось отправить запрос вычислительному модулю. Запустите моделирование снова.';
    case 'worker-runtime':
      return 'Ошибка работы вычислительного модуля. Запустите моделирование снова.';
    case 'internal':
      return 'Внутренняя ошибка вычислительного модуля. Запустите моделирование снова.';
    case 'worker-message':
    case 'invalid-response':
      return 'Не удалось прочитать ответ вычислительного модуля. Запустите моделирование снова.';
    case 'invalid-request':
      return 'Вычислительный модуль отклонил запрос. Запустите моделирование снова.';
    default:
      return 'Технический сбой вычислительного модуля. Запустите моделирование снова.';
  }
}

export function simulationFailureMessage(failure: SimulationFailure): SimulationStatusMessage {
  const detail = failure.message.trim();
  if (
    ((failure.category === 'unsupported' && failure.code === 'unsupported_topology') ||
      (failure.category === 'electrical' && failure.code === 'electrical_sample_failed') ||
      (failure.category === 'physical' && failure.code === 'physical_advance_failed')) &&
    detail.startsWith('L298N:')
  )
    return { category: failure.category, code: failure.code, text: detail };
  const text =
    failure.category === 'unsupported'
      ? `Моделирование не поддерживается: ${detail}`
      : failure.category === 'nonconvergent'
        ? `Численная проверка схемы не прошла: ${detail}`
        : failure.category === 'electrical'
          ? `Электрический расчёт остановлен: ${detail}`
          : failure.category === 'physical'
            ? `Переходный расчёт остановлен: ${detail}`
            : failure.category === 'runtime'
              ? `Исполнение программы остановлено: ${detail}`
              : technicalFailureText(failure.code, detail);
  return { category: failure.category, code: failure.code, text };
}

export function circuitStateMessage(
  result: SolveResult | SimulationResult | ElectronicsTimedObservation,
  previous?: SimulationStatusMessage | null,
): SimulationStatusMessage | null {
  if (!result.solved && (!('status' in result) || result.status !== 'invalid')) return null;
  const diagnostic = result.solved
    ? (result.diagnostics.find((entry) => entry.code === 'component_failed') ??
      result.diagnostics.find(
        (entry) => entry.severity === 'warning' && entry.code === 'l298n_logic_supply',
      ) ??
      result.diagnostics.find((entry) => entry.code === 'motor_overvoltage'))
    : result.diagnostics.find((entry) => entry.severity === 'error' && entry.code !== 'no_source');
  if (!diagnostic) return null;
  let text = diagnostic.message;
  if (diagnostic.code === 'motor_overvoltage') {
    const motor = result.components.find((c) => c.componentId === diagnostic.componentIds?.[0]);
    // Avoid a new banner for every small change of terminal voltage during spin-up.
    const limit = motor?.operatingVoltageMaxVolt;
    if (limit && diagnostic.severity === 'warning')
      text =
        'Напряжение на двигателе выше ' +
        String(limit).replace('.', ',') +
        ' В. Уменьшите напряжение питания.';
  }
  if (diagnostic.code === 'l298n_logic_supply') {
    const driver = result.components.find((c) => c.componentId === diagnostic.componentIds?.[0]);
    if (driver?.lit === false && driver.energized) {
      const rail = Number(driver.terminalVoltages['+5V']) - Number(driver.terminalVoltages.GND);
      // A stalled start can recover its unloaded voltage after the bridge opens.
      if (Number.isFinite(rail) && rail >= 4.5)
        text =
          'L298N: при пуске просело питание. Попробуйте запустить моторы по очереди или уменьшить нагрузку.';
      else if (rail > 0 && rail < 4.5)
        text =
          'L298N: на +5V меньше 4,5 В. Проверьте питание логики и 5V_EN. Для 4 × AA используйте LDO.';
    }
  }
  if (
    previous?.category === 'circuit-state' &&
    previous.code === diagnostic.code &&
    previous.text === text
  )
    return previous;
  return { category: 'circuit-state', code: diagnostic.code, text };
}
