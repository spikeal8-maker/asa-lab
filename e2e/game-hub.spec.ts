import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { e2eAdminPool, seedTeacher } from './seed';
import { loginWithOrganization } from './organization-login';
import { openChessGame } from './open-chess-game';
import { openCheckersGame } from './open-checkers-game';
import './number-memory';

// Keep reload and retry timing independent of the external messenger SDK.
test.beforeEach(async ({ page }) => {
  await page.route('https://st.max.ru/js/max-web-app.js', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }),
  );
});

for (const game of ['chess', 'checkers'] as const) {
  test(
    'Game hub: ' + game + ' platform players can find each other across organizations',
    async ({ browser, page, baseURL }, info) => {
      test.setTimeout(120000);
      const db = e2eAdminPool();
      const ctx = await browser.newContext({ baseURL });
      const ids: string[] = [];
      let snapshots = 0;
      page.on('request', (req) => {
        if (req.url().includes('/api/games/match-honors/')) snapshots++;
      });
      try {
        const other = await ctx.newPage();
        await other.route('https://st.max.ru/js/max-web-app.js', (route) =>
          route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }),
        );

        const open = game === 'chess' ? openChessGame : openCheckersGame;
        const players = [page, other];
        for (const [index, p] of players.entries()) {
          const credentials = await seedTeacher(db, 'hub-' + game + '-' + index);
          await loginWithOrganization(p, credentials);
          const nickname = index ? 'Луна' : 'Фокс';
          const named = await p.request.put('/api/games/profile/' + game, {
            headers: { origin: new URL(p.url()).origin },
            data: { nickname },
          });
          expect(named.ok(), await named.text()).toBe(true);
          const avatar = readFileSync(
            'apps/web/public/assets/avatars/default/avatar-' + (index ? '07' : '25') + '.webp',
          );
          await db.query(
            'UPDATE profiles SET avatar_data_url=$2 WHERE account_id IN(SELECT account_id FROM legacy_user_account_links WHERE user_id=$1)',
            [credentials.teacherId, 'data:image/webp;base64,' + avatar.toString('base64')],
          );
          await open(p, 'Game hub ' + index);
          if (!index) {
            const listing = await p.request.get('/api/projects?scope=personal');
            expect(listing.ok()).toBe(true);
            expect(
              (await listing.json()).items.some(
                (item: { moduleKey: string }) => item.moduleKey === game,
              ),
            ).toBe(false);
          }
          const online = p.getByRole('button', { name: 'Играть с человеком', exact: true });
          await expect(online).toBeVisible();
          if (!index) {
            for (const width of [1280, 360]) {
              await p.setViewportSize({ width, height: 820 });
              await p.screenshot({ path: info.outputPath(game + '-home-' + width + '.png') });
              expect(
                await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
              ).toBe(true);
            }
          }
          await online.click();
          await expect(p.getByRole('region', { name: 'Игроки в сети' })).toBeVisible();
          const select = p.getByRole('combobox', { name: 'Круг соперников для партии' });
          if (await select.count()) await select.selectOption('platform');
          await expect(
            p.getByRole('heading', { name: /Игроки в сети.*Вся платформа/ }),
          ).toBeVisible();
        }
        const response = await other.request.get('/api/games/' + game + '/access');
        const peer = (await response.json()).player;
        const me = (await (await page.request.get('/api/games/' + game + '/access')).json()).player;
        ids.push(me.playerId, peer.playerId);
        for (const [id, sport] of [
          [me.playerId, game],
          [peer.playerId, 'chess'],
          [peer.playerId, 'checkers'],
        ]) {
          await db.query(
            "INSERT INTO games.bot_wins(player_id,game,fingerprint,opponent,points,affiliations,circles) VALUES($1,$2,'test-live','demo',3,'[]',ARRAY['platform'])",
            [id, sport],
          );
        }
        await db.query(
          "INSERT INTO games.schulte_times(player_id,size,elapsed,circle,affiliations) VALUES($1,4,7000,'platform','[]')",
          [peer.playerId],
        );
        await db.query(
          "INSERT INTO games.memory_scores(player_id,points,circle,affiliations) VALUES($1,3,'platform','[]')",
          [peer.playerId],
        );
        const row = page.locator('[data-player-id="' + peer.playerId + '"]');
        await expect(row).toBeVisible({ timeout: 40_000 });
        const search = page.getByRole('searchbox', { name: 'Поиск по игровому имени' });
        await search.fill('nonexistent-xyz');
        await expect(row).toHaveCount(0);
        await search.fill(peer.displayAlias.toUpperCase());
        await expect(row).toBeVisible();
        for (const width of [360, 1280]) {
          await page.setViewportSize({ width, height: 820 });
          await page.screenshot({
            path: info.outputPath(game + '-online-' + width + '.png'),
            fullPage: true,
          });
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          ).toBe(true);
        }
        await page.route('**/api/games/champions/*?*', (route) =>
          route.fulfill({ status: 503, json: {} }),
        );
        await page.getByText(/Лидеры за 30 дней/).click();
        await expect(page.getByRole('button', { name: 'Повторить загрузку' })).toBeVisible();
        await row.getByRole('button', { name: 'Пригласить играть' }).click();
        await expect(other.getByRole('heading', { name: 'Вас приглашают' })).toBeVisible({
          timeout: 40_000,
        });
        await other.getByRole('button', { name: 'Принять вызов' }).first().click();
        for (const participant of players) {
          await expect(participant.locator('.asa-live-avatar img')).toHaveCount(2, {
            timeout: 20000,
          });
          await expect
            .poll(() =>
              participant
                .locator('.asa-live-avatar img')
                .evaluateAll((elements) =>
                  elements.every((img) => (img as HTMLImageElement).naturalWidth > 0),
                ),
            )
            .toBe(true);
        }
        for (const [i, participant] of players.entries()) {
          const live = participant.locator('.asa-live-player');
          await expect(live.first().locator('.asa-live-avatar svg g')).toHaveCount(i ? 1 : 4);
          await expect(live.last().locator('.asa-live-avatar svg g')).toHaveCount(i ? 4 : 1);
          await expect(live.first()).toContainText(i ? 'Фокс' : 'Луна');
        }
        for (const width of [320, 360, 1280]) {
          await page.setViewportSize({ width, height: 840 });
          await expect(page.locator('.live-honor-label').first()).toBeVisible();
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          ).toBe(true);
          if (width === 320) continue;
          const key = game + '-live-' + width;
          await page.evaluate(() => document.fonts.ready.then(() => true));
          const rings = await page.locator('.asa-live-avatar svg').evaluateAll((elements) =>
            elements.map((el) => {
              const { x, y, width, height } = el.getBoundingClientRect();
              return { x, y, width, height, markup: el.outerHTML };
            }),
          );
          writeFileSync(info.outputPath(key + '.json'), JSON.stringify(rings));
          await page.screenshot({
            path: info.outputPath(key + '.png'),
            fullPage: true,
            style: '.asa-live-avatar svg{visibility:hidden}',
          });
          await page.screenshot({ path: info.outputPath(key + '-still.png'), fullPage: true });
        }
        expect(snapshots).toBe(1);
        await page.screenshot({ path: info.outputPath(game + '-versus.png') });
        // The global shell is shared with the classroom and account settings.
        await other.goto(new URL('/#/account', other.url()).href);
        await other.reload();
        await expect(other.locator('.portal-user-avatar .avatar-medals svg g')).toHaveCount(4);
        await expect(
          other.locator('.account-avatar-preview-button .avatar-medals svg g'),
        ).toHaveCount(4);
        await other.screenshot({ path: info.outputPath(game + '-profile.png') });
      } finally {
        await ctx.close();
        await db.query(
          "DELETE FROM games.bot_wins WHERE player_id=ANY($1::uuid[]) AND fingerprint='test-live'",
          [ids],
        );
        await db.query('DELETE FROM games.memory_scores WHERE player_id=ANY($1::uuid[])', [ids]);
        await db.query('DELETE FROM games.schulte_times WHERE player_id=ANY($1::uuid[])', [ids]);
        await db.end();
      }
    },
  );
}

