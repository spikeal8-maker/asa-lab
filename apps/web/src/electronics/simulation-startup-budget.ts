import { startTransition, useSyncExternalStore } from 'react';
import type { SimulationRuntimeStatus } from './use-workbench-project-state';
import { LED_PRESENTATION_PHASE_LIMIT_MICROSECONDS } from './led-temporal-presentation';
import { SimulationFailure } from './simulation-failure';

// Readiness belongs to the toolbar, the leave guard and the save scheduler.
// Confirming the Worker must not rerender the stage during the first LED cycle.
export function createSimulationReadiness() {
  let phase: SimulationRuntimeStatus = 'stopped';
  let pending = false;
  const listeners = new Set<() => void>();
  const read = () => (pending && phase === 'running' ? 'starting' : phase);
  const notify = (before: SimulationRuntimeStatus) => {
    if (read() !== before) for (const listener of [...listeners]) listener();
  };
  return {
    get current() {
      return phase;
    },
    read,
    set(
      next: SimulationRuntimeStatus | ((value: SimulationRuntimeStatus) => SimulationRuntimeStatus),
    ) {
      const before = read();
      phase = typeof next === 'function' ? next(phase) : next;
      if (phase === 'stopped') pending = false;
      notify(before);
    },
    setPending(value: boolean) {
      const before = read();
      pending = value;
      notify(before);
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const ignoreStatus = () => () => {};
export function useSimulationReadiness(controller: {
  readonly simulationReadiness?: ReturnType<typeof createSimulationReadiness> | undefined;
  readonly simulationStatus: SimulationRuntimeStatus;
}) {
  const port = controller.simulationReadiness;
  const fallback = () => controller.simulationStatus;
  return useSyncExternalStore(
    port?.subscribe ?? ignoreStatus,
    port?.read ?? fallback,
    port?.read ?? fallback,
  );
}

/**
 * Budget for first accepted simulation frame, not for physical/model time.
 * The optional school profile must be selected explicitly by the deployment;
 * test failures must never silently activate it.
 */
export const ELECTRONICS_COLD_START_STANDARD_MS = 5_000;
export const ELECTRONICS_COLD_START_SCHOOL_MS = 10_000;

export function electronicsColdStartBudgetMs(profile: unknown): number {
  return profile === 'school'
    ? ELECTRONICS_COLD_START_SCHOOL_MS
    : ELECTRONICS_COLD_START_STANDARD_MS;
}

/** One generation owns the startup deadline, then at most one status update.
 * Neither timer drives the Arduino clock or acknowledges an optical frame. */
export function createSimulationStartup({
  profile,
  current,
  fail,
  showRunning,
}: {
  profile: unknown;
  current: () => boolean;
  fail: (failure: SimulationFailure) => void;
  showRunning: () => void;
}) {
  const budgetMs = electronicsColdStartBudgetMs(profile);
  let timer: number | null = null;
  let confirmed = false;
  let painted = false;
  let idle: number | null = null;
  const phaseMs = LED_PRESENTATION_PHASE_LIMIT_MICROSECONDS / 1000;
  const show = () => {
    timer = null;
    // Suspense may detach the layout without ending this run.
    if (current() && confirmed) startTransition(showRunning);
  };
  const afterWarmup = () => {
    timer = null;
    if (
      !painted ||
      !current() ||
      typeof window.requestIdleCallback !== 'function' ||
      typeof window.cancelIdleCallback !== 'function'
    )
      return show();
    // Give the browser a chance to paint the new LED vector before React
    // renders the toolbar. Continuous animation must not starve the status.
    const ticket = window.requestIdleCallback(
      () => {
        if (idle !== ticket) return;
        idle = null;
        show();
      },
      { timeout: 2 * phaseMs },
    );
    idle = ticket;
  };
  function cancel() {
    if (idle !== null) window.cancelIdleCallback(idle);
    idle = null;
    painted = false;
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
  }
  return {
    get confirmed() {
      return confirmed;
    },
    cancel,
    arm() {
      cancel();
      confirmed = false;
      // This includes loading the lazy module and starting the Worker.
      timer = window.setTimeout(() => {
        if (!current() || confirmed) return;
        fail(
          new SimulationFailure(
            'technical',
            'startup-timeout',
            `Подготовка моделирования не завершилась за ${budgetMs / 1000} секунд. Повторите запуск.`,
          ),
        );
      }, budgetMs);
    },
    positiveRefresh() {
      if (confirmed) painted = true;
    },
    accept(leds: boolean, warmed: boolean, hasPositiveResult?: () => boolean) {
      if (confirmed) return;
      confirmed = true;
      cancel();
      if (!leds) return showRunning();
      if (!warmed) return startTransition(showRunning);
      // The first lit image is resident. Keep its observation window free
      // of the cold toolbar render, even when React could interrupt it.
      timer = window.setTimeout(() => {
        // A positive ACK inside RAF can still precede its paint. Keep both
        // the first mount and its immediate successor clear of toolbar work.
        // Neither the worker nor the clock waits for this status transition.
        if (hasPositiveResult?.() && current() && confirmed)
          timer = window.setTimeout(afterWarmup, phaseMs);
        else show();
      }, phaseMs);
    },
  };
}
