import { useCallback, useEffect, useRef, useState } from 'react';
import { call } from './admin-api';
interface Policy {
  enabled: boolean;
  version: number;
}
const URL = '/api/admin/v1/publications/acquisition';
export function PublicationAcquisitionSettings({
  onAccessDenied,
}: {
  readonly onAccessDenied: () => void;
}): JSX.Element {
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const generation = useRef(0);
  const load = useCallback(async () => {
    const current = ++generation.current;
    const result = await call<Policy>(URL);
    if (current !== generation.current) return;
    if (result.ok) {
      setPolicy(result.data);
      setError(null);
    } else {
      setPolicy(null);
      setError('Не удалось загрузить настройку копирования.');
      if ([401, 403].includes(result.status)) onAccessDenied();
    }
  }, [onAccessDenied]);
  useEffect(() => {
    void load();
    return () => {
      generation.current++;
    };
  }, [load]);
  async function save() {
    if (!policy || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const current = ++generation.current;
    try {
      const result = await call<Policy>(URL, {
        method: 'POST',
        body: JSON.stringify({
          enabled: !policy.enabled,
          expectedVersion: policy.version,
        }),
      });
      if (current !== generation.current) return;
      if (result.ok) {
        setPolicy(result.data);
      } else {
        setPolicy(null);
        setError(
          result.status === 409
            ? 'Настройка изменилась. Проверьте её ещё раз.'
            : 'Изменение не подтверждено.',
        );
        if ([401, 403].includes(result.status)) onAccessDenied();
      }
    } catch {
      if (current === generation.current) {
        setPolicy(null);
        setError('Изменение не подтверждено.');
      }
    } finally {
      inFlight.current = false;
      if (current === generation.current) setBusy(false);
    }
  }
  return (
    <div className="publication-acquisition-settings" aria-busy={busy}>
      <div>
        <strong>Копирование проектов</strong>
        <small aria-live="polite">
          {policy
            ? policy.enabled
              ? 'Доступно с разрешения автора, если позволяют лицензия и настройки класса.'
              : 'Отключено для всех. Публичные проекты по-прежнему можно смотреть.'
            : error
              ? null
              : 'Проверяем настройку…'}
        </small>
      </div>
      {policy ? (
        <button type="button" className="btn-secondary" disabled={busy} onClick={() => void save()}>
          {busy ? 'Сохраняем…' : policy.enabled ? 'Отключить копирование' : 'Включить копирование'}
        </button>
      ) : null}
      {error ? (
        <>
          <p role="alert">{error}</p>
          <button
            type="button"
            className="btn-secondary"
            disabled={busy}
            onClick={() => void load()}
          >
            Проверить состояние
          </button>
        </>
      ) : null}
    </div>
  );
}