test('Game hub: Checkers pauses stale writes and keeps the latest local move downloadable', async ({
  page,
}) => {
  const db = e2eAdminPool();
  try {
    await loginWithOrganization(page, await seedTeacher(db, 'game-conflict'));
    await openCheckersGame(page, 'Local changes');
    let writes = 0;
    await page.route('**/api/projects/*/draft', async (route) => {
      if (route.request().method() !== 'PUT') return route.continue();
      writes++;
      await route.fulfill({
        status: 409,
        json: { code: 'project_revision_conflict', message: 'Conflict' },
      });
    });
    await page.getByRole('button', { name: 'Вдвоём на одном устройстве', exact: true }).click();
    await page.getByRole('button', { name: 'Начать локальную партию' }).click();
    const move = async (from: string, to: string) => {
      await page.locator('[data-square="' + from + '"]').click();
      await page.locator('[data-square="' + to + '"]').click();
    };
    await move('c3', 'b4');
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
    const restore = page.getByRole('button', { name: 'Открыть с сервера' });
    await expect(restore).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole('button', { name: 'Сохранить', exact: true })).toHaveCount(0);
    await move('b6', 'a5');
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Скачать JSON' }).click();
    const copy = JSON.parse(readFileSync(await (await download).path(), 'utf8'));
    expect(JSON.stringify(copy.game.pieces)).toContain('a5');
    page.once('dialog', (d) => d.dismiss());
    await restore.click();
    await expect(restore).toBeVisible();
    page.once('dialog', (d) => d.accept());
    await restore.click();
    await expect(restore).toHaveCount(0);
    await expect(page.getByText('Открыта версия с сервера.')).toBeVisible();
    expect(writes).toBe(1);
  } finally {
    await db.end();
  }
});

