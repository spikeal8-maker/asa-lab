// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../api';
import { participantsApi, type ParticipantSettings } from '../classroom-participants-api';
import { ClassroomLearningReminders } from './LearningNotificationPreferences';
import ClassroomSettings from './ClassroomSettings';

vi.mock('./ClassroomGamesSettings', () => ({ ClassroomGamesSettings: () => 'Панель игр' }));
vi.mock('./ClassroomProjectSettings', () => ({
  ClassroomProjectSettings: () => 'Панель проектов',
}));
vi.mock('./ClassroomAiAccess', () => ({
  ClassroomAiAccess: ({ ratingVersion }: { ratingVersion: number }) =>
    'Версия рейтинга ' + ratingVersion,
}));
vi.mock('./ClassroomGradingScheme', () => ({ ClassroomGradingScheme: () => null }));

const ok = <T>(data: T) => ({ ok: true as const, status: 200, data });
const settings: ParticipantSettings = {
  periodDays: 30,
  revision: 1,
  factors: { projects: true, time: false, days: false, grades: true, logins: false },
};
const original = { revision: 3, due: false, overdue: true };

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.spyOn(participantsApi, 'roster').mockResolvedValue(ok({ settings, items: [] }));
  vi.spyOn(api, 'classLearningReminders').mockResolvedValue(ok(original));
  vi.spyOn(api, 'learningNotificationPreferences').mockResolvedValue(
    ok({
      revision: 1,
      masterEnabled: true,
      categories: {
        NC01: true,
        NC02: true,
        NC03: true,
        NC04: true,
        NC05: true,
        NC06: true,
        NC08: true,
      },
      classOverrides: {},
      classes: [{ id: 'one', title: 'Класс' }],
    }),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function render(overrides: Partial<Parameters<typeof ClassroomSettings>[0]> = {}) {
  const props = {
    classroomId: 'one',
    archived: false,
    busy: false,
    classSafeMode: false,
    legacyProtection: false,
    protectedCount: 0,
    onProperties: vi.fn(),
    onProtectionChange: vi.fn(),
    onRatingSaved: vi.fn(),
    ...overrides,
  };
  await act(async () => root.render(createElement(ClassroomSettings, props)));
  return props;
}
function button(label: string) {
  const control = [...host.querySelectorAll('button')].find(
    (item) => item.textContent?.trim() === label,
  );
  if (!control) throw Error(label);
  return control;
}
async function click(element: HTMLElement) {
  await act(async () => element.click());
}

it('does not silently clear personal access restrictions when switching off protection on a legacy class', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  const { onProtectionChange } = await render({ legacyProtection: true });
  expect(host.textContent).toContain('Сохранены прежние правила');
  expect(onProtectionChange).not.toHaveBeenCalled();
  await click(button('Сохранить личную защиту'));
  expect(onProtectionChange).toHaveBeenCalledWith(false);
  expect(confirm).not.toHaveBeenCalled();
  await click(button('Обычный доступ для всех'));
  expect(onProtectionChange).toHaveBeenCalledTimes(1);
  await click(button('Обычный доступ для всех'));
  expect(onProtectionChange).toHaveBeenLastCalledWith(false, true);
});
it('keeps archive controls read-only without hiding personal delivery preferences', async () => {
  await render({ archived: true });
  expect(host.textContent).not.toContain('Панель игр');
  expect(host.textContent).not.toContain('Панель проектов');
  expect(host.textContent).toContain('Правила игр доступны после восстановления класса');
  expect(host.textContent).toContain('Правила проектов доступны после восстановления класса');
  expect(button('Обычный доступ для всех').disabled).toBe(true);
  expect(host.querySelector<HTMLInputElement>('.classroom-safe-switch input')?.disabled).toBe(true);
  expect(host.querySelector<HTMLInputElement>('.class-reminder-settings input')?.disabled).toBe(
    true,
  );
  expect(host.querySelector<HTMLInputElement>('[data-section="personal"] input')?.disabled).toBe(
    false,
  );
});
it('restores equal weights for an old class and calculates the contribution of selected factors before saving', async () => {
  const updated = {
    ...settings,
    weights: { projects: 3, days: 1, time: 1, grades: 1, logins: 1 },
    revision: 2,
  };
  const write = vi.spyOn(participantsApi, 'mutate').mockResolvedValue(ok(updated));
  const { onRatingSaved } = await render();
  const fields = host.querySelectorAll<HTMLSelectElement>('.class-factor-row select');
  const shares = () => [...host.querySelectorAll('.class-factor-share')].map((i) => i.textContent);
  expect(shares()).toEqual(['50%', '—', '—', '—', '50%']);
  expect(fields[1]?.disabled).toBe(true);
  await act(async () => {
    fields[0]!.value = '3';
    fields[0]!.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(shares()).toEqual(['75%', '—', '—', '—', '25%']);
  await click(button('Сохранить рейтинг'));
  expect(write).toHaveBeenCalledWith(
    'one',
    'settings',
    { periodDays: 30, expectedRevision: 1, factors: settings.factors, weights: updated.weights },
    expect.any(String),
  );
  expect(onRatingSaved).toHaveBeenCalledOnce();
  expect(host.textContent).toContain('Версия рейтинга 1');
  await click(button('Равные веса'));
  expect(shares()).toEqual(['50%', '—', '—', '—', '50%']);
});
it('keeps class reminders independent from teacher preferences and ignores a late save from another class', async () => {
  const saved = { revision: 4, due: true, overdue: true };
  let finish!: (value: ReturnType<typeof ok<typeof saved>>) => void;
  const write = vi
    .spyOn(api, 'saveClassLearningReminders')
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce(ok(saved));
  const personal = vi.spyOn(api, 'saveLearningNotificationPreferences');
  const panel = (classroomId: string) =>
    act(async () => root.render(createElement(ClassroomLearningReminders, { classroomId })));
  const due = () => host.querySelector<HTMLInputElement>('input')!;
  const submit = () => button('Применить для учащихся класса');
  await panel('one');
  expect(submit().disabled).toBe(true);
  await click(due());
  await click(submit());
  expect(write).toHaveBeenCalledWith('one', { ...original, due: true });
  expect(due().disabled).toBe(true);
  await panel('two');
  await act(async () => finish(ok(saved)));
  expect(due().checked).toBe(false);
  expect(host.querySelector('[role=status]')).toBeNull();
  await click(due());
  await click(submit());
  expect(write).toHaveBeenLastCalledWith('two', { ...original, due: true });
  expect(host.textContent).toContain('Напоминания ученикам сохранены');
  expect(personal).not.toHaveBeenCalled();
  expect(submit().disabled).toBe(true);
});
