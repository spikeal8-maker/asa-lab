import { emitApplicationLog } from './application-log-store.js';
import { Body, Controller, HttpCode, HttpException, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { clientAddress } from './client-address.js';
import { validClientException } from './client-error-details.js';
import { CLIENT_DIAGNOSTIC_MODULES } from './log-subsystems.js';
import {
  SCRATCH_SAVE_FAILURE_CODES,
  isScratchSaveFailureCode,
} from './scratch-save-diagnostics.js';

const CODES = new Set([
  'render_failed',
  'window_error',
  'unhandled_rejection',
  'editor_start_failed',
  'editor_start_timeout',
  'editor_runtime_error',
  'simulation_failed',
  'autosave_failed',
  'session_refresh_failed',
  'request_failed',
  'request_cancelled',
  'request_slow',
  'editor_ready',
  'editor_heartbeat',
  'editor_unresponsive',
  'editor_recovered',
]);
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const CATEGORIES = [
  'unsupported',
  'nonconvergent',
  'electrical',
  'physical',
  'runtime',
  'technical',
];
const FAILURES = [
  ...SCRATCH_SAVE_FAILURE_CODES,
  'worker-start',
  'worker-runtime',
  'worker-message',
  'worker-post',
  'worker-timeout',
  'invalid-response',
  'stale-response',
  'cancelled',
  'worker-failure',
  'physical_advance_failed',
  'electrical_sample_failed',
  'electrical_quality_failed',
  'clocked_profile_unsupported',
  'arduino_execution_failed',
  'timed_advance_failed',
];

@Controller('api/diagnostics/client')
export class ClientDiagnosticsController {
  private readonly budgets = new Map<string, { until: number; count: number }>();
  private readonly accepted = new Map<string, number>();

  @Post()
  @HttpCode(202)
  report(@Req() request: FastifyRequest, @Body() body: unknown) {
    if (body === null || typeof body !== 'object' || Array.isArray(body))
      throw new HttpException({ error: { code: 'validation_error' } }, 400);
    const value = body as Record<string, unknown>;
    if (
      Object.keys(value).some(
        (key) =>
          ![
            'code',
            'module',
            'revision',
            'instanceId',
            'relatedRequestId',
            'httpStatus',
            'durationMs',
            'phase',
            'eventId',
            'occurredAt',
            'category',
            'failureCode',
            'script',
            'line',
            'column',
            'exception',
            'operation',
            'method',
            'clientAttemptId',
            'failureKind',
            'repetitionCount',
            'firstOccurredAt',
            'lastOccurredAt',
          ].includes(key),
      ) ||
      (value['operation'] !== undefined &&
        ![
          'auth_me',
          'auth_refresh',
          'auth_other',
          'project_read',
          'project_save',
          'electronics_draft_read',
          'electronics_draft_write',
          'blocks_runtime_session',
          'game_invitations',
          'game_lobby',
          'game_access',
          'game_command',
          'game_state',
          'game_accept',
          'game_invite',
          'game_awards',
          'game_standings',
          'game_schulte_round',
          'game_memory_round',

          'other_api',
        ].includes(value['operation'] as string)) ||
      (value['method'] !== undefined &&
        !['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'OTHER'].includes(
          value['method'] as string,
        )) ||
      (value['failureKind'] !== undefined &&
        !['http', 'timeout', 'cancelled', 'network', 'unknown'].includes(
          value['failureKind'] as string,
        )) ||
      (value['code'] === 'request_cancelled' &&
        (value['failureKind'] !== 'cancelled' ||
          !['GET', 'HEAD'].includes(value['method'] as string) ||
          value['phase'] !== 'request')) ||
      ['instanceId', 'relatedRequestId', 'eventId', 'clientAttemptId'].some(
        (key) =>
          value[key] !== undefined &&
          (typeof value[key] !== 'string' || !UUID.test(value[key] as string)),
      ) ||
      (value['occurredAt'] !== undefined &&
        (!Number.isSafeInteger(value['occurredAt']) ||
          (value['occurredAt'] as number) < 0 ||
          (value['occurredAt'] as number) > 8_640_000_000_000_000)) ||
      // Optional for legacy clients. An aggregate counts all occurrences, including the first.
      (['repetitionCount', 'firstOccurredAt', 'lastOccurredAt'].some(
        (key) => value[key] !== undefined,
      ) &&
        (typeof value['eventId'] !== 'string' ||
          !Number.isSafeInteger(value['repetitionCount']) ||
          (value['repetitionCount'] as number) < 1 ||
          (value['repetitionCount'] as number) > 1_000_000 ||
          !Number.isSafeInteger(value['firstOccurredAt']) ||
          value['firstOccurredAt'] !== value['occurredAt'] ||
          !Number.isSafeInteger(value['lastOccurredAt']) ||
          (value['lastOccurredAt'] as number) < (value['firstOccurredAt'] as number) ||
          (value['lastOccurredAt'] as number) > 8_640_000_000_000_000 ||
          (value['lastOccurredAt'] as number) - (value['firstOccurredAt'] as number) >
            15 * 60_000)) ||
      (value['category'] !== undefined && !CATEGORIES.includes(value['category'] as string)) ||
      (value['exception'] !== undefined &&
        !validClientException(value['exception'], value['code'])) ||
      (value['failureCode'] !== undefined && !FAILURES.includes(value['failureCode'] as string)) ||
      (isScratchSaveFailureCode(value['failureCode']) &&
        (value['code'] !== 'autosave_failed' ||
          value['module'] !== 'scratch' ||
          value['phase'] !== 'save')) ||
      (value['script'] !== undefined &&
        (typeof value['script'] !== 'string' ||
          !/^\/assets\/[A-Za-z0-9_.-]{1,160}\.js$/.test(value['script']))) ||
      ['line', 'column'].some(
        (k) =>
          value[k] !== undefined &&
          (!Number.isInteger(value[k]) ||
            (value[k] as number) < 1 ||
            (value[k] as number) > 10_000_000),
      ) ||
      (value['httpStatus'] !== undefined &&
        (!Number.isInteger(value['httpStatus']) ||
          (value['httpStatus'] as number) < 100 ||
          (value['httpStatus'] as number) > 599)) ||
      (value['durationMs'] !== undefined &&
        (!Number.isInteger(value['durationMs']) ||
          (value['durationMs'] as number) < 0 ||
          (value['durationMs'] as number) > 600_000)) ||
      (value['phase'] !== undefined &&
        !['startup', 'runtime', 'request', 'refresh', 'save', 'simulation'].includes(
          value['phase'] as string,
        )) ||
      typeof value['code'] !== 'string' ||
      !CODES.has(value['code']) ||
      typeof value['module'] !== 'string' ||
      !CLIENT_DIAGNOSTIC_MODULES.has(value['module']) ||
      typeof value['revision'] !== 'string' ||
      !/^(?:[a-f0-9]{7,64}|unknown|development)$/.test(value['revision'])
    ) {
      throw new HttpException({ error: { code: 'validation_error' } }, 400);
    }
    const time = Date.now();
    for (const [key, budget] of this.budgets) if (budget.until < time) this.budgets.delete(key);
    const key = clientAddress(request);
    const budget = this.budgets.get(key) ?? { until: time + 60_000, count: 0 };
    if (budget.count >= 600 || (!this.budgets.has(key) && this.budgets.size >= 1024)) {
      throw new HttpException({ error: { code: 'too_many_requests' } }, 429);
    }
    budget.count += 1;
    this.budgets.set(key, budget);
    for (const [id, until] of this.accepted) if (until <= time) this.accepted.delete(id);
    const eventKey = value['eventId'] ? `${key}:${value['eventId']}` : undefined;
    if (eventKey && this.accepted.has(eventKey)) return { accepted: true };
    const level = [
      'editor_ready',
      'editor_heartbeat',
      'editor_recovered',
      'request_cancelled',
    ].includes(value['code'] as string)
      ? 'info'
      : ['editor_unresponsive', 'request_slow'].includes(value['code'] as string) ||
          (value['code'] === 'simulation_failed' &&
            ['unsupported', 'nonconvergent', 'electrical', 'physical'].includes(
              value['category'] as string,
            ))
        ? 'warn'
        : 'error';
    emitApplicationLog(
      `${JSON.stringify({ ...value, time: new Date(time).toISOString(), kind: 'client_diagnostic', level, requestId: request.id, untrustedClientReport: true })}\n`,
    );
    if (eventKey) {
      if (this.accepted.size >= 8192) this.accepted.delete(this.accepted.keys().next().value!);
      this.accepted.set(eventKey, time + 15 * 60_000);
    }
    return { accepted: true };
  }
}
