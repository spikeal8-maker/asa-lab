import { ModelPrices } from './ModelPrices';
import { rubles } from './AiBilling';
import type { ReactNode } from 'react';
import { InfoHint } from '../components/InfoHint';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AiPromptGuide } from './AiPromptGuide';
import type {
  AiModelPreference,
  AiGenerationPolicy,
  AiGenerationPolicyUpdate,
  AiSystemPromptUpdate,
} from '@asa-lab/contracts';
import { call } from './admin-api';
import './ai-generation-policy.css';

const PROVIDERS = [
  { id: 'openai', label: 'OpenAI' },
  { id: 'deepseek', label: 'DeepSeek' },
  { id: 'polza', label: 'Polza AI' },
  { id: 'ollama-cloud', label: 'Ollama Cloud' },
  { id: 'ollama', label: 'Ollama · локально' },
  { id: 'llamacpp-local', label: 'llama.cpp · локально' },
] as const;

export function policyShape(value: unknown): value is AiGenerationPolicy {
  if (!value || typeof value !== 'object') return false;
  const data = value as Partial<AiGenerationPolicy>;
  return (
    data.schemaVersion === 1 &&
    Number.isSafeInteger(data.configurationVersion) &&
    typeof data.systemPrompt === 'string' &&
    (data.usesDefaultPrompt === undefined || typeof data.usesDefaultPrompt === 'boolean') &&
    [data.defaultSystemPrompt, data.immutableInstructions, data.promptVersion].every(
      (v) => v === undefined || typeof v === 'string',
    ) &&
    (data.defaultModel === null || typeof data.defaultModel === 'string') &&
    Array.isArray(data.allowedModels) &&
    data.allowedModels.every((model) => typeof model === 'string') &&
    Array.isArray(data.models) &&
    data.models.length <= 2400 &&
    data.models.every(
      (model) =>
        model &&
        typeof model.id === 'string' &&
        typeof model.label === 'string' &&
        PROVIDERS.some((provider) => provider.id === model.provider) &&
        typeof model.ready === 'boolean' &&
        typeof model.selectable === 'boolean' &&
        typeof model.allowed === 'boolean' &&
        (model.connectionSelected === undefined || typeof model.connectionSelected === 'boolean'),
    ) &&
    Array.isArray(data.variables) &&
    data.variables.length <= 20 &&
    data.variables.every(
      (variable) =>
        variable &&
        typeof variable.name === 'string' &&
        typeof variable.label === 'string' &&
        typeof variable.source === 'string' &&
        typeof variable.missingValue === 'string',
    )
  );
}

