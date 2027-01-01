/** Foundation surface for the contracts package. OpenAPI/JSON Schema and event contract types. */
export const PACKAGE_NAME = '@asa-lab/contracts';
export { AI_TOOL_IDS, AI_TOOL_LABELS, AI_TOOL_DEPENDENCIES } from './ai-tools.js';
export type { AiToolId } from './ai-tools.js';
export { PUBLIC_ARTIFACT_V1_LIMITS, validatePublicArtifact } from './public-artifact.js';
export type {
  PublicArtifact,
  PublicArtifactProvenance,
  PublicArtifactViewerFamily,
  PublicArtifactCapabilities,
  PublicArtifactValidation,
} from './public-artifact.js';
export type {
  AiImageSize,
  AiImageJobState,
  AiGeneratedImage,
  AiImageGenerationStatus,
  AiImageGenerationRequest,
  AiImageGenerationJob,
  AiImageGenerationAdminConfig,
  AiImageGenerationAdminUpdate,
  AiLegacyImageRecipe,
  AiComfyWorkflowInput,
  AiComfyWorkflowNode,
  AiComfyWorkflow,
  AiImageProfileSlot,
  AiImageProfileSlots,
  AiImageProfileDefaults,
  AiImageProfileModelBinding,
  AiImageProfileManifest,
  AiImageProfileSnapshot,
  AiImageProfileIssue,
  AiImageProfileParameter,
  AiImageProfileCompatibility,
  AiImagePublishedProfile,
  AiImageProfileAdminEntry,
  AiImageProfileCatalog,
  AiImageProfileImportRequest,
  AiImageProfileCheckRequest,
  AiImageProfileCheckResult,
  AiImageProfileProbeRequest,
  AiImageProfilePublicationRequest,
  AiImageProfileProbe,
} from './ai-image-generation.js';
export type {
  AiPromptVariable,
  AiGenerationModel,
  AiModelPreference,
  AiCatalogObservation,
  AiCloudCatalogModel,
  AiGenerationPolicy,
  AiGenerationPolicyUpdate,
  AiSystemPromptUpdate,
} from './ai-generation-policy.js';
export { adminDashboardDateBounds, moscowDateKey } from './admin-dashboard-period.js';
export type { AdminDashboardPeriod, AdminDashboardRange } from './admin-dashboard-period.js';
export type { AiAnalytics } from './ai-analytics.js';
export { aiPeriodValid, aiModelValid, isAiAnalytics } from './ai-analytics.js';
export type { AiDashboardUsage, AiUsageOverview, AiUsageTokenTotal } from './ai-usage-overview.js';
export type {
  AiWebSearchMode,
  AiWebSource,
  AiWebImage,
  AiWebWeather,
  AiWebSearchEvidence,
  AiWebSearchStatus,
  AiWebSearchAdminConfig,
  AiWebSearchAdminUpdate,
} from './ai-web-search.js';

export interface PackageInfo {
  readonly name: string;
  readonly stable: boolean;
}

export function packageInfo(): PackageInfo {
  return { name: PACKAGE_NAME, stable: false };
}

