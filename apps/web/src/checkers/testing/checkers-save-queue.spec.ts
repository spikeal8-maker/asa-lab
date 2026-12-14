import { describe, expect, it } from 'vitest';
import {
  createCheckersSaveQueue,
  readStoredCheckersBotPlayerSide,
  writeStoredCheckersBotPlayerSide,
} from '../use-checkers-project';

describe('Checkers autosave queue', () => {
  it('pauses queued and future stale writes after a revision conflict', async () => {
    const q = createCheckersSaveQueue();
    let calls = 0;
    const write = async () => {
      calls++;
      return { ok: false, status: 409 };
    };
    const results = await Promise.all([q.draft(write), q.draft(write)]);
    expect(results).toEqual([{ ok: false, status: 409 }, null]);
    expect(await q.draft(write)).toBeNull();
    expect(calls).toBe(1);
    expect(q.conflict).toBe(true);
    const other = createCheckersSaveQueue();
    await other.draft(async () => ({ ok: false, status: 503 }));
    expect(await other.draft(async () => ({ ok: true, status: 200 }))).toMatchObject({ ok: true });
  });
  it('serializes writes and continues after a rejected request', async () => {
    const queue = createCheckersSaveQueue();
    const events: string[] = [];
    let releaseFirst: (() => void) | undefined;
    const first = queue.run(
      () =>
        new Promise<void>((resolve) => {
          events.push('first:start');
          releaseFirst = () => {
            events.push('first:end');
            resolve();
          };
        }),
    );
    const second = queue.run(async () => {
      events.push('second:start');
      throw new Error('network');
    });
    const third = queue.run(async () => {
      events.push('third:start');
      return 'saved';
    });

    await Promise.resolve();
    expect(events).toEqual(['first:start']);
    releaseFirst?.();
    await first;
    await expect(second).rejects.toThrow('network');
    await expect(third).resolves.toBe('saved');
    expect(events).toEqual(['first:start', 'first:end', 'second:start', 'third:start']);
  });
});
describe('Checkers bot-side resume preference', () => {
  it('stores and restores only valid player sides', () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    };

    expect(readStoredCheckersBotPlayerSide(storage, 'project-1')).toBeNull();
    writeStoredCheckersBotPlayerSide(storage, 'project-1', 'dark');
    expect(readStoredCheckersBotPlayerSide(storage, 'project-1')).toBe('dark');

    values.set('asa-lab:checkers:project-1:bot-player-side', 'broken');
    expect(readStoredCheckersBotPlayerSide(storage, 'project-1')).toBeNull();
  });
});
