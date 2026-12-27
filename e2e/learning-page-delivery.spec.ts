import { expect, test, type Locator, type Page } from '@playwright/test';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

// Two one-second H.264 colour bars generated for these tests. No external player
// or network fixture is involved in checking the actual lesson video bytes.
const clips = ['blue', 'yellow'].map((colour) => ({
  name: colour + '.mp4',
  mimeType: 'video/mp4',
  buffer: readFileSync(join(process.cwd(), 'e2e', 'fixtures', 'lesson-' + colour + '.mp4')),
}));

import { issuanceFixture } from './learning-issuance-fixture';
import { openPortalSection } from './portal-navigation';
import { e2eAdminPool, seedTeacher, type SeededTeacher } from './seed';

let teacher: SeededTeacher;
const { createClassWithStudents, learnerAssignments } = issuanceFixture(() => teacher);
const evidence = process.env['ASA_DELIVERY_EVIDENCE_DIR'];
const desktop = { width: 1440, height: 960 };
const mobile = { width: 390, height: 844 };
const videoId = 'a123456789012345678901234567890b';
const video = 'https://rutube.ru/video/' + videoId + '/';
const embed = 'https://rutube.ru/play/embed/' + videoId;
const html = '<h2>Датчик света</h2><p>Чем больше значение в люксах, тем ярче освещён стол.</p>';
const answer = 'У окна освещённость выше в три раза. 600 / 200 = 3.';

test.use({ actionTimeout: 12000, viewport: desktop });
async function prepareTeacher() {
  test.setTimeout(180000);
  const pool = e2eAdminPool();
  try {
    teacher = await seedTeacher(pool, 'praktika');
  } finally {
    await pool.end();
  }
}

async function checkLayout(page: Page, name: string, ...targets: Locator[]) {
  for (const size of [desktop, mobile]) {
    await page.setViewportSize(size);
    for (const target of targets) {
      await expect(target).toBeVisible();
      await expect
        .poll(() =>
          target.evaluate((element) => {
            const box = element.getBoundingClientRect();
            return (
              box.left >= -1 &&
              box.right <= innerWidth + 1 &&
              document.documentElement.scrollWidth <= innerWidth + 1
            );
          }),
        )
        .toBe(true);
    }
    if (evidence) {
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await page.screenshot({
        path: join(evidence, name + (size.width === 390 ? '-390.png' : '-desktop-1440.png')),
        animations: 'disabled',
        fullPage: true,
      });
    }
  }
  await page.setViewportSize(desktop);
}

// A real PNG with identifiable content makes a missing or substituted upload visible.
async function chart(page: Page, second = false) {
  const data = await page.evaluate((alternate) => {
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 220;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = alternate ? '#fdf6db' : '#eff6fb';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#143d5a';
    ctx.font = 'bold 24px sans-serif';
    ctx.fillText('Освещённость рабочего стола', 24, 42);
    ctx.font = '20px sans-serif';
    ['У окна', 'У стены'].forEach((label, i) => {
      const value = i ? 200 : 600;
      const y = 78 + 62 * i;
      ctx.fillStyle = '#143d5a';
      ctx.fillText(label, 24, y + 24);
      ctx.fillText(value + ' лк', 145 + 0.6 * value, y + 24);
      ctx.fillStyle = i ? '#4579ae' : '#038785';
      ctx.fillRect(128, y, 0.6 * value, 34);
    });
    return canvas.toDataURL().split(',')[1]!;
  }, second);
  return {
    name: second ? 'comparison.png' : 'light.png',
    mimeType: 'image/png',
    buffer: Buffer.from(data, 'base64'),
  };
}

type Delivery = {
  mode: 'essay' | 'reading';
  title: string;
  body: string;
  classroom: string;
};