export {
  ELECTRONICS_DISPLAY_LIMITS,
  PUBLIC_ELECTRONICS_PROPERTIES,
  PUBLIC_ELECTRONICS_EDITOR_PROPERTIES,
  publicElectronicsDeviceInputs,
  validatePublicProjectDisplayArtifact,
  validateClassroomElectronicsSimulation,
  validateClassroomFreeElectronicsSimulation,
} from './public-project-display-artifact.js';
export type {
  ElectronicsDisplayArtifact,
  ElectronicsSimulationArtifact,
  ElectronicsSimulationPayload,
  ClassroomElectronicsSimulation,
  ClassroomFreeElectronicsSimulation,
  PublicSimulationComponent,
  PublicProjectDisplayArtifact,
  PublicDisplayComponent,
  PublicDisplayConnection,
  PublicDisplayPoint,
  PublicDisplayComponentKind,
  PublicDisplayVisualProperties,
} from './public-project-display-artifact.js';
export type {
  PublicScratchPlayerBootstrap,
  StudentScratchReviewBootstrap,
} from './public-scratch-player';
export {
  validatePublicThreeDArtifact,
  PUBLIC_THREE_D_NODE_FIELDS,
  PUBLIC_THREE_D_LIMITS,
  PUBLIC_THREE_D_PRIMITIVES,
} from './public-three-d-artifact.js';
export type { PublicThreeDArtifact, PublicThreeDNode } from './public-three-d-artifact.js';
export {
  publicCadArtifact,
  validatePublicCadArtifact,
  type PublicCadArtifact,
} from './public-cad-artifact.js';
export {
  validatePublicRoboticsArtifact,
  PUBLIC_ROBOTICS_ROBOT_FIELDS,
  PUBLIC_ROBOTICS_LIMITS,
} from './public-robotics-artifact.js';
export {
  validatePublicRoboticsArtifactV6,
  PUBLIC_ROBOTICS_V6_LIMITS,
} from './public-robotics-artifact-v6.js';
export type {
  PublicRoboticsArtifactV6,
  PublicRoboticsWorldV6,
  PublicRoboticsFieldV6,
  PublicRoboticsBodyV6,
  PublicRoboticsFloorMarkV6,
} from './public-robotics-artifact-v6.js';
export type {
  PublicRoboticsArtifact,
  PublicRoboticsWorld,
  PublicRoboticsField,
  PublicRoboticsRobot,
  PublicRoboticsPoint,
  PublicRoboticsPose,
  PublicRoboticsWall,
  PublicRoboticsBall,
  PublicRoboticsFloorMark,
} from './public-robotics-artifact.js';

export type {
  AiOllamaCloudModel,
  AiOllamaCloudAccount,
  AiOllamaCloudInspection,
  AiOllamaCloudKey,
  AiOllamaCloudPool,
  AiOllamaCloudKeyUpdate,
} from './ai-ollama-cloud.js';
export type {
  AiTokenBudgetLimit,
  AiTokenBudgetAdmin,
  AiTokenBudgetUpdate,
  AiTokenBudgetsOwn,
} from './ai-token-budgets.js';

export {
  AI_IMAGE_PRESETS,
  aiImagePreset,
  aiImageDimensions,
  isAiImageSize,
  aiImageSizeLabel,
} from './ai-image-generation.js';
export type { AiImageStoredSize } from './ai-image-generation.js';

export { AI_IMAGE_RECIPES, AI_IMAGE_LEGACY_RECIPES } from './ai-image-generation.js';
export type { AiImageRecipe } from './ai-image-generation.js';
export {
  AI_TEXT_UNAVAILABLE,
  isAiChatNotice,
  AI_IMAGE_UNAVAILABLE,
  AI_SEARCH_UNAVAILABLE,
  aiPublicErrorMessage,
  AI_CHAT_TOOLS,
  AI_TOOL_ACTIVITY_LABELS,
  isAiToolActivity,
} from './ai-chat-feedback.js';
export type { AiChatTool, AiToolActivity, AiPreviewResult } from './ai-chat-feedback.js';

export { publicArduinoBlocks, classroomArduinoBlocks } from './public-arduino-blocks.js';
export {
  validateStudentPublicationReviewArtifact,
  type RoboticsPublicationReviewArtifact,
  type ScratchPublicationReviewArtifact,
  type StudentPublicationReviewArtifact,
} from './student-publication-review-artifact.js';

export type {
  ChessNetworkScope,
  ChessNetworkPolicy,
  ChessNetworkAccess,
  ChessNetworkLobby,
  ChessLobbyPlayer,
  ChessNetworkInvite,
  ChessNetworkMatch,
  ChessNetworkAction,
} from './chess-network.js';

export type { CheckersNetworkMatch, CheckersNetworkPosition } from './checkers-network.js';

export { PERSONAL_PROGRESS_GROUP_LIMIT, GROUP_RATING_PAGE_LIMIT } from './personal-progress.js';
export type {
  GroupRatingPeerV1,
  GroupRatingOwnV1,
  GroupRatingPageV1,
  GroupRatingAvatarBatchV1,
  ProgressAvailabilityV1,
  ProgressScopeV1,
  ProgressMetricNameV1,
  ProgressCounterV1,
  ProgressCoverageV1,
  OwnGroupResultV1,
  OwnProgressGroupV1,
  PersonalProgressSummaryV1,
  PersonalRatingV2,
  PersonalRatingCategoryV2,
} from './personal-progress.js';
