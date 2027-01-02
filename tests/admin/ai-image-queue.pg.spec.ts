import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyPlan, planMigrations } from '../../tools/migrate.mjs';
import { AiImageService } from '../../apps/api/src/ai-image.service';
import type { ComfyImageRecovery, ComfyImageTransport } from '../../apps/api/src/ai-image-comfyui';
import { WorkingFileStore } from '../../apps/api/src/ai-working-files';
import { aiTextFixture } from './ai-text-history.contract';
import { fixtureGenerationSql } from './ai-model-policy.fixture';
import {
  builtinImageProfile,
  canonicalProfileDefinition,
} from '../../apps/api/src/ai-image-profiles';

let admin: pg.Pool, runtime: pg.Pool;
let legacyBefore: unknown, legacyAfter: unknown;
let installedLedgerBefore: unknown[], installedLedgerAfter: unknown[];
let profileUpgradeBefore: unknown, profileUpgradeAfter: unknown;
let profileLedgerBefore: unknown[], profileLedgerAfter: unknown[];
const schoolPendingFiles = [
  '0287_publication_copy_counts.sql',
  '0288_learning_course_academic_result_access.sql',
  '0289_publication_comments.sql',
  '0290_publication_discussion_reactions.sql',
  '0291_publication_comment_avatars.sql',
  '0292_publication_author_catalog.sql',
  '0293_public_projects_catalog_sort.sql',
  '0294_games_chess_network.sql',
  '0295_ai_document_inputs.sql',
  '0296_ai_working_files.sql',
  '0297_ai_polza_text_provider.sql',
  '0298_ai_image_file_binding.sql',
  '0299_ai_polza_token_budget_catalog.sql',
  '0300_ai_image_durable_queue.sql',
  '0301_games_chess_lobby.sql',
  '0302_games_chess_notifications.sql',
  '0303_publication_owner_editor.sql',
  '0304_games_checkers_network.sql',
  '0305_robotics_projects.sql',
  '0306_robotics_publications.sql',
  '0307_robotics_telemetry_v2.sql',
  '0308_ai_eight_tool_registry.sql',
  '0309_learning_essay_course_runtime.sql',
  '0310_learning_quiz_policy_authority.sql',
  '0311_learning_quiz_attempt_state.sql',
  '0312_learning_quiz_complete_course.sql',
  '0313_ai_openai_chat_catalog.sql',
  '0314_ai_polza_video_catalog.sql',
  '0315_ai_polza_catalog_selection.sql',
  '0316_learning_file_answers.sql',
  '0317_admin_dashboard_attendance.sql',
  '0318_admin_operational_overview.sql',
  '0319_canonical_read_boundaries_jit.sql',
  '0320_personal_progress_summary.sql',
  '0321_account_join_learner_identity.sql',
  '0322_student_group_rating.sql',
  '0323_project_duplicate_origin.sql',
  '0324_classroom_merit_history.sql',
  '0325_learning_direct_essay.sql',
  '0326_learning_large_task_pdf.sql',
  '0327_learning_task_attachment_formats.sql',
  '0328_classroom_gallery_publish_safe_mode.sql',
  '0329_classroom_journal_optional_correction_reason.sql',
  '0330_admin_ai_dashboard_usage.sql',
  '0331_classroom_seat_scoped_session_revoke.sql',
  '0332_admin_site_activity.sql',
  '0333_classroom_removed_assessment_read_only.sql',
  '0334_ai_llamacpp_local.sql',
  '0335_classroom_project_review_target.sql',
  '0336_classroom_free_project_preview.sql',
  '0337_classroom_account_protection_status.sql',
  '0338_classroom_teacher_private_copy.sql',
  '0339_student_project_publication_approval.sql',
  '0340_project_card_metadata.sql',
  '0341_ai_image_profiles.sql',
  '0342_ai_web_retrieval.sql',
  '0343_ai_analytics.sql',
  '0344_ai_prompt_settings.sql',
  '0345_crm_account_access.sql',
  '0346_crm_activity.sql',
  '0347_crm_activity_period.sql',
  '0348_ai_artifact_limits.sql',
  '0349_crm_history.sql',
  '0350_crm_account_erasure.sql',
  '0351_games_champions.sql',
  '0352_games_rolling_scores.sql',
  '0353_games_profiles.sql',
  '0354_games_podium_honors.sql',
  '0355_games_match_honors.sql',
  '0356_games_top_ten.sql',
  '0357_teacher_course_practices.sql',
  '0358_games_schulte_profiles.sql',
  '0359_games_account_seats.sql',
  '0360_ai_polza_media.sql',
  '0361_course_author_media.sql',
  '0362_games_friend_pins.sql',
  '0363_games_avatar_honors.sql',
  '0364_games_direct_inbox.sql',
  '0365_ai_chat_media_options.sql',
  '0366_ai_media_profile_upgrade.sql',
  '0367_ai_generation_defaults.sql',
  '0368_author_lifecycle.sql',
  '0369_self_study_reading.sql',
  '0370_lesson_study.sql',
  '0371_learning_game_evidence.sql',
  '0372_robotics_evidence.sql',
  '0373_ai_generation_accounting.sql',
  '0374_study_material_version.sql',
  '0375_learning_task_media.sql',
  '0376_cad_projects.sql',
  '0377_cad_legacy_copies.sql',
  '0378_cad_document_access.sql',
  '0379_cad_project_metrics.sql',
  '0380_games_ranking_history.sql',
  '0381_games_empty_inbox.sql',
  '0382_games_teacher_scope.sql',
  '0383_games_teacher_classes.sql',
  '0384_games_pupil_seats.sql',
  '0385_learning_media_objects.sql',
  '0386_learning_media_backfill.sql',
  '0387_knowledge_public_enrollment.sql',
  '0388_knowledge_editorial.sql',
  '0389_ai_chat_checks.sql',
  '0390_games_number_memory.sql',
  '0391_knowledge_review_followup.sql',
  '0392_publication_controls.sql',
  '0393_admin_publication_cleanup.sql',
  '0394_classroom_project_gallery.sql',
  '0395_classroom_controls.sql',
  '0396_editor_activity_precision.sql',
  '0397_platform_rating_projects.sql',
  '0398_personal_rating.sql',
  '0399_knowledge_media.sql',
  '0400_knowledge_editorial_rights.sql',
  '0401_knowledge_community.sql',
  '0402_games_platform_standings.sql',
];
// Published canonical SQL and the unchanged, renumbered unreleased queue SQL.
// Normalize checkout line endings only; never permit an alternate DB checksum.
const canonicalSqlDigests = {
  '0289': '01bafc7722d6e904462211c9cc4c5d00bccd140f23c216b8825698d08f2e06d7',
  '0290': 'f0ca6f9a9d15c6cff52005f18dcb160559ef251b82f27f5a1e7a2351bd13d165',
  '0291': 'f90e4584f6055d0f0be89a04de826e14738cc83fb967b067bc50700e33aa98e7',
  '0292': 'fd615abbc8445fb3f5bfa4a5c6654127f59b2fd20449df533a64345ab946faaa',
  '0293': '31fde2d6f1f29ef4709ff5767426f5ef2cc802e41753cbe19983e4343fbe1891',
  '0294': '04bdaf9176c814494b4d136e228b3d2e83d033a371ee3a8c82dc1be9ac01f129',
  '0295': '9ac5de8c47d85a11c2913308ec08a607b6bd70a09ab8601c955976b1251f620e',
  '0296': '25c78c0b59acfe665b1d5f930f110198fc68b0f14904c724db0fe3f354ee50d3',
  '0297': '0e0176431307c6d67751a601b292570c470fdd1a536535b8b4e737c33c3b77f0',
  '0298': 'c42c970943bf6b89fcd341cd656bf1b36d1ed4114b27d72719c15ee5fe394a30',
  '0299': '12b080915d4808056f4ba5d9995631aa6c93f41d2c37c3b314621090400b1fac',
  '0300': '0ea57787d707326f9222fb906bc7d826a91d417c3efdeeb6251c6a3156b6cd26',
  '0301': 'f64f992a4b6f0d98a9e7e33666e7c67083c4ff274a0780311159ae6ac84514f2',
  '0302': '43fb00c4ee7cdff378ffcaa1acd803a2b312eabc9d3211181c23bd238ba05a6d',
  '0303': '92818d6ea4dff20e5201e7e4e228678067048155714c89ce9d6f3270792bf60c',
  '0304': 'ecb1283c5adea892895b540f2e04d75a74ab51c54660110bf5a8269f56b3279d',
  '0305': 'd706c3eaa79a7b3ce24824c507fa27ff524d9fcd9a0bb49eea1d6ee7410750bb',
  '0306': '7c88a610329dc61030dc2155ffc33cf573062f18425044173026e67723737f11',
  '0307': '3ea56361e766b572a5e83b4bce8d68ac90e3b82b92c79eabe6750619b8e71779',
  '0308': '85722956cf9ec5aa183e8b710f720c7f2356d761bc47466f756b87f8358bbf9a',
  '0309': '6405134e5c9e0d0b3302bf8c16afc53cfeb75bf719e0f974aa3903d80cb80d9d',
  '0310': '85b4df00292bc47058616fe20054301a8a533a5ae3474daf8dbd3edc951fed39',
  '0311': '5e403c898d14656a35a8d52cc8b9c47357de0b8c1ef5e5072affc2c93bcb5421',
  '0312': 'fb93b9453e0127d94843feb45abf8371437eee0b0421ceb34323171bc5a1825b',
  '0316': '4e63b37b20a09b4e0b2eba6e96140de1b2372febae7490cbf21ee505c7ec78c9',
  '0317': 'c7efd322f7acf5567b85f1035b2e55a27842134fa3d487ff20be2d06ad90b99e',
  '0318': 'e834b0e84327aaf2d53951bc54e2fb0a628abc31cc332af9926f2d0c966c3d5d',
  '0324': 'e74f1664543474be7613d3fb777caa3b3d1bfdcc4916040174a38d69b487fda4',
  '0328': 'e3635eaf128e48385f771ce85710afc2d6e0e7340f0cc59427c603ddcd60681d',
  '0329': 'ddc0cc6d86bac18082e8454fd37975dbc6528c3878aebeedc02fb714614c3e9d',
  '0330': '3199e0635ac4b9a71260e3f5db86f399c84ef6a1039e0cf758951447090107d2',
  '0331': '37244b5a7bbaca3535e37695e6fb216b9d78058b00bb2c0de22defd9bb9d3114',
  '0332': '9cd6fcac8b83e12ca82151e310d827ccced774f8f4115c38441b8a90a184ea19',
  '0333': '0267f24afc0126f8101ff7b15f178064244606e67c18af3d9428a8c0f8f796fa',
  '0334': '25b478efea2a05a0fb682dc05605a4863f066ad6412b6b1af333690dfac4ffb7',
  '0335': '5d5a87000fce9a0dd440193d22814b420b070f3f52f771074ae2ddd0067ac57f',
  '0336': 'bfc1b047e9f89bb129b59c06897c44b9a5f3212bf7d737c17636367ceb3f85d7',
  '0337': '04bac6e1df19121b8045c423e338a600b08dd73f47ff900f3b95deb5963990e3',
};
const beginSql = 'SELECT ai_image_begin($1,$2,$3,$4,768,$5,42,$6,$7,$8) AS value';
const transport = {
  readiness: vi.fn(async () => ({ ready: true, reason: null })),
  dispatch: vi.fn<ComfyImageTransport['dispatch']>(async () => undefined),
  recover: vi.fn<() => Promise<ComfyImageRecovery>>(async () => ({ state: 'missing' })),
  cancelPending: vi.fn(async () => false),
};
const blobs = {
  putImmutable: vi.fn(async () => undefined),
  verify: vi.fn(async () => false),
  read: vi.fn(async () => null),
  remove: vi.fn(async () => true),
};
const service = () => new AiImageService(runtime, { transport, blobs, maintenance: false });
async function owner() {
  const a = (
    await admin.query(
      "INSERT INTO accounts(email,password_hash,birth_date,country) VALUES($1,'synthetic','1990-01-01','RU') RETURNING id",
      [randomUUID() + '@example.test'],
    )
  ).rows[0].id;
  await admin.query(
    "INSERT INTO profiles(account_id,username,display_name) VALUES($1,$2,'Synthetic pupil')",
    [a, randomUUID()],
  );
  const id = (
    await admin.query("INSERT INTO principals(kind,account_id) VALUES('account',$1) RETURNING id", [
      a,
    ])
  ).rows[0].id as string;
  const thread = (await runtime.query('SELECT ai_chat_create($1) AS id', [id])).rows[0]
    .id as string;
  return { id, thread };
}
async function begin(
  actor: Awaited<ReturnType<typeof owner>>,
  request = randomUUID(),
  text = 'Synthetic image',
) {
  const provider = randomUUID();
  return (
    await runtime.query(beginSql, [
      actor.id,
      actor.thread,
      request,
      text,
      provider,
      true,
      'a'.repeat(64),
      'flux2-klein-4b-v1',
    ])
  ).rows[0].value;
}
async function dispatch(
  actor: Awaited<ReturnType<typeof owner>>,
  request: string,
  client: pg.Pool | pg.PoolClient = runtime,
) {
  return (await client.query('SELECT ai_image_dispatch($1,$2) AS value', [actor.id, request]))
    .rows[0].value as boolean;
}
async function claim(client: pg.Pool | pg.PoolClient = runtime) {
  return (await client.query('SELECT ai_image_claim($1) AS value', [randomUUID()])).rows[0].value;
}
async function failKnown(actor: Awaited<ReturnType<typeof owner>>, request: string) {
  await admin.query('UPDATE ai_image_jobs SET lease_until=NULL WHERE request_id=$1', [request]);
  const j = await claim();
  expect(j.request_id).toBe(request);
  expect(
    (
      await runtime.query(
        "SELECT ai_image_transition($1,$2,$3,'failed',NULL,NULL,'ai_image_provider_failed') AS value",
        [actor.id, request, j.lease_id],
      )
    ).rows[0].value,
  ).toBe(true);
}
async function upgradeProfileSnapshot(client: pg.PoolClient, upgraded: boolean) {
  const jobFields = upgraded
    ? "-ARRAY['profile_snapshot','profile_name','endpoint_revision','endpoint_fingerprint','purpose','request_profile','request_schema']"
    : '';
  const intentFields = upgraded
    ? "-ARRAY['image_recipe','image_profile_digest','image_admission_context']"
    : '';
  const settingFields = upgraded ? "-'profile_registry_revision'" : '';
  return (
    await client.query(`SELECT jsonb_build_object(
    'jobs',(SELECT jsonb_agg(to_jsonb(j)${jobFields} ORDER BY j.request_id) FROM ai_image_jobs j),
    'native',(SELECT jsonb_agg(to_jsonb(r) ORDER BY r.parent_request_id) FROM ai_tool_image_receipts r),
    'intents',(SELECT jsonb_agg(to_jsonb(r)${intentFields} ORDER BY r.request_id) FROM ai_tool_request_receipts r),
    'settings',(SELECT to_jsonb(c)${settingFields} FROM ai_image_settings c),
    'quota',(SELECT jsonb_agg(to_jsonb(q) ORDER BY q.request_id) FROM ai_assistant_request_quota q),
    'usage',(SELECT jsonb_agg(to_jsonb(u) ORDER BY u.request_id) FROM ai_usage_journal u)) AS value`)
  ).rows[0].value;
}

