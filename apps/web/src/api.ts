/** Thin same-origin API client. The session lives in an HttpOnly cookie and
 * determines access; frozen copy destinations are independently server-validated. */

import type { ModulePreviewDescriptor } from '@asa-lab/module-sdk';
import type { ArduinoControllerState } from '@asa-lab/electronics/simulation';
import { call } from './api-call';
import { projectEntries } from './games/game-catalog';
import {
  projectDraftMutationId,
  projectDraftMutationIdSync,
} from './modules/project-draft-mutation';
import { saveProjectSnapshot } from './project-snapshot-client';
import { notifySessionLoggedOut } from './session-fetch';
import { pausePersonalReads } from './portal-requests';
import {
  beginTelemetryIdentityObservation,
  beginTelemetryWorkspaceSwitch,
  finishTelemetryWorkspaceSwitch,
  observeTelemetryIdentity,
} from './telemetry-context';

export type { ApiError, ApiResult } from './api-call';
export type { ProjectSnapshotInfo } from './project-snapshot-client';

export interface PublicUser {
  identityKind?: 'account' | 'student';
  id: string;
  displayName: string;
  email: string | null;
}

export type SafeTaskBlock =
  | { type: 'heading' | 'paragraph' | 'callout'; text: string }
  | { type: 'list'; items: string[] }
  | { type: 'link'; text: string; href: string }
  | { type: 'image'; alt: string; contentHash: string; src?: string }
  | { type: 'file'; name: string; contentHash: string; src?: string };

export interface AuthoredActivityDraft {
  /** Explicit on new typed tasks; omitted only by historical author clients. */
  kind?: 'project' | 'essay' | 'manual' | 'quiz' | 'file';
  quizVersionId?: string | null;
  quizDraftId?: string | null;
  quizDraftRevision?: number | null;
  starterProjectVersionId?: string | null;
  title: string;
  goal?: string | null;
  blocks?: SafeTaskBlock[];
  instructions: string | null;
  moduleKey: string | null;
  resultMode: 'ungraded' | 'completion' | 'graded';
  maxPoints: number | null;
  policies: {
    attemptPolicy: Record<string, unknown> | null;
    resultSelectionPolicy: Record<string, unknown> | null;
    completionPolicy: Record<string, unknown> | null;
    latePolicy: Record<string, unknown> | null;
    assessmentPolicy: Record<string, unknown> | null;
    feedbackReleasePolicy: Record<string, unknown> | null;
  };
}

export interface EssayLearningResponse {
  activityRunId: string;
  participationId: string;
  activityVersionId: string;
  title: string;
  instructions: string | null;
  goal: string | null;
  blocks: SafeTaskBlock[] | null;
  resultMode: 'ungraded' | 'completion' | 'graded';
  maxPoints: number | null;
  canStart: boolean;
  canEdit: boolean;
  attempt: {
    id: string;
    number: number;
    state: LearningAttemptState;
    revisionOfAttemptId: string | null;
    revision: number;
    text: string;
    savedAt: string;
    submittedAt: string | null;
    submissionId: string | null;
    digest: string | null;
    reviewDecision: 'accepted' | 'changes_requested' | 'incomplete' | 'excused' | null;
    feedback: string | null;
  } | null;
}

export interface LearningAnswerFile {
  id: string;
  name: string;
  sizeBytes: number;
  contentType: string;
  sha256: string;
}

export interface FileLearningResponse extends Omit<EssayLearningResponse, 'attempt'> {
  attempt:
    | (Omit<NonNullable<EssayLearningResponse['attempt']>, 'text'> & {
        file: LearningAnswerFile | null;
      })
    | null;
}

export const fileLearningPath = (runId: string) =>
  `/api/learning/file/runs/${encodeURIComponent(runId)}`;

export type ExactLearningSubmission =
  | {
      kind: 'file';
      submissionId: string;
      sourceRevision: number;
      digest: string;
      file: LearningAnswerFile;
    }
  | {
      kind: 'quiz';
      submissionId: string;
      sourceRevision: number;
      digest: string;
      questions: QuizAttemptQuestion[];
      answers: Record<string, QuizAnswer>;
      autoPoints: number;
      manualPending: boolean;
    }
  | {
      kind: 'essay';
      submissionId: string;
      sourceRevision: number;
      digest: string;
      text: string;
    }
  | {
      /** Missing only on historical Project responses. */
      kind?: 'project';
      submissionId: string;
      projectId?: string;
      projectVersionId: string;
      sourceRevision: number | null;
      digest: string;
      moduleKey: string;
      document: unknown;
      preview: import('@asa-lab/module-sdk').ModulePreviewDescriptor | null;
      electronicsSimulation?: import('@asa-lab/contracts').ClassroomElectronicsSimulation;
    };

export interface AuthoredActivityLearnerPreview {
  kind?: string;
  source: {
    kind: 'draft' | 'published';
    id: string | null;
    draftRevision: number | null;
    versionNumber: number | null;
    contentDigest: string;
  };
  assignment: {
    title: string;
    goal: string | null;
    blocks: SafeTaskBlock[];
    brief: string | null;
    sampleImage: string | null;
  };
  moduleKey: string | null;
  resultMode: 'ungraded' | 'completion' | 'graded';
  maxPoints: number | null;
  policies: Record<string, unknown>;
  learnerRuntime: false;
}

export interface CapabilityRef {
  capability: string;
  state: string;
}

export interface TeacherHomeAttention {
  reviews: Array<{
    key: string;
    classroomId: string;
    classroomTitle: string;
    assignmentId: string;
    assignmentTitle: string;
    seatId: string;
    learnerName: string;
    attemptId: string | null;
  }>;
  joinRequests: Array<{
    id: string;
    classroomId: string;
    classroomTitle: string;
    learnerName: string;
  }>;
  classrooms: Array<{ id: string; title: string }>;
  joinRequestsMayBeLimited: boolean;
}

export interface WorkspaceRef {
  workspaceId: string;
  kind: string;
  title: string;
  role: string;
}

export interface SchoolWorkspace {
  workspaceId: string;
  tenantId: string;
  schoolId: string;
  userId: string;
  title: string;
  role: 'school_admin';
}

export interface SessionPayload {
  authenticated: true;
  user: PublicUser;
  account: PublicUser;
  capabilities: CapabilityRef[];
  workspaces: WorkspaceRef[];
  activeWorkspace: { workspaceId: string; kind: string };
  actions?: readonly string[];
  navigation: { classes: boolean; classroomManagement: boolean; contentAuthoring?: boolean };
  /** The teacher's own zone; every classroom date is read in it. */
  timeZone: string | null;
  verification?: AccountVerificationState;
}

export type AuthProviderId = 'max' | 'telegram' | 'email';
export type SocialAuthProvider = 'max' | 'telegram';
export type AuthProviderAvailabilityReason =
  | 'ready'
  | 'disabled'
  | 'not_configured'
  | 'invalid_token'
  | 'delivery_unavailable'
  | 'unavailable';

export interface AuthProviderAvailability {
  id: AuthProviderId;
  available: boolean;
  enforcementEligible?: boolean;
  enforcementReason?: AuthProviderAvailabilityReason | 'delivery_unverified';
  reason: AuthProviderAvailabilityReason;
  checkedAt: string | null;
  launchUrl?: string | null;
}

export interface AccountVerificationState {
  policyEnabled: boolean;
  required: boolean;
  reason:
    | 'disabled'
    | 'verified'
    | 'grace_period'
    | 'providers_unavailable'
    | 'providers_unverified'
    | 'verification_required';
  dueAt: string | null;
  verifiedProvider: AuthProviderId | null;
  providers: AuthProviderAvailability[];
}

export interface SocialPairing {
  pairingToken: string;
  launchUrl: string;
  expiresAt: string;
}

export type SocialPairingResult =
  | { status: 'pending' | 'expired' | 'invalid' | 'consumed' | 'unavailable' }
  | { status: 'authenticated'; session: SessionPayload }
  | { status: 'linked'; linked: true }
  | {
      status: 'registration_required';
      profile: { displayName: string | null; username: string | null };
    };

export interface SocialRegistrationInput {
  pairingToken: string;
  /** Required for Telegram; native MAX creates an external-only Account. */
  email?: string;
  username: string;
  displayName: string;
  birthDate: string;
  country: string;
  password?: string;
}

export interface MaxAuthConfig {
  enabled: boolean;
  launchUrl: string | null;
}

export interface LocalPreviewAuthConfig {
  enabled: boolean;
}

export interface MaxAccountStatus {
  linked: boolean;
  verifiedAt: string | null;
  firstAuthenticatedAt: string | null;
  promptDue: boolean;
  promptDismissedUntil: string | null;
  available: boolean;
  canUnlink?: boolean;
}

export interface AccountPasswordStatus {
  configured: boolean;
  canResetWithoutCurrent: boolean;
}

export interface AccountProfile {
  email: string | null;
  emailVerificationState: string;
  username: string;
  displayName: string;
  bio: string;
  birthDate: string;
  country: string;
  capabilities: CapabilityRef[];
  workspaces: WorkspaceRef[];
}

export interface AccountAvatar {
  avatarDataUrl: string | null;
}

export interface AccountSession {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  current: boolean;
  userAgentSummary: string | null;
}

export type BotAction = 'login' | 'register' | 'class_join';

export interface BotChallenge {
  action: BotAction;
  nonce: string;
  salt: string;
  difficulty: number;
  issuedAt: number;
  expiresAt: number;
  signature: string;
}

export interface BotProof extends BotChallenge {
  counter: number;
}

export interface Classroom {
  id: string;
  learningContext?: {
    id: string;
    kind: 'school' | 'independent_teaching';
    schoolId: string | null;
  };
  title: string;
  status: string;
  ageBand: '6-8' | '9-10' | '11-12' | '13-15' | '16-18' | 'mixed';
  topicKeys: string[];
  safeModeDefault: boolean;
  legacyProtection?: boolean;
  studentCount: number;
  /** Сдано и ещё не отвечено: сколько работ ждёт преподавателя. */
  awaitingReview?: number;
  /** Выдано заданий, сдано работ, сколько учеников не сдали ничего. */
  assignedCount?: number;
  submittedCount?: number;
  behindCount?: number;
  joinCodeVersion: number | null;
  joinCodeStatus: 'active' | 'revoked' | null;
  joinCode: string | null;
  teacherRole: 'owner' | 'co_teacher';
  workspaceKind: 'personal' | 'organization';
  workspaceTitle: string;
  createdAt: string;
  archivedAt: string | null;
}

export type ClassroomStatus = 'active' | 'archived' | 'deleted';

/** A badge a teacher gave a learner, with the reason if one was written. */
export interface SeatAward {
  awardKey: string;
  note: string | null;
  createdAt: string;
  awardedBy: string;
}

/** A task in a teacher's own library, written once and given out many times. */
export interface LibraryAssignment {
  id: string;
  title: string;
  brief: string | null;
  /** The one sentence the task turns on, shown set apart from the rest. */
  goal: string | null;
  moduleKey: string;
  /** Возраст, на который написано задание. Тот же словарь, что у классов. */
  ageBand: string | null;
  sampleImage: string | null;
  isDemo: boolean;
  /** Папка на полке преподавателя. null — задание лежит в корне. */
  folderId: string | null;
  folderTitle: string | null;
  /** Задание прошлых лет: убрано из списка, но живо вместе с работами учеников. */
  archivedAt: string | null;
  /** Кому открыто и скольким коллегам поимённо. */
  visibility: Visibility;
  sharedWith: number;
  /** В каких курсах это задание стоит. */
  courseTitles: string[];
  /** Своя переделка чужого задания: копия помнит источник. */
  copiedFrom: { id: string; title: string } | null;
  createdAt: string;
  updatedAt: string;
  handoutCount: number;
  startedCount: number;
  submittedCount: number;
  /** Кому выдавалось и в какие учебные годы — по этому и ищут через год. */
  classroomTitles: string[];
  academicYears: string[];
  lastHandedOutAt: string | null;
}

/**
 * Кому открыто содержимое.
 *
 * Один и тот же порядок у задания и у курса: только мне → названным
 * преподавателям → моей школе → всем. Вопрос один, и два разных ответа в двух
 * местах преподаватель не удержит в голове.
 */
export type Visibility = 'private' | 'teachers' | 'school' | 'public';

export const VISIBILITY_OPTIONS: ReadonlyArray<{ value: Visibility; label: string; hint: string }> =
  [
    { value: 'private', label: 'Только мне', hint: 'Никто, кроме вас, этого не видит.' },
    {
      value: 'teachers',
      label: 'Названным преподавателям',
      hint: 'Видят только те, кого вы добавите по почте.',
    },
    { value: 'school', label: 'Моей школе', hint: 'Видят все преподаватели вашей школы.' },
    {
      value: 'public',
      label: 'Всем',
      hint: 'Попадёт в общий каталог: увидит любой преподаватель.',
    },
  ];

export function visibilityLabel(value: string): string {
  return VISIBILITY_OPTIONS.find((entry) => entry.value === value)?.label ?? 'Только мне';
}

/** Курс — порядок, в котором проходят задания. */
export interface PublishedCoursePin {
  /** JSON pointer into this exact immutable outline, never a mutable root. */
  pointer: string;
  pinKind: 'project' | 'essay' | 'manual';
  available: boolean;
  activityId: string | null;
  versionId: string | null;
  versionNumber: number | null;
  title: string | null;
  instructions: string | null;
  goal: string | null;
  /** False means the historical version predates this snapshot; null means unavailable pin. */
  goalSnapshotPresent: boolean | null;
  blocks: SafeTaskBlock[] | null;
  blocksSnapshotPresent: boolean | null;
  moduleKey: string | null;
  resultMode: string | null;
  maxPoints: number | null;
  policySnapshot: Record<string, unknown> | null;
  contentDigest: string | null;
}

export interface PublishedAuthorVersion {
  id: string;
  versionNumber: number;
  title?: string;
  goal?: string | null;
  instructions?: string | null;
  pinnedActivities?: PublishedCoursePin[];
  outline?: {
    course: { title: string; summary: string | null; ageBand?: string | null };
    sections: Array<{
      sourceSectionId: string;
      title: string;
      summary: string | null;
      lessons: Array<{
        sourceLessonId: string;
        title: string;
        summary?: string | null;
        content: string | null;
        blocks: LessonBlock[];
        kind?: 'material' | 'assignment';
        estimatedMinutes?: number | null;
        learningActivityVersionId?: string | null;
        assignment?: {
          learningActivityVersionId?: string;
          sourceAssignmentId?: string;
          title?: string;
          goal?: string | null;
          brief?: string | null;
          ageBand?: string | null;
          staticSampleImage?: string | null;
          hasVersionedSample?: boolean;
          sampleContentType?: string | null;
          sampleChecksum?: string | null;
          moduleKey?: string;
          resultMode?: string;
          maxPoints?: number | null;
        } | null;
      }>;
    }>;
  };
}

export interface Course {
  draftRevision: number;
  draftActive?: boolean;
  draftBaseVersionId?: string | null;
  draftBaseVersionNumber?: number | null;
  id: string;
  title: string;
  summary: string | null;
  visibility: Visibility;
  ageBand: string | null;
  itemCount: number;
  sectionCount: number;
  lessonCount: number;
  assignmentCount: number;
  /** Скольким коллегам открыт поимённо. */
  sharedWith: number;
  copiedFromCourseId: string | null;
  publicationState: 'draft' | 'published' | 'changed';
  publishedVersion: number | null;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
}

export interface CourseItem {
  id: string;
  title: string;
  goal: string | null;
  moduleKey: string;
  sampleImage: string | null;
  position: number;
}

export type LessonBlock = { id: string; hidden?: boolean } & (
  | { type: 'paragraph'; text: string }
  | { type: 'heading'; text: string; level: 2 | 3 }
  | { type: 'callout'; text: string; tone: 'note' | 'tip' | 'warning' }
  | { type: 'image'; url: string; alt: string; caption: string }
  | { type: 'video'; url: string; title: string }
  | { type: 'audio'; url: string; title: string }
  | { type: 'file'; url: string; label: string }
  | { type: 'code'; text: string; language?: string }
  | { type: 'formula'; text: string }
  | { type: 'table'; rows: string[][] }
  | { type: 'divider' }
  | { type: 'activity'; learningActivityVersionId: string }
  | { type: 'manual-material'; learningActivityVersionId: string }
);

export interface CourseManualMaterial {
  source: { kind: 'published'; id: string; versionNumber: number; contentDigest: string };
  title: string;
  blocks: SafeTaskBlock[];
}

