import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { planMigrations, validateMigrationHistory } from '../../tools/migrate.mjs';
import { seedTeacher } from '../portal/helpers';
import { applyIsolatedTestPlan } from './isolated-postgres-plan';

// The supported old prefix is 0225. A source-only main containing 0234 is not
// evidence that an installation applied it, or a supported upgrade starting point.
// Pin the published inputs, accepting only the runner's LF/CRLF representation.
const upgradeArtifacts = [
  [
    '0226',
    '0226_ai_student_admission.sql',
    '672ceca0a8cbeb7223dce9268a240682a7b07cf3c1c60ce3505a5bd4d623d02c',
  ],
  [
    '0227',
    '0227_ai_model_catalog_and_provider_credentials.sql',
    '5eaff82f9d885e4aa89bf89cd1b699b23af790e4df68e02df4dc6b6e98505b3d',
  ],
  [
    '0228',
    '0228_ai_text_history.sql',
    'b96d78cb46f8bceb24bd0ebfc1f87474f04cf4ee4c832bdc32f43f94274f9b87',
  ],
  [
    '0229',
    '0229_ai_private_attachments.sql',
    '4af4955624c3b43d35a8141900fa644e7f326bad051d130a78856b2c291f605d',
  ],
  [
    '0230',
    '0230_course_author_version_pins.sql',
    'fddba106b504cccf2ec80f66ac8bf93098bc7444e3d4571ff3012fb8e0045047',
  ],
  [
    '0231',
    '0231_course_prepublication_diagnostics.sql',
    'cf1780e9a7db1f6014dfe8453846008b4ed15a4b584796297cdb2f651fb38236',
  ],
  [
    '0232',
    '0232_course_archive_assignment_atomicity.sql',
    '436863aa0a25f4837223cfe6dd23200b0a3f757d99b54e3ff1d6caceea9c6c22',
  ],
  [
    '0233',
    '0233_classroom_participant_read_jit.sql',
    '4c64eab8224079ef95215346964b6cce03d2d6b945221d24c1ac612375341fe6',
  ],
  [
    '0234',
    '0234_public_projects.sql',
    '0a6ad164e27f8e1c9e91ec338198c9ca43bd92e945bd74f5e3bcd9cbdb30528e',
  ],
  [
    '0235',
    '0235_public_project_copy.sql',
    '854b5059940d6c08f7162ff42c68a96f4173c408f201bbbd88e60b6494402c85',
  ],
  [
    '0236',
    '0236_project_publication_moderation.sql',
    'ace151d291642c08087e88e4eb83b97430d4997871d8fd6740b4df3ae39dd4ef',
  ],
  [
    '0237',
    '0237_student_seat_context_nonblocking_heartbeat.sql',
    '9b1663082dd7e2d32098a14f6e2b032a192efb397aa87b1eae4c468b30cc8ba1',
  ],
  [
    '0238',
    '0238_project_publication_editorial.sql',
    '3ceff03616405346206a264172fa3ec3a178971f24db260772cceb550c9e7819',
  ],
  [
    '0239',
    '0239_ai_ollama_local.sql',
    '74e91546e9dd8e71ded2741575bb51be6e0125ca8f71933140db73c707164f22',
  ],
  [
    '0240',
    '0240_teacher_home_canonical_read_jit.sql',
    '60dae5f444e08a479acdb98752b434b1114680d3f742aa31dfc0484bfe5c9dd5',
  ],
  [
    '0241',
    '0241_max_external_only_registration.sql',
    '859c003111fafed508271fff05205aafe63cb15edc030986e27fc90ed8191e85',
  ],
  [
    '0242',
    '0242_ai_attachment_local_binding.sql',
    '742ad7fbb6ccb137b1f0cc06fc965e84f12d2156d32bf9bebcc6805353412cc4',
  ],
  [
    '0243',
    '0243_ai_attachment_regeneration_context.sql',
    '8b7cb925dea3402fe2242648c725aac0a90a4e2274fa13bab5ce73011121a8c9',
  ],
  [
    '0244',
    '0244_ai_usage_journal.sql',
    '8a1a8956cbc39d0623f1f72f635cf4d2ac2a7f3937aad3e8a580f16167c5da92',
  ],
  [
    '0245',
    '0245_admin_user_catalog.sql',
    'a632b0a9acdb797bd36d2761a41c382e89e40536ba47db139e569ff82a5acd3e',
  ],
  [
    '0246',
    '0246_admin_user_history.sql',
    '0f6794d87818d734de2b866c4f0a293387cba7058f4be9967c04855108ea1e01',
  ],
  [
    '0247',
    '0247_crm_user_cards.sql',
    '82b6a82c1e3a71fed096de87fa068a54fa052c707ea1a5e4166bc91dc0038b29',
  ],
  [
    '0248',
    '0248_verified_email_smtp.sql',
    'e8a1932af2b356614db98ea52af861803992fba6c09f48ab849c632af0ef3a56',
  ],
  [
    '0249',
    '0249_crm_directory.sql',
    '5ea5756bb4e61a926f48e67469b799395b2f3c19e068569a3b8e809031961b12',
  ],
  [
    '0250', // Exact Seat retained detail and immutable educational notes.
    '0250_crm_retained_detail.sql',
    '4f305043bb40aea37c4ee33afb3fea87775df6855c9f9941eb50a9e7c0b04ff7',
  ],
  [
    '0251', // Scoped organization and exact-class responsibilities.
    '0251_crm_responsibilities.sql',
    'b25d2cc12e0f75ee98a90d8e574ad38d9b66eb213b01add1c5341f831130a094',
  ],
  [
    '0252',
    '0252_ai_ollama_cloud.sql',
    '575c4b4bf41e0bdb5a4652f141289f6c0bfaa8171fd7feec60f519776ae53957',
  ],
  [
    '0253', // Optional scoped campaign observations and factual catalog projections.
    '0253_crm_acquisition_observations.sql',
    'eeb2f35f7c2408d8edb3400aef18b5db88e6e6985aeebf2911c976db9a0cd8dc',
  ],
  [
    '0254',
    '0254_ai_web_search.sql',
    'f308015796eb1ccfcfa43c4015bb2b6b78cc141bc41a6e94354c02c3878df2d5',
  ],
  [
    '0255',
    '0255_admin_legacy_publication_visibility.sql',
    '6839dd782fc3ced49f399f3ffd3e46481f40e3b65c177da40bda3f1fb0805cc5',
  ],
  [
    '0256',
    '0256_crm_user_dashboard.sql',
    '8aa19d8fc2ef76f8809f1f3dc2c8651132c59453e8712af70c56ff862132f9a8',
  ],
  [
    '0257',
    '0257_crm_dashboard_projection_fix.sql',
    'e7f6aca9b4c84a2fa01edb6d780374a09e5da112010ac7ed7f0eef6cd61e637e',
  ],
  [
    '0258',
    '0258_project_publication_pins.sql',
    '5dc9b4051ed78f80ec35963f006b630cc01ea52f5e4b9a6eacdcf499db5bb1fe',
  ],
  [
    '0259',
    '0259_project_publication_reports.sql',
    'c8332e0ee625d680442673bc662fa5cc631c5f31f45a75693b1e9ba5a5294b9d',
  ],
  [
    '0260',
    '0260_public_project_artifact_document.sql',
    'a7a2e2f208a356bbee227f3ca2e0ad95fcbcee36ed6ed51401caccb672e41dcf',
  ],
  [
    '0261',
    '0261_ai_long_answers.sql',
    'b675187ec818b7c26e2984ae76236ce5e6009571150320a5d11d0fa419b462b6',
  ],
  [
    '0262',
    '0262_ai_generation_lease.sql',
    '3a1513d7a748a8d30458fb705e5887c9fd6159d5dd4465f62384a575fd5fae69',
  ],
  [
    '0263',
    '0263_ai_generation_policy.sql',
    'db3b97a9b370b71ea7beb5867facb057a4faada53743711c59f0f949155d7bf2',
  ],
  [
    '0264',
    '0264_ai_local_image_generation.sql',
    '31a461e8943133697ff575ff0146f813f03ec2aac06e6118e979795c4e41f58b',
  ],
  [
    '0265',
    '0265_ai_native_image_tools.sql',
    '1f12daf30bc9f49fa9e6049873c97e574872a6395068f2ab5308041a695b1459',
  ],
  [
    '0266',
    '0266_ai_tool_policy.sql',
    '526f22047a29335f096660d4a833063899a57d0eb71e2f45ebf751c977215d35',
  ],
  [
    '0267',
    '0267_learning_mixed_course_completion.sql',
    '0b9a958ecd190cfd19f82fc5e6c9dabeeb9508f4d2de18214768b250f0c9bf38',
  ],
  [
    '0268', // Additive read-only AI usage overview.
    '0268_ai_usage_overview.sql',
    '8676a797ac6abca8138320f2f90b2751b45bfb3e4bea7153c005243b26bf3441',
  ],
  [
    '0269',
    '0269_public_scratch_player.sql',
    'c52c18d59e636f33da852645786dec2e8a0aa2525736c650e7e088e0294a5ba7',
  ],
  [
    '0271',
    '0271_ai_ollama_cloud_catalog.sql',
    '92687599d4e6eb7021cae11a7a103dedefde20b361b53bcffa8a0b6d338f53e0',
  ],
  [
    '0272',
    '0272_ai_ollama_cloud_key_pool.sql',
    '3c12c7ec70cf62f4ef070d3b08b2be1b99998fa9407e02de6b14c7645312b21d',
  ],
  [
    '0273',
    '0273_ai_comfyui_endpoint.sql',
    'be4d3096d7adace7d341a0a027d99e667cf027fa1f4841f384e759dafc5ff2b7',
  ],
  [
    '0274',
    '0274_student_project_distribution.sql',
    '955f2846087151970dd713110b7de94b938a42cb43047cd186a9bbea280eafec',
  ],
  [
    '0275',
    '0275_public_project_acquisition.sql',
    'b3c546ec4d3f04f0333c1df325eddfaafa77a3a0cde90c5758c0507deaa911ee',
  ],
  [
    '0276',
    '0276_ai_independent_provider_enablement.sql',
    '14f0a27095f4372a702cebf2e66ea19e8d38745f4a639c3e081dc18a7f052413',
  ],
  [
    '0277',
    '0277_ai_cloud_pool_provider_projection.sql',
    '3fc2ca05414a843e1974349ad01dfe0dea4af27b9bdff628727d354325c97dc4',
  ],
  [
    '0278',
    '0278_ai_model_selection_policy.sql',
    '3da30d000979d74b04b296df3fd942f46ad556dcfceade4c9033b147d97d73f0',
  ],
  [
    '0279',
    '0279_ai_monthly_token_budgets.sql',
    '12bf74c83cfffe55898a3793f9b3a4b0d6b4824d1454fb8f84fe0bcd59b1baae',
  ],
  [
    '0280',
    '0280_ai_image_six_presets.sql',
    'b1cabc69faa4c7301e2b85923c43d95abaa6abf5e8db0d8f2cfa7c37b8db18a4',
  ],
  [
    '0281',
    '0281_ai_image_versioned_profiles.sql',
    '623f7431dd2c15e1adbc1874cabdcb0272db9b23d7f2a52158f1fad63f50b8d5',
  ],
  [
    '0282',
    '0282_ai_ollama_inference_options.sql',
    'd34604f857922e794dbef41a2accf8354149b4f87c94b57e5c1980bb363dae13',
  ],
  [
    '0283',
    '0283_publication_likes.sql',
    'a2b61c7e1f187d8fc466590e82ab02f0fb2628cd9d56d666367d58da7d2bb5af',
  ],
  [
    '0284',
    '0284_ai_polza_stt.sql',
    '5a6ed72f2b760b0ed3c14233dda23f6f3cdc07b9eb5f51b8fd495e717968d733',
  ],
  [
    '0285',
    '0285_public_project_author_name.sql',
    'bb0001e1438468dda12ea82706dbfa18dd19fb09e3ae3fafebb339de7493299c',
  ],
  [
    '0286',
    '0286_ai_search_retrieval_settings.sql',
    '4f66457fc0e91c134dd93d280ba22f58af0c97eaa54ac00e0d38ddec39482c6f',
  ],
  [
    '0287',
    '0287_publication_copy_counts.sql',
    'ed604dbc0034caac069c261457bfb699f5e1c8cd06b1b20d7c7910af4b96718b',
  ],
  [
    '0288',
    '0288_learning_course_academic_result_access.sql',
    '73c0aad46e2767de51a270e48e15f184dfe7fe43a8ad47992be6ac878ee1b6f4',
  ],
  [
    '0289',
    '0289_publication_comments.sql',
    '01bafc7722d6e904462211c9cc4c5d00bccd140f23c216b8825698d08f2e06d7',
  ],
  [
    '0290',
    '0290_publication_discussion_reactions.sql',
    'f0ca6f9a9d15c6cff52005f18dcb160559ef251b82f27f5a1e7a2351bd13d165',
  ],
  [
    '0291',
    '0291_publication_comment_avatars.sql',
    'f90e4584f6055d0f0be89a04de826e14738cc83fb967b067bc50700e33aa98e7',
  ],
  [
    '0292',
    '0292_publication_author_catalog.sql',
    'fd615abbc8445fb3f5bfa4a5c6654127f59b2fd20449df533a64345ab946faaa',
  ],
  [
    '0293',
    '0293_public_projects_catalog_sort.sql',
    '31fde2d6f1f29ef4709ff5767426f5ef2cc802e41753cbe19983e4343fbe1891',
  ],
  [
    '0294',
    '0294_games_chess_network.sql',
    '04bdaf9176c814494b4d136e228b3d2e83d033a371ee3a8c82dc1be9ac01f129',
  ],
  [
    '0295',
    '0295_ai_document_inputs.sql',
    '9ac5de8c47d85a11c2913308ec08a607b6bd70a09ab8601c955976b1251f620e',
  ],
  [
    '0296',
    '0296_ai_working_files.sql',
    '25c78c0b59acfe665b1d5f930f110198fc68b0f14904c724db0fe3f354ee50d3',
  ],
  [
    '0297',
    '0297_ai_polza_text_provider.sql',
    '0e0176431307c6d67751a601b292570c470fdd1a536535b8b4e737c33c3b77f0',
  ],
  [
    '0298',
    '0298_ai_image_file_binding.sql',
    'c42c970943bf6b89fcd341cd656bf1b36d1ed4114b27d72719c15ee5fe394a30',
  ],
  [
    '0299',
    '0299_ai_polza_token_budget_catalog.sql',
    '12b080915d4808056f4ba5d9995631aa6c93f41d2c37c3b314621090400b1fac',
  ],
  [
    '0300',
    '0300_ai_image_durable_queue.sql',
    '0ea57787d707326f9222fb906bc7d826a91d417c3efdeeb6251c6a3156b6cd26',
  ],
  [
    '0301',
    '0301_games_chess_lobby.sql',
    'f64f992a4b6f0d98a9e7e33666e7c67083c4ff274a0780311159ae6ac84514f2',
  ],
  [
    '0302',
    '0302_games_chess_notifications.sql',
    '43fb00c4ee7cdff378ffcaa1acd803a2b312eabc9d3211181c23bd238ba05a6d',
  ],
  [
    '0303',
    '0303_publication_owner_editor.sql',
    '92818d6ea4dff20e5201e7e4e228678067048155714c89ce9d6f3270792bf60c',
  ],
  [
    '0304',
    '0304_games_checkers_network.sql',
    'ecb1283c5adea892895b540f2e04d75a74ab51c54660110bf5a8269f56b3279d',
  ],
  [
    '0305',
    '0305_robotics_projects.sql',
    'd706c3eaa79a7b3ce24824c507fa27ff524d9fcd9a0bb49eea1d6ee7410750bb',
  ],
  [
    '0306',
    '0306_robotics_publications.sql',
    '7c88a610329dc61030dc2155ffc33cf573062f18425044173026e67723737f11',
  ],
  [
    '0307',
    '0307_robotics_telemetry_v2.sql',
    '3ea56361e766b572a5e83b4bce8d68ac90e3b82b92c79eabe6750619b8e71779',
  ],
  [
    '0308',
    '0308_ai_eight_tool_registry.sql',
    '85722956cf9ec5aa183e8b710f720c7f2356d761bc47466f756b87f8358bbf9a',
  ],
  [
    '0309',
    '0309_learning_essay_course_runtime.sql',
    '6405134e5c9e0d0b3302bf8c16afc53cfeb75bf719e0f974aa3903d80cb80d9d',
  ],
  [
    '0310',
    '0310_learning_quiz_policy_authority.sql',
    '85b4df00292bc47058616fe20054301a8a533a5ae3474daf8dbd3edc951fed39',
  ],
  [
    '0311',
    '0311_learning_quiz_attempt_state.sql',
    '5e403c898d14656a35a8d52cc8b9c47357de0b8c1ef5e5072affc2c93bcb5421',
  ],
  [
    '0312',
    '0312_learning_quiz_complete_course.sql',
    'fb93b9453e0127d94843feb45abf8371437eee0b0421ceb34323171bc5a1825b',
  ],
  [
    '0313',
    '0313_ai_openai_chat_catalog.sql',
    'e16505c4be32c1bb8996f349a946d4aa5db469746781385c8fa029ac29c4dc13',
  ],
  [
    '0314',
    '0314_ai_polza_video_catalog.sql',
    '0a72cf57049ff31c89950609ffec5d6d9918eeff9f73b68057346c4fdf951f81',
  ],
  [
    '0315',
    '0315_ai_polza_catalog_selection.sql',
    'd2225933b2d5bc146d82262d7073ea5fabae47bcdb20581f2ff01c788bd5d311',
  ],
  [
    '0316',
    '0316_learning_file_answers.sql',
    '4e63b37b20a09b4e0b2eba6e96140de1b2372febae7490cbf21ee505c7ec78c9',
  ],
  [
    '0317',
    '0317_admin_dashboard_attendance.sql',
    'c7efd322f7acf5567b85f1035b2e55a27842134fa3d487ff20be2d06ad90b99e',
  ],
  [
    '0318',
    '0318_admin_operational_overview.sql',
    'e834b0e84327aaf2d53951bc54e2fb0a628abc31cc332af9926f2d0c966c3d5d',
  ],
  [
    '0319',
    '0319_canonical_read_boundaries_jit.sql',
    '6b11096babc26c47d0b408c956e1d98ecd47b89d441b1a58e66d180ae0bce571',
  ],
  [
    '0320',
    '0320_personal_progress_summary.sql',
    '8618e796e57a7baf38b94129b09c9574ad8eed3844e9c131cdd7ec93fb345e2a',
  ],
  [
    '0321',
    '0321_account_join_learner_identity.sql',
    '82aed3222255d8d8c67bea4525ed4465694511d91c052563198f50df1605d6a5',
  ],
  [
    '0322',
    '0322_student_group_rating.sql',
    '429e0f332b86e9e134496f7a72c715aec2ad4cc70179bab2be0776331488a19a',
  ],
  [
    '0323',
    '0323_project_duplicate_origin.sql',
    '9bae153d21c044b2ca33e5112ebf18d715391725198d6c047162b30d7aba8035',
  ],
  [
    '0324',
    '0324_classroom_merit_history.sql',
    'e74f1664543474be7613d3fb777caa3b3d1bfdcc4916040174a38d69b487fda4',
  ],
  [
    '0325',
    '0325_learning_direct_essay.sql',
    'dc2e7467766f82ef24c7750a7be046676c4a5226265b75b72f7dc5b64fba4fcb',
  ],
  [
    '0326',
    '0326_learning_large_task_pdf.sql',
    '97f30307312b3075ce1fb43b9a8cbdb8da9361021e54e79ccdf81a20f7affd63',
  ],
  [
    '0327',
    '0327_learning_task_attachment_formats.sql',
    'f2fd11883c51af56b9f3c98e2b78e37d399f29199ad2edc919fb077058418f49',
  ],
  [
    '0328',
    '0328_classroom_gallery_publish_safe_mode.sql',
    'e3635eaf128e48385f771ce85710afc2d6e0e7340f0cc59427c603ddcd60681d',
  ],
  [
    '0329',
    '0329_classroom_journal_optional_correction_reason.sql',
    'ddc0cc6d86bac18082e8454fd37975dbc6528c3878aebeedc02fb714614c3e9d',
  ],
  [
    '0330',
    '0330_admin_ai_dashboard_usage.sql',
    '3199e0635ac4b9a71260e3f5db86f399c84ef6a1039e0cf758951447090107d2',
  ],
  [
    '0331',
    '0331_classroom_seat_scoped_session_revoke.sql',
    '37244b5a7bbaca3535e37695e6fb216b9d78058b00bb2c0de22defd9bb9d3114',
  ],
  [
    '0332',
    '0332_admin_site_activity.sql',
    '9cd6fcac8b83e12ca82151e310d827ccced774f8f4115c38441b8a90a184ea19',
  ],
  [
    '0333',
    '0333_classroom_removed_assessment_read_only.sql',
    '0267f24afc0126f8101ff7b15f178064244606e67c18af3d9428a8c0f8f796fa',
  ],
  [
    '0334',
    '0334_ai_llamacpp_local.sql',
    '25b478efea2a05a0fb682dc05605a4863f066ad6412b6b1af333690dfac4ffb7',
  ],
  [
    '0335',
    '0335_classroom_project_review_target.sql',
    '5d5a87000fce9a0dd440193d22814b420b070f3f52f771074ae2ddd0067ac57f',
  ],
  [
    '0336',
    '0336_classroom_free_project_preview.sql',
    'bfc1b047e9f89bb129b59c06897c44b9a5f3212bf7d737c17636367ceb3f85d7',
  ],
  [
    '0337',
    '0337_classroom_account_protection_status.sql',
    '04bac6e1df19121b8045c423e338a600b08dd73f47ff900f3b95deb5963990e3',
  ],
  [
    '0338',
    '0338_classroom_teacher_private_copy.sql',
    'ecaa310963a4c176a54a183cd5db0beb0b291ca814019c67e6fdc0b0a51bdb52',
  ],
  [
    '0339',
    '0339_student_project_publication_approval.sql',
    'eda372937d0b404f9e84b079c9bbc06edffcbf824b27c2fbf325cd471967780f',
  ],
  [
    '0340',
    '0340_project_card_metadata.sql',
    'db27803c26e85ada65be3af1aadad4b2ec3d84d72a75852171f68f2ef45cdc02',
  ],
  [
    '0341',
    '0341_ai_image_profiles.sql',
    '8ae9b86338662bfff2a87648442b683a0c641f323a29bfb6f24581e4617b314a',
  ],
  [
    '0342',
    '0342_ai_web_retrieval.sql',
    '57dc9f55c5a4b4399d0163df54688e56c9895210ab4de2d4bf0a44de4476fb62',
  ],
  [
    '0343',
    '0343_ai_analytics.sql',
    '4c17f6e0d58210fd145521c244b198aab377b74d27035c3e35c7e746d2f351ae',
  ],
  [
    '0344',
    '0344_ai_prompt_settings.sql',
    '503f560dcdda21382db45a9ebe24a35d9569d95117c1e2a5edda383056aa3ab5',
  ],
  [
    '0345',
    '0345_crm_account_access.sql',
    '83dc1bfdd515115499cc6cdcf770e35e3b0f916a1434de320ea71bfc525ac98d',
  ],
  [
    '0346',
    '0346_crm_activity.sql',
    'dc73460195195f56544fd42a19eee2822a9d03b474fe3b8f8b4980074adae8ff',
  ],
  [
    '0347',
    '0347_crm_activity_period.sql',
    '0a251f8e81ba8d9819665f40ebcb786457af6bd4a1c5bcf0b7591d0dc27d7178',
  ],
  [
    '0348',
    '0348_ai_artifact_limits.sql',
    '66a8eed8a21581ff5c06bc15bf2e55883e540798a4b8837048d802e506eb2be2',
  ],
  [
    '0349',
    '0349_crm_history.sql',
    'ba17543e70c783dd1aa8c33a6111b753a5e14c014786de81831529b3b4a8760b',
  ],
  [
    '0350',
    '0350_crm_account_erasure.sql',
    'fc067d07da1e257f6fe972b07f2cd86f9df5942c00e1bc58aaa584703553e829',
  ],
  [
    '0351',
    '0351_games_champions.sql',
    'e191ba9d5a0b05a880e62df0b07d8f635d7713a4fdb633151f51e087683c7809',
  ],
  [
    '0352',
    '0352_games_rolling_scores.sql',
    '0a74468e6d4a540fe0d1c856c4ad25bfd50881b7dd57beb3d9efa30cbde6a36f',
  ],
  [
    '0353',
    '0353_games_profiles.sql',
    'c831007ade69eba95b95c38f8821b2a05922a9a7d296b98201ed0d830d70abf0',
  ],
  [
    '0354',
    '0354_games_podium_honors.sql',
    '2f3c07d0bc4dcc88200584220fa4294e6f35833b68115f616b3e93e9af564c1b',
  ],
  [
    '0355',
    '0355_games_match_honors.sql',
    '6c95cef962aa6bf9fee2cd9586a02f029bef28e664ba119cf30f28c9fc133c21',
  ],
  [
    '0356',
    '0356_games_top_ten.sql',
    '00c13536441d3ca0584ae9c80b1189e2117301f55d5020dba81c82829f1e4922',
  ],
  [
    '0357',
    '0357_teacher_course_practices.sql',
    '6b976d4072dfd7fa153aab6f3269cd23d97b766500f01cae0697ee45b83b1ff8',
  ],
  [
    '0358',
    '0358_games_schulte_profiles.sql',
    '3a5b793c3d936dae7bd719f486f5ad156c29e45477051c08e6b911550d645384',
  ],
  [
    '0359',
    '0359_games_account_seats.sql',
    '433d4d4dbfef7b28430db9aee2e3e987b00bd82a330a6e6f956720d6ca45264e',
  ],
  [
    '0360',
    '0360_ai_polza_media.sql',
    '1b852112d419696e4e7d686dd16e31ffaece7fc910651935c384ad8fda851c6b',
  ],
  [
    '0361',
    '0361_course_author_media.sql',
    '53e6e1fe0713b9faf123d8efe532ac49de5672733429521b7d4a81f4cd5e55ba',
  ],
  [
    '0362',
    '0362_games_friend_pins.sql',
    'd5a3e0b14ad15dae8e525313150b219c18fb909f1029d9d5bcf194b01aae5664',
  ],
  [
    '0363',
    '0363_games_avatar_honors.sql',
    '4317a80da23b487dfb6c4ac8bed20ee5fa3b711840ad51fa2b6593030cd40ff8',
  ],
  [
    '0364',
    '0364_games_direct_inbox.sql',
    '8cfb4b909c40548d6593af10c81527817a6605d969900aaf958b1872d3a8486d',
  ],
  [
    '0365',
    '0365_ai_chat_media_options.sql',
    'a29881602ca93b07134e151bf1549af1183adbe6575fcb8e84aa4923b4fadbdd',
  ],
  [
    '0366',
    '0366_ai_media_profile_upgrade.sql',
    '3efb47e9d3da8159735b440340854d67ae1bd46d2ee9cac14a75609af3ffcfd5',
  ],
  [
    '0367',
    '0367_ai_generation_defaults.sql',
    '0f332bff7cc195e6088186b1ff7de9edef594c911b940730b6d783ed3b8674e4',
  ],
  [
    '0368',
    '0368_author_lifecycle.sql',
    '838834c9dce80860078d3de38daab93bc1b338d6018106b80607c2b1ec9e0a51',
  ],
  [
    '0369',
    '0369_self_study_reading.sql',
    'fe63424a8187dffab3059714825d9c1d4c20ea449754b604134fba008ded2ce2',
  ],
  [
    '0370',
    '0370_lesson_study.sql',
    '90425645c782eeafb87c65fce910df4ef898652084f45c6163a11eb4789db9a3',
  ],
  [
    '0371',
    '0371_learning_game_evidence.sql',
    '55ae20d8dc4553a57556800c67c9b373268106fd1d32c4b0aa50061c8bf24aeb',
  ],
  [
    '0372',
    '0372_robotics_evidence.sql',
    '0251f09f1f5ca196dd5f9afa165caa9c208eceaf9b1796c016676284074b2057',
  ],
  [
    '0373',
    '0373_ai_generation_accounting.sql',
    'f61682ea37800fdbd57ab14cb46681a485d6eda0a56f94118789a2cbbc9491bf',
  ],
  [
    '0374',
    '0374_study_material_version.sql',
    '255b02922486b529923d9738ed6e66f45110dab88a407b8b5b3d8f49a36e7c2b',
  ],
  [
    '0375',
    '0375_learning_task_media.sql',
    '2d46edb580ffd8f5a6bdb77368311d58f9b6769bb5f7fb830ebd7d5b0b78ef00',
  ],
  [
    '0376',
    '0376_cad_projects.sql',
    '698dbf78b3231c9f70ebbfa5ec19b6f6e1bd982bde11e7d17fa77d5ca4a8d2a0',
  ],
  [
    '0377',
    '0377_cad_legacy_copies.sql',
    '76518e5c510ef47312676089503b6b519ea2f787228bf29fe6eae4bb29328dda',
  ],
  [
    '0378',
    '0378_cad_document_access.sql',
    'd62cc344f5dddfedccc5fe6cc1bef9e9d40c4c5712cc0cef26967f5fcfcc3f3e',
  ],
  [
    '0379',
    '0379_cad_project_metrics.sql',
    'fae80a2d7ca8c598990a7806d2739ff48139511b18d67d86bfab26a2fcfe2c6a',
  ],
  [
    '0380',
    '0380_games_ranking_history.sql',
    'c0a7b88b40d473fbed0868b74a27de3d72f34f6078f1a95bc22a056d66adbb41',
  ],
  [
    '0381',
    '0381_games_empty_inbox.sql',
    'd9e0fa7919ba7378431263c2161d9c168ca45ca3c0c0557918e9ebb7b32a9b0d',
  ],
  [
    '0382',
    '0382_games_teacher_scope.sql',
    '0d6b8a1883be908a725cf8e93d79bc6a6bfb9a9f0bc83fb024471fa601150bc1',
  ],
  [
    '0383',
    '0383_games_teacher_classes.sql',
    'aeef9ae5ed352f002ff93d47b1e1fd374d99e5642e3d670787b5aa0a0493404f',
  ],
  [
    '0384',
    '0384_games_pupil_seats.sql',
    '052876b2e80f635138389c6f11d1753431fe152898ea98fdedda3a3ea2138145',
  ],
  [
    '0385',
    '0385_learning_media_objects.sql',
    'ec3dc4837bbd60f0f45e5a1aeda2c3c68af59503ebc111be96ab46698e4ba36d',
  ],
  [
    '0386',
    '0386_learning_media_backfill.sql',
    '798e128526a95461e5b6a57724e8dc9f7126d3cd0ccdbf2c678ac3ecc654ed74',
  ],
  [
    '0387',
    '0387_knowledge_public_enrollment.sql',
    '27d0bfc6f180ea84ed53d79cf27ab050f3bb2f3000e2e3c9190a045c70c33514',
  ],
  [
    '0388',
    '0388_knowledge_editorial.sql',
    'bf8f81eb790d2737e989006b5c52cdcf897bf5e0b67f5c5d37f9f5cd0f046443',
  ],
  [
    '0389',
    '0389_ai_chat_checks.sql',
    '9b660849b93cf59e6eb861283b7a68387d9d47da79307ce787dd6ab62aa9d80c',
  ],
  [
    '0390',
    '0390_games_number_memory.sql',
    'ca93f200bd40a37fe36159850aed5423cef4aca2c76efc3f290091b31f6a3c97',
  ],
  [
    '0391',
    '0391_knowledge_review_followup.sql',
    '5ef0f978c4bd462f816553b55c698d35315af13361b887c788ffb80e0a7c2393',
  ],
  [
    '0392',
    '0392_publication_controls.sql',
    '3a910d5c7d4105d6dac225d47a4dddfeb679d58690fc7a95137586452b9e0b73',
  ],
  [
    '0393',
    '0393_admin_publication_cleanup.sql',
    '268dde3d046487caedfef6d73d10ca590ab3dbcee5dd7db4d8adba36dc7a63d9',
  ],
  [
    '0394',
    '0394_classroom_project_gallery.sql',
    '7d421e8c3c9bc8df67ce2428da3ba2283f681844d247c5c1717df24691a94e5c',
  ],
  [
    '0395',
    '0395_classroom_controls.sql',
    '9a6c6b9de52704e5956316bf4fc76b7ce222bb91cbbbef5c6248f12665abd341',
  ],

  [
    '0396',
    '0396_editor_activity_precision.sql',
    'b11c2fba4199b2d544d76d542112c30565877f894521c2ea8eb7740636ba0afb',
  ],

  [
    '0397',
    '0397_platform_rating_projects.sql',
    '74b71d8fc44a944705e350180558537bc4f67b6d6e5ccbbd0002f469b2711516',
  ],

  [
    '0398',
    '0398_personal_rating.sql',
    'cd51ec172a23c7d9d1751e78b3af6484e9f666c2b56cc931eb0bf5d131e19b6e',
  ],

  [
    '0399',
    '0399_knowledge_media.sql',
    'df5e7e612c90ee3e8f8ff95a491058e9980eb9d5fb9e4b147c59606a4431da78',
  ],

  [
    '0400',
    '0400_knowledge_editorial_rights.sql',
    '3032950b89655c35f1b42a50edddef4619a4ebfe46c8972c6dd036a580f37701',
  ],
  [
    '0401',
    '0401_knowledge_community.sql',
    'f88d7a652e2c3bfd1ff88b1a51f3166c7a15e7801325afe7fee77057d653db81',
  ],
  [
    '0402',
    '0402_games_platform_standings.sql',
    '710a741f110420186834483b1ba7030bede127baa4e6b75865265ccf075e6ea8',
  ],
] as const;

