export const AI_IMAGE_LEGACY_RECIPES = ['flux2-klein-4b-v1', 'flux2-klein-4b-fp8-izo-v1'] as const;
export type AiLegacyImageRecipe = (typeof AI_IMAGE_LEGACY_RECIPES)[number];
/** Registered versions have bounded, server-validated identifiers. */
export type AiImageRecipe = AiLegacyImageRecipe | `${string}@${number}`;
/** Compatibility list for older clients, not the extensible profile registry. */
export const AI_IMAGE_RECIPES: readonly AiImageRecipe[] = AI_IMAGE_LEGACY_RECIPES;
/** Local GPU images are independent of text-provider credentials and token budgets. */
/** Stable preset IDs, not a square side length. Existing square IDs remain unchanged. */
export const AI_IMAGE_PRESETS = [
  { id: 768, width: 768, height: 768, label: 'Квадрат · Стандартный · 768 × 768', aspect: '1:1' },
  { id: 1024, width: 1024, height: 1024, label: 'Квадрат · Большой · 1024 × 1024', aspect: '1:1' },
  { id: 1280, width: 1280, height: 720, label: 'Широкий · HD · 1280 × 720', aspect: '16:9' },
  { id: 1536, width: 1536, height: 864, label: 'Широкий · Большой · 1536 × 864', aspect: '16:9' },
  { id: 720, width: 720, height: 1280, label: 'Вертикальный · HD · 720 × 1280', aspect: '9:16' },
  {
    id: 864,
    width: 864,
    height: 1536,
    label: 'Вертикальный · Большой · 864 × 1536',
    aspect: '9:16',
  },
] as const;
export type AiImageSize = (typeof AI_IMAGE_PRESETS)[number]['id'];
/** Old jobs and their immutable receipts remain recoverable; 512 is not offered for new work. */
export type AiImageStoredSize = AiImageSize | 512;
export function aiImagePreset(size: unknown) {
  return AI_IMAGE_PRESETS.find((p) => p.id === size);
}
export function isAiImageSize(size: unknown): size is AiImageSize {
  return aiImagePreset(size) !== undefined;
}
export function aiImageDimensions(size: AiImageStoredSize): { width: number; height: number } {
  if (size === 512) return { width: 512, height: 512 };
  const preset = aiImagePreset(size);
  if (!preset) throw new Error('AI_IMAGE_SIZE_INVALID');
  return { width: preset.width, height: preset.height };
}
export function aiImageSizeLabel(size: AiImageSize): string {
  return aiImagePreset(size)?.label ?? 'Неизвестный размер';
}

export type AiComfyWorkflowInput = string | number | boolean | readonly [string, number];
export interface AiComfyWorkflowNode {
  readonly class_type: string;
  readonly inputs: Readonly<Record<string, AiComfyWorkflowInput>>;
}
export type AiComfyWorkflow = Readonly<Record<string, AiComfyWorkflowNode>>;
export interface AiImageProfileSlot {
  readonly nodeId: string;
  readonly input: string;
}
export interface AiImageProfileSlots {
  readonly prompt: readonly AiImageProfileSlot[];
  readonly seed: readonly AiImageProfileSlot[];
  readonly width: readonly AiImageProfileSlot[];
  readonly height: readonly AiImageProfileSlot[];
  readonly filenamePrefix: readonly AiImageProfileSlot[];
  readonly negativePrompt?: readonly AiImageProfileSlot[];
  readonly steps?: readonly AiImageProfileSlot[];
  readonly cfg?: readonly AiImageProfileSlot[];
  readonly sampler?: readonly AiImageProfileSlot[];
  readonly scheduler?: readonly AiImageProfileSlot[];
}
export interface AiImageProfileDefaults {
  readonly steps?: number;
  readonly cfg?: number;
  readonly sampler?: string;
  readonly scheduler?: string;
  readonly negativePrompt?: string;
}
export interface AiImageProfileModelBinding extends AiImageProfileSlot {
  readonly role: 'checkpoint' | 'diffusion' | 'text_encoder' | 'vae';
  readonly filename: string;
}
/** Templates never contain a user's runtime prompt, seed or output prefix. */
export interface AiImageProfileManifest {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly version: number;
  readonly name: string;
  readonly architecture: string;
  readonly workflow: AiComfyWorkflow;
  readonly slots: AiImageProfileSlots;
  readonly models: readonly AiImageProfileModelBinding[];
  readonly defaults: AiImageProfileDefaults;
  readonly sizes: readonly AiImageSize[];
  readonly outputNode: string;
}
export interface AiImageProfileSnapshot {
  readonly recipeKey: AiImageRecipe;
  /** SHA-256 of the canonical definition's UTF-8 bytes, not jsonb::text. */
  readonly digest: string;
  readonly manifest: AiImageProfileManifest;
}
export interface AiImageProfileIssue {
  readonly code: string;
  readonly message: string;
  readonly remedy: string;
  readonly nodeId?: string;
  readonly input?: string;
}
export type AiImageProfileParameter =
  | {
      readonly key: 'steps' | 'cfg';
      readonly kind: 'integer' | 'number';
      readonly min: number;
      readonly max: number;
      readonly step: number;
      readonly value: number;
    }
  | {
      readonly key: 'sampler' | 'scheduler';
      readonly kind: 'enum';
      readonly values: readonly string[];
      readonly value: string;
    }
  | {
      readonly key: 'negativePrompt';
      readonly kind: 'text';
      readonly maxLength: number;
      readonly value: string;
    };
