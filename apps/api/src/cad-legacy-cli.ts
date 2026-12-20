import pg from 'pg';
import { CadCopyError, runCadLegacyCopy, type CopyMode } from './cad-legacy-copies.js';

interface Candidate {
  id: string;
  tenant_id: string;
  owner_principal_id: string | null;
  project_scope: string;
  status: string;
  account_active: boolean;
  revision: number | null;
}

// Invoke in the isolated test compose project's migration container. Its
// existing credentials are read here only, never accepted on the command line.
export function copyOptions(argv: string[], env: NodeJS.ProcessEnv) {
  const mode = argv[0] ?? '--plan';
  if (argv.length > 1 || !['--plan', '--apply', '--verify'].includes(mode))
    throw new Error('Укажите --plan, --apply или --verify.');
  const { MIGRATION_DATABASE_URL: url, ASA_APP_DB_PASSWORD: password } = env;
  if (
    !url ||
    !password ||
    env.MIGRATION_EXPECT_DATABASE !== 'asalab_test' ||
    env.MIGRATION_CONFIRM !== 'APPLY:asalab_test'
  )
    throw new Error('Требуется изолированная тестовая БД.');
  const db = new URL(url);
  if (
    !['postgres:', 'postgresql:'].includes(db.protocol) ||
    db.hostname !== 'postgres' ||
    db.port !== '5432' ||
    db.pathname !== '/asalab_test' ||
    db.search ||
    db.hash
  )
    throw new Error('Подключение к этой базе не разрешено.');
  db.username = 'asalab_app';
  db.password = password;
  return { mode: mode.slice(2) as CopyMode, catalogUrl: url, runtimeUrl: db.href };
}

async function main() {
  const { mode, catalogUrl, runtimeUrl } = copyOptions(process.argv.slice(2), process.env);
  const readOnly = '-c default_transaction_read_only=on';
  const catalog = new pg.Client({ connectionString: catalogUrl, options: readOnly });
  const pool = new pg.Pool({
    connectionString: runtimeUrl,
    max: 1,
    ...(mode === 'apply' ? {} : { options: readOnly }),
  });
  try {
    await catalog.connect();
    const checks = await pool.query<{ ok: boolean }>(
      "SELECT current_database()='asalab_test' AND current_user='asalab_app' AND to_regclass('public.cad_legacy_copies') IS NOT NULL AS ok",
    );
    if (!checks.rows[0].ok) throw new Error('Проверьте роль приложения и наличие миграции 0377.');
    // The privileged read sees only candidate keys and eligibility. Access to
    // every model and all writes use the exact same RLS path as the browser.
    const candidates = await catalog.query<Candidate>(
      `SELECT p.id,p.tenant_id,p.owner_principal_id,p.project_scope,p.status,d.revision,
              (actor.kind='account' AND a.status='active') AS account_active
         FROM public.projects p
         LEFT JOIN public.project_drafts d ON d.project_id=p.id AND d.tenant_id=p.tenant_id
         LEFT JOIN public.principals actor ON actor.id=p.owner_principal_id
         LEFT JOIN public.accounts a ON a.id=actor.account_id
        WHERE p.module_key='three-d' AND current_database()='asalab_test' ORDER BY p.id`,
    );
    const results = [];
    for (const row of candidates.rows) {
      const sourceProjectId = row.id;
      if (
        row.project_scope !== 'personal' ||
        row.status !== 'active' ||
        !row.owner_principal_id ||
        !row.account_active ||
        !row.revision
      ) {
        results.push({ sourceProjectId, status: 'skipped', reason: 'ineligible' });
        continue;
      }
      try {
        results.push(
          await runCadLegacyCopy(
            pool,
            row.tenant_id,
            row.owner_principal_id,
            row.id,
            mode,
            row.revision,
          ),
        );
      } catch (error) {
        const expected = error instanceof CadCopyError;
        const skipped = expected && [404, 422].includes(error.getStatus());
        results.push({
          sourceProjectId,
          status: skipped ? 'skipped' : 'failed',
          reason: expected ? error.reason : 'storage_error',
          ...(expected ? { message: error.message } : {}),
        });
        if (!skipped) process.exitCode = 1;
      }
    }
    console.log(JSON.stringify({ mode, total: results.length, results }, null, 2));
  } finally {
    await catalog.end();
    await pool.end();
  }
}

if (require.main === module) {
  void main().catch(() => {
    console.error(
      'Перенос не выполнен. Проверьте тестовую БД asalab_test, миграцию 0377 и режим --plan, --apply или --verify.',
    );
    process.exitCode = 1;
  });
}
