import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { e2eAdminPool, seedTeacher } from './seed';
import { loginWithOrganization } from './organization-login';
import { openChessGame } from './open-chess-game';
import { openCheckersGame } from './open-checkers-game';

test('Game podium: three different players, combined honors and read-only peer cards', async ({
  page,
}, info) => {
  test.setTimeout(120000);
  await page.route('https://st.max.ru/js/max-web-app.js', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }),
  );
  const db = e2eAdminPool();
  const players: string[] = [];
  try {
    const viewer = await seedTeacher(db, 'podium');
    await loginWithOrganization(page, viewer);
    const names = [
      'Луна',
      'Фокс',
      'Ирис',
      'Кай',
      'Вега',
      'Рэй',
      'Орбита',
      'Тигр',
      'Янтарь',
      'Ветер',
      'Сова',
      'Ника',
      'Клевер',
      'Искра',
      'Сокол',
      'Заря',
      'Лёд',
      'Луч',
    ];
    for (const [i, name] of names.entries()) {
      const user = await seedTeacher(db, 'podium-' + i);
      const id = crypto.randomUUID();
      players.push(id);
      const avatar = readFileSync(
        'apps/web/public/assets/avatars/default/avatar-' +
          [
            '07',
            '25',
            '43',
            '36',
            '13',
            '51',
            '09',
            '16',
            '34',
            '11',
            '22',
            '24',
            '48',
            '42',
            '63',
            '03',
            '59',
            '66',
          ][i] +
          '.webp',
      );
      await db.query('INSERT INTO games.players(id,alias) VALUES($1,$2)', [id, name]);
      await db.query(
        "INSERT INTO games.player_sources SELECT 'account',account_id,$1 FROM legacy_user_account_links WHERE user_id=$2",
        [id, user.teacherId],
      );
      await db.query(
        'UPDATE profiles SET avatar_data_url=$2 WHERE account_id IN(SELECT account_id FROM legacy_user_account_links WHERE user_id=$1)',
        [user.teacherId, 'data:image/webp;base64,' + avatar.toString('base64')],
      );
    }
    for (const game of ['chess', 'checkers'] as const) {
      for (const [rank, i] of (game === 'chess'
        ? [0, 1, 2, 6, 7, 9, 10, 12, 13, 15]
        : [1, 3, 0, 7, 8, 6, 11, 14, 9, 16]
      ).entries()) {
        await db.query(
          `INSERT INTO games.bot_wins(player_id,game,fingerprint,opponent,points,affiliations,circles)
 SELECT $1,$2,'test-'||n,'demo',3,'[]',ARRAY['platform'] FROM generate_series(1,$3::int) n`,
          [players[i], game, 19 - 2 * rank],
        );
      }
    }
    for (const [rank, i] of [4, 0, 5, 8, 6, 7, 12, 11, 13, 17].entries()) {
      await db.query(
        `INSERT INTO games.schulte_times(player_id,size,elapsed,circle,affiliations)
 SELECT $1,6,$2::int+n*71,'platform','[]' FROM generate_series(0,$3::int) n`,
        [players[i], 8750 + rank * 1320, 21 - 2 * rank],
      );
    }
    // A second size in the same sport must never award a fourth orbit.
    await db.query(
      "INSERT INTO games.schulte_times(player_id,size,elapsed,circle,affiliations) VALUES($1,4,7500,'platform','[]')",
      [players[0]],
    );
    for (const game of ['chess', 'checkers', 'schulte'] as const) {
      await page.setViewportSize({ width: 1280, height: 840 });
      if (game === 'schulte') {
        await page.goto('/#/games');
        await page.getByRole('button', { name: /Таблица Шульте/ }).click();
        await page.getByRole('button', { name: '6×6' }).click();
      } else {
        await (game === 'chess' ? openChessGame : openCheckersGame)(page, 'Podium');
        await page.getByRole('button', { name: 'Достижения' }).click();
        await expect(page.getByLabel('Круг рейтинга')).toHaveCount(0);
        await page.getByLabel('Вид рейтинга').selectOption('bots');
        await page.getByRole('button', { name: 'Закрыть рейтинг' }).click();
      }
      const top = page.locator('.gp-winner');
      await expect(top).toHaveCount(3);
      if (game !== 'schulte') {
        const path = '**/api/games/champions/' + game + '-bots?*';
        await page.route(
          path,
          (route) =>
            route.fulfill({ status: 503, json: { error: { code: 'busy', message: 'retry' } } }),
          { times: 1 },
        );
        const failed = page.waitForResponse(
          (r) => r.status() === 503 && r.url().includes('/champions/'),
        );
        await page.evaluate(
          (game) => window.dispatchEvent(new CustomEvent('bot-score', { detail: game })),
          game,
        );
        await failed;
        await page.getByRole('button', { name: 'Достижения' }).click();
        await expect(page.getByRole('button', { name: 'Повторить обновление' })).toBeVisible();
        await expect(top).toHaveCount(3);
        await page.getByRole('button', { name: 'Повторить обновление' }).click();
        await expect(page.getByRole('button', { name: 'Повторить обновление' })).toHaveCount(0);
        await page.getByRole('button', { name: 'Закрыть рейтинг' }).click();
      }
      const trio = game === 'chess' ? [0, 1, 2] : game === 'checkers' ? [1, 3, 0] : [4, 0, 5];
      for (const [i, n] of trio.entries())
        await expect(top.nth(i)).toHaveAccessibleName(new RegExp(names[n]!));
      for (const [rank, i] of trio.entries()) {
        await expect(top.nth(rank).locator('svg g')).toHaveCount(i === 0 ? 3 : i === 1 ? 2 : 1);
      }
      for (const width of [320, 360, 1280]) {
        await page.setViewportSize({ width, height: 840 });
        await expect
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
          .toBeLessThanOrEqual(width);
        if (width === 320) continue;
        const key = game + '-' + width;
        const meta = [];
        await page.getByRole('button', { name: 'Достижения', exact: true }).click();
        const table = page.getByRole('dialog', { name: 'Десятка лидеров' });
        const entries = table.locator('li');
        await expect(entries).toHaveCount(10);
        await expect(entries.nth(2).locator('.honor-ten')).toHaveCount(0);
        await expect(entries.nth(3).locator('.honor-ten').first()).toBeVisible();
        await expect(entries.nth(9).locator('.honor-' + game + '.honor-ten')).toHaveCount(1);
        expect(await table.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        await table.evaluate(async (el) => {
          await Promise.all(el.getAnimations().map((a) => a.finished));
        });
        await page.screenshot({ path: info.outputPath(key + '-ten.png') });
        writeFileSync(
          info.outputPath(key + '-ten.html'),
          await table.evaluate((el) => el.innerHTML),
        );
        const cards = [];
        for (const n of [9, 3]) {
          await entries.nth(n).locator('button').click();
          const detail = page.locator('.game-profile');
          await expect(detail.locator('.gp-honors')).toContainText('Топ-10');
          await expect(detail.locator('dd').first()).toHaveText('№ ' + (n + 1));
          if (n === 9) await page.screenshot({ path: info.outputPath(key + '-tenth.png') });
          cards.push(await detail.evaluate((el) => el.innerHTML));
          await detail.getByRole('button', { name: 'Закрыть карточку' }).click();
        }
        writeFileSync(info.outputPath(key + '-cards.json'), JSON.stringify(cards));
        await table.getByRole('button', { name: 'Закрыть рейтинг' }).click();
        await page.evaluate(() => document.fonts.ready.then(() => true));
        await page.screenshot({ path: info.outputPath(key + '.png') });
        for (const [rank, i] of trio.entries()) {
          const button = top.nth(rank);
          const face = button.locator('.honor-face');
          const rect = await face.boundingBox();
          const markup = await face.evaluate((el) => el.parentElement!.outerHTML);
          await button.click();
          const profile = page.locator('.game-profile');
          await expect(profile.locator('h2')).toHaveText(names[i]!);
          await expect(profile.locator('input')).toHaveCount(0);
          await expect(profile.locator('.gp-honors span')).toHaveCount(
            i === 0 ? 3 : i === 1 ? 2 : 1,
          );
          const card = await profile.evaluate((el) => el.innerHTML);
          if (i === 0) await page.screenshot({ path: info.outputPath(key + '-peer.png') });
          meta.push({ rect, markup, card, name: names[i] });
          await profile.getByRole('button', { name: 'Закрыть карточку' }).click();
        }
        writeFileSync(info.outputPath(key + '.json'), JSON.stringify(meta));
      }
      await page.emulateMedia({ reducedMotion: 'reduce' });
      expect(
        await top
          .first()
          .locator('svg')
          .evaluate((el) => el.getAnimations({ subtree: true }).length),
      ).toBe(0);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      expect(
        await top
          .first()
          .locator('svg')
          .evaluate((el) => el.getAnimations({ subtree: true }).length),
      ).toBeGreaterThan(0);
    }
    // Advance a stationary screen well past the old 5 second poll and a ten-minute idle period.
    await page.clock.install();
    const idleRequests: string[] = [];
    page.on('request', (req) => {
      const path = new URL(req.url()).pathname;
      if (
        path.includes('/champions/') ||
        path.endsWith('/chess/access') ||
        path.endsWith('/checkers/access')
      )
        idleRequests.push(path);
    });
    await page.clock.fastForward(601000);
    await page.getByRole('button', { name: 'Достижения' }).click();
    await expect(page.getByRole('dialog', { name: 'Десятка лидеров' })).toBeVisible();
    expect(idleRequests).toEqual([]);
    const manual = page.waitForResponse((r) => r.url().includes('/champions/schulte'));
    await page.getByRole('button', { name: 'Обновить данные' }).click();
    await manual;
    expect(idleRequests).toHaveLength(1);
    const self = (await (await page.request.get('/api/games/chess/access')).json()).player.playerId;
    await db.query(
      "INSERT INTO games.schulte_times(player_id,size,elapsed,circle,affiliations) VALUES($1,6,45000,'platform','[]')",
      [self],
    );
    try {
      const data = await (
        await page.request.get('/api/games/champions/schulte?scope=platform&size=6&days=30')
      ).json();
      expect(data.self).toMatchObject({ rank: 11, honors: [] });
      expect(data.leaders).toHaveLength(10);
    } finally {
      await db.query('DELETE FROM games.schulte_times WHERE player_id=$1', [self]);
    }
  } finally {
    for (const table of ['bot_wins', 'schulte_times', 'player_sources'])
      await db.query('DELETE FROM games.' + table + ' WHERE player_id=ANY($1::uuid[])', [players]);
    await db.query('DELETE FROM games.players WHERE id=ANY($1::uuid[])', [players]);
    await db.end();
  }
});