export interface AiImageProfileCompatibility {
  readonly ready: boolean;
  readonly reason: string | null;
  readonly issues: readonly AiImageProfileIssue[];
  readonly parameters: readonly AiImageProfileParameter[];
  readonly checkedSizes: readonly AiImageSize[];
}
export interface AiImagePublishedProfile {
  readonly recipe: AiImageRecipe;
  readonly name: string;
  readonly architecture: string;
  readonly sizes: readonly AiImageSize[];
  readonly ready: boolean;
  readonly reason: string | null;
}
export interface AiImageProfileAdminEntry extends AiImagePublishedProfile {
  readonly digest: string;
  readonly manifest: AiImageProfileManifest;
  readonly availableToUsers: boolean;
  readonly publishedSizes: readonly AiImageSize[];
  readonly approvedSizes: readonly AiImageSize[];
  /** Preserved pre-registry availability is not a successful probe receipt. */
  readonly legacyEnabled: boolean;
  readonly issues: readonly AiImageProfileIssue[];
  readonly parameters: readonly AiImageProfileParameter[];
}
export interface AiImageProfileCatalog {
  readonly registryVersion: number;
  readonly endpointRevision: number;
  readonly endpointFingerprint: string;
  readonly activeRecipe: AiImageRecipe;
  readonly probeDailyLimit: number;
  readonly probeRemainingToday: number;
  readonly profiles: readonly AiImageProfileAdminEntry[];
  readonly discovery: {
    readonly connected: boolean;
    readonly version: string | null;
    readonly reason: string | null;
    readonly diffusionModels: readonly string[];
    readonly textEncoders: readonly string[];
    readonly vaeModels: readonly string[];
    readonly checkpoints: readonly string[];
    readonly nodes: readonly string[];
  };
}
/** Raw ComfyUI API-workflow JSON plus explicit, validated bindings. */
export interface AiImageProfileImportRequest extends Omit<AiImageProfileManifest, 'workflow'> {
  readonly workflow: unknown;
  readonly requestId: string;
  readonly registryVersion: number;
}
export interface AiImageProfileCheckRequest {
  readonly profileDigest: string;
  readonly endpointRevision: number;
  readonly endpointFingerprint: string;
}
export interface AiImageProfileCheckResult extends AiImageProfileCompatibility {
  readonly recipe: AiImageRecipe;
  readonly profileDigest: string;
  readonly endpointRevision: number;
  readonly endpointFingerprint: string;
}
export interface AiImageProfileProbeRequest extends AiImageProfileCheckRequest {
  readonly requestId: string;
  readonly prompt: string;
  readonly size: AiImageSize;
}
export interface AiImageProfilePublicationRequest extends AiImageProfileCheckRequest {
  readonly requestId: string;
  readonly registryVersion: number;
  readonly availableToUsers: boolean;
  readonly sizes: readonly AiImageSize[];
}
export interface AiImageProfileProbe {
  readonly recipe: AiImageRecipe;
  readonly profileDigest: string;
  readonly endpointRevision: number;
  readonly endpointFingerprint: string;
  readonly size: AiImageSize;
  readonly job: AiImageGenerationJob;
  /** Measured dispatch-to-completion time, excluding waiting in the ASA queue. */
  readonly elapsedMs: number | null;
  readonly imageSha256: string | null;
}

export type AiImageJobState =
  | 'admitted'
  | 'submitting'
  | 'unknown'
  | 'running'
  | 'storing'
  | 'complete'
  | 'failed'
  | 'cancelled';

export interface AiGeneratedImage {
  readonly requestId: string;
  readonly recipe?: AiImageRecipe;
  readonly profileName?: string;
  readonly width: number;
  readonly height: number;
  readonly mimeType: 'image/png';
  readonly sizeBytes: number;
  /** Authenticated same-origin route, never a provider or object-storage URL. */
  readonly downloadUrl: string;
}

export interface AiImageGenerationStatus {
  /** Optional for compatibility with an older API response. */
  readonly recipe?: AiImageRecipe;
  readonly profileName?: string;
  readonly profiles?: readonly AiImagePublishedProfile[];
  readonly enabled: boolean;
  readonly ready: boolean;
  readonly reason: string | null;
  readonly sizes: readonly AiImageSize[];
  readonly dailyLimit: number;
  readonly remainingToday: number;
}

export interface AiImageGenerationRequest {
  /** Stable across an uncertain response; never automatically replace or resend. */
  readonly requestId: string;
  readonly prompt: string;
  readonly size: AiImageSize;
  /** Omitted clients retain the default choice in their original request receipt. */
  readonly recipe?: AiImageRecipe;
}

export interface AiImageGenerationJob {
  readonly recipe?: AiImageRecipe;
  readonly profileName?: string;
  readonly purpose?: 'generation' | 'profile_test';
  readonly size?: AiImageStoredSize;
  readonly requestId: string;
  readonly threadId: string;
  readonly state: AiImageJobState;
  readonly prompt: string;
  readonly createdAt: string;
  readonly cancelRequested: boolean;
  /** Waiting for reconciliation of an uncertain GPU outcome; no foreign job details. */
  readonly queuePaused?: boolean;
  readonly errorCode: string | null;
  readonly image: AiGeneratedImage | null;
}

export interface AiImageGenerationAdminConfig {
  readonly configurationVersion: number;
  readonly enabled: boolean;
  readonly dailyLimit: number;
  readonly globalConcurrency: number;
  readonly sizes: readonly AiImageSize[];
  readonly ready: boolean;
  readonly reason: string | null;
  readonly recipe: AiImageRecipe;
}

export interface AiImageGenerationAdminUpdate {
  /** Omitted by older clients: retain current profile. */
  readonly recipe?: AiImageRecipe;
  readonly configurationVersion: number;
  readonly requestId: string;
  readonly enabled: boolean;
  readonly dailyLimit: number;
  readonly globalConcurrency: number;
  readonly sizes: readonly AiImageSize[];
}
