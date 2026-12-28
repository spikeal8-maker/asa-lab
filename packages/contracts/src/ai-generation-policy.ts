/** Server-owned generation policy. Credentials and real profile values are never returned here. */
export interface AiPromptVariable {
  readonly name:
    | 'current_datetime'
    | 'current_date'
    | 'timezone'
    | 'display_name'
    | 'gender'
    | 'location'
    | 'capabilities'
    | 'tools'
    | 'materials';
  readonly label: string;
  readonly source: string;
  readonly missingValue: string;
}

export interface AiModelPreference {
  /** Optional administrator caps per text model. Absence preserves provider and platform bounds. */
  readonly contextTokens?: number | undefined;
  readonly responseTokens?: number | undefined;
  readonly mediaAssistant?: boolean | undefined;
  readonly id: string;
  readonly eligible: boolean;
  readonly order: number;
}
export interface AiCatalogObservation {
  readonly provider: 'openai' | 'deepseek';
  readonly source: string;
  readonly checkedAt: string | null;
  readonly failed: boolean;
  readonly credentialChanged?: boolean;
  readonly models: readonly { id: string; active: boolean }[];
}
export interface AiCloudCatalogModel {
  readonly id: string;
  readonly name: string;
  readonly inputModalities: readonly ('text' | 'image')[] | null;
  readonly outputModalities: readonly ('text' | 'image')[] | null;
  readonly contextTokens: number | null;
}
export interface AiGenerationModel {
  readonly prices?: { unit: string; rub: number; conditions: string[] }[];
  readonly id: string;
  readonly provider: 'openai' | 'deepseek' | 'ollama-cloud' | 'ollama' | 'polza' | 'llamacpp-local';
  readonly label: string;
  readonly ready: boolean;
  readonly selectable: boolean;
  readonly allowed: boolean;
  readonly eligible?: boolean;
  /** Selected by at least one enabled configured Cloud key, independent of temporary availability. */
  readonly connectionSelected?: boolean;
  readonly inputModalities?: readonly string[];
  readonly order?: number;
  readonly adapterCompatible?: boolean;
  readonly unavailableReason?: string | null;
}

export interface AiGenerationPolicy {
  readonly schemaVersion: 1;
  readonly configurationVersion: number;
  readonly systemPrompt: string;
  /** Read-only defaults for the installed version, never accepted in an update. */
  readonly defaultSystemPrompt?: string;
  readonly immutableInstructions?: string;
  readonly promptVersion?: string;
  /** Present when the prompt can be changed independently of the model catalogue. */
  readonly usesDefaultPrompt?: boolean;
  readonly defaultModel: string | null;
  readonly allowedModels: readonly string[];
  readonly models: readonly AiGenerationModel[];
  readonly variables: readonly AiPromptVariable[];
  readonly messagesPerHour?: number;
  readonly previewRepairAttempts?: number;
  readonly catalogRefreshHours?: number;
  readonly defaultLimits?: Pick<AiModelPreference, 'contextTokens' | 'responseTokens'>;
  readonly modelPreferences?: readonly AiModelPreference[];
  readonly providerOrder?: Readonly<Record<string, number>>;
  readonly observations?: readonly AiCatalogObservation[];
}

export interface AiSystemPromptUpdate {
  readonly scope: 'prompt';
  readonly configurationVersion: number;
  readonly systemPrompt: string;
  readonly requestId: string;
}
export interface AiGenerationPolicyUpdate {
  readonly scope?: 'models';
  readonly configurationVersion: number;
  readonly systemPrompt: string;
  readonly defaultModel: string | null;
  readonly allowedModels: readonly string[];
  readonly messagesPerHour?: number;
  readonly previewRepairAttempts?: number;
  readonly catalogRefreshHours?: number;
  readonly defaultLimits?: Pick<AiModelPreference, 'contextTokens' | 'responseTokens'>;
  readonly modelPreferences?: readonly AiModelPreference[];
  readonly providerOrder?: Readonly<Record<string, number>>;
  /** Stable UUID retained across an uncertain save; changed payload requires a new UUID. */
  readonly requestId: string;
}
