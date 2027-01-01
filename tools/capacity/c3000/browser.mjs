import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const origin = 'http://127.0.0.1:4612';
const roundPath = '/api/games/memory/round';
const boardPath = '/api/games/champions/memory?scope=platform&size=5&days=30';

function check(condition, reason) {
  if (!condition) throw new Error(reason);
}

export async function preflight(data, optIn, send = fetch) {
  check(optIn === 'isolated', 'browser-opt-in-required');
  check(
    data?.kind === 'seat' &&
      data.memoryScope === 'platform' &&
      [data.runId, data.seatId, data.classroomId].every(
        (id) => typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id),
      ) &&
      typeof data.credentials?.code === 'string' &&
      /^[A-Za-z0-9]{3}(?:[ -]?[A-Za-z0-9]{3}){2}$/.test(data.credentials.code) &&
      typeof data.credentials.studentCode === 'string' &&
      /^[A-Za-z0-9]{4,10}$/.test(data.credentials.studentCode),
    'browser-invalid-seat',
  );
  const res = await send(origin + '/health/live', {
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  await res.arrayBuffer();
  check(res.status === 200 && res.headers.get('x-c3000-run') === data.runId, 'browser-wrong-host');
}

export function sameHost(url) {
  const target = new URL(url);
  return (
    target.protocol === 'http:' && target.origin === origin && !target.username && !target.password
  );
}

// Read only responses triggered by the real UI. No request interception for scores.
async function clickAndRead(page, runId, label, path, method = 'POST') {
  const [response] = await Promise.all([
    page.waitForResponse((res) => res.url() === origin + path && res.request().method() === method),
    page.getByRole('button', { name: label, exact: true }).click(),
  ]);
  check(response.ok(), 'browser-http-error');
  check(response.headers()['x-c3000-run'] === runId, 'browser-lost-lab-marker');
  return response.json();
}

export async function probe(page, data, stage = () => {}) {
  const ms = {};
  let phaseStarted;
  const begin = (name) => {
    stage(name);
    phaseStarted = performance.now();
  };
  const measure = (name) => {
    ms[name] = Math.round(performance.now() - phaseStarted);
  };
  const initial = performance.now();
  begin('opening');
  await page.goto(origin + '/#/join-class?code=' + encodeURIComponent(data.credentials.code), {
    waitUntil: 'domcontentloaded',
  });
  const code = page.getByLabel('Код ученика', { exact: true });
  await code.waitFor({ state: 'visible' });
  measure('open');
  await code.fill(data.credentials.studentCode);
  begin('login');
  const login = await clickAndRead(page, data.runId, 'Войти', '/api/class-join/studentseat');
  check(
    login?.authenticated === true &&
      login.student?.seatId === data.seatId &&
      login.classroom?.id === data.classroomId,
    'browser-wrong-identity',
  );
  await page.getByLabel('Основная навигация').waitFor({ state: 'attached' });
  measure('loginToNavigation');

  async function openGame() {
    await page.goto(origin + '/#/games', { waitUntil: 'domcontentloaded' });
    const board = await clickAndRead(page, data.runId, 'Играть: Запомни число', boardPath, 'GET');
    await page
      .getByRole('button', { name: 'На рекорд', exact: true })
      .waitFor({ state: 'visible' });
    check(board?.self?.me === true, 'browser-wrong-board');
    return board;
  }

  begin('games');
  const board = await openGame();
  check(board.personal === null && board.recent === null, 'browser-fresh-seat-required');
  measure('gamesToReady');
  ms.openToReady = Math.round(performance.now() - initial);
  begin('challenge');
  const challenge = await clickAndRead(page, data.runId, 'На рекорд', roundPath);
  const number = page.locator('.nm-show[data-ranked="true"] .nm-number');
  await number.waitFor({ state: 'visible' });
  const shown = await number.textContent();
  check(/^[1-9][0-9]{2}$/.test(shown) && shown === challenge?.number, 'browser-number-mismatch');
  measure('clickToNumber');

  // Use the visible number. Let the application's own three-second timer run.
  begin('recall');
  const answer = page.getByLabel('Какое число вы видели?', { exact: true });
  await answer.waitFor({ state: 'visible' });
  await answer.pressSequentially(shown, { delay: 250 });
  begin('submit');
  const receipt = await clickAndRead(page, data.runId, 'Проверить', roundPath);
  check(
    receipt?.correct === true && receipt.score === 3 && receipt.best === 3,
    'browser-bad-score',
  );
  await page
    .getByRole('button', { name: 'Дальше · 4 цифры', exact: true })
    .waitFor({ state: 'visible' });
  measure('submitToConfirmation');

  // Hard reload discards component state. The new leaderboard must confirm the same record.
  begin('reopen');
  await page.reload({ waitUntil: 'domcontentloaded' });
  const saved = await openGame();
  check(
    saved.personal === 3 &&
      saved.recent === 3 &&
      saved.self.score === 3 &&
      Number.isSafeInteger(saved.self.rank) &&
      saved.self.rank >= 1,
    'browser-score-not-persisted',
  );
  measure('reloadToStandings');
  return { scenario: 'memory-ui', browsers: 1, score: 3, ms, capacity: 'NOT_MEASURED' };
}

async function main() {
  let phase = 'options';
  let browser;
  try {
    check(process.argv.length === 3 && process.env.ASA_C3000_BROWSER === 'isolated', 'usage');
    phase = 'fixture';
    const data = JSON.parse(await readFile(process.argv[2], 'utf8'));
    phase = 'preflight';
    await preflight(data, process.env.ASA_C3000_BROWSER);
    phase = 'chromium';
    const { chromium } = await import('@playwright/test');
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false });
    await context.route('**/*', (route) =>
      sameHost(route.request().url()) ? route.continue() : route.abort(),
    );
    await context.routeWebSocket('**/*', (socket) => socket.close());
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const result = await probe(page, data, (name) => {
      phase = name;
    });
    console.log(JSON.stringify({ ok: true, runId: data.runId, ...result }));
  } catch {
    // Playwright diagnostics can contain the login URL and input. Never print them.
    console.error(
      JSON.stringify({ ok: false, scenario: 'memory-ui', phase, capacity: 'NOT_MEASURED' }),
    );
    process.exitCode = 1;
  } finally {
    await browser?.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
