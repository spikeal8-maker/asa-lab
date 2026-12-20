import { expect, type Browser, type Page } from '@playwright/test';
import {
  loginWithOrganization,
  isolateOptionalMaxSdk,
  type OrganizationCredentials,
} from './organization-login';
import { openPortalSection } from './portal-navigation';

export function issuanceFixture(teacher: () => OrganizationCredentials) {
  const keys = new Map<string, string>();
  async function createClassWithStudents(
    page: Page,
    className: string,
    students: ReadonlyArray<{ label: string; handle: string }>,
    alreadyAuthenticated = false,
  ): Promise<string> {
    if (!alreadyAuthenticated) {
      await isolateOptionalMaxSdk(page.context());
      await loginWithOrganization(page, teacher());
    }
    await openPortalSection(page, 'Классы');
    await page
      .getByRole('button', { name: /^Создать(?: новый)? класс$/ })
      .first()
      .click();
    const create = page.getByRole('dialog', { name: 'Создать класс' });
    await create.getByLabel('Название класса').fill(className);
    await create.getByRole('button', { name: 'Создать', exact: true }).click();
    await page
      .getByTestId('classroom-card')
      .filter({ hasText: className })
      .locator('.classroom-row-title')
      .click();
    await page.locator('.classroom-code-chip').click();
    const joinCode = (await page.locator('.classroom-code-chip').innerText()).trim();
    for (const student of students) {
      await page.getByRole('button', { name: 'Добавить ученика' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('Имя в списке класса').fill(student.label);
      await dialog.getByRole('button', { name: 'Добавить', exact: true }).click();
      await expect(dialog).toBeHidden();
      const rosterRow = page.getByRole('row').filter({ hasText: student.label });
      await rosterRow.locator('.classroom-login-handle').click();
      const studentCode = (await rosterRow.locator('.classroom-login-handle').innerText()).trim();
      expect(studentCode).toMatch(/^[2346789ACDEFGHJKMNPQRTUVWXYacdefghjkmnpqrtuvwxy]{6}$/);
      keys.set(student.handle, studentCode);
    }
    return joinCode;
  }

  async function openAssignments(page: Page): Promise<void> {
    await page
      .getByRole('navigation', { name: 'Разделы класса' })
      .getByRole('button', { name: 'Обучение', exact: true })
      .click();
    await page
      .getByRole('navigation', { name: 'Материалы класса' })
      .getByRole('button', { name: 'Отдельные задания', exact: true })
      .click();
    await expect(page.getByRole('heading', { name: 'Задания класса' })).toBeVisible();
  }

  async function learnerAssignments(
    browser: Browser,
    joinCode: string,
    handle: string,
  ): Promise<{ context: import('@playwright/test').BrowserContext; page: Page }> {
    const context = await browser.newContext();
    const page = await context.newPage();
    await isolateOptionalMaxSdk(context);
    await page.goto(`/#/join-class?code=${encodeURIComponent(joinCode)}`);
    await expect(page.getByLabel('Код ученика', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Продолжить', exact: true })).toHaveCount(0);
    await page.getByLabel('Код ученика', { exact: true }).fill(keys.get(handle)!);
    await page.getByRole('button', { name: 'Войти', exact: true }).click();
    await openPortalSection(page, 'Моё обучение');
    await page
      .getByRole('navigation', { name: 'Разделы моего обучения' })
      .getByRole('link', { name: 'Задания', exact: true })
      .click();
    return { context, page };
  }

  return { createClassWithStudents, openAssignments, learnerAssignments };
}
