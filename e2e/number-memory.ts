import { expect, test } from '@playwright/test';
import { e2eAdminPool, seedTeacher } from './seed';
import { loginWithOrganization } from './organization-login';

test('Number memory verifies the answer once, refreshes the fourth award and keeps the best score', async ({
  page,
}, info) => {
  test.setTimeout(80000);
  const db = e2eAdminPool();
  try {
    const credentials = await seedTeacher(db, 'number-memory');
    const scores = '/api/games/champions/memory';
    const honors = '/api/games/avatar-honors';
    const initialHonors = page.waitForResponse((r) => new URL(r.url()).pathname === honors);
    await loginWithOrganization(page, credentials);
    expect((await initialHonors).ok()).toBe(true);
    const writes: string[] = [];
    page.on('request', (req) => {
      if (req.method() === 'POST' && new URL(req.url()).pathname.includes('/projects'))
        writes.push(req.url());
    });
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const number = page.locator('.nm-show .nm-number');
    const read = async () => {
      await expect(number).toBeVisible();
      return (await number.textContent())!;
    };
    await page.goto('/#/games');
    const initialScores = page.waitForResponse((r) => new URL(r.url()).pathname === scores);
    await button('Играть: Запомни число').click();
    expect((await initialScores).ok()).toBe(true);
    await expect(button('На рекорд')).toBeVisible();
    const ring = page.locator('.portal-user-avatar .avatar-medals .honor-memory').first();
    await expect(ring).toHaveCount(0);
    const reads = { scores: 0, honors: 0 };
    const rounds: number[] = [];
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (req.method() === 'GET') {
        if (url.pathname === scores) reads.scores++;
        if (url.pathname === honors && !url.searchParams.has('classroom')) reads.honors++;
      }
      if (url.pathname === '/api/games/memory/round' && req.method() === 'POST')
        rounds.push(req.postDataJSON().answer?.length ?? 0);
    });
    await page.screenshot({ path: info.outputPath('memory-desktop.png') });
    await page.setViewportSize({ width: 360, height: 740 });
    await button('На рекорд').click();
    const first = await read();
    expect(first).toMatch(/^[1-9][0-9]{2}$/);
    await expect(number).toHaveCount(0, { timeout: 6000 });
    const input = page.getByLabel('Какое число вы видели?');
    await expect(input).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: info.outputPath('memory-mobile.png') });
    // Simulate losing the response after commit. Replaying the same token must recover that receipt.
    await page.route(
      '**/api/games/memory/round',
      async (route) => {
        const response = await route.fetch();
        expect(response.ok()).toBe(true);
        await route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE' } } });
      },
      { times: 1 },
    );
    await page.keyboard.type(first);
    await page.keyboard.press('Enter');
    await expect(page.getByText('Верно!', { exact: true })).toBeVisible();
    await button('Повторить отправку').click();
    await expect(button('Дальше · 4 цифры')).toBeVisible();
    await expect(page.getByText('Личный рекорд · 3 цифры', { exact: true })).toBeVisible();
    expect(reads).toEqual({ scores: 0, honors: 0 });
    await button('Дальше · 4 цифры').click();
    const second = await read();
    expect(second).toMatch(/^[1-9][0-9]{3}$/);
    await button('Я запомнил').click();
    await button('0').click();
    await button('Стереть цифру').click();
    for (const n of second) await button(n).click();
    await expect(input).toHaveValue(second);
    await button('Проверить').click();
    await button('Дальше · 5 цифр').click();
    expect(await read()).toHaveLength(5);
    await button('Я запомнил').click();
    await page.keyboard.type('00000');
    await page.keyboard.press('Enter');
    await expect(page.getByText('Не совпало', { exact: true })).toBeVisible();
    await expect(page.getByText('Личный рекорд · 4 цифры', { exact: true })).toBeVisible();
    await button('К выбору режима').click();
    await expect(page.locator('.nm-home')).toContainText('Личный рекорд · 4 цифры');
    // Start, answer, retry the same answer after the lost acknowledgement, two more answers.
    expect(rounds).toEqual([0, 3, 3, 4, 5]);
    expect(reads).toEqual({ scores: 0, honors: 0 });
    await expect(ring).toHaveCount(0);
    await button('Достижения').click();
    const myScore = page.locator('.game-champions li.is-me > b');
    await expect(myScore).toHaveText('4');
    await expect(ring).toBeAttached();
    expect(reads).toEqual({ scores: 1, honors: 1 });
    await button('Мой игровой профиль').click();
    await expect(page.locator('.gp-honors')).toContainText('Запомни число · Топ-3');
    await expect(page.locator('.game-profile .honor-memory path')).toBeAttached();
    await page.screenshot({ path: info.outputPath('memory-profile.png') });
    await button('Закрыть карточку').click();
    await button('Закрыть рейтинг').click();
    await button('Достижения').click();
    await expect(myScore).toHaveText('4');
    await expect(button('Обновить данные')).toBeEnabled();
    expect(reads).toEqual({ scores: 1, honors: 1 });
    const [standings, awards] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === scores),
      page.waitForResponse((r) => new URL(r.url()).pathname === honors),
      button('Обновить данные').click(),
    ]);
    expect(standings.ok() && awards.ok()).toBe(true);
    await expect(button('Обновить данные')).toBeEnabled();
    expect(reads).toEqual({ scores: 2, honors: 2 });
    await button('Закрыть рейтинг').click();
    await button('← Игры').click();
    await page.reload();
    await expect(ring).toBeAttached();
    await button('Играть: Запомни число').click();
    await expect(page.getByText('Личный рекорд · 4 цифры', { exact: true })).toBeVisible();
    expect(writes).toEqual([]);
  } finally {
    await db.end();
  }
});