type Plan = ReturnType<typeof planMigrations>;

function completePlan(): Plan {
  const plan = planMigrations();
  expect(
    plan
      .filter((item) => Number(item.version) > 225)
      .map((item) => [
        item.version,
        item.file,
        createHash('sha256').update(item.sql.replace(/\r\n/g, '\n')).digest('hex'),
      ]),
  ).toEqual(upgradeArtifacts);
  expect(plan.filter((item) => Number(item.version) <= 225)).toHaveLength(220);
  return plan;
}

async function withPrefixDatabase(
  run: (pool: pg.Pool, client: pg.PoolClient, plan: Plan) => Promise<void>,
) {
  const plan = completePlan();
  const source = process.env['TEST_DATABASE_URL'];
  if (!source || !decodeURIComponent(new URL(source).pathname).endsWith('_test')) {
    throw new Error('Isolated TEST_DATABASE_URL required');
  }
  const name = 'asa_joint_prefix_' + randomUUID().replaceAll('-', '') + '_test';
  if (!/^asa_joint_prefix_[a-f0-9]{32}_test$/.test(name)) {
    throw new Error('Unsafe generated test database name');
  }
  const owner = new pg.Client({ connectionString: source });
  let created = false;
  let pool: pg.Pool | undefined;
  try {
    await owner.connect();
    await owner.query(`CREATE DATABASE "${name}"`);
    created = true;
    const target = new URL(source);
    target.pathname = '/' + name;
    pool = new pg.Pool({ connectionString: target.toString(), max: 3 });
    const client = await pool.connect();
    try {
      expect(
        await applyIsolatedTestPlan(
          client,
          plan.filter((item) => Number(item.version) <= 225),
        ),
      ).toBe(220);
      await run(pool, client, plan);
    } finally {
      client.release();
    }
  } finally {
    try {
      await pool?.end();
      if (created) await owner.query(`DROP DATABASE "${name}"`);
    } finally {
      await owner.end();
    }
  }
}