export interface CourseLesson {
  id: string;
  title: string;
  summary: string | null;
  content: string | null;
  blocks: LessonBlock[];
  kind: 'material' | 'assignment';
  assignmentId: string | null;
  learningActivityVersionId: string | null;
  assignmentTitle: string | null;
  moduleKey: string | null;
  estimatedMinutes: number | null;
  position: number;
  hidden: boolean;
}

export interface CourseSection {
  id: string;
  title: string;
  summary: string | null;
  position: number;
  hidden: boolean;
  lessons: CourseLesson[];
}

export interface CourseLessonInput {
  sectionId: string;
  title: string;
  summary: string | null;
  content: string | null;
  blocks: LessonBlock[];
  kind: 'material' | 'assignment';
  assignmentId: string | null;
  learningActivityVersionId?: string | null;
  estimatedMinutes: number | null;
}

export interface ClassroomCoursePractice {
  blockId: string;
  learningActivityVersionId: string;
  classroomAssignmentId: string | null;
  title: string;
  kind: string;
  moduleKey: string | null;
  startedCount: number;
  submittedCount: number;
}

export interface ClassroomCourseRunLesson {
  practices?: ClassroomCoursePractice[];
  id: string;
  sourceLessonId: string;
  title: string;
  summary: string | null;
  content: string | null;
  blocks: LessonBlock[];
  kind: 'material' | 'assignment';
  estimatedMinutes: number | null;
  position: number;
  classroomAssignmentId: string | null;
  assignmentTitle: string | null;
  assignmentGoal: string | null;
  assignmentBrief: string | null;
  moduleKey: string | null;
  sampleImage: string | null;
  seatCount: number;
  startedCount: number;
  submittedCount: number;
  completedCount: number;
  canonicalCounts: null | CanonicalLearningCounts;
}

export interface CourseUsageRun {
  id: string;
  classroomId: string;
  classroomTitle: string;
  classroomStatus: 'active' | 'archived';
  courseVersionId: string;
  versionNumber: number;
  title: string;
  status: 'open' | 'closed';
  audienceType: 'whole_class' | 'named_learners' | null;
}

export interface ClassroomCourseRun {
  id: string;
  courseId: string;
  courseVersionId: string;
  versionNumber: number;
  title: string;
  summary: string | null;
  dueAt: string | null;
  status: 'open' | 'closed';
  publishedAt: string;
  startedCount: number;
  submittedCount: number;
  sections: Array<{
    id: string;
    title: string;
    summary: string | null;
    position: number;
    lessons: ClassroomCourseRunLesson[];
  }>;
}

export interface CourseActivityOccurrence {
  /** Exact assignment applicability. Missing on historic responses. */
  requirement?: 'required' | 'excused' | 'not_assigned' | 'unknown';
  blockId: string;
  activityRunId: string;
  classroomAssignmentId: string;
  learningActivityVersionId: string;
  title: string;
  goal: string | null;
  blocks?: SafeTaskBlock[] | null | undefined;
  activityKind?: 'project' | 'essay' | 'quiz' | 'file';
  moduleKey: string | null;
  sampleImage: string | null;
  projectId: string | null;
  submittedAt: string | null;
  snapshotRevision: number | null;
  updatedAt: string | null;
  canonicalState: CanonicalLearningSurfaceState | null;
  workOriginAmbiguous: boolean;
}

export interface SeatCourseRunLesson extends Omit<
  ClassroomCourseRunLesson,
  'seatCount' | 'startedCount' | 'submittedCount' | 'completedCount' | 'practices'
> {
  /** Exact lesson-level Course ActivityRun; null when the origin is unprovable. */
  activityRunId?: string | null;
  activityOccurrences: CourseActivityOccurrence[];
  projectId: string | null;
  submittedAt: string | null;
  snapshotRevision: number | null;
  updatedAt: string | null;
  completedAt: string | null;
  canonicalState: CanonicalLearningSurfaceState | null;
  courseStartAllowed?: boolean;
  legacySubmitAllowed?: boolean;
}

export interface SeatCourseRun {
  id: string;
  courseId: string;
  courseVersionId: string;
  versionNumber: number;
  classroomTitle: string;
  title: string;
  summary: string | null;
  dueAt: string | null;
  status: 'open' | 'closed';
  sections: Array<{
    id: string;
    title: string;
    summary: string | null;
    position: number;
    lessons: SeatCourseRunLesson[];
  }>;
}

/** Строка общего каталога: чужой курс или чужое задание. */
export interface CatalogueEntry {
  kind: 'course' | 'assignment';
  id: string;
  title: string;
  summary: string | null;
  moduleKey: string | null;
  ageBand: string | null;
  visibility: Visibility;
  sampleImage: string | null;
  itemCount: number;
  authorName: string;
  authorSchool: string | null;
  createdAt: string;
}

export interface PublicKnowledgeItem {
  id: string;
  cover?: string | null;
  featured?: boolean;
  title: string;
  summary: string | null;
  authorName: string;
  publishedAt: string;
  lessonCount: number;
  isAuthor?: boolean;
  enrollmentOpen?: boolean;
}

export interface CatalogueCoursePreview {
  versionId?: string;
  contentHash?: string;
  destinationTenantId?: string;
  pinnedItems?: Record<string, CataloguePinnedItem>;
  versionNumber: number;
  title: string;
  summary: string | null;
  publishedAt: string;
  sections: Array<{
    id: string;
    title: string;
    summary: string | null;
    position: number;
    lessons: Array<{
      id: string;
      title: string;
      summary: string | null;
      content: string | null;
      blocks: LessonBlock[];
      kind: 'material' | 'assignment';
      estimatedMinutes: number | null;
      position: number;
      learningActivityVersionId?: string;
    }>;
  }>;
}

export interface CataloguePinnedItem {
  versionId: string;
  versionNumber: number;
  title: string;
  moduleKey: string | null;
  goal: string | null;
  brief: string | null;
  blocks: SafeTaskBlock[];
  sampleImage: string | null;
}
export interface CatalogueCopyRequest {
  versionId: string;
  contentHash: string;
  requestId: string;
  destinationTenantId: string;
}
export interface CatalogueCopyReceipt {
  id: string;
  sourceVersionId?: string;
  sourceVersionNumber?: number;
  sourceContentHash?: string;
  reused?: boolean;
}

export interface ContentShare {
  accountId: string;
  email: string;
  displayName: string;
  createdAt: string;
}

/** Папка банка заданий. Дерево до четырёх уровней. */
export interface AssignmentFolder {
  id: string;
  parentId: string | null;
  title: string;
  depth: number;
  /** Заданий в самой папке и вместе с вложенными. */
  directCount: number;
  totalCount: number;
}

export interface GalleryItem {
  projectId: string;
  title: string;
  moduleKey: string;
  /** How the author is named under the picture: a roster label or a display name. */
  authorLabel: string;
  publishedAt: string;
  snapshotRevision: number;
  editorsChoice: boolean;
  likeCount: number;
  wowCount: number;
  viewerLiked: boolean;
  viewerWowed: boolean;
  /** The author, or whoever put it up — the two people who may take it down. */
  viewerMayRemove: boolean;
}

/** Подборка работ из галереи, отложенных себе. */
export interface Collection {
  id: string;
  title: string;
  itemCount: number;
  createdAt: string;
}

export interface CollectionItem {
  projectId: string;
  title: string;
  moduleKey: string;
  authorLabel: string;
  snapshotRevision: number;
  editorsChoice: boolean;
  addedAt: string;
}

/** Класс, в котором учится сам владелец аккаунта. */
export interface AttendedClass {
  seatId: string;
  classroomId: string;
  classroomTitle: string;
  teacherDisplayName: string;
  safeMode?: boolean;
  openCount: number;
  unfinishedCount: number;
}

export interface GalleryWork {
  projectId: string;
  title: string;
  moduleKey: string;
  authorLabel: string;
  publishedAt: string;
  snapshotRevision: number;
  editorsChoice: boolean;
  likeCount: number;
  wowCount: number;
  viewerLiked: boolean;
  viewerWowed: boolean;
  viewerMayRemove: boolean;
  /** The author looking at their own work: no reactions, no copy. */
  viewerIsAuthor: boolean;
  /** The model itself, so the page can say what the work is built from. */
  document: unknown;
  copiedFromAuthor: string | null;
  copiedFromTitle: string | null;
  description: string | null;
  tags: readonly string[];
  license: string;
  visibility: 'link' | 'public';
  /** Сколько раз работу взяли за основу. */
  copyCount: number;
}

export interface AssignmentClassroom {
  classroomId: string;
  classroomTitle: string;
  handedOut: boolean;
  dueAt: string | null;
}

/** Work a teacher set for a class, with how far the class has got with it. */
export interface ClassroomAssignment {
  /** The handout: this task, in this class. */
  id: string;
  /** The library task behind it, shared by every class that has it. */
  assignmentId: string;
  title: string;
  brief: string | null;
  goal: string | null;
  moduleKey: string;
  dueAt: string | null;
  status: 'open' | 'closed';
  createdAt: string;
  /** One of the ten a class is given rather than one the teacher wrote. */
  isDemo: boolean;
  /** Picture of what to make: half the brief on a "make this" task. */
  sampleImage: string | null;
  seatCount: number;
  startedCount: number;
  submittedCount: number;
  /** Canonical audience, null for legacy handouts. */
  audienceType: 'whole_class' | 'named_learners' | null;
  /** Active canonical recipients, null for legacy handouts. */
  assignedCount: number | null;
}

export interface LearningAssignableActivity {
  id: string;
  versionId: string;
  title: string;
  instructions: string | null;
  kind: 'project' | 'quiz' | 'file' | 'essay';
  moduleKey: string | null;
}

export interface ClassroomAssignmentProgress {
  seatId: string;
  displayLabel: string;
  avatarKey: string | null;
  /** Null until the learner has opened the assignment. */
  projectId: string | null;
  /** Null while the editor has never saved a picture of this work. */
  snapshotRevision: number | null;
  startedAt: string | null;
  submittedAt: string | null;
  badge: string | null;
  canonicalState: CanonicalLearningSurfaceState | null;
}

export type CanonicalLearningWorkflowState =
  | 'not_applicable'
  | 'not_started'
  | 'in_progress'
  | 'submitted'
  | 'waiting_review'
  | 'changes_requested'
  | 'completed'
  | 'invalidated';

export interface CanonicalLearningSelectedResult {
  attemptId: string;
  resultRevisionId: string | null;
  compatibilityAssessmentResultId: string | null;
  rawPoints: number | null;
  maxPoints: number | null;
  percentageBasisPoints: number | null;
  displayGrade: string | null;
  completionValue: boolean | null;
  outcome: 'passed' | 'failed' | 'incomplete' | 'excused' | null;
  publishedAt: string;
}

export interface CanonicalLearningSurfaceState {
  activityRunId?: string | null;
  effectiveDueAt?: string | null;
  workflowState: CanonicalLearningWorkflowState;
  selectedResult: CanonicalLearningSelectedResult | null;
  flags: string[];
  learnerMessageCode: string | null;
  compatibilityDiagnostic?: string;
}

export interface CanonicalLearningCounts {
  notStarted: number;
  inProgress: number;
  submitted: number;
  waitingReview: number;
  changesRequested: number;
  completed: number;
}

export type LearningAttemptState =
  'not_started' | 'in_progress' | 'submitted' | 'evaluating' | 'closed' | 'invalidated' | 'expired';

export interface LearningStartReceipt {
  projectId: string;
  participationId: string;
  activityRunId: string;
  attemptId: string;
  attemptNumber: number;
  state: LearningAttemptState;
  reused: boolean;
}

/** One canonical row from immutable attempt through the published result. */
export interface GradebookEntry {
  courseRunId?: string | null;
  courseTitle?: string | null;
  seatId: string;
  removedFromClass?: boolean;
  displayLabel: string;
  assignmentId: string;
  assignmentTitle: string;
  attemptId: string | null;
  attemptNumber: number | null;
  state: LearningAttemptState | CanonicalLearningWorkflowState;
  submittedAt: string | null;
  points: number | null;
  maxPoints: number | null;
  percentage: number | null;
  displayGrade: string | null;
  outcome: 'passed' | 'failed' | 'incomplete' | 'excused' | null;
  feedback: string | null;
  publishedAt: string | null;
  canonicalState: CanonicalLearningSurfaceState | null;
  compatibilityDiagnostic: string | null;
}

export interface LearningReviewContext {
  gradingScheme?: {
    id: string;
    title: string;
    version: number;
    bands: Array<{ minBasisPoints: number; label: string }>;
    source: 'run_pin';
  } | null;
  participationId: string;
  activityRunId: string;
  resultMode: 'graded' | 'completion' | 'ungraded';
  maxPoints: number | null;
  title: string;
  instructions: string | null;
  moduleKey: string;
  selectionPolicy: string;
  teacherSelectedAttemptId: string | null;
  attempts: Array<{
    id: string;
    number: number;
    state: LearningAttemptState;
    closedAt: string | null;
    revisionOfAttemptId: string | null;
    submissionId: string | null;
    projectVersionId: string | null;
    submittedAt: string | null;
    results: Array<{
      id: string;
      revision: number;
      supersedesId: string | null;
      decision: string | null;
      points: number | null;
      maxPoints: number | null;
      feedback: string | null;
      reason: string | null;
      publishedAt: string;
    }>;
  }>;
}

export interface LearningConditions {
  impact: {
    participants: number;
    activeAttempts: number;
    submittedAttempts: number;
    excused: boolean;
  };
  runId: string;
  participationId: string | null;
  revision: number;
  overrides: Record<string, string | number | null>;
  effective: {
    values: Record<string, string | number | null>;
    sources: Record<string, string>;
    extraAttempts: number;
    teacherUnlocked: boolean;
    timezone: string | null;
  };
}
export interface LearningAudience {
  id: string;
  type: 'whole_class' | 'named_learners';
  status: 'active' | 'ended';
  courseRunId: string | null;
  members: Array<{
    seatId: string;
    label: string;
    status: string;
    included: boolean;
    withdrawn: boolean;
  }>;
}

export interface LearnerResult {
  classroomTitle: string;
  assignmentId: string;
  assignmentTitle: string;
  attemptNumber: number;
  state: LearningAttemptState;
  points: number | null;
  maxPoints: number | null;
  percentage: number | null;
  displayGrade: string | null;
  outcome: 'passed' | 'failed' | 'incomplete' | 'excused';
  feedback: string | null;
  publishedAt: string;
  canonicalState: CanonicalLearningSurfaceState | null;
}

/** The same assignment as the learner sees it: theirs, and where they are. */
export interface SeatAssignment {
  activityVersionId?: string;
  activityKind?: 'project' | 'essay' | 'quiz' | 'file';
  id: string;
  /** Exact Direct or lesson-level Course ActivityRun for atomic Start. */
  activityRunId?: string | null;
  /** Retired old Direct Start hint; the server now always returns false. */
  legacyStartAllowed?: boolean;
  /** Server-proven atomic Start for an unstarted Course assignment lesson. */
  courseStartAllowed?: boolean;
  /** Server-proven existing old Direct work with no immutable origin. */
  legacySubmitAllowed?: boolean;
  title: string;
  brief: string | null;
  goal: string | null;
  blocks?: SafeTaskBlock[] | null | undefined;
  moduleKey: string;
  dueAt: string | null;
  status: 'open' | 'closed';
  sampleImage: string | null;
  projectId: string | null;
  submittedAt: string | null;
  /** Снимок собственной работы: по нему ученик вспоминает, на чём остановился. */
  snapshotRevision: number | null;
  /** Когда работа менялась в последний раз. */
  updatedAt: string | null;
  canonicalState: CanonicalLearningSurfaceState | null;
}

/** A project-scoped, server-resolved Learning origin and learner workflow. */
export type LearningWorkContext =
  | { state: 'not_learning' | 'denied' | 'unavailable'; projectId: string }
  | {
      state: 'ready';
      projectId: string;
      moduleKey: string;
      origin: {
        immutable: boolean;
        participationId: string | null;
        activityRunId: string | null;
        learningActivityVersionId: string;
        sourceKind: 'direct' | 'course';
        classroomAssignmentId: string;
        courseRunId: string | null;
        courseLessonId: string | null;
        courseBlockId: string | null;
      };
      task: {
        id: string;
        versionNumber: number;
        contentDigest: string;
        title: string;
        brief: string | null;
        goal: string | null;
        blocks?: SafeTaskBlock[] | null | undefined;
        sampleImage: string | null;
        dueAt: string | null;
        status: 'open' | 'closed';
      };
      workflow: {
        canonicalState: CanonicalLearningSurfaceState;
        attemptId: string | null;
        attemptNumber: number | null;
        submissionId: string | null;
        submittedProjectVersionId: string | null;
        submittedAt: string | null;
        snapshotRevision: number | null;
        updatedAt: string | null;
      };
      allowedActions: {
        edit: boolean;
        submit: boolean;
        resumeAfterChangesRequested: boolean;
        moveToLearningArchive: boolean;
        restoreFromLearningArchive: boolean;
        createPersonalCopy: boolean;
        changeGenericProjectStatus: boolean;
        publishOriginal: boolean;
      };
      presentation: {
        learnerCollectionState: 'working' | 'review' | 'completed' | 'learning_archive';
        classroomTitle: string;
        courseTitle: string | null;
        lessonTitle: string | null;
      };
    };