async function platformOwner() {
  const actor = await owner();
  await admin.query(
    "INSERT INTO capability_grants(account_id,capability,state,policy_version,granted_by) SELECT account_id,'platform_admin','verified','admin-stage-a-2026-08','admin' FROM principals WHERE id=$1",
    [actor.id],
  );
  return actor;
}
async function profileContext(
  actor: string,
  recipe = 'sdxl-base-1.0@1',
  origin = 'http://127.0.0.1:18188',
) {
  const fingerprint = createHash('sha256').update(origin).digest('hex');
  const state = (
    await runtime.query('SELECT ai_image_profiles_state($1,NULL,$2::varchar) AS value', [
      actor,
      fingerprint,
    ])
  ).rows[0].value;
  const profile = state.profiles.find(
    (entry: { snapshot: { recipeKey: string } }) => entry.snapshot.recipeKey === recipe,
  ).snapshot;
  return {
    state,
    profile,
    context: {
      configurationVersion: state.configurationVersion,
      endpointRevision: state.endpointRevision,
      endpointFingerprint: fingerprint,
      definitionDigest: profile.digest,
      requestedRecipe: recipe,
    },
  };
}
async function admitProfileProbe(actor: string, request: string, size = 768) {
  const selected = await profileContext(actor);
  const job = (
    await runtime.query(
      'SELECT ai_image_begin_profile($1,NULL,$2,$3, $4::integer,$5,42,true,$6,$7,$8::jsonb,$9) AS value',
      [
        actor,
        request,
        'Synthetic shared queue profile probe',
        size,
        randomUUID(),
        'a'.repeat(64),
        selected.profile.recipeKey,
        JSON.stringify(selected.context),
        'profile_test',
      ],
    )
  ).rows[0].value;
  return { ...selected, job };
}
async function publishProbe(
  actor: string,
  sizes: number[],
  expected?: Awaited<ReturnType<typeof profileContext>>,
) {
  const selected = expected ?? (await profileContext(actor));
  const input = {
    requestId: randomUUID(),
    registryVersion: selected.state.registryVersion,
    profileDigest: selected.profile.digest,
    endpointRevision: selected.context.endpointRevision,
    endpointFingerprint: selected.context.endpointFingerprint,
    availableToUsers: true,
    sizes,
  };
  return runtime.query('SELECT ai_image_profile_publish($1,$2,$3::jsonb)', [
    actor,
    selected.profile.recipeKey,
    JSON.stringify(input),
  ]);
}
async function completeProbe(actor: string) {
  const probe = await admitProfileProbe(actor, randomUUID());
  const s = service();
  await s.sweep();
  transport.recover.mockResolvedValueOnce({
    state: 'complete',
    png: Buffer.from('transport-validated-private-png-fixture'),
  });
  await admin.query('UPDATE ai_image_jobs SET lease_until=NULL WHERE request_id=$1', [
    probe.job.request_id,
  ]);
  await s.sweep();
  expect(
    (
      await runtime.query('SELECT ai_image_profile_probe_get($1,$2) AS value', [
        actor,
        probe.job.request_id,
      ])
    ).rows[0].value.job.state,
  ).toBe('complete');
  return probe;
}

