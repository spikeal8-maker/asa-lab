// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { STUDIO_EV3_MARK_EXAMPLE } from '@asa-lab/robotics/document';
import { createStudioEmptyField } from '@asa-lab/robotics/world-document';
import { StudioDrivePanel } from '../StudioDrivePanel';
import { StudioHardwarePanel } from '../StudioHardwarePanel';
import { ev3SensorPoint } from '../studio-ev3-preview';

it('protects edited Python drafts and adapts the commands to the selected controller', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  const onChange = vi.fn();
  const host = document.createElement('div');
  const root = createRoot(host);
  const program = { active: true, source: 'wait(0.2)', pythonEdited: true };
  const render = (ev3: boolean, mode: 'python' | 'cpp', running = false) =>
    act(() => {
      root.render(
        createElement(StudioDrivePanel, {
          program: { ...program, mode },
          ev3,
          hasSerial: !ev3,
          onHistory: vi.fn(),
          running,
          error: null,
          onChange,
        }),
      );
    });
  const example = () =>
    Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('S3'));
  try {
    await render(false, 'python');
    expect(example()).toBeUndefined();
    await render(false, 'cpp');
    expect(host.textContent).toContain('Serial.println');
    expect(host.textContent).not.toContain('sensors.on_mark()');
    await render(true, 'cpp');
    expect(host.textContent).toContain('sensors.on_mark()');
    expect(host.textContent).not.toContain('Serial.println');
    expect(host.querySelector('button[aria-label="Последовательный монитор"]')).toBeNull();
    expect(example()).toBeUndefined();
    await render(true, 'python');
    expect(host.textContent).toContain('if sensors.color() == "#ff0000":');
    example()!.click();
    expect(onChange).not.toHaveBeenCalled();
    example()!.click();
    expect(onChange).toHaveBeenCalledWith({
      ...program,
      mode: 'python',
      source: STUDIO_EV3_MARK_EXAMPLE,
    });
    await render(true, 'python', true);
    expect(example()?.disabled).toBe(true);
  } finally {
    await act(() => root.unmount());
    confirm.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('shows the colour and surface under the moving S3 in the ports panel', () => {
  const { field, initialPose } = createStudioEmptyField();
  const point = ev3SensorPoint(initialPose);
  const mark = {
    id: 'target',
    kind: 'area' as const,
    color: '#478fff',
    xMeters: point.xMeters - 0.02,
    yMeters: point.yMeters - 0.02,
    widthMeters: 0.04,
    heightMeters: 0.04,
  };
  const read = (offset: number, port = 'S3', ev3S2 = true) => {
    const host = document.createElement('div');
    host.innerHTML = renderToStaticMarkup(
      createElement(StudioHardwarePanel, {
        assembly: { version: 1, selected: 'ev3', arms: {}, ev3S2 },
        pose: { ...initialPose, yMeters: initialPose.yMeters + offset },
        field: { ...field, floorMarks: [mark] },
        error: null,
        onEdit: () => {},
      }),
    );
    return host.querySelector(`output[aria-label="Цвет ${port} на поле"]`)?.textContent;
  };
  expect(read(0)).toBe('#478fff · разметка');
  expect(read(0, 'S2')).toBe('#ffffff · пол');
  expect(read(0, 'S2', false)).toBeUndefined();
  expect(read(0.1)).toBe('#ffffff · пол');
});