export type QuizQuestionType =
  | 'single_choice'
  | 'multiple_choice'
  | 'boolean'
  | 'numeric'
  | 'short_text'
  | 'matching'
  | 'ordering'
  | 'long_text_manual';

export type QuizAnswer = { value: string | number | boolean | null } | { values: string[] };
export interface QuizResponseSchema {
  options?: Array<{ id: string; label: string }>;
  left?: Array<{ id: string; label: string }>;
  right?: Array<{ id: string; label: string }>;
  input?: string;
  [key: string]: unknown;
}
export interface QuizAttemptQuestion {
  id: string;
  type: QuizQuestionType;
  promptBlocks: Array<{ type?: string; text?: string }>;
  options?: Array<{ id: string; label: string }>;
  responseSchema?: QuizResponseSchema;
  maxPoints: number;
}
export interface LearningQuizAttempt {
  attemptId: string;
  version: number;
  answers: Record<string, QuizAnswer>;
  questions: QuizAttemptQuestion[];
  questionOrder: string[];
  state: string;
  expiresAt: string | null;
  serverNow: string;
  lastSavedAt: string | null;
  result?: { points: number | null; maxPoints: number; outcome: string; provisional: boolean };
  /** Present only when the server releases per-question feedback. Never includes keys. */
  feedback?: Array<{
    questionVersionId: string;
    points: number | null;
    correct: boolean | null;
    maxPoints: number;
    manualPending: boolean;
  }>;
}
export interface AuthoredQuestionPayload {
  questionType: QuizQuestionType;
  promptBlocks: Array<{ type: 'text'; text: string }>;
  responseSchema: QuizResponseSchema;
  answerKey: Record<string, unknown>;
  maxPoints: number | null;
  subject: null;
  ageBand: null;
  tags: string[];
}
export interface AuthoredQuizPayload {
  title: string;
  instructions: string | null;
  questions: Array<{
    questionId?: string;
    questionDraftRevision?: number;
    questionVersionId?: string;
    maxPoints: number | null;
    required: true;
  }>;
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
}
export interface QuizContentRoot<T> {
  id: string;
  kind?: string;
  draftRevision: number;
  latestVersionId: string | null;
  draft: T;
  versions: Array<{ id?: string; versionId?: string }>;
}
export interface QuizContentReceipt {
  code: string;
  id: string;
  draftRevision: number;
  latestVersionId?: string | null;
  versionId?: string;
}

export interface QuestionBankItem {
  id: string;
  versionId: string;
  type: QuizQuestionType;
  promptBlocks: Array<{ type?: string; text?: string }>;
  responseSchema: QuizResponseSchema;
  maxPoints: number;
  scope: 'personal' | 'school';
  subject: string | null;
  ageBand: string | null;
  tags: string[];
  publishedAt: string;
}

export interface QuizVersion {
  id: string;
  title: string;
  instructions: string | null;
  questionCount: number;
  totalPoints: number;
  attemptLimit: number;
  timeLimitMinutes: number | null;
  passThreshold: number;
  feedbackReleasePolicy: 'immediate' | 'score_only' | 'after_close';
  publishedAt: string;
}

export interface LearnerQuiz {
  assignmentId: string;
  classroomTitle: string;
  quizVersionId: string;
  title: string;
  instructions: string | null;
  dueAt: string | null;
  status: 'open' | 'closed';
  attemptLimit: number;
  attemptsUsed: number;
  timeLimitMinutes: number | null;
  totalPoints: number;
  passThreshold: number;
  latestResult: { state: string; points: number | null; percentage: number | null } | null;
  canonicalState: CanonicalLearningSurfaceState | null;
  questions: Array<{
    versionId: string;
    type: QuizQuestionType;
    promptBlocks: Array<{ type?: string; text?: string }>;
    responseSchema: QuizResponseSchema;
    maxPoints: number;
    position: number;
  }>;
}

export interface ClassroomTeacher {
  accountId: string;
  displayName: string;
  avatarDataUrl: string | null;
  role: 'owner' | 'co_teacher';
  joinedAt: string;
}

export interface ClassroomTeacherInvitation {
  id: string;
  status: 'pending' | 'accepted' | 'expired';
  expiresAt: string;
  createdAt: string;
  invitePath?: string;
}

export interface ClassroomTeacherInvitationPreview {
  classroomId: string;
  classroomTitle: string;
  ownerDisplayName: string;
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
  expiresAt: string;
}

export interface ClassroomStudentSeat {
  /** Выдано классу заданий, сдано этим человеком, из них ждёт ответа. */
  assignedCount?: number;
  submittedCount?: number;
  awaitingReview?: number;
  id: string;
  displayLabel: string;
  /** Current case-sensitive Student Code; automatic creation uses six safe mixed-case characters. */
  studentCode: string | null;
  /** Server projection of the Seat admission method; a linked Account keeps its real code. */
  loginMethod: 'account' | 'student_code';
  /** @deprecated compatibility alias; use studentCode in new UI. */
  loginHandle: string | null;
  safeMode: boolean;
  status: 'issued' | 'active' | 'suspended';
  /** Chosen picture, or null while nobody has chosen and one is drawn by seat. */
  avatarKey: string | null;
  lastActiveAt: string | null;
  createdAt: string;
}

export interface ClassroomSeatBatchStudentInput {
  displayLabel: string;
  safeMode: boolean;
}

export type ClassroomSeatBatchPreviewStatus = 'valid' | 'duplicate' | 'conflict' | 'invalid';
export type ClassroomSeatBatchCommitStatus = 'created' | 'duplicate' | 'conflict' | 'invalid';

export interface ClassroomSeatBatchPreviewRow {
  index: number;
  displayLabel: string | null;
  studentCode: string | null;
  loginHandle: string | null;
  safeMode: boolean | null;
  status: ClassroomSeatBatchPreviewStatus;
  reasonCode: string;
}

export interface ClassroomSeatBatchCommitRow {
  index: number;
  displayLabel: string | null;
  studentCode: string | null;
  loginHandle: string | null;
  safeMode: boolean | null;
  status: ClassroomSeatBatchCommitStatus;
  reasonCode: string;
  seatId: string | null;
  credentialVersion: number | null;
  credential: string | null;
}

export interface ClassroomSeatBatchCommitResult {
  requestId: string;
  reused: boolean;
  created: number;
  credentialsAvailable: boolean;
  results: ClassroomSeatBatchCommitRow[];
}

export interface ClassroomStudentSession {
  authenticated: true;
  student: { seatId: string; displayName: string; safeMode: boolean; avatarKey: string | null };
  classroom: { id: string; title: string; teacherDisplayName: string };
  expiresAt: string;
}

/**
 * One line in a class record. Repeated work on the same project inside a window
 * arrives as a single entry with a count, so `count` is how many times it
 * happened and `firstAt`..`at` is the stretch it happened over.
 */
export interface ClassroomActivityEntry {
  id: string;
  action: string;
  seatId: string | null;
  seatLabel: string | null;
  /** True when a teacher did this to a learner's work rather than the learner. */
  byTeacher: boolean;
  projectId: string | null;
  projectTitle: string | null;
  count: number;
  firstAt: string;
  at: string;
}

export interface ProjectFeedback {
  badge: string | null;
  comment: string | null;
  updatedAt: string;
  author: string;
}

export interface ProjectCardUsage {
  openCount: number | null;
  activeSeconds: number | null;
}

export interface ClassroomStudentWork {
  usage?: ProjectCardUsage;
  /** Когда работа сдана и ждёт ли она ещё ответа преподавателя. */
  submittedAt?: string | null;
  awaitingReview?: boolean;
  canonicalState: CanonicalLearningSurfaceState | null;
  id: string;
  moduleKey: string;
  title: string;
  status: ProjectStatus;
  createdAt: string;
  updatedAt: string;
  snapshotRevision: number | null;
  preview: ProjectPreview | null;
  lastEditedByTeacher: boolean;
  /** Что было задано: без условия работу не проверить. */
  assignment: {
    title: string;
    goal: string | null;
    brief: string | null;
    sampleImage: string | null;
  } | null;
}

export interface ClassroomStudentDetail {
  student: ClassroomStudentSeat;
  /** Сколько работ ученик сдал за всё время. */
  submittedCount: number;
  /** Из них ждут ответа преподавателя. */
  awaitingReview: number;
  projects: ClassroomStudentWork[];
  activity: ClassroomActivityEntry[];
}

export type ProjectScope = 'personal' | 'classroom';
export type ProjectStatus = 'active' | 'archived' | 'trashed';

/** The card picture the server drew when the project was last saved. */
export interface ProjectPreview {
  digest: string;
  descriptor: ModulePreviewDescriptor;
}

/**
 * Where a card fetches the editor's picture. The revision is part of the URL,
 * so the image behind any one address never changes and the browser may keep
 * it; new work produces a new address.
 */
export function projectSnapshotUrl(project: Project): string | null {
  if (project.snapshotRevision === null) return null;
  return `/api/projects/${encodeURIComponent(project.id)}/snapshot?rev=${project.snapshotRevision}`;
}

export interface Project {
  id: string;
  scope: ProjectScope;
  classroomId: string | null;
  moduleKey: string;
  title: string;
  status: ProjectStatus;
  /** A personal teaching copy with platform distribution disabled. */
  privateClassroomCopy?: true;
  /** A public version of this personal project is currently readable. */
  isPublished?: true;
  /** Present on personal list rows; derived from protected Learning provenance. */
  isLearningWork?: boolean;
  learningWork?: {
    workflowState:
      | 'not_applicable'
      | 'not_started'
      | 'in_progress'
      | 'submitted'
      | 'waiting_review'
      | 'changes_requested'
      | 'completed'
      | 'invalidated'
      | 'unavailable';
    collectionState: 'working' | 'review' | 'completed' | 'learning_archive' | 'unavailable';
    classroomTitle: string | null;
    courseTitle: string | null;
    lessonTitle: string | null;
    taskTitle: string | null;
    allowedActions: {
      open: boolean;
      continue: boolean;
      submit: boolean;
      changeGenericProjectStatus: boolean;
      duplicate: boolean;
      editProperties: boolean;
      moveToLearningArchive: boolean;
      restoreFromLearningArchive: boolean;
      createPersonalCopy: boolean;
      publishOriginal: boolean;
    };
  };
  createdAt: string;
  updatedAt: string;
  preview: ProjectPreview | null;
  /** Null until an editor has captured a picture of this project. */
  snapshotRevision: number | null;
  /** Что это за работа, своими словами автора. */
  description?: string | null;
  /** До десяти коротких слов, по которым работу находят. */
  tags?: readonly string[];
  /** Под какой лицензией её можно брать: reserved | public-domain | cc-* */
  license?: string;
  /** Set when the project was taken from the gallery; never cleared. */
  copiedFrom: {
    projectId: string;
    author: string;
    title: string;
    at: string;
  } | null;
}

export interface ModuleSummary {
  moduleKey: string;
  moduleVersion: string;
  displayName: string;
  shortDescription: string;
  defaultProjectTitlePrefix: string;
  projectType: string;
  schemaVersion: number;
  editorRoute: string;
  viewerRoute: string;
  safeModeSupported: boolean;
  availability: 'active' | 'coming_soon' | 'disabled';
  previewKind: 'schematic' | 'board' | 'stage' | 'scene' | 'drawing' | 'summary';
  iconKey: string;
  categories: string[];
  creatable: boolean;
  learningCapabilities?: {
    assignable: boolean;
    editableEvidence: boolean;
    submitProjectVersion: boolean;
    preview: 'snapshot' | 'interactive' | 'summary' | 'none';
  };
}

export interface ProjectDraft<TDocument = unknown> {
  projectId: string;
  document: TDocument;
  revision: number;
  updatedAt: string;
}

export interface ProjectVersion {
  id: string;
  versionNo: number;
  label: string | null;
  createdAt: string;
}

export type ComponentKind =
  | 'source'
  | 'resistor'
  | 'led'
  | 'rgb-led'
  | 'seven-segment'
  | 'button'
  | 'switch'
  | 'potentiometer'
  | 'photoresistor'
  | 'piezo'
  | 'diode'
  | 'transistor'
  | 'lamp'
  | 'breadboard'
  | 'visual'
  | 'wire';
export type Terminal = string;
export type Rotation = 0 | 45 | 90 | 135 | 180 | 225 | 270 | 315;
export type ProductionStateValue = string | number | boolean | readonly string[];

export interface BreadboardHoleBinding {
  breadboardComponentId: string;
  holeId: string;
}

export interface SchematicComponent {
  id: string;
  kind: ComponentKind;
  componentTypeId?: string;
  variantId?: string;
  electricalModelId?: string;
  electricalModelVersion?: number;
  modelProfileId?: string;
  modelProfileVersion?: number;
  position: { x: number; y: number };
  value: number;
  rotation?: Rotation;
  name?: string;
  state?: boolean;
  wiperPosition?: number;
  stateProperties?: Record<string, ProductionStateValue>;
  pinIds?: string[];
  holeBindings?: Record<string, BreadboardHoleBinding>;
  internalConnections?: [string, string][];
}

export interface SchematicConnection {
  id: string;
  from: { componentId: string; terminal: Terminal };
  to: { componentId: string; terminal: Terminal };
  color?: string;
  vertices?: { x: number; y: number }[];
}

export interface SchematicAnnotation {
  id: string;
  text: string;
  position: { x: number; y: number };
  size: { width: number; height: number };
  fontSize: number;
}

export interface SchematicDocument {
  schemaVersion: 4 | 5;
  components: SchematicComponent[];
  connections: SchematicConnection[];
  viewport: { x: number; y: number; zoom: number };
  simulation: { running: boolean; maxIterations: number };
  annotations?: SchematicAnnotation[];
}

export interface Diagnostic {
  code: string;
  severity: 'info' | 'warning' | 'error';
  message: string;
  componentIds?: string[];
  wireIds?: string[];
  netIds?: string[];
  suggestedAction?: string;
  anchors?: { kind: 'component' | 'wire' | 'net'; id: string }[];
}

