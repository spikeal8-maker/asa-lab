import {
  AI_IMAGE_PRESETS,
  isAiImageSize,
  type AiImageGenerationJob,
  type AiImageProfileAdminEntry,
  type AiImageProfileCatalog,
  type AiImageProfileProbe,
  type AiImageRecipe,
  type AiImageSize,
} from '@asa-lab/contracts';
import { useEffect, useRef, useState } from 'react';
import { call } from './admin-api';
import { call as personalCall } from '../api-call';
import { newClientId } from '../client-id';
import { AiGeneratedImage } from '../ai/AiGeneratedImage';
import { isImageRecipe } from './AdminAiImages';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DIGEST = /^[a-f0-9]{64}$/;
const ROOT = '/api/admin/v1/ai/images';
interface ProfileOperation {
  purpose: 'profile_test';
  principalId: string;
  requestId: string;
  recipe: AiImageRecipe;
  profileDigest: string;
  endpointRevision: number;
  endpointFingerprint: string;
  size: AiImageSize;
}
interface LegacyOperation {
  purpose: 'legacy';
  principalId: string;
  requestId: string;
  threadId: string;
}
type Operation = ProfileOperation | LegacyOperation;
interface Props {
  principalId: string;
  catalog: AiImageProfileCatalog | null;
  profile: AiImageProfileAdminEntry | null;
  disabled?: boolean;
  onSettled?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onAccessDenied?: () => void;
}
const storageKey = (id: string) => 'asa-ai-image-profile-probe:v1:' + id;
const legacyKey = (id: string) => 'asa-ai-image-admin-preview:' + id;
const terminal = (job: AiImageGenerationJob) =>
  ['complete', 'failed', 'cancelled'].includes(job.state);
