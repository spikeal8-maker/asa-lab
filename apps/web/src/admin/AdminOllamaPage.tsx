import { useEffect, useState, type FormEvent } from 'react';
import { InfoHint } from '../components/InfoHint';
import { call } from './admin-api';
import './ai-ollama.css';

interface OllamaConfig {
  enabled: boolean;
  baseUrl: string;
  model: string;
  revision: number;
  updatedAt: string | null;
  thinking?: string;
  contextTokens?: number;
}
interface OllamaModel {
  name: string;
  size: number;
}
interface ModelDetail {
  capabilities: readonly string[];
  thinking: { values: (boolean | string)[]; default: boolean | string | null } | null;
  contextMax: number | null;
}
function validModelDetail(value: unknown): value is ModelDetail {
  const d = value as ModelDetail | null;
  return (
    !!d &&
    Array.isArray(d.capabilities) &&
    d.capabilities.every((c) => typeof c === 'string') &&
    (d.contextMax === null || (Number.isSafeInteger(d.contextMax) && Number(d.contextMax) > 0)) &&
    (d.thinking === null ||
      (!!d.thinking &&
        Array.isArray(d.thinking.values) &&
        d.thinking.values.length <= 32 &&
        d.thinking.values.every(
          (v) =>
            typeof v === 'boolean' || (typeof v === 'string' && /^[a-z][a-z0-9_-]{0,39}$/.test(v)),
        ) &&
        (d.thinking.default === null || d.thinking.values.includes(d.thinking.default))))
  );
}
function modeValue(value: boolean | string): string {
  return value === false ? 'off' : value === true ? 'on' : value;
}
function modeLabel(value: string): string {
  return (
    (
      {
        default: 'По умолчанию модели',
        off: 'Выключено',
        on: 'Включено',
        low: 'Низкое',
        medium: 'Среднее',
        high: 'Высокое',
        xhigh: 'Максимальное',
        max: 'Максимальное',
      } as Record<string, string>
    )[value] ?? value
  );
}
interface OllamaApplied {
  config: OllamaConfig;
  verified: boolean;
  test: { model: string; elapsedMs: number; testedAt: string } | null;
}

function readableSize(bytes: number): string {
  return Number.isFinite(bytes) && bytes > 0 ? (bytes / 1024 ** 3).toFixed(1) + ' ГиБ' : '';
}

function modelsLabel(count: number): string {
  const plural =
    count % 10 === 1 && count % 100 !== 11
      ? 'модель'
      : count % 10 >= 2 && count % 10 <= 4 && (count % 100 < 12 || count % 100 > 14)
        ? 'модели'
        : 'моделей';
  return 'Доступно · ' + count + ' ' + plural;
}

