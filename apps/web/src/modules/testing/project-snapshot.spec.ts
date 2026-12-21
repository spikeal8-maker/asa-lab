import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  // The production module subscribes at import time only in a browser.
  vi.stubGlobal('window', {});
  return {
    saveProjectSnapshot: vi.fn(),
    loggedOut: undefined as (() => void) | undefined,
  };
});

vi.mock('../../api', () => ({
  api: { saveProjectSnapshot: mocks.saveProjectSnapshot },
}));
vi.mock('../../session-fetch', () => ({
  onSessionLoggedOut: (callback: () => void) => {
    mocks.loggedOut = callback;
  },
}));

import {
  captureProjectSnapshot,
  isProjectSnapshotConfirmed,
  registerProjectSnapshotSource,
  sendProjectSnapshot,
  setProjectSnapshotWriteAllowed,
  startProjectSnapshots,
} from '../project-snapshot';

const canvas = () => ({ width: 640, height: 360 }) as HTMLCanvasElement;
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe('project snapshot delivery', () => {
  beforeEach(() => {
    mocks.saveProjectSnapshot.mockReset();
    mocks.saveProjectSnapshot.mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('document', {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({
          fillStyle: '',
          fillRect: vi.fn(),
          drawImage: vi.fn(),
        }),
        toDataURL: () => 'data:image/webp;base64,c25hcHNob3Q=',
      }),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    mocks.loggedOut?.();
    vi.unstubAllGlobals();
  });

  it('defers only timer captures while an editor is busy and rearms after stop', async () => {
    vi.useFakeTimers();
    const page = Object.assign(new EventTarget(), {
      visibilityState: 'visible',
      createElement: document.createElement,
    });
    vi.stubGlobal('document', page);
    vi.stubGlobal(
      'window',
      Object.assign(new EventTarget(), { setTimeout, clearTimeout, setInterval, clearInterval }),
    );
    const capture = vi.fn(canvas);
    const id = 'live-display';
    const release = registerProjectSnapshotSource(id, capture, () => 2);
    let busy = true;
    let stop = startProjectSnapshots(id, { deferPeriodic: () => busy });
    try {
      await vi.advanceTimersByTimeAsync(60_000);
      expect(capture).not.toHaveBeenCalled();
      page.visibilityState = 'hidden';
      page.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
      expect(capture).toHaveBeenCalledTimes(1);
      window.dispatchEvent(new Event('pagehide'));
      await vi.advanceTimersByTimeAsync(0);
      expect(capture).toHaveBeenCalledTimes(2);
      page.visibilityState = 'visible';
      busy = false;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(capture).toHaveBeenCalledTimes(3);
      stop();
      stop = startProjectSnapshots(id);
      await vi.advanceTimersByTimeAsync(4_000);
      expect(capture).toHaveBeenCalledTimes(4);
      expect(mocks.saveProjectSnapshot).toHaveBeenCalledTimes(1);
    } finally {
      stop();
      release();
    }
    await vi.advanceTimersByTimeAsync(60_000);
    expect(capture).toHaveBeenCalledTimes(4);
  });

  it.each([0, 401, 409, 500])(
    'keeps identical bytes retryable after HTTP %s and deduplicates only success',
    async (status) => {
      mocks.saveProjectSnapshot
        .mockResolvedValueOnce({
          ok: false,
          status,
          error: {
            code: status === 409 ? 'project_revision_conflict' : 'request_failed',
            message: 'Failed',
          },
        })
        .mockResolvedValueOnce({ ok: true, status: 200, data: { snapshot: {} } });
      const release = registerProjectSnapshotSource(
        'retry-project',
        () => ({ width: 640, height: 360 }) as HTMLCanvasElement,
        () => 4,
      );

      expect(isProjectSnapshotConfirmed('retry-project', 4)).toBe(false);
      await expect(sendProjectSnapshot('retry-project')).resolves.toBe(false);
      expect(isProjectSnapshotConfirmed('retry-project', 4)).toBe(false);
      await expect(sendProjectSnapshot('retry-project')).resolves.toBe(true);
      expect(isProjectSnapshotConfirmed('retry-project', 4)).toBe(true);
      await expect(sendProjectSnapshot('retry-project')).resolves.toBe(false);
      expect(isProjectSnapshotConfirmed('retry-project', 4)).toBe(true);
      expect(mocks.saveProjectSnapshot).toHaveBeenCalledTimes(2);
      release();
      expect(isProjectSnapshotConfirmed('retry-project', 4)).toBe(false);
    },
  );

  it('requires a fresh guarded capture before a new registration can reuse confirmed bytes', async () => {
    const releaseOld = registerProjectSnapshotSource('remounted', canvas, () => 4);
    expect(await sendProjectSnapshot('remounted')).toBe(true);
    expect(isProjectSnapshotConfirmed('remounted', 4)).toBe(true);
    const releaseNew = registerProjectSnapshotSource('remounted', canvas, () => 4);
    expect(isProjectSnapshotConfirmed('remounted', 4)).toBe(false);

    expect(await sendProjectSnapshot('remounted')).toBe(false);
    expect(isProjectSnapshotConfirmed('remounted', 4)).toBe(true);
    releaseOld();
    expect(isProjectSnapshotConfirmed('remounted', 4)).toBe(true);
    expect(mocks.saveProjectSnapshot).toHaveBeenCalledTimes(1);
    releaseNew();
    expect(isProjectSnapshotConfirmed('remounted', 4)).toBe(false);
  });

  it('does not treat a failed fresh capture as the previous confirmed picture', async () => {
    let ready = true;
    registerProjectSnapshotSource(
      'unreadable',
      () => (ready ? canvas() : null),
      () => 4,
    );
    expect(await sendProjectSnapshot('unreadable')).toBe(true);
    ready = false;
    expect(await sendProjectSnapshot('unreadable')).toBe(false);
    expect(isProjectSnapshotConfirmed('unreadable', 4)).toBe(false);
    ready = true;
    expect(await sendProjectSnapshot('unreadable')).toBe(false);
    expect(isProjectSnapshotConfirmed('unreadable', 4)).toBe(true);
    expect(mocks.saveProjectSnapshot).toHaveBeenCalledTimes(1);
  });

  it('clears confirmation when write access is denied and requires a fresh capture on return', async () => {
    registerProjectSnapshotSource('permission', canvas, () => 4);
    expect(await sendProjectSnapshot('permission')).toBe(true);
    setProjectSnapshotWriteAllowed('permission', false);
    expect(isProjectSnapshotConfirmed('permission', 4)).toBe(false);
    expect(await sendProjectSnapshot('permission')).toBe(false);
    setProjectSnapshotWriteAllowed('permission', true);
    expect(isProjectSnapshotConfirmed('permission', 4)).toBe(false);
    expect(await sendProjectSnapshot('permission')).toBe(false);
    expect(isProjectSnapshotConfirmed('permission', 4)).toBe(true);
    expect(mocks.saveProjectSnapshot).toHaveBeenCalledTimes(1);
  });

  it('never confirms a replacement registration from the previous source late acknowledgement', async () => {
    const response = deferred<{ ok: boolean }>();
    registerProjectSnapshotSource('replaced-ack', canvas, () => 4);
    mocks.saveProjectSnapshot.mockReturnValueOnce(response.promise);
    const attempt = sendProjectSnapshot('replaced-ack');
    await Promise.resolve();
    registerProjectSnapshotSource('replaced-ack', canvas, () => 4);
    response.resolve({ ok: true });
    expect(await attempt).toBe(false);
    expect(isProjectSnapshotConfirmed('replaced-ack', 4)).toBe(false);
    expect(await sendProjectSnapshot('replaced-ack')).toBe(true);
    expect(isProjectSnapshotConfirmed('replaced-ack', 4)).toBe(true);
    expect(mocks.saveProjectSnapshot).toHaveBeenCalledTimes(2);
  });

  it('clears a confirmed image on logout even if the next identity opens the same revision', async () => {
    registerProjectSnapshotSource('new-identity', canvas, () => 4);
    expect(await sendProjectSnapshot('new-identity')).toBe(true);
    expect(isProjectSnapshotConfirmed('new-identity', 4)).toBe(true);
    mocks.loggedOut?.();
    expect(isProjectSnapshotConfirmed('new-identity', 4)).toBe(false);
    registerProjectSnapshotSource('new-identity', canvas, () => 4);
    expect(isProjectSnapshotConfirmed('new-identity', 4)).toBe(false);
    expect(await sendProjectSnapshot('new-identity')).toBe(true);
    expect(isProjectSnapshotConfirmed('new-identity', 4)).toBe(true);
    expect(mocks.saveProjectSnapshot).toHaveBeenCalledTimes(2);
  });

  it('does not capture a canvas while no confirmed revision is available', async () => {
    const capture = vi.fn(() => ({ width: 640, height: 360 }) as HTMLCanvasElement);
    const release = registerProjectSnapshotSource('dirty-project', capture, () => null);

    await expect(sendProjectSnapshot('dirty-project')).resolves.toBe(false);
    expect(capture).not.toHaveBeenCalled();
    expect(mocks.saveProjectSnapshot).not.toHaveBeenCalled();
    release();
  });

  it.each([0, -1, NaN, 1.5])('rejects invalid confirmed revision %s', async (revision) => {
    const capture = vi.fn(canvas);
    registerProjectSnapshotSource('invalid', capture, () => revision);
    expect(await sendProjectSnapshot('invalid')).toBe(false);
    expect(capture).not.toHaveBeenCalled();
  });

  it.each([null, 5])(
    'discards an asynchronous canvas when revision changes to %s',
    async (next) => {
      let revision: number | null = 4;
      const raster = deferred<HTMLCanvasElement>();
      registerProjectSnapshotSource(
        'raster',
        () => raster.promise,
        () => revision,
      );
      const attempt = sendProjectSnapshot('raster');
      revision = next;
      raster.resolve(canvas());
      expect(await attempt).toBe(false);
      expect(mocks.saveProjectSnapshot).not.toHaveBeenCalled();
    },
  );

  it('discards an old registration even when its revision number still matches', async () => {
    const raster = deferred<HTMLCanvasElement>();
    const release = registerProjectSnapshotSource(
      'replaced',
      () => raster.promise,
      () => 4,
    );
    const attempt = sendProjectSnapshot('replaced');
    registerProjectSnapshotSource('replaced', canvas, () => 4);
    release(); // Cleanup from the old editor must not remove the new source.
    raster.resolve(canvas());
    expect(await attempt).toBe(false);
    expect(mocks.saveProjectSnapshot).not.toHaveBeenCalled();
    mocks.saveProjectSnapshot.mockResolvedValue({ ok: true });
    expect(await sendProjectSnapshot('replaced')).toBe(true);
  });

  it('does not publish a capture after unmount or logout', async () => {
    const raster = deferred<HTMLCanvasElement>();
    registerProjectSnapshotSource(
      'logout-capture',
      () => raster.promise,
      () => 4,
    );
    const attempt = captureProjectSnapshot('logout-capture');
    mocks.loggedOut?.();
    raster.resolve(canvas());
    expect(await attempt).toBeNull();
    expect(mocks.saveProjectSnapshot).not.toHaveBeenCalled();
  });

  it('reuploads identical image bytes for a new confirmed draft revision', async () => {
    let revision = 4;
    registerProjectSnapshotSource('new-revision', canvas, () => revision);
    mocks.saveProjectSnapshot.mockResolvedValue({ ok: true });
    expect(await sendProjectSnapshot('new-revision')).toBe(true);
    expect(isProjectSnapshotConfirmed('new-revision', 4)).toBe(true);
    revision = 5; // A nonvisual edit still changes the immutable card URL.
    expect(isProjectSnapshotConfirmed('new-revision', 4)).toBe(false);
    expect(isProjectSnapshotConfirmed('new-revision', 5)).toBe(false);
    expect(await sendProjectSnapshot('new-revision')).toBe(true);
    expect(isProjectSnapshotConfirmed('new-revision', 5)).toBe(true);
    expect(await sendProjectSnapshot('new-revision')).toBe(false);
    expect(mocks.saveProjectSnapshot.mock.calls.map((call) => call[2])).toEqual([4, 5]);
  });

  it('shares overlapping triggers and releases the slot after the response', async () => {
    const response = deferred<{ ok: boolean }>();
    const capture = vi.fn(canvas);
    registerProjectSnapshotSource('single-flight', capture, () => 4);
    mocks.saveProjectSnapshot.mockReturnValue(response.promise);
    const first = sendProjectSnapshot('single-flight');
    const second = sendProjectSnapshot('single-flight', { unloading: true });
    await Promise.resolve();
    expect(capture).toHaveBeenCalledTimes(1);
    expect(mocks.saveProjectSnapshot).toHaveBeenCalledTimes(1);
    response.resolve({ ok: true });
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(await sendProjectSnapshot('single-flight')).toBe(false);
  });

  it('recovers from a real stale-revision response only after a fresh confirmed capture', async () => {
    let confirmedRevision = 4;
    let databaseRevision = 4;
    const response = deferred<{ ok: boolean; status: number }>();
    registerProjectSnapshotSource('cas-race', canvas, () => confirmedRevision);
    mocks.saveProjectSnapshot.mockImplementationOnce((_project, _image, revision) => {
      databaseRevision += 1; // Another writer commits while this PUT is in flight.
      expect(revision).not.toBe(databaseRevision);
      return response.promise;
    });
    const stale = sendProjectSnapshot('cas-race');
    await Promise.resolve();
    response.resolve({ ok: false, status: 409 });
    expect(await stale).toBe(false);
    // No blind fetch/rebase/retry or invented acknowledgement on conflict.
    expect(mocks.saveProjectSnapshot).toHaveBeenCalledTimes(1);
    confirmedRevision = databaseRevision;
    mocks.saveProjectSnapshot.mockImplementation(async (_project, _image, revision) => ({
      ok: revision === databaseRevision,
      status: revision === databaseRevision ? 200 : 409,
    }));
    expect(await sendProjectSnapshot('cas-race')).toBe(true);
    expect(mocks.saveProjectSnapshot.mock.calls.map((call) => call[2])).toEqual([4, 5]);
  });

  it('never lets a late pre-logout acknowledgement suppress the new identity capture', async () => {
    const oldResponse = deferred<{ ok: boolean }>();
    registerProjectSnapshotSource('late-ack', canvas, () => 4);
    mocks.saveProjectSnapshot.mockReturnValueOnce(oldResponse.promise);
    const old = sendProjectSnapshot('late-ack');
    await Promise.resolve();
    mocks.loggedOut?.();
    registerProjectSnapshotSource('late-ack', canvas, () => 4);
    mocks.saveProjectSnapshot.mockResolvedValue({ ok: true });
    oldResponse.resolve({ ok: true });
    expect(await old).toBe(false);
    expect(await sendProjectSnapshot('late-ack')).toBe(true);
    expect(mocks.saveProjectSnapshot).toHaveBeenCalledTimes(2);
  });

  it('releases single-flight after a thrown transport error so retry remains possible', async () => {
    registerProjectSnapshotSource('throw', canvas, () => 4);
    mocks.saveProjectSnapshot
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ ok: true });
    expect(await sendProjectSnapshot('throw')).toBe(false);
    expect(await sendProjectSnapshot('throw')).toBe(true);
  });

  it('releases a stalled capture after its deadline and never publishes its late canvas', async () => {
    vi.useFakeTimers();
    const stalled = deferred<HTMLCanvasElement>();
    const capture = vi.fn().mockReturnValueOnce(stalled.promise).mockImplementation(canvas);
    registerProjectSnapshotSource('stalled', capture, () => 4);
    const attempt = sendProjectSnapshot('stalled');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await attempt).toBe(false);
    expect(mocks.saveProjectSnapshot).not.toHaveBeenCalled();
    expect(await sendProjectSnapshot('stalled')).toBe(true);
    stalled.resolve(canvas());
    await Promise.resolve();
    expect(mocks.saveProjectSnapshot).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts a stalled PUT, releases the slot and ignores a late success', async () => {
    vi.useFakeTimers();
    const response = deferred<{ ok: boolean }>();
    registerProjectSnapshotSource('stalled-put', canvas, () => 4);
    // Deliberately ignore abort here: even a noncooperative transport cannot ACK late.
    mocks.saveProjectSnapshot.mockReturnValueOnce(response.promise);
    const attempt = sendProjectSnapshot('stalled-put');
    await Promise.resolve();
    const signal = mocks.saveProjectSnapshot.mock.calls[0]![3].signal as AbortSignal;
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(signal.aborted).toBe(true);
    expect(await attempt).toBe(false);
    response.resolve({ ok: true });
    await Promise.resolve();
    // Identical bytes remain unacknowledged after timeout, despite late success.
    expect(await sendProjectSnapshot('stalled-put')).toBe(true);
    expect(mocks.saveProjectSnapshot).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});
