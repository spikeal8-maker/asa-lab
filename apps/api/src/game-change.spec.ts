import { afterEach, expect, it, vi } from 'vitest';
import { changed, readOnChange, readInbox, resolveGameSeat } from './game-change';

afterEach(() => vi.useRealTimers());
it('catches a commit during the initial authorized read and uses fresh state', async () => {
  let reads = 0;
  const read = async () => {
    reads++;
    if (reads === 1) changed('checkers:match:one');
    return reads;
  };
  expect(await readOnChange('checkers:match:one', read, () => 3000)).toBe(2);
});
it('does not wake other games and always rechecks authorization after waiting', async () => {
  vi.useFakeTimers();
  const read = vi.fn().mockResolvedValueOnce('allowed').mockRejectedValueOnce(new Error('revoked'));
  const ready = readOnChange('chess:match:two', read, () => 3500);
  changed('checkers:match:two');
  await vi.advanceTimersByTimeAsync(500);
  expect(read).toHaveBeenCalledTimes(1);
  changed('chess:match:two');
  await expect(ready).rejects.toThrow('revoked');
  expect(vi.getTimerCount()).toBe(0);
});
it('bounds concurrent waits, rechecks on timeout and releases slots', async () => {
  vi.useFakeTimers();
  const key = 'chess:match:three';
  const read = vi.fn().mockResolvedValue('current');
  const jobs = Array.from({ length: 10 }, () => readOnChange(key, read, () => 60000));
  await vi.advanceTimersByTimeAsync(1);
  expect(vi.getTimerCount()).toBe(8);
  await vi.advanceTimersByTimeAsync(5000);
  await Promise.all(jobs);
  expect(read).toHaveBeenCalledTimes(18);
  expect(vi.getTimerCount()).toBe(0);
});

it('waits only for the recipient and does not repeat idle database reads', async () => {
  vi.useFakeTimers();
  const blank = { playerId: 'a', incoming: [] };
  const read = vi.fn().mockResolvedValue(blank);
  const asleep = readInbox('chess', read);
  await vi.advanceTimersByTimeAsync(1);
  changed('chess:player:b');
  changed('checkers:player:a');
  await vi.advanceTimersByTimeAsync(26000);
  expect(await asleep).toBe(blank);
  expect(read).toHaveBeenCalledTimes(1);
  const live = readInbox('chess', read);
  await vi.advanceTimersByTimeAsync(1);
  read.mockResolvedValue({ playerId: 'a', incoming: [{ id: 'one' }] });
  changed('chess:player:a');
  expect((await live).incoming).toHaveLength(1);
  expect(read).toHaveBeenCalledTimes(3);
  expect(vi.getTimerCount()).toBe(0);
});

it('wakes the creator on PIN acceptance and drops unused PIN aliases', async () => {
  vi.useFakeTimers();
  const read = vi.fn().mockResolvedValue('open');
  const subscribe = () =>
    readOnChange(
      'chess:invitation:private',
      read,
      () => 10000,
      () => ['chess:invitation:0123'],
    );
  const job = subscribe();
  await vi.advanceTimersByTimeAsync(1);
  read.mockResolvedValue('accepted');
  changed('chess:invitation:0123');
  expect(await job).toBe('accepted');
  const idle = subscribe();
  await vi.advanceTimersByTimeAsync(10000);
  await idle;
  expect(read).toHaveBeenCalledTimes(3);
  expect(vi.getTimerCount()).toBe(0);
});

it('rechecks the authorized inbox on a signal during its initial read, even with no waiter yet', async () => {
  vi.useFakeTimers();
  const read = vi
    .fn()
    .mockImplementationOnce(async () => {
      changed('checkers:player:one');
      return { playerId: 'one', incoming: [] };
    })
    .mockRejectedValueOnce(new Error('revoked'));
  await expect(readInbox('checkers', read)).rejects.toThrow('revoked');
  expect(read).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

it('shares only pending opposite-game seat checks and revalidates the next read', async () => {
  const resolve = vi.fn().mockResolvedValue(null).mockResolvedValueOnce({ seatId: 'private' });
  const seats = { resolve };
  const first = resolveGameSeat(seats, 'seat', 'chess');
  const same = resolveGameSeat(seats, 'seat', 'chess');
  const action = resolveGameSeat(seats, 'seat');
  const different = resolveGameSeat(seats, 'other', 'checkers');
  const otherApp = resolveGameSeat({ resolve }, 'seat', 'checkers');
  const second = resolveGameSeat(seats, 'seat', 'checkers');
  const third = resolveGameSeat(seats, 'seat', 'checkers');
  const hash = await first;
  expect(hash).toEqual(expect.any(String));
  expect(hash).not.toBe('seat');
  expect(await second).toBe(hash);
  expect(await Promise.all([same, action, different, otherApp, third])).toEqual([
    null,
    null,
    null,
    null,
    null,
  ]);
  expect(resolve).toHaveBeenCalledTimes(6);
  expect(await resolveGameSeat(seats, 'seat', 'chess')).toBeNull();
  expect(resolve).toHaveBeenCalledTimes(7);
});

it('forgets failed or revoked seat checks even if no peer arrives', async () => {
  const resolve = vi
    .fn()
    .mockRejectedValueOnce(Error('failed'))
    .mockResolvedValueOnce(null)
    .mockResolvedValue({ seatId: 'new' });
  const seats = { resolve };
  await expect(resolveGameSeat(seats, 'seat', 'chess')).rejects.toThrow('failed');
  expect(await resolveGameSeat(seats, 'seat', 'checkers')).toBeNull();
  expect(await resolveGameSeat(seats, 'seat', 'chess')).toEqual(expect.any(String));
  expect(resolve).toHaveBeenCalledTimes(3);
});