async function ledger(pool: pg.Pool) {
  return (await pool.query('SELECT * FROM schema_migrations ORDER BY version')).rows;
}

const preservedTables = [
  'accounts',
  'profiles',
  'principals',
  'legacy_user_account_links',
  'capability_grants',
  'workspace_memberships',
  'classrooms',
  'classroom_memberships',
  'classroom_student_seats',
  'learner_identities',
  'learner_identity_links',
  'learning_activities',
  'learning_activity_versions',
  'question_bank_items',
  'question_versions',
  'question_answer_keys',
  'quiz_versions',
  'quiz_version_questions',
  'courses',
  'course_sections',
  'course_lessons',
  'course_versions',
  'classroom_course_runs',
  'classroom_course_run_lessons',
  'course_enrollments',
  'activity_runs',
  'activity_participations',
  'learning_attempts',
  'learning_submissions',
  'learning_evaluations',
  'assessment_results',
  'gradebook_entries',
  'projects',
  'project_drafts',
  'project_versions',
  'project_snapshots',
  'project_publications',
  'project_publication_state',
  'ai_paid_operation_quota',
] as const;

const copiedProjectOriginFields = [
  'copied_from_publication_id',
  'copied_from_revision_id',
  'copied_from_version_id',
  'copied_from_license',
] as const;

