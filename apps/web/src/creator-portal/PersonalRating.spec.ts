// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PersonalRatingV2 } from '@asa-lab/contracts';
import * as apiCall from '../api-call';
import { portalMutationCompleted, setPortalSessionKey } from '../portal-requests';
import { setTelemetryContext } from '../telemetry-context';
import { useProgressLifetime, type OwnProgressActor } from './personal-progress';
import { PersonalRating, usePersonalRating } from './PersonalRating';

const account = { kind: 'account', accountId: 'author', displayName: 'Автор' } as const;
const seat = {
  kind: 'seat',
  seatId: 'seat',
  classroomId: 'class',
  displayName: 'Ученик',
  avatarKey: null,
} as const;
const summary: PersonalRatingV2 = {
  scope: { kind: 'account', accountId: 'author' },
  version: 'v2',
  value: 163,
  points: { projects: 10, publications: 20, reactions: 8, learning: 100, teaching: 25 },
  history: [{ category: 'teaching', delta: 25, at: '2026-10-12T08:00:00Z', reason: 'earned' }],
  nextCursor: 'page-2',
};
const success = (data: PersonalRatingV2): apiCall.ApiResult<PersonalRatingV2> => ({
  ok: true,
  status: 200,
  data,
});
const failure = (status: number): apiCall.ApiResult<PersonalRatingV2> => ({
  ok: false,
  status,
  error: { code: 'unavailable', message: 'private' },
});
const empty: PersonalRatingV2 = {
  ...summary,
  value: 0,
  points: { projects: 0, publications: 0, reactions: 0, learning: 0, teaching: 0 },
  history: [],
  nextCursor: null,
};
function Harness({ actor }: { actor: OwnProgressActor }) {
  const lifetime = useProgressLifetime(actor);
  const rating = usePersonalRating(actor, lifetime);
  return createElement(PersonalRating, { key: lifetime.key, actor, lifetime, rating });
}
let host: HTMLDivElement;
let root: Root;
const render = async (actor: OwnProgressActor = account) =>
  act(async () => root.render(createElement(Harness, { actor })));
const trigger = () =>
  host.querySelector<HTMLButtonElement>('[data-testid="personal-rating-trigger"]');
const click = async (button: HTMLButtonElement | null) => act(async () => button!.click());
const more = () => click(host.querySelector<HTMLButtonElement>('.personal-rating-body button'));
const ready = () =>
  setTelemetryContext(
    { kind: 'account', accountId: 'author', workspaceId: 'personal' },
    true,
    'home',
  );
