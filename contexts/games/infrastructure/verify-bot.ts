import { Worker } from 'node:worker_threads';
import type { BotReplay } from '../domain/bot-verification.js';
import { ChessNetworkError } from '../domain/chess-network.js';
// One CPU slot per API process. No open SQL transaction during search.
let occupied = false;
export async function verifyBot(replay: BotReplay): Promise<number> {
  if (occupied)
    throw new ChessNetworkError('RATE_LIMITED', 'Проверка занята. Повторите позже.', 429);
  occupied = true;
  let worker: Worker | undefined;
  try {
    const thread = new Worker(require.resolve('./bot-replay.worker.js'), {
      workerData: replay,
      resourceLimits: { maxOldGenerationSizeMb: 96 },
    });
    worker = thread;
    return await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new ChessNetworkError('UNAVAILABLE', 'Проверка не успела завершиться.', 503)),
        45000,
      );
      thread.once('message', (score: number) => {
        clearTimeout(timer);
        resolve(score);
      });
      thread.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      thread.once('exit', () => {
        clearTimeout(timer);
        reject(new Error('Verification worker stopped'));
      });
    });
  } finally {
    try {
      await worker?.terminate();
    } finally {
      occupied = false;
    }
  }
}