test('Game hub: Schulte 8×8 handles bursts and keyboard input without losing moves', async ({
  page,
}, info) => {
  const db = e2eAdminPool();
  try {
    await loginWithOrganization(page, await seedTeacher(db, 'schulte-burst'));
    await page.goto('/#/games');
    await page.getByRole('button', { name: /Таблица Шульте/ }).click();
    await page.getByRole('button', { name: '8×8', exact: true }).click();
    const writes: string[] = [];
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/games/schulte/round') writes.push(req.method());
    });
    const practice = page.getByRole('button', { name: 'Тренировка', exact: true });
    const grid = page.locator('.schulte-grid');
    const number = (n: number) => grid.getByRole('button', { name: String(n), exact: true });
    const finish = page.locator('.st-finish');
    await practice.click();
    await expect(number(1)).toBeEnabled();
    await grid.evaluate((root) => {
      const cells = Array.from(root.querySelectorAll('button')).sort(
        (a, b) => Number(a.textContent) - Number(b.textContent),
      );
      // One JS task, including two mistakes and repeats before the next render.
      cells[1]!.click();
      cells[2]!.click();
      for (const cell of cells) {
        cell.click();
        cell.click();
      }
    });
    await expect(finish).toContainText('Тренировка');
    await expect(finish).toContainText('Найдено 64 из 64 · Ошибок 2');
    await practice.click();
    await number(1).press('Enter');
    await number(2).press('Space');
    await expect(page.locator('.st-head em')).toHaveText('3');
    // Measure input to DOM update and the next frame callback within the page.
    const timings = await grid.evaluateHandle((root) => {
      const samples: Array<{ digit: number; domMs: number; frameMs: number }> = [];
      root.addEventListener(
        'pointerup',
        (event) => {
          const cell = event.target;
          if (!(cell instanceof HTMLButtonElement)) return;
          const start = event.timeStamp;
          const observer = new MutationObserver(() => {
            if (!cell.classList.contains('st-found')) return;
            observer.disconnect();
            const domMs = performance.now() - start;
            requestAnimationFrame(() =>
              samples.push({
                digit: Number(cell.textContent),
                domMs,
                frameMs: performance.now() - start,
              }),
            );
          });
          observer.observe(cell, { attributes: true, attributeFilter: ['class'] });
        },
        true,
      );
      return samples;
    });
    for (let n = 3; n < 64; n++) await number(n).click();
    const samples = await timings.evaluate(async (data) => {
      await new Promise<number>((resolve) => requestAnimationFrame(resolve));
      return data;
    });
    await timings.dispose();
    const summary = (key: 'domMs' | 'frameMs') => {
      const sorted = samples.map((sample) => sample[key]).sort((a, b) => a - b);
      return {
        p50: sorted[Math.ceil(sorted.length * 0.5) - 1],
        p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
        max: sorted.at(-1),
      };
    };
    writeFileSync(
      info.outputPath('schulte-pointerup.json'),
      JSON.stringify({
        domMs: summary('domMs'),
        frameMs: summary('frameMs'),
        samples,
      }),
    );
    expect(samples.map((sample) => sample.digit)).toEqual(
      Array.from({ length: 61 }, (_, i) => i + 3),
    );
    await number(64).click();
    await expect(finish).toContainText('Найдено 64 из 64 · Ошибок 0');
    expect(writes).toEqual([]);
  } finally {
    await db.end();
  }
});

