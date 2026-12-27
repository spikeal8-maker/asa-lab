import type pg from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareLegacyMaterial } from './learning-media-objects.js';
import { LearningMediaBackfillService } from './learning-media-backfill.service.js';

vi.mock('./learning-media-objects.js', () => ({ prepareLegacyMaterial: vi.fn() }));
const prepare = vi.mocked(prepareLegacyMaterial);
const job = {
  token: 'lease',
  scope_id: 'teacher-school',
  mime: 'video/mp4',
  payload: Buffer.from('raw'),
  sha: 'hash',
};
const ref = Buffer.from('descriptor');

function setup() {
  const query = vi
    .fn()
    .mockResolvedValue({ rows: [] })
    .mockResolvedValueOnce({ rows: [job] });
  const worker = new LearningMediaBackfillService({ query } as unknown as pg.Pool);
  return { query, worker };
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  prepare.mockReset();
});
describe('automatic lesson media migration', () => {
  it('starts on boot, reads one item and pauses when drained', async () => {
    vi.useFakeTimers();
    vi.stubEnv('ASA_OBJECT_STORAGE_ENDPOINT', 'http://127.0.0.1');
    const { worker, query } = setup();
    prepare.mockResolvedValueOnce(ref);
    worker.onModuleInit();
    expect(query).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5000);
    expect(prepare).toHaveBeenCalledWith(job.scope_id, job.payload, job.mime, job.sha);
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining('learning_media_finish'), [
      job.token,
      ref,
    ]);
    await vi.advanceTimersByTimeAsync(10000);
    expect(query).toHaveBeenCalledTimes(3);
    worker.onModuleDestroy();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('keeps the original and releases the lease for delayed retry on a failed upload or verification', async () => {
    const { worker, query } = setup();
    prepare.mockRejectedValueOnce(new Error('verification'));
    await worker.processNext();
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining('learning_media_finish'), [
      job.token,
      null,
    ]);
    expect(await worker.processNext()).toBe(false);
  });
  it('renews long conversions, never overlaps work and never commits after shutdown', async () => {
    vi.useFakeTimers();
    const { worker, query } = setup();
    let done!: (value: Buffer) => void;
    prepare.mockReturnValueOnce(
      new Promise<Buffer>((resolve) => {
        done = resolve;
      }),
    );
    const pending = worker.processNext();
    expect(await worker.processNext()).toBe(false);
    await vi.advanceTimersByTimeAsync(61000);
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining('learning_media_renew'), [
      job.token,
    ]);
    worker.onModuleDestroy();
    done(ref);
    await pending;
    expect(query).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('recovers after a DB interruption and skips a replaced draft without uploading its stale contents', async () => {
    const { worker, query } = setup();
    query
      .mockReset()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ rows: [{ ...job, payload: null }] });
    expect(await worker.processNext()).toBe(false);
    expect(await worker.processNext()).toBe(true);
    expect(prepare).not.toHaveBeenCalled();
  });
});
