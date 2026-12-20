// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { RoboticsEvidence, ReviewedRoboticsEvidence } from '../components/RoboticsEvidence';
import { roboticsEvidence, robotSnapshotId, withRobotSnapshot } from './robotics-evidence';

const snapshot = 'a58500fa-6f47-4e89-a739-c42c0ea62253',
  next = '200f6b69-6d8d-42b0-9e3c-d5d12833bd1b';
it('can replace and remove the robotics receipt independently of the written explanation', () => {
  const answer = 'Остановка у контрольной метки.\nЗадержка 0,5 с.';
  const attached = withRobotSnapshot(answer, snapshot);
  expect(robotSnapshotId(attached)).toBe(snapshot);
  const replaced = withRobotSnapshot(attached, next);
  expect(robotSnapshotId(replaced)).toBe(next);
  expect(withRobotSnapshot(replaced, null)).toBe(answer);
});
it('never treats arbitrary text or ambiguous references as a confirmed project', () => {
  const receipt = withRobotSnapshot('', snapshot);
  expect(robotSnapshotId('Робот выполнил задание')).toBeNull();
  expect(robotSnapshotId('[Робот ASA Lab · ./foreign]')).toBeNull();
  expect(robotSnapshotId(receipt + '\n' + receipt)).toBeNull();
});

it('attaches only a selected server revision and refuses to display an unverified reference', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    const item = { id: 'project', title: 'Ровер', revision: 3, updatedAt: '2026-12-20' };
    vi.spyOn(roboticsEvidence, 'list').mockResolvedValue({
      ok: true,
      status: 200,
      data: { items: [item], snapshots: [{ snapshotId: next, title: item.title, revision: 2 }] },
    });
    const attach = vi.spyOn(roboticsEvidence, 'attach').mockResolvedValue({
      ok: true,
      status: 201,
      data: { snapshotId: snapshot, title: item.title, revision: item.revision },
    });
    const review = vi.spyOn(roboticsEvidence, 'review').mockResolvedValue({
      ok: false,
      status: 404,
      error: { code: 'not_found', message: 'Недоступно' },
    });
    const onChange = vi.fn();
    await act(async () =>
      root.render(
        createElement(RoboticsEvidence, {
          activityRunId: 'run',
          attemptId: 'attempt',
          answer: 'Вывод',
          disabled: false,
          onChange,
        }),
      ),
    );
    expect(host.querySelector('option')?.textContent).toContain('Версия 3');
    expect(host.querySelector('a')?.getAttribute('href')).toBe(
      '/#/projects/project?module=robotics',
    );
    await act(async () =>
      [...host.querySelectorAll('button')]
        .find((el) => el.textContent === 'Прикрепить снимок')!
        .click(),
    );
    expect(attach).toHaveBeenCalledWith('run', 'attempt', item);
    const text = withRobotSnapshot('Вывод', snapshot);
    expect(onChange).toHaveBeenCalledWith(text);
    expect(host.querySelector('summary')?.textContent).toContain('2 из 4');
    await act(async () =>
      [...host.querySelectorAll<HTMLButtonElement>('details button')]
        .find((el) => el.textContent?.includes('Версия 2'))!
        .click(),
    );
    expect(onChange).toHaveBeenLastCalledWith(withRobotSnapshot('Вывод', next));
    expect(attach).toHaveBeenCalledTimes(1);
    await act(async () =>
      root.render(
        createElement(ReviewedRoboticsEvidence, {
          text,
          attemptId: 'attempt',
          classroomId: 'class',
        }),
      ),
    );
    expect(review).not.toHaveBeenCalled();
    await act(async () => host.querySelector('button')!.click());
    expect(review).toHaveBeenCalledWith('class', 'attempt', snapshot);
    expect(host.querySelector('[role=alert]')?.textContent).toContain('Не удалось подтвердить');
    expect(host.querySelector('canvas')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