// Reading imports an archive, while the written assignment exercises a standalone HTML file.
function deferredLesson() {
  const { zipSync } = createRequire(join(process.cwd(), 'apps/web/package.json'))(
    'three/addons/libs/fflate.module.js',
  ) as { zipSync: (files: Record<string, Uint8Array>) => Uint8Array };
  return {
    name: 'lab.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from(
      zipSync({
        'index.html': Buffer.from(
          '<!doctype html><head><script defer src="init.js"></script><script defer src="logic.js"></script></head>' +
            '<body><button id="measure">Измерить</button><output id="saved"></output></body>',
        ),
        'init.js': Buffer.from(
          'const measure = document.getElementById("measure"); measure.dataset.value = "42";',
        ),
        'logic.js': Buffer.from(
          'const value = Number(measure.dataset.value);' +
            'measure.onclick = () => { ASA.complete(value); ASA.saveProgress(value); };' +
            'document.addEventListener("DOMContentLoaded", () => { document.getElementById("saved").textContent = ASA.progress || 0; });',
        ),
      }),
    ),
  };
}

async function compose(page: Page, { mode, title, body, classroom }: Delivery) {
  const reading = mode === 'reading';
  await openPortalSection(page, 'Курсы и задания');
  const entry = page.getByRole('button', {
    name: reading ? 'Выдать материал' : 'Создать задание',
    exact: true,
  });
  await checkLayout(
    page,
    mode + '-00-start',
    entry,
    page.getByRole('button', { name: 'Создать курс', exact: true }),
  );
  await entry.click();
  const heading = page.getByLabel(reading ? 'Название материала' : 'Название задания', {
    exact: true,
  });
  const instructions = page.getByLabel('Содержание', { exact: true });
  const tools = page.getByRole('group', { name: 'Добавить блок', exact: true });
  const choose = page.getByRole('button', { name: 'Выбрать класс', exact: true });
  const types = page.getByRole('group', { name: 'Тип задания' });
  if (reading) await expect(types).toHaveCount(0);
  else
    await expect(types.getByRole('button', { name: 'Письменный ответ' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  await checkLayout(page, mode + '-01-new', heading, instructions, tools, choose);
  await heading.fill(title);
  await instructions.fill(body);
  await tools.getByRole('button', { name: '+ Добавить содержимое', exact: true }).click();
  await tools.getByRole('menuitem', { name: 'HTML', exact: true }).click();
  const source = page.getByLabel('HTML-код блока 1');
  if (reading) {
    await page.getByLabel('Импорт HTML блока 1').setInputFiles({
      name: 'sensor.html',
      mimeType: 'text/html',
      buffer: Buffer.from(html),
    });
    await expect(source).toHaveValue(html);
  } else {
    await source.fill(html);
  }
  await tools.getByRole('button', { name: 'Видео', exact: true }).click();
  await page.getByLabel('Адрес блока 2').fill(video);
  await page.getByLabel('Текст блока 2').fill('Как измерять освещённость');
  const [file] = await Promise.all([
    page.waitForEvent('filechooser'),
    tools.getByRole('button', { name: 'Изображение', exact: true }).click(),
  ]);
  const photo = await chart(page);
  const other = await chart(page, true);
  await file.setFiles([photo, other]);
  await expect(page.getByText(/comparison\.png/).first()).toBeVisible();
  await tools.getByRole('button', { name: 'Видео', exact: true }).click();
  await page.getByLabel('Загрузить видео MP4', { exact: true }).setInputFiles(clips);
  await tools.getByRole('button', { name: '+ Добавить содержимое', exact: true }).click();
  await tools.getByRole('menuitem', { name: 'Интерактивный HTML', exact: true }).click();
  await page.getByLabel('Интерактивный HTML или ZIP').setInputFiles(
    reading
      ? deferredLesson()
      : {
          name: 'lab.html',
          mimeType: 'text/html',
          buffer: Buffer.from(
            '<button onclick="ASA.complete(42);ASA.saveProgress(42)">Измерить</button><output id="saved"></output><script>document.getElementById("saved").textContent=ASA.progress||0</script>',
          ),
        },
  );
  await expect(page.getByRole('button', { name: 'Запустить упражнение' }).first()).toBeVisible();
  await expect(page.getByText(/yellow\.mp4/).first()).toBeVisible();
  await expect(page.getByText(/light\.png/).first()).toBeVisible();
  await checkLayout(page, mode + '-02-author', heading, tools, page.getByLabel('Адрес блока 2'));
  await page.getByRole('button', { name: 'Как видит ученик', exact: true }).click();
  const back = page.getByRole('button', { name: 'Вернуться в редактор', exact: true });
  const preview = page.locator('.compose-reading');
  await expect(preview.getByRole('heading', { name: title, exact: true })).toBeVisible();
  await expect(preview.getByText(body, { exact: true })).toBeVisible();
  const htmlFrame = preview.locator('iframe[title="Страница HTML"]');
  await expect(
    htmlFrame.contentFrame().getByRole('heading', { name: 'Датчик света' }),
  ).toBeVisible();
  const pendingImage = preview.getByRole('img', { name: 'light.png' });
  await expect(pendingImage).toHaveJSProperty('naturalWidth', 640);
  await expect(
    preview.getByText(reading ? 'Отметить как прочитанное' : 'Ваш письменный ответ', {
      exact: true,
    }),
  ).toBeVisible();
  await checkLayout(
    page,
    mode + '-03-preview',
    back,
    htmlFrame,
    pendingImage,
    preview.getByRole('button', { name: 'Открыть плеер RUTUBE' }),
  );
  await back.click();
  await expect(heading).toHaveValue(title);
  await choose.click();

  const dialog = page.getByRole('dialog', { name: title });
  const issue = dialog.getByRole('button', {
    name: reading ? 'Выдать материал' : 'Выдать задание',
    exact: true,
  });
  await expect(issue).toBeDisabled();
  await dialog.getByRole('checkbox', { name: classroom }).check();
  const recipients = dialog.getByRole('group', { name: 'Получатели в классе ' + classroom });
  await expect(recipients.getByRole('radio', { name: 'Весь класс' })).toBeChecked();
  if (!reading) {
    await recipients.getByRole('radio', { name: 'Выбранные ученики' }).check();
    await expect(issue).toBeDisabled();
    await recipients.getByRole('checkbox', { name: 'Олег' }).check();
    await expect(recipients.getByRole('checkbox', { name: 'Вера' })).not.toBeChecked();
  }
  await expect(issue).toBeEnabled();
  await checkLayout(page, mode + '-04-recipients', recipients, issue);
  await issue.click();
  await expect(dialog).toBeHidden();
  const receipt = page.getByRole('status').filter({ hasText: classroom });
  await expect(receipt).toContainText(
    reading ? 'Материал выдан. Получателей сейчас · 1.' : 'Задание назначено. Учеников: 1.',
  );
  const open = receipt.getByRole('link', {
    name: (reading ? 'Открыть класс · ' : 'Открыть журнал · ') + classroom,
  });
  await checkLayout(page, mode + '-04-receipt', open);
  return [photo.buffer, other.buffer];
}

async function checkDelivery(page: Page, { mode, body }: Delivery, original: Buffer[]) {
  await expect(page.getByText(body, { exact: true })).toBeVisible();
  const frame = page.locator('iframe[title="Страница HTML"]');
  await expect(frame).toHaveAttribute('sandbox', '');
  await expect(frame.contentFrame().getByRole('heading', { name: 'Датчик света' })).toBeVisible();
  const launch = page.getByRole('button', { name: 'Запустить упражнение', exact: true });
  await launch.click();
  const runner = page
    .frameLocator('iframe[title="Интерактивный HTML"]')
    .frameLocator('iframe[title="Упражнение"]');
  await runner.getByRole('button', { name: 'Измерить' }).click();
  const lesson = page.locator('.interactive-lesson');
  await expect(lesson.locator('output')).toHaveText('42');
  await lesson.getByRole('button', { name: 'Закрыть' }).click();
  await launch.click();
  await expect(runner.locator('#saved')).toHaveText('42');
  await lesson.getByRole('button', { name: 'Закрыть' }).click();
  const photos = page.locator('.task-block-image img');
  const videos = page.locator('.task-block-file video');
  await expect(photos).toHaveCount(2);
  await expect(videos).toHaveCount(2);
  const urls: string[] = [];
  for (const [group, buffers] of [
    [photos, original],
    [videos, clips.map((c) => c.buffer)],
  ] as const) {
    for (const [index, buffer] of buffers.entries()) {
      const element = group.nth(index);
      await element.scrollIntoViewIfNeeded();
      if (group === photos) await expect(element).toHaveJSProperty('naturalWidth', 640);
      const url = await element.evaluate((el: HTMLImageElement | HTMLVideoElement) => {
        const uri = new URL(el.src);
        uri.searchParams.delete('rendition');
        return uri.href;
      });
      const download = await page.request.get(url);
      expect(download.status()).toBe(200);
      expect((await download.body()).equals(buffer)).toBe(true);
      urls.push(url);
      if (group === videos) {
        expect(download.headers()['content-type']).toContain('video/mp4');
        const part = await page.request.get(url, { headers: { Range: 'bytes=4-11' } });
        expect(part.status()).toBe(206);
        expect(part.headers()['content-range']).toBe('bytes 4-11/' + buffer.length);
        expect(await part.body()).toEqual(buffer.subarray(4, 12));
        // Chromium without proprietary codecs still verifies the exact two downloads.
        const played = await element.evaluate(async (el: HTMLVideoElement) => {
          if (!el.canPlayType('video/mp4; codecs="avc1.42E01E"')) return null;
          el.muted = true;
          await el.play();
          el.pause();
          return el.videoWidth;
        });
        if (played !== null) expect(played).toBe(160);
      }
    }
  }
  expect(new Set(urls).size).toBe(4);
  const image = photos.first();
  const start = page.getByRole('button', { name: 'Открыть плеер RUTUBE' });
  await expect(page.getByRole('link', { name: 'Открыть в RUTUBE' })).toHaveAttribute('href', video);
  await checkLayout(page, mode + '-05-learner', frame, image, start);

  // Stop at the provider boundary. No dependency on a public recording or its availability.
  await page.route(embed, (route) => route.fulfill({ contentType: 'text/html', body: '' }));
  const request = page.waitForRequest(embed);
  await start.click();
  expect((await request).resourceType()).toBe('document');
  await expect(page.locator('.lesson-external-video iframe')).toHaveAttribute('src', embed);
  await page.getByRole('button', { name: 'Закрыть плеер' }).click();
  return urls;
}

test('Курсы и задания · письменная работа доступна только выбранному ученику · desktop и 390', async ({
  page,
  browser,
}) => {
  const work: Delivery = {
    mode: 'essay',
    title: 'Сравниваем показания датчика',
    body: 'Рассмотрите диаграмму. Во сколько раз различаются показания? Объясните расчёт.',
    classroom: 'Робототехника · 7А',
  };
  await prepareTeacher();
  const joinCode = await createClassWithStudents(page, work.classroom, [
    { label: 'Вера', handle: 'excluded' },
    { label: 'Олег', handle: 'assigned' },
  ]);
  const classroomUrl = page.url().split('?')[0]!;
  const original = await compose(page, work);
  let assignedMedia: string[];

  const learner = await learnerAssignments(browser, joinCode, 'assigned');
  try {
    const student = learner.page;
    await student.getByRole('button', { name: work.title, exact: true }).click();
    assignedMedia = await checkDelivery(student, work, original);
    const editor = student.getByTestId('essay-response-editor');
    await editor.getByRole('button', { name: 'Написать ответ', exact: true }).click();
    await student.getByRole('button', { name: 'Добавить к ответу' }).click();
    await expect(editor.getByLabel('Ваш письменный ответ', { exact: true })).toHaveValue('42');
    await editor.getByLabel('Ваш письменный ответ', { exact: true }).fill(answer);
    const submit = editor.getByRole('button', { name: 'Сдать ответ', exact: true });
    await student.setViewportSize(mobile);
    await submit.click();
    await expect(editor.getByRole('status').filter({ hasText: 'Ответ сдан' })).toBeVisible();
  } finally {
    await learner.context.close();
  }

  const excluded = await learnerAssignments(browser, joinCode, 'excluded');
  try {
    await expect(excluded.page.getByText(/Заданий и тестов пока нет/)).toBeVisible();
    await expect(excluded.page.getByText(work.title, { exact: true })).toHaveCount(0);
    for (const url of assignedMedia) {
      const inaccessible = await excluded.page.request.get(url);
      expect([403, 404]).toContain(inaccessible.status());
    }
  } finally {
    await excluded.context.close();
  }

  await page.goto(classroomUrl);
  await page
    .getByRole('navigation', { name: 'Разделы класса' })
    .getByRole('button', { name: 'Журнал', exact: true })
    .click();
  await page.getByRole('button', { name: 'Задания', exact: true }).click();
  await page.getByRole('button', { name: new RegExp('^Олег · ' + work.title) }).click();
  await expect(page.getByTestId('submission-essay-text')).toHaveText(answer);
});

test('Курсы и задания · материал без ответа и отметка о прочтении в отчёте · desktop и 390', async ({
  page,
  browser,
}) => {
  const reading: Delivery = {
    mode: 'reading',
    title: 'Как измерить освещённость',
    body: 'Прочитайте памятку и сравните показания у окна и у стены.',
    classroom: 'Лаборатория · 7Б',
  };
  await prepareTeacher();
  const joinCode = await createClassWithStudents(page, reading.classroom, [
    { label: 'Ирина', handle: 'reader' },
  ]);
  const classroomUrl = page.url().split('?')[0]!;
  const original = await compose(page, reading);

  const learner = await learnerAssignments(browser, joinCode, 'reader');
  try {
    const student = learner.page;
    await expect(student.getByText(/Заданий и тестов пока нет/)).toBeVisible();
    const openCourses = student.getByRole('link', {
      name: 'Открыть курсы и материалы',
      exact: true,
    });
    await checkLayout(student, 'reading-04-learning', openCourses);
    await openCourses.click();
    await expect(
      student
        .getByRole('navigation', { name: 'Разделы моего обучения' })
        .getByRole('link', { name: 'Курсы', exact: true }),
    ).toHaveAttribute('aria-current', 'page');
    const opening = student.waitForResponse(
      (response) => response.url().endsWith('/study') && response.request().method() === 'POST',
    );
    await student.getByRole('button', { name: new RegExp(reading.title) }).click();
    expect((await opening).status()).toBe(200);
    await checkDelivery(student, reading, original);
    await expect(student.getByTestId('essay-response-editor')).toHaveCount(0);
    await student.setViewportSize(mobile);
    await student.getByRole('button', { name: 'Материал прочитан', exact: true }).click();
    await expect(student.getByRole('button', { name: 'Снять отметку о прочтении' })).toBeVisible();
  } finally {
    await learner.context.close();
  }

  await page.goto(classroomUrl);
  await page
    .getByRole('navigation', { name: 'Разделы класса' })
    .getByRole('button', { name: 'Обучение', exact: true })
    .click();
  await page
    .getByRole('navigation', { name: 'Материалы класса' })
    .getByRole('button', { name: 'Курсы', exact: true })
    .click();
  await page.getByRole('button', { name: new RegExp(reading.title) }).click();
  const report = page.getByRole('region', { name: 'Просмотры уроков' });
  await expect(report).toContainText('Открыли 1 из 1');
  await report.getByText('Посмотреть по ученикам').click();
  await expect(report).toContainText('Ирина');
  await expect(report).toContainText('Прочтение отмечено');
  await checkLayout(page, 'reading-06-report', report);
});