export function AdminOllamaPage({
  onAccessDenied,
  onUpdated,
}: {
  readonly onAccessDenied: () => void;
  readonly onUpdated?: () => void;
}) {
  const [saved, setSaved] = useState<OllamaConfig | null>(null);
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [thinking, setThinking] = useState('default');
  const [contextTokens, setContextTokens] = useState(120000);
  const [detail, setDetail] = useState<ModelDetail | null>(null);
  const [detailError, setDetailError] = useState('');
  const [detailLoading, setDetailLoading] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [models, setModels] = useState<readonly OllamaModel[]>([]);
  const [checkingModels, setCheckingModels] = useState(false);
  const [discovered, setDiscovered] = useState<{ url: string; revision: number } | null>(null);
  const [modelsError, setModelsError] = useState('');
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    void call<OllamaConfig>('/api/admin/v1/ai/ollama').then((response) => {
      if (!active) return;
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) onAccessDenied();
        setError(response.error.message || 'Не удалось загрузить настройки.');
        return;
      }
      setSaved(response.data);
      setEnabled(response.data.enabled);
      setBaseUrl(response.data.baseUrl);
      setModel(response.data.model);
      setThinking(
        response.data.thinking ?? (response.data.model === 'qwen3.8:27b' ? 'xhigh' : 'off'),
      );
      setContextTokens(response.data.contextTokens ?? 120000);
      setError('');
    });
    return () => {
      active = false;
    };
  }, [attempt, onAccessDenied]);

  // Detect models on entry and after changing the endpoint, not from a separate action.
  useEffect(() => {
    setDiscovered(null);
    setCheckingModels(false);
    setModelsError('');
    if (!saved || !baseUrl.trim()) {
      setModels([]);
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      setCheckingModels(true);
      setModelsError('');
      void call<{ models: OllamaModel[] }>('/api/admin/v1/ai/ollama/models', {
        method: 'POST',
        body: JSON.stringify({ baseUrl: baseUrl.trim() }),
      })
        .then((response) => {
          if (!active) return;
          if (response.ok) {
            setModels(response.data.models);
            setDiscovered({ url: baseUrl, revision: saved.revision });
            setModelsError('');
          } else {
            setModels([]);
            setModelsError(response.error.message || 'Нет связи с Ollama.');
          }
        })
        .finally(() => {
          if (active) setCheckingModels(false);
        });
    }, 450);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [baseUrl, saved?.revision]);

  useEffect(() => {
    setDetail(null);
    setDetailError('');
    // Discovery already contacts the server. A second request to an
    // unreachable endpoint cannot supply capabilities for the selection.
    setDetailLoading(false);
    if (
      !saved ||
      !model.trim() ||
      discovered?.url !== baseUrl ||
      discovered.revision !== saved.revision
    )
      return;
    if (models.length && !models.some((item) => item.name === model.trim())) return;
    let active = true;
    setDetailLoading(true);
    const load = () => {
      void call<ModelDetail>('/api/admin/v1/ai/ollama/model-detail', {
        method: 'POST',
        body: JSON.stringify({ baseUrl: baseUrl.trim(), model: model.trim() }),
      })
        .then((response) => {
          if (!active) return;
          if (response.ok && validModelDetail(response.data)) setDetail(response.data);
          else if (response.ok) setDetailError('Ollama вернула несовместимые возможности модели.');
          else setDetailError(response.error.message || 'Возможности не определены');
        })
        .finally(() => {
          if (active) setDetailLoading(false);
        });
    };
    // Discovery already debounced the address. Only free text needs another delay.
    const timer = models.length ? undefined : setTimeout(load, 450);
    if (models.length) load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [baseUrl, discovered, model, models, saved?.revision]);

  async function apply(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!saved || saving || (enabled && (detailLoading || !supportedThinking || !validContext)))
      return;
    setSaving(true);
    setError('');
    setFeedback('');
    try {
      const response = await call<OllamaApplied>('/api/admin/v1/ai/ollama/apply', {
        method: 'PUT',
        body: JSON.stringify({
          enabled,
          baseUrl: baseUrl.trim(),
          model: model.trim(),
          revision: saved.revision,
          thinking,
          contextTokens,
        }),
      });
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) onAccessDenied();
        setError(response.error.message || 'Настройки не сохранены: проверка не прошла.');
        return;
      }
      setSaved(response.data.config);
      setBaseUrl(response.data.config.baseUrl);
      setModel(response.data.config.model);
      setThinking(
        response.data.config.thinking ??
          (response.data.config.model === 'qwen3.8:27b' ? 'xhigh' : 'off'),
      );
      setContextTokens(response.data.config.contextTokens ?? 120000);
      setEnabled(response.data.config.enabled);
      onUpdated?.();
      setFeedback(
        response.data.verified && response.data.test
          ? 'Сохранено · ' +
              response.data.test.model +
              ' · ' +
              (response.data.test.elapsedMs / 1000).toFixed(1) +
              ' с'
          : 'Отключено · настройки сохранены',
      );
    } finally {
      setSaving(false);
    }
  }

  const defaultMode = detail?.thinking?.default ?? undefined;
  const inferenceDirty =
    !!saved &&
    (model !== saved.model ||
      baseUrl !== saved.baseUrl ||
      enabled !== saved.enabled ||
      thinking !== (saved.thinking ?? (saved.model === 'qwen3.8:27b' ? 'xhigh' : 'off')) ||
      contextTokens !== (saved.contextTokens ?? 120000));
  const supportedThinking =
    !!detail &&
    (thinking === 'default' ||
      (detail.thinking
        ? detail.thinking.values.some((v) => modeValue(v) === thinking)
        : thinking === 'off'));
  const validContext =
    Number.isSafeInteger(contextTokens) &&
    contextTokens >= 2048 &&
    contextTokens <= Math.min(detail?.contextMax ?? 1048576, 1048576);
  const inferenceControls = (
    <div className="asa-ai-ollama-inference">
      <select
        aria-label="Режим размышления Ollama"
        value={detail?.thinking ? thinking : ''}
        disabled={saving || detailLoading || !detail?.thinking}
        onChange={(event) => {
          setThinking(event.target.value);
          setFeedback('');
        }}
      >
        {detail?.thinking ? (
          <>
            <option value="default">Авто</option>
            {detail.thinking.values.map((value) => (
              <option key={String(value)} value={modeValue(value)}>
                {modeLabel(modeValue(value))}
              </option>
            ))}
            {thinking !== 'default' &&
            !detail.thinking.values.some((v) => modeValue(v) === thinking) ? (
              <option value={thinking} disabled>
                Недоступный режим
              </option>
            ) : null}
          </>
        ) : (
          <option value="">{detailLoading ? 'Загрузка…' : 'Без размышления'}</option>
        )}
      </select>
      <label className="asa-ai-ollama-context">
        <span aria-hidden="true">Контекст</span>
        <input
          type="number"
          aria-label="Контекст, токенов"
          min={2048}
          max={Math.min(detail?.contextMax ?? 1048576, 1048576)}
          step={1}
          required
          value={contextTokens || ''}
          disabled={!saved || saving}
          onChange={(event) => {
            setContextTokens(event.target.valueAsNumber);
            setFeedback('');
          }}
        />
      </label>
      <InfoHint label="Размышление и контекст Ollama">
        {defaultMode !== undefined ? (
          <p>Режим «Авто» для этой модели: {modeLabel(modeValue(defaultMode))}.</p>
        ) : null}
        <p>
          {detail?.contextMax
            ? 'Максимальный контекст: ' +
              Math.min(detail.contextMax, 1048576).toLocaleString('ru-RU') +
              ' токенов.'
            : 'Допустимый контекст: от 2 048 до 1 048 576 токенов.'}
          {' Чем больше контекст, тем больше памяти требуется Ollama.'}
        </p>
      </InfoHint>
    </div>
  );

  return (
    <section className="asa-ai-ollama" aria-label="Настройки Ollama">
      <form className="asa-ai-ollama-form" onSubmit={(event) => void apply(event)}>
        <div className="asa-ai-provider-top">
          <div className="asa-ai-provider-identity">
            <h2>Ollama</h2>
            <span className="asa-ai-provider-subtitle">
              Текстовые модели · локально или по сети
            </span>
          </div>
          <label className="asa-ai-ollama-toggle">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(event) => {
                setEnabled(event.target.checked);
                setFeedback('');
              }}
              disabled={!saved || saving}
            />
            <span>{enabled ? 'Включено' : 'Выключено'}</span>
          </label>
        </div>

        {error ? (
          <div role="alert" className="asa-ai-ollama-error">
            {error}
            {!saved ? (
              <button
                type="button"
                className="asa-ai-inline-retry"
                onClick={() => setAttempt((v) => v + 1)}
              >
                Повторить
              </button>
            ) : null}
          </div>
        ) : null}

        <div className="asa-ai-ollama-settings">
          <label className="asa-ai-ollama-field">
            <span>Адрес сервера</span>
            <input
              type="url"
              aria-label="Адрес Ollama"
              value={baseUrl}
              onChange={(event) => {
                setBaseUrl(event.target.value);
                setFeedback('');
              }}
              placeholder="http://host.docker.internal:11434"
              autoComplete="off"
              spellCheck={false}
              maxLength={256}
              required
              disabled={!saved || saving}
            />
          </label>
          <div className="asa-ai-ollama-connection" role="status" aria-live="polite">
            <span
              className={
                'asa-ai-status-dot ' +
                (checkingModels
                  ? 'loading'
                  : modelsError
                    ? 'offline'
                    : models.length
                      ? 'online'
                      : '')
              }
              aria-hidden="true"
            />
            <span>
              {checkingModels
                ? 'Подключаемся…'
                : modelsError
                  ? 'Нет связи'
                  : models.length
                    ? modelsLabel(models.length)
                    : 'Модели не найдены'}
            </span>
          </div>
        </div>
        {modelsError ? (
          <p className="asa-ai-field-error" role="alert">
            {modelsError}
          </p>
        ) : null}

        <div className="asa-ai-models-title">
          <h3>Модель</h3>
          <span>
            {models.length ? 'Установленные на выбранном сервере' : 'Введите название модели'}
          </span>
        </div>
        {models.length ? (
          <div
            className="asa-ai-ollama-model-options"
            role="group"
            aria-label="Установленные модели Ollama"
          >
            {models.map((item) => (
              <div
                key={item.name}
                className={'asa-ai-ollama-model-card' + (model === item.name ? ' is-selected' : '')}
              >
                <button
                  type="button"
                  className="asa-ai-ollama-model-option"
                  aria-pressed={model === item.name}
                  disabled={saving}
                  onClick={() => {
                    setModel(item.name);
                    if (item.name !== model)
                      setThinking(item.name === 'qwen3.8:27b' ? 'xhigh' : 'off');
                    setFeedback('');
                  }}
                >
                  <span className="asa-ai-ollama-model-name">{item.name}</span>
                  <span className="asa-ai-ollama-model-size">{readableSize(item.size)}</span>
                  <span className="asa-ai-ollama-model-indicator" aria-hidden="true">
                    {model === item.name ? '✓' : ''}
                  </span>
                </button>
                {model === item.name ? inferenceControls : null}
              </div>
            ))}
          </div>
        ) : (
          <div className="asa-ai-ollama-model-card is-selected">
            <label className="asa-ai-ollama-field">
              <span className="asa-ai-visually-hidden">Модель</span>
              <input
                aria-label="Модель Ollama"
                value={model}
                maxLength={100}
                required
                onChange={(event) => {
                  setModel(event.target.value);
                  setFeedback('');
                }}
                spellCheck={false}
                disabled={!saved || saving}
                placeholder="Например: gemma4:12b"
              />
            </label>
            {inferenceControls}
          </div>
        )}
        {detailError ? (
          <p role="alert" className="asa-ai-field-error">
            {detailError}
          </p>
        ) : null}

        <div className="asa-ai-ollama-bottom">
          <button
            className="asa-ai-ollama-primary"
            type="submit"
            disabled={
              !saved ||
              saving ||
              !model.trim() ||
              !baseUrl.trim() ||
              (enabled && (detailLoading || !supportedThinking || !validContext))
            }
          >
            {saving
              ? 'Проверяем модель…'
              : enabled
                ? 'Сохранить и проверить'
                : 'Сохранить выключенным'}
          </button>
          {feedback ? (
            <span role="status" className="asa-ai-ollama-confirmed">
              {feedback}
            </span>
          ) : null}
          {!feedback && inferenceDirty ? (
            <span className="asa-ai-provider-subtitle" role="status">
              Не сохранено
            </span>
          ) : null}
        </div>
      </form>
      <details className="asa-ai-ollama-help">
        <summary>Подключение по сети или SSH</summary>
        <p>
          Этот компьютер: <code>http://host.docker.internal:11434</code>. Другой компьютер в сети:
          <code>http://192.168.1.20:11434</code>. Через SSH-туннель используйте адрес его локального
          порта на Docker-хосте.
        </p>
      </details>
    </section>
  );
}