const dialogProto = HTMLDialogElement.prototype;
const { showModal, close } = dialogProto;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  dialogProto.showModal = function () {
    this.open = true;
  };
  dialogProto.close = function () {
    this.open = false;
  };
  ready();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  dialogProto.showModal = showModal;
  dialogProto.close = close;
  setTelemetryContext(null, false, 'unknown');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Private earned rating on Home', () => {
  it.each([
    success(empty),
    failure(403),
    failure(503),
    success({ ...summary, scope: { kind: 'account', accountId: 'other' } }),
  ])('renders nothing for a missing, zero, denied or foreign rating %#', async (response) => {
    const read = vi.spyOn(apiCall, 'call').mockResolvedValue(response);
    await render();
    expect(host.textContent).toBe('');
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('uses the active Seat and rejects a different classroom even if the seat matches', async () => {
    setTelemetryContext({ kind: 'student', classId: 'class', seatId: 'seat' }, true, 'home');
    const read = vi
      .spyOn(apiCall, 'call')
      .mockResolvedValueOnce(
        success({ ...summary, scope: { kind: 'seat', seatId: 'seat', classroomId: 'other' } }),
      )
      .mockResolvedValue(
        success({ ...summary, scope: { kind: 'seat', seatId: 'seat', classroomId: 'class' } }),
      );
    await render(seat);
    expect(trigger()).toBeNull();
    await act(async () =>
      portalMutationCompleted('/api/projects/p/publication', { method: 'POST' }),
    );
    expect(trigger()?.querySelector('strong')?.textContent).toBe('163 балла');
    expect(read).toHaveBeenCalledWith(
      '/api/class-join/progress/rating',
      expect.objectContaining({ method: 'POST', body: '{}' }),
    );
    await act(async () =>
      portalMutationCompleted('/api/class-join/progress/rating', { method: 'POST' }),
    );
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('opens without refetching, retries the same cursor after failure and appends signed changes', async () => {
    const read = vi
      .spyOn(apiCall, 'call')
      .mockResolvedValueOnce(success(summary))
      .mockResolvedValueOnce(failure(503))
      .mockResolvedValueOnce(
        success({
          ...summary,
          history: [
            { category: 'reactions', delta: -8, at: '2026-10-11T08:00:00Z', reason: 'withdrawn' },
          ],
          nextCursor: null,
        }),
      );
    await render();
    await render({ ...account, displayName: 'Новое имя' });
    await click(trigger());
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(
      '/api/progress/rating',
      expect.objectContaining({ method: 'POST', body: '{}' }),
    );
    expect(host.querySelector('dialog[open] h2')?.textContent).toBe('Личный рейтинг');
    for (const [category, value] of Object.entries(summary.points)) {
      expect(
        host.querySelector('[data-testid="rating-points-' + category + '"]')?.textContent,
      ).toBe(String(value));
    }
    await more();
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(host.querySelector('li')?.textContent).toContain('+25');
    await more();
    expect(host.querySelector('ol')?.textContent).toContain('-8');
    expect(host.querySelectorAll('li')).toHaveLength(2);
    expect(document.activeElement).toBe(host.querySelectorAll('li')[1]);
    expect(read.mock.calls.slice(1).map(([, init]) => init?.body)).toEqual([
      '{"cursor":"page-2"}',
      '{"cursor":"page-2"}',
    ]);
    expect(host.querySelector('.personal-rating-body button')).toBeNull();
    await click(host.querySelector('.personal-rating-heading button'));
    expect(host.querySelector('dialog')).toBeNull();
  });

  it.each([400, 409])(
    'starts over once after a stale cursor (%s) and closes the old history',
    async (status) => {
      const read = vi
        .spyOn(apiCall, 'call')
        .mockResolvedValueOnce(success(summary))
        .mockResolvedValueOnce(failure(status))
        .mockResolvedValueOnce(
          success({ ...empty, value: 100, points: { ...empty.points, learning: 100 } }),
        );
      await render();
      await click(trigger());
      await more();
      expect(read.mock.calls.map(([, init]) => init?.body)).toEqual([
        '{}',
        '{"cursor":"page-2"}',
        '{}',
      ]);
      expect(trigger()?.querySelector('strong')?.textContent).toBe('100 баллов');
      expect(host.querySelector('dialog')).toBeNull();
      expect(host.querySelector('li')).toBeNull();
    },
  );

  it.each([
    failure(401),
    failure(403),
    success({ ...summary, scope: { kind: 'account', accountId: 'other' } }),
  ])('retires the visible history after lost authority on a later page %#', async (response) => {
    vi.spyOn(apiCall, 'call')
      .mockResolvedValueOnce(success(summary))
      .mockResolvedValueOnce(response)
      .mockResolvedValue(failure(403));
    await render();
    await click(trigger());
    await more();
    expect(host.textContent).toBe('');
    expect(host.querySelector('dialog')).toBeNull();
  });
  it.each(['status', 'versions/v/restore', 'draft'])(
    'refreshes on %s and ignores renaming a project',
    async (action) => {
      const call = vi
        .spyOn(apiCall, 'call')
        .mockResolvedValueOnce(success(summary))
        .mockResolvedValue(success(empty));
      await render();
      await act(async () => portalMutationCompleted('/api/projects/p', { method: 'PATCH' }));
      expect(call).toHaveBeenCalledTimes(1);
      await act(async () =>
        portalMutationCompleted('/api/projects/p/' + action, {
          method: action === 'draft' ? 'PUT' : 'POST',
        }),
      );
      expect(call).toHaveBeenCalledTimes(2);
      expect(trigger()).toBeNull();
    },
  );
  it('retires the dialog and pending cursor synchronously when the same account receives new grants', async () => {
    let resolve!: (result: apiCall.ApiResult<PersonalRatingV2>) => void;
    const pending = new Promise<apiCall.ApiResult<PersonalRatingV2>>((done) => {
      resolve = done;
    });
    const read = vi
      .spyOn(apiCall, 'call')
      .mockResolvedValueOnce(success(summary))
      .mockReturnValueOnce(pending)
      .mockResolvedValue(success(empty));
    await render();
    await click(trigger());
    await more();
    const previous = read.mock.calls[1]![1]!.signal;
    await act(async () => setPortalSessionKey('replacement'));
    expect(previous?.aborted).toBe(true);
    expect(host.querySelector('dialog')).toBeNull();
    await act(async () => resolve(success({ ...summary, nextCursor: null })));
    expect(host.textContent).toBe('');
    expect(read).toHaveBeenCalledTimes(3);
  });
});