export interface ComponentResult {
  readonly sensorMoisturePercent?: number;
  readonly sensorResistanceOhm?: number;
  readonly sensorTemperatureCelsius?: number;
  readonly sensorPowerState?: 'powered' | 'unpowered' | 'undervoltage' | 'overvoltage' | 'reversed';
  readonly sensorOutputRegion?:
    'regulated' | 'current-limit' | 'high-impedance' | 'divider' | 'digital-high' | 'digital-low';
  readonly sensorMotionDetected?: boolean;
  readonly sensorOutputVoltageVolt?: number;
  readonly sensorSupplyVoltageVolt?: number;
  readonly sensorOutputCurrentAmp?: number;
  componentId: string;
  voltageDrop: number;
  current: number;
  terminalVoltages: Partial<Record<Terminal, number>>;
  terminalCurrents?: Partial<Record<Terminal, number>>;
  voltageConstraintResidual?: number;
  power?: number;
  brightness?: number;
  branchCurrents?: Record<string, number>;
  branchBrightness?: Record<string, number>;
  continuousCurrentLimitAmp?: number;
  destructiveCurrentLimitAmp?: number;
  reverseVoltageLimitVolt?: number;
  junctionState?: 'conducting' | 'forward_blocking' | 'reverse_blocking' | 'reverse_breakdown';
  lit?: boolean;
  energized?: boolean;
  currentUtilizationPercent?: number;
  powerUtilizationPercent?: number;
  stressState?: 'normal' | 'warning' | 'overcurrent' | 'overvoltage' | 'burned';
  deviceHealth?:
    | 'normal'
    | 'warning'
    | 'overheated'
    | 'failed_open'
    | 'failed_short'
    | 'stalled'
    | 'overvoltage'
    | 'reverse_damaged';
  damageState?: 'none' | 'destructive_preview' | 'failed';
  presentationState?: 'normal' | 'warning' | 'destructive' | 'failed' | 'stalled';
  internalResistanceOhm?: number;
  internalPower?: number;
  voltageSag?: number;
  sourceOperatingMode?: 'delivering' | 'idle' | 'absorbing';
  regulatedOutputEnabled?: boolean;
  regulationMode?: 'off' | 'cv' | 'cc';
  voltageSetpointVolt?: number;
  currentLimitAmp?: number;
  measurementMode?: 'dc-voltage' | 'dc-current' | 'resistance';
  measuredValue?: number;
  measurementUnit?: 'V' | 'A' | 'Ω';
  meterInputResistanceOhm?: number;
  meterShuntResistanceOhm?: number;
  meterBurdenVoltageVolt?: number;
  meterFuseRatingAmp?: number;
  meterFuseState?: 'intact' | 'blown';
  meterOverload?: boolean;
  meterTestVoltageVolt?: number;
  meterTestCurrentAmp?: number;
  meterResistanceRangeOhm?: number;
  meterOpenCircuit?: boolean;
  meterExternalPowerPresent?: boolean;
  signalWaveform?: 'sine' | 'square' | 'triangle';
  signalFrequencyHz?: number;
  signalAmplitudeVpp?: number;
  signalOffsetVolt?: number;
  signalOutputEnabled?: boolean;
  signalInstantaneousVolt?: number;
  oscilloscopeInputResistanceOhm?: number;
  oscilloscopeInputVoltageVolt?: number;
  oscilloscopeVoltsPerDivision?: number;
  oscilloscopeTimePerDivisionMs?: number;
  oscilloscopeTriggerLevelVolt?: number;
  oscilloscopeFrequencyHz?: number;
  oscilloscopeAmplitudeVpp?: number;
  oscilloscopeTrace?: { timeMs: number; voltageVolt: number }[];
  operatingRegion?: 'cutoff' | 'active' | 'saturation' | 'ohmic';
  baseCurrent?: number;
  collectorCurrent?: number;
  emitterCurrent?: number;
  currentGain?: number;
  effectiveCurrentGain?: number;
  earlyVoltage?: number;
  maxCollectorCurrent?: number;
  maxPower?: number;
  frequencyHz?: number;
  soundLevel?: number;
  piezoMode?: 'passive' | 'active';
  piezoDriveState?: 'silent' | 'below_voltage' | 'sounding' | 'reverse_polarity' | 'overvoltage';
  speedPercent?: number;
  direction?: 'clockwise' | 'counterclockwise' | 'stopped';
  motorRpm?: number;
  outputRpm?: number;
  vibrationFrequencyHz?: number;
  /** Last decoded pulse target and actual shaft position, in degrees. */
  readonly servoAngleDegrees?: number;
  readonly servoShaftAngleDegrees?: number;
  vibrationAccelerationG?: number;
  vibrationLevelPercent?: number;
  motorAngularPhaseRadian?: number;
  motorOperatingMode?:
    'stopped' | 'starting' | 'running' | 'coasting' | 'reversing' | 'stalled' | 'failed';
  electromagneticTorqueNewtonMeter?: number;
  outputTorqueNewtonMeter?: number;
  outputLoadTorqueNewtonMeter?: number;
  transmissionEfficiency?: number;
  copperLossWatt?: number;
  motorMechanicalPowerWatt?: number;
  outputMechanicalPowerWatt?: number;
  operatingVoltageMinVolt?: number;
  operatingVoltageMaxVolt?: number;
  startingVoltageMinVolt?: number;
  motorVoltageState?: 'below_range' | 'normal' | 'overvoltage';
  windingFailureMode?: 'none' | 'winding_open';
  capacitanceFarad?: number;
  chargeCoulomb?: number;
  storedEnergyJoule?: number;
  voltageRatingVolt?: number;
  temperatureCelsius?: number;
  thermalLoadPercent?: number;
  accumulatedDamagePercent?: number;
  effectiveResistanceOhm?: number;
  illuminanceLux?: number;
  ratedVoltageVolt?: number;
  ratedCurrentAmp?: number;
  ratedPowerWatt?: number;
  voltageUtilizationPercent?: number;
  filamentState?: 'cold' | 'warming' | 'lit' | 'overheated' | 'burned';
}

export interface SolveResult {
  solved: boolean;
  status: 'solved' | 'invalid' | 'unsupported' | 'nonconvergent';
  current: number;
  components: ComponentResult[];
  nodes: { id: string; voltage: number; terminals: string[] }[];
  diagnostics: Diagnostic[];
  iterations: number;
  numericalResidual: number;
  numericalTolerance: number;
  transientState?: {
    version: 2;
    simulationTimeMs: number;
    capacitors: {
      componentId: string;
      capacitanceFarad: number;
      initialVoltageVolt: number;
      voltageRatingVolt: number;
      voltageVolt: number;
    }[];
    thermal: {
      componentId: string;
      profileKey: string;
      temperatureCelsius: number;
      loadRatio: number;
      accumulatedDamage: number;
      failureMode: 'none' | 'open';
    }[];
    bjtRegions?: {
      componentId: string;
      region: 'cutoff' | 'active' | 'saturation';
    }[];
    motors?: {
      modelVersion: 1;
      componentId: string;
      profileId: string;
      profileVersion: number;
      simulationTimeSeconds: number;
      currentAmp: number;
      motorAngularVelocityRadPerSecond: number;
      motorAngularPhaseRadian: number;
      temperatureCelsius: number;
      accumulatedDamage: number;
      failureMode: 'none' | 'winding_open';
    }[];
    multimeterFuses?: {
      componentId: string;
      profileKey: 'asa-two-terminal-dmm-current-400ma-v1';
      accumulatedI2tAmpSquaredSecond: number;
      fuseState: 'intact' | 'blown';
    }[];
  };
  controllerState?: ArduinoControllerState;
  transientAnalysis?: {
    acceptedSteps: number;
    rejectedSteps: number;
    minStepMs: number;
    maxStepMs: number;
  };
  quality?: {
    finite: boolean;
    passed: boolean;
    maxKclResidualAmp: number;
    maxSourceVoltageResidualVolt: number;
    powerBalanceResidualWatt: number;
    powerBalanceToleranceWatt: number;
    kclToleranceAmp: number;
    sourceVoltageToleranceVolt: number;
  };
  topologySignature?: string;
  simulationInputDigest?: string;
  solverRevision?: 'asa-electronics-solver-v21';
  modelSetDigest?: string;
  analysis?: {
    electricalMode: 'dc' | 'transient';
    controllerRuntime: 'none' | 'arduino';
  };
}

export interface ProjectListOptions {
  cursor?: string;
  search?: string;
  sort?: 'recent' | 'oldest' | 'title';
  scope?: ProjectScope;
  kind?: 'all' | 'personal' | 'learning';
  collection?: 'active' | 'completed' | 'learning_archive';
  classroomId?: string;
  status?: ProjectStatus;
  module?: string;
  limit?: number;
  /** Only the Games entry needs saved game documents in its list. */
  includeGames?: boolean;
}

export interface CreateProjectOptions {
  scope: ProjectScope;
  classroomId?: string | null;
  title?: string;
  module: string;
  automaticTitle?: boolean;
  cadKind?: 'part' | 'drawing' | 'assembly';
  cadEditor?: import('./creator-portal/cad-launch').CadEditor;
  idempotencyKey: string;
}

export interface ProjectTitleSuggestionOptions {
  scope: ProjectScope;
  classroomId?: string | null;
  module: string;
}

export interface CheckersClassroomStudent<TProgress = unknown, TEvidence = unknown> {
  id: string;
  displayName: string;
  email: string;
  lastActivityAt: string | null;
  progress: TProgress[];
  evidence: TEvidence[];
  completedPuzzleIds: string[];
  lastMove: { ply: number; path: string[]; capturedIds: string[] } | null;
  revision: number;
  updatedAt: string | null;
}

export interface CheckersSafetySignal {
  id: string;
  gameId: string;
  reactionEventId: string;
  reactionId: string;
  reporterName: string;
  senderName: string;
  status: string;
  createdAt: string;
}

export interface CheckersClassGame<TDocument = unknown> {
  id: string;
  mode: 'friendly' | 'team' | 'teacher-event';
  status: 'pending' | 'active' | 'declined' | 'finished';
  version: number;
  side: 'light' | 'dark' | null;
  lightPlayer: { id: string; displayName: string };
  darkPlayer: { id: string; displayName: string };
  document: TDocument;
  createdAt: string;
  updatedAt: string;
  reactions: Array<{
    id: string;
    senderName: string;
    reactionId: string;
    sentAt: string;
  }>;
}

export interface CheckersClassPlay<TDocument = unknown> {
  role: 'owner' | 'student';
  muted: boolean;
  classmates: Array<{ id: string; displayName: string }>;
  games: CheckersClassGame<TDocument>[];
}

export type CheckersTeacherFeedbackId =
  'great-progress' | 'retry-capture' | 'review-turning-point' | 'ready-next';

export interface CheckersTeacherFeedback {
  id: string;
  feedbackId: CheckersTeacherFeedbackId;
  createdAt: string;
}

export type NotificationCategory = 'NC01' | 'NC02' | 'NC03' | 'NC04' | 'NC05' | 'NC06' | 'NC08';
export interface LearningNotificationPreferences {
  revision: number;
  masterEnabled: boolean;
  categories: Record<NotificationCategory, boolean>;
  classOverrides: Record<
    string,
    {
      mode: 'off' | 'custom';
      categories?: Partial<Record<NotificationCategory, 'inherit' | 'on' | 'off'>>;
    }
  >;
  classes: { id: string; title: string }[];
}
export interface LearningNotification {
  id: string;
  kind: string;
  category: NotificationCategory;
  classroomId: string;
  classroomTitle: string;
  title: string;
  assignmentId: string | null;
  attemptId: string | null;
  seatId: string | null;
  courseRunId: string | null;
  joinRequestId: string | null;
  recipientKind: 'teacher' | 'learner' | 'requester';
  createdAt: string;
  readAt: string | null;
}
async function sessionMutation<T>(path: string, init: RequestInit, onSuccess?: () => void) {
  const hold = init.signal?.aborted ? null : pausePersonalReads();
  try {
    const result = await call<T>(path, init);
    if (hold && !hold.current())
      return {
        ok: false as const,
        status: 0,
        error: { code: 'request_cancelled', message: 'Запрос отменён.' },
      };
    if (result.ok && !init.signal?.aborted) onSuccess?.();
    return result;
  } finally {
    hold?.resume();
  }
}

