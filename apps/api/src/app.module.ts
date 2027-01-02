import { CheckersNetworkController } from './checkers-network.controller.js';
import { measureData } from './project-queue-trace.js';
import { PersonalProgressController } from './personal-progress.controller.js';
import { KnowledgeDeskController } from './knowledge-desk.controller.js';
import { PublicationCommentsController } from './publication-comments.controller.js';
import { ChessNetworkController } from './chess-network.controller.js';
import { AiImageService } from './ai-image.service.js';
import { AiPolzaService } from './ai-polza.service.js';
import { AI_POLZA_SERVICE, AdminPolzaController, AiSttController } from './ai-polza.controller.js';
import {
  AI_IMAGE_SERVICE,
  AiImageController,
  AiImageAdminController,
} from './ai-image.controller.js';
import { CrmResponsibilitiesController } from './crm-responsibilities.controller.js';
import { EmailService } from './email.service.js';
import { EmailController } from './email.controller.js';
import { PgPresentationPreferences, PresentationPreferencesUseCase } from '@asa-lab/identity';
import { PresentationPreferencesController } from './presentation-preferences.controller.js';
import { CrmUserController } from './crm-user.controller.js';
import { HttpException, Module, type DynamicModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import type pg from 'pg';
import { runSessionContextQuery } from './session-database-diagnostics.js';
import {
  AccountLoginUseCase,
  AccountManagementUseCase,
  ActiveContextUseCase,
  LoginUseCase,
  PgAccountDirectory,
  PgSessionStore,
  PgSessionV2Store,
  PgTenantLocator,
  RegisterAccountUseCase,
  SessionUseCase,
} from '@asa-lab/identity';
import { GetTeachingContextUseCase, PgTeachingContext } from '@asa-lab/organization';
import {
  CreateClassroomUseCase,
  ListClassroomsUseCase,
  PgClassroomRepository,
} from '@asa-lab/classroom';
import {
  ChangeProjectStatusUseCase,
  CreateCheckpointUseCase,
  RestoreVersionUseCase,
  ListVersionsUseCase,
  CreateProjectUseCase,
  DuplicateProjectUseCase,
  ListProjectsUseCase,
  OpenProjectUseCase,
  PgProjectRepository,
  ReadProjectSnapshotUseCase,
  RenameProjectUseCase,
  SaveDraftUseCase,
  SaveProjectSnapshotUseCase,
  SuggestProjectTitleUseCase,
  type CreatableProjectModule,
  type ModuleCatalogPort,
  type ProjectModule,
} from '@asa-lab/projects';
import {
  ChessLiveService,
  CryptoLiveIds,
  MemoryChessLiveRepository,
  PgChessLiveRepository,
  SystemLiveClock,
} from '@asa-lab/chess-live';
import type { RegisteredModule } from '@asa-lab/module-sdk';
import { AuthController } from './auth.controller.js';
import { AdminPublicProjectsController } from './admin-public-projects.controller.js';
import { PublicProjectReportsController } from './public-project-reports.controller.js';
import { PublicScratchPlayerController } from './public-scratch-player.controller.js';
import { AdminController } from './admin.controller.js';
import { AiChatController } from './ai-chat.controller.js';
import { AiAdminController } from './ai-admin.controller.js';
import { AiToolPolicyController } from './ai-tool-policy.controller.js';
import { AiChatService } from './ai-chat.service.js';
import { AiAccessController } from './ai-access.controller.js';
import { AiAccessService } from './ai-access.service.js';
import { AiAttachmentController } from './ai-attachments/controller.js';
import { AiAttachmentService } from './ai-attachments/service.js';
import { AdminLogsController } from './admin-logs.controller.js';
import { AdminLogsService } from './admin-logs.service.js';
import { ClientDiagnosticsController } from './client-diagnostics.controller.js';
import { AdminControlPlaneService } from './admin-control-plane.service.js';
import { AccountC1Controller } from './account-c1.controller.js';
import { CheckersClassroomController } from './checkers-classroom.controller.js';
import { ChessLiveController } from './chess-live.controller.js';
import { AssignmentsController } from './assignments.controller.js';
import { CoursesController } from './courses.controller.js';
import { LearningAssessmentsController } from './learning-assessments.controller.js';
import { LearningActivitiesController } from './learning-activities.controller.js';
import { LearningDirectAssignmentController } from './learning-direct-assignment.controller.js';
import { LearningNotificationsController } from './learning-notifications.controller.js';
import { ClassroomJournalController } from './classroom-journal.controller.js';
import { ClassroomParticipantsController } from './classroom-participants.controller.js';
import { ClassroomObservationController } from './classroom-observation.controller.js';
import { LearningWorkContextController } from './learning-work-context.controller.js';
import { LearningStartController } from './learning-start.controller.js';
import { LearningFileAnswersController } from './learning-file-answers.controller.js';
import { LearningEssayAttemptsController } from './learning-essay-attempts.controller.js';
import { RoboticsEvidenceController } from './robotics-evidence.controller.js';
import { LearningContentController } from './learning-content.controller.js';
import { LearningQuizAttemptsController } from './learning-quiz-attempts.controller.js';
import { LearningMediaBackfillService } from './learning-media-backfill.service.js';
import { LearningRemindersService } from './learning-reminders.service.js';
import { GalleryController } from './gallery.controller.js';
import {
  ProjectPublicationController,
  PublicProjectsController,
} from './public-projects.controller.js';
import { CollectionsController } from './collections.controller.js';
import { ClassroomsController } from './classrooms.controller.js';
import { ClassroomJoinController } from './classroom-join.controller.js';
import {
  ClassroomTeacherInvitationsController,
  ClassroomTeachersController,
} from './classroom-teachers.controller.js';
import { createRuntimeMetrics, type RuntimeMetrics } from '@asa-lab/observability';
import { HealthController } from './health.controller.js';
import { ModulesController } from './modules.controller.js';
import { ProjectsController } from './projects.controller.js';
import { ProjectDistributionController } from './project-distribution.controller.js';
import { GamesAccessController } from './games-access.controller.js';
import { gamesProjectGuard } from './games-project-guard.js';
import { BlocksRuntimeSessionController } from './blocks-runtime-session.controller.js';
import { BlocksRuntimeController } from './blocks-runtime.controller.js';
import { BlocksRuntimeSessionIssuer } from './blocks-runtime-session-issuer.js';
import { BlocksRuntimePersistenceService } from './blocks-runtime-persistence.service.js';
import { VersionController } from './version.controller.js';
import { createApiModuleRegistry } from './module-registry.js';
import { cadTemplate } from './cad-document.js';
import { SeatContextUseCase } from './seat-context.js';
import { ProjectFeedbackService } from './project-feedback.js';
import { BotChallengeService } from './bot-challenge.js';
import { BotProviderIngress, IngressProbeRegistry } from './bot-provider-ingress.js';
import type { BotProviderAuthOptions } from './bot-provider-runtime.js';
import { MaxAuthService } from './max-auth.service.js';
import { TelegramAuthService } from './telegram-auth.service.js';
import { AccountVerificationService } from './account-verification.service.js';
import { AccountVerificationGuard } from './account-verification.guard.js';
import { RefreshSessionService } from './refresh-session.service.js';
import { TOKENS } from './tokens.js';
import { ProductAnalyticsV2Controller } from './product-analytics-v2.controller.js';
import { DiagnosticsQualityController } from './diagnostics-quality.controller.js';
import { ProductAnalyticsController } from './product-analytics.controller.js';
import { ProductAnalyticsService } from './product-analytics.service.js';
import { createBlocksDraftPersistenceGuard } from './blocks-draft-composition.js';
import { validationMessage } from './validation.js';

@Module({})
export class AppModule {
  static forPool(
    pool: pg.Pool | null,
    options: {
      productAnalytics?: ProductAnalyticsService;
      acquisitionAnalytics?: ProductAnalyticsService;
      runtimeMetrics?: RuntimeMetrics;
      authProviderOptions?: Pick<BotProviderAuthOptions, 'ingress' | 'publicWebOrigins'>;
    } = {},
  ): DynamicModule {
    const unavailablePool = new Proxy({} as pg.Pool, {
      get() {
        return () => {
          throw new Error('database unavailable: APP_DATABASE_URL is not configured');
        };
      },
    });
    const requirePool = (): pg.Pool => pool ?? unavailablePool;
    // Minimal test ports keep the original query-only adapter; actual runtime
    // pools provide connect and use the supported measured context runner.
    const contextQuery =
      pool && typeof pool.connect === 'function' ? runSessionContextQuery : undefined;
    const runtimeMetrics = options.runtimeMetrics ?? createRuntimeMetrics();
    // One registry per application composition, shared only by its provider runtimes.
    // A second installation in this process must not answer this installation's probe.
    const authProviderOptions = {
      ...options.authProviderOptions,
      ingress:
        options.authProviderOptions?.ingress ??
        new BotProviderIngress({ registry: new IngressProbeRegistry() }),
    };
    const maxAuthService = new MaxAuthService(requirePool(), authProviderOptions);
    const telegramAuthService = new TelegramAuthService(requirePool(), authProviderOptions);
    const emailService = new EmailService(requirePool());
    const accountVerification = new AccountVerificationService(requirePool(), [
      maxAuthService,
      telegramAuthService,
      emailService,
    ]);
    const aiAttachmentService = new AiAttachmentService(pool);
    const aiImageService = new AiImageService(requirePool());
    const aiChatService = new AiChatService(requirePool(), {
      attachments: aiAttachmentService,
      images: aiImageService,
    });
    const aiAccessService = new AiAccessService(requirePool());
    const aiPolzaService = new AiPolzaService(requirePool());
    const productAnalytics = options.productAnalytics ?? new ProductAnalyticsService(pool);
    const moduleRegistry = createApiModuleRegistry(process.env['ASA_CAD_ENABLED'] === '1');
    const projectRepository = (): PgProjectRepository =>
      new PgProjectRepository(
        requirePool(),
        undefined,
        async (client, input) => {
          // The shared writer also handles copies. Recheck admission here so
          // duplicate cannot create a new CAD project after a pilot rollback.
          if (
            input.operation === 'create' &&
            input.moduleKey === 'cad' &&
            !moduleRegistry.getCreatable('cad')
          ) {
            throw new HttpException(
              {
                error: {
                  code: 'cad_creation_disabled',
                  message: 'Создание проектов ASA-CAD недоступно.',
                },
              },
              403,
            );
          }
          return gamesProjectGuard(client, input);
        },
        !!moduleRegistry.getCreatable('cad'),
      );
    // Health-only composition may be built without a DB. Every normal runtime
    // with APP_DATABASE_URL uses the durable RLS-protected repository.
    const persistentChessLiveRepository = pool ? new PgChessLiveRepository(pool) : null;
    const chessLiveRepository = persistentChessLiveRepository ?? new MemoryChessLiveRepository();
    const chessLiveService = new ChessLiveService(
      chessLiveRepository,
      new SystemLiveClock(),
      new CryptoLiveIds(),
    );
    const toProjectModule = (entry: RegisteredModule): ProjectModule => ({
      moduleKey: entry.manifest.moduleKey,
      defaultProjectTitlePrefix: entry.manifest.defaultProjectTitlePrefix,
      validateDocument: (value) => measureData('validate', () => validationMessage(entry, value)),
      ...(entry.provider?.validateReplacement !== undefined
        ? {
            validateReplacement: (previous: unknown, next: unknown) => {
              if (typeof entry.provider?.validateReplacement !== 'function')
                return { ok: false as const, message: 'Invalid document replacement validation' };
              const result = measureData('replace', () =>
                entry.provider!.validateReplacement!(previous, next),
              );
              if (
                result &&
                typeof result === 'object' &&
                !Array.isArray(result) &&
                result.ok === true &&
                Object.keys(result).length === 1
              )
                return { ok: true as const };
              if (
                result &&
                result.ok === false &&
                Array.isArray(result.diagnostics) &&
                result.diagnostics.every(
                  (item) =>
                    item && typeof item.message === 'string' && typeof item.code === 'string',
                )
              )
                return {
                  ok: false as const,
                  message:
                    result.diagnostics.map((item) => item.message).join('; ') ||
                    'Invalid document replacement',
                  ...(result.diagnostics[0]?.code
                    ? { reasonCode: result.diagnostics[0].code }
                    : {}),
                };
              return { ok: false as const, message: 'Invalid document replacement validation' };
            },
          }
        : {}),
      // Project Core hands back the document it just validated, so the provider
      // sees its own payload type and the validation never runs twice.
      describePreview: (document) =>
        measureData('preview', () => entry.provider?.createPreview(document) ?? null),
    });
    const projectModules: ModuleCatalogPort = {
      replacementModuleKeys: moduleRegistry
        .list()
        .map((entry) => entry.moduleKey)
        .filter((key) => moduleRegistry.get(key)?.provider?.validateReplacement !== undefined),
      get: (moduleKey) => {
        const entry = moduleRegistry.get(moduleKey);
        return entry?.provider ? toProjectModule(entry) : null;
      },
      getCreatable: (moduleKey, options) => {
        const entry = moduleRegistry.getCreatable(moduleKey);
        const provider = entry?.provider;
        if (!entry || !provider) return null;
        if (options !== undefined) {
          const template =
            moduleKey === 'cad' &&
            cadTemplate(options, (document) => provider.validate(document).ok);
          return template ? { ...toProjectModule(entry), ...template } : null;
        }
        const module: CreatableProjectModule = {
          ...toProjectModule(entry),
          createEmptyProject: () => provider.createEmptyProject(),
        };
        return module;
      },
    };

    return {
      module: AppModule,
      controllers: [
        PersonalProgressController,
        CrmUserController,
        CrmResponsibilitiesController,
        EmailController,
        ProductAnalyticsV2Controller,
        DiagnosticsQualityController,
        HealthController,
        AuthController,
        AdminController,
        AdminPublicProjectsController,
        AiChatController,
        AiAccessController,
        AiAttachmentController,
        AiImageController,
        AiImageAdminController,
        AdminPolzaController,
        AiSttController,
        AiAdminController,
        AiToolPolicyController,
        AdminLogsController,
        ClientDiagnosticsController,
        AccountC1Controller,
        PresentationPreferencesController,
        AssignmentsController,
        CoursesController,
        LearningAssessmentsController,
        LearningActivitiesController,
        LearningDirectAssignmentController,
        LearningNotificationsController,
        ClassroomJournalController,
        ClassroomParticipantsController,
        ClassroomObservationController,
        LearningWorkContextController,
        LearningStartController,
        LearningEssayAttemptsController,
        RoboticsEvidenceController,
        LearningFileAnswersController,
        LearningQuizAttemptsController,
        LearningContentController,
        GalleryController,
        ProjectPublicationController,
        PublicProjectsController,
        KnowledgeDeskController,
        PublicationCommentsController,
        PublicScratchPlayerController,
        PublicProjectReportsController,
        CollectionsController,
        ClassroomsController,
        ClassroomJoinController,
        ClassroomTeachersController,
        ClassroomTeacherInvitationsController,
        ModulesController,
        ProjectsController,
        GamesAccessController,
        ProjectDistributionController,
        BlocksRuntimeSessionController,
        BlocksRuntimeController,
        CheckersClassroomController,
        ChessLiveController,
        ChessNetworkController,
        CheckersNetworkController,
        VersionController,
        ProductAnalyticsController,
      ],
      providers: [
        { provide: APP_GUARD, useClass: AccountVerificationGuard },
        { provide: AdminLogsService, useFactory: () => new AdminLogsService() },
        LearningRemindersService,
        LearningMediaBackfillService,
        { provide: TOKENS.pool, useValue: pool },
        {
          provide: TOKENS.presentationPreferences,
          useFactory: () =>
            new PresentationPreferencesUseCase(new PgPresentationPreferences(requirePool())),
        },
        { provide: TOKENS.runtimeMetrics, useValue: runtimeMetrics },
        { provide: TOKENS.botChallengeService, useFactory: () => new BotChallengeService() },
        { provide: TOKENS.maxAuthService, useValue: maxAuthService },
        { provide: TOKENS.telegramAuthService, useValue: telegramAuthService },
        { provide: TOKENS.accountVerification, useValue: accountVerification },
        { provide: TOKENS.emailService, useValue: emailService },
        { provide: TOKENS.aiChatService, useValue: aiChatService },
        { provide: AI_IMAGE_SERVICE, useValue: aiImageService },
        { provide: AI_POLZA_SERVICE, useValue: aiPolzaService },
        { provide: TOKENS.aiAccessService, useValue: aiAccessService },
        { provide: TOKENS.aiAttachmentService, useValue: aiAttachmentService },
        { provide: TOKENS.productAnalytics, useValue: productAnalytics },
        {
          provide: TOKENS.acquisitionAnalytics,
          useValue: options.acquisitionAnalytics ?? new ProductAnalyticsService(null),
        },
        {
          provide: TOKENS.refreshSessionService,
          useFactory: () => new RefreshSessionService(requirePool()),
        },
        {
          provide: TOKENS.adminControlPlane,
          useFactory: () =>
            new AdminControlPlaneService(
              new PgAccountDirectory(requirePool()),
              requirePool(),
              runtimeMetrics,
              () => maxAuthService.adminConfig(),
            ),
        },
        { provide: TOKENS.moduleRegistry, useValue: moduleRegistry },
        { provide: TOKENS.chessLiveRepository, useValue: chessLiveRepository },
        { provide: TOKENS.chessLiveService, useValue: chessLiveService },
        {
          provide: TOKENS.loginUseCase,
          useFactory: () =>
            new LoginUseCase(
              new PgTenantLocator(requirePool()),
              new PgAccountDirectory(requirePool()),
              new PgSessionV2Store(requirePool(), contextQuery),
            ),
        },
        {
          provide: TOKENS.sessionUseCase,
          useFactory: () => new SessionUseCase(new PgSessionStore(requirePool())),
        },
        {
          provide: TOKENS.accountDirectory,
          useFactory: () => new PgAccountDirectory(requirePool()),
        },
        {
          provide: TOKENS.activeContextUseCase,
          useFactory: () =>
            new ActiveContextUseCase(
              new PgSessionV2Store(requirePool(), contextQuery),
              new PgSessionStore(requirePool()),
              new PgAccountDirectory(requirePool()),
            ),
        },
        {
          provide: TOKENS.registerAccountUseCase,
          useFactory: () => new RegisterAccountUseCase(new PgAccountDirectory(requirePool())),
        },
        {
          provide: TOKENS.accountLoginUseCase,
          useFactory: () =>
            new AccountLoginUseCase(
              new PgAccountDirectory(requirePool()),
              new PgSessionV2Store(requirePool(), contextQuery),
            ),
        },
        {
          provide: TOKENS.accountManagementUseCase,
          useFactory: () =>
            new AccountManagementUseCase(
              new PgAccountDirectory(requirePool()),
              new PgSessionV2Store(requirePool(), contextQuery),
            ),
        },
        {
          provide: TOKENS.teachingContextUseCase,
          useFactory: () => new GetTeachingContextUseCase(new PgTeachingContext(requirePool())),
        },
        {
          provide: TOKENS.createClassroomUseCase,
          useFactory: () => new CreateClassroomUseCase(new PgClassroomRepository(requirePool())),
        },
        {
          provide: TOKENS.createProjectUseCase,
          useFactory: () => new CreateProjectUseCase(projectRepository(), projectModules),
        },
        {
          provide: TOKENS.suggestProjectTitleUseCase,
          useFactory: () => new SuggestProjectTitleUseCase(projectRepository(), projectModules),
        },
        {
          provide: TOKENS.listProjectsUseCase,
          useFactory: () => new ListProjectsUseCase(projectRepository()),
        },
        {
          provide: TOKENS.openProjectUseCase,
          useFactory: () => new OpenProjectUseCase(projectRepository()),
        },
        {
          provide: TOKENS.renameProjectUseCase,
          useFactory: () => new RenameProjectUseCase(projectRepository()),
        },
        {
          provide: TOKENS.changeProjectStatusUseCase,
          useFactory: () => new ChangeProjectStatusUseCase(projectRepository()),
        },
        {
          provide: TOKENS.duplicateProjectUseCase,
          useFactory: () => new DuplicateProjectUseCase(projectRepository()),
        },
        {
          provide: TOKENS.saveDraftUseCase,
          useFactory: () =>
            new SaveDraftUseCase(
              projectRepository(),
              projectModules,
              createBlocksDraftPersistenceGuard(requirePool()),
            ),
        },
        {
          provide: TOKENS.restoreVersionUseCase,
          useFactory: () => new RestoreVersionUseCase(projectRepository()),
        },
        {
          provide: TOKENS.listVersionsUseCase,
          useFactory: () => new ListVersionsUseCase(projectRepository()),
        },
        {
          provide: TOKENS.createCheckpointUseCase,
          useFactory: () => new CreateCheckpointUseCase(projectRepository()),
        },
        {
          provide: TOKENS.saveProjectSnapshotUseCase,
          useFactory: () => new SaveProjectSnapshotUseCase(projectRepository()),
        },
        {
          provide: TOKENS.readProjectSnapshotUseCase,
          useFactory: () => new ReadProjectSnapshotUseCase(projectRepository()),
        },
        {
          provide: TOKENS.seatContextUseCase,
          useFactory: () => new SeatContextUseCase(pool),
        },
        {
          provide: TOKENS.blocksRuntimeSessionIssuer,
          useFactory: () => new BlocksRuntimeSessionIssuer(pool),
        },
        {
          provide: TOKENS.blocksRuntimePersistence,
          useFactory: (saveDraft: SaveDraftUseCase) =>
            new BlocksRuntimePersistenceService(pool, saveDraft),
          inject: [TOKENS.saveDraftUseCase],
        },
        {
          provide: TOKENS.projectFeedbackService,
          useFactory: () => new ProjectFeedbackService(pool),
        },
        {
          provide: TOKENS.listClassroomsUseCase,
          useFactory: () => new ListClassroomsUseCase(new PgClassroomRepository(requirePool())),
        },
      ],
    };
  }
}
