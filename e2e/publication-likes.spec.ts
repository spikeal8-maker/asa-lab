import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import { expect, test as base, type Page, type BrowserContext } from '@playwright/test';
import { e2eAdminPool } from './seed';
const EVIDENCE = 'e2e/artifacts/publication-likes';
const headers = (page: Page) => ({ origin: new URL(page.url()).origin });
type State = Awaited<ReturnType<BrowserContext['storageState']>>;
const test = base.extend<object, { actors: { authorId: string; author: State; moderator: State } }>(
  {
    actors: [
      async ({ browser }, use, workerInfo) => {
        const baseURL = workerInfo.project.use.baseURL;
        if (
          !baseURL ||
          !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname) ||
          !process.env.TEST_DATABASE_URL ||
          !new URL(process.env.TEST_DATABASE_URL).pathname.endsWith('_test')
        )
          throw Error('Isolated publication-likes runtime required');
        const contexts = await Promise.all([
          browser.newContext({ baseURL }),
          browser.newContext({ baseURL }),
        ]);
        const db = e2eAdminPool();
        try {
          const [author, moderator] = await Promise.all(contexts.map((c) => c.newPage()));
          const authorId = await register(author, 'Автор без собственного лайка');
          const adminId = await register(moderator, 'Администратор реакций');
          await db.query("UPDATE accounts SET email_verification_state='verified' WHERE id=$1", [
            adminId,
          ]);
          await db.query(
            "INSERT INTO capability_grants(account_id,capability,state,policy_version,granted_by) VALUES($1,'platform_admin','verified','publication-likes-test','migration')",
            [adminId],
          );
          // Reuse real server-issued identities; each scenario still gets separate
          // browser contexts and projects. No IP spoofing or rate-limit bypass.
          const states = await Promise.all(contexts.map((c) => c.storageState()));
          await use({ authorId, author: states[0], moderator: states[1] });
        } finally {
          await Promise.all(contexts.map((c) => c.close()));
          await db.end();
        }
      },
      { scope: 'worker' },
    ],
  },
);
async function register(page: Page, label: string) {
  await page.goto('/#/explore');
  const id = randomUUID().replaceAll('-', '');
  const response = await page.request.post('/api/auth/register', {
    headers: headers(page),
    data: {
      email: `likes-${id}@isolated.test`,
      username: `likes_${id.slice(0, 24)}`,
      displayName: label,
      password: `Likes-${id}-Password`,
      birthDate: '1990-01-01',
      country: 'RU',
    },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).user.id as string;
}
async function pupil(teacher: Page, reader: Page) {
  expect(
    (
      await teacher.request.post('/api/capabilities/educator/self-attest', {
        headers: headers(teacher),
        data: {},
      })
    ).status(),
  ).toBe(201);
  const made = await teacher.request.post('/api/classrooms', {
    headers: { ...headers(teacher), 'idempotency-key': randomUUID() },
    data: {
      title: 'Likes default-OFF class',
      ageBand: 'mixed',
      topicKeys: [],
      safeModeDefault: true,
    },
  });
  expect(made.status()).toBe(201);
  const id = (await made.json()).classroom.id;
  const detail = await teacher.request.get(`/api/classrooms/${id}`);
  const code = (await detail.json()).classroom.joinCode;
  const added = await teacher.request.post(`/api/classrooms/${id}/seats`, {
    headers: headers(teacher),
    data: { displayLabel: 'Ученик читатель', safeMode: true },
  });
  expect(added.status()).toBe(201);
  const student = (await added.json()).student;
  // Deliberately leave publication and download OFF; liking is independent.
  await reader.goto('/#/explore');
  const joined = await reader.request.post('/api/class-join/studentseat', {
    headers: headers(reader),
    data: { code, studentCode: student.studentCode },
  });
  expect(joined.status()).toBe(200);
}
for (const { width, seat } of [
  { width: 1440, seat: false },
  { width: 390, seat: true },
]) {
  test(`${seat ? 'Seat' : 'Account'} likes persist and admin controls work at ${width}px`, async ({
    browser,
    actors,
  }) => {
    const db = e2eAdminPool();
    const contexts = await Promise.all(
      [1440, width, 1440].map((w, index) =>
        browser.newContext({
          viewport: { width: w, height: 1000 },
          storageState:
            index === 0
              ? actors.author
              : index === 2
                ? actors.moderator
                : { cookies: [], origins: [] },
        }),
      ),
    );
    const [author, reader, moderator] = await Promise.all(contexts.map((c) => c.newPage()));
    await Promise.all([author, reader, moderator].map((page) => page.goto('/#/explore')));
    let source: string | undefined;
    try {
      mkdirSync(EVIDENCE, { recursive: true });
      const build = JSON.parse(readFileSync('apps/web/dist/build-metadata.json', 'utf8'));
      expect(build.revision).toBe(process.env.ASA_BUILD_REVISION);
      const authorId = actors.authorId;
      if (seat) await pupil(moderator, reader);
      else await register(reader, 'Читатель публикации');
      const created = await author.request.post('/api/projects', {
        headers: { ...headers(author), 'idempotency-key': randomUUID() },
        data: { scope: 'personal', module: 'three-d', title: `Like source ${randomUUID()}` },
      });
      expect(created.status()).toBe(201);
      source = (await created.json()).project.id;
      const png = new PNG({ width: 32, height: 32 });
      png.data.fill(255);
      const snapshot = await author.request.put(`/api/projects/${source}/snapshot`, {
        headers: headers(author),
        data: {
          sourceRevision: 1,
          imageDataUrl: `data:image/png;base64,${PNG.sync.write(png).toString('base64')}`,
        },
      });
      expect(snapshot.status()).toBe(200);
      const published = await author.request.post(`/api/projects/${source}/publication`, {
        headers: headers(author),
        data: { license: 'reserved' },
      });
      expect(published.status()).toBe(200);
      const publication = (await published.json()).publication;
      const path = `/#/public-projects/${publication.publicationId}`;
      await author.goto(path);
      // API registration/join changes cookies, not the mounted SPA identity.
      await author.reload();
      await expect(author.getByTestId('publication-like-button')).toBeVisible();
      await expect(author.getByTestId('publication-like-button')).toBeDisabled();
      await expect(author.getByTestId('publication-like-button')).toHaveAttribute(
        'title',
        'Это ваша работа',
      );
      expect(
        (
          await db.query(
            'SELECT account_id FROM principals WHERE id=(SELECT owner_principal_id FROM projects WHERE id=$1)',
            [source],
          )
        ).rows[0].account_id,
      ).toBe(authorId);
      await reader.goto(path);
      await reader.reload();
      const button = reader.getByTestId('publication-like-button');
      await expect(button).toBeVisible();
      await expect(button).toBeEnabled();
      await expect(reader.getByTestId('publication-like-count')).toHaveText('0');
      const saved = reader.waitForResponse(
        (r) =>
          r.url().endsWith(`/api/public-projects/${publication.publicationId}/like`) &&
          r.request().method() === 'PUT',
      );
      await button.click();
      expect((await saved).status()).toBe(200);
      await expect(button).toHaveAttribute('aria-pressed', 'true');
      await expect(reader.getByTestId('publication-like-count')).toHaveText('1');
      await reader.reload();
      await expect(button).toHaveAttribute('aria-pressed', 'true');
      await expect(reader.getByTestId('publication-like-count')).toHaveText('1');
      const updatedTitle = 'Обновлённый проект ' + randomUUID().slice(0, 8);
      const republished = await author.request.post(`/api/projects/${source}/publication`, {
        headers: headers(author),
        data: { title: updatedTitle, license: 'reserved' },
      });
      expect(republished.status()).toBe(200);
      await reader.reload();
      await expect(button).toHaveAttribute('aria-pressed', 'true');
      await reader.screenshot({
        path: `${EVIDENCE}/${seat ? 'seat' : 'account'}-${width}-liked.png`,
        fullPage: true,
      });
      expect(
        await reader.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      await moderator.goto('/#/admin/publications');
      // API registration seeded cookies/capabilities, not the already mounted SPA.
      // Re-enter through the normal identity bootstrap, as the existing moderation suite does.
      await moderator.reload();
      await expect(
        moderator.getByRole('heading', { name: 'Публикации', exact: true }),
      ).toBeVisible();
      // Ground this selector in the actual publication list item rather than a global dialog.
      const item = moderator
        .locator('.admin-publications-list > li')
        .filter({ hasText: updatedTitle });
      await expect(item).toBeVisible();
      const more = item.getByRole('button', { name: 'Ещё действия', exact: true });
      const reactions = item.getByTestId('admin-publication-reactions');
      await expect(reactions).not.toBeVisible();
      await more.click();
      await expect(reactions).toContainText('1 нравится · Реакции включены');
      await expect(reactions.locator('input, textarea')).toHaveCount(0);
      // Real user reactions change neither publication revision nor admin CAS.
      // A successful list refresh must still replace the displayed count.
      for (const expectedCount of ['0', '1']) {
        const reaction = reader.waitForResponse(
          (r) =>
            r.url().endsWith(`/api/public-projects/${publication.publicationId}/like`) &&
            r.request().method() === 'PUT',
        );
        await button.click();
        expect((await reaction).status()).toBe(200);
        await expect(reader.getByTestId('publication-like-count')).toHaveText(expectedCount);
        await moderator.getByRole('button', { name: 'Обновить', exact: true }).click();
        await expect(more).toHaveAttribute('aria-expanded', 'true');
        await expect(reactions).toContainText(`${expectedCount} нравится`);
        if (expectedCount === '0') {
          await moderator.screenshot({
            path: `${EVIDENCE}/${seat ? 'seat' : 'account'}-admin-refreshed-count.png`,
            fullPage: true,
          });
        }
      }
      const disabled = moderator.waitForResponse(
        (r) =>
          r.url().endsWith(`/${publication.publicationId}/reactions`) &&
          r.request().method() === 'POST',
      );
      await reactions.getByRole('button', { name: 'Отключить реакции', exact: true }).click();
      expect((await disabled).ok()).toBe(true);
      await expect(reactions).toContainText('1 нравится · Реакции выключены');
      await moderator.screenshot({
        path: `${EVIDENCE}/${seat ? 'seat' : 'account'}-admin-disabled.png`,
        fullPage: true,
      });
      await reader.reload();
      await expect(button).toHaveAttribute('aria-pressed', 'true');
      await expect(button).toBeEnabled();
      await button.click();
      await expect(button).toHaveAttribute('aria-pressed', 'false');
      await expect(reader.getByTestId('publication-like-count')).toHaveText('0');
      await expect(button).toBeDisabled();
      await reactions.getByRole('button', { name: 'Включить реакции', exact: true }).click();
      await expect(reactions).toContainText('0 нравится · Реакции включены');
      await reader.reload();
      await expect(button).toBeEnabled();
      await expect(button).toHaveAttribute('aria-pressed', 'false');
      const audit = (
        await db.query(
          "SELECT reason_text FROM administrative_audit_events WHERE action='publication.reactions' AND target_id=$1",
          [publication.publicationId],
        )
      ).rows;
      expect(audit).toHaveLength(2);
      expect(audit).toEqual(
        expect.arrayContaining([
          { reason_text: 'Реакции запрещены' },
          { reason_text: 'Реакции разрешены' },
        ]),
      );
      writeFileSync(
        `${EVIDENCE}/${seat ? 'seat' : 'account'}-receipt.json`,
        JSON.stringify(
          {
            revision: build.revision,
            width,
            seat,
            publicationId: publication.publicationId,
            retainedAfterReload: true,
            retainedAfterUpdate: true,
            disabledWithAudit: true,
            unlikeWhileDisabled: true,
          },
          null,
          2,
        ),
      );
    } finally {
      if (source)
        await db.query(
          "UPDATE project_publication_state SET state='revoked',revoked_at=now() WHERE project_id=$1",
          [source],
        );
      await Promise.all(contexts.map((c) => c.close()));
      await db.end();
    }
  });
}
