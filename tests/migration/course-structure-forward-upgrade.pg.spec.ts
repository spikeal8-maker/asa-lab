import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { planMigrations } from '../../tools/migrate.mjs';
import { seedTeacher } from '../portal/helpers';
import { applyIsolatedTestPlan } from './isolated-postgres-plan';

describe('Course Builder structure forward upgrade', () => {
  it('keeps existing draft, version and run data unchanged while defaulting hidden=false', async () => {
    const source = process.env['TEST_DATABASE_URL'];
    if (!source || !new URL(source).pathname.endsWith('_test'))
      throw new Error('Isolated TEST_DATABASE_URL required');
    const name = 'asa_course_structure_' + randomUUID().replaceAll('-', '') + '_test';
    if (!/^asa_course_structure_[a-f0-9]{32}_test$/.test(name))
      throw new Error('Unsafe generated test database name');
    const owner = new pg.Client({ connectionString: source });
    let databaseCreated = false;
    let pool: pg.Pool | undefined;
    try {
      await owner.connect();
      await owner.query('CREATE DATABASE "' + name + '"');
      databaseCreated = true;
      const target = new URL(source);
      target.pathname = '/' + name;
      pool = new pg.Pool({ connectionString: target.toString(), max: 3 });
      const plan = planMigrations();
      const expectedUpgradeVersions = [
        '0153',
        '0154',
        '0155',
        '0156',
        '0157',
        '0158',
        '0159',
        '0160',
        '0161',
        '0162',
        '0163',
        '0164',
        '0165',
        '0166',
        '0167',
        '0168',
        '0169',
        '0170',
        '0171',
        '0172',
        '0173',
        '0174',
        '0175',
        '0176',
        '0177',
        '0178',
        '0179',
        '0180',
        '0181',
        '0182',
        '0183',
        '0184',
        '0185',
        '0186',
        '0187',
        '0188',
        '0189',
        '0190',
        '0191',
        '0192',
        '0193',
        '0194',
        '0195',
        '0196',
        '0197',
        '0198',
        '0199',
        '0200',
        '0201', // Manual journal is part of the actual forward-upgrade path.
        '0202', // Participant settings, merits and avatars remain additive.
        '0203', // Archived roster can read protected credentials without enabling writes.
        '0204', // Participant assignment/profile/history projections remain read-only.
        '0205', // Scratch reuses bounded ProductAnalytics sessions and existing data.
        '0206', // Issued pupils remain visible to their teacher before first sign-in.
        '0207', // Immutable telemetry receipts add no historical/academic rewrites.
        '0208', // Classroom projects, event observation and unified obligation counts.
        '0209', // Explicit quick grades and versioned column metadata; pure initial reads.
        '0210', // Bind history content checks to class candidates; preserve data and caller settings.
        '0211', // Canonical manual material delivery.
        '0212', // Exact published catalogue copy.
        '0213', // Read-only canonical class rating summary; preserves all historical data.
        '0214', // Account-scoped AI Assistant settings, messages and stream status.
        '0215', // Platform-wide paid AI operation quota.
        '0216', // Nonblocking session context heartbeat; preserves expiry and authority checks.
        '0217', // Future-write diagnostic address provenance; preserves historical observations.
        '0218', // Generation-bound MAX/Telegram identities, pairing and provider availability.
        '0219', // Optional Account verification policy; preserves course and learner history.
        '0222', // Server-checked classroom games policy without historical backfill.
        '0223', // Atomic server-side game admission and project creation.
        '0224', // Canonical identity initialization for newly created classroom Seats.
        '0225', // Provider ingress/readiness receipts; preserves course and learner history.
        '0226', // StudentSeat AI admission preserves existing course and learner history.
        '0227', // AI model catalog and isolated provider credentials; preserves course and learner history.
        '0228', // Searchable AI archives and immutable answer variants preserve course and learner history.
        '0229', // Private AI attachment storage preserves existing messages, receipts and course history.
        '0230', // Read-only historical course version pins preserve published data.
        '0231', // Structured prepublish diagnostics preserve exact publication receipts.
        '0232', // Archive and assignment serialize without rewriting existing delivery.
        '0233', // Function-local participant read JIT settings preserve definitions and data.
        '0234', // Explicit immutable Public Projects publication; protects originals.
        '0235', // Exact immutable public Project copy.
        '0236',
        '0237', // Published StudentSeat heartbeat; preserve its existing migration.
        '0238', // New editorial choice migration follows StudentSeat.
        '0239', // Optional LAN Ollama with independent local admission.
        '0240', // Function-local JIT for canonical Teacher Home projection.
        '0241', // Native MAX external-only registration preserves canonical account bootstrap.
        '0242', // Local Ollama atomic attachment binding leaves Courses history unchanged.
        '0243', // Source attachment recovery for answer variants is additive.
        '0244', // Private usage journal is additive and preserves historic quota.
        '0245', // Typed admin catalog and bounded server keyset continuation.
        '0246', // Read-only retained per-user history.
        '0247', // Full typed CRM cards and exact teacher educational reads.
        '0248', // Encrypted SMTP and one-use verified Account email proof.
        '0249', // Filtered CRM aggregates/export and explicit organization class binding.
        '0250', // Exact Seat retained detail and immutable educational notes.
        '0251', // Scoped organization and exact-class responsibilities.
        '0252', // Additive Ollama Cloud credentials preserve course data.
        '0253', // Optional scoped campaign observations and factual catalog projections.
        '0254', // Free server internet evidence and bounded public weather cache.
        '0255', // Read-only administrative visibility of retained legacy publications.
        '0256', // Read-only exact-subject dashboard and canonical classroom rating.
        '0257', // Canonical draft timestamp projection repair.
        '0258', // Immutable Public Projects publication pins.
        '0259', // Private immutable-revision report intake.
        '0260', // Exact immutable Electronics public display.
        '0261', // Complete AI answers preserve existing course history.
        '0262', // Local owner-bound 30-minute generation lease.
        '0263', // Governed generation policy and retrieval.
        '0264', // Private image generation and GPU admission.
        '0265', // Native tool provenance.
        '0266', // Administrative tool-policy controls.
        '0267', // Canonical frozen mixed Course completion, additive only.
        '0268', // Additive read-only AI usage overview.
        '0269', // Exact public Scratch player and version-scoped asset reads.
        '0271', // Accepted Ollama Cloud catalog migration.
        '0272', // Accepted Ollama Cloud key pool migration.
        '0273', // Accepted ComfyUI endpoint migration.
        '0274', // Audited class/Seat distribution and immutable publication admission.
        '0275', // Global and author acquisition controls.
        '0276', // Independent providers.
        '0277', // Cloud pool provider projection.
        '0278', // Model selection policy.
        '0279', // Soft monthly token budgets.
        '0280', // Six image presets.
        '0281', // Versioned image profiles.
        '0282', // Local inference overrides preserve legacy defaults.
        '0283', // Canonical publication likes retain legacy reactions.
        '0284', // Encrypted Polza credential and bounded STT admission.
        '0285', // Existing public author name projection, immutable history preserved.
        '0286', // Bounded search retrieval settings.
        '0287', // Durable successful-publication-copy aggregate.
        '0288', // Separate authorization for published Course academic results.
        '0289', // Publication discussions and independent learner permission.
        '0290', // Comment likes, pinning and ordering.
        '0291', // Guarded Account/Seat comment avatars.
        '0292', // Public author avatars and projects-only catalog projection.
        '0293', // Catalog sorting before pagination.
        '0294', // Accepted additive games-network schema in Main.
        '0295', // Bounded document extraction with private originals.
        '0296', // Private working files and immutable revisions.
        '0297', // Polza text provider and bounded model catalogue.
        '0298', // Exact owner-bound generated-image HTML binding.
        '0299', // Selected Polza token budget catalog before publication.
        '0300', // Unreleased durable image queue follows every published canonical migration.
        '0301', // Scoped Chess presence and recipient-bound challenges.
        '0302', // Private portal invitation notifications.
        '0303', // Owner-only publication editor resolution.
        '0304', // Russian-64 network matches reuse Games identity and policy.
        '0305', // Robotics projects and authenticated module activity.
        '0306', // Robotics in the existing immutable publication catalog.
        '0307', // Robotics V2 telemetry envelopes retain fixed module and route policies.
        '0308', // Independent eight-tool controls, preserving legacy snapshots.
        '0309', // Written Course responses reuse the canonical academic chain.
        '0310', // Canonical Quiz ActivityVersion policy authority; legacy snapshots unchanged.
        '0311', // Exact Quiz Start and answer state; historical rows remain unchanged.
        '0312', // Complete eight-type Quiz Course vertical; immutable published history preserved.
        '0313', // OpenAI Responses catalog admission.
        '0314', // Polza video catalog category.
        '0315', // Polza catalog selections and dates.
        '0316', // Immutable learner file answers in class and Course assignments.
        '0317', // Event-based admin attendance and Moscow calendar day.
        '0318', // Operational overview with aligned Moscow intervals and measured activity.
        '0319', // Function-local JIT at the measured canonical read boundaries.
        '0320', // Authorized own progress summary; no identity or score writes.
        '0321', // Qualified ordinary Account admission identity, preserving retained history.
        '0322', // Learner-only group rating projection, retained Course history unchanged.
        '0323', // Project duplicate origin and copy receipt boundary (canonical main).
        '0324', // Classroom merit history and revocation read (canonical main).
        '0325', // Direct written assignments reuse the academic submission chain.
        '0326', // Allow large PDF task attachments.
        '0327', // Expand supported task attachment formats.
        '0328', // Safe Mode blocks new publications and retroactive public reads.
        '0329', // Dated journal corrections can omit a reason.
        '0330', // Aggregate AI usage and new registrations over the dashboard window.
        '0331', // Limit session revocation to the removed classroom seat.
        '0332', // Additive dashboard site activity and scoped aggregate.
        '0333', // Freeze new grading for removed classroom seats.
        '0334', // Independent local llama.cpp settings, admission and bounded history.
        '0335', // Resolve a visible classroom project to its exact submission.
        '0336', // Open one saved revision of a visible free project.
        '0337', // Effective Safe Mode in the learner's class list.
        '0338', // Exact private classroom copy provenance and distribution guards.
        '0339', // Private, exact StudentSeat publication review.
        '0340', // Project card dates, activity and scoped CRM previews.
        '0341', // Immutable ComfyUI profiles, frozen image jobs and guarded publication.
        '0342', // 0342_ai_web_retrieval.sql
        '0343', // 0343_ai_analytics.sql
        '0344', // 0344_ai_prompt_settings.sql
        '0345', // 0345_crm_account_access.sql
        '0346', // 0346_crm_activity.sql
        '0347', // 0347_crm_activity_period.sql
        '0348', // 0348_ai_artifact_limits.sql
        '0349', // 0349_crm_history.sql
        '0350', // 0350_crm_account_erasure.sql
        '0351', // 0351_games_champions.sql
        '0352', // 0352_games_rolling_scores.sql
        '0353', // 0353_games_profiles.sql
        '0354', // 0354_games_podium_honors.sql
        '0355', // 0355_games_match_honors.sql
        '0356', // 0356_games_top_ten.sql
        '0357', // 0357_teacher_course_practices.sql
        '0358', // 0358_games_schulte_profiles.sql
        '0359', // 0359_games_account_seats.sql
        '0360', // 0360_ai_polza_media.sql
        '0361', // 0361_course_author_media.sql
        '0362', // 0362_games_friend_pins.sql
        '0363', // 0363_games_avatar_honors.sql
        '0364', // 0364_games_direct_inbox.sql
        '0365', // 0365_ai_chat_media_options.sql
        '0366', // 0366_ai_media_profile_upgrade.sql
        '0367', // 0367_ai_generation_defaults.sql
        '0368', // 0368_author_lifecycle.sql
        '0369', // 0369_self_study_reading.sql
        '0370', // 0370_lesson_study.sql
        '0371', // 0371_learning_game_evidence.sql
        '0372', // 0372_robotics_evidence.sql
        '0373', // 0373_ai_generation_accounting.sql
        '0374', // 0374_study_material_version.sql
        '0375', // 0375_learning_task_media.sql
        '0376', // 0376_cad_projects.sql
        '0377', // 0377_cad_legacy_copies.sql
        '0378', // 0378_cad_document_access.sql
        '0379', // 0379_cad_project_metrics.sql
        '0380', // 0380_games_ranking_history.sql
        '0381', // 0381_games_empty_inbox.sql
        '0382', // 0382_games_teacher_scope.sql
        '0383', // 0383_games_teacher_classes.sql
        '0384', // 0384_games_pupil_seats.sql
        '0385', // 0385_learning_media_objects.sql
        '0386', // 0386_learning_media_backfill.sql
        '0387', // 0387_knowledge_public_enrollment.sql
        '0388', // 0388_knowledge_editorial.sql
        '0389', // 0389_ai_chat_checks.sql
        '0390', // 0390_games_number_memory.sql
        '0391', // 0391_knowledge_review_followup.sql
        '0392', // 0392_publication_controls.sql
        '0393', // 0393_admin_publication_cleanup.sql
        '0394', // 0394_classroom_project_gallery.sql
        '0395', // 0395_classroom_controls.sql
        '0396', // 0396_editor_activity_precision.sql
        '0397', // 0397_platform_rating_projects.sql
        '0398', // 0398_personal_rating.sql
        '0399', // 0399_knowledge_media.sql
        '0400', // 0400_knowledge_editorial_rights.sql
        '0401', // 0401_knowledge_community.sql
        '0402', // 0402_games_platform_standings.sql
      ];
      const pre153 = plan.filter((item) => Number(item.version) <= 152);
      const upgradePlan = plan.filter((item) => Number(item.version) > 152);
      expect(upgradePlan.map((item) => item.version)).toEqual(expectedUpgradeVersions);
      const bootstrap = await pool.connect();
      try {
        expect(await applyIsolatedTestPlan(bootstrap, pre153)).toBeGreaterThan(0);
      } finally {
        bootstrap.release();
      }

      const teacher = await seedTeacher(pool, 'course-structure-forward');
      const identity = await pool.query(
        'SELECT principal_id,account_id FROM legacy_user_account_links WHERE tenant_id=$1 AND user_id=$2',
        [teacher.tenantId, teacher.teacherId],
      );
      const principal = identity.rows[0].principal_id as string;
      const account = identity.rows[0].account_id as string;
      const policies = {
        attemptPolicy: { maxAttempts: 2 },
        resultSelectionPolicy: { mode: 'latest_accepted' },
        completionPolicy: { mode: 'accepted' },
        latePolicy: { mode: 'allow_until_close' },
        assessmentPolicy: { mode: 'manual' },
        feedbackReleasePolicy: { mode: 'immediate' },
      };
      const activity = (
        await pool.query(
          "SELECT * FROM learning_activity_create($1,$2,'school','private','project',$3,'Keep exact pin','completion',NULL,$4::jsonb,$5,NULL,NULL,NULL,$6)",
          [
            principal,
            teacher.tenantId,
            'Pinned forward material',
            JSON.stringify(policies),
            'electronics',
            'course-structure-forward-create',
          ],
        )
      ).rows[0];
      expect(activity.result_code).toBe('ok');
      const publishedActivity = (
        await pool.query('SELECT * FROM learning_activity_publish($1,$2,$3,1,$4)', [
          principal,
          teacher.tenantId,
          activity.activity_id,
          'course-structure-forward-activity',
        ])
      ).rows[0];
      expect(publishedActivity.result_code).toBe('ok');
      const courseId = (
        await pool.query(
          "SELECT * FROM course_save_v2($1,$2,NULL,'Forward structure course','Preserve history',NULL,'private',NULL,$3)",
          [principal, teacher.tenantId, 'course-structure-forward-course'],
        )
      ).rows[0].id as string;
      const sectionId = (
        await pool.query('SELECT section_id FROM course_outline_v3($1,$2,$3,$4) LIMIT 1', [
          courseId,
          principal,
          account,
          teacher.tenantId,
        ])
      ).rows[0].section_id as string;
      const blocks = [
        { id: 'pinned-title', type: 'heading', level: 2, text: 'Pinned block' },
        { id: 'pinned-code', type: 'code', language: 'text', text: '<safe>' },
      ];
      const lessonId = (
        await pool.query(
          "SELECT course_lesson_save_v3($1,$2,$3,NULL,'Pinned lesson',NULL,$4::jsonb,'assignment',NULL,15,$5) AS id",
          [
            principal,
            courseId,
            sectionId,
            JSON.stringify(blocks),
            publishedActivity.activity_version_id,
          ],
        )
      ).rows[0].id as string;
      const published = (
        await pool.query('SELECT * FROM course_publish($1,$2)', [principal, courseId])
      ).rows[0];
      const versionId = published.version_id as string;

      const compatibilitySample = Buffer.alloc(128, 9);
      const compatibilityTask = (
        await pool.query(
          `INSERT INTO teacher_assignments(
             tenant_id,owner_principal_id,title,module_key,
             sample_bytes,sample_content_type,visibility
           ) VALUES($1,$2,'Forward compatibility item','electronics',$3,'image/png','private')
           RETURNING id`,
          [teacher.tenantId, principal, compatibilitySample],
        )
      ).rows[0].id as string;
      await pool.query(
        'INSERT INTO course_items(course_id,assignment_id,position) VALUES($1,$2,99)',
        [courseId, compatibilityTask],
      );
      await pool.query(
        `INSERT INTO course_version_media(
           version_id,source_lesson_id,sample_bytes,content_type,content_hash
         ) VALUES($1,$2,$3,'image/png',md5(encode($3::bytea,'base64')))`,
        [versionId, lessonId, compatibilitySample],
      );

      const classroom = (
        await pool.query(
          "INSERT INTO classrooms(tenant_id,school_id,academic_period_id,title,created_by) VALUES($1,$2,$3,'Forward structure class',$4) RETURNING id",
          [teacher.tenantId, teacher.schoolId, teacher.periodId, teacher.teacherId],
        )
      ).rows[0].id as string;
      await pool.query(
        "INSERT INTO classroom_memberships(tenant_id,classroom_id,user_id,account_id,member_role) VALUES($1,$2,$3,$4,'owner')",
        [teacher.tenantId, classroom, teacher.teacherId, account],
      );
      const assigned = (
        await pool.query(
          "SELECT * FROM classroom_course_run_assign_v3($1,$2,$3,NULL,1,'whole_class','{}'::uuid[],$4)",
          [principal, classroom, courseId, 'course-structure-forward-run'],
        )
      ).rows[0];
      const runId = assigned.run_id as string;

      const draftBefore = (
        await pool.query(
          'SELECT section.id AS section_id,lesson.id AS lesson_id,lesson.blocks,lesson.learning_activity_version_id FROM course_sections section JOIN course_lessons lesson ON lesson.section_id=section.id WHERE section.id=$1 AND lesson.id=$2',
          [sectionId, lessonId],
        )
      ).rows[0];
      const versionBefore = (
        await pool.query('SELECT id,outline,content_hash FROM course_versions WHERE id=$1', [
          versionId,
        ])
      ).rows[0];
      const runBefore = (
        await pool.query(
          'SELECT id,source_section_id,source_lesson_id,blocks FROM classroom_course_run_lessons WHERE run_id=$1 ORDER BY id',
          [runId],
        )
      ).rows;
      const activityRunsBefore = (
        await pool.query(
          'SELECT source_course_lesson_id,learning_activity_version_id FROM activity_runs WHERE source_course_run_id=$1 ORDER BY source_course_lesson_id',
          [runId],
        )
      ).rows;

      const seatId = (
        await pool.query(
          `INSERT INTO classroom_student_seats
             (tenant_id,classroom_id,display_label,login_handle,normalized_login_handle,
              safe_mode,status,created_by)
           VALUES ($1,$2,'Forward legacy learner','course-forward-legacy',
                   'course-forward-legacy',true,'active',$3) RETURNING id`,
          [teacher.tenantId, classroom, teacher.teacherId],
        )
      ).rows[0].id as string;
      const seatPrincipal = (
        await pool.query('SELECT id FROM principals WHERE seat_id=$1', [seatId])
      ).rows[0].id as string;
      const legacyProject = (
        await pool.query(
          `INSERT INTO projects (tenant_id,project_scope,module_key,title,owner_principal_id)
           VALUES ($1,'personal','electronics','Forward legacy work',$2) RETURNING id`,
          [teacher.tenantId, seatPrincipal],
        )
      ).rows[0].id as string;
      const legacyTask = (
        await pool.query(
          `INSERT INTO teacher_assignments
             (tenant_id,owner_principal_id,title,module_key,visibility)
           VALUES ($1,$2,'Forward legacy task','electronics','private') RETURNING id`,
          [teacher.tenantId, principal],
        )
      ).rows[0].id as string;
      const legacyHandout = (
        await pool.query(
          `INSERT INTO classroom_assignments
             (tenant_id,classroom_id,assignment_id,status,created_by)
           VALUES ($1,$2,$3,'open',$4) RETURNING id`,
          [teacher.tenantId, classroom, legacyTask, teacher.teacherId],
        )
      ).rows[0].id as string;
      const legacyWork = (
        await pool.query(
          `INSERT INTO classroom_assignment_work
             (tenant_id,assignment_id,seat_id,project_id)
           VALUES ($1,$2,$3,$4) RETURNING id`,
          [teacher.tenantId, legacyHandout, seatId, legacyProject],
        )
      ).rows[0].id as string;
      const sourceRun = (
        await pool.query(
          `SELECT classroom_id,source_classroom_assignment_id,learning_activity_version_id
             FROM activity_runs WHERE source_course_run_id=$1 ORDER BY id LIMIT 1`,
          [runId],
        )
      ).rows[0];
      const legacyAttemptId = (
        await pool.query(
          `INSERT INTO learning_attempts
             (tenant_id,classroom_id,classroom_assignment_id,learning_activity_version_id,
              seat_id,attempt_number,state)
           VALUES ($1,$2,$3,$4,$5,1,'closed') RETURNING id`,
          [
            teacher.tenantId,
            sourceRun.classroom_id,
            sourceRun.source_classroom_assignment_id,
            sourceRun.learning_activity_version_id,
            seatId,
          ],
        )
      ).rows[0].id as string;
      const legacyAttemptBefore = (
        await pool.query('SELECT * FROM learning_attempts WHERE id=$1', [legacyAttemptId])
      ).rows[0];

      const courseItemsBefore = (
        await pool.query(
          'SELECT course_id,assignment_id,position,created_at FROM course_items WHERE course_id=$1 ORDER BY assignment_id',
          [courseId],
        )
      ).rows;
      const versionMediaBefore = (
        await pool.query(
          'SELECT version_id,source_lesson_id,sample_bytes,content_type,content_hash FROM course_version_media WHERE version_id=$1 ORDER BY source_lesson_id',
          [versionId],
        )
      ).rows;

      const upgrade = await pool.connect();
      try {
        const post191Versions = expectedUpgradeVersions.filter((version) => Number(version) > 191);
        expect(
          await applyIsolatedTestPlan(
            upgrade,
            plan.filter((item) => Number(item.version) <= 191),
          ),
        ).toBe(expectedUpgradeVersions.length - post191Versions.length);
        const post210Versions = expectedUpgradeVersions.filter((version) => Number(version) > 210);
        expect(post210Versions).toEqual([
          '0211',
          '0212',
          '0213',
          '0214',
          '0215',
          '0216',
          '0217',
          '0218',
          '0219',
          '0222',
          '0223',
          '0224',
          '0225',
          '0226',
          '0227',
          '0228',
          '0229',
          '0230',
          '0231',
          '0232',
          '0233',
          '0234',
          '0235',
          '0236',
          '0237', // Published StudentSeat heartbeat.
          '0238', // Additive Public Projects editorial choice.
          '0239', // Optional LAN Ollama with independent local admission.
          '0240', // Function-local JIT for canonical Teacher Home projection.
          '0241', // Native MAX external-only registration preserves canonical account bootstrap.
          '0242', // Independent local model attachment binding.
          '0243', // Immutable source attachment recovery.
          '0244', // Current-only AI usage admissions.
          '0245', // Typed admin catalog and bounded server keyset continuation.
          '0246', // Read-only retained per-user history.
          '0247', // Full typed CRM cards and exact teacher educational reads.
          '0248', // Encrypted SMTP and one-use verified Account email proof.
          '0249', // Filtered CRM aggregates/export and explicit organization class binding.
          '0250', // Exact Seat retained detail and immutable educational notes.
          '0251', // Scoped organization and exact-class responsibilities.
          '0252', // Additive Ollama Cloud credentials preserve course data.
          '0253', // Optional scoped campaign observations and factual catalog projections.
          '0254', // Free server internet evidence and bounded public weather cache.
          '0255', // Read-only administrative visibility of retained legacy publications.
          '0256', // Read-only exact-subject dashboard and canonical classroom rating.
          '0257', // Canonical draft timestamp projection repair.
          '0258', // Immutable Public Projects publication pins.
          '0259', // Private immutable-revision report intake.
          '0260', // Exact immutable Electronics public display.
          '0261', // Complete AI answers preserve existing course history.
          '0262', // Local owner-bound 30-minute generation lease.
          '0263', // Governed generation policy and retrieval.
          '0264', // Private image generation and GPU admission.
          '0265', // Native tool provenance.
          '0266', // Administrative tool-policy controls.
          '0267', // Course completion formula from exact frozen lesson practices.
          '0268', // Additive read-only AI usage overview.
          '0269', // Exact public Scratch player and version-scoped asset reads.
          '0271', // Accepted Ollama Cloud catalog migration.
          '0272', // Accepted Ollama Cloud key pool migration.
          '0273', // Accepted ComfyUI endpoint migration.
          '0274', // Audited class/Seat distribution and immutable publication admission.
          '0275', // Global and author acquisition controls.
          '0276', // Independent providers.
          '0277', // Cloud pool provider projection.
          '0278', // Model selection policy.
          '0279', // Soft monthly token budgets.
          '0280', // Six image presets.
          '0281', // Versioned image profiles.
          '0282', // Local inference overrides preserve legacy defaults.
          '0283', // Canonical publication likes retain legacy reactions.
          '0284', // Encrypted Polza credential and bounded STT admission.
          '0285', // Existing public author name projection, immutable history preserved.
          '0286', // Bounded search retrieval settings.
          '0287', // Durable successful-publication-copy aggregate.
          '0288', // Exact academic-result authorization independent of Project files.
          '0289', // Publication discussions and independent learner permission.
          '0290', // Comment likes, pinning and ordering.
          '0291', // Guarded Account/Seat comment avatars.
          '0292', // Public author avatars and projects-only catalog projection.
          '0293', // Catalog sorting before pagination.
          '0294', // Accepted additive games-network schema in Main.
          '0295', // Bounded document extraction with private originals.
          '0296', // Private working files and immutable revisions.
          '0297', // Polza text provider and bounded model catalogue.
          '0298', // Exact owner-bound generated-image HTML binding.
          '0299', // Selected Polza token budget catalog before publication.
          '0300', // Unreleased durable image queue follows every published canonical migration.
          '0301', // Scoped Chess presence and recipient-bound challenges.
          '0302', // Private portal invitation notifications.
          '0303', // Owner-only publication editor resolution.
          '0304', // Russian-64 network matches reuse Games identity and policy.
          '0305', // Robotics projects and authenticated module activity.
          '0306', // Robotics in the existing immutable publication catalog.
          '0307', // Robotics V2 telemetry envelopes retain fixed module and route policies.
          '0308', // Independent eight-tool controls, preserving legacy snapshots.
          '0309', // Written Course responses reuse the canonical academic chain.
          '0310', // Canonical Quiz ActivityVersion policy authority; legacy snapshots unchanged.
          '0311', // Exact Quiz Start and answer state; historical rows remain unchanged.
          '0312', // Complete eight-type Quiz Course vertical; immutable published history preserved.
          '0313', // OpenAI Responses catalog admission.
          '0314', // Polza video catalog category.
          '0315', // Polza catalog selections and dates.
          '0316', // Immutable learner file answers in class and Course assignments.
          '0317', // Event-based admin attendance and Moscow calendar day.
          '0318', // Operational overview with aligned Moscow intervals and measured activity.
          '0319', // Function-local JIT at the measured canonical read boundaries.
          '0320', // Authorized own progress summary; no identity or score writes.
          '0321', // Qualified ordinary Account admission identity, preserving retained history.
          '0322', // Authorized learner-only group pages; retained Course history unchanged.
          '0323', // Project duplicate origin and copy receipt boundary (canonical main).
          '0324', // Classroom merit history and revocation read (canonical main).
          '0325', // Direct written assignments reuse the academic submission chain.
          '0326', // Allow large PDF task attachments.
          '0327', // Expand supported task attachment formats.
          '0328', // Safe Mode blocks new publications and retroactive public reads.
          '0329', // Dated journal corrections can omit a reason.
          '0330', // Aggregate AI usage and new registrations over the dashboard window.
          '0331', // Limit session revocation to the removed classroom seat.
          '0332', // Additive dashboard site activity and scoped aggregate.
          '0333', // Freeze new grading for removed classroom seats.
          '0334', // Independent local llama.cpp settings, admission and bounded history.
          '0335', // Resolve a visible classroom project to its exact submission.
          '0336', // Open one saved revision of a visible free project.
          '0337', // Effective Safe Mode in the learner's class list.
          '0338', // Exact private classroom copy provenance and distribution guards.
          '0339', // Private, exact StudentSeat publication review.
          '0340', // Project card dates, activity and scoped CRM previews.
          '0341', // Immutable ComfyUI profiles, frozen image jobs and guarded publication.
          '0342', // 0342_ai_web_retrieval.sql
          '0343', // 0343_ai_analytics.sql
          '0344', // 0344_ai_prompt_settings.sql
          '0345', // 0345_crm_account_access.sql
          '0346', // 0346_crm_activity.sql
          '0347', // 0347_crm_activity_period.sql
          '0348', // 0348_ai_artifact_limits.sql
          '0349', // 0349_crm_history.sql
          '0350', // 0350_crm_account_erasure.sql
          '0351', // 0351_games_champions.sql
          '0352', // 0352_games_rolling_scores.sql
          '0353', // 0353_games_profiles.sql
          '0354', // 0354_games_podium_honors.sql
          '0355', // 0355_games_match_honors.sql
          '0356', // 0356_games_top_ten.sql
          '0357', // 0357_teacher_course_practices.sql
          '0358', // 0358_games_schulte_profiles.sql
          '0359', // 0359_games_account_seats.sql
          '0360', // 0360_ai_polza_media.sql
          '0361', // 0361_course_author_media.sql
          '0362', // 0362_games_friend_pins.sql
          '0363', // 0363_games_avatar_honors.sql
          '0364', // 0364_games_direct_inbox.sql
          '0365', // 0365_ai_chat_media_options.sql
          '0366', // 0366_ai_media_profile_upgrade.sql
          '0367', // 0367_ai_generation_defaults.sql
          '0368', // 0368_author_lifecycle.sql
          '0369', // 0369_self_study_reading.sql
          '0370', // 0370_lesson_study.sql
          '0371', // 0371_learning_game_evidence.sql
          '0372', // 0372_robotics_evidence.sql
          '0373', // 0373_ai_generation_accounting.sql
          '0374', // 0374_study_material_version.sql
          '0375', // 0375_learning_task_media.sql
          '0376', // 0376_cad_projects.sql
          '0377', // 0377_cad_legacy_copies.sql
          '0378', // 0378_cad_document_access.sql
          '0379', // 0379_cad_project_metrics.sql
          '0380', // 0380_games_ranking_history.sql
          '0381', // 0381_games_empty_inbox.sql
          '0382', // 0382_games_teacher_scope.sql
          '0383', // 0383_games_teacher_classes.sql
          '0384', // 0384_games_pupil_seats.sql
          '0385', // 0385_learning_media_objects.sql
          '0386', // 0386_learning_media_backfill.sql
          '0387', // 0387_knowledge_public_enrollment.sql
          '0388', // 0388_knowledge_editorial.sql
          '0389', // 0389_ai_chat_checks.sql
          '0390', // 0390_games_number_memory.sql
          '0391', // 0391_knowledge_review_followup.sql
          '0392', // 0392_publication_controls.sql
          '0393', // 0393_admin_publication_cleanup.sql
          '0394', // 0394_classroom_project_gallery.sql
          '0395', // 0395_classroom_controls.sql
          '0396', // 0396_editor_activity_precision.sql
          '0397', // 0397_platform_rating_projects.sql
          '0398', // 0398_personal_rating.sql
          '0399', // 0399_knowledge_media.sql
          '0400', // 0400_knowledge_editorial_rights.sql
          '0401', // 0401_knowledge_community.sql
          '0402', // 0402_games_platform_standings.sql
        ]);
        expect(
          await applyIsolatedTestPlan(
            upgrade,
            plan.filter((item) => Number(item.version) <= 210),
          ),
        ).toBe(post191Versions.length - post210Versions.length);
        expect(await applyIsolatedTestPlan(upgrade, plan)).toBe(post210Versions.length);
        expect(await applyIsolatedTestPlan(upgrade, plan)).toBe(0);
      } finally {
        upgrade.release();
      }
      expect(
        (await pool.query('SELECT count(*)::int AS count FROM learning_project_origins')).rows[0]
          .count,
      ).toBe(0);
      expect(
        (
          await pool.query(
            `SELECT project_tenant_id,school_tenant_id,source_work_id
               FROM learning_legacy_project_origins WHERE project_id=$1`,
            [legacyProject],
          )
        ).rows[0],
      ).toEqual({
        project_tenant_id: teacher.tenantId,
        school_tenant_id: teacher.tenantId,
        source_work_id: legacyWork,
      });
      expect(
        (
          await pool.query('SELECT teacher_assignment_hand_out($1,$2,$3,false,NULL) AS ok', [
            principal,
            legacyTask,
            classroom,
          ])
        ).rows[0].ok,
      ).toBe(true);
      expect(
        (
          await pool.query(
            'SELECT count(*)::int AS count FROM classroom_assignment_work WHERE project_id=$1',
            [legacyProject],
          )
        ).rows[0].count,
      ).toBe(0);
      await expect(
        pool.query("UPDATE projects SET status='archived' WHERE id=$1", [legacyProject]),
      ).rejects.toMatchObject({ code: 'P5L01' });
      expect(
        (await pool.query('SELECT * FROM learning_attempts WHERE id=$1', [legacyAttemptId]))
          .rows[0],
      ).toEqual({ ...legacyAttemptBefore, expires_at: null });
      expect(
        (
          await pool.query(`SELECT
        (SELECT count(*) FROM quiz_attempt_states) AS states,
        (SELECT count(*) FROM quiz_attempt_start_receipts) AS receipts`)
        ).rows[0],
      ).toEqual({ states: '0', receipts: '0' });

      const draftAfter = (
        await pool.query(
          'SELECT section.id AS section_id,section.hidden AS section_hidden,lesson.id AS lesson_id,lesson.hidden AS lesson_hidden,lesson.blocks,lesson.learning_activity_version_id FROM course_sections section JOIN course_lessons lesson ON lesson.section_id=section.id WHERE section.id=$1 AND lesson.id=$2',
          [sectionId, lessonId],
        )
      ).rows[0];
      expect(draftAfter).toEqual({ ...draftBefore, section_hidden: false, lesson_hidden: false });
      expect(
        (
          await pool.query('SELECT id,outline,content_hash FROM course_versions WHERE id=$1', [
            versionId,
          ])
        ).rows[0],
      ).toEqual(versionBefore);
      expect(
        (
          await pool.query(
            'SELECT id,source_section_id,source_lesson_id,blocks FROM classroom_course_run_lessons WHERE run_id=$1 ORDER BY id',
            [runId],
          )
        ).rows,
      ).toEqual(runBefore);
      expect(
        (
          await pool.query(
            'SELECT source_course_lesson_id,source_course_block_id,learning_activity_version_id FROM activity_runs WHERE source_course_run_id=$1 ORDER BY source_course_lesson_id',
            [runId],
          )
        ).rows,
      ).toEqual(
        activityRunsBefore.map((row) => ({
          ...row,
          source_course_block_id: null,
        })),
      );

      expect(
        (
          await pool.query(
            'SELECT course_id,assignment_id,position,created_at FROM course_items WHERE course_id=$1 ORDER BY assignment_id',
            [courseId],
          )
        ).rows,
      ).toEqual(courseItemsBefore);
      expect(
        (
          await pool.query(
            'SELECT version_id,source_lesson_id,sample_bytes,content_type,content_hash FROM course_version_media WHERE version_id=$1 ORDER BY source_lesson_id',
            [versionId],
          )
        ).rows,
      ).toEqual(versionMediaBefore);
    } finally {
      await pool?.end();
      if (databaseCreated) await owner.query('DROP DATABASE "' + name + '"');
      await owner.end();
    }
  }, 30_000);
});
