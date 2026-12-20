// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import * as api from '../../api-call';
import { GameEvidence, ReviewedGameEvidence } from '../../components/GameEvidence';

const reactGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean };
let root: Root;
let container: HTMLElement;
const record = (id: string) => ({
  id,
  color: 'white',
  game: 'chess',
  result: '1-0',
  finishedAt: '2026-05-03T14:22:00Z',
  href: '/api/learning/essay/runs/run/games/' + id,
  notation: 'e4 e5',
  moveCount: 2,
});
beforeEach(() => {
  reactGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  reactGlobal.IS_REACT_ACT_ENVIRONMENT = false;
  vi.restoreAllMocks();
});

it('attaches distinct matches without rewriting an existing answer or resubmitting', async () => {
  const items = ['a', 'b', 'c', 'd'].map(record);
  const read = vi.spyOn(api, 'call').mockResolvedValue({ ok: true, status: 200, data: { items } });
  const onChange = vi.fn();
  const answer = 'Мой разбор\n' + items[0].href;
  await act(async () =>
    root.render(
      createElement(GameEvidence, {
        tool: 'chess',
        activityRunId: 'run',
        answer,
        onChange,
        disabled: false,
      }),
    ),
  );
  expect(read.mock.calls[0][0]).toBe('/api/learning/essay/runs/run/games');
  const matches = container.querySelectorAll<HTMLInputElement>('input');
  expect(matches[0].disabled).toBe(true);
  await act(async () => matches[1].click());
  await act(async () => matches[2].click());
  expect(matches[3].disabled).toBe(true);
  const attach = [...container.querySelectorAll('button')].find(
    (button) => button.textContent === 'Приложить партии',
  )!;
  await act(async () => attach.click());
  expect(onChange).toHaveBeenCalledWith([answer, items[1].href, items[2].href, ''].join('\n'));
  expect(read).toHaveBeenCalledTimes(1);
});

it('shows only records confirmed by the teacher endpoint for the exact submission', async () => {
  const read = vi
    .spyOn(api, 'call')
    .mockResolvedValue({ ok: true, status: 200, data: { items: [record('verified')] } });
  await act(async () =>
    root.render(
      createElement(ReviewedGameEvidence, {
        classroomId: 'class',
        attemptId: 'attempt',
        text: [record('verified').href, record('pasted').href].join('\n'),
      }),
    ),
  );
  expect(read.mock.calls[0][0]).toBe('/api/classrooms/class/attempts/attempt/games');
  expect(container.textContent).toContain('Подтверждено сервером · 1 из 3');
  expect(container.textContent).toContain('неподтверждённые ссылки');
  expect(container.textContent).toContain('e4 e5');
  expect(container.textContent).not.toContain('pasted');
});
