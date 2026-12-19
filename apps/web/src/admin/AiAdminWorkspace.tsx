import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AiAdminPage } from './AdminAiPage';
import { AdminCloudCatalogConnection } from './AdminCloudCatalogConnection';
import { AdminOllamaPage } from './AdminOllamaPage';
import { AdminLlamaCppPage } from './AdminLlamaCppPage';
import { AdminComfyUiPage } from './AdminComfyUiPage';
import { AdminPolzaConnection } from './AdminPolzaConnection';
import { AdminAiTranscription } from './AdminAiTranscription';
import { AiMediaSummary } from './AiMediaSummary';
import { AdminAiVideo } from './AdminAiVideo';
import { AdminAiTools } from './AdminAiTools';
import { AdminAiToolPolicies } from './AdminAiToolPolicies';
import { AdminAiWebSearch } from './AdminAiWebSearch';
import { AdminAiGenerationPolicy } from './AdminAiGenerationPolicy';
import { AdminAiTokenBudgets } from './AdminAiTokenBudgets';
import { AdminAiUsageOverview } from './AdminAiUsageOverview';
import type { AiAdminConfig } from './ai-model-config';
import { isPolzaConfig, type AiPolzaAdminConfig } from './ai-polza-admin';
import {
  AI_ADMIN_SECTIONS as SECTIONS,
  navigateAiAdmin,
  readAiAdminNavigation,
  rememberAiAdminNavigation,
  type AiAdminNavigation,
  type AiProviderChoice as ProviderChoice,
} from './ai-admin-navigation';
import { call } from './admin-api';
import './ai-ollama.css';
import './ai-admin.css';
import './ai-settings.css';

interface LocalState {
  enabled: boolean;
  model: string;
}

const PROVIDERS: ReadonlyArray<{ id: ProviderChoice; label: string; hint: string }> = [
  { id: 'ollama', label: 'Ollama', hint: 'Локально · без ключа' },
  { id: 'llamacpp-local', label: 'llama.cpp', hint: 'Локально · ключ при необходимости' },
  { id: 'ollama-cloud', label: 'Ollama Cloud', hint: 'ollama.com · API-ключ' },
  { id: 'deepseek', label: 'DeepSeek', hint: 'Облачный API' },
  { id: 'openai', label: 'OpenAI', hint: 'Облачный API' },
  { id: 'polza', label: 'Polza AI', hint: 'Текст, речь и медиа' },
];

export function AiAdminWorkspace({
  principalId,
  onAccessDenied,
}: {
  readonly principalId: string;
  readonly onAccessDenied: () => void;
}) {
  return (
    <AiAdminWorkspaceSession
      key={principalId}
      principalId={principalId}
      onAccessDenied={onAccessDenied}
    />
  );
}