async function preservedData(pool: pg.Pool) {
  const result: Record<string, unknown[]> = {};
  // Only this fixed list of test-owned table identifiers is interpolated.
  for (const table of preservedTables) {
    // Normalize only known additive columns; all old and unknown future fields
    // remain covered by the strict before/after equality below.
    const addedColumns =
      table === 'learning_attempts'
        ? ['expires_at']
        : table === 'projects'
          ? [...copiedProjectOriginFields]
          : table === 'project_publication_state'
            ? [
                'acquisition_allowed',
                'acquisition_version',
                'reactions_enabled',
                'reactions_version',
                'comments_enabled',
                'comments_admin_enabled',
                'comments_version',
                'pinned_comment_id',
              ]
            : [];
    if (table === 'courses' || table === 'learning_activities') addedColumns.push('trashed_at');
    if (table === 'courses') addedColumns.push('enrollment_open');
    if (table === 'classrooms') addedColumns.push('standard_student_access');
    result[table] = (
      await pool.query(
        `SELECT to_jsonb(snapshot_row) - $1::text[] AS value
           FROM public.${table} snapshot_row
          ORDER BY (to_jsonb(snapshot_row) - $1::text[])::text`,
        [addedColumns],
      )
    ).rows;
  }
  return result;
}

async function seedOldContracts(pool: pg.Pool, client: pg.PoolClient) {
  const teacher = await seedTeacher(pool, 'joint-prefix');
  const identity = (
    await pool.query(
      'SELECT principal_id,account_id FROM legacy_user_account_links WHERE tenant_id=$1 AND user_id=$2',
      [teacher.tenantId, teacher.teacherId],
    )
  ).rows[0] as { principal_id: string; account_id: string };
  const principal = identity.principal_id;
  const account = identity.account_id;
  await pool.query(
    `INSERT INTO capability_grants(account_id,capability,state,policy_version,granted_by)
     VALUES($1,'platform_admin','verified','admin-stage-a-2026-08','admin')`,
    [account],
  );
  // Deliberately synthetic encrypted-key fields: SQL admission only, no provider
  // client or network call. The retired old choice must migrate without losing it.
  const configurationVersion = (
    await pool.query(
      `SELECT ai_admin_set_config($1,true,'deepseek','deepseek-chat','replace',
       'prefix-test-ciphertext','prefix-test-iv','prefix-test-auth-tag','prefix-test-key',
       'prefix-config-225',100) AS version`,
      [principal],
    )
  ).rows[0].version as string;
  const prompt = 'Preserve this pre-upgrade question';
  const request = randomUUID();
  const thread = (await pool.query('SELECT ai_chat_create($1) AS id', [principal])).rows[0]
    .id as string;
  expect(
    (
      await pool.query('SELECT ai_chat_begin_paid($1,$2,$3,$4,$5) AS admitted', [
        principal,
        thread,
        request,
        prompt,
        configurationVersion,
      ])
    ).rows[0].admitted,
  ).toBe(true);
  expect(
    (
      await pool.query(
        "SELECT ai_chat_finish($1,$2,$3,'Preserve the original answer','complete') AS ok",
        [principal, thread, request],
      )
    ).rows[0].ok,
  ).toBe(true);
  const deletedThread = (await pool.query('SELECT ai_chat_create($1) AS id', [principal])).rows[0]
    .id as string;
  const deletedRequest = randomUUID();
  expect(
    (
      await pool.query(
        "SELECT ai_chat_begin_paid($1,$2,$3,'Deleted history quota',$4) AS admitted",
        [principal, deletedThread, deletedRequest, configurationVersion],
      )
    ).rows[0].admitted,
  ).toBe(true);
  await pool.query('SELECT ai_chat_abort($1,$2,$3)', [principal, deletedThread, deletedRequest]);
  expect(
    (await pool.query('SELECT ai_chat_delete($1,$2) AS ok', [principal, deletedThread])).rows[0].ok,
  ).toBe(true);

  const classroom = (
    await pool.query(
      `INSERT INTO classrooms(tenant_id,school_id,academic_period_id,title,created_by)
     VALUES($1,$2,$3,'Prefix classroom',$4) RETURNING id`,
      [teacher.tenantId, teacher.schoolId, teacher.periodId, teacher.teacherId],
    )
  ).rows[0].id as string;
  await pool.query(
    `INSERT INTO classroom_memberships(tenant_id,classroom_id,user_id,account_id,member_role)
     VALUES($1,$2,$3,$4,'owner')`,
    [teacher.tenantId, classroom, teacher.teacherId, account],
  );
  // Prefix 0224 initializes both learner identity and principal in the canonical
  // Seat creation command; a direct INSERT does not provide that contract.
  const seat = (
    await pool.query(
      "SELECT id FROM classroom_management_add_seat($1,$2,'Prefix learner','prefix225',true)",
      [account, classroom],
    )
  ).rows[0].id as string;
  // Issuance starts at 'issued'; retain the original fixture's active Seat using
  // the historical update command, without rotating its valid StudentCode.
  expect(
    (
      await pool.query(
        `SELECT id,status FROM classroom_management_update_seat(
         $1,$2,$3,'Prefix learner','prefix225',true,'active',NULL)`,
        [account, classroom, seat],
      )
    ).rows,
  ).toEqual([{ id: seat, status: 'active' }]);
  const seatPrincipals = (
    await pool.query(
      "SELECT id,account_id FROM principals WHERE kind='student_seat' AND seat_id=$1",
      [seat],
    )
  ).rows;
  expect(seatPrincipals).toEqual([{ id: expect.any(String), account_id: null }]);
  const seatPrincipal = seatPrincipals[0].id as string;
  const policies = {
    attemptPolicy: { maxAttempts: 2 },
    resultSelectionPolicy: { mode: 'latest_accepted' },
    completionPolicy: { mode: 'accepted' },
    latePolicy: { mode: 'allow_until_close' },
    assessmentPolicy: { mode: 'manual' },
    feedbackReleasePolicy: { mode: 'immediate' },
  };
  // These rows are created under the OLD normalizer before the additive
  // authority repair. Full table snapshots below must preserve their old rules
  // and content digests byte-for-byte through the forward upgrade.
  const quizQuestion = (
    await pool.query(
      `SELECT * FROM question_version_create($1,$2,'school','boolean',
      '[{"type":"paragraph","text":"Historical Quiz?"}]'::jsonb,'{}'::jsonb,
      '{"value":true}'::jsonb,3,'Science','10-12',ARRAY['prefix'])`,
      [principal, teacher.tenantId],
    )
  ).rows[0];
  expect(quizQuestion.result_code).toBe('ok');
  const oldQuiz = (
    await pool.query(
      `SELECT * FROM quiz_version_create($1,$2,'Historical Quiz','Keep its rules',$3::jsonb,2,15,7500,'after_close')`,
      [principal, teacher.tenantId, JSON.stringify([quizQuestion.question_version_id])],
    )
  ).rows[0];
  expect(oldQuiz.result_code).toBe('ok');
  const oldCanonicalQuiz = (
    await pool.query(
      `SELECT * FROM learning_activity_create($1,$2,'school','private','quiz',
      'Old canonical Quiz','Keep frozen policy','graded',3,$3::jsonb,NULL,$4,NULL,NULL,'prefix-quiz-225')`,
      [principal, teacher.tenantId, JSON.stringify(policies), oldQuiz.quiz_version_id],
    )
  ).rows[0];
  expect(oldCanonicalQuiz.result_code).toBe('ok');
  const oldQuizVersion = (
    await pool.query(
      `SELECT * FROM learning_activity_publish($1,$2,$3,1,'prefix-quiz-publish-225')`,
      [principal, teacher.tenantId, oldCanonicalQuiz.activity_id],
    )
  ).rows[0];
  expect(oldQuizVersion.result_code).toBe('ok');
  expect(
    (
      await pool.query('SELECT policy_snapshot FROM learning_activity_versions WHERE id=$1', [
        oldQuizVersion.activity_version_id,
      ])
    ).rows[0].policy_snapshot,
  ).toMatchObject({
    attemptPolicy: { maxAttempts: 2, timeLimitMinutes: 15 },
    assessmentPolicy: { mode: 'automatic', passThresholdBasisPoints: 7500 },
    feedbackReleasePolicy: { mode: 'after_close' },
  });
  const activity = (
    await pool.query(
      `SELECT * FROM learning_activity_create($1,$2,'school','private','project',
       'Historical practice','Keep this exact activity','completion',NULL,$3::jsonb,
       'electronics',NULL,NULL,NULL,'prefix-activity-225')`,
      [principal, teacher.tenantId, JSON.stringify(policies)],
    )
  ).rows[0];
  expect(activity.result_code).toBe('ok');
  const activityPublication = (
    await pool.query(
      "SELECT * FROM learning_activity_publish($1,$2,$3,1,'prefix-activity-publish-225')",
      [principal, teacher.tenantId, activity.activity_id],
    )
  ).rows[0];
  expect(activityPublication.result_code).toBe('ok');
  const course = (
    await pool.query(
      `SELECT * FROM course_save_v2($1,$2,NULL,'Historical course','Keep its learner history',
       NULL,'private',NULL,'prefix-course-225')`,
      [principal, teacher.tenantId],
    )
  ).rows[0].id as string;
  const section = (
    await pool.query('SELECT section_id FROM course_outline_v3($1,$2,$3,$4) LIMIT 1', [
      course,
      principal,
      account,
      teacher.tenantId,
    ])
  ).rows[0].section_id as string;
  const lesson = (
    await pool.query(
      `SELECT course_lesson_save_v3($1,$2,$3,NULL,'Historical lesson',NULL,$4::jsonb,
       'assignment',NULL,15,$5) AS id`,
      [
        principal,
        course,
        section,
        JSON.stringify([{ id: 'intro', type: 'paragraph', text: 'Keep the lesson' }]),
        activityPublication.activity_version_id,
      ],
    )
  ).rows[0].id as string;
  const courseRevision = Number(
    (await pool.query('SELECT draft_revision FROM courses WHERE id=$1', [course])).rows[0]
      .draft_revision,
  );
  const publicationRequest = 'prefix-course-publish-225';
  const publication = (
    await pool.query('SELECT * FROM course_publish_v3($1,$2,$3,$4)', [
      principal,
      course,
      courseRevision,
      publicationRequest,
    ])
  ).rows[0];
  expect(publication).toMatchObject({ result_code: 'ok', version_number: 1, reused: false });
  const assignmentRequest = 'prefix-course-assign-225';
  const assignment = (
    await pool.query(
      "SELECT * FROM classroom_course_run_assign_v3($1,$2,$3,NULL,1,'named_learners',$4::uuid[],$5)",
      [principal, classroom, course, [seat], assignmentRequest],
    )
  ).rows[0];
  expect(assignment).toMatchObject({ result_code: 'ok', version_number: 1, reused: false });
  const participation = (
    await pool.query(
      `SELECT part.id,part.source_course_enrollment_id AS enrollment
     FROM activity_participations part JOIN activity_runs run ON run.id=part.activity_run_id
     WHERE run.source_course_run_id=$1`,
      [assignment.run_id],
    )
  ).rows;
  expect(participation).toHaveLength(1);
  // A real historical Attempt exists before the new nullable expiry column.
  // Preserve its complete old row, not a fabricated post-upgrade snapshot.
  await pool.query(
    `INSERT INTO learning_attempts
    (tenant_id,classroom_id,classroom_assignment_id,learning_activity_version_id,
     seat_id,learner_identity_id,activity_participation_id,attempt_number,state)
    SELECT run.tenant_id,run.classroom_id,run.source_classroom_assignment_id,
      run.learning_activity_version_id,$2,part.learner_identity_id,part.id,1,'closed'
    FROM activity_participations part JOIN activity_runs run ON run.id=part.activity_run_id
    WHERE part.id=$1`,
    [participation[0].id, seat],
  );

  // This historical command reads app.tenant_id. Keep its context and decision
  // on one connection/transaction; a prior autocommit query cannot supply it.
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.tenant_id',$1,true)", [teacher.tenantId]);
    expect(
      (
        await client.query(
          "SELECT * FROM activity_participation_excuse($1,$2,'Existing excused decision')",
          [principal, participation[0].id],
        )
      ).rows[0].result_code,
    ).toBe('ok');
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }

  const project = (
    await pool.query(
      `INSERT INTO projects(tenant_id,project_scope,module_key,title,owner_principal_id)
     VALUES($1,'personal','electronics','Historical public project',$2) RETURNING id`,
      [teacher.tenantId, principal],
    )
  ).rows[0].id as string;
  await pool.query(
    `INSERT INTO project_drafts(project_id,tenant_id,document_json,updated_by_principal_id)
     VALUES($1,$2,$3::jsonb,$4)`,
    [
      project,
      teacher.tenantId,
      JSON.stringify({ schemaVersion: 1, components: [], connections: [] }),
      principal,
    ],
  );
  await pool.query(
    `INSERT INTO project_snapshots(project_id,tenant_id,image,content_type,width,height,
       source_revision,captured_by_principal_id)
     VALUES($1,$2,$3,'image/png',16,16,1,$4)`,
    [project, teacher.tenantId, Buffer.alloc(64, 17), principal],
  );
  expect(
    (await pool.query('SELECT gallery_publish($1,$2) AS ok', [principal, project])).rows[0].ok,
  ).toBe(true);
  const projectPublication = (
    await pool.query(
      `SELECT state.id,revision.id AS revision_id,revision.schema_version
     FROM project_publication_state state JOIN project_publication_revisions revision
       ON revision.id=state.current_revision_id WHERE state.project_id=$1`,
      [project],
    )
  ).rows[0];
  expect(projectPublication.schema_version).toBe(1);
  return {
    principal,
    account,
    thread,
    request,
    prompt,
    deletedThread,
    deletedRequest,
    configurationVersion,
    classroom,
    seat,
    seatPrincipal,
    course,
    section,
    lesson,
    courseRevision,
    publicationRequest,
    publication,
    assignmentRequest,
    assignment,
    activityPublication,
    projectPublication,
  };
}