test('Game hub: Schulte training, mobile ranking and no project writes', async ({ page }, info) => {
  const db = e2eAdminPool();
  try {
    const credentials = await seedTeacher(db, 'schulte-champion');
    await loginWithOrganization(page, credentials);
    const writes: string[] = [];
    page.on('request', (req) => {
      if (req.url().includes('/projects') && req.method() === 'POST') writes.push(req.url());
    });
    await page.goto('/#/games');
    await page.getByRole('button', { name: /Таблица Шульте/ }).click();
    await page.setViewportSize({ width: 1280, height: 840 });
    await expect(page.getByRole('button', { name: 'Начать игру' })).toBeVisible();
    const start = page.getByRole('button', { name: '← Игры' });
    await expect(start).toBeVisible();
    expect(
      await start.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      }),
    ).toBe(true);
    await page.screenshot({ path: info.outputPath('schulte-desktop.png') });
    await page.setViewportSize({ width: 320, height: 680 });
    const sizeReads: string[] = [];
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (url.pathname === '/api/games/champions/schulte')
        sizeReads.push(url.searchParams.get('size')!);
    });
    const lastSize = page.waitForResponse(
      (r) => r.url().includes('/champions/schulte?') && r.url().includes('size=6'),
    );
    await page.locator('.st-sizes').evaluate((el) => {
      for (const size of [3, 4, 8, 6])
        (el.querySelectorAll('button')[size - 3] as HTMLButtonElement).click();
    });
    await lastSize;
    expect(sizeReads).toEqual(['6']);
    await page.route(
      '**/api/games/schulte/round',
      (r) => r.fulfill({ json: { token: 'partial', board: Array(36).fill(1) } }),
      { times: 1 },
    );
    await page.getByRole('button', { name: 'Начать игру' }).click();
    await expect(page.getByText('Нет связи с рейтингом. Доступна тренировка.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Тренировка' })).toBeEnabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: info.outputPath('schulte-small.png'), fullPage: true });
    await page.setViewportSize({ width: 360, height: 800 });
    for (const n of [3, 4, 6, 7, 8, 5]) {
      await page.getByRole('button', { name: n + '×' + n }).click();
      await expect(page.locator('.schulte-grid button')).toHaveCount(n * n);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    }
    await page.getByRole('button', { name: 'Тренировка' }).click();
    await page.getByRole('button', { name: '2', exact: true }).click();
    await expect(page.getByText(/Ошибок 1/)).toBeVisible();
    await page.getByRole('button', { name: 'Прервать попытку' }).click();
    await page.getByRole('button', { name: 'Начать игру' }).click();
    await expect(page.getByText('На время', { exact: true })).toBeVisible();
    await expect(page.locator('.schulte-grid button')).toHaveCount(25);
    await page.screenshot({ path: info.outputPath('schulte-board.png') });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    for (let i = 1; i <= 25; i++)
      await page.getByRole('button', { name: String(i), exact: true }).click({ delay: 140 });
    await expect(page.getByText(/Личный рекорд ·/)).toBeVisible();
    await page.getByRole('button', { name: 'Достижения' }).click();
    await expect(page.getByText('Самые быстрые')).toBeVisible();
    await expect(page.locator('.game-champions .is-me')).toBeVisible();
    await page.screenshot({ path: info.outputPath('schulte-best.png'), animations: 'disabled' });
    await expect(page.locator('.gp-me strong')).toHaveText('Педагог schulte-champion');
    await page.getByRole('button', { name: 'Мой игровой профиль' }).click();
    await page.getByLabel('Ник для этой игры').fill('Лис_17');
    await page.getByRole('button', { name: 'Сохранить ник' }).click();
    await page.getByRole('button', { name: 'Закрыть карточку' }).click();
    await expect(page.locator('.gp-me strong')).toHaveText('Лис_17');
    await page.getByRole('button', { name: '7 дней', exact: true }).click();
    await page.getByRole('button', { name: 'Закрыть рейтинг' }).click();
    await page.locator('.gp-winner').first().click();
    await expect(page.locator('.game-profile')).toContainText('7 дней');
    await page.screenshot({ path: info.outputPath('schulte-profile.png') });
    await page.getByRole('button', { name: 'Закрыть карточку' }).click();
    await page.getByRole('button', { name: 'Достижения' }).click();
    const best = await page.locator('.st-record strong').first().textContent();
    await page.setViewportSize({ width: 1280, height: 840 });
    await page.screenshot({ path: info.outputPath('schulte-result-desktop.png') });
    await page.getByRole('button', { name: 'Закрыть рейтинг' }).click();
    const initialThree = page.waitForResponse((r) => {
      const url = new URL(r.url());
      return (
        url.pathname === '/api/games/champions/schulte' && url.searchParams.get('size') === '3'
      );
    });
    await page.getByRole('button', { name: '3×3' }).click();
    expect((await initialThree).ok()).toBe(true);
    await expect(page.locator('.game-champions .is-me')).toHaveCount(0);
    sizeReads.length = 0;
    let honorReads = 0;
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (url.pathname === '/api/games/avatar-honors' && !url.searchParams.has('classroom'))
        honorReads++;
    });
    await page.getByRole('button', { name: 'Начать игру' }).click();
    await expect(page.getByText('На время', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '2', exact: true }).click();
    for (let i = 1; i <= 9; i++)
      await page.getByRole('button', { name: String(i), exact: true }).click({ delay: 100 });
    await expect(page.locator('.st-finish [role="status"]')).toContainText(
      /(?:Личный рекорд|Ваше время|В зачёте) ·/,
    );
    expect(sizeReads).toEqual([]);
    expect(honorReads).toBe(0);
    await page.getByRole('button', { name: 'Достижения' }).click();
    await expect(page.locator('.game-champions .is-me')).toBeVisible();
    await expect.poll(() => honorReads).toBe(1);
    expect(sizeReads).toEqual(['3']);
    await page.getByRole('button', { name: 'Закрыть рейтинг' }).click();
    await expect(page.locator('.gp-winner').first()).toBeVisible();
    await page.getByRole('button', { name: '8×8' }).click();
    await page.getByRole('button', { name: 'Начать игру' }).click();
    await expect(page.getByText('На время', { exact: true })).toBeVisible();
    await expect(page.locator('.schulte-grid button')).toHaveCount(64);
    for (let n = 1; n <= 64; n++)
      await page
        .locator('.schulte-grid')
        .getByRole('button', { name: String(n), exact: true })
        .click({ delay: 65 });
    await expect(page.getByText(/Личный рекорд ·/)).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: /Таблица Шульте/ }).click();
    await page.getByRole('button', { name: 'Достижения' }).click();
    await expect(page.getByRole('button', { name: '7 дней' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.locator('.st-record strong').first()).toHaveText(best!);
    expect(writes).toEqual([]);
  } finally {
    await db.end();
  }
});