function readRecovery(principalId: string): { operation: Operation | null; error: string } {
  try {
    const threadId = sessionStorage.getItem(legacyKey(principalId));
    if (threadId && !UUID.test(threadId)) throw new Error('invalid legacy thread');
    if (threadId && UUID.test(threadId)) {
      const requestId = sessionStorage.getItem('asa-ai-image:personal:' + threadId);
      if (requestId) {
        if (!UUID.test(requestId)) throw new Error('invalid legacy receipt');
        return { operation: { purpose: 'legacy', principalId, threadId, requestId }, error: '' };
      }
    }
    const raw = sessionStorage.getItem(storageKey(principalId));
    if (!raw) return { operation: null, error: '' };
    const p = JSON.parse(raw) as ProfileOperation;
    if (
      p &&
      p.purpose === 'profile_test' &&
      p.principalId === principalId &&
      typeof p.requestId === 'string' &&
      UUID.test(p.requestId) &&
      isImageRecipe(p.recipe) &&
      typeof p.profileDigest === 'string' &&
      DIGEST.test(p.profileDigest) &&
      typeof p.endpointFingerprint === 'string' &&
      DIGEST.test(p.endpointFingerprint) &&
      Number.isSafeInteger(p.endpointRevision) &&
      p.endpointRevision > 0 &&
      isAiImageSize(p.size)
    )
      return { operation: p, error: '' };
    throw new Error('invalid receipt');
  } catch {
    return {
      operation: null,
      error:
        'Не удалось прочитать сохранённую пробу. Новая отправка заблокирована; проверьте доступ к хранилищу браузера.',
    };
  }
}
function jobMatches(value: unknown, operation: Operation): value is AiImageGenerationJob {
  const job = value as AiImageGenerationJob | null;
  return (
    !!job &&
    job.requestId === operation.requestId &&
    typeof job.threadId === 'string' &&
    UUID.test(job.threadId) &&
    (operation.purpose !== 'legacy' || job.threadId === operation.threadId) &&
    [
      'admitted',
      'submitting',
      'unknown',
      'running',
      'storing',
      'complete',
      'failed',
      'cancelled',
    ].includes(job.state) &&
    typeof job.prompt === 'string' &&
    typeof job.cancelRequested === 'boolean'
  );
}
function probeMatches(value: unknown, operation: ProfileOperation): value is AiImageProfileProbe {
  const p = value as AiImageProfileProbe | null;
  return (
    !!p &&
    p.recipe === operation.recipe &&
    p.profileDigest === operation.profileDigest &&
    p.endpointRevision === operation.endpointRevision &&
    p.endpointFingerprint === operation.endpointFingerprint &&
    p.size === operation.size &&
    jobMatches(p.job, operation) &&
    p.job.purpose === 'profile_test' &&
    p.job.recipe === operation.recipe &&
    p.job.size === operation.size
  );
}
function clearReceipt(operation: Operation): boolean {
  try {
    const key =
      operation.purpose === 'legacy'
        ? 'asa-ai-image:personal:' + operation.threadId
        : storageKey(operation.principalId);
    const current = sessionStorage.getItem(key);
    if (current !== null) {
      const matches =
        operation.purpose === 'legacy'
          ? current === operation.requestId
          : (JSON.parse(current) as ProfileOperation).requestId === operation.requestId;
      if (!matches) return false;
      sessionStorage.removeItem(key);
    }
    return sessionStorage.getItem(key) === null;
  } catch {
    return false;
  }
}
const labels: Record<AiImageGenerationJob['state'], string> = {
  admitted: 'Проба в общей очереди. Ожидаем свободную видеокарту.',
  submitting: 'Передаём пробу модели…',
  unknown: 'Проверяем результат пробы. Повторная отправка не выполняется.',
  running: 'Создаём пробное изображение…',
  storing: 'Сохраняем пробное изображение…',
  complete: 'Пробное изображение сохранено.',
  failed: 'Проба завершилась ошибкой.',
  cancelled: 'Проба отменена.',
};
export function AdminComfyImageTest(props: Props) {
  return <AdminProbeSession key={props.principalId} {...props} />;
}
function AdminProbeSession({
  principalId,
  catalog,
  profile,
  disabled = false,
  onSettled,
  onDirtyChange,
  onAccessDenied,
}: Props) {
  const [initial] = useState(() => readRecovery(principalId));
  const [operation, setOperation] = useState<Operation | null>(initial.operation);
  const [recoveryError, setRecoveryError] = useState(initial.error);
  const [job, setJob] = useState<AiImageGenerationJob | null>(null);
  const [probe, setProbe] = useState<AiImageProfileProbe | null>(null);
  const [prompt, setPrompt] = useState('');
  const [size, setSize] = useState<AiImageSize>(768);
  const [notice, setNotice] = useState('');
  const [sending, setSending] = useState(false);
  const [pollRevision, setPollRevision] = useState(0);
  const current = useRef(operation);
  const alive = useRef(true);
  const lock = useRef(false);
  const epoch = useRef(0);
  const notified = useRef('');
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;
  const deniedRef = useRef(onAccessDenied);
  deniedRef.current = onAccessDenied;
  function replaceOperation(next: Operation | null) {
    current.current = next;
    epoch.current++;
    setOperation(next);
  }
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      epoch.current++;
    };
  }, []);
  useEffect(() => {
    onDirtyChange?.(!!prompt.trim() && !operation && !job);
  }, [prompt, operation, job, onDirtyChange]);
  const sizes = profile?.sizes ?? [];
  const selectedSize = sizes.includes(size) ? size : sizes[0];
  const busy = sending || operation !== null;
  const ready =
    !disabled && !!catalog && !!profile?.ready && catalog.probeRemainingToday > 0 && !!selectedSize;

  useEffect(() => {
    if (!operation) return;
    const version = epoch.current;
    let live = true;
    let timer: number | undefined;
    let attempt = 0;
    const controller = new AbortController();
    const poll = async () => {
      const legacy = operation.purpose === 'legacy';
      const path = legacy
        ? '/api/ai/threads/' + operation.threadId + '/image-generations/' + operation.requestId
        : ROOT + '/profile-probes/' + operation.requestId;
      const result = await (
        legacy
          ? personalCall<AiImageGenerationJob>(path, { signal: controller.signal })
          : call<AiImageProfileProbe>(path, { signal: controller.signal })
      ).catch(() => ({
        ok: false as const,
        status: 0,
        error: { code: 'network', message: 'Не удалось проверить состояние пробы.' },
      }));
      if (
        !live ||
        !alive.current ||
        version !== epoch.current ||
        current.current?.requestId !== operation.requestId
      )
        return;
      const next = result.ok
        ? legacy
          ? result.data
          : (result.data as AiImageProfileProbe | null)?.job
        : null;
      const valid =
        result.ok &&
        (legacy ? jobMatches(result.data, operation) : probeMatches(result.data, operation));
      if (valid && next && jobMatches(next, operation)) {
        setJob(next);
        if (!legacy) setProbe(result.data as AiImageProfileProbe);
        setNotice('');
        if (terminal(next)) {
          if (!clearReceipt(operation)) {
            setRecoveryError(
              'Результат получен, но локальная запись не очищена. Проверьте статус ещё раз перед новой пробой.',
            );
            return;
          }
          const remaining = readRecovery(principalId);
          setRecoveryError(remaining.error);
          if (remaining.operation) {
            setJob(null);
            setProbe(null);
          }
          replaceOperation(remaining.operation);
          if (notified.current !== operation.requestId) {
            notified.current = operation.requestId;
            onSettledRef.current?.();
          }
          return;
        }
      } else {
        if (!result.ok && [401, 403].includes(result.status)) deniedRef.current?.();
        setNotice(
          'Результат пока не подтверждён. Проверяем сохранённый запрос без повторной отправки.',
        );
      }
      timer = window.setTimeout(
        () => void poll(),
        Math.min(15000, 1500 * 2 ** Math.min(attempt++, 4)),
      );
    };
    void poll();
    return () => {
      live = false;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [operation, pollRevision, principalId]);

  async function generate() {
    if (
      lock.current ||
      busy ||
      recoveryError ||
      !ready ||
      !catalog ||
      !profile ||
      !selectedSize ||
      !prompt.trim() ||
      prompt.length > 3000 ||
      /[\p{Cc}]/u.test(prompt)
    )
      return;
    const existing = readRecovery(principalId);
    if (existing.operation || existing.error) {
      setRecoveryError(existing.error);
      replaceOperation(existing.operation);
      return;
    }
    lock.current = true;
    setSending(true);
    setNotice('');
    const next: ProfileOperation = {
      purpose: 'profile_test',
      principalId,
      requestId: newClientId(),
      recipe: profile.recipe,
      profileDigest: profile.digest,
      endpointRevision: catalog.endpointRevision,
      endpointFingerprint: catalog.endpointFingerprint,
      size: selectedSize,
    };
    try {
      const saved = JSON.stringify(next);
      sessionStorage.setItem(storageKey(principalId), saved);
      if (sessionStorage.getItem(storageKey(principalId)) !== saved)
        throw new Error('receipt not persisted');
    } catch {
      setRecoveryError(
        'Не удалось сохранить идентификатор пробы. Генерация не отправлена; разрешите хранилище браузера.',
      );
      setSending(false);
      lock.current = false;
      return;
    }
    setJob(null);
    setProbe(null);
    replaceOperation(next);
    try {
      const result = await call<AiImageProfileProbe>(
        ROOT + '/profiles/' + encodeURIComponent(next.recipe) + '/probes',
        {
          method: 'POST',
          body: JSON.stringify({
            requestId: next.requestId,
            prompt: prompt.trim(),
            size: next.size,
            profileDigest: next.profileDigest,
            endpointRevision: next.endpointRevision,
            endpointFingerprint: next.endpointFingerprint,
          }),
        },
      );
      if (!alive.current || current.current?.requestId !== next.requestId) return;
      if (result.ok && probeMatches(result.data, next)) {
        setProbe(result.data);
        setJob(result.data.job);
      } else if (
        !result.ok &&
        result.error.code === 'ai_image_not_admitted' &&
        [400, 403, 409, 429, 503].includes(result.status)
      ) {
        if (clearReceipt(next)) {
          replaceOperation(null);
          setJob(null);
          setProbe(null);
          setNotice(result.error.message);
          onSettledRef.current?.();
        } else
          setRecoveryError(
            'Отказ получен, но сохранённый UUID не удалось очистить. Новая отправка заблокирована.',
          );
      } else
        setNotice(
          'Результат отправки неизвестен. Проверяем сохранённый запрос; новую пробу не отправляем.',
        );
      setPollRevision((value) => value + 1);
    } catch {
      if (alive.current && current.current?.requestId === next.requestId)
        setNotice('Результат отправки неизвестен. Проверяем сохранённый запрос.');
    } finally {
      lock.current = false;
      if (alive.current) setSending(false);
    }
  }
  async function cancel() {
    const active = current.current;
    if (!active || !job || terminal(job) || job.cancelRequested || lock.current) return;
    lock.current = true;
    try {
      const path =
        active.purpose === 'legacy'
          ? '/api/ai/threads/' +
            active.threadId +
            '/image-generations/' +
            active.requestId +
            '/cancel'
          : ROOT + '/profile-probes/' + active.requestId + '/cancel';
      const result = await (active.purpose === 'legacy'
        ? personalCall<AiImageGenerationJob>(path, { method: 'POST', body: '{}' })
        : call<AiImageProfileProbe>(path, { method: 'POST', body: '{}' }));
      if (!alive.current || current.current?.requestId !== active.requestId) return;
      const next = result.ok
        ? active.purpose === 'legacy'
          ? result.data
          : (result.data as AiImageProfileProbe | null)?.job
        : null;
      const valid =
        result.ok &&
        (active.purpose === 'legacy'
          ? jobMatches(result.data, active)
          : probeMatches(result.data, active));
      if (valid && next && jobMatches(next, active)) setJob(next);
      setNotice(
        valid
          ? 'Отмена запрошена. Проверяем результат.'
          : 'Отмена пока не подтверждена. Проверяем результат.',
      );
      setPollRevision((value) => value + 1);
    } catch {
      if (alive.current && current.current?.requestId === active.requestId) {
        setNotice('Отмена пока не подтверждена. Проверяем результат.');
        setPollRevision((value) => value + 1);
      }
    } finally {
      lock.current = false;
    }
  }

  return (
    <section className="asa-image-preview-panel" aria-label="Пробная генерация">
      <header className="asa-image-panel-heading">
        <h3>Пробная генерация</h3>
      </header>
      <div className="asa-image-preview-body">
        <p className="asa-image-muted">
          {profile ? profile.name : 'Выберите профиль в каталоге.'} Проверка сохраняется отдельно
          для каждого размера.
        </p>
        {operation?.purpose === 'profile_test' ? (
          <p role="status">
            Текущая проба: {job?.profileName || operation.recipe} ·{' '}
            {AI_IMAGE_PRESETS.find((preset) => preset.id === operation.size)?.label}.
          </p>
        ) : null}
        {operation?.purpose === 'legacy' ? (
          <p role="status">
            Восстанавливаем прежнее задание. Новая проба доступна после подтверждения его
            результата.
          </p>
        ) : null}
        <label>
          Описание изображения
          <textarea
            aria-label="Описание тестового изображения"
            rows={3}
            maxLength={3000}
            value={prompt}
            disabled={busy}
            onChange={(event) => {
              setPrompt(event.target.value);
              setJob(null);
              setProbe(null);
            }}
          />
        </label>
        <div className="asa-image-preview-controls">
          <label>
            Размер
            <select
              aria-label="Размер тестового изображения"
              value={selectedSize ?? ''}
              disabled={busy || !sizes.length}
              onChange={(event) => setSize(Number(event.target.value) as AiImageSize)}
            >
              {!sizes.length ? <option value="">Нет доступных размеров</option> : null}
              {sizes.map((value) => {
                const preset = AI_IMAGE_PRESETS.find((item) => item.id === value)!;
                return (
                  <option key={value} value={value}>
                    {preset.width}×{preset.height}
                  </option>
                );
              })}
            </select>
          </label>
          <button
            type="button"
            disabled={
              !ready || busy || !!recoveryError || !prompt.trim() || /[\p{Cc}]/u.test(prompt)
            }
            onClick={() => void generate()}
          >
            Сгенерировать
          </button>
          {operation && job && !terminal(job) ? (
            <button type="button" disabled={job.cancelRequested} onClick={() => void cancel()}>
              Отменить пробу
            </button>
          ) : null}
          {operation || recoveryError ? (
            <button
              type="button"
              onClick={() => {
                const next = readRecovery(principalId);
                setRecoveryError(next.error);
                if (!current.current) replaceOperation(next.operation);
                setPollRevision((value) => value + 1);
              }}
            >
              Проверить статус пробы
            </button>
          ) : null}
        </div>
        {catalog ? (
          <p className="asa-image-muted">
            Осталось проб и изображений сегодня: {catalog.probeRemainingToday} из{' '}
            {catalog.probeDailyLimit}.
          </p>
        ) : null}
        {!ready && !busy && !recoveryError ? (
          <p role="status">
            {catalog?.probeRemainingToday === 0
              ? 'Дневной лимит исчерпан.'
              : 'Выберите сохранённый совместимый профиль и проверьте подключение.'}
          </p>
        ) : null}
        {recoveryError ? <p role="alert">{recoveryError}</p> : null}
        {notice ? (
          <p role="status">{notice}</p>
        ) : job ? (
          <p role="status">
            {job.cancelRequested && !terminal(job)
              ? 'Отмена запрошена. Проверяем состояние.'
              : job.queuePaused && job.state === 'admitted'
                ? 'Очередь приостановлена до проверки неизвестного результата. Свою пробу можно отменить.'
                : labels[job.state]}
          </p>
        ) : null}
        {job?.state === 'complete' && job.image ? (
          <div className="asa-image-preview-result" aria-label="Результат теста">
            <AiGeneratedImage image={job.image} threadId={job.threadId} />
            <span>
              PNG сохранён в вашем личном ИИ-диалоге. Доступ пользователям включается отдельно.
            </span>
            {probe?.elapsedMs != null && Number.isFinite(probe.elapsedMs) ? (
              <span>
                От отправки до сохранения: {(probe.elapsedMs / 1000).toFixed(1)} с. Пик VRAM не
                измерен.
              </span>
            ) : null}
          </div>
        ) : null}
        {job?.state === 'failed' ? (
          <p role="alert">
            {job.errorCode ||
              'Не удалось создать пробное изображение. Проверьте совместимость профиля.'}
          </p>
        ) : null}
      </div>
    </section>
  );
}