export const api = {
  authoredQuestionVersion: (id: string) =>
    call<{
      id: string;
      questionId: string;
      type: QuizQuestionType;
      promptBlocks: AuthoredQuestionPayload['promptBlocks'];
      responseSchema: QuizResponseSchema;
      maxPoints: number;
      answerKey: Record<string, unknown>;
    }>(`/api/learning/questions/versions/${encodeURIComponent(id)}`),
  authoredQuizVersion: (id: string, versionId: string) =>
    call<{
      questions: Array<
        QuizAttemptQuestion & { questionVersionId?: string; editableQuestion?: boolean }
      >;
    }>(`/api/learning/quizzes/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}`),
  questionDraft: (id: string) =>
    call<QuizContentRoot<AuthoredQuestionPayload>>(
      `/api/learning/questions/${encodeURIComponent(id)}`,
    ),
  createQuestionDraft: (payload: AuthoredQuestionPayload, requestId: string) =>
    call<QuizContentReceipt>('/api/learning/questions', {
      method: 'POST',
      body: JSON.stringify({ requestId, payload }),
    }),
  saveQuestionDraft: (
    id: string,
    expectedRevision: number,
    expectedHeadId: string | null,
    payload: AuthoredQuestionPayload,
    requestId: string,
  ) =>
    call<QuizContentReceipt>(`/api/learning/questions/${encodeURIComponent(id)}/draft`, {
      method: 'PUT',
      body: JSON.stringify({ requestId, expectedRevision, expectedHeadId, payload }),
    }),
  quizDraft: (id: string) =>
    call<QuizContentRoot<AuthoredQuizPayload>>(`/api/learning/quizzes/${encodeURIComponent(id)}`),
  createQuizDraft: (payload: AuthoredQuizPayload, requestId: string) =>
    call<QuizContentReceipt>('/api/learning/quizzes', {
      method: 'POST',
      body: JSON.stringify({ requestId, payload }),
    }),
  saveQuizDraft: (
    id: string,
    expectedRevision: number,
    expectedHeadId: string | null,
    payload: AuthoredQuizPayload,
    requestId: string,
  ) =>
    call<QuizContentReceipt>(`/api/learning/quizzes/${encodeURIComponent(id)}/draft`, {
      method: 'PUT',
      body: JSON.stringify({ requestId, expectedRevision, expectedHeadId, payload }),
    }),
  readQuizLearning: (runId: string) =>
    call<{
      participationId: string;
      attempt: LearningQuizAttempt | null;
      title: string | null;
      canStart: boolean;
      instructions: string | null;
    }>(`/api/learning/quiz/runs/${encodeURIComponent(runId)}`),
  startQuizLearning: (participationId: string, requestId: string) =>
    call<{ attempt: LearningQuizAttempt; reused: boolean }>(
      `/api/learning/activity-participations/${encodeURIComponent(participationId)}/attempts`,
      { method: 'POST', body: JSON.stringify({ requestId }) },
    ),
  readQuizAttempt: (id: string) =>
    call<{ attempt: LearningQuizAttempt }>(`/api/learning/attempts/${encodeURIComponent(id)}`),
  saveQuizAnswers: (id: string, expectedVersion: number, answers: Record<string, QuizAnswer>) =>
    call<{ version: number; savedAt: string; expiresAt: string | null }>(
      `/api/learning/attempts/${encodeURIComponent(id)}/quiz-answers`,
      { method: 'PATCH', body: JSON.stringify({ expectedVersion, answers }) },
    ),
  submitQuizAttempt: (id: string, expectedVersion: number, requestId: string) =>
    call<{ attempt: LearningQuizAttempt }>(
      `/api/learning/attempts/${encodeURIComponent(id)}/submit`,
      { method: 'POST', body: JSON.stringify({ requestId, expectedVersion }) },
    ),
  legacyLearningReview: (classroomId: string, assignmentId: string, seatId: string) =>
    call<{
      attemptId: string;
      state: string;
      maxPoints: number;
      submission: unknown;
      feedback: string | null;
    }>(
      `/api/classrooms/${classroomId}/assignments/${assignmentId}/learners/${seatId}/legacy-review`,
    ),
  learningNotifications: () =>
    call<{ snapshot: string; unread: number; items: LearningNotification[] }>(
      '/api/learning/notifications',
    ),
  readLearningNotifications: (ids: string[] | null, asOf: string) =>
    call<{ count: number }>('/api/learning/notifications/read', {
      method: 'POST',
      body: JSON.stringify({ ids, asOf }),
    }),
  learningNotificationPreferences: () =>
    call<LearningNotificationPreferences>('/api/learning/notifications/preferences'),
  saveLearningNotificationPreferences: (
    input: Omit<LearningNotificationPreferences, 'classes'> & { requestId: string },
  ) =>
    call<LearningNotificationPreferences>('/api/learning/notifications/preferences', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  classLearningReminders: (id: string) =>
    call<{ revision: number; due: boolean; overdue: boolean }>(
      `/api/learning/notifications/classes/${id}/reminders`,
    ),
  saveClassLearningReminders: (
    id: string,
    input: { revision: number; due: boolean; overdue: boolean },
  ) =>
    call<{ revision: number; due: boolean; overdue: boolean }>(
      `/api/learning/notifications/classes/${id}/reminders`,
      { method: 'POST', body: JSON.stringify(input) },
    ),
  me: async (signal?: AbortSignal) => {
    const observation = beginTelemetryIdentityObservation();
    const result = await call<SessionPayload | { authenticated: false; noStudentSession?: true }>(
      '/api/auth/me',
      {
        headers: { 'x-asa-entry': '1' },
        ...(signal ? { signal } : {}),
      },
    );
    if (result.ok) observeTelemetryIdentity(observation, result.data);
    return result;
  },
  authProviders: (signal?: AbortSignal) =>
    call<{ providers: AuthProviderAvailability[] }>('/api/auth/providers', {
      ...(signal ? { signal } : {}),
    }),
  accountVerification: (signal?: AbortSignal) =>
    call<AccountVerificationState>('/api/auth/verification', { ...(signal ? { signal } : {}) }),
  socialStatus: (provider: SocialAuthProvider, signal?: AbortSignal) =>
    call<MaxAccountStatus>(`/api/auth/${provider}/status`, {
      ...(signal ? { signal } : {}),
    }),
  unlinkSocial: (provider: SocialAuthProvider, signal?: AbortSignal) =>
    call<{ unlinked: boolean }>(`/api/auth/${provider}/unlink`, {
      method: 'POST',
      ...(signal ? { signal } : {}),
    }),
  startSocialPairing: (
    provider: SocialAuthProvider,
    purpose: 'login' | 'register' | 'link',
    signal?: AbortSignal,
  ) =>
    call<SocialPairing>(`/api/auth/${provider}/pairing/start`, {
      method: 'POST',
      body: JSON.stringify({ purpose }),
      ...(signal ? { signal } : {}),
    }),
  completeSocialPairing: (
    provider: SocialAuthProvider,
    pairingToken: string,
    signal?: AbortSignal,
  ) =>
    call<SocialPairingResult>(`/api/auth/${provider}/pairing/complete`, {
      method: 'POST',
      body: JSON.stringify({ pairingToken }),
      ...(signal ? { signal } : {}),
    }),
  registerSocialPairing: (
    provider: SocialAuthProvider,
    input: SocialRegistrationInput,
    signal?: AbortSignal,
  ) =>
    call<SessionPayload>(`/api/auth/${provider}/pairing/register`, {
      method: 'POST',
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
    }),
  localPreviewConfig: () => call<LocalPreviewAuthConfig>('/api/auth/local-preview/config'),
  localPreviewSession: (signal?: AbortSignal) =>
    call<SessionPayload>('/api/auth/local-preview/session', {
      method: 'POST',
      ...(signal ? { signal } : {}),
    }),
  maxConfig: () => call<MaxAuthConfig>('/api/auth/max/config'),
  maxStatus: () => call<MaxAccountStatus>('/api/auth/max/status'),
  dismissMaxPrompt: () =>
    call<{ dismissedUntil: string | null }>('/api/auth/max/prompt/dismiss', { method: 'POST' }),
  unlinkMax: () => call<{ unlinked: boolean }>('/api/auth/max/unlink', { method: 'POST' }),
  maxSession: (initData: string, signal?: AbortSignal) =>
    call<SessionPayload>('/api/auth/max/session', {
      method: 'POST',
      ...(signal ? { signal } : {}),
      body: JSON.stringify({ initData }),
    }),
  startMaxPairing: (purpose: 'login' | 'link' = 'login') =>
    call<{ pairingToken: string; launchUrl: string }>('/api/auth/max/pairing/start', {
      method: 'POST',
      body: JSON.stringify({ purpose }),
    }),
  completeMaxPairing: (pairingToken: string) =>
    call<{ status: 'pending' } | { status: 'authenticated'; session: SessionPayload }>(
      '/api/auth/max/pairing/complete',
      {
        method: 'POST',
        body: JSON.stringify({ pairingToken }),
      },
    ),
  maxRegister: (
    input: {
      initData: string;
      email: string;
      username: string;
      displayName: string;
      birthDate: string;
      country: string;
      password: string;
    },
    signal?: AbortSignal,
  ) =>
    call<SessionPayload>('/api/auth/max/register', {
      method: 'POST',
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
    }),
  maxLink: (initData: string) =>
    call<{ linked: true }>('/api/auth/max/link', {
      method: 'POST',
      body: JSON.stringify({ initData }),
    }),
  botChallenge: (action: BotAction) =>
    call<{ required: boolean; challenge: BotChallenge }>(
      `/api/auth/bot-challenge?action=${encodeURIComponent(action)}`,
    ),
  login: (identifier: string, password: string, botProof: BotProof, signal?: AbortSignal) =>
    call<SessionPayload>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier, password, botProof }),
      ...(signal ? { signal } : {}),
    }),
  loginWithWorkspace: (workspace: string, email: string, password: string, botProof: BotProof) =>
    call<SessionPayload>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ workspace, email, password, botProof }),
    }),
  register: (
    input: {
      email: string;
      password: string;
      username: string;
      displayName: string;
      birthDate: string;
      country: string;
      botProof: BotProof;
    },
    signal?: AbortSignal,
  ) =>
    call<SessionPayload>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
    }),
  usernameAvailable: (username: string) =>
    call<{ available: boolean }>(
      `/api/auth/username-available?username=${encodeURIComponent(username)}`,
    ),
  logout: (signal?: AbortSignal) =>
    sessionMutation<{ ok: true }>(
      '/api/auth/logout',
      { method: 'POST', ...(signal ? { signal } : {}) },
      notifySessionLoggedOut,
    ),
  accountProfile: () => call<AccountProfile>('/api/account/profile'),
  accountPasswordStatus: () => call<AccountPasswordStatus>('/api/account/password'),
  changeAccountPassword: (currentPassword: string, newPassword: string) =>
    call<{ changed: true }>('/api/account/password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),
  accountAvatar: (signal?: AbortSignal) =>
    call<AccountAvatar>('/api/account/avatar', signal ? { signal } : {}),
  updateAccountAvatar: (avatarDataUrl: string | null) =>
    call<AccountAvatar>('/api/account/avatar', {
      method: 'PATCH',
      body: JSON.stringify({ avatarDataUrl }),
    }),
  updateAccountProfile: (username: string, displayName: string, bio: string) =>
    call<AccountProfile>('/api/account/profile', {
      method: 'PATCH',
      body: JSON.stringify({ username, displayName, bio }),
    }),
  setAccountRole: (role: 'creator' | 'educator') =>
    call<{ role: 'creator' | 'educator'; state: string | null; changed: boolean }>(
      '/api/account/role',
      {
        method: 'PUT',
        body: JSON.stringify({ role }),
      },
    ),
  createSchool: (title: string) =>
    call<{ school: SchoolWorkspace }>('/api/schools', {
      method: 'POST',
      body: JSON.stringify({ title }),
    }),
  listWorkspaces: () =>
    call<{ items: WorkspaceRef[]; activeWorkspaceId: string }>('/api/workspaces'),
  switchWorkspace: async (workspaceId: string) => {
    const mutation = beginTelemetryWorkspaceSwitch();
    let successful = false;
    try {
      const result = await call<{ activeWorkspace: { workspaceId: string; kind: string } }>(
        '/api/session/context',
        {
          method: 'POST',
          retryAfterRefresh: 'idempotent',
          body: JSON.stringify({ workspaceId }),
        },
      );
      successful = result.ok;
      return result;
    } finally {
      finishTelemetryWorkspaceSwitch(mutation, !successful);
    }
  },
  selfAttestEducator: (signal?: AbortSignal) =>
    sessionMutation<{ capability: 'educator'; state: string; created: boolean }>(
      '/api/capabilities/educator/self-attest',
      { method: 'POST', body: JSON.stringify({}), ...(signal ? { signal } : {}) },
    ),
  selfAttestContentAuthor: (signal?: AbortSignal) =>
    sessionMutation<{ capability: 'content_author'; state: string; created: boolean }>(
      '/api/capabilities/content-author/self-attest',
      { method: 'POST', body: JSON.stringify({}), ...(signal ? { signal } : {}) },
    ),
  learningAudience: (
    classroomId: string,
    target: { assignmentId?: string; courseRunId?: string },
  ) =>
    call<{ audience: LearningAudience | null }>(
      `/api/classrooms/${classroomId}/learning/audience?${new URLSearchParams(target)}`,
    ),
  changeLearningAudienceMember: (
    classroomId: string,
    audienceId: string,
    seatId: string,
    input: { include: boolean; expectedIncluded: boolean; reason: string; requestId: string },
  ) =>
    call<{ ok: true }>(
      `/api/classrooms/${classroomId}/learning/audiences/${audienceId}/members/${seatId}`,
      { method: 'POST', body: JSON.stringify(input) },
    ),
  authoredActivities: () =>
    call<{
      items: {
        id: string;
        title: string;
        kind: string;
        draftRevision: number;
        currentPublishedVersionId: string | null;
      }[];
    }>('/api/learning/activities'),
  authoredActivity: (id: string) =>
    call<{
      id: string;
      title: string;
      kind?: string;
      draftRevision: number;
      draftSampleImage: string | null;
      currentPublishedVersionId: string | null;
      draft: AuthoredActivityDraft;
      inheritedGoal: string | null;
    }>(`/api/learning/activities/${encodeURIComponent(id)}`),
  previewAuthoredActivityDraft: (id: string, draftRevision: number) =>
    call<AuthoredActivityLearnerPreview>(
      `/api/learning/activities/${encodeURIComponent(id)}/preview?source=draft&draftRevision=${encodeURIComponent(String(draftRevision))}`,
    ),
  previewAuthoredActivityVersion: (id: string, versionId: string) =>
    call<AuthoredActivityLearnerPreview>(
      `/api/learning/activities/${encodeURIComponent(id)}/preview?source=published&versionId=${encodeURIComponent(versionId)}`,
    ),
  saveAuthoredActivity: (id: string, expectedRevision: number, draft: AuthoredActivityDraft) =>
    call<{ id: string; draftRevision: number }>(
      `/api/learning/activities/${encodeURIComponent(id)}/draft`,
      {
        method: 'PUT',
        body: JSON.stringify({ ...draft, kind: undefined, expectedRevision }),
      },
    ),
  saveAuthoredActivityDraftSample: (id: string, expectedRevision: number, imageDataUrl: string) =>
    call<{ draftRevision: number; contentHash: string; url: string }>(
      `/api/learning/activities/${encodeURIComponent(id)}/draft-sample`,
      {
        method: 'PUT',
        body: JSON.stringify({ expectedRevision, imageDataUrl }),
      },
    ),
  saveAuthoredActivityTaskImage: (
    id: string,
    expectedRevision: number,
    imageDataUrl: string,
    slot = -1,
  ) =>
    call<{ draftRevision: number; contentHash: string; url: string }>(
      `/api/learning/activities/${encodeURIComponent(id)}/draft-task-image`,
      {
        method: 'PUT',
        headers: { 'X-Asa-Task-Block': String(slot) },
        body: JSON.stringify({ expectedRevision, imageDataUrl }),
      },
    ),
  saveAuthoredActivityTaskFile: (
    id: string,
    expectedRevision: number,
    fileName: string,
    fileDataUrl: string,
    slot = -1,
  ) =>
    call<{ draftRevision: number; contentHash: string; url: string }>(
      `/api/learning/activities/${encodeURIComponent(id)}/draft-task-file`,
      {
        method: 'PUT',
        headers: { 'X-Asa-Task-Block': String(slot) },
        body: JSON.stringify({ expectedRevision, fileName, fileDataUrl }),
      },
    ),
  uploadLargeAuthoredActivityTaskPdf: (
    id: string,
    expectedRevision: number,
    file: File,
    slot = -1,
  ) =>
    call<{ draftRevision: number; contentHash: string; url: string }>(
      `/api/learning/activities/${encodeURIComponent(id)}/draft-task-pdf/${expectedRevision}`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/vnd.asa.learning-file',
          'X-Asa-File-Name': encodeURIComponent(file.name),
          'X-Asa-Task-Block': String(slot),
        },
        body: file,
      },
    ),
  uploadAuthoredActivityTaskAttachment: (
    id: string,
    expectedRevision: number,
    file: File,
    slot = -1,
  ) =>
    call<{ draftRevision: number; contentHash: string; url: string }>(
      `/api/learning/activities/${encodeURIComponent(id)}/draft-task-attachment/${expectedRevision}`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/vnd.asa.learning-file',
          'X-Asa-File-Name': encodeURIComponent(file.name),
          'X-Asa-Task-Block': String(slot),
        },
        body: file,
      },
    ),
  deleteAuthoredActivityDraftSample: (id: string, expectedRevision: number) =>
    call<{ draftRevision: number }>(
      `/api/learning/activities/${encodeURIComponent(id)}/draft-sample`,
      {
        method: 'DELETE',
        body: JSON.stringify({ expectedRevision }),
      },
    ),
  createActivityDraft: (draft: AuthoredActivityDraft, requestId: string) =>
    call<{ id: string; draftRevision: number }>('/api/learning/activities', {
      method: 'POST',
      body: JSON.stringify({
        ...draft,
        kind: draft.kind ?? (draft.moduleKey === null ? 'manual' : 'project'),
        scope: 'personal',
        visibility: 'private',
        requestId,
      }),
    }),
  publishAuthoredActivity: (id: string, expectedRevision: number, requestId: string) =>
    call<{ id: string; versionNumber: number; contentDigest: string; reused: boolean }>(
      `/api/learning/activities/${encodeURIComponent(id)}/publish`,
      { method: 'POST', body: JSON.stringify({ expectedRevision, requestId }) },
    ),
  createAuthoredActivity: (title: string, instructions: string, requestId: string) =>
    call<{ id: string; draftRevision: number }>('/api/learning/activities', {
      method: 'POST',
      body: JSON.stringify({
        title,
        instructions,
        requestId,
        kind: 'manual',
        resultMode: 'ungraded',
        maxPoints: null,
        scope: 'personal',
        visibility: 'private',
        policies: {
          attemptPolicy: null,
          resultSelectionPolicy: null,
          completionPolicy: null,
          latePolicy: null,
          assessmentPolicy: null,
          feedbackReleasePolicy: null,
        },
      }),
    }),
  listAccountSessions: () => call<{ items: AccountSession[] }>('/api/account/sessions'),
  revokeAccountSession: (sessionId: string) =>
    call<{ ok: true }>(`/api/account/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    }),
  revokeOtherAccountSessions: () =>
    call<{ revoked: number }>('/api/account/sessions/revoke-all', {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  listModules: () => call<{ items: ModuleSummary[] }>('/api/modules'),
  listProjectModules: async () => {
    const result = await call<{ items: ModuleSummary[] }>('/api/modules');
    return result.ok
      ? { ...result, data: { ...result.data, items: projectEntries(result.data.items) } }
      : result;
  },
  recordModuleOpened: (moduleKey: 'electronics' | 'three-d' | 'chess' | 'checkers' | 'blocks') =>
    call<{ accepted: true }>('/api/analytics/v1/module-opened', {
      method: 'POST',
      body: JSON.stringify({ moduleKey }),
    }),
  startModuleSession: (
    sessionId: string,
    projectId: string,
    moduleKey: 'electronics' | 'three-d' | 'chess' | 'checkers' | 'blocks',
  ) =>
    call<{ accepted: boolean; sessionId: string }>('/api/analytics/v1/module-session/start', {
      method: 'POST',
      body: JSON.stringify({ sessionId, projectId, moduleKey }),
    }),
  touchModuleSession: (sessionId: string, closed = false, keepalive = false) =>
    call<{ accepted: boolean }>('/api/analytics/v1/module-session/touch', {
      method: 'POST',
      body: JSON.stringify({ sessionId, closed }),
      keepalive,
    }),
  listClassrooms: () => call<{ items: Classroom[]; meta: { total: number } }>('/api/classrooms'),
  teacherHomeAttention: () => call<TeacherHomeAttention>('/api/classrooms/teacher-home-attention'),
  getClassroom: (classroomId: string) =>
    call<{ classroom: Classroom }>(`/api/classrooms/${encodeURIComponent(classroomId)}`),
  listClassroomRoster: (classroomId: string) =>
    call<{ items: ClassroomStudentSeat[] }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/roster`,
    ),
  classroomActivity: (classroomId: string, options: { kind?: 'projects' } = {}) =>
    call<{ items: ClassroomActivityEntry[] }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/activity${
        options.kind ? `?kind=${options.kind}` : ''
      }`,
    ),
  classroomProgress: (classroomId: string) =>
    call<{
      seatCount: number;
      assignedCount: number;
      submittedCount: number;
      awaitingReview: number;
      behindCount: number;
    }>(`/api/classrooms/${encodeURIComponent(classroomId)}/progress`),
  classroomGradebook: (classroomId: string, signal?: AbortSignal) =>
    call<{
      scheme: {
        title: string;
        version: number;
        bands: Array<{ minBasisPoints: number; label: string }>;
      } | null;
      items: GradebookEntry[];
    }>(`/api/classrooms/${encodeURIComponent(classroomId)}/gradebook`, signal ? { signal } : {}),
  classroomGradingScheme: (classroomId: string) =>
    call<{
      title: string | null;
      version: number | null;
      bands: Array<{ minBasisPoints: number; label: string }>;
    }>(`/api/classrooms/${classroomId}/grading-scheme`),
  publishGradingScheme: (
    classroomId: string,
    title: string,
    bands: Array<{ minBasisPoints: number; label: string }>,
    requestId?: string,
  ) =>
    call<{ id: string; version: number }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/grading-scheme`,
      { method: 'POST', body: JSON.stringify({ title, bands, requestId }) },
    ),
  reviewLearningAttempt: (
    classroomId: string,
    attemptId: string,
    input: {
      decision: 'accepted' | 'changes_requested' | 'incomplete' | 'excused';
      points?: number | null;
      feedback?: string | null;
      reason?: string | null;
      expectedResultId?: string | null;
      requestId?: string;
    },
  ) =>
    call<{
      attemptId: string;
      state: LearningAttemptState;
      assessmentResultId: string | null;
      gradebookEntryId: string | null;
      percentage: number | null;
    }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/attempts/${encodeURIComponent(attemptId)}/review`,
      { method: 'POST', body: JSON.stringify(input) },
    ),
  awaitingReviewTotal: (signal?: AbortSignal) =>
    call<{ total: number }>('/api/classrooms/awaiting-review', {
      priority: 'low',
      ...(signal ? { signal } : {}),
    }),
  saveLearningAllowance: (
    classroomId: string,
    assignmentId: string,
    seatId: string,
    input: {
      expectedRevision: number;
      extraAttempts: number;
      teacherUnlocked: boolean;
      excuse: boolean;
      reason: string;
      requestId: string;
    },
  ) =>
    call<{ ok: true }>(
      `/api/classrooms/${classroomId}/assignments/${assignmentId}/students/${seatId}/allowance`,
      { method: 'POST', body: JSON.stringify(input) },
    ),
  learningConditions: (classroomId: string, assignmentId: string, seatId: string | null) =>
    call<LearningConditions>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/assignments/${encodeURIComponent(assignmentId)}/conditions${seatId ? '?seatId=' + encodeURIComponent(seatId) : ''}`,
    ),
  saveLearningConditions: (
    classroomId: string,
    assignmentId: string,
    input: {
      seatId: string | null;
      expectedRevision: number;
      overrides: Record<string, string | number | null>;
      reason: string;
      requestId: string;
    },
  ) =>
    call<{ ok: true }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/assignments/${encodeURIComponent(assignmentId)}/conditions`,
      { method: 'POST', body: JSON.stringify(input) },
    ),
  learningReviewContext: (
    classroomId: string,
    assignmentId: string,
    seatId: string,
    activityRunId?: string,
  ) =>
    call<LearningReviewContext>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/assignments/${encodeURIComponent(assignmentId)}/students/${encodeURIComponent(seatId)}/review-context${activityRunId === undefined ? '' : `?activityRunId=${encodeURIComponent(activityRunId)}`}`,
    ),
  exactLearningSubmission: (classroomId: string, attemptId: string, signal?: AbortSignal) =>
    call<ExactLearningSubmission>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/attempts/${encodeURIComponent(attemptId)}/submission`,
      { ...(signal ? { signal } : {}) },
    ),
  selectLearningAttempt: (
    classroomId: string,
    participationId: string,
    input: {
      attemptId: string;
      expectedAttemptId: string | null;
      reason: string;
      requestId: string;
    },
  ) =>
    call<{ ok: true }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/participations/${encodeURIComponent(participationId)}/selected-attempt`,
      { method: 'POST', body: JSON.stringify(input) },
    ),
  classroomStudent: (classroomId: string, seatId: string) =>
    call<ClassroomStudentDetail>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/students/${encodeURIComponent(seatId)}`,
    ),
  addClassroomSeat: (classroomId: string, input: { displayLabel: string; safeMode: boolean }) =>
    call<{ student: ClassroomStudentSeat }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/seats`,
      { method: 'POST', body: JSON.stringify(input) },
    ),
  previewClassroomSeatsBatch: (
    classroomId: string,
    students: ClassroomSeatBatchStudentInput[],
    requestId: string,
  ) =>
    call<{ results: ClassroomSeatBatchPreviewRow[] }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/seats/batch/preview`,
      { method: 'POST', body: JSON.stringify({ students, requestId }) },
    ),
  addClassroomSeatsBatch: (
    classroomId: string,
    students: ClassroomSeatBatchStudentInput[],
    requestId: string,
  ) =>
    call<ClassroomSeatBatchCommitResult>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/seats/batch`,
      { method: 'POST', body: JSON.stringify({ students, requestId }) },
    ),
  updateClassroomSeat: (classroomId: string, seat: ClassroomStudentSeat) =>
    call<{ student: ClassroomStudentSeat }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/seats/${encodeURIComponent(seat.id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({
          displayLabel: seat.displayLabel,
          safeMode: seat.safeMode,
          status: seat.status,
          avatarKey: seat.avatarKey,
        }),
      },
    ),
  setClassroomSeatAvatar: (avatarKey: string | null) =>
    call<ClassroomStudentSession>('/api/class-join/me/avatar', {
      method: 'PUT',
      body: JSON.stringify({ avatarKey }),
    }),
  removeClassroomSeat: (classroomId: string, seatId: string) =>
    call<{ removed: true }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/seats/${encodeURIComponent(seatId)}`,
      { method: 'DELETE' },
    ),
  listCollections: () => call<{ items: Collection[] }>('/api/collections'),
  collectionItems: async (collectionId: string) => {
    const result = await call<{ items: CollectionItem[] }>(
      `/api/collections/${encodeURIComponent(collectionId)}`,
    );
    return result.ok
      ? { ...result, data: { ...result.data, items: projectEntries(result.data.items) } }
      : result;
  },
  createCollection: (title: string) =>
    call<{ id: string }>('/api/collections', {
      method: 'POST',
      body: JSON.stringify({ title }),
    }),
  renameCollection: (collectionId: string, title: string) =>
    call<{ ok: true }>(`/api/collections/${encodeURIComponent(collectionId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    }),
  deleteCollection: (collectionId: string) =>
    call<{ removed: true }>(`/api/collections/${encodeURIComponent(collectionId)}`, {
      method: 'DELETE',
    }),
  setCollectionItem: (collectionId: string, projectId: string, inside: boolean) =>
    call<{ ok: true }>(
      `/api/collections/${encodeURIComponent(collectionId)}/items/${encodeURIComponent(projectId)}`,
      { method: 'PUT', body: JSON.stringify({ inside }) },
    ),
  collectionsHolding: (projectId: string) =>
    call<{ collectionIds: string[] }>(`/api/collections/holding/${encodeURIComponent(projectId)}`),

  /** Занять место в классе по коду, будучи собой. */
  joinClassAsAccount: (code: string) =>
    call<{
      classroom: { id: string; title: string };
      seatId: string | null;
      alreadyMember: boolean;
      status: 'active' | 'pending';
      requestId: string | null;
    }>('/api/class-join/account', { method: 'POST', body: JSON.stringify({ code }) }),
  attendedClasses: () => call<{ items: AttendedClass[] }>('/api/class-join/account/classes'),
  classroomJoinRequests: (classroomId?: string) =>
    call<{
      items: Array<{
        id: string;
        classroom_id: string;
        classroom_title: string;
        display_label: string;
        status: 'pending' | 'approved' | 'rejected';
        reason: string | null;
      }>;
    }>(
      classroomId
        ? `/api/class-join/requests/${encodeURIComponent(classroomId)}`
        : '/api/class-join/account/requests',
    ),
  decideClassroomJoin: (
    classroomId: string,
    requestId: string,
    decision: 'approved' | 'rejected',
    reason?: string,
  ) =>
    call<{ ok: true }>(
      `/api/class-join/requests/${encodeURIComponent(classroomId)}/${encodeURIComponent(requestId)}/decision`,
      {
        method: 'POST',
        body: JSON.stringify({ decision, ...(reason?.trim() ? { reason: reason.trim() } : {}) }),
      },
    ),
  attendedAssignments: (signal?: AbortSignal) =>
    call<{ items: Array<SeatAssignment & { classroomTitle: string }> }>(
      '/api/class-join/account/assignments',
      { priority: 'low', ...(signal ? { signal } : {}) },
    ),
  gallery: async (
    options: { sort?: 'recent' | 'popular'; module?: string; offset?: number; limit?: 10 } = {},
  ) => {
    const query = new URLSearchParams();
    if (options.sort) query.set('sort', options.sort);
    if (options.module) query.set('module', options.module);
    if (options.offset) query.set('offset', String(options.offset));
    if (options.limit) query.set('limit', String(options.limit));
    const suffix = query.toString();
    const result = await call<{ items: GalleryItem[] }>(
      `/api/gallery${suffix ? `?${suffix}` : ''}`,
    );
    return result.ok
      ? { ...result, data: { ...result.data, items: projectEntries(result.data.items) } }
      : result;
  },
  myGalleryProjects: () => call<{ projectIds: string[] }>('/api/gallery/mine'),
  publicKnowledge: (offset = 0, limit: 10 | 24 = 24) =>
    call<{ items: PublicKnowledgeItem[]; nextOffset: number | null }>(
      `/api/gallery/knowledge?offset=${offset}&limit=${limit}`,
    ),
  publicKnowledgeCourse: (courseId: string) =>
    call<CatalogueCoursePreview>(`/api/gallery/knowledge/${encodeURIComponent(courseId)}`),
  galleryWork: (projectId: string) =>
    call<{ work: GalleryWork }>(`/api/gallery/${encodeURIComponent(projectId)}/work`),
  copyGalleryWork: (projectId: string, title?: string) =>
    call<{ projectId: string }>(`/api/gallery/${encodeURIComponent(projectId)}/copy`, {
      method: 'POST',
      body: JSON.stringify(title ? { title } : {}),
    }),
  galleryState: (projectId: string) =>
    call<{
      published: boolean;
      visibility?: 'link' | 'public';
      publishedAt?: string;
      likeCount?: number;
      wowCount?: number;
    }>(`/api/gallery/${encodeURIComponent(projectId)}/state`),
  saveProjectProperties: (
    projectId: string,
    input: {
      title: string;
      description: string | null;
      tags: string[];
      license: string;
      visibility?: 'private' | 'link' | 'public';
    },
  ) =>
    call<{ ok: true }>(`/api/projects/${encodeURIComponent(projectId)}/properties`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  publishToGallery: (projectId: string) =>
    call<{ published: true }>(`/api/gallery/${encodeURIComponent(projectId)}`, { method: 'POST' }),
  unpublishFromGallery: (projectId: string) =>
    call<{ published: false }>(`/api/gallery/${encodeURIComponent(projectId)}`, {
      method: 'DELETE',
    }),
  reactToWork: (projectId: string, kind: 'like' | 'wow', on: boolean) =>
    call<{ ok: true }>(`/api/gallery/${encodeURIComponent(projectId)}/reaction`, {
      method: 'PUT',
      body: JSON.stringify({ kind, on }),
    }),
  setEditorsChoice: (projectId: string, on: boolean) =>
    call<{ ok: true }>(`/api/gallery/${encodeURIComponent(projectId)}/editors-choice`, {
      method: 'PUT',
      body: JSON.stringify({ on }),
    }),
  listAssignmentLibrary: () => call<{ items: LibraryAssignment[] }>('/api/assignments'),
  saveLibraryAssignment: (
    assignmentId: string | null,
    input: {
      title: string;
      brief: string | null;
      goal: string | null;
      moduleKey: string;
      folderId?: string | null;
      ageBand?: string | null;
    },
  ) =>
    call<{ id: string }>(
      assignmentId ? `/api/assignments/${encodeURIComponent(assignmentId)}` : '/api/assignments',
      { method: assignmentId ? 'PATCH' : 'POST', body: JSON.stringify(input) },
    ),
  /** Attach a reference picture to a task, or clear it by passing null. */
  setAssignmentSample: (assignmentId: string, imageDataUrl: string | null) =>
    call<{ ok: true }>(`/api/assignments/${encodeURIComponent(assignmentId)}/sample`, {
      method: 'PUT',
      body: JSON.stringify({ imageDataUrl }),
    }),
  /** Картинка внутрь текста задания. Возвращает адрес, который идёт в текст. */
  addAssignmentImage: (assignmentId: string, imageDataUrl: string) =>
    call<{ id: string; url: string }>(
      `/api/assignments/${encodeURIComponent(assignmentId)}/images`,
      { method: 'POST', body: JSON.stringify({ imageDataUrl }) },
    ),
  /** Дерево папок банка со счётчиками. */
  assignmentFolders: () => call<{ items: AssignmentFolder[] }>('/api/assignments/folders'),
  createAssignmentFolder: (title: string, parentId: string | null) =>
    call<{ id: string }>('/api/assignments/folders', {
      method: 'POST',
      body: JSON.stringify({ title, parentId }),
    }),
  updateAssignmentFolder: (folderId: string, input: { title?: string; parentId?: string | null }) =>
    call<{ ok: true }>(`/api/assignments/folders/${encodeURIComponent(folderId)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  /** Удаляется папка, а не задания: всё внутри поднимается уровнем выше. */
  deleteAssignmentFolder: (folderId: string) =>
    call<{ removed: true }>(`/api/assignments/folders/${encodeURIComponent(folderId)}`, {
      method: 'DELETE',
    }),
  moveAssignmentToFolder: (assignmentId: string, folderId: string | null) =>
    call<{ ok: true }>(`/api/assignments/${encodeURIComponent(assignmentId)}/folder`, {
      method: 'PUT',
      body: JSON.stringify({ folderId }),
    }),
  archiveAssignment: (assignmentId: string, archived: boolean) =>
    call<{ ok: true }>(`/api/assignments/${encodeURIComponent(assignmentId)}/archived`, {
      method: 'PUT',
      body: JSON.stringify({ archived }),
    }),
  /** Своя версия задания: источник остаётся нетронутым. */
  copyLibraryAssignment: (assignmentId: string, title?: string) =>
    call<{ id: string }>(`/api/assignments/${encodeURIComponent(assignmentId)}/copy`, {
      method: 'POST',
      body: JSON.stringify({ title: title ?? null }),
    }),
  // Курсы.
  authorVersions: (kind: 'course' | 'activity', id: string) =>
    call<{ items: PublishedAuthorVersion[] }>(
      `${kind === 'course' ? '/api/courses' : '/api/learning/activities'}/${encodeURIComponent(id)}/versions`,
    ),
  draftFromPublishedVersion: (
    kind: 'course' | 'activity',
    id: string,
    versionId: string,
    expectedRevision: number,
  ) =>
    call<{ id: string; draftRevision: number; sourceVersionNumber: number }>(
      `${kind === 'course' ? '/api/courses' : '/api/learning/activities'}/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}/draft`,
      { method: 'POST', body: JSON.stringify({ expectedRevision }) },
    ),
  listCourses: () => call<{ items: Course[] }>('/api/courses'),
  ensureDemoCourse: () =>
    call<{ id: string; created: boolean; publishedVersion: number }>('/api/courses/demo', {
      method: 'POST',
    }),
  saveCourse: (
    courseId: string | null,
    input: {
      title: string;
      summary: string | null;
      ageBand?: string | null;
      visibility?: Visibility | null;
      expectedRevision?: number;
      requestId?: string;
    },
  ) =>
    call<{ id: string; draftRevision: number }>(
      courseId ? `/api/courses/${encodeURIComponent(courseId)}` : '/api/courses',
      {
        method: courseId ? 'PATCH' : 'POST',
        body: JSON.stringify({ ...input, requestId: input.requestId ?? crypto.randomUUID() }),
      },
    ),
  /** Compatibility removal is non-destructive: the server archives the course. */
  deleteCourse: (courseId: string) =>
    call<{ removed: true; archived: true }>(`/api/courses/${encodeURIComponent(courseId)}`, {
      method: 'DELETE',
    }),
  archiveCourse: (courseId: string, archived: boolean, expectedRevision: number) =>
    call<{ archived: boolean; archivedAt: string | null; draftRevision: number }>(
      `/api/courses/${encodeURIComponent(courseId)}/archive`,
      { method: 'POST', body: JSON.stringify({ archived, expectedRevision }) },
    ),
  courseItems: (courseId: string) =>
    call<{ items: CourseItem[] }>(`/api/courses/${encodeURIComponent(courseId)}/items`),
  courseOutline: (courseId: string) =>
    call<{ sections: CourseSection[]; draftRevision: number }>(
      `/api/courses/${encodeURIComponent(courseId)}/outline`,
    ),
  publishCourse: (courseId: string, expectedRevision: number, requestId: string) =>
    call<{
      versionId: string;
      versionNumber: number;
      publishedAt: string;
      reused: boolean;
    }>(`/api/courses/${encodeURIComponent(courseId)}/publish`, {
      method: 'POST',
      body: JSON.stringify({ expectedRevision, requestId }),
    }),
  listClassroomCourseRuns: (classroomId: string) =>
    call<{ items: ClassroomCourseRun[] }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/course-runs`,
    ),
  courseUsage: (courseId: string) =>
    call<{ items: CourseUsageRun[] }>(`/api/courses/${encodeURIComponent(courseId)}/usage`),
  assignCourseToClassroom: (
    classroomId: string,
    courseId: string,
    dueAt: string | null,
    delivery?: {
      versionNumber: number;
      audienceType: 'whole_class' | 'named_learners';
      seatIds: string[];
      requestId: string;
      timeZone?: string;
    },
  ) =>
    call<{ runId: string; versionNumber: number; reused: boolean }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/course-runs`,
      { method: 'POST', body: JSON.stringify({ courseId, dueAt, ...delivery }) },
    ),
  setClassroomCourseRunStatus: (classroomId: string, runId: string, status: 'open' | 'closed') =>
    call<{ ok: true }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/course-runs/${encodeURIComponent(runId)}/status`,
      { method: 'POST', body: JSON.stringify({ status }) },
    ),
  saveCourseSection: (
    courseId: string,
    sectionId: string | null,
    input: { title: string; summary: string | null; expectedRevision: number },
  ) =>
    call<{ id: string; draftRevision: number }>(
      sectionId
        ? `/api/courses/${encodeURIComponent(courseId)}/sections/${encodeURIComponent(sectionId)}`
        : `/api/courses/${encodeURIComponent(courseId)}/sections`,
      {
        method: sectionId ? 'PATCH' : 'POST',
        body: JSON.stringify(input),
      },
    ),
  moveCourseSection: (
    courseId: string,
    sectionId: string,
    delta: number,
    expectedRevision: number,
  ) =>
    call<{ ok: boolean }>(
      `/api/courses/${encodeURIComponent(courseId)}/sections/${encodeURIComponent(sectionId)}/move`,
      { method: 'POST', body: JSON.stringify({ delta, expectedRevision }) },
    ),
  duplicateCourseSection: (
    courseId: string,
    sectionId: string,
    expectedRevision: number,
    requestId: string,
  ) =>
    call<{ id: string; draftRevision: number; reused: boolean }>(
      `/api/courses/${encodeURIComponent(courseId)}/sections/${encodeURIComponent(sectionId)}/duplicate`,
      { method: 'POST', body: JSON.stringify({ expectedRevision, requestId }) },
    ),
  setCourseSectionHidden: (
    courseId: string,
    sectionId: string,
    hidden: boolean,
    expectedRevision: number,
  ) =>
    call<{ hidden: boolean; draftRevision: number }>(
      `/api/courses/${encodeURIComponent(courseId)}/sections/${encodeURIComponent(sectionId)}/hidden`,
      { method: 'POST', body: JSON.stringify({ hidden, expectedRevision }) },
    ),
  deleteCourseSection: (courseId: string, sectionId: string, expectedRevision: number) =>
    call<{ removed: true }>(
      `/api/courses/${encodeURIComponent(courseId)}/sections/${encodeURIComponent(sectionId)}`,
      { method: 'DELETE', body: JSON.stringify({ expectedRevision }) },
    ),
  saveCourseLesson: (
    courseId: string,
    lessonId: string | null,
    input: CourseLessonInput & { expectedRevision: number },
  ) =>
    call<{ id: string; draftRevision: number }>(
      lessonId
        ? `/api/courses/${encodeURIComponent(courseId)}/lessons/${encodeURIComponent(lessonId)}`
        : `/api/courses/${encodeURIComponent(courseId)}/lessons`,
      {
        method: lessonId ? 'PATCH' : 'POST',
        body: JSON.stringify(input),
      },
    ),
  moveCourseLesson: (courseId: string, lessonId: string, delta: number, expectedRevision: number) =>
    call<{ ok: boolean }>(
      `/api/courses/${encodeURIComponent(courseId)}/lessons/${encodeURIComponent(lessonId)}/move`,
      { method: 'POST', body: JSON.stringify({ delta, expectedRevision }) },
    ),
  duplicateCourseLesson: (
    courseId: string,
    lessonId: string,
    expectedRevision: number,
    requestId: string,
  ) =>
    call<{ id: string; draftRevision: number; reused: boolean }>(
      `/api/courses/${encodeURIComponent(courseId)}/lessons/${encodeURIComponent(lessonId)}/duplicate`,
      { method: 'POST', body: JSON.stringify({ expectedRevision, requestId }) },
    ),
  setCourseLessonHidden: (
    courseId: string,
    lessonId: string,
    hidden: boolean,
    expectedRevision: number,
  ) =>
    call<{ hidden: boolean; draftRevision: number }>(
      `/api/courses/${encodeURIComponent(courseId)}/lessons/${encodeURIComponent(lessonId)}/hidden`,
      { method: 'POST', body: JSON.stringify({ hidden, expectedRevision }) },
    ),
  deleteCourseLesson: (courseId: string, lessonId: string, expectedRevision: number) =>
    call<{ removed: true }>(
      `/api/courses/${encodeURIComponent(courseId)}/lessons/${encodeURIComponent(lessonId)}`,
      { method: 'DELETE', body: JSON.stringify({ expectedRevision }) },
    ),
  setCourseItem: (courseId: string, assignmentId: string, included: boolean) =>
    call<{ ok: true }>(
      `/api/courses/${encodeURIComponent(courseId)}/items/${encodeURIComponent(assignmentId)}`,
      { method: 'PUT', body: JSON.stringify({ included }) },
    ),
  moveCourseItem: (courseId: string, assignmentId: string, delta: number) =>
    call<{ ok: boolean }>(
      `/api/courses/${encodeURIComponent(courseId)}/items/${encodeURIComponent(assignmentId)}/move`,
      { method: 'POST', body: JSON.stringify({ delta }) },
    ),

  // Кому открыто.
  setVisibility: (
    kind: 'assignment' | 'course',
    subjectId: string,
    visibility: Visibility,
    enrollmentOpen?: boolean,
  ) =>
    call<{ ok: true }>(`/api/sharing/${kind}/${encodeURIComponent(subjectId)}/visibility`, {
      method: 'PUT',
      body: JSON.stringify({ visibility, enrollmentOpen }),
    }),
  listShares: (kind: 'assignment' | 'course', subjectId: string) =>
    call<{ items: ContentShare[]; enrollmentOpen?: boolean; published?: boolean }>(
      `/api/sharing/${kind}/${encodeURIComponent(subjectId)}`,
    ),
  addShare: (kind: 'assignment' | 'course', subjectId: string, email: string) =>
    call<{ ok: true }>(`/api/sharing/${kind}/${encodeURIComponent(subjectId)}`, {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),
  removeShare: (kind: 'assignment' | 'course', subjectId: string, accountId: string) =>
    call<{ removed: true }>(
      `/api/sharing/${kind}/${encodeURIComponent(subjectId)}/${encodeURIComponent(accountId)}`,
      { method: 'DELETE' },
    ),

  /** Общий каталог: чужое, открытое вам. Своё сюда не попадает. */
  catalogue: () => call<{ items: CatalogueEntry[] }>('/api/catalogue'),
  catalogueCourse: (courseId: string) =>
    call<CatalogueCoursePreview>(`/api/catalogue/courses/${encodeURIComponent(courseId)}`),
  /** Забрать себе копией: автор правит своё, вы — своё. */
  takeFromCatalogue: (
    kind: 'course' | 'assignment',
    subjectId: string,
    exact?: CatalogueCopyRequest,
  ) =>
    call<CatalogueCopyReceipt>(`/api/catalogue/${kind}/${encodeURIComponent(subjectId)}/take`, {
      method: 'POST',
      body: JSON.stringify(exact ?? {}),
    }),
  deleteLibraryAssignment: (assignmentId: string) =>
    call<{ removed: true }>(`/api/assignments/${encodeURIComponent(assignmentId)}`, {
      method: 'DELETE',
    }),
  assignmentClassrooms: (assignmentId: string) =>
    call<{ items: AssignmentClassroom[] }>(
      `/api/assignments/${encodeURIComponent(assignmentId)}/classrooms`,
    ),
  handOutAssignment: (
    assignmentId: string,
    classroomId: string,
    given: boolean,
    dueAt: string | null,
  ) =>
    call<{ ok: true }>(
      `/api/assignments/${encodeURIComponent(assignmentId)}/classrooms/${encodeURIComponent(classroomId)}`,
      { method: 'PUT', body: JSON.stringify({ given, dueAt }) },
    ),
  listSeatAwards: (classroomId: string, seatId: string) =>
    call<{ items: SeatAward[] }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/students/${encodeURIComponent(seatId)}/awards`,
    ),
  setSeatAward: (
    classroomId: string,
    seatId: string,
    awardKey: string,
    granted: boolean,
    note: string | null,
  ) =>
    call<{ items: SeatAward[] }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/students/${encodeURIComponent(seatId)}/awards/${encodeURIComponent(awardKey)}`,
      { method: 'PUT', body: JSON.stringify({ granted, note }) },
    ),
  classroomAwards: (classroomId: string) =>
    call<{ items: Record<string, string[]> }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/awards`,
    ),
  listClassroomAssignments: (classroomId: string) =>
    call<{ items: ClassroomAssignment[] }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/assignments`,
    ),
  listAssignableLearningActivities: (classroomId: string) =>
    call<{ items: LearningAssignableActivity[] }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/learning/activities`,
    ),
  assignLearningActivity: (
    classroomId: string,
    input: {
      activityVersionId: string;
      timeZone?: string;
      audienceType: 'whole_class' | 'named_learners';
      seatIds: string[];
      dueAt: string | null;
      requestId: string;
    },
  ) =>
    call<{
      assignmentId: string;
      activityRunId: string;
      audienceId: string;
      assignedCount: number;
      reused: boolean;
    }>(`/api/classrooms/${encodeURIComponent(classroomId)}/learning/activity-runs`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  listQuestionBank: () => call<{ items: QuestionBankItem[] }>('/api/classrooms/learning/questions'),
  createQuestion: (input: {
    type: QuizQuestionType;
    prompt: string;
    options?: Array<{ id: string; label: string }>;
    correctAnswer: string | string[] | boolean | number;
    tolerance?: number;
    maxPoints?: number;
    scope?: 'personal' | 'school';
  }) =>
    call<{ id: string; versionId: string }>('/api/classrooms/learning/questions', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  listQuizzes: () => call<{ items: QuizVersion[] }>('/api/classrooms/learning/quizzes'),
  createQuiz: (input: {
    title: string;
    instructions: string | null;
    questionVersionIds: string[];
    attemptLimit: number;
    timeLimitMinutes: number | null;
    passThreshold: number;
    feedbackReleasePolicy: 'immediate' | 'score_only' | 'after_close';
  }) =>
    call<{ id: string; activityVersionId: string; totalPoints: number }>(
      '/api/classrooms/learning/quizzes',
      { method: 'POST', body: JSON.stringify(input) },
    ),
  assignQuiz: (classroomId: string, quizVersionId: string, dueAt: string | null) =>
    call<{ assignmentId: string; reused: boolean }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/quizzes`,
      { method: 'POST', body: JSON.stringify({ quizVersionId, dueAt }) },
    ),
  createClassroomAssignment: (
    classroomId: string,
    input: { title: string; brief: string | null; moduleKey: string; dueAt: string | null },
  ) =>
    call<{ created: true }>(`/api/classrooms/${encodeURIComponent(classroomId)}/assignments`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  setClassroomAssignmentStatus: (
    classroomId: string,
    assignmentId: string,
    status: 'open' | 'closed',
  ) =>
    call<{ ok: true }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/assignments/${encodeURIComponent(assignmentId)}/status`,
      { method: 'POST', body: JSON.stringify({ status }) },
    ),
  deleteClassroomAssignment: (classroomId: string, assignmentId: string) =>
    call<{ removed: true }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/assignments/${encodeURIComponent(assignmentId)}`,
      { method: 'DELETE' },
    ),
  classroomAssignmentProgress: (classroomId: string, assignmentId: string) =>
    call<{ items: ClassroomAssignmentProgress[] }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/assignments/${encodeURIComponent(assignmentId)}/progress`,
    ),
  seatAssignments: () => call<{ items: SeatAssignment[] }>('/api/class-join/me/assignments'),
  learningWorkContext: (projectId: string) =>
    call<LearningWorkContext>(`/api/learning/projects/${encodeURIComponent(projectId)}/context`),
  seatQuizzes: () => call<{ items: LearnerQuiz[] }>('/api/class-join/me/quizzes'),
  seatResults: () => call<{ items: LearnerResult[] }>('/api/class-join/me/results'),
  accountResults: () => call<{ items: LearnerResult[] }>('/api/class-join/account/results'),
  accountQuizzes: () => call<{ items: LearnerQuiz[] }>('/api/class-join/account/quizzes'),
  submitSeatQuiz: (
    assignmentId: string,
    answers: Array<{ questionVersionId: string; answer: Record<string, unknown> }>,
  ) =>
    call<{
      attemptId: string;
      submissionId: string;
      attemptNumber: number;
      points: number;
      maxPoints: number;
      percentage: number;
      outcome: 'passed' | 'failed';
      lateState: 'on_time' | 'late';
      questionResults: Array<{
        questionVersionId: string;
        correct: boolean;
        points: number;
        maxPoints: number;
      }>;
      reused: boolean;
    }>(`/api/class-join/me/quizzes/${encodeURIComponent(assignmentId)}/submit`, {
      method: 'POST',
      body: JSON.stringify({ answers, clientRequestId: `quiz:${crypto.randomUUID()}` }),
    }),
  seatCourseRuns: () => call<{ items: SeatCourseRun[] }>('/api/class-join/me/course-runs'),
  accountCourseRuns: () => call<{ items: SeatCourseRun[] }>('/api/class-join/account/course-runs'),
  courseManualMaterial: (runId: string, lessonId: string, blockId: string) =>
    call<CourseManualMaterial>(
      `/api/class-join/course-runs/${encodeURIComponent(runId)}/lessons/${encodeURIComponent(lessonId)}/materials/${encodeURIComponent(blockId)}`,
    ),
  setSeatCourseLessonProgress: (runId: string, lessonId: string, completed: boolean) =>
    call<{ completedAt: string | null }>(
      `/api/class-join/me/course-runs/${encodeURIComponent(runId)}/lessons/${encodeURIComponent(
        lessonId,
      )}/progress`,
      { method: 'POST', body: JSON.stringify({ completed }) },
    ),
  setAccountCourseLessonProgress: (runId: string, lessonId: string, completed: boolean) =>
    call<{ completedAt: string | null }>(
      `/api/class-join/account/course-runs/${encodeURIComponent(runId)}/lessons/${encodeURIComponent(
        lessonId,
      )}/progress`,
      { method: 'POST', body: JSON.stringify({ completed }) },
    ),
  mySeatAwards: () => call<{ items: SeatAward[] }>('/api/class-join/me/awards'),
  seatAssignmentCounts: (signal?: AbortSignal) =>
    call<{ open: number; unfinished: number }>('/api/class-join/me/assignment-counts', {
      priority: 'low',
      ...(signal ? { signal } : {}),
    }),
  startSeatAssignment: (assignmentId: string, projectId: string, legacyOnly = false) =>
    call<{
      projectId: string;
      submittedAt: string | null;
      participationId: string | null;
      attemptId: string | null;
      attemptNumber: number | null;
      state: LearningAttemptState | null;
      reused: boolean;
    }>(`/api/class-join/me/assignments/${encodeURIComponent(assignmentId)}/work`, {
      method: 'POST',
      body: JSON.stringify({ projectId, ...(legacyOnly ? { legacyOnly: true } : {}) }),
    }),
  startLearningWork: (activityRunId: string, requestId: string) =>
    call<LearningStartReceipt>(
      `/api/learning/work/runs/${encodeURIComponent(activityRunId)}/start`,
      { method: 'POST', body: JSON.stringify({ requestId }) },
    ),
  readFileLearning: (runId: string) => call<FileLearningResponse>(fileLearningPath(runId)),
  startFileLearning: (runId: string, requestId: string) =>
    call<FileLearningResponse>(`${fileLearningPath(runId)}/start`, {
      method: 'POST',
      body: JSON.stringify({ requestId }),
    }),
  saveFileLearning: (
    runId: string,
    input: { requestId: string; attemptId: string; expectedRevision: number; file: File },
  ) =>
    call<FileLearningResponse>(
      `${fileLearningPath(runId)}/draft/${encodeURIComponent(input.attemptId)}/${input.expectedRevision}/${encodeURIComponent(input.requestId)}`,
      {
        method: 'PUT',
        body: input.file,
        headers: {
          'Content-Type': 'application/vnd.asa.learning-file',
          'X-Asa-File-Name': encodeURIComponent(input.file.name),
        },
      },
    ),
  submitFileLearning: (
    runId: string,
    input: { requestId: string; attemptId: string; expectedRevision: number },
  ) =>
    call<FileLearningResponse>(`${fileLearningPath(runId)}/submit`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  readEssayLearning: (activityRunId: string) =>
    call<EssayLearningResponse>(`/api/learning/essay/runs/${encodeURIComponent(activityRunId)}`),
  startEssayLearning: (activityRunId: string, requestId: string) =>
    call<EssayLearningResponse>(
      `/api/learning/essay/runs/${encodeURIComponent(activityRunId)}/start`,
      { method: 'POST', body: JSON.stringify({ requestId }) },
    ),
  saveEssayLearning: (
    activityRunId: string,
    input: { requestId: string; attemptId: string; expectedRevision: number; text: string },
  ) =>
    call<EssayLearningResponse>(
      `/api/learning/essay/runs/${encodeURIComponent(activityRunId)}/draft`,
      { method: 'PUT', body: JSON.stringify(input) },
    ),
  submitEssayLearning: (
    activityRunId: string,
    input: { requestId: string; attemptId: string; expectedRevision: number },
  ) =>
    call<EssayLearningResponse>(
      `/api/learning/essay/runs/${encodeURIComponent(activityRunId)}/submit`,
      { method: 'POST', body: JSON.stringify(input) },
    ),
  submitLearningProject: (
    projectId: string,
    input: { clientRequestId: string; expectedRevision: number },
  ) =>
    call<{
      projectId: string;
      participationId: string;
      activityRunId: string;
      attemptId: string;
      submissionId: string;
      attemptNumber: number;
      state: 'submitted';
      projectVersionId: string;
      submittedAt: string;
      lateState: 'on_time' | 'late' | 'excused';
      reused: boolean;
    }>(`/api/learning/projects/${encodeURIComponent(projectId)}/submit`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  submitSeatAssignment: (
    assignmentId: string,
    submitted: boolean,
    expectedRevision?: number,
    clientRequestId = `submit:${crypto.randomUUID()}`,
    legacyOnly = false,
  ) =>
    call<{
      projectId: string;
      projectVersionId: string;
      participationId: string | null;
      attemptId: string;
      submissionId: string;
      attemptNumber: number;
      state: LearningAttemptState;
      submittedAt: string;
      lateState: 'on_time' | 'late' | 'excused';
      reused: boolean;
    }>(`/api/class-join/me/assignments/${encodeURIComponent(assignmentId)}/submit`, {
      method: 'POST',
      body: JSON.stringify({
        submitted,
        clientRequestId,
        expectedRevision,
        ...(legacyOnly ? { legacyOnly: true } : {}),
      }),
    }),
  updateClassroom: (
    classroomId: string,
    input: {
      title?: string;
      ageBand?: Classroom['ageBand'];
      topicKeys?: string[];
      safeModeDefault?: boolean;
    },
  ) =>
    call<{ classroom: Classroom }>(`/api/classrooms/${encodeURIComponent(classroomId)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  setClassroomStatus: (classroomId: string, status: ClassroomStatus) =>
    call<{ classroom?: Classroom; removed?: true }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/status`,
      { method: 'POST', body: JSON.stringify({ status }) },
    ),
  setAccountTimeZone: (timeZone: string, onlyIfUnset: boolean) =>
    call<{ timeZone: string | null }>('/api/account/time-zone', {
      method: 'PUT',
      body: JSON.stringify({ timeZone, onlyIfUnset }),
    }),
  updateClassroomPolicy: (
    classroomId: string,
    safeModeDefault: boolean,
    resetStudentProtection = false,
  ) =>
    call<{ classroom: Classroom }>(`/api/classrooms/${encodeURIComponent(classroomId)}/policies`, {
      method: 'PATCH',
      body: JSON.stringify({
        safeModeDefault,
        ...(resetStudentProtection ? { resetStudentProtection } : {}),
      }),
    }),
  rotateClassroomJoinCode: (classroomId: string) =>
    call<{ classroom: Classroom }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/join-code/rotate`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
  revokeClassroomJoinCode: (classroomId: string) =>
    call<{ classroom: Classroom }>(`/api/classrooms/${encodeURIComponent(classroomId)}/join-code`, {
      method: 'DELETE',
    }),
  listClassroomTeachers: (classroomId: string) =>
    call<{ items: ClassroomTeacher[]; invitations: ClassroomTeacherInvitation[] }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/teachers`,
    ),
  createClassroomTeacherInvitation: (classroomId: string) =>
    call<{ invitation: ClassroomTeacherInvitation & { invitePath: string } }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/teacher-invitations`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
  revokeClassroomTeacherInvitation: (classroomId: string, invitationId: string) =>
    call<{ revoked: true }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/teacher-invitations/${encodeURIComponent(invitationId)}`,
      { method: 'DELETE' },
    ),
  removeClassroomTeacher: (classroomId: string, teacherAccountId: string) =>
    call<{ removed: true }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/teachers/${encodeURIComponent(teacherAccountId)}`,
      { method: 'DELETE' },
    ),
  resolveClassroomTeacherInvitation: (token: string) =>
    call<{ invitation: ClassroomTeacherInvitationPreview }>(
      `/api/classroom-teacher-invitations/${encodeURIComponent(token)}`,
    ),
  acceptClassroomTeacherInvitation: (token: string) =>
    call<{ classroom: { id: string; title: string; role: 'co_teacher' } }>(
      `/api/classroom-teacher-invitations/${encodeURIComponent(token)}/accept`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
  resolveClassroomCode: (code: string) =>
    call<{
      classroom: { id: string; title: string; teacherDisplayName: string; safeMode: boolean };
    }>('/api/class-join/resolve', { method: 'POST', body: JSON.stringify({ code }) }),
  signInClassroomSeat: (code: string, studentCode: string) =>
    call<ClassroomStudentSession>('/api/class-join/studentseat', {
      method: 'POST',
      body: JSON.stringify({ code, studentCode }),
    }),
  setStudentCode: (
    classroomId: string,
    seatId: string,
    input: { studentCode?: string; requestId: string },
  ) =>
    call<{ studentCode: string; version: number; reused: boolean }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/seats/${encodeURIComponent(seatId)}/code`,
      { method: 'POST', body: JSON.stringify(input) },
    ),
  issueSeatCredential: (classroomId: string, seatId: string, requestId: string) =>
    call<{ credential: string; version: number }>(
      `/api/classrooms/${encodeURIComponent(classroomId)}/seats/${encodeURIComponent(seatId)}/credential`,
      { method: 'POST', body: JSON.stringify({ requestId }) },
    ),
  classroomStudentMe: () =>
    call<ClassroomStudentSession | { authenticated: false }>('/api/class-join/me'),
  classroomStudentLogout: () =>
    sessionMutation<{ ok: true }>(
      '/api/class-join/logout',
      { method: 'POST', body: JSON.stringify({}) },
      notifySessionLoggedOut,
    ),
  listProjects: async (options: ProjectListOptions = {}) => {
    const query = new URLSearchParams();
    if (options.scope) query.set('scope', options.scope);
    if (options.kind && options.kind !== 'all') query.set('kind', options.kind);
    if (options.collection) query.set('collection', options.collection);
    if (options.classroomId) query.set('classroomId', options.classroomId);
    if (options.status) query.set('status', options.status);
    if (options.module) query.set('module', options.module);
    if (options.limit !== undefined) query.set('limit', String(options.limit));
    if (options.cursor) query.set('cursor', options.cursor);
    if (options.search) query.set('search', options.search);
    if (options.sort) query.set('sort', options.sort);
    if (!options.includeGames) query.set('excludeGames', 'true');
    const suffix = query.size > 0 ? `?${query.toString()}` : '';
    const result = await call<{ items: Project[]; nextCursor?: string | null }>(
      `/api/projects${suffix}`,
    );
    return result.ok && !options.includeGames
      ? { ...result, data: { ...result.data, items: projectEntries(result.data.items) } }
      : result;
  },
  suggestProjectTitle: (options: ProjectTitleSuggestionOptions) => {
    const query = new URLSearchParams({ scope: options.scope, module: options.module });
    if (options.scope === 'classroom' && options.classroomId) {
      query.set('classroomId', options.classroomId);
    }
    return call<{ title: string; sequence: number }>(
      `/api/projects/title-suggestion?${query.toString()}`,
    );
  },
  createProject: (options: CreateProjectOptions) =>
    call<{ project: Project; created: boolean }>('/api/projects', {
      method: 'POST',
      retryAfterRefresh: 'idempotent',
      headers: { 'idempotency-key': options.idempotencyKey },
      body: JSON.stringify({
        scope: options.scope,
        classroomId: options.classroomId ?? null,
        module: options.module,
        ...(options.module === 'cad' && options.cadEditor
          ? { cadEditor: options.cadEditor, cadKind: options.cadKind ?? 'part' }
          : {}),
        title: options.title,
        ...(options.automaticTitle === undefined ? {} : { automaticTitle: options.automaticTitle }),
      }),
    }),
  renameProject: (projectId: string, title: string) =>
    call<{ project: Project }>(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    }),
  duplicateProject: (projectId: string, title: string, idempotencyKey: string) =>
    call<{ project: Project; created: boolean }>(
      `/api/projects/${encodeURIComponent(projectId)}/duplicate`,
      {
        method: 'POST',
        retryAfterRefresh: 'idempotent',
        headers: { 'idempotency-key': idempotencyKey },
        body: JSON.stringify({ title }),
      },
    ),
  changeProjectStatus: (projectId: string, status: ProjectStatus) =>
    call<{ project: Project }>(`/api/projects/${encodeURIComponent(projectId)}/status`, {
      method: 'POST',
      body: JSON.stringify({ status }),
    }),
  changeLearningCollection: (projectId: string, collectionState: 'active' | 'learning_archive') =>
    call<{ collectionState: 'active' | 'learning_archive' }>(
      `/api/projects/${encodeURIComponent(projectId)}/learning-collection`,
      { method: 'POST', body: JSON.stringify({ collectionState }) },
    ),
  openProject: <TDocument = unknown, TResult = unknown>(projectId: string, signal?: AbortSignal) =>
    call<{
      project: Project;
      draft: ProjectDraft<TDocument>;
      versions: ProjectVersion[];
      result: TResult | null;
    }>(`/api/projects/${encodeURIComponent(projectId)}`, signal ? { signal } : undefined),
  saveDraft: async <TDocument = unknown, TResult = unknown>(
    projectId: string,
    document: TDocument,
    baseRevision: number,
    options: { unloading?: boolean } = {},
  ) => {
    // The pagehide path must start fetch synchronously. An awaited Web Crypto
    // digest can be abandoned before a request is even issued.
    const mutationId = options.unloading
      ? projectDraftMutationIdSync(projectId, baseRevision, document)
      : await projectDraftMutationId(projectId, baseRevision, document);
    const body = JSON.stringify({ document, baseRevision, mutationId });
    // Fetch keepalive has a browser body-size quota. An oversized schematic
    // still gets an immediate ordinary request; its local draft remains the
    // recovery source if navigation cancels that request.
    const keepalive = options.unloading && new TextEncoder().encode(body).byteLength <= 60_000;
    return call<{ draft: ProjectDraft<TDocument>; result: TResult | null }>(
      `/api/projects/${encodeURIComponent(projectId)}/draft`,
      {
        method: 'PUT',
        retryAfterRefresh: 'idempotent',
        body,
        ...(keepalive ? { keepalive: true } : {}),
      },
    );
  },
  saveProjectSnapshot,
  myProjectFeedback: () =>
    call<{ items: Record<string, ProjectFeedback> }>('/api/projects/feedback'),
  projectFeedback: (projectId: string) =>
    call<{ items: ProjectFeedback[] }>(`/api/projects/${encodeURIComponent(projectId)}/feedback`),
  saveProjectFeedback: (projectId: string, input: { badge: string | null; comment: string }) =>
    call<{ feedback: ProjectFeedback }>(`/api/projects/${encodeURIComponent(projectId)}/feedback`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  listVersions: (projectId: string) =>
    call<{ versions: ProjectVersion[] }>(`/api/projects/${encodeURIComponent(projectId)}/versions`),
  restoreVersion: <TDocument = unknown>(projectId: string, versionId: string) =>
    call<{ draft: ProjectDraft<TDocument>; versions: ProjectVersion[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/versions/${encodeURIComponent(versionId)}/restore`,
      { method: 'POST' },
    ),
  createCheckpoint: (projectId: string, label?: string) =>
    call<{ version: ProjectVersion }>(
      `/api/projects/${encodeURIComponent(projectId)}/checkpoints`,
      { method: 'POST', body: JSON.stringify(label ? { label } : {}) },
    ),
  loadCheckersStudentState: <TDocument = unknown>(projectId: string) =>
    call<{
      role: 'student';
      document: TDocument;
      revision: number;
      updatedAt: string | null;
      teacherFeedback: CheckersTeacherFeedback[];
    }>(`/api/checkers/projects/${encodeURIComponent(projectId)}/state`),
  saveCheckersStudentState: <TDocument = unknown>(projectId: string, document: TDocument) =>
    call<{ document: TDocument; revision: number; updatedAt: string }>(
      `/api/checkers/projects/${encodeURIComponent(projectId)}/state`,
      { method: 'PUT', body: JSON.stringify({ document }) },
    ),
  checkersClassroom: <TAssignment = unknown, TProgress = unknown, TEvidence = unknown>(
    projectId: string,
  ) =>
    call<{
      assignments: TAssignment[];
      students: CheckersClassroomStudent<TProgress, TEvidence>[];
      safetySignals: CheckersSafetySignal[];
    }>(`/api/checkers/projects/${encodeURIComponent(projectId)}/classroom`),
  enrolCheckersStudent: (projectId: string, email: string) =>
    call<{
      student: {
        student_user_id: string;
        student_account_id: string;
        display_name: string;
        email: string;
      };
    }>(`/api/checkers/projects/${encodeURIComponent(projectId)}/students`, {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),
  loadCheckersClassPlay: <TDocument = unknown>(projectId: string) =>
    call<CheckersClassPlay<TDocument>>(
      `/api/checkers/projects/${encodeURIComponent(projectId)}/play`,
    ),
  createCheckersChallenge: (
    projectId: string,
    opponentId: string,
    mode: 'friendly' | 'team' = 'friendly',
  ) =>
    call<{ game: { id: string; status: string; version: number } }>(
      `/api/checkers/projects/${encodeURIComponent(projectId)}/challenges`,
      { method: 'POST', body: JSON.stringify({ opponentId, mode }) },
    ),
  createCheckersTeacherEvent: (projectId: string, lightPlayerId: string, darkPlayerId: string) =>
    call<{ game: { id: string; status: string; version: number } }>(
      `/api/checkers/projects/${encodeURIComponent(projectId)}/events`,
      { method: 'POST', body: JSON.stringify({ lightPlayerId, darkPlayerId }) },
    ),
  acceptCheckersChallenge: (projectId: string, gameId: string) =>
    call<{ game: { id: string; status: string; version: number } }>(
      `/api/checkers/projects/${encodeURIComponent(projectId)}/games/${encodeURIComponent(gameId)}/accept`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
  playCheckersClassMove: (
    projectId: string,
    gameId: string,
    input: { expectedVersion: number; pieceId: string; path: readonly string[] },
  ) =>
    call<{ game: { document_json: unknown; status: string; version: number; updated_at: string } }>(
      `/api/checkers/projects/${encodeURIComponent(projectId)}/games/${encodeURIComponent(gameId)}/moves`,
      { method: 'POST', body: JSON.stringify(input) },
    ),
  sendCheckersReaction: (projectId: string, gameId: string, reactionId: string) =>
    call<{ reaction: { id: string; reaction_id: string; created_at: string } }>(
      `/api/checkers/projects/${encodeURIComponent(projectId)}/games/${encodeURIComponent(gameId)}/reactions`,
      { method: 'POST', body: JSON.stringify({ reactionId }) },
    ),
  muteCheckersReactions: (projectId: string, muted: boolean) =>
    call<{ muted: boolean }>(
      `/api/checkers/projects/${encodeURIComponent(projectId)}/reactions/mute`,
      { method: 'PUT', body: JSON.stringify({ muted }) },
    ),
  reportCheckersReaction: (projectId: string, gameId: string, reactionEventId: string) =>
    call<{ reported: true }>(
      `/api/checkers/projects/${encodeURIComponent(projectId)}/games/${encodeURIComponent(gameId)}/reactions/${encodeURIComponent(reactionEventId)}/report`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
  sendCheckersTeacherFeedback: (
    projectId: string,
    studentId: string,
    feedbackId: CheckersTeacherFeedbackId,
  ) =>
    call<{ feedback: CheckersTeacherFeedback }>(
      `/api/checkers/projects/${encodeURIComponent(projectId)}/feedback`,
      { method: 'POST', body: JSON.stringify({ studentId, feedbackId }) },
    ),
  createClassroom: (
    input: {
      title: string;
      ageBand: Classroom['ageBand'];
      topicKeys: string[];
      safeModeDefault: boolean;
    },
    idempotencyKey: string,
  ) =>
    call<{ classroom: Classroom; created: boolean }>('/api/classrooms', {
      method: 'POST',
      headers: { 'idempotency-key': idempotencyKey },
      body: JSON.stringify(input),
    }),
};