for (const game of ['chess', 'checkers'] as const) {
  test('Game hub: ' + game + ' expert portraits on desktop and phone', async ({ page }, info) => {
    const db = e2eAdminPool();
    try {
      const credentials = await seedTeacher(db, 'expert-' + game);
      await loginWithOrganization(page, credentials);
      const submit = async (bot: string, moves: string[]) => {
        const res = await page.request.post('/api/games/bot-win', {
          headers: { origin: new URL(page.url()).origin },
          data: { game, bot, first: true, moves },
        });
        expect(res.ok(), await res.text()).toBe(true);
        return res.json();
      };
      const bot = game === 'chess' ? 'asa-bot-sprout' : 'iskra';
      const moves = (
        game === 'chess'
          ? 'e2e4 e7e5 f1b5 d8h4 d1e2 h4e4 e2e4 f8b4 e4b4 c7c5 b4c5 b8c6 c5d5 c6d4 d5e5 g8e7 e5d4 e7d5 d4d5 a7a5 d2d4 a8a6 b5a6 b7a6 d5a5 d7d5 a5d5 c8g4 a2a4 e8e7 d5e5 e7d7 e5d5 d7c7 d5f7 c7b6 f7g7 h8e8 e1d2 e8e2 g1e2 g4e2 d2e2 h7h5 g7e5 a6a5 e5h5 b6b7 h5a5 b7c6 a5e5 c6b7 a1a3 b7a7 a3b3 a7a6 h2h4 a6a7 e5a5'
          : 'g3-f4 f6-e5 f2-g3 e5-d4 c3-e5 b6-a5 g3-h4 c7-b6 e5-c7 b8-d6 b2-c3 b6-c5 g1-f2 d8-c7 c1-b2 c7-b6 c3-d4 d6-e5 d4-f6-d8 a5-b4 d8-a5-c3 a7-b6 h4-g5 c5-b4 a3-c5-a7 g7-f6 g5-e7 f8-d6 a7-b8 d6-c5 b2-a3 c5-b4 a3-c5 h8-g7 c3-h8 h6-g5 f4-h6'
      ).split(' ');
      expect(await submit(bot, moves.slice(0, 5))).toMatchObject({ added: false, points: 0 });
      const identity = await db.query(
        'SELECT account_id FROM legacy_user_account_links WHERE user_id=$1',
        [credentials.teacherId],
      );
      const owner = 'account:' + identity.rows[0].account_id;
      const key = 'asa:pending-win:1:' + owner + ':test';
      await page.evaluate(({ key, replay }) => localStorage.setItem(key, JSON.stringify(replay)), {
        key,
        replay: { owner, game, first: true, moves, bot },
      });
      // Simulate the server committing while the browser loses the acknowledgement.
      await page.route(
        '**/api/games/bot-win',
        async (route) => {
          const accepted = await route.fetch();
          expect(await accepted.json()).toMatchObject({ added: true, points: 1 });
          await route.abort('failed');
        },
        { times: 1 },
      );
      const failed = page.waitForEvent('requestfailed', (request) =>
        request.url().endsWith('/api/games/bot-win'),
      );
      await page.reload({ waitUntil: 'commit' });
      await failed;
      expect(await page.evaluate((k) => localStorage.getItem(k), key)).toBeTruthy();
      const resent = page.waitForResponse((r) => r.url().endsWith('/api/games/bot-win'));
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      expect(await (await resent).json()).toMatchObject({ added: false });
      await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), key)).toBeNull();
      expect(await submit(bot, moves)).toMatchObject({ added: false });
      if (game === 'checkers') {
        const harder =
          'g3-h4 f6-g5 h4-f6 g7-e5 c3-d4 e5-c3 b2-d4 b6-c5 d4-b6 c7-a5 e3-d4 a5-b4 a3-c5 d6-b4 d2-c3 b4-d2 c1-e3 e7-d6 e3-f4 a7-b6 f2-e3 b6-c5 d4-b6 h6-g5 f4-h6 f8-g7 h6-f8-a3 d8-e7 a3-f8 h8-g7 f8-h6 b8-c7 b6-d8'.split(
            ' ',
          );
        expect(await submit('sledopyt', harder)).toMatchObject({ added: true, points: 2 });
        expect(await submit('titan', harder)).toMatchObject({ added: false, points: 0 });
      }
      await (game === 'chess' ? openChessGame : openCheckersGame)(page, 'Expert');
      await page.getByRole('button', { name: 'Достижения' }).click();
      await expect(page.getByLabel('Круг рейтинга')).toHaveCount(0);
      await page.getByLabel('Вид рейтинга').selectOption('bots');
      await page.getByRole('button', { name: 'Закрыть рейтинг' }).click();
      await expect(page.locator('.gp-winner').first()).toBeVisible();
      for (const width of [1280, 360]) {
        await page.setViewportSize({ width, height: 840 });
        await expect
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
          .toBeLessThanOrEqual(width);
        await page.screenshot({ path: info.outputPath(game + '-leaders-' + width + '.png') });
      }
      await page.setViewportSize({ width: 1280, height: 840 });
      await page.getByRole('button', { name: 'Играть с компьютером', exact: true }).click();
      await page.locator('.bot-ranks summary').click();
      await expect(page.locator('.bot-ranks .is-me')).toBeVisible();
      await expect(page.locator('.bot-ranks .is-me b')).toHaveText(game === 'checkers' ? '3' : '1');
      if (game === 'chess') await page.getByRole('button', { name: /Эксперт/ }).click();
      else await page.getByLabel('Эксперт', { exact: true }).check();
      for (const width of [1280, 360]) {
        await page.setViewportSize({ width, height: 820 });
        await expect(
          page
            .locator(
              game === 'chess' ? '.asa-chess-bot-profile-detail svg' : '.checkers-setup-card p svg',
            )
            .first(),
        ).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
          true,
        );
        await page.screenshot({
          path: info.outputPath(game + '-bots-' + width + '.png'),
          fullPage: true,
        });
      }
    } finally {
      await db.end();
    }
  });
}

