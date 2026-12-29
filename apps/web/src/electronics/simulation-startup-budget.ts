import { startTransition } from 'react';
import { LED_PRESENTATION_PHASE_LIMIT_MICROSECONDS } from './led-temporal-presentation';
import { SimulationFailure } from './simulation-failure';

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
  let deferred = false;
  const phaseMs = LED_PRESENTATION_PHASE_LIMIT_MICROSECONDS / 1000;
  const show = () => {
    timer = null;
    deferred = false;
    // Suspense may detach the layout without ending this run.
    if (current() && confirmed) startTransition(showRunning);
  };
  function cancel() {
    deferred = false;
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
      if (painted || !confirmed) return;
      painted = true;
      if (!deferred) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(show, 0);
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
        // A late first reply can miss the first RAF. Keep the toolbar out
        // of the next paint, with a bounded fallback even if RAF is suspended.
        if (!painted && hasPositiveResult?.() && current() && confirmed) {
          deferred = true;
          timer = window.setTimeout(show, phaseMs);
        } else show();
      }, phaseMs);
    },
  };
}