function AiAdminWorkspaceSession({
  principalId,
  onAccessDenied: revokeAccess,
}: {
  readonly principalId: string;
  readonly onAccessDenied: () => void;
}) {
  // The shell recreates its access callback on background updates. A new
  // function is not a request to reload settings over the current draft.
  // Changing principals still remounts this session and discards its edits.
  const accessGuard = useRef(revokeAccess);
  useLayoutEffect(() => {
    accessGuard.current = revokeAccess;
  }, [revokeAccess]);
  const onAccessDenied = useCallback(() => accessGuard.current(), []);
  const [navigation, setNavigation] = useState(() => readAiAdminNavigation(principalId));
  const { section, provider } = navigation;
  const tabs = useRef<HTMLElement>(null);
  const [cloud, setCloud] = useState<AiAdminConfig | null>(null);
  const [polza, setPolza] = useState<AiPolzaAdminConfig | null>(null);
  const [local, setLocal] = useState<LocalState | null>(null);
  const [llamaCpp, setLlamaCpp] = useState<LocalState | null>(null);
  const [statusRevision, setStatusRevision] = useState(0);
  const refreshStatus = useCallback(() => setStatusRevision((v) => v + 1), []);

  const [connectionDirty, setConnectionDirty] = useState(false);
  const [policyDirty, setPolicyDirty] = useState(false);
  const [toolDirty, setToolDirty] = useState(false);
  const [networkDirty, setNetworkDirty] = useState(false);
  const [budgetDirty, setBudgetDirty] = useState(false);
  function navigate(value: AiAdminNavigation) {
    if (value.section === navigation.section && value.provider === navigation.provider) return;
    if (
      (connectionDirty || policyDirty || budgetDirty || toolDirty || networkDirty) &&
      !window.confirm('Изменения не сохранены. Перейти и отменить их?')
    ) {
      navigateAiAdmin(navigation);
      return;
    }
    setConnectionDirty(false);
    setPolicyDirty(false);
    setToolDirty(false);
    setNetworkDirty(false);
    setBudgetDirty(false);
    setNavigation(value);
    rememberAiAdminNavigation(principalId, value);
    navigateAiAdmin(value);
  }

  const navigationAction = useRef(navigate);
  navigationAction.current = navigate;
  useEffect(() => {
    const restore = () => navigationAction.current(readAiAdminNavigation(principalId));
    window.addEventListener('hashchange', restore);
    window.addEventListener('popstate', restore);
    return () => {
      window.removeEventListener('hashchange', restore);
      window.removeEventListener('popstate', restore);
    };
  }, [principalId]);

  useEffect(() => rememberAiAdminNavigation(principalId, navigation), [principalId, navigation]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (connectionDirty || policyDirty || budgetDirty || toolDirty || networkDirty) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [connectionDirty, policyDirty, budgetDirty, toolDirty, networkDirty]);

  useEffect(() => {
    const nav = tabs.current;
    if (!nav) return;
    const revealSelected = () => {
      const selected = nav.querySelector<HTMLElement>('[aria-selected="true"]');
      if (!selected) return;
      const container = nav.getBoundingClientRect();
      const button = selected.getBoundingClientRect();
      // Scroll this one navigation row, leaving the page's vertical position alone.
      if (button.left < container.left + 4) {
        nav.scrollLeft -= container.left + 4 - button.left;
      } else if (button.right > container.right - 4) {
        nav.scrollLeft += button.right - container.right + 4;
      }
    };
    revealSelected();
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(revealSelected);
    observer?.observe(nav);
    window.addEventListener('resize', revealSelected);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', revealSelected);
    };
  }, [section]);

  useEffect(() => {
    if (section !== 'connections') return;
    let mounted = true;
    void Promise.all([
      call<AiAdminConfig>('/api/admin/v1/ai'),
      call<LocalState>('/api/admin/v1/ai/ollama'),
      call<LocalState>('/api/admin/v1/ai/llamacpp'),
    ]).then(([cloudResponse, localResponse, llamaCppResponse]) => {
      if (!mounted) return;
      if (!cloudResponse.ok && (cloudResponse.status === 401 || cloudResponse.status === 403)) {
        onAccessDenied();
      }
      if (!localResponse.ok && (localResponse.status === 401 || localResponse.status === 403)) {
        onAccessDenied();
      }
      if (
        !llamaCppResponse.ok &&
        (llamaCppResponse.status === 401 || llamaCppResponse.status === 403)
      ) {
        onAccessDenied();
      }
      setLlamaCpp(llamaCppResponse.ok ? llamaCppResponse.data : null);
      setCloud(cloudResponse.ok ? cloudResponse.data : null);
      setLocal(localResponse.ok ? localResponse.data : null);
    });
    return () => {
      mounted = false;
    };
  }, [onAccessDenied, statusRevision, section]);

  const needsPolzaStatus =
    section === 'connections' ||
    section === 'comfyui' ||
    section === 'video' ||
    section === '3d' ||
    section === 'audio';
  useEffect(() => {
    if (!needsPolzaStatus) return;
    let mounted = true;
    void call<unknown>('/api/admin/v1/ai/polza').then((response) => {
      if (!mounted) return;
      if (!response.ok && (response.status === 401 || response.status === 403)) onAccessDenied();
      setPolza(response.ok && isPolzaConfig(response.data) ? response.data : null);
    });
    return () => {
      mounted = false;
    };
  }, [needsPolzaStatus, onAccessDenied, statusRevision]);

  function providerStatus(value: ProviderChoice): string {
    if (value === 'polza')
      return polza?.enabled ? 'Включён' : polza?.apiKeyConfigured ? 'Ключ сохранён' : 'Нет ключа';
    if (value === 'llamacpp-local')
      return llamaCpp === null ? 'Проверяем' : llamaCpp.enabled ? 'Включён' : 'Выключен';
    if (value === 'ollama')
      return local === null ? 'Проверяем' : local.enabled ? 'Включена' : 'Выключена';
    if (!cloud) return 'Проверяем';
    const slot = cloud.providerConfigurations.find((entry) => entry.provider === value);
    if (!slot?.apiKeyConfigured) return 'Нет ключа';
    return slot.enabled ? 'Включён' : 'Выключен · ключ сохранён';
  }

  return (
    <div className="asa-ai-admin-workspace">
      <nav ref={tabs} className="asa-ai-admin-tabs" role="tablist" aria-label="Разделы ИИ">
        {SECTIONS.map((item, index) => (
          <button
            key={item.id}
            id={'ai-tab-' + item.id}
            type="button"
            role="tab"
            tabIndex={section === item.id ? 0 : -1}
            aria-selected={section === item.id}
            aria-controls={'ai-panel-' + item.id}
            className={section === item.id ? 'active' : ''}
            onClick={() => navigate({ ...navigation, section: item.id })}
            onKeyDown={(event) => {
              const next =
                event.key === 'ArrowRight'
                  ? (index + 1) % SECTIONS.length
                  : event.key === 'ArrowLeft'
                    ? (index + SECTIONS.length - 1) % SECTIONS.length
                    : event.key === 'Home'
                      ? 0
                      : event.key === 'End'
                        ? SECTIONS.length - 1
                        : null;
              if (next === null) return;
              event.preventDefault();
              const id = SECTIONS[next]!.id;
              navigate({ ...navigation, section: id });
              document.getElementById('ai-tab-' + id)?.focus();
            }}
          >
            {item.label}
          </button>
        ))}
      </nav>
      {section === 'overview' ? (
        <div id="ai-panel-overview" role="tabpanel" aria-labelledby="ai-tab-overview">
          <AdminAiUsageOverview onAccessDenied={onAccessDenied} />
          <AiMediaSummary />
        </div>
      ) : section === 'connections' ? (
        <section
          id="ai-panel-connections"
          role="tabpanel"
          aria-labelledby="ai-tab-connections"
          className="asa-ai-connections asa-ai-settings"
        >
          <div className="asa-ai-connections-heading">
            <h2>Подключения и API-ключи</h2>
            <span>Выберите провайдера</span>
          </div>
          <div className="asa-ai-provider-cards" role="group" aria-label="Доступные ИИ-провайдеры">
            {PROVIDERS.map((option) => (
              <button
                key={option.id}
                type="button"
                className={'asa-ai-provider-card' + (provider === option.id ? ' selected' : '')}
                aria-pressed={provider === option.id}
                onClick={() => navigate({ ...navigation, provider: option.id })}
              >
                <span className="asa-ai-provider-card-top">
                  <strong>{option.label}</strong>
                  {provider === option.id ? <span aria-hidden="true">✓</span> : null}
                </span>
                <span className="asa-ai-provider-hint">{option.hint}</span>
                <span className="asa-ai-provider-card-status">
                  <span
                    className={
                      'asa-ai-status-dot ' +
                      (providerStatus(option.id) === 'Включена' ||
                      providerStatus(option.id) === 'Включён'
                        ? 'online'
                        : '')
                    }
                    aria-hidden="true"
                  />
                  {providerStatus(option.id)}
                </span>
              </button>
            ))}
          </div>
          {provider === 'ollama' ? (
            <AdminOllamaPage onAccessDenied={onAccessDenied} onUpdated={refreshStatus} />
          ) : provider === 'llamacpp-local' ? (
            <AdminLlamaCppPage
              onAccessDenied={onAccessDenied}
              onUpdated={refreshStatus}
              onDirtyChange={setConnectionDirty}
            />
          ) : provider === 'polza' ? (
            <AdminPolzaConnection
              onAccessDenied={onAccessDenied}
              onUpdated={refreshStatus}
              onDirtyChange={setConnectionDirty}
            />
          ) : provider === 'deepseek' || provider === 'openai' ? (
            <AdminCloudCatalogConnection
              key={provider}
              provider={provider}
              onAccessDenied={onAccessDenied}
              onUpdated={refreshStatus}
              onDirtyChange={setConnectionDirty}
            />
          ) : (
            <AiAdminPage
              key={provider}
              onAccessDenied={onAccessDenied}
              providerChoice={provider}
              onUpdated={refreshStatus}
              onDirtyChange={setConnectionDirty}
            />
          )}
        </section>
      ) : section === 'prompt' || section === 'settings' ? (
        <div
          id={'ai-panel-' + section}
          role="tabpanel"
          aria-labelledby={'ai-tab-' + section}
          className={section === 'settings' ? 'asa-ai-settings' : undefined}
        >
          {section === 'settings' ? (
            <AdminAiTokenBudgets
              onAccessDenied={onAccessDenied}
              onDirtyChange={setBudgetDirty}
              renderModels={(budgetFor) => (
                <AdminAiGenerationPolicy
                  section="settings"
                  onAccessDenied={onAccessDenied}
                  onDirtyChange={setPolicyDirty}
                  budgetFor={budgetFor}
                />
              )}
            />
          ) : (
            <AdminAiGenerationPolicy
              section="prompt"
              onAccessDenied={onAccessDenied}
              onDirtyChange={setPolicyDirty}
            />
          )}
          {section === 'settings' ? (
            <>
              <AiMediaSummary />
              <div className="asa-ai-settings-tools">
                <AdminAiToolPolicies
                  onAccessDenied={onAccessDenied}
                  presentation="switches"
                  onDirtyChange={setToolDirty}
                />
                <AdminAiWebSearch
                  onAccessDenied={onAccessDenied}
                  presentation="switches"
                  onDirtyChange={setNetworkDirty}
                />
              </div>
            </>
          ) : null}
        </div>
      ) : section === 'tools' ? (
        <div id="ai-panel-tools" role="tabpanel" aria-labelledby="ai-tab-tools">
          <AdminAiTools
            principalId={principalId}
            onAccessDenied={onAccessDenied}
            onDirtyChange={setPolicyDirty}
          />
        </div>
      ) : section === 'video' || section === '3d' || section === 'audio' ? (
        <div
          id={'ai-panel-' + section}
          role="tabpanel"
          aria-labelledby={'ai-tab-' + section}
          className="asa-ai-settings"
        >
          <AdminAiVideo
            kind={section}
            onDirtyChange={setPolicyDirty}
            connected={!!polza?.apiKeyConfigured}
            onAccessDenied={onAccessDenied}
          />
        </div>
      ) : section === 'transcription' ? (
        <div
          id="ai-panel-transcription"
          role="tabpanel"
          aria-labelledby="ai-tab-transcription"
          className="asa-ai-settings"
        >
          <AdminAiTranscription onAccessDenied={onAccessDenied} onDirtyChange={setPolicyDirty} />
        </div>
      ) : (
        <div id="ai-panel-comfyui" role="tabpanel" aria-labelledby="ai-tab-comfyui">
          <AdminComfyUiPage
            key={provider === 'polza' ? 'polza' : 'local'}
            onAccessDenied={onAccessDenied}
            onDirtyChange={setPolicyDirty}
            principalId={principalId}
            polzaConnected={!!polza?.apiKeyConfigured}
            initialTab={provider === 'polza' ? 'api' : 'local'}
          />
        </div>
      )}
    </div>
  );
}
