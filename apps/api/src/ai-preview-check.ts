import { randomUUID } from 'node:crypto';
import type { AiPreviewResult } from '@asa-lab/contracts';

export type PreviewCheck = (
  name: string,
  content: string,
  signal: AbortSignal,
) => Promise<AiPreviewResult>;

const reasons = {
  ok: '',
  skipped: '',
  syntax: 'Ошибка синтаксиса JavaScript',
  initializer: 'Missing initializer in const declaration',
  reference: 'ReferenceError — не определена переменная или функция',
  type: 'TypeError — проверь типы и обращения к свойствам',
  null: 'Обращение к свойству null или undefined. Проверь DOM и порядок запуска',
  rejected: 'Необработанное отклонение Promise',
  dependency: 'Не удалось собрать HTML. Проверь подключённые скрипты, стили и имена файлов',
  runtime: 'Ошибка JavaScript при запуске',
  unavailable: 'Браузер не подтвердил запуск',
} satisfies Record<AiPreviewResult['status'], string>;

export function previewDiagnostic(result: AiPreviewResult) {
  return (
    reasons[result.status] + (result.line ? ' (строка ' + result.line + ' в предпросмотре)' : '')
  );
}

// Only the authenticated SSE consumer receives the random ticket. Do not retain
// HTML, user text, stack traces or arbitrary errors supplied by the sandbox.
export class PreviewChecks {
  private readonly pending = new Map<
    string,
    { owner: string; thread: string; finish: (r: AiPreviewResult) => void }
  >();
  request(
    owner: string,
    thread: string,
    signal: AbortSignal,
    emit: (ticket: string) => void,
    timeout = 20000,
  ): Promise<AiPreviewResult> {
    signal.throwIfAborted();
    const ticket = randomUUID();
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        this.pending.delete(ticket);
      };
      const finish = (r: AiPreviewResult) => {
        cleanup();
        resolve(r);
      };
      const cancel = () => {
        cleanup();
        reject(signal.reason);
      };
      const timer = setTimeout(() => finish({ status: 'unavailable' }), timeout);
      this.pending.set(ticket, { owner, thread, finish });
      signal.addEventListener('abort', cancel, { once: true });
      try {
        emit(ticket);
      } catch (e) {
        cleanup();
        reject(e);
      }
    });
  }
  respond(owner: string, thread: string, ticket: string, body: unknown): boolean {
    const pending = this.pending.get(ticket);
    if (
      !pending ||
      pending.owner !== owner ||
      pending.thread !== thread ||
      !body ||
      typeof body !== 'object'
    )
      return false;
    const { status, line } = body as AiPreviewResult;
    if (
      typeof status !== 'string' ||
      !Object.hasOwn(reasons, status) ||
      (line !== undefined && (!Number.isSafeInteger(line) || line < 1 || line > 500000))
    )
      return false;
    pending.finish({ status, ...(line ? { line } : {}) });
    return true;
  }
}
