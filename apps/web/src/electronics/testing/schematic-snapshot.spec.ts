/* @vitest-environment jsdom */
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { SchematicEditor } from '../../pages/SchematicEditor';

const probe = vi.hoisted(() => ({
  release: vi.fn(),
  stop: vi.fn(),
  register: vi.fn(),
  start: vi.fn(),
  controller: {
    status: 'loading',
    saveStatus: 'saved',
    serverRevision: 1,
    simulationRunning: false,
    simulationPacing: { read: () => ({ phase: 'running' }) },
    stageRef: { current: null },
  },
}));

vi.mock('../use-electronics-workbench', () => ({
  useElectronicsWorkbench: () => ({ ...probe.controller }),
}));
vi.mock('../../modules/project-snapshot', () => ({
  registerProjectSnapshotSource: probe.register,
  startProjectSnapshots: probe.start,
  SNAPSHOT_WIDTH: 480,
}));

it('keeps a pending thumbnail registered across run and stop, then replaces it on revision change', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  probe.register.mockReturnValue(probe.release);
  probe.start.mockReturnValue(probe.stop);
  const root = createRoot(document.createElement('div'));
  const render = () =>
    act(() =>
      root.render(
        createElement(SchematicEditor, {
          projectId: 'live-display',
          user: { id: 'student', displayName: 'Student', email: null },
          onBack: () => {},
        }),
      ),
    );
  const deferred = () => probe.start.mock.calls.at(-1)![1].deferPeriodic();
  try {
    render();
    expect(deferred()).toBe(false);
    probe.controller.simulationRunning = true;
    render();
    expect(deferred()).toBe(true);
    probe.controller.simulationRunning = false;
    render();
    expect(deferred()).toBe(false);
    expect(probe.stop).toHaveBeenCalledTimes(2);
    expect(probe.register).toHaveBeenCalledTimes(1);
    expect(probe.release).not.toHaveBeenCalled();
    probe.controller.serverRevision = 2;
    render();
    expect(probe.release).toHaveBeenCalledTimes(1);
    expect(probe.register.mock.calls.at(-1)![2]()).toBe(2);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
