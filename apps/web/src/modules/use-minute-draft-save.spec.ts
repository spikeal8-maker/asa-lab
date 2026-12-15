// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createEmptyChessDocument } from '@asa-lab/chess';
import { createInitialCheckersProjectDocument } from '@asa-lab/checkers';
import { useChessProject } from '../chess/use-chess-project';
import { useCheckersProject } from '../checkers/use-checkers-project';
import type { PublicUser } from '../api';
import { readLocalProjectDraft } from './project-local-draft';
import { PROJECT_AUTOSAVE_MS, useMinuteDraftSave } from './use-minute-draft-save';

const reactGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean };
const requests = vi.hoisted(() => ({ openProject: vi.fn(), saveDraft: vi.fn(), me: vi.fn() }));
vi.mock('../api', () => ({ api: requests }));
const save = vi.fn();
let root: Root;
let flush: () => void;

function Editor({ revision }: { revision: number | null }) {
  flush = useMinuteDraftSave(revision === null ? null : { revision }, save);
  return null;
}
function render(revision: number | null, key = 'project') {
  act(() => root.render(createElement(Editor, { key, revision })));
}

beforeEach(() => {
  reactGlobal.IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  vi.resetAllMocks();
  window.localStorage.clear();
  root = createRoot(document.createElement('div'));
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.restoreAllMocks();
  reactGlobal.IS_REACT_ACT_ENVIRONMENT = false;
});

it('does not save a clean document or postpone the first deadline during continuous editing', () => {
  expect(PROJECT_AUTOSAVE_MS).toBe(60_000);
  render(null);
  vi.advanceTimersByTime(120_000);
  for (let second = 0; second < 120; second++) {
    render(second);
    vi.advanceTimersByTime(999);
    expect(save).toHaveBeenCalledTimes(Math.floor(second / 60));
    vi.advanceTimersByTime(1);
  }
  expect(save.mock.calls).toEqual([[{ revision: 59 }], [{ revision: 119 }]]);
  vi.advanceTimersByTime(120_000);
  expect(save).toHaveBeenCalledTimes(2);
});

it('cancels a reverted edit and starts a fresh minute after a manual save', () => {
  render(1);
  vi.advanceTimersByTime(41_000);
  render(null);
  vi.advanceTimersByTime(60_000);
  expect(save).not.toHaveBeenCalled();
  render(2);
  vi.advanceTimersByTime(5_000);
  flush();
  expect(save).toHaveBeenCalledExactlyOnceWith({ revision: 2 });
  render(3);
  vi.advanceTimersByTime(59_999);
  expect(save).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1);
  expect(save).toHaveBeenLastCalledWith({ revision: 3 });
});

it('coalesces hide, page exit and unmount, then isolates the next project', () => {
  render(1);
  render(2);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('pagehide'));
  render(3, 'other');
  expect(save).toHaveBeenCalledExactlyOnceWith({ revision: 2 });
  act(() => root.render(null));
  vi.advanceTimersByTime(60_000);
  window.dispatchEvent(new Event('pagehide'));
  expect(save.mock.calls).toEqual([[{ revision: 2 }], [{ revision: 3 }]]);
});

it.each(['chess', 'checkers'] as const)(
  'writes a local %s draft immediately and a remote draft once a minute',
  async (moduleKey) => {
    const id = 'test-' + moduleKey;
    const user = { id: 'student-1' } as PublicUser;
    requests.me.mockResolvedValue({
      ok: true,
      data: { authenticated: true, navigation: { classroomManagement: false } },
    });
    requests.openProject.mockResolvedValue({
      ok: true,
      data: {
        project: { moduleKey, title: 'Партия', scope: 'personal' },
        draft: {
          document:
            moduleKey === 'chess'
              ? createEmptyChessDocument()
              : createInitialCheckersProjectDocument(user.id),
          revision: 4,
        },
        versions: [],
        result: null,
      },
    });
    requests.saveDraft.mockImplementation(async (_id, document, baseRevision) => ({
      ok: true,
      data: { draft: { document, revision: baseRevision + 1 }, result: null },
    }));
    let edit!: () => void;
    let saveNow!: () => Promise<unknown>;
    function Chess() {
      const controller = useChessProject(id);
      edit = controller.flip;
      saveNow = controller.saveNow;
      return null;
    }
    function Checkers() {
      const controller = useCheckersProject(id, user);
      edit = controller.toggleReactions;
      saveNow = controller.saveNow;
      return null;
    }
    await act(async () => root.render(createElement(moduleKey === 'chess' ? Chess : Checkers)));
    await act(async () => edit());
    const draft = readLocalProjectDraft(window.localStorage, id, moduleKey);
    expect(draft?.baseRevision).toBe(4);
    await act(async () => {
      vi.advanceTimersByTime(59_999);
    });
    expect(requests.saveDraft).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(requests.saveDraft).toHaveBeenCalledExactlyOnceWith(id, draft?.document, 4);
    expect(readLocalProjectDraft(window.localStorage, id, moduleKey)).toBeNull();
    await act(async () => edit());
    await act(async () => {
      await saveNow();
    });
    expect(requests.saveDraft).toHaveBeenLastCalledWith(id, expect.any(Object), 5);
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(requests.saveDraft).toHaveBeenCalledTimes(2);
    await act(async () => edit());
    const pending = readLocalProjectDraft(window.localStorage, id, moduleKey);
    expect(pending?.baseRevision).toBe(6);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(requests.saveDraft).toHaveBeenLastCalledWith(id, pending?.document, 6);
    await act(async () => {
      window.dispatchEvent(new Event('pagehide'));
      vi.advanceTimersByTime(60_000);
    });
    expect(requests.saveDraft).toHaveBeenCalledTimes(3);
    expect(readLocalProjectDraft(window.localStorage, id, moduleKey)).toBeNull();
  },
);
