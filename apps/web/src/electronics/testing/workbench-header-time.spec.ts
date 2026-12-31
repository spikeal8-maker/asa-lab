/* @vitest-environment jsdom */
import { act, createElement, Profiler } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { createSimulationReadiness } from '../simulation-startup-budget';
import { WorkbenchHeader } from '../WorkbenchHeader';
import { NativeOpticalPresentation } from '../native-optical-presentation';
import type { ElectronicsWorkbenchController } from '../use-electronics-workbench';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;
const noop = () => undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

describe('mounted production WorkbenchHeader committed time', () => {
  it('updates the start button and restarts without rendering the stage parent again', async () => {
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    const status = createSimulationReadiness();
    status.set('starting');
    const controller = {
      projectTitle: 'Проверка запуска',
      saveStatus: 'saved',
      simulationRunning: true,
      simulationReadiness: status,
      get simulationStatus() {
        return status.read();
      },
      nativeOpticalPresentation: new NativeOpticalPresentation(),
      activeWireColor: '#e3212b',
    } as unknown as ElectronicsWorkbenchController;
    let renders = 0;
    function Parent() {
      renders++;
      return createElement(WorkbenchHeader, {
        controller,
        user: { id: 'pupil-time', displayName: 'Ученик', email: '' },
        view: 'breadboard',
        notesOpen: false,
        codeOpen: false,
        onBack: noop,
        onViewChange: noop,
        onToggleNotes: noop,
        onToggleCode: noop,
        onToggleLibrary: noop,
        onOpenShare: noop,
        onExportView: noop,
      });
    }
    await act(async () => root!.render(createElement(Parent)));
    const button = host.querySelector('[data-simulation-status]')!;
    expect(button.getAttribute('data-simulation-status')).toBe('starting');
    act(() => status.set('running'));
    expect(button.getAttribute('data-simulation-status')).toBe('running');
    act(() => status.setPending(true));
    expect(button.getAttribute('data-simulation-status')).toBe('starting');
    act(() => status.setPending(false));
    expect(button.getAttribute('data-simulation-status')).toBe('running');
    expect(renders).toBe(1);
  });

  it('keeps exact time without React commits between whole seconds', async () => {
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    const port = new NativeOpticalPresentation();
    let commits = 0;
    const controller = {
      projectTitle: 'Таймер',
      saveStatus: 'saved',
      simulationRunning: true,
      simulationStatus: 'running',
      nativeOpticalPresentation: port,
      activeWireColor: '#e3212b',
    } as unknown as ElectronicsWorkbenchController;
    await act(async () =>
      root!.render(
        createElement(
          Profiler,
          {
            id: 'clock',
            onRender: () => {
              commits++;
            },
          },
          createElement(WorkbenchHeader, {
            controller,
            user: { id: 'time', displayName: 'Ученик', email: '' },
            view: 'breadboard',
            notesOpen: false,
            codeOpen: false,
            onBack: noop,
            onViewChange: noop,
            onToggleNotes: noop,
            onToggleCode: noop,
            onToggleLibrary: noop,
            onOpenShare: noop,
            onExportView: noop,
          }),
        ),
      ),
    );
    const timer = host.querySelector('.workbench-simulation-time')!;
    const initial = commits;
    for (const value of [2, 1000, 25000, 999999]) {
      act(() => port.setClock(value));
      expect(timer.getAttribute('data-time-ms')).toBe(String(value / 1000));
      expect(commits).toBe(initial);
    }
    act(() => port.setClock(1_000_000));
    expect(timer.textContent).toContain('00:00:01');
    expect(commits).toBe(initial + 1);
    act(() => port.setClock(0));
    expect(timer.textContent).toContain('00:00:00');
    expect(timer.getAttribute('data-time-ms')).toBe('0');
    act(() => root!.unmount());
    root = null;
    port.setClock(25000);
    expect(timer.getAttribute('data-time-ms')).toBe('0');
  });

  it('floors only the displayed seconds across rollovers and long durations', async () => {
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    const port = new NativeOpticalPresentation();
    const controller = Object.freeze({
      projectTitle: 'Ученическая схема',
      saveStatus: 'saved',
      simulationRunning: true,
      simulationStatus: 'running',
      get committedSimulationTimeMs() {
        return port.readClock() / 1000;
      },
      nativeOpticalPresentation: port,
      // The requested horizon is deliberately ahead; it must not be shown.
      get simulationTimeMs() {
        return port.readClock() / 1000 + 60_000;
      },
      activeWireColor: '#e3212b',
    }) as unknown as ElectronicsWorkbenchController;
    // Milliseconds retain microsecond precision; only the genuine port changes.
    // A frozen controller and mounted Header are reused across every clock tick.
    for (const [milliseconds, display] of [
      [0, '00:00:00'],
      [999.999, '00:00:00'],
      [1_000.001, '00:00:01'],
      [59_999.999, '00:00:59'],
      [60_000, '00:01:00'],
      [3_599_999.999, '00:59:59'],
      [3_600_000, '01:00:00'],
      [360_061_999.999, '100:01:01'],
    ] as const) {
      await act(async () => {
        port.setClock(Math.round(milliseconds * 1000));
        if (milliseconds === 0)
          root!.render(
            createElement(WorkbenchHeader, {
              controller,
              user: { id: 'pupil-time', displayName: 'Ученик', email: '' },
              view: 'breadboard',
              notesOpen: false,
              codeOpen: false,
              onBack: noop,
              onViewChange: noop,
              onToggleNotes: noop,
              onToggleCode: noop,
              onToggleLibrary: noop,
              onOpenShare: noop,
              onExportView: noop,
            }),
          );
      });
      expect(host.querySelector('[aria-label="Время моделирования"]')?.textContent).toBe(
        `Время моделирования: ${display}`,
      );
      expect(
        host.querySelector('[aria-label="Время моделирования"]')?.getAttribute('data-time-ms'),
      ).toBe(String(port.readClock() / 1000));
      expect(controller.committedSimulationTimeMs).toBe(milliseconds);
      expect(controller.simulationTimeMs).toBe(milliseconds + 60_000);
      expect(host.querySelector('[aria-label="Остановить моделирование"]')).not.toBeNull();
    }
  });
});