describe('canonical school forward migration plan', () => {
  it('retains every published suffix migration before the renumbered queue', () => {
    const plan = planMigrations('migrations');
    expect(
      plan.filter((migration) => migration.version > '0286').map((migration) => migration.file),
    ).toEqual(schoolPendingFiles);
    for (const [version, digest] of Object.entries(canonicalSqlDigests)) {
      const migration = plan.find((item) => item.version === version)!;
      expect(createHash('sha256').update(migration.sql.replace(/\r\n/g, '\n')).digest('hex')).toBe(
        digest,
      );
    }
  });
});

describe.skipIf(process.env.ASA_IMAGE_QUEUE_TEST !== '1')(
  'durable queue on a dedicated real PostgreSQL',
  () => {
    beforeAll(async () => {
      if (process.env.ASA_IMAGE_QUEUE_TEST !== '1')
        throw new Error('Explicit isolated image-queue CI opt-in required');
      const urls = ['TEST_DATABASE_URL', 'APP_TEST_DATABASE_URL'].map((key) => {
        const url = new URL(process.env[key] || '');
        if (
          !decodeURIComponent(url.pathname).endsWith('_test') ||
          !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
          url.search
        )
          throw new Error('Queue evidence requires a loopback disposable *_test database');
        return url;
      });
      if (urls[0].host !== urls[1].host || urls[0].pathname !== urls[1].pathname)
        throw new Error('Both roles must target the same isolated DB');
      admin = new pg.Pool({ connectionString: urls[0].href, max: 3 });
      runtime = new pg.Pool({ connectionString: urls[1].href, max: 8 });
      const client = await admin.connect();
      try {
        // Prove a forward upgrade from the actual school schema, not only an empty DB.
        const migrations = planMigrations('migrations');
        expect(migrations.at(-1)?.file).toBe(schoolPendingFiles.at(-1));
        await applyPlan(
          client,
          migrations.filter((m: { version: string }) => m.version <= '0286'),
        );
        await client.query("ALTER ROLE asalab_app WITH LOGIN PASSWORD 'image-queue-ci-only'");
        installedLedgerBefore = (
          await client.query(
            'SELECT to_jsonb(m) AS value FROM schema_migrations m ORDER BY version',
          )
        ).rows.map((row) => row.value);
        expect(
          (
            await runtime.query(
              'SELECT current_user,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user',
            )
          ).rows[0],
        ).toEqual({ current_user: 'asalab_app', rolsuper: false, rolbypassrls: false });
        await client.query(
          "UPDATE ai_image_settings SET enabled=true,sizes='[768]',global_concurrency=1",
        );
        const actor = await owner();
        const j = await begin(actor);
        await dispatch(actor, j.request_id);
        await client.query("UPDATE ai_image_jobs SET state='unknown' WHERE request_id=$1", [
          j.request_id,
        ]);
        legacyBefore = (
          await client.query(
            'SELECT to_jsonb(j) AS value FROM ai_image_jobs j WHERE request_id=$1',
            [j.request_id],
          )
        ).rows[0].value;
        expect(
          await applyPlan(
            client,
            migrations.filter((m: { version: string }) => m.version <= '0340'),
          ),
        ).toBe(schoolPendingFiles.filter((file) => file.slice(0, 4) <= '0340').length);
        const waitingActor = await owner();
        await begin(waitingActor);
        const native = await aiTextFixture(admin, runtime);
        const parent = randomUUID();
        await runtime.query(fixtureGenerationSql, [
          native.owner.principal_id,
          native.thread.id,
          parent,
          'Legacy native profile before migration',
          await native.version(),
        ]);
        await runtime.query('SELECT ai_tool_request_options($1,$2,$3,$4::jsonb,true)', [
          native.owner.principal_id,
          native.thread.id,
          parent,
          JSON.stringify({ nativeImage: { mode: 'auto', size: 768 } }),
        ]);
        await runtime.query('SELECT ai_tool_image_begin($1,$2,$3,$4,$5,768,$6,42,true,$7,$8)', [
          native.owner.principal_id,
          native.thread.id,
          parent,
          randomUUID(),
          'Legacy native image',
          randomUUID(),
          'b'.repeat(64),
          'flux2-klein-4b-v1',
        ]);
        await client.query(
          "UPDATE ai_image_settings SET comfy_base_url='http://127.0.0.1:18188',comfy_revision=7",
        );
        profileUpgradeBefore = await upgradeProfileSnapshot(client, false);
        profileLedgerBefore = (
          await client.query(
            'SELECT to_jsonb(m) AS value FROM schema_migrations m ORDER BY version',
          )
        ).rows.map((row) => row.value);
        expect(
          await applyPlan(
            client,
            migrations.filter((m) => m.version <= '0341'),
          ),
        ).toBe(1);
        expect(await applyPlan(client, migrations)).toBe(
          schoolPendingFiles.filter((file) => file.slice(0, 4) > '0341').length,
        );
        profileUpgradeAfter = await upgradeProfileSnapshot(client, true);
        profileLedgerAfter = (
          await client.query(
            "SELECT to_jsonb(m) AS value FROM schema_migrations m WHERE version<='0340' ORDER BY version",
          )
        ).rows.map((row) => row.value);
        installedLedgerAfter = (
          await client.query(
            "SELECT to_jsonb(m) AS value FROM schema_migrations m WHERE version <= '0286' ORDER BY version",
          )
        ).rows.map((row) => row.value);
        expect(
          (
            await client.query(
              "SELECT version,name,checksum FROM schema_migrations WHERE version > '0286' ORDER BY version",
            )
          ).rows,
        ).toEqual(
          migrations
            .filter((migration) => migration.version > '0286')
            .map(({ version, name, checksum }) => ({ version, name, checksum })),
        );
        legacyAfter = (
          await client.query(
            "SELECT to_jsonb(j)-ARRAY['profile_snapshot','profile_name','endpoint_revision','endpoint_fingerprint','purpose','request_profile','request_schema'] AS value FROM ai_image_jobs j WHERE request_id=$1",
            [j.request_id],
          )
        ).rows[0].value;
        expect(await applyPlan(client, migrations)).toBe(0);
      } finally {
        client.release();
      }
    }, 120000);
    beforeEach(async () => {
      // This workflow owns a fresh synthetic DB. Never enabled against a live install.
      await admin.query('DELETE FROM ai_image_profile_tests');
      await admin.query('DELETE FROM ai_image_jobs');
      await admin.query('DELETE FROM ai_image_profile_approvals');
      await admin.query(
        "UPDATE ai_image_settings SET enabled=true,daily_limit=100,sizes='[768]',recipe='flux2-klein-4b-v1',comfy_base_url='http://127.0.0.1:18188',comfy_revision=7",
      );
      await admin.query(
        "UPDATE ai_image_profile_visibility SET available=recipe_key='flux2-klein-4b-v1',sizes=CASE WHEN recipe_key='flux2-klein-4b-v1' THEN '[768]'::jsonb ELSE '[]'::jsonb END,legacy_allowance=recipe_key IN('flux2-klein-4b-v1','flux2-klein-4b-fp8-izo-v1')",
      );
      vi.clearAllMocks();
      transport.recover.mockResolvedValue({ state: 'missing' });
    });
    afterAll(async () => {
      await runtime?.end();
      await admin?.end();
    });

    it('preserves a schema286 uncertain job byte-for-byte and retains single-GPU settings', async () => {
      expect(installedLedgerAfter).toEqual(installedLedgerBefore);
      expect(legacyAfter).toEqual(legacyBefore);
      expect((legacyAfter as { state: string }).state).toBe('unknown');
      expect(
        (await admin.query('SELECT global_concurrency FROM ai_image_settings')).rows[0]
          .global_concurrency,
      ).toBe(1);
      await expect(
        admin.query('UPDATE ai_image_settings SET global_concurrency=2'),
      ).rejects.toThrow();
      await expect(runtime.query('SELECT * FROM ai_image_queue_head()')).rejects.toThrow(
        /permission denied/,
      );
      await expect(runtime.query('SELECT * FROM ai_image_jobs')).rejects.toThrow(
        /permission denied/,
      );
    });

    it('upgrades exact 0340 to 0341 preserving admitted and unknown jobs, native intent, quotas, endpoint and every published checksum', async () => {
      // 0373 adds one receipt field. Old jobs must keep every prior value and
      // cannot acquire a price retroactively, including a fabricated zero.
      const before = profileUpgradeBefore as { usage: Record<string, unknown>[] };
      expect(before.usage.length).toBeGreaterThan(0);
      expect(profileUpgradeAfter).toEqual({
        ...before,
        usage: before.usage.map((row) => ({ ...row, cost_rub: null })),
      });
      expect(profileLedgerAfter).toEqual(profileLedgerBefore);
      expect(
        (profileUpgradeBefore as { jobs: { state: string }[] }).jobs.map((job) => job.state),
      ).toEqual(expect.arrayContaining(['admitted', 'unknown']));
      expect((profileUpgradeBefore as { native: unknown[] }).native.length).toBeGreaterThan(0);
      expect(
        (profileUpgradeBefore as { settings: { comfy_revision: number; comfy_base_url: string } })
          .settings,
      ).toMatchObject({ comfy_revision: 7, comfy_base_url: 'http://127.0.0.1:18188' });
      await expect(runtime.query('SELECT * FROM ai_image_profile_versions')).rejects.toThrow(
        /permission denied/,
      );
      await expect(runtime.query('SELECT * FROM ai_image_profile_tests')).rejects.toThrow(
        /permission denied/,
      );
      await expect(runtime.query('SELECT * FROM ai_image_profile_approvals')).rejects.toThrow(
        /permission denied/,
      );
      const seeded = (
        await admin.query(
          "SELECT definition_digest,canonical_definition FROM ai_image_profile_versions WHERE recipe_key='sdxl-base-1.0@1'",
        )
      ).rows[0];
      const profile = builtinImageProfile('sdxl-base-1.0@1')!;
      expect(seeded.canonical_definition).toBe(canonicalProfileDefinition(profile.manifest));
      expect(seeded.definition_digest).toBe(profile.digest);
      expect((await admin.query('SELECT * FROM ai_image_profile_approvals')).rows).toHaveLength(0);
    });

    it('admits 100 independent pupils while GPU active count stays exactly one', async () => {
      const actors = await Promise.all(Array.from({ length: 100 }, () => owner()));
      const jobs = await Promise.all(actors.map((a) => begin(a)));
      expect(jobs.every((j) => j.state === 'admitted')).toBe(true);
      const claims = await Promise.all(jobs.map((j, i) => dispatch(actors[i], j.request_id)));
      expect(claims.filter(Boolean)).toHaveLength(1);
      expect(
        (await admin.query("SELECT count(*)::int AS n FROM ai_image_jobs WHERE state='admitted'"))
          .rows[0].n,
      ).toBe(99);
      expect(
        (await admin.query("SELECT count(*)::int AS n FROM ai_image_jobs WHERE state='submitting'"))
          .rows[0].n,
      ).toBe(1);
    }, 30000);

    it('serializes administrative probes and pupil jobs on one GPU while an unknown probe keeps its permit', async () => {
      const administrator = await platformOwner(),
        pupil = await owner(),
        otherAdmin = await platformOwner();
      const first = await admitProfileProbe(administrator.id, randomUUID());
      const [userJob, second] = await Promise.all([
        begin(pupil),
        admitProfileProbe(otherAdmin.id, randomUUID()),
      ]);
      const probeActor = { id: administrator.id, thread: first.job.thread_id };
      const results = await Promise.all([
        dispatch(probeActor, first.job.request_id),
        dispatch(pupil, userJob.request_id),
        dispatch({ id: otherAdmin.id, thread: second.job.thread_id }, second.job.request_id),
      ]);
      expect(results).toEqual([true, false, false]);
      await service().sweep();
      expect(
        (
          await admin.query('SELECT state FROM ai_image_jobs WHERE request_id=$1', [
            first.job.request_id,
          ])
        ).rows[0].state,
      ).toBe('unknown');
      expect((await service().get(pupil.id, pupil.thread, userJob.request_id)).queuePaused).toBe(
        true,
      );
      await expect(
        runtime.query('SELECT ai_image_cancel($1,$2,$3)', [
          otherAdmin.id,
          first.job.thread_id,
          first.job.request_id,
        ]),
      ).rejects.toThrow(/AI_SCOPE_DENIED/);
      expect(
        (
          await runtime.query('SELECT ai_image_submission_rejected($1,$2,$3) AS value', [
            administrator.id,
            first.job.request_id,
            randomUUID(),
          ])
        ).rows[0].value,
      ).toBe(false);
      await expect(
        runtime.query('SELECT ai_comfyui_config_set($1,7,$2,$3)', [
          administrator.id,
          'http://127.0.0.1:18189',
          randomUUID(),
        ]),
      ).rejects.toThrow(/AI_COMFY_JOBS_ACTIVE/);
      await service().sweep();
      expect(transport.dispatch).not.toHaveBeenCalled();
      expect(transport.cancelPending).not.toHaveBeenCalled();
      expect(
        (
          await admin.query(
            "SELECT count(*)::int AS n FROM ai_image_jobs WHERE state IN('submitting','unknown','running','storing')",
          )
        ).rows[0].n,
      ).toBe(1);
      expect(
        (
          await admin.query(
            'SELECT count(*)::int AS n FROM ai_assistant_request_quota WHERE request_id=ANY($1::uuid[])',
            [[first.job.request_id, userJob.request_id, second.job.request_id]],
          )
        ).rows[0].n,
      ).toBe(3);
    });

    it('publishes only an owned complete probe at its exact size and immutable version, preserving admitted snapshots after another version is imported', async () => {
      const administrator = await platformOwner(),
        otherAdmin = await platformOwner(),
        pupil = await owner();
      const completed = await completeProbe(administrator.id);
      await expect(publishProbe(administrator.id, [768, 1024])).rejects.toThrow(
        /AI_IMAGE_PROFILE_TEST_REQUIRED/,
      );
      await expect(publishProbe(otherAdmin.id, [768])).rejects.toThrow(
        /AI_IMAGE_PROFILE_TEST_REQUIRED/,
      );
      await publishProbe(administrator.id, [768]);
      const selected = await profileContext(administrator.id),
        request = randomUUID();
      const intent = [
        pupil.id,
        pupil.thread,
        request,
        'Frozen SDXL intent',
        randomUUID(),
        'b'.repeat(64),
        selected.profile.recipeKey,
        JSON.stringify(selected.context),
      ];
      const beginProfileSql =
        "SELECT ai_image_begin_profile($1,$2,$3,$4,768,$5,42,true,$6,$7,$8::jsonb,'generation') AS value";
      const admissions = await Promise.all(
        Array.from({ length: 8 }, () => runtime.query(beginProfileSql, intent)),
      );
      expect(admissions.every((result) => result.rows[0].value.request_id === request)).toBe(true);
      expect(
        (
          await admin.query(
            'SELECT count(*)::int AS n FROM ai_assistant_request_quota WHERE request_id=$1',
            [request],
          )
        ).rows[0].n,
      ).toBe(1);
      const frozen = (
        await admin.query(
          'SELECT profile_snapshot,settings_snapshot,graph_digest,profile_name FROM ai_image_jobs WHERE request_id=$1',
          [request],
        )
      ).rows[0];
      const manifest = {
        ...selected.profile.manifest,
        version: 2,
        defaults: { ...selected.profile.manifest.defaults, steps: 23 },
      };
      await runtime.query('SELECT ai_image_profile_import($1,$2,$3,$4)', [
        administrator.id,
        randomUUID(),
        selected.state.registryVersion,
        canonicalProfileDefinition(manifest),
      ]);
      const next = await profileContext(administrator.id, 'sdxl-base-1.0@2');
      await expect(publishProbe(administrator.id, [768], next)).rejects.toThrow(
        /AI_IMAGE_PROFILE_TEST_REQUIRED/,
      );
      await runtime.query('SELECT ai_image_profile_publish($1,$2,$3::jsonb)', [
        administrator.id,
        selected.profile.recipeKey,
        JSON.stringify({
          requestId: randomUUID(),
          registryVersion: next.state.registryVersion,
          profileDigest: selected.profile.digest,
          endpointRevision: selected.context.endpointRevision,
          endpointFingerprint: selected.context.endpointFingerprint,
          availableToUsers: false,
          sizes: [],
        }),
      ]);
      expect((await runtime.query(beginProfileSql, intent)).rows[0].value.request_id).toBe(request);
      const changed = [...intent];
      changed[6] = next.profile.recipeKey;
      changed[7] = JSON.stringify(next.context);
      await expect(runtime.query(beginProfileSql, changed)).rejects.toThrow(/AI_REQUEST_ID_REUSED/);
      expect(
        (
          await admin.query(
            'SELECT profile_snapshot,settings_snapshot,graph_digest,profile_name FROM ai_image_jobs WHERE request_id=$1',
            [request],
          )
        ).rows[0],
      ).toEqual(frozen);
      await expect(
        admin.query("UPDATE ai_image_jobs SET profile_snapshot='{}' WHERE request_id=$1", [
          request,
        ]),
      ).rejects.toThrow(/AI_IMAGE_PROFILE_IMMUTABLE/);
      expect(
        (
          await runtime.query('SELECT ai_image_profile_probe_get($1,$2) AS value', [
            administrator.id,
            completed.job.request_id,
          ])
        ).rows[0].value.job.state,
      ).toBe('complete');
      expect(transport.dispatch).toHaveBeenCalledTimes(1);
      expect(blobs.putImmutable).toHaveBeenCalledTimes(1);
    });

    it('serializes publication against endpoint updates and invalidates the proof before any fresh admission on the new origin', async () => {
      const administrator = await platformOwner();
      await completeProbe(administrator.id);
      const selected = await profileContext(administrator.id);
      const publication = {
        requestId: randomUUID(),
        registryVersion: selected.state.registryVersion,
        profileDigest: selected.profile.digest,
        endpointRevision: selected.context.endpointRevision,
        endpointFingerprint: selected.context.endpointFingerprint,
        availableToUsers: true,
        sizes: [768],
      };
      const client = await runtime.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT ai_image_profile_publish($1,$2,$3::jsonb)', [
          administrator.id,
          selected.profile.recipeKey,
          JSON.stringify(publication),
        ]);
        const endpointUpdate = runtime.query('SELECT ai_comfyui_config_set($1,$2,$3,$4)', [
          administrator.id,
          selected.context.endpointRevision,
          'http://127.0.0.1:18189',
          randomUUID(),
        ]);
        await client.query('COMMIT');
        await endpointUpdate;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
      const current = await profileContext(
        administrator.id,
        selected.profile.recipeKey,
        'http://127.0.0.1:18189',
      );
      const visible = current.state.profiles.find(
        (entry: { snapshot: { recipeKey: string } }) =>
          entry.snapshot.recipeKey === selected.profile.recipeKey,
      );
      expect(visible).toMatchObject({ endpointCurrent: false, approvedSizes: [] });
      expect(current.state.endpointRevision).toBe(selected.state.endpointRevision + 1);
      await expect(publishProbe(administrator.id, [768], current)).rejects.toThrow(
        /AI_IMAGE_PROFILE_TEST_REQUIRED/,
      );
      const pupil = await owner();
      await expect(
        runtime.query(
          "SELECT ai_image_begin_profile($1,$2,$3,'Stale origin',768,$4,42,true,$5,$6,$7::jsonb,'generation')",
          [
            pupil.id,
            pupil.thread,
            randomUUID(),
            randomUUID(),
            'c'.repeat(64),
            selected.profile.recipeKey,
            JSON.stringify(selected.context),
          ],
        ),
      ).rejects.toThrow(/AI_CONFIG_CHANGED/);
      await runtime.query('SELECT ai_image_profile_publish($1,$2,$3::jsonb)', [
        administrator.id,
        selected.profile.recipeKey,
        JSON.stringify(publication),
      ]);
      expect(
        (
          await profileContext(
            administrator.id,
            selected.profile.recipeKey,
            'http://127.0.0.1:18189',
          )
        ).state.registryVersion,
      ).toBe(current.state.registryVersion);
      expect(transport.dispatch).toHaveBeenCalledTimes(1);
    });

    it('composes the canonical native HTML binding with the durable worker, single GPU and replay fence', async () => {
      const f = await aiTextFixture(admin, runtime);
      const ownerId = f.owner.principal_id,
        threadId = f.thread.id,
        parent = randomUUID();
      await runtime.query(fixtureGenerationSql, [
        ownerId,
        threadId,
        parent,
        'Create an image for this HTML',
        await f.version(),
      ]);
      await runtime.query('SELECT ai_tool_request_options($1,$2,$3,$4::jsonb,true)', [
        ownerId,
        threadId,
        parent,
        JSON.stringify({ nativeImage: { mode: 'auto', size: 768 } }),
      ]);
      await runtime.query('SELECT ai_tool_policy_snapshot($1,$2,$3)', [ownerId, threadId, parent]);
      const store = new WorkingFileStore(runtime);
      const content = '<html><img src="ASA_GENERATED_IMAGE_PENDING"></html>';
      const file = await store.write(
        ownerId,
        threadId,
        'index.html',
        0,
        content,
        randomUUID(),
        parent,
        parent,
        null,
        null,
        'Synthetic HTML',
      );
      const target = {
        name: 'index.html',
        expectedVersion: file.version,
        placeholder: 'ASA_GENERATED_IMAGE_PENDING',
      };
      const s = service();
      expect(await s.fileBindingReady()).toBe(true);
      const create = () =>
        s.createFromTool(
          ownerId,
          threadId,
          parent,
          'Synthetic image',
          768,
          new AbortController().signal,
          'flux2-klein-4b-v1',
          target,
        );
      const job = await create();
      expect(job.state).toBe('admitted');
      const quota = await f.ledgers();
      expect((await create()).requestId).toBe(job.requestId);
      expect(transport.dispatch).not.toHaveBeenCalled();
      await s.sweep();
      expect(transport.dispatch).toHaveBeenCalledTimes(1);
      const waitingActor = await owner();
      const waiting = await begin(waitingActor);
      expect(await dispatch(waitingActor, waiting.request_id)).toBe(false);
      await admin.query('UPDATE ai_image_jobs SET lease_until=NULL WHERE request_id=$1', [
        job.requestId,
      ]);
      const claimed = await claim();
      expect(claimed.request_id).toBe(job.requestId);
      await admin.query(
        "UPDATE ai_image_jobs SET state='storing',sha256=$2,size_bytes=10,put_started=true WHERE request_id=$1",
        [job.requestId, 'a'.repeat(64)],
      );
      expect(
        (
          await runtime.query("SELECT ai_image_transition($1,$2,$3,'complete') AS value", [
            ownerId,
            job.requestId,
            claimed.lease_id,
          ])
        ).rows[0].value,
      ).toBe(true);
      expect(await store.read(ownerId, threadId, 'index.html')).toMatchObject({
        version: 2,
        content: content.replace(
          'ASA_GENERATED_IMAGE_PENDING',
          `/api/ai/threads/${threadId}/image-generations/${job.requestId}/image`,
        ),
      });
      expect((await create()).requestId).toBe(job.requestId);
      await admin.query("UPDATE ai_image_jobs SET state='complete' WHERE request_id=$1", [
        job.requestId,
      ]);
      expect((await store.read(ownerId, threadId, 'index.html')).version).toBe(2);
      // A foreign manual GPU admission does not add paid text/model quota or replay this owner.
      expect(await f.ledgers()).toEqual(quota);
      expect(transport.dispatch).toHaveBeenCalledTimes(1);
      expect(await dispatch(waitingActor, waiting.request_id)).toBe(true);
      await expect(runtime.query('SELECT * FROM ai_image_file_bindings')).rejects.toThrow(
        /permission denied/,
      );
    }, 30000);

    it('enforces bounded owner/global queues, charges each receipt once and permits owner cancellation', async () => {
      const actors = await Promise.all(Array.from({ length: 100 }, () => owner()));
      const jobs = [];
      for (const actor of actors) jobs.push(await begin(actor), await begin(actor));
      await expect(begin(actors[0])).rejects.toThrow(/AI_IMAGE_QUEUE_FULL/);
      await runtime.query('SELECT ai_image_cancel($1,$2,$3)', [
        actors[0].id,
        actors[0].thread,
        jobs[0].request_id,
      ]);
      const newcomer = await owner();
      await begin(newcomer);
      await expect(begin(newcomer)).rejects.toThrow(/AI_IMAGE_QUEUE_FULL/);
      await runtime.query('SELECT ai_image_cancel($1,$2,$3)', [
        actors[0].id,
        actors[0].thread,
        jobs[1].request_id,
      ]);
      await expect(begin(actors[1])).rejects.toThrow(/AI_IMAGE_OWNER_QUEUE_FULL/);
      expect(
        (
          await runtime.query(beginSql, [
            actors[1].id,
            actors[1].thread,
            jobs[2].request_id,
            'Synthetic image',
            randomUUID(),
            false,
            'b'.repeat(64),
            'flux2-klein-4b-fp8-izo-v1',
          ])
        ).rows[0].value.request_id,
      ).toBe(jobs[2].request_id);
      expect(
        (
          await admin.query(
            'SELECT count(*)::int AS n FROM ai_assistant_request_quota WHERE owner_principal_id=$1',
            [actors[1].id],
          )
        ).rows[0].n,
      ).toBe(2);
    }, 30000);

    it('round-robins owners, preserves FIFO and serializes adversarial claims across independent SQL connections', async () => {
      const a = await owner(),
        b = await owner();
      const first = await begin(a),
        second = await begin(a),
        other = await begin(b);
      expect(await dispatch(a, first.request_id)).toBe(true);
      await failKnown(a, first.request_id);
      expect(await dispatch(a, second.request_id)).toBe(false); // Cannot jump the unserved owner.
      const one = await runtime.connect(),
        two = await runtime.connect();
      try {
        expect((await one.query('SELECT pg_backend_pid() AS id')).rows[0].id).not.toBe(
          (await two.query('SELECT pg_backend_pid() AS id')).rows[0].id,
        );
        await one.query('BEGIN');
        const c = await claim(one);
        expect(c.request_id).toBe(other.request_id);
        const pid = (await two.query('SELECT pg_backend_pid() AS id')).rows[0].id;
        const blocked = claim(two);
        let observed = false;
        for (let i = 0; i < 200; i++) {
          if (
            (await admin.query('SELECT cardinality(pg_blocking_pids($1))>0 AS waiting', [pid]))
              .rows[0].waiting
          ) {
            observed = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 10));
        }
        expect(observed).toBe(true);
        await one.query('COMMIT');
        expect(await blocked).toBeNull();
        const attempts = await Promise.all([
          dispatch(b, other.request_id, one),
          dispatch(b, other.request_id, two),
          dispatch(a, second.request_id),
        ]);
        expect(attempts.filter(Boolean)).toHaveLength(1);
      } finally {
        await one.query('ROLLBACK');
        one.release();
        two.release();
      }
      await failKnown(b, other.request_id);
      const next = await claim();
      expect(next.request_id).toBe(second.request_id);
      expect(await dispatch(a, second.request_id)).toBe(true);
    });

    it('recovers crashed pre-CAS workers, but lost post-CAS reply never repeats submission', async () => {
      const actor = await owner();
      const j = await begin(actor);
      // A lost admission reply is only replayed as a receipt. Dispatch belongs to
      // the recovered worker, even if the GPU happens to be free during replay.
      expect(
        (
          await service().create(actor.id, actor.thread, {
            requestId: j.request_id,
            prompt: 'Synthetic image',
            size: 768,
          })
        ).state,
      ).toBe('admitted');
      expect(transport.dispatch).not.toHaveBeenCalled();
      const abandoned = await claim();
      expect(abandoned.request_id).toBe(j.request_id);
      expect(await claim()).toBeNull();
      await admin.query(
        "UPDATE ai_image_jobs SET lease_until=clock_timestamp()-interval '1 second'",
      );
      const recovered = await claim();
      expect(recovered.request_id).toBe(j.request_id);
      expect(recovered.lease_id).not.toBe(abandoned.lease_id);
      let lose = true;
      const pool = {
        query: async (sql: string, args: unknown[]) => {
          const result = await runtime.query(sql, args);
          if (lose && sql.includes('ai_image_dispatch(')) {
            lose = false;
            throw new Error('synthetic lost CAS reply');
          }
          return result;
        },
      } as unknown as pg.Pool;
      const worker = new AiImageService(pool, { transport, blobs, maintenance: false });
      await admin.query('UPDATE ai_image_jobs SET lease_until=NULL');
      await worker.sweep();
      expect(transport.dispatch).not.toHaveBeenCalled();
      await service().sweep();
      expect(transport.dispatch).not.toHaveBeenCalled();
      expect((await admin.query('SELECT state FROM ai_image_jobs')).rows[0].state).toBe('unknown');
    });

    it('missing UUID pauses waiting jobs; only an exact owned terminal result advances, without interrupt/resubmit', async () => {
      const a = await owner(),
        b = await owner();
      const first = await begin(a),
        second = await begin(b);
      expect(await dispatch(a, first.request_id)).toBe(true);
      const s = service();
      await s.sweep();
      expect(await s.get(b.id, b.thread, second.request_id)).toMatchObject({
        state: 'admitted',
        queuePaused: true,
      });
      expect(await dispatch(b, second.request_id)).toBe(false);
      const replay = await begin(b, second.request_id);
      expect(replay.request_id).toBe(second.request_id);
      await expect(s.get(a.id, b.thread, second.request_id)).rejects.toThrow();
      await expect(s.bytes(b.id, b.thread, second.request_id)).rejects.toMatchObject({
        status: 409,
      });
      await s.cancel(b.id, b.thread, second.request_id);
      expect((await s.get(b.id, b.thread, second.request_id)).state).toBe('cancelled');
      expect(transport.cancelPending).not.toHaveBeenCalled();
      const next = await begin(b);
      await admin.query('UPDATE ai_image_jobs SET lease_until=NULL WHERE request_id=$1', [
        first.request_id,
      ]);
      transport.recover.mockResolvedValueOnce({ state: 'failed' });
      await s.sweep();
      expect(
        (
          await admin.query('SELECT status,finished_at FROM ai_usage_journal WHERE request_id=$1', [
            first.request_id,
          ])
        ).rows[0],
      ).toMatchObject({ status: 'failed', finished_at: expect.any(Date) });
      await s.sweep();
      expect(transport.dispatch).toHaveBeenCalledTimes(1);
      expect(transport.dispatch.mock.calls[0][0]).toBe(next.provider_id);
      expect(blobs.putImmutable).not.toHaveBeenCalled();
    });

    it('deleting/cancelling a queued receipt suppresses dispatch and private storage while keeping quota tombstones', async () => {
      const a = await owner(),
        b = await owner();
      const active = await begin(a),
        waiting = await begin(b);
      expect(await dispatch(a, active.request_id)).toBe(true);
      await runtime.query('SELECT ai_chat_delete($1,$2)', [b.id, b.thread]);
      const deleted = (
        await admin.query('SELECT state,prompt,deleted_at FROM ai_image_jobs WHERE request_id=$1', [
          waiting.request_id,
        ])
      ).rows[0];
      expect(deleted).toMatchObject({
        state: 'cancelled',
        prompt: null,
        deleted_at: expect.any(Date),
      });
      await expect(service().get(b.id, b.thread, waiting.request_id)).rejects.toThrow();
      expect(
        (
          await admin.query(
            'SELECT count(*)::int AS n FROM ai_assistant_request_quota WHERE request_id=$1',
            [waiting.request_id],
          )
        ).rows[0].n,
      ).toBe(1);
      await failKnown(a, active.request_id);
      expect(await claim()).toBeNull();
      expect(transport.dispatch).not.toHaveBeenCalled();
      expect(blobs.putImmutable).not.toHaveBeenCalled();
    });

    it('does not refund daily quota after queue cancellation and rechecks disabled admission before dispatch', async () => {
      await admin.query('UPDATE ai_image_settings SET daily_limit=2');
      const a = await owner();
      const first = await begin(a),
        second = await begin(a);
      await runtime.query('SELECT ai_image_cancel($1,$2,$3)', [a.id, a.thread, first.request_id]);
      await runtime.query('SELECT ai_image_cancel($1,$2,$3)', [a.id, a.thread, second.request_id]);
      await expect(begin(a)).rejects.toThrow(/AI_IMAGE_QUOTA_EXHAUSTED/);
      const b = await owner();
      const waiting = await begin(b);
      await admin.query('UPDATE ai_image_settings SET enabled=false');
      await service().sweep();
      expect((await service().get(b.id, b.thread, waiting.request_id)).state).toBe('cancelled');
      expect(transport.dispatch).not.toHaveBeenCalled();
    });

    it('prioritizes free-GPU dispatch over 121 recurring PUT tombstones and cleans while the active GPU is leased', async () => {
      const a = await owner();
      await admin.query(
        `INSERT INTO ai_image_jobs(owner_principal_id,request_id,thread_id,provider_id,marker,seed,prompt,payload_digest,graph_digest,size,settings_snapshot,state,cancel_requested,sha256,size_bytes,put_started,put_uncertain,cleanup_required,created_at)
        SELECT $1,gen_random_uuid(),$2,p.id,'ASA_'||replace(p.id::text,'-',''),1,NULL,$3,$3,768,'{}','cancelled',true,$3,3,true,true,true,clock_timestamp()-interval '1 day'
        FROM (SELECT gen_random_uuid() AS id FROM generate_series(1,121)) p`,
        [a.id, a.thread, 'a'.repeat(64)],
      );
      const queued = await begin(a);
      const s = service();
      await s.sweep();
      expect(transport.dispatch).toHaveBeenCalledTimes(1);
      expect(transport.dispatch.mock.calls[0][0]).toBe(queued.provider_id);
      expect(blobs.remove).not.toHaveBeenCalled();
      const waiting = await begin(a);
      transport.recover.mockResolvedValueOnce({ state: 'running' });
      await s.sweep();
      await admin.query(
        "UPDATE ai_image_jobs SET lease_until=clock_timestamp()+interval '2 minutes' WHERE request_id=$1",
        [queued.request_id],
      );
      await s.sweep();
      expect(blobs.remove).toHaveBeenCalledTimes(1);
      expect(transport.dispatch).toHaveBeenCalledTimes(1);
      expect((await s.get(a.id, a.thread, queued.request_id)).state).toBe('running');
      expect((await s.get(a.id, a.thread, waiting.request_id)).state).toBe('admitted');
      expect(
        (
          await admin.query(
            "SELECT count(*)::int AS n FROM ai_image_jobs WHERE owner_principal_id=$1 AND state='cancelled' AND cleanup_required AND put_uncertain",
            [a.id],
          )
        ).rows[0].n,
      ).toBe(121);
    });
  },
);