export function AdminAiGenerationPolicy({
  section,
  onAccessDenied,
  provider,
  onDirtyChange,
  onCatalogSaved,
  budgetFor,
}: {
  readonly section: 'prompt' | 'settings' | 'connections';
  readonly provider?: string;
  readonly onDirtyChange?: (dirty: boolean) => void;
  readonly budgetFor?: (model: string) => ReactNode;
  readonly onCatalogSaved?: () => void;
  readonly onAccessDenied: () => void;
}) {
  const [config, setConfig] = useState<AiGenerationPolicy | null>(null);
  const [systemPrompt, setSystemPrompt] = useState('');
  const [allowedModels, setAllowedModels] = useState<readonly string[]>([]);
  const [defaultModel, setDefaultModel] = useState<string | null>(null);
  const [defaultLimits, setDefaultLimits] = useState<
    NonNullable<AiGenerationPolicy['defaultLimits']>
  >({});
  const [messagesPerHour, setMessagesPerHour] = useState('30');
  const [previewRepairAttempts, setPreviewRepairAttempts] = useState(2);
  const [catalogRefreshHours, setCatalogRefreshHours] = useState(6);
  const [limitsFor, setLimitsFor] = useState<string | null>(null);
  const [modelPreferences, setModelPreferences] = useState<
    NonNullable<AiGenerationPolicy['modelPreferences']>
  >([]);
  const [providerOrder, setProviderOrder] = useState<
    NonNullable<AiGenerationPolicy['providerOrder']>
  >({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [conflict, setConflict] = useState(false);
  const [reload, setReload] = useState(0);
  const [preview, setPreview] = useState(false);
  const [beforeReset, setBeforeReset] = useState<string | null>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const inFlight = useRef(false);
  const catalogAttempts = useRef(new Set<string>());
  const attempt = useRef<{ signature: string; id: string } | null>(null);

  const apply = (data: AiGenerationPolicy) => {
    setConfig(data);
    setBeforeReset(null);
    setSystemPrompt(data.systemPrompt);
    setAllowedModels(data.allowedModels);
    setDefaultModel(data.defaultModel);
    setDefaultLimits(data.defaultLimits ?? {});
    setMessagesPerHour(String(data.messagesPerHour ?? 30));
    setPreviewRepairAttempts(data.previewRepairAttempts ?? 2);
    setCatalogRefreshHours(data.catalogRefreshHours ?? 6);
    setModelPreferences(data.modelPreferences ?? []);
    setProviderOrder(data.providerOrder ?? {});
    setConflict(false);
  };
  useEffect(() => {
    let live = true;
    setLoading(true);
    void call<unknown>('/api/admin/v1/ai/generation-policy')
      .then((reply) => {
        if (!live) return;
        if (!reply.ok) {
          if (reply.status === 401 || reply.status === 403) onAccessDenied();
          setError(
            reply.status === 404
              ? 'Для системного промпта и выбора моделей требуется обновление API и схемы ASA.'
              : 'Не удалось загрузить настройки ответов.',
          );
        } else if (policyShape(reply.data)) {
          apply(reply.data);
          setError('');
          setNotice('');
          attempt.current = null;
        } else setError('Настройки ответов несовместимы с этой версией.');
      })
      .catch(() => {
        if (live) setError('Не удалось загрузить настройки ответов.');
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [onAccessDenied, reload]);

  useEffect(() => {
    if (section !== 'settings' || !config || busy) return;
    const provider = (['openai', 'deepseek'] as const).find((id) => {
      const observation = config.observations?.find((o) => o.provider === id);
      return (
        !catalogAttempts.current.has(id) &&
        config.models.some((m) => m.provider === id && m.ready) &&
        (!observation?.checkedAt || Date.now() - Date.parse(observation.checkedAt) > 300000)
      );
    });
    if (provider) {
      catalogAttempts.current.add(provider);
      void refreshCatalog(provider);
    }
  }, [config, section, busy]);

  const separate = typeof config?.usesDefaultPrompt === 'boolean';
  const promptOnly = section === 'prompt' && separate;
  const returningToStandard =
    promptOnly &&
    beforeReset !== null &&
    config?.usesDefaultPrompt === false &&
    systemPrompt === config.defaultSystemPrompt;
  const dirty =
    !!config &&
    (returningToStandard ||
      systemPrompt !== config.systemPrompt ||
      defaultModel !== config.defaultModel ||
      JSON.stringify(allowedModels) !== JSON.stringify(config.allowedModels) ||
      Number(messagesPerHour) !== (config.messagesPerHour ?? 30) ||
      previewRepairAttempts !== (config.previewRepairAttempts ?? 2) ||
      catalogRefreshHours !== (config.catalogRefreshHours ?? 6) ||
      defaultLimits.contextTokens !== config.defaultLimits?.contextTokens ||
      defaultLimits.responseTokens !== config.defaultLimits?.responseTokens ||
      JSON.stringify(modelPreferences) !== JSON.stringify(config.modelPreferences ?? []) ||
      JSON.stringify(providerOrder) !== JSON.stringify(config.providerOrder ?? {}));
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  const unknownVariables = [
    ...new Set(
      [...systemPrompt.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)]
        .map((match) => match[1]!.trim())
        .filter((name) => !config?.variables.some((variable) => variable.name === name)),
    ),
  ];
  const malformed = /\{\{|\}\}/.test(systemPrompt.replace(/\{\{[a-z_]+\}\}/g, ''));
  const defaultAvailable =
    (defaultModel === null && allowedModels.length === 0) ||
    (defaultModel !== null &&
      allowedModels.includes(defaultModel) &&
      config?.models.some(
        (model) =>
          model.id === defaultModel &&
          model.connectionSelected !== false &&
          model.ready &&
          model.selectable &&
          (modelPreferences.find((p) => p.id === model.id)?.eligible ?? model.eligible ?? true),
      ));
  const invalidLimits = [defaultLimits, ...modelPreferences].some(
    (p) =>
      (p.contextTokens !== undefined &&
        (!Number.isInteger(p.contextTokens) ||
          p.contextTokens < 2048 ||
          p.contextTokens > 1048576)) ||
      (p.responseTokens !== undefined &&
        (!Number.isInteger(p.responseTokens) ||
          p.responseTokens < 1 ||
          p.responseTokens > 32768 ||
          p.responseTokens >= (p.contextTokens ?? Infinity))),
  );
  const invalidRate = !/^[1-9]\d{0,4}$/.test(messagesPerHour) || Number(messagesPerHour) > 10000;
  const valid =
    !invalidRate &&
    !invalidLimits &&
    systemPrompt.trim().length > 0 &&
    systemPrompt.length <= 12000 &&
    !malformed &&
    unknownVariables.length === 0 &&
    (promptOnly || defaultAvailable);

  function insertVariable(name: string) {
    setPreview(false);
    const field = editor.current;
    const start = field?.selectionStart ?? systemPrompt.length;
    const end = field?.selectionEnd ?? start;
    const token = '{{' + name + '}}';
    setSystemPrompt(systemPrompt.slice(0, start) + token + systemPrompt.slice(end));
    setNotice('');
    requestAnimationFrame(() => {
      field?.focus();
      field?.setSelectionRange(start + token.length, start + token.length);
    });
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!config || inFlight.current || !valid || conflict) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    const fields = promptOnly
      ? {
          scope: 'prompt' as const,
          configurationVersion: config.configurationVersion,
          systemPrompt,
        }
      : {
          ...(separate ? { scope: 'models' as const } : {}),
          configurationVersion: config.configurationVersion,
          systemPrompt: separate ? config.systemPrompt : systemPrompt,
          defaultModel,
          allowedModels,
          modelPreferences,
          ...(config.defaultLimits !== undefined || Object.keys(defaultLimits).length
            ? { defaultLimits }
            : {}),
          ...(config.messagesPerHour !== undefined || messagesPerHour !== '30'
            ? { messagesPerHour: Number(messagesPerHour) }
            : {}),
          ...(config.previewRepairAttempts !== undefined || previewRepairAttempts !== 2
            ? { previewRepairAttempts }
            : {}),
          ...(config.catalogRefreshHours !== undefined || catalogRefreshHours !== 6
            ? { catalogRefreshHours }
            : {}),
          providerOrder,
        };
    const signature = JSON.stringify(fields);
    if (attempt.current?.signature !== signature)
      attempt.current = { signature, id: crypto.randomUUID() };
    const payload: AiGenerationPolicyUpdate | AiSystemPromptUpdate = {
      ...fields,
      requestId: attempt.current.id,
    };
    try {
      const reply = await call<unknown>('/api/admin/v1/ai/generation-policy', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      if (!reply.ok) {
        if (reply.status === 401 || reply.status === 403) onAccessDenied();
        if (reply.status === 409) {
          setConflict(true);
          setError(
            'Настройки изменились. Загрузите актуальную версию перед сохранением. Ваш текст остаётся в редакторе.',
          );
        } else
          setError(
            'Не удалось подтвердить сохранение. Повторное сохранение того же текста использует прежний запрос.',
          );
      } else if (policyShape(reply.data)) {
        apply(reply.data);
        attempt.current = null;
        setNotice('Настройки сохранены. Запрос к модели не выполнялся.');
        onCatalogSaved?.();
      } else setError('Сервер вернул несовместимые настройки. Загрузите актуальную версию.');
    } catch {
      setError(
        'Нет подтверждения сохранения. Повторите сохранение без изменения полей, чтобы проверить тот же запрос.',
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const preference = (id: string): AiModelPreference =>
    modelPreferences.find((p) => p.id === id) ?? {
      id,
      eligible:
        config?.models.find((m) => m.id === id)?.eligible ??
        config?.models.find((m) => m.id === id)?.adapterCompatible !== false,
      order: 0,
    };
  const changePreference = (id: string, patch: Partial<Omit<AiModelPreference, 'id'>>) => {
    setModelPreferences((previous) => [
      ...previous.filter((p) => p.id !== id),
      { ...preference(id), ...patch },
    ]);
    setNotice('');
  };
  const modelRows = (id: string) =>
    (config?.models ?? [])
      .filter(
        (model) =>
          model.provider === id &&
          model.connectionSelected !== false &&
          (section === 'connections' ||
            (model.ready &&
              model.adapterCompatible !== false &&
              (model.provider === 'ollama' ||
                model.provider === 'llamacpp-local' ||
                model.provider === 'ollama-cloud' ||
                preference(model.id).eligible))),
      )
      .sort(
        (a, b) =>
          preference(a.id).order - preference(b.id).order ||
          (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      );
  const providerRows = [...PROVIDERS]
    .filter((item) =>
      section === 'connections' ? item.id === provider : modelRows(item.id).length > 0,
    )
    .sort(
      (a, b) =>
        (providerOrder[a.id] ?? 0) - (providerOrder[b.id] ?? 0) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  function move(ids: readonly string[], id: string, direction: number, kind: 'provider' | 'model') {
    const ordered = [...ids],
      from = ordered.indexOf(id),
      to = from + direction;
    if (from < 0 || to < 0 || to >= ordered.length) return;
    [ordered[from], ordered[to]] = [ordered[to]!, ordered[from]!];
    const ranks = Object.fromEntries(ordered.map((value, index) => [value, index]));
    if (kind === 'provider') setProviderOrder((old) => ({ ...old, ...ranks }));
    else
      setModelPreferences((old) => [
        ...old.map((row) =>
          Object.hasOwn(ranks, row.id) ? { ...row, order: ranks[row.id]! } : row,
        ),
        ...ordered
          .filter((value) => !old.some((row) => row.id === value))
          .map((value) => ({ ...preference(value), order: ranks[value]! })),
      ]);
    setNotice('');
  }
  const orderControls = (
    kind: 'provider' | 'model',
    id: string,
    label: string,
    ids: readonly string[],
  ) => {
    const index = ids.indexOf(id),
      noun = kind === 'provider' ? 'провайдера' : 'модель';
    return (
      <div className="asa-ai-reorder">
        <span className="asa-ai-rank" aria-label={'Место ' + (index + 1)}>
          {index + 1}
        </span>
        <button
          type="button"
          aria-label={'Поднять ' + noun + ' ' + label}
          disabled={busy || index <= 0}
          onClick={() => move(ids, id, -1, kind)}
        >
          ↑
        </button>
        <button
          type="button"
          aria-label={'Опустить ' + noun + ' ' + label}
          disabled={busy || index === ids.length - 1}
          onClick={() => move(ids, id, 1, kind)}
        >
          ↓
        </button>
      </div>
    );
  };
  async function refreshCatalog(provider: 'openai' | 'deepseek') {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      const reply = await call<unknown>('/api/admin/v1/ai/generation-policy/catalog', {
        method: 'POST',
        body: JSON.stringify({ provider }),
      });
      if (reply.ok && policyShape(reply.data)) {
        const data = reply.data;
        onCatalogSaved?.();
        if (config && data.configurationVersion !== config.configurationVersion) {
          setConflict(true);
          setError(
            'Настройки изменились во время обновления каталога. Загрузите актуальную версию; ваш выбор остаётся в форме.',
          );
        }
        setConfig((previous) =>
          previous
            ? { ...previous, models: data.models, observations: data.observations ?? [] }
            : data,
        );
        if (data.observations?.find((o) => o.provider === provider)?.failed) {
          setError(
            'Не удалось обновить каталог провайдера. Последнее наблюдение и ваш выбор сохранены.',
          );
          setNotice('');
        } else
          setNotice(
            'Наблюдение каталога загружено. Несохранённый выбор моделей сохранён в форме; новые модели не публикуются автоматически.',
          );
      } else setError('Не удалось обновить каталог. Предыдущие наблюдения и выбор сохранены.');
    } catch {
      setError('Нет подтверждения обновления каталога. Предыдущие наблюдения сохранены.');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return (
    <section
      className={
        'asa-ai-policy asa-cloud-connection' +
        (section === 'settings' ? ' asa-settings-compact' : '')
      }
      aria-label={
        section === 'prompt'
          ? 'Системный промпт'
          : section === 'connections'
            ? 'Модели подключения'
            : 'Настройки моделей'
      }
    >
      {loading ? <p role="status">Загружаем настройки ответов…</p> : null}
      {error ? (
        <div role="alert" className="asa-cloud-error">
          <p>{error}</p>
          <button
            type="button"
            disabled={busy || loading}
            onClick={() => setReload((value) => value + 1)}
          >
            {config ? 'Загрузить актуальные настройки' : 'Повторить'}
          </button>
        </div>
      ) : null}
      {config ? (
        <form className="asa-cloud-form" onSubmit={(event) => void save(event)}>
          {section === 'prompt' ? (
            <>
              <div className="asa-ai-policy-heading">
                <h2>Системный промпт</h2>
                <p>
                  Общие инструкции для всех текстовых моделей. Изменения применятся к новым запросам
                  после сохранения.
                </p>
                <div className="asa-prompt-actions">
                  <button type="button" aria-pressed={!preview} onClick={() => setPreview(false)}>
                    Редактор
                  </button>
                  <button type="button" aria-pressed={preview} onClick={() => setPreview(true)}>
                    Предпросмотр
                  </button>
                  {config.defaultSystemPrompt && (
                    <button
                      type="button"
                      disabled={
                        busy ||
                        (systemPrompt === config.defaultSystemPrompt &&
                          (config.usesDefaultPrompt !== false || returningToStandard))
                      }
                      onClick={() => {
                        setBeforeReset(systemPrompt);
                        setSystemPrompt(config.defaultSystemPrompt!);
                        setPreview(false);
                        setNotice('');
                      }}
                    >
                      Вернуть стандартный
                    </button>
                  )}
                  {beforeReset !== null && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setSystemPrompt(beforeReset);
                        setBeforeReset(null);
                        setNotice('');
                      }}
                    >
                      Отменить возврат
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy || !dirty}
                    onClick={() => {
                      setSystemPrompt(config.systemPrompt);
                      setBeforeReset(null);
                      setNotice('');
                    }}
                  >
                    Сбросить правки
                  </button>
                </div>
                {config.defaultSystemPrompt && (
                  <details>
                    <summary>
                      Стандарт ASA Lab · {config.promptVersion} ·{' '}
                      {systemPrompt === config.defaultSystemPrompt
                        ? returningToStandard
                          ? 'будет применён после сохранения'
                          : config.usesDefaultPrompt === false
                            ? 'сохранённая копия'
                            : 'используется'
                        : 'текст отличается'}
                    </summary>
                    {separate && (
                      <p>
                        Стандарт обновляется вместе с ASA Lab. Собственный текст сохраняется до
                        следующей правки или возврата к стандарту.
                      </p>
                    )}
                    <pre className="asa-prompt-sample">{config.defaultSystemPrompt}</pre>
                  </details>
                )}
                {config.immutableInstructions && (
                  <details>
                    <summary>Обязательные правила сервера</summary>
                    <pre className="asa-prompt-sample">{config.immutableInstructions}</pre>
                  </details>
                )}
                <button
                  type="button"
                  className="asa-ai-policy-guide-jump"
                  onClick={() => {
                    const heading = document.getElementById('ai-prompt-guide-title');
                    heading?.scrollIntoView({ block: 'start' });
                    heading?.focus({ preventScroll: true });
                  }}
                >
                  Как работают промпт, переменные и инструменты ↓
                </button>
              </div>
              <div className="asa-ai-policy-prompt-grid">
                <div className="asa-ai-policy-editor">
                  <strong>
                    {preview
                      ? 'Пример подстановки · без данных пользователей'
                      : 'Инструкции помощнику'}
                  </strong>
                  <textarea
                    ref={editor}
                    aria-label="Инструкции помощнику"
                    value={systemPrompt}
                    maxLength={12000}
                    hidden={preview}
                    disabled={busy}
                    onChange={(event) => {
                      setSystemPrompt(event.target.value);
                      setNotice('');
                    }}
                    spellCheck={false}
                  />
                  {preview && (
                    <pre className="asa-prompt-sample" aria-label="Пример промпта">
                      {systemPrompt.replace(/\{\{([a-z_]+)\}\}/g, (token, key: string) => {
                        const variable = config.variables.find((v) => v.name === key);
                        const sample: Record<string, string> = {
                          display_name: 'Анна',
                          current_datetime: '12 декабря 2026 г., 10:00 UTC',
                          current_date: '12 декабря 2026 г.',
                          timezone: 'UTC',
                          tools: 'Список разрешённых инструментов запроса',
                          materials: 'Сообщения диалога и доступные вложения',
                          capabilities: 'Текстовый ответ',
                        };
                        return variable
                          ? JSON.stringify(sample[key] ?? variable.missingValue)
                          : token;
                      })}
                    </pre>
                  )}
                  <small>
                    {systemPrompt.length} / 12000 символов · Версия настроек{' '}
                    {config.configurationVersion}
                  </small>
                </div>
                <aside
                  className="asa-ai-policy-variables"
                  aria-label="Переменные системного промпта"
                >
                  <h3>Переменные</h3>
                  <p>
                    Нажмите, чтобы вставить в позицию курсора. Значения подставляются при запросе.
                  </p>
                  {config.variables.map((variable) => (
                    <div className="asa-ai-policy-variable" key={variable.name}>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => insertVariable(variable.name)}
                        aria-label={'Вставить ' + variable.label}
                      >
                        <span>{variable.label}</span>
                        <code>{'{{' + variable.name + '}}'}</code>
                      </button>
                      <span className="asa-ai-variable-help">
                        <button
                          type="button"
                          className="asa-ai-variable-info"
                          aria-label={'Описание: ' + variable.label}
                          aria-describedby={'ai-variable-help-' + variable.name}
                        >
                          <span aria-hidden="true">i</span>
                        </button>
                        <span
                          className="asa-ai-variable-tooltip"
                          role="tooltip"
                          id={'ai-variable-help-' + variable.name}
                        >
                          <strong>{variable.label}</strong>
                          <span>{variable.source}.</span>
                          <span>Если данных нет: {variable.missingValue}.</span>
                          <span>
                            Значение вычисляется сервером при отправке сообщения. Часы компьютера
                            администратора не используются.
                          </span>
                          {variable.name === 'capabilities' ? (
                            <span>
                              Возможности именно этого запроса: текст, подключённые инструменты и
                              разрешённые вложения. Это не список прав пользователя и не доступ ко
                              всему его профилю.
                            </span>
                          ) : null}
                          {variable.name === 'gender' || variable.name === 'location' ? (
                            <span>
                              Сейчас реальных данных для этой переменной нет. Пол не угадывается по
                              имени, геопозиция не определяется по IP.
                            </span>
                          ) : null}
                        </span>
                      </span>
                    </div>
                  ))}
                </aside>
              </div>
              {!systemPrompt.trim() && <p role="alert">Инструкции не могут быть пустыми.</p>}
              {malformed && (
                <p role="alert">Проверьте двойные скобки и уберите пробелы внутри переменных.</p>
              )}
              {unknownVariables.length ? (
                <p role="alert">
                  Неизвестные переменные: {unknownVariables.join(', ')}. Используйте переменные из
                  списка.
                </p>
              ) : null}
            </>
          ) : (
            <>
              <div className="asa-ai-policy-heading">
                <h2>
                  {section === 'connections' ? 'Модели подключения' : 'Модели для пользователей'}
                </h2>
                {section === 'settings' ? (
                  <InfoHint label="Как настроить модели">
                    <p>
                      Галочки определяют доступные пользователям модели. Стрелки меняют порядок
                      провайдеров и моделей. Подключения определяют исходный список; модель по
                      умолчанию выбирается выше списка.
                    </p>
                  </InfoHint>
                ) : (
                  <p>Выберите модели подключения. Показ пользователям задаётся в Настройках.</p>
                )}
                {section === 'settings' ? (
                  <a className="asa-ai-tools-refresh" href="#/admin/ai?section=tools">
                    Настроить инструменты
                  </a>
                ) : null}
              </div>
              {section !== 'connections' ? (
                <label className="asa-cloud-field asa-ai-policy-default">
                  <span>Модель по умолчанию</span>
                  <select
                    aria-label="Модель по умолчанию"
                    value={defaultModel ?? ''}
                    disabled={busy}
                    onChange={(event) => {
                      setDefaultModel(event.target.value || null);
                      setNotice('');
                    }}
                  >
                    <option value="">Не выбрана</option>
                    {defaultModel &&
                    !config.models.some(
                      (m) =>
                        m.id === defaultModel &&
                        m.connectionSelected !== false &&
                        m.ready &&
                        preference(m.id).eligible,
                    ) ? (
                      <option value={defaultModel} disabled>
                        Сохранённая модель недоступна: {defaultModel}
                      </option>
                    ) : null}
                    {config.models
                      .filter(
                        (model) =>
                          model.ready &&
                          allowedModels.includes(model.id) &&
                          preference(model.id).eligible &&
                          model.connectionSelected !== false,
                      )
                      .map((model) => (
                        <option
                          key={model.id}
                          value={model.id}
                          disabled={
                            !model.ready || !model.selectable || !preference(model.id).eligible
                          }
                        >
                          {model.label}
                          {!model.ready
                            ? ' · подключение не готово'
                            : !model.selectable
                              ? ' · недоступна'
                              : ''}
                        </option>
                      ))}
                  </select>
                </label>
              ) : null}
              {section === 'settings' ? (
                <div className="ai-global-controls">
                  <div className="ai-default-limits" role="group" aria-label="Общие лимиты">
                    <div>
                      <strong>Общие лимиты</strong>
                      <InfoHint label="Об общих лимитах">
                        <p>
                          Токены на один запрос для всех текстовых моделей. Контекст включает
                          историю, инструкции, инструменты и ответ. Пустое поле оставляет предел
                          модели и подключения. У модели можно задать более низкий предел.
                        </p>
                        <p>
                          Лимит сообщений действует на один профиль за последние 60 минут во всех
                          чатах. Проверка запуска HTML проходит перед сохранением. Исправления
                          используют токены той же модели в рамках одного сообщения. При нуле
                          попыток проверка остаётся включённой.
                        </p>
                      </InfoHint>
                    </div>
                    <label>
                      <span>Сообщений в час</span>
                      <input
                        type="number"
                        min={1}
                        max={10000}
                        step={1}
                        inputMode="numeric"
                        disabled={busy}
                        value={messagesPerHour}
                        aria-invalid={invalidRate}
                        onChange={(e) => {
                          setMessagesPerHour(e.target.value);
                          setNotice('');
                        }}
                      />
                      {invalidRate && <span role="alert">От 1 до 10 000</span>}
                    </label>
                    <label>
                      <span>Автоисправление HTML</span>
                      <select
                        disabled={busy}
                        value={previewRepairAttempts}
                        onChange={(e) => {
                          setPreviewRepairAttempts(Number(e.target.value));
                          setNotice('');
                        }}
                      >
                        <option value={0}>Только проверка</option>
                        <option value={1}>1 попытка</option>
                        <option value={2}>2 попытки</option>
                        <option value={3}>3 попытки</option>
                      </select>
                    </label>
                    {(['contextTokens', 'responseTokens'] as const).map((field) => (
                      <label key={field}>
                        <span>{field === 'contextTokens' ? 'Контекст' : 'Ответ'} · токенов</span>
                        <input
                          type="number"
                          aria-label={
                            field === 'contextTokens'
                              ? 'Общий контекст, токенов'
                              : 'Общий ответ, токенов'
                          }
                          inputMode="numeric"
                          placeholder="Провайдер"
                          min={field === 'contextTokens' ? 2048 : 1}
                          max={field === 'contextTokens' ? 1048576 : 32768}
                          disabled={busy}
                          value={defaultLimits[field] ?? ''}
                          onChange={(e) => {
                            const value = e.target.value;
                            setDefaultLimits((old) => ({
                              ...old,
                              [field]: value === '' ? undefined : Number(value),
                            }));
                            setNotice('');
                          }}
                        />
                      </label>
                    ))}
                    <button
                      type="button"
                      disabled={
                        busy ||
                        (!defaultLimits.contextTokens &&
                          !defaultLimits.responseTokens &&
                          !invalidLimits)
                      }
                      onClick={() => {
                        setDefaultLimits({});
                        setNotice('');
                      }}
                    >
                      По провайдеру
                    </button>
                  </div>
                  <label>
                    <span>Каталог Polza</span>
                    <select
                      aria-label="Обновление каталога Polza"
                      disabled={busy}
                      value={catalogRefreshHours}
                      onChange={(e) => {
                        setCatalogRefreshHours(Number(e.target.value));
                        setNotice('');
                      }}
                    >
                      <option value="1">Каждый час</option>
                      <option value="6">Каждые 6 часов</option>
                      <option value="24">Раз в сутки</option>
                      <option value="0">Вручную</option>
                    </select>
                  </label>
                </div>
              ) : null}
              <div className="asa-ai-policy-models">
                {providerRows.map((provider) => {
                  const models = modelRows(provider.id);
                  const observation = config.observations?.find((o) => o.provider === provider.id);
                  if (!models.length) return null;
                  return (
                    <fieldset key={provider.id}>
                      <legend>
                        <span>{provider.label}</span>
                        {section === 'settings'
                          ? orderControls(
                              'provider',
                              provider.id,
                              provider.label,
                              providerRows.map((row) => row.id),
                            )
                          : null}
                      </legend>
                      {provider.id === 'openai' || provider.id === 'deepseek' ? (
                        <details
                          className="asa-ai-catalog-observation"
                          open={section === 'connections'}
                        >
                          <summary>Каталог и обновление</summary>
                          <p>
                            {observation?.checkedAt
                              ? 'Наблюдение: ' + new Date(observation.checkedAt).toLocaleString()
                              : 'Встроенный каталог ASA; доступ в аккаунте не проверен.'}
                            {observation?.credentialChanged
                              ? ' · Ключ изменился; доступ требует нового наблюдения.'
                              : observation?.failed
                                ? ' · Обновление не удалось; последнее наблюдение может быть устаревшим.'
                                : observation?.checkedAt &&
                                    Date.now() - Date.parse(observation.checkedAt) > 86400000
                                  ? ' · Наблюдение устарело.'
                                  : ''}
                          </p>
                          <small>
                            {observation?.source ??
                              (provider.id === 'openai'
                                ? 'https://api.openai.com/v1/models'
                                : 'https://api.deepseek.com/models')}{' '}
                            · метаданные не подтверждают адаптер ASA
                          </small>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void refreshCatalog(provider.id as 'openai' | 'deepseek')
                            }
                          >
                            Обновить каталог {provider.label}
                          </button>
                        </details>
                      ) : null}
                      {section === 'connections' &&
                      (provider.id === 'ollama' || provider.id === 'llamacpp-local') ? (
                        <p>
                          Локально используется модель, выбранная в подключении{' '}
                          {provider.id === 'ollama' ? 'Ollama' : 'llama.cpp'}.
                        </p>
                      ) : null}
                      {models.map((model) => (
                        <div
                          className="asa-ai-policy-model-row"
                          key={model.id}
                          data-model={model.id}
                        >
                          {section === 'connections' ? (
                            <label>
                              <input
                                type="checkbox"
                                aria-label={'Разрешить у провайдера ' + model.label}
                                checked={preference(model.id).eligible}
                                disabled={
                                  busy ||
                                  model.adapterCompatible === false ||
                                  model.id === defaultModel
                                }
                                onChange={(e) =>
                                  changePreference(model.id, { eligible: e.target.checked })
                                }
                              />
                              Использовать в настройках ASA
                              {model.id === defaultModel ? (
                                <small>
                                  Сначала выберите другую модель по умолчанию в Настройках.
                                </small>
                              ) : null}
                            </label>
                          ) : null}
                          {section !== 'connections' ? (
                            <>
                              {orderControls(
                                'model',
                                model.id,
                                model.label,
                                models.map((row) => row.id),
                              )}
                              <label className="asa-ai-policy-model">
                                <input
                                  type="checkbox"
                                  aria-label={'Показывать пользователям: ' + model.label}
                                  checked={
                                    allowedModels.includes(model.id) &&
                                    preference(model.id).eligible
                                  }
                                  disabled={
                                    busy ||
                                    ((!model.selectable ||
                                      (model.provider !== 'ollama' &&
                                        model.provider !== 'llamacpp-local' &&
                                        model.provider !== 'ollama-cloud' &&
                                        !preference(model.id).eligible)) &&
                                      !allowedModels.includes(model.id))
                                  }
                                  onChange={(event) => {
                                    const checked = event.target.checked;
                                    if (
                                      checked &&
                                      (model.provider === 'ollama' ||
                                        model.provider === 'llamacpp-local' ||
                                        model.provider === 'ollama-cloud') &&
                                      !preference(model.id).eligible
                                    )
                                      changePreference(model.id, { eligible: true });
                                    setAllowedModels((previous) =>
                                      checked
                                        ? [...new Set([...previous, model.id])]
                                        : previous.filter((id) => id !== model.id),
                                    );
                                    if (!checked && defaultModel === model.id)
                                      setDefaultModel(null);
                                    setNotice('');
                                  }}
                                />
                                <span>
                                  <strong>{model.label}</strong>
                                  {model.prices?.some(
                                    (r) =>
                                      !r.conditions.length &&
                                      ['prompt_per_million', 'completion_per_million'].includes(
                                        r.unit,
                                      ),
                                  ) && (
                                    <small className="ai-text-prices">
                                      Вход{' '}
                                      {rubles(
                                        model.prices.find(
                                          (r) =>
                                            !r.conditions.length && r.unit === 'prompt_per_million',
                                        )?.rub,
                                      )}{' '}
                                      · выход{' '}
                                      {rubles(
                                        model.prices.find(
                                          (r) =>
                                            !r.conditions.length &&
                                            r.unit === 'completion_per_million',
                                        )?.rub,
                                      )}{' '}
                                      / млн
                                    </small>
                                  )}
                                </span>
                              </label>
                              <InfoHint label={'Сведения о модели ' + model.label}>
                                <div className="asa-ai-model-hint">
                                  {model.provider === 'polza' && (
                                    <ModelPrices prices={model.prices ?? null} />
                                  )}

                                  {model.inputModalities ? (
                                    <span
                                      className="asa-ai-model-vision"
                                      title="Возможности выбранной модели по серверному каталогу API"
                                    >
                                      {model.inputModalities.includes('image')
                                        ? 'Vision · читает изображения'
                                        : 'Только текст'}
                                    </span>
                                  ) : null}
                                  {model.id !== model.label ? (
                                    <small title={model.id}>{model.id}</small>
                                  ) : null}
                                  <small>
                                    {(!preference(model.id).eligible
                                      ? 'Запрещена у провайдера'
                                      : model.unavailableReason) ??
                                      (!model.selectable
                                        ? 'Модель недоступна'
                                        : model.ready
                                          ? 'Подключение готово'
                                          : 'Сначала настройте подключение')}
                                  </small>
                                </div>
                              </InfoHint>
                              <button
                                type="button"
                                className="ai-model-limits-toggle"
                                aria-label={'Контекст и ответ ' + model.label}
                                aria-expanded={limitsFor === model.id}
                                onClick={() =>
                                  setLimitsFor((open) => (open === model.id ? null : model.id))
                                }
                              >
                                {preference(model.id).contextTokens ||
                                preference(model.id).responseTokens
                                  ? (preference(model.id).contextTokens ??
                                      defaultLimits.contextTokens ??
                                      '—') +
                                    ' / ' +
                                    (preference(model.id).responseTokens ??
                                      defaultLimits.responseTokens ??
                                      '—')
                                  : 'Лимиты'}
                              </button>
                              {limitsFor === model.id ? (
                                <div
                                  role="group"
                                  className="ai-model-limits"
                                  aria-label={'Параметры ' + model.label}
                                >
                                  {(['contextTokens', 'responseTokens'] as const).map((field) => (
                                    <label key={field}>
                                      {field === 'contextTokens'
                                        ? 'Контекст, токенов'
                                        : 'Ответ, токенов'}
                                      <input
                                        type="number"
                                        disabled={busy}
                                        inputMode="numeric"
                                        min={field === 'contextTokens' ? 2048 : 1}
                                        max={field === 'contextTokens' ? 1048576 : 32768}
                                        placeholder={String(defaultLimits[field] ?? 'Провайдер')}
                                        value={preference(model.id)[field] ?? ''}
                                        onChange={(e) =>
                                          changePreference(model.id, {
                                            [field]:
                                              e.target.value === ''
                                                ? undefined
                                                : Number(e.target.value),
                                          })
                                        }
                                      />
                                    </label>
                                  ))}
                                  <label className="ai-model-media">
                                    <input
                                      type="checkbox"
                                      checked={preference(model.id).mediaAssistant !== false}
                                      disabled={busy}
                                      onChange={(e) =>
                                        changePreference(model.id, {
                                          mediaAssistant: e.target.checked,
                                        })
                                      }
                                    />
                                    Медиа по запросу
                                  </label>
                                  <InfoHint label="Как работают лимиты">
                                    <p>
                                      Пустое поле наследует общие лимиты. Действует меньший из
                                      заданных пределов. При нехватке места старые сообщения
                                      сокращаются только для запроса. Последнее сообщение
                                      сохраняется целиком.
                                    </p>
                                    <p>
                                      Медиа по запросу позволяет помощнику сообщить доступные модели
                                      и подобрать режим для прямой команды в чате. Список задаётся
                                      во вкладках генерации.
                                    </p>
                                  </InfoHint>
                                  {budgetFor?.(model.id)}
                                </div>
                              ) : null}
                            </>
                          ) : null}
                        </div>
                      ))}
                    </fieldset>
                  );
                })}
              </div>
              {!allowedModels.length ? (
                <p>Новые запросы к моделям запрещены. Существующая история сохраняется.</p>
              ) : null}
            </>
          )}
          {!defaultAvailable && !promptOnly ? (
            <p role="alert">
              Выберите разрешённую подключённую модель по умолчанию во вкладке «Настройки».
            </p>
          ) : null}
          {invalidLimits ? (
            <p role="alert">
              Контекст от 2 048 до 1 048 576 токенов. Ответ от 1 до 32 768 токенов и меньше
              контекста.
            </p>
          ) : null}
          {dirty ? <p className="asa-ai-policy-save-note">Есть несохранённые изменения.</p> : null}
          <div className="asa-cloud-bottom">
            <button
              type="submit"
              className="asa-cloud-apply"
              disabled={busy || loading || !valid || conflict}
            >
              {busy
                ? 'Сохраняем…'
                : section === 'prompt'
                  ? 'Сохранить промпт'
                  : section === 'connections'
                    ? 'Сохранить модели подключения'
                    : 'Сохранить настройки'}
            </button>
            {notice ? (
              <span role="status" className="asa-cloud-confirmed">
                {notice}
              </span>
            ) : null}
          </div>
        </form>
      ) : null}

      {config && section === 'prompt' ? <AiPromptGuide variables={config.variables} /> : null}
    </section>
  );
}