test('Schulte retries after offline finish and lost receipt across a reload exactly once', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const db = e2eAdminPool();
  try {
    await loginWithOrganization(page, await seedTeacher(db, 'schulte-retry'));
    await page.route('**/api/games/champions/schulte**', (route) =>
      route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE' } } }),
    );
    await page.goto('/#/games');
    await page.getByRole('button', { name: /Таблица Шульте/ }).click();
    await page.getByRole('button', { name: '3×3' }).click();
    const sent: string[] = [];
    const pending = () =>
      page.evaluate(
        () =>
          Object.keys(localStorage).filter((key) => key.startsWith('asa:pending-schulte:1:'))
            .length,
      );
    let release!: () => void;
    const slowStart = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/api/games/schulte/round', async (route) => {
      const data = route.request().postDataJSON();
      if (!data.token) {
        await slowStart;
        return route.continue();
      }
      sent.push(route.request().postData()!);
      if (sent.length === 1) {
        const result = await route.fetch();
        expect((await result.json()).ranked).toBe(true);
        await route.abort('failed');
      } else await route.continue();
    });
    await page.getByRole('button', { name: 'Начать игру' }).click();
    try {
      await expect(page.getByRole('button', { name: 'Получаем поле…' })).toBeDisabled();
    } finally {
      release();
    }
    await expect(page.getByText('На время', { exact: true })).toBeVisible();
    for (let i = 1; i <= 9; i++) {
      if (i === 9) await page.context().setOffline(true);
      await page
        .locator('.schulte-grid')
        .getByRole('button', { name: String(i), exact: true })
        .click({ delay: 100 });
    }
    await expect(page.getByText(/Сохранено на устройстве/)).toBeVisible();
    expect(sent).toHaveLength(0);
    expect(await pending()).toBe(1);
    const failed = page.waitForEvent('requestfailed', (req) =>
      req.url().includes('/schulte/round'),
    );
    await page.context().setOffline(false);
    await failed;
    expect(await pending()).toBe(1);
    await page.reload();
    await expect.poll(pending, { timeout: 15000 }).toBe(0);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toBe(sent[0]);
    const body = JSON.parse(sent[0]!);
    const result = await db.query(
      'SELECT t.local_ms FROM games.schulte_times t JOIN games.schulte_attempts a USING (player_id) WHERE a.token=$1',
      [body.token],
    );
    expect(result.rows).toEqual([{ local_ms: body.localMs }]);
  } finally {
    await db.end();
  }
});
