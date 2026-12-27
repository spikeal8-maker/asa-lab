import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type pg from 'pg';
import { TOKENS } from './tokens.js';
import { prepareLegacyMaterial } from './learning-media-objects.js';

interface Transfer {
  token: string;
  scope_id: string;
  sha: string;
  mime: string;
  payload: Buffer | null;
}

// A database lease is the only checkpoint. There are no public routes,
// paths, names, credentials or student records in the work queue.
@Injectable()
export class LearningMediaBackfillService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LearningMediaBackfillService.name);
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private running = false;

  constructor(@Inject(TOKENS.pool) private readonly pool: pg.Pool | null) {}

  onModuleInit() {
    if (this.pool && process.env['ASA_OBJECT_STORAGE_ENDPOINT']) this.schedule(5000);
  }

  onModuleDestroy() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private schedule(delay: number) {
    if (this.stopped) return;
    this.timer = setTimeout(async () => {
      const active = await this.processNext();
      this.schedule(active ? 250 : 60000);
    }, delay);
    this.timer.unref();
  }

  async processNext(): Promise<boolean> {
    if (!this.pool || this.stopped || this.running) return false;
    this.running = true;
    const pool = this.pool;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    try {
      const { rows } = await pool.query<Transfer>('SELECT * FROM public.learning_media_claim()');
      const job = rows[0];
      if (!job) return false;
      if (!job.payload) return true;
      const { token } = job;
      // Do not keep a DB connection or a transaction open during encoding.
      heartbeat = setInterval(() => {
        if (this.stopped) return;
        void pool
          .query('SELECT public.learning_media_renew($1)', [token])
          .catch(() => this.logger.warn('Media transfer lease renewal failed.'));
      }, 60000);
      heartbeat.unref();
      let ref: Buffer | null = null;
      try {
        ref = await prepareLegacyMaterial(job.scope_id, job.payload, job.mime, job.sha);
      } catch {
        this.logger.warn('Legacy lesson material pending retry. The database copy is unchanged.');
      }
      if (!this.stopped)
        await pool.query('SELECT public.learning_media_finish($1,$2)', [token, ref]);
      return true;
    } catch {
      this.logger.warn(
        'Lesson material transfer unavailable. Pending work will resume automatically.',
      );
      return false;
    } finally {
      clearInterval(heartbeat);
      this.running = false;
    }
  }
}