describe('joint AI, Courses, Portal and Projects supported-prefix upgrade', () => {
  it('upgrades real 0225 data through all pinned migrations without losing history or refunding quota', async () => {
    await withPrefixDatabase(async (pool, client, plan) => {
      const fixture = await seedOldContracts(pool, client);
      const beforeLedger = await ledger(pool);
      expect(
        beforeLedger.map(({ version, name, checksum }) => ({ version, name, checksum })),
      ).toEqual(
        plan
          .filter((item) => Number(item.version) <= 225)
          .map(({ version, name, checksum }) => ({ version, name, checksum })),
      );
      const normalizerSecurity = (
        await pool.query(
          `SELECT proowner,proacl,prosecdef,proconfig FROM pg_proc
          WHERE oid='learning_activity_normalize_draft(uuid,uuid,character varying,character varying,character varying,character varying,integer,jsonb,character varying,uuid,uuid,uuid)'::regprocedure`,
        )
      ).rows;
      const before = await preservedData(pool);
      expect(before.course_versions).toHaveLength(1);
      expect(before.course_enrollments).toHaveLength(1);
      expect(before.activity_participations).toHaveLength(1);
      expect(before.learning_attempts).toHaveLength(1);
      expect(before.project_versions).toHaveLength(1);
      expect(before.ai_paid_operation_quota).toHaveLength(2);
      const threads = (await pool.query('SELECT * FROM ai_assistant_threads ORDER BY id')).rows;
      const messages = (
        await pool.query('SELECT * FROM ai_assistant_messages ORDER BY created_at,id')
      ).rows;
      const quota = (
        await pool.query('SELECT * FROM ai_assistant_request_quota ORDER BY request_id')
      ).rows;
      expect(threads).toHaveLength(1);
      expect(messages).toHaveLength(2);
      expect(quota).toHaveLength(2);
      const config = (await pool.query('SELECT * FROM ai_assistant_config')).rows[0];
      const projectRevisions = (
        await pool.query('SELECT * FROM project_publication_revisions ORDER BY id')
      ).rows;
      expect(projectRevisions).toHaveLength(1);
      const completionBefore = (
        await pool.query(
          'SELECT learning_course_completion_internal(id) AS value FROM course_enrollments ORDER BY id',
        )
      ).rows;
      const participantFunctions = (
        await pool.query(
          `SELECT oid::regprocedure::text AS signature,prosrc,proowner,proacl,prosecdef,proconfig
         FROM pg_proc WHERE oid IN ('classroom_participant_roster(uuid,uuid)'::regprocedure,
           'classroom_participant_profile(uuid,uuid,uuid)'::regprocedure,
           'learning_canonical_evidence_for_teacher_account(uuid)'::regprocedure) ORDER BY oid::regprocedure::text`,
        )
      ).rows;
      expect(participantFunctions).toHaveLength(3);
      expect(
        validateMigrationHistory(new Map(beforeLedger.map((row) => [row.version, row])), plan).map(
          (item) => item.version,
        ),
      ).toEqual(upgradeArtifacts.map(([version]) => version));

      expect(await applyIsolatedTestPlan(client, plan)).toBe(upgradeArtifacts.length);
      const afterLedger = await ledger(pool);
      expect(afterLedger.filter((row) => Number(row.version) <= 225)).toEqual(beforeLedger);
      expect(
        afterLedger.map(({ version, name, checksum }) => ({ version, name, checksum })),
      ).toEqual(plan.map(({ version, name, checksum }) => ({ version, name, checksum })));
      expect(
        (
          await pool.query(
            'SELECT enabled,version FROM publication_acquisition_settings WHERE singleton_key',
          )
        ).rows,
      ).toEqual([{ enabled: false, version: 0 }]);
      expect(
        (
          await pool.query(
            'SELECT acquisition_allowed, acquisition_version, reactions_enabled, reactions_version, comments_admin_enabled, comments_enabled, comments_version, pinned_comment_id FROM project_publication_state ORDER BY id',
          )
        ).rows,
      ).toEqual(
        before.project_publication_state!.map(() => ({
          acquisition_allowed: false,
          acquisition_version: 0,
          reactions_enabled: true,
          reactions_version: 0,
          comments_admin_enabled: true,
          comments_enabled: true,
          comments_version: 0,
          pinned_comment_id: null,
        })),
      );
      expect(await preservedData(pool)).toEqual(before);
      // 0395 preserves every existing classroom's rules until an explicit teacher choice.
      expect(before.classrooms!.length).toBeGreaterThan(0);
      expect(
        (await pool.query('SELECT standard_student_access FROM public.classrooms')).rows,
      ).toEqual(before.classrooms!.map(() => ({ standard_student_access: false })));
      // Public editions predating the enrollment switch retain free enrollment.
      expect(
        (await pool.query('SELECT id FROM courses WHERE enrollment_open IS DISTINCT FROM true'))
          .rows,
      ).toEqual([]);
      // The new trash marker must leave every historical item in its old state.
      expect(
        (
          await pool.query(
            `SELECT id FROM courses WHERE trashed_at IS NOT NULL
         UNION ALL SELECT id FROM learning_activities WHERE trashed_at IS NOT NULL`,
          )
        ).rows,
      ).toEqual([]);
      expect(
        (await pool.query('SELECT expires_at FROM learning_attempts ORDER BY id')).rows,
      ).toEqual(before.learning_attempts!.map(() => ({ expires_at: null })));
      expect(
        (
          await pool.query(`SELECT
        (SELECT count(*) FROM quiz_attempt_states) AS states,
        (SELECT count(*) FROM quiz_attempt_start_receipts) AS receipts`)
        ).rows[0],
      ).toEqual({ states: '0', receipts: '0' });

      expect(
        (
          await pool.query(
            `SELECT proowner,proacl,prosecdef,proconfig FROM pg_proc
          WHERE oid='learning_activity_normalize_draft(uuid,uuid,character varying,character varying,character varying,character varying,integer,jsonb,character varying,uuid,uuid,uuid)'::regprocedure`,
          )
        ).rows,
      ).toEqual(normalizerSecurity);
      // New public-copy provenance columns must be NULL on every historical Project.
      expect(
        (
          await pool.query(
            `SELECT copied_from_publication_id, copied_from_revision_id,
                    copied_from_version_id, copied_from_license
               FROM public.projects ORDER BY id`,
          )
        ).rows,
      ).toEqual(
        before.projects!.map(() => ({
          copied_from_publication_id: null,
          copied_from_revision_id: null,
          copied_from_version_id: null,
          copied_from_license: null,
        })),
      );
      expect(
        (
          await pool.query(
            'SELECT learning_course_completion_internal(id) AS value FROM course_enrollments ORDER BY id',
          )
        ).rows,
      ).toEqual(completionBefore);
      expect((await pool.query('SELECT * FROM ai_assistant_threads ORDER BY id')).rows).toEqual(
        threads.map((row) => ({
          ...row,
          owner_principal_id: fixture.principal,
          archived_at: null,
          next_message_ordinal: '2',
        })),
      );
      const userMessage = messages.find((row) => row.role === 'user');
      expect(userMessage).toBeDefined();
      expect(
        (await pool.query('SELECT * FROM ai_assistant_messages ORDER BY created_at,id')).rows,
      ).toEqual(
        messages.map((row, index) => ({
          ...row,
          owner_principal_id: fixture.principal,
          ordinal: String(index + 1),
          source_user_message_id: row.role === 'assistant' ? userMessage!.id : null,
        })),
      );
      expect(
        (await pool.query('SELECT * FROM ai_assistant_request_quota ORDER BY request_id')).rows,
      ).toEqual(quota.map((row) => ({ ...row, owner_principal_id: fixture.principal })));
      // Adding a provider must not retimestamp the slots created by migration 0227.
      const providerCatalogAppliedAt = afterLedger.find(
        (row) => row.version === '0227',
      )!.applied_at;
      const cloudProviderAppliedAt = afterLedger.find((row) => row.version === '0252')!.applied_at;
      const polzaProviderAppliedAt = afterLedger.find((row) => row.version === '0297')!.applied_at;
      const migratedConfig = (await pool.query('SELECT * FROM ai_assistant_config')).rows[0];
      expect(migratedConfig).toEqual({
        ...config,
        model: 'deepseek-flash',
        enabled: false,
        configuration_version: String(Number(config.configuration_version) + 1),
        migrated_from_model: 'deepseek-chat',
        updated_at: providerCatalogAppliedAt,
      });
      expect(migratedConfig.updated_at.getTime()).toBeGreaterThanOrEqual(
        config.updated_at.getTime(),
      );
      expect(
        (await pool.query('SELECT * FROM ai_provider_settings ORDER BY provider')).rows,
      ).toEqual([
        {
          provider: 'deepseek',
          enabled: false,
          revision: '1',
          model: 'deepseek-flash',
          api_key_ciphertext: config.api_key_ciphertext,
          api_key_iv: config.api_key_iv,
          api_key_auth_tag: config.api_key_auth_tag,
          key_fingerprint: config.key_fingerprint,
          updated_at: migratedConfig.updated_at,
        },
        {
          provider: 'ollama-cloud',
          enabled: false,
          revision: '1',
          model: 'gemma4:31b',
          api_key_ciphertext: null,
          api_key_iv: null,
          api_key_auth_tag: null,
          key_fingerprint: null,
          updated_at: cloudProviderAppliedAt,
        },
        {
          provider: 'openai',
          enabled: false,
          revision: '1',
          model: 'gpt-6-luna',
          api_key_ciphertext: null,
          api_key_iv: null,
          api_key_auth_tag: null,
          key_fingerprint: null,
          updated_at: providerCatalogAppliedAt,
        },
        {
          provider: 'polza',
          enabled: false,
          revision: '1',
          model: 'polza/unconfigured',
          api_key_ciphertext: null,
          api_key_iv: null,
          api_key_auth_tag: null,
          key_fingerprint: null,
          updated_at: polzaProviderAppliedAt,
        },
      ]);
      expect(
        (await pool.query('SELECT ai_student_access($1) AS value', [fixture.seat])).rows[0].value,
      ).toEqual({
        canGenerate: false,
        reason: 'ai_teacher_permission_required',
        rating: null,
        minimumRating: 50,
      });
      expect(
        (await pool.query('SELECT ai_access_owner($1,NULL) AS owner', [fixture.seatPrincipal]))
          .rows[0].owner,
      ).toBe(fixture.seatPrincipal);
      for (const table of [
        'ai_classroom_policies',
        'ai_seat_overrides',
        'ai_assistant_regenerations',
        'ai_attachment_uploads',
        'ai_attachment_message_receipts',
        'ai_attachment_bindings',
      ]) {
        expect(
          (await pool.query(`SELECT count(*)::int AS count FROM ${table}`)).rows[0].count,
        ).toBe(0);
      }
      const privateAttachments = (
        await pool.query(
          `SELECT relname,relrowsecurity,relforcerowsecurity,
           has_table_privilege('asalab_app',oid,'SELECT') AS runtime_read
         FROM pg_class WHERE oid IN ('ai_attachment_uploads'::regclass,
           'ai_attachment_message_receipts'::regclass,'ai_attachment_bindings'::regclass) ORDER BY relname`,
        )
      ).rows;
      expect(privateAttachments).toEqual(
        ['ai_attachment_bindings', 'ai_attachment_message_receipts', 'ai_attachment_uploads'].map(
          (relname) => ({
            relname,
            relrowsecurity: true,
            relforcerowsecurity: true,
            runtime_read: false,
          }),
        ),
      );

      expect(
        (
          await pool.query(
            'SELECT pointer,pin_kind,available,version_id FROM course_author_version_pins($1,$2,$3)',
            [fixture.principal, fixture.course, fixture.publication.version_id],
          )
        ).rows,
      ).toEqual([
        {
          pointer: '/sections/0/lessons/0/assignment',
          pin_kind: 'project',
          available: true,
          version_id: fixture.activityPublication.activity_version_id,
        },
      ]);
      expect(
        (
          await pool.query('SELECT result_code FROM course_prepublication_validation_v2($1,$2)', [
            fixture.principal,
            fixture.course,
          ])
        ).rows,
      ).toEqual([{ result_code: 'ok' }]);
      expect(
        (
          await pool.query('SELECT * FROM course_publish_v4($1,$2,$3,$4)', [
            fixture.principal,
            fixture.course,
            fixture.courseRevision,
            fixture.publicationRequest,
          ])
        ).rows[0],
      ).toMatchObject({
        result_code: 'ok',
        version_id: fixture.publication.version_id,
        version_number: 1,
        reused: true,
      });
      expect(
        (
          await pool.query(
            "SELECT * FROM classroom_course_run_assign_v3($1,$2,$3,NULL,1,'named_learners',$4::uuid[],$5)",
            [
              fixture.principal,
              fixture.classroom,
              fixture.course,
              [fixture.seat],
              fixture.assignmentRequest,
            ],
          )
        ).rows,
      ).toEqual([
        { result_code: 'ok', run_id: fixture.assignment.run_id, version_number: 1, reused: true },
      ]);
      const afterFunctions = (
        await pool.query(
          `SELECT oid::regprocedure::text AS signature,prosrc,proowner,proacl,prosecdef,proconfig
         FROM pg_proc WHERE oid IN ('classroom_participant_roster(uuid,uuid)'::regprocedure,
           'classroom_participant_profile(uuid,uuid,uuid)'::regprocedure,
           'learning_canonical_evidence_for_teacher_account(uuid)'::regprocedure) ORDER BY oid::regprocedure::text`,
        )
      ).rows;
      // Only the profile body changes in pinned migration 0394. Compare the exact
      // source as installed, retaining the old ACL, owner and security checks.
      const profileBody = plan
        .find((item) => item.version === '0394')!
        .sql.match(
          /FUNCTION public\.classroom_participant_profile\([^$]+AS \$\$([\s\S]*?)\$\$;/,
        )?.[1];
      expect(profileBody).toContain('{student,lastLoginAt}');
      expect(afterFunctions).toEqual(
        participantFunctions.map((row) => ({
          ...row,
          prosrc:
            row.signature === 'classroom_participant_profile(uuid,uuid,uuid)'
              ? profileBody
              : row.prosrc,
          proconfig: [
            ...(row.proconfig ?? []).filter((setting: string) => !setting.startsWith('jit=')),
            'jit=off',
          ],
        })),
      );
      expect(
        (await pool.query('SELECT * FROM project_publication_revisions ORDER BY id')).rows,
      ).toEqual(
        projectRevisions.map((row) => ({
          ...row,
          module_key: null,
          author_label: null,
          preview_image: null,
          preview_content_type: null,
          preview_width: null,
          preview_height: null,
        })),
      );
      expect(
        (
          await pool.query('SELECT * FROM public_projects_read($1,NULL,NULL,1,0)', [
            fixture.projectPublication.id,
          ])
        ).rows,
      ).toEqual([]);

      // Old request identities still replay without recharging; deletion did not
      // erase the second request's non-refundable tombstone during backfill.
      expect(
        (
          await pool.query('SELECT ai_chat_begin_paid($1,$2,$3,$4,$5) AS admitted', [
            fixture.principal,
            fixture.thread,
            fixture.request,
            fixture.prompt,
            fixture.configurationVersion,
          ])
        ).rows[0].admitted,
      ).toBe(false);
      await expect(
        pool.query("SELECT ai_chat_begin_paid($1,$2,$3,'Deleted history quota',$4)", [
          fixture.principal,
          fixture.deletedThread,
          fixture.deletedRequest,
          fixture.configurationVersion,
        ]),
      ).rejects.toMatchObject({ code: '22023', message: 'AI_REQUEST_ID_REUSED' });
      expect(await preservedData(pool)).toEqual(before);
      expect(
        (await pool.query('SELECT * FROM ai_assistant_request_quota ORDER BY request_id')).rows,
      ).toEqual(quota.map((row) => ({ ...row, owner_principal_id: fixture.principal })));

      const beforeRepeat = {
        data: await preservedData(pool),
        threads: (await pool.query('SELECT * FROM ai_assistant_threads ORDER BY id')).rows,
        messages: (await pool.query('SELECT * FROM ai_assistant_messages ORDER BY created_at,id'))
          .rows,
        config: (await pool.query('SELECT * FROM ai_assistant_config')).rows,
        providers: (await pool.query('SELECT * FROM ai_provider_settings ORDER BY provider')).rows,
        revisions: (await pool.query('SELECT * FROM project_publication_revisions ORDER BY id'))
          .rows,
      };
      expect(await applyIsolatedTestPlan(client, plan)).toBe(0);
      expect(await ledger(pool)).toEqual(afterLedger);
      expect({
        data: await preservedData(pool),
        threads: (await pool.query('SELECT * FROM ai_assistant_threads ORDER BY id')).rows,
        messages: (await pool.query('SELECT * FROM ai_assistant_messages ORDER BY created_at,id'))
          .rows,
        config: (await pool.query('SELECT * FROM ai_assistant_config')).rows,
        providers: (await pool.query('SELECT * FROM ai_provider_settings ORDER BY provider')).rows,
        revisions: (await pool.query('SELECT * FROM project_publication_revisions ORDER BY id'))
          .rows,
      }).toEqual(beforeRepeat);
    });
  }, 60_000);

  it.each([
    {
      history: '0233 without AI/Courses',
      applied: ['0233'],
      missing: ['0226', '0227', '0228', '0229', '0230', '0231', '0232'],
      frontier: '0233',
    },
    {
      history: '0234 without lower pending migrations',
      applied: ['0234'],
      missing: ['0226', '0227', '0228', '0229', '0230', '0231', '0232', '0233'],
      frontier: '0234',
    },
    {
      history: 'Courses first without AI',
      applied: ['0230', '0231', '0232'],
      missing: ['0226', '0227', '0228', '0229'],
      frontier: '0232',
    },
  ])(
    'rejects actually applied unsupported $history before any pending SQL',
    async ({ applied, missing, frontier }) => {
      await withPrefixDatabase(async (pool, client, plan) => {
        // These are deliberate unsupported negative fixtures in private databases,
        // not fake ledger rows and not newly supported release histories.
        expect(
          await applyIsolatedTestPlan(
            client,
            plan.filter((item) => applied.includes(item.version)),
          ),
        ).toBe(applied.length);
        const before = await ledger(pool);
        expect(before.filter((row) => Number(row.version) > 225).map((row) => row.version)).toEqual(
          applied,
        );
        const pendingSql = new Set(
          plan
            .filter((item) => !before.some((row) => row.version === item.version))
            .map((item) => item.sql),
        );
        const submitted = vi.spyOn(client, 'query');
        try {
          await expect(applyIsolatedTestPlan(client, plan)).rejects.toThrow(
            `Forbidden out-of-order pending migration(s): ${missing.join(', ')}; maximum applied migration version is ${frontier}. New additive migrations must use a version greater than every applied migration.`,
          );
          expect(
            submitted.mock.calls.some(([sql]) => typeof sql === 'string' && pendingSql.has(sql)),
          ).toBe(false);
        } finally {
          submitted.mockRestore();
        }
        expect(await ledger(pool)).toEqual(before);
        expect(
          (
            await pool.query(
              "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='ai_assistant_threads' AND column_name='owner_principal_id'",
            )
          ).rows,
        ).toEqual([]);
      });
    },
    60_000,
  );
});
