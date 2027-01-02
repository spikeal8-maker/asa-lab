import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { PNG } from 'pngjs';
import type { PublicRoboticsArtifactV6 } from '../packages/contracts/src/public-robotics-artifact-v6';
import type { Project, ProjectDraft } from '../contexts/projects/domain/project';
import type { RoboticsProject } from '../contexts/robotics/domain/document';
import { measureRoboticsDistance } from '../contexts/robotics/domain/world';
import { createRoboticsBall } from '../contexts/robotics/domain/world-document';
import { collectBrowserFailures } from './browser-failures';
import { accountMenu, openAccountMenu, openPortalSection, portalTopBar } from './portal-navigation';

// This spec uses the ordinary production entry, cookie sessions and Project Core
// against e2e/server.mjs's real isolated PostgreSQL. The unrelated MAX login
// SDK is the only external script stubbed in these ordinary account journeys.
async function isolateExternalLogin(context: BrowserContext) {
  await context.route('https://st.max.ru/js/max-web-app.js', (route) =>
    route.fulfill({ contentType: 'application/javascript', body: '' }),
  );
}

test.beforeEach(({ context }) => isolateExternalLogin(context));

const EVIDENCE = 'e2e/artifacts/robotics-projects';
const WIDTHS = [1440, 1024, 390, 320] as const;
const PRIVATE_SOURCE = 'ROBOTICS_PRIVATE_PROGRAM_MUST_NOT_APPEAR_PUBLICLY';
const origin = (page: Page): string => new URL(page.url()).origin;
const digest = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Compare actual CSS bar endpoints to the captured real orthographic render inputs.
 * Neither the label nor a self-reported pixels/metre value is a projection oracle.
 */
async function sideRuler(page: Page) {
  const ruler = page.getByTestId('robotics-side-scale');
  await expect(ruler).toBeVisible(); // WebGL fallback is deliberately not a PASS.
  const read = () =>
    ruler.evaluate((element) => {
      const bar = element.querySelector<HTMLElement>('.robotics-side-scale-bar');
      const canvas = element.parentElement?.querySelector('canvas');
      const toolbar = document.querySelector<HTMLElement>('.robotics-field-toolbar');
      if (!bar || !canvas || !toolbar)
        throw new Error('Side ruler lost its real canvas/bar/toolbar');
      if (
        canvas.dataset.rendered !== 'true' ||
        element.parentElement?.getAttribute('data-renderer') !== 'webgl'
      )
        throw new Error('Side ruler has no actual WebGL render');
      const projection: number[] = JSON.parse(element.getAttribute('data-projection') ?? 'null');
      if (projection?.length !== 7 || !projection.every(Number.isFinite))
        throw new Error('Missing actual orthographic render inputs');
      const [left, right, top, bottom, zoom, width, height] = projection as [
        number,
        number,
        number,
        number,
        number,
        number,
        number,
      ];
      const label = element.textContent?.trim() ?? '';
      const match = /^([\d.,]+)\s*(мм|см|м)$/.exec(label);
      if (!match) throw new Error('Unreadable metric label: ' + label);
      const meters =
        Number(match[1]!.replace(',', '.')) /
        (match[2] === 'мм' ? 1000 : match[2] === 'см' ? 100 : 1);
      const viewport = canvas.getBoundingClientRect();
      const pixels = bar.getBoundingClientRect().width;
      const horizontal = (meters * zoom * width) / (right - left);
      const vertical = (meters * zoom * height) / (top - bottom);
      const error = Math.max(
        Math.abs(pixels - horizontal),
        Math.abs(pixels - vertical),
        Math.abs(width - viewport.width),
        Math.abs(height - viewport.height),
      );
      return {
        meters,
        pixels,
        label,
        error,
        zoom,
        pixelsPerMeter: (zoom * width) / (right - left),
        viewport: viewport.toJSON(),
        bounds: element.getBoundingClientRect().toJSON(),
        toolbar: toolbar.getBoundingClientRect().toJSON(),
        toolbarCount: document.querySelectorAll('.robotics-field-toolbar').length,
      };
    });
  await expect.poll(async () => (await read()).error).toBeLessThanOrEqual(1);
  const measurement = await read();
  expect(measurement.meters).toBeGreaterThan(0);
  expect(measurement.pixels).toBeGreaterThan(0);
  expect(measurement.bounds.left).toBeGreaterThanOrEqual(measurement.viewport.left);
  expect(measurement.bounds.right).toBeLessThanOrEqual(measurement.viewport.right);
  expect(measurement.bounds.top).toBeGreaterThanOrEqual(measurement.viewport.top);
  expect(measurement.bounds.bottom).toBeLessThanOrEqual(measurement.viewport.bottom);
  expect(measurement.toolbarCount).toBe(1);
  expect(measurement.toolbar.width).toBeGreaterThan(0);
  expect(measurement.toolbar.height).toBeGreaterThan(0);
  expect(measurement.toolbar.bottom).toBeLessThanOrEqual(measurement.viewport.top + 1);
  await expect(ruler).toHaveAccessibleName('Масштаб бокового вида: ' + measurement.label);
  await expect(ruler).toHaveCSS('pointer-events', 'none');
  await expect(ruler).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(ruler).toHaveCSS('border-width', '0px');
  await expect(ruler).toHaveCSS('border-radius', '0px');
  await expect(ruler).toHaveCSS('box-shadow', 'none');
  return measurement;
}

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected an API response object');
  return value as Record<string, unknown>;
}

function responseString(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0)
    throw new Error('Expected a nonempty API string');
  return value;
}

function responseRevision(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
    throw new Error('Expected a positive API revision');
  return value;
}

async function register(page: Page, label: string) {
  const unique = randomUUID().replaceAll('-', '');
  const credentials = {
    email: `robotics-${unique}@isolated.test`,
    password: `Robotics-${unique}-Password`,
  };
  await page.goto('/#/');
  await page
    .locator('.public-home-header-actions')
    .getByRole('button', { name: 'Создать аккаунт', exact: true })
    .click();
  await page.getByLabel('Email', { exact: true }).fill(credentials.email);
  await page.getByLabel('Отображаемое имя', { exact: true }).fill(label);
  await page.getByLabel('Дата рождения', { exact: true }).fill('1991-04-18');
  await page.getByLabel('Пароль', { exact: true }).fill(credentials.password);
  const botCheck = page.getByRole('checkbox', { name: 'Я не робот' });
  if (await botCheck.isVisible()) {
    await botCheck.press('Space');
    await expect(botCheck).toBeChecked();
    await expect(page.locator('.bot-check')).toHaveAttribute('data-status', 'ready');
  }
  const submit = page.getByRole('button', { name: 'Создать аккаунт', exact: true });
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(page).toHaveURL(/#\/home$/);
  return credentials;
}

async function login(page: Page, credentials: { email: string; password: string }): Promise<void> {
  await page.goto('/#/');
  await page
    .locator('.public-home-header-actions')
    .getByRole('button', { name: 'Войти', exact: true })
    .click();
  await page.getByLabel('Почта или логин', { exact: true }).fill(credentials.email);
  await page.getByLabel('Пароль', { exact: true }).fill(credentials.password);
  const botCheck = page.getByRole('checkbox', { name: 'Я не робот' });
  if (await botCheck.isVisible()) {
    await botCheck.press('Space');
    await expect(botCheck).toBeChecked();
    await expect(page.locator('.bot-check')).toHaveAttribute('data-status', 'ready');
  }
  const submit = page.getByRole('button', { name: 'Войти', exact: true });
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(page).toHaveURL(/#\/home$/);
}

async function readProject(
  page: Page,
  projectId: string,
): Promise<{
  project: Project;
  draft: Omit<ProjectDraft, 'document'> & { document: RoboticsProject };
}> {
  const response = await page.request.get(`/api/projects/${projectId}`);
  expect(response.status()).toBe(200);
  return response.json();
}

async function saved(page: Page, projectId: string) {
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId('robotics-account-editor')).toHaveAttribute(
    'data-server-revision',
    /^[1-9]\d*$/,
  );
  await expect(page.locator('.robotics-header-save')).toHaveAttribute('data-save-state', 'saved');
  const result = await readProject(page, projectId);
  expect(
    await page.getByTestId('robotics-account-editor').getAttribute('data-server-revision'),
  ).toBe(String(result.draft.revision));
  return result;
}

/** Restore access to the existing dock on narrow screens before switching modes.
 * This is test navigation only; do not bypass a hidden or broken user control.
 */
async function ensureFieldDockVisible(page: Page): Promise<void> {
  const dock = page.locator('#robotics-field-catalog');
  const visibleInViewport = await dock.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      rect.right > 0 &&
      rect.bottom > 0 &&
      rect.left < innerWidth &&
      rect.top < innerHeight &&
      style.display !== 'none' &&
      style.visibility !== 'hidden'
    );
  });
  const mobileToggle = page.getByRole('button', { name: 'Развернуть компоненты поля' });
  if (await mobileToggle.isVisible()) {
    await mobileToggle.click();
    await expect(page.locator('#robotics-field-dock-content')).toBeVisible();
    return;
  }
  if (visibleInViewport) return;
  const toggle = page.locator('.robotics-field-toolbar .robotics-field-catalog-toggle');
  await expect(toggle).toBeVisible();
  // A panel left expanded outside the current narrow viewport must be closed
  // through the real control before reopening at the new viewport geometry.
  if ((await toggle.getAttribute('aria-expanded')) === 'true') await toggle.click();
  await toggle.click();
  await expect(dock).toBeInViewport();
}

async function openFieldSettings(page: Page): Promise<void> {
  // The profile menu remains open after invoking Publication. Close the actual
  // native details before interacting with the right-hand field dock underneath.
  const profileMenu = page.locator('.robotics-unified-header .robotics-header-profile');
  if ((await profileMenu.count()) && (await profileMenu.getAttribute('open')) !== null) {
    await profileMenu.locator(':scope > summary').click();
    await expect(profileMenu).not.toHaveAttribute('open', '');
  }
  const toggle = page.getByRole('button', { name: 'Элементы поля', exact: true });
  if ((await toggle.isVisible()) && (await toggle.getAttribute('aria-expanded')) !== 'true')
    await toggle.click();
  await ensureFieldDockVisible(page);
  const fieldTab = page
    .locator('#robotics-field-catalog')
    .getByRole('tab', { name: 'Настройки поля', exact: true });
  if ((await fieldTab.count()) && (await fieldTab.getAttribute('aria-selected')) !== 'true')
    await fieldTab.click();
  const settings = page.locator('.robotics-field-settings-sheet');
  if ((await settings.isVisible()) && (await settings.getAttribute('open')) === null)
    await settings.locator(':scope > summary').click();
}

/** Switch the E4 dock to its object catalogue before selecting a new tool.
 * The old test assumed palette and selected properties were visible together;
 * do not weaken any test, timer, world assertion or publication gate.
 */
async function showObjectCatalog(
  page: Page,
  section: 'Предметы' | 'Трасса' = 'Предметы',
): Promise<void> {
  const toggle = page.getByRole('button', { name: 'Элементы поля', exact: true });
  if ((await toggle.isVisible()) && (await toggle.getAttribute('aria-expanded')) !== 'true')
    await toggle.click();
  await ensureFieldDockVisible(page);
  const tab = page
    .locator('#robotics-field-catalog')
    .getByRole('tab', { name: section, exact: true });
  await tab.click();
  await expect(page.getByTestId('robotics-field-palette')).toBeVisible();
}

/** Select the real scene object, not the removed right-hand object list.
 * This exercises the new floating editor and keeps all object invariants. */
async function selectFieldObject(page: Page, key: string): Promise<void> {
  await fieldPrimaryButton(page, 'Сверху').click();
  const dismissInspector = page.getByRole('button', { name: 'Закрыть параметры объекта' });
  if (await dismissInspector.isVisible()) await dismissInspector.click();
  const closeCatalog = page.getByRole('button', { name: 'Закрыть каталог элементов' });
  if (await closeCatalog.isVisible()) await closeCatalog.click();
  await page.getByRole('button', { name: 'Показать поле целиком', exact: true }).click();
  // Resize grips share data-scene-key with the source item. Select the
  // actual body/path, otherwise Playwright clicks a grip behind the object.
  const shape = page
    .locator('#robotics-panel-field [data-scene-key="' + key + '"]:not([data-vector-handle])')
    .first();
  await expect(shape).toBeAttached();
  if (key.startsWith('mark-group:')) {
    // Straight SVG lines can have a zero-width/zero-height DOM bounding box,
    // even though their visible stroke is clickable. Use the real path center.
    const position = await shape.evaluate((element) => {
      if (!(element instanceof SVGPathElement)) throw new Error('Expected an SVG path.');
      const matrix = element.getScreenCTM();
      if (!matrix) throw new Error('SVG path is not on screen.');
      const midpoint = element.getPointAtLength(element.getTotalLength() / 2);
      const screen = midpoint.matrixTransform(matrix);
      return { x: screen.x, y: screen.y };
    });
    await page.mouse.click(position.x, position.y);
  } else {
    await expect(shape).toBeVisible();
    await shape.click({ timeout: 15_000 });
  }
  const card = page.locator('#robotics-panel-field .studio-object-card');
  if (await card.isVisible())
    await card.getByRole('button', { name: 'Свойства', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Параметры выбранного объекта' })).toBeVisible();
}

async function numberField(page: Page, label: string, value: number): Promise<void> {
  const field = page.getByRole('spinbutton', { name: label, exact: true });
  if (!(await field.isVisible())) await openFieldSettings(page);
  await field.fill(String(value), { timeout: 20_000 });
  await field.press('Tab', { timeout: 20_000 });
  await expect(field).toHaveAttribute('aria-invalid', 'false');
}

/** Inspect native focus scrolling as-is: scrolling here would hide header-overlap regressions. */
async function fieldErrorLeavesFocusUncovered(invalidField: Locator, nextField: Locator) {
  await expect(nextField).toBeFocused();
  await expect
    .poll(() =>
      nextField.evaluate((input) => {
        const bounds = input.getBoundingClientRect();
        const inset = Math.min(4, bounds.width / 4, bounds.height / 4);
        const xs = [bounds.left + inset, bounds.left + bounds.width / 2, bounds.right - inset];
        const ys = [bounds.top + inset, bounds.top + bounds.height / 2, bounds.bottom - inset];
        return {
          focused: document.activeElement === input,
          inViewport:
            bounds.width > 0 &&
            bounds.height > 0 &&
            bounds.left >= 0 &&
            bounds.top >= 0 &&
            bounds.right <= innerWidth &&
            bounds.bottom <= innerHeight,
          uncovered: xs.every((x) =>
            ys.every((y) => {
              const hit = document.elementFromPoint(x, y);
              return hit === input || (hit !== null && input.contains(hit));
            }),
          ),
        };
      }),
    )
    .toEqual({ focused: true, inViewport: true, uncovered: true });
  await expect
    .poll(() =>
      invalidField.evaluate((input) => {
        const error = input.closest('label')?.querySelector('[role="alert"]');
        const text = error?.firstChild;
        if (!error || !text || text.nodeType !== Node.TEXT_NODE || !text.textContent?.length)
          return { inViewport: false, uncovered: false };
        // The first glyph catches an obscured beginning even when later wrapped lines are visible.
        const range = document.createRange();
        range.setStart(text, 0);
        range.setEnd(text, 1);
        const bounds = range.getBoundingClientRect();
        const hit = document.elementFromPoint(
          bounds.left + bounds.width / 2,
          bounds.top + bounds.height / 2,
        );
        return {
          inViewport:
            bounds.width > 0 &&
            bounds.height > 0 &&
            bounds.left >= 0 &&
            bounds.top >= 0 &&
            bounds.right <= innerWidth &&
            bounds.bottom <= innerHeight,
          uncovered: hit === error || (hit !== null && error.contains(hit)),
        };
      }),
    )
    .toEqual({ inViewport: true, uncovered: true });
}

async function noOverflow(page: Page): Promise<void> {
  const size = await page.evaluate(() => ({
    viewport: innerWidth,
    document: document.documentElement.scrollWidth,
  }));
  expect(size.document).toBeLessThanOrEqual(size.viewport);
}

async function visibleControl(page: Page, control: Locator): Promise<void> {
  await expect(control).toBeVisible();
  const box = await control.boundingBox();
  const viewport = page.viewportSize()!;
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThan(24);
  expect(box!.height).toBeGreaterThanOrEqual(28);
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 1);
}

const FIELD_PRIMARY_BUTTONS = [
  'Сверху',
  'Перспектива',
  'Сбоку',
  'Отдалить поле',
  'Приблизить поле',
] as const;
type FieldPrimaryButton = (typeof FIELD_PRIMARY_BUTTONS)[number];

const fieldToolbar = (page: Page) =>
  page.getByRole('toolbar', { name: 'Инструменты поля', exact: true });
const fieldPrimaryButton = (page: Page, name: FieldPrimaryButton) =>
  fieldToolbar(page).getByRole('button', { name, exact: true });
const fieldScale = (page: Page) => fieldToolbar(page).getByLabel('Масштаб поля', { exact: true });

async function measurePrimaryControl(control: Locator, hitTest: boolean, minimum: number) {
  await expect(control).toHaveCount(1);
  const measurement = await control.evaluate((element, hitTest) => {
    const bounds = element.getBoundingClientRect();
    const x = bounds.x + bounds.width / 2;
    const y = bounds.y + bounds.height / 2;
    const hit = document.elementFromPoint(x, y);
    const containedBy = (area: DOMRect, axis: 'x' | 'y') =>
      axis === 'x'
        ? bounds.left >= area.left && bounds.right <= area.right + 1
        : bounds.top >= area.top && bounds.bottom <= area.bottom + 1;
    let unclipped =
      bounds.left >= 0 &&
      bounds.top >= 0 &&
      bounds.right <= innerWidth + 1 &&
      bounds.bottom <= innerHeight + 1;
    for (let parent = element.parentElement; parent && unclipped; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      const area = parent.getBoundingClientRect();
      if (style.overflowX !== 'visible') unclipped = containedBy(area, 'x');
      if (style.overflowY !== 'visible') unclipped &&= containedBy(area, 'y');
    }
    return {
      bounds: bounds.toJSON(),
      center: { x, y },
      unclipped,
      hittable: !hitTest || (hit !== null && element.contains(hit)),
    };
  }, hitTest);
  expect(measurement.unclipped, JSON.stringify(measurement.bounds)).toBe(true);
  expect(measurement.hittable).toBe(true);
  expect(measurement.bounds.width).toBeGreaterThanOrEqual(minimum);
  expect(measurement.bounds.height).toBeGreaterThanOrEqual(minimum);
  return measurement;
}

/** Client bounds and hit-testing do not scroll a previously offscreen control into view. */
async function measurePrimaryFieldControls(page: Page) {
  const width = page.viewportSize()!.width;
  await expect(fieldToolbar(page)).toHaveCount(1);
  await noOverflow(page);
  const buttons = [];
  for (const name of FIELD_PRIMARY_BUTTONS) {
    buttons.push({
      name,
      ...(await measurePrimaryControl(
        fieldPrimaryButton(page, name),
        true,
        width === 320 ? 44 : 1,
      )),
    });
  }
  await expect(fieldScale(page)).toHaveText(/^\d+%$/);
  const scale = await measurePrimaryControl(fieldScale(page), false, 1);
  if (width === 320) {
    const centersY = [...buttons.map(({ center }) => center.y), scale.center.y];
    expect(Math.max(...centersY) - Math.min(...centersY)).toBeLessThanOrEqual(2);
  }
  return { width, buttons, scale };
}

async function clickPrimaryFieldControl(page: Page, name: FieldPrimaryButton) {
  const control = fieldPrimaryButton(page, name);
  await expect(control).toBeEnabled();
  const { center } = await measurePrimaryControl(control, true, 1);
  await page.mouse.click(center.x, center.y);
}

async function roundTripFieldZoom(page: Page, renderAttribute: 'data-camera' | 'data-projection') {
  const canvas = page.getByTestId('robotics-field-spatial').locator('canvas');
  await canvas.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  const readZoom = async () => Number((await fieldScale(page).textContent())?.replace('%', ''));
  const before = await readZoom();
  const initialRender = await canvas.getAttribute(renderAttribute);
  expect(initialRender).not.toBeNull();
  await clickPrimaryFieldControl(page, 'Приблизить поле');
  await expect.poll(readZoom).toBeGreaterThan(before);
  await expect(canvas).not.toHaveAttribute(renderAttribute, initialRender!);
  const increased = await readZoom();
  const zoomedRender = await canvas.getAttribute(renderAttribute);
  await clickPrimaryFieldControl(page, 'Отдалить поле');
  await expect.poll(readZoom).toBeLessThan(increased);
  await expect(canvas).not.toHaveAttribute(renderAttribute, zoomedRender!);
  return { before, increased, decreased: await readZoom() };
}

/**
 * Navigation and publication stay available when the single-row Robotics
 * header moves secondary actions into its compact menu.
 * Inspect the actual visible action instead of assuming desktop-only buttons.
 */
async function roboticsHeaderAction(
  page: Page,
  label: 'Главная' | 'Аккаунт' | 'Публикация',
  activate = false,
): Promise<void> {
  const header = page.locator('.robotics-unified-header');
  const inline =
    label === 'Публикация'
      ? header.locator('.robotics-header-publish')
      : header.locator('.robotics-header-navigation').getByRole('button', {
          name: label,
          exact: true,
        });
  if (await inline.isVisible()) {
    await visibleControl(page, inline);
    if (activate) await inline.click();
    return;
  }
  const summary = header.locator('.robotics-header-menu > summary');
  await visibleControl(page, summary);
  await summary.click();
  const action = header
    .locator('.robotics-header-menu-panel')
    .getByRole('button', { name: label, exact: true });
  await visibleControl(page, action);
  if (activate) await action.click();
  else await summary.click();
}

async function gridControlGeometry(control: Locator): Promise<void> {
  await expect(control).toBeVisible();
  const geometry = await control.evaluate((element) => {
    const label = element.closest('label');
    if (!label || label.control !== element) throw new Error('Expected a native checkbox label');
    const caption = Array.from(label.childNodes).find(
      (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim() === 'Сетка',
    );
    if (!caption) throw new Error('Expected the grid checkbox caption');
    const range = document.createRange();
    range.selectNodeContents(caption);
    const glyph = element.getBoundingClientRect();
    const touch = label.getBoundingClientRect();
    const text = range.getBoundingClientRect();
    return {
      glyphWidth: glyph.width,
      glyphHeight: glyph.height,
      touchWidth: touch.width,
      touchHeight: touch.height,
      captionFragments: range.getClientRects().length,
      captionGap: text.left - glyph.right,
      centerOffset: Math.abs(text.top + text.height / 2 - glyph.top - glyph.height / 2),
    };
  });
  expect(geometry.glyphWidth).toBeGreaterThanOrEqual(14);
  expect(geometry.glyphWidth).toBeLessThanOrEqual(24);
  expect(geometry.glyphHeight).toBeGreaterThanOrEqual(14);
  expect(geometry.glyphHeight).toBeLessThanOrEqual(24);
  expect(geometry.touchWidth).toBeGreaterThanOrEqual(44);
  expect(geometry.touchHeight).toBeGreaterThanOrEqual(44);
  expect(geometry.captionFragments).toBe(1);
  expect(geometry.captionGap).toBeGreaterThanOrEqual(3);
  expect(geometry.captionGap).toBeLessThanOrEqual(16);
  expect(geometry.centerOffset).toBeLessThanOrEqual(2);
}

async function cardPreview(page: Page, title: string): Promise<Locator> {
  const card = page
    .getByTestId('project-card')
    .filter({ has: page.getByRole('heading', { name: title, exact: true }) });
  await expect(card).toHaveCount(1);
  await card.scrollIntoViewIfNeeded();
  const image = card.getByTestId('project-preview-snapshot');
  await expect(image).toBeVisible();
  await expect
    .poll(() =>
      image.evaluate((element) => {
        const picture = element as HTMLImageElement;
        return picture.complete && picture.naturalWidth === 480 && picture.naturalHeight === 360;
      }),
    )
    .toBe(true);
  // The rating row can arrive above the shelf between two Playwright calls.
  // Measure the entire card in one layout so all coordinates share an origin.
  const { frame, imageBox, cardBox, fit } = await image.evaluate((element) => {
    const surface = element.closest('.project-card-frame');
    const parent = surface?.closest('[data-testid="project-card"]');
    if (!surface || !parent) throw new Error('Missing preview frame or project card');
    const measure = (node: Element) => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return { x, y, width, height, ratio: getComputedStyle(node).aspectRatio };
    };
    return {
      frame: measure(surface),
      imageBox: measure(element),
      cardBox: measure(parent),
      fit: getComputedStyle(element).objectFit,
    };
  });
  expect(frame.width).toBeGreaterThan(32);
  expect(frame.height).toBeGreaterThan(32);
  expect(frame.height).toBeLessThan(cardBox.height);
  expect(imageBox.width).toBeGreaterThan(0);
  expect(imageBox.height).toBeGreaterThan(0);
  expect(imageBox.x).toBeGreaterThanOrEqual(frame.x - 1);
  expect(imageBox.y).toBeGreaterThanOrEqual(frame.y - 1);
  expect(imageBox.x + imageBox.width).toBeLessThanOrEqual(frame.x + frame.width + 1);
  expect(imageBox.y + imageBox.height).toBeLessThanOrEqual(frame.y + frame.height + 1);
  expect(fit).toBe('contain');
  // Home shelves and My Projects deliberately have different card shapes.
  // Respect their actual CSS ratio; an auto frame is sized by its square card.
  for (const box of [cardBox, frame]) {
    const { ratio } = box;
    if (ratio === 'auto') continue;
    const [horizontal, vertical = 1] = ratio.split('/').map(Number);
    expect(horizontal).toBeGreaterThan(0);
    expect(vertical).toBeGreaterThan(0);
    expect(Math.abs(box.height - (box.width * vertical!) / horizontal!)).toBeLessThanOrEqual(2);
  }
  const raster = await image.evaluate(async (element) => {
    const picture = element as HTMLImageElement;
    await picture.decode();
    const canvas = document.createElement('canvas');
    canvas.width = picture.naturalWidth;
    canvas.height = picture.naturalHeight;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not inspect the saved preview');
    context.drawImage(picture, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let opaque = true;
    let nonBackgroundPixels = 0;
    for (let offset = 0; offset < pixels.length; offset += 4) {
      opaque &&= pixels[offset + 3] === 255;
      if (
        Math.abs(pixels[offset]! - pixels[0]!) +
          Math.abs(pixels[offset + 1]! - pixels[1]!) +
          Math.abs(pixels[offset + 2]! - pixels[2]!) >
        24
      )
        nonBackgroundPixels += 1;
    }
    return { opaque, nonBackgroundPixels, png: canvas.toDataURL('image/png') };
  });
  expect(raster.opaque).toBe(true);
  expect(raster.nonBackgroundPixels).toBeGreaterThan(1000);
  const png = Buffer.from(raster.png.split(',')[1]!, 'base64');
  expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  const location = new URL(page.url()).hash.startsWith('#/projects') ? 'my-projects' : 'home';
  writeFileSync(`${EVIDENCE}/source-preview-${location}-${page.viewportSize()!.width}.png`, png);
  return card;
}

// Generic primitives, dimensional controls and the strict snap grid live in
// the coordinate editor. New Arduino projects first show the shared 3D field.
async function openPrecisionField(page: Page) {
  await page.getByRole('button', { name: 'Окна', exact: true }).click();
  const precision = page.getByRole('button', { name: 'Точная разметка', exact: true });
  if ((await precision.getAttribute('aria-pressed')) === 'false') await precision.click();
  else await precision.press('Escape');
  await expect(page.getByTestId('robotics-lab')).toHaveAttribute('data-linked-views', 'false');
}

async function selectArduinoProjectMode(page: Page) {
  await page.getByRole('tab', { name: 'Код', exact: true }).click();
  await page.getByRole('button', { name: 'Arduino', exact: true }).click();
  await expect(page.getByTestId('arduino-block-workspace')).toBeVisible();
  await page.getByRole('tab', { name: 'Поле', exact: true }).click();
  await expect(page.getByTestId('robotics-lab')).toHaveAttribute('data-linked-views', 'true');
  await openPrecisionField(page);
}

async function createStudioAccountProject(page: Page, author: string) {
  mkdirSync(EVIDENCE, { recursive: true });
  const failures = collectBrowserFailures(page, {
    allowAnonymousSessionProbe: true,
    allowAdminAccessProbe: true,
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await register(page, author);
  await page.locator('.portal-header .portal-quick-create > summary').click();
  const creation = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/projects' && r.request().method() === 'POST',
  );
  await page
    .locator('.portal-header .portal-create-options')
    .getByRole('button', { name: /^Робототехника/ })
    .click();
  const created = await creation;
  expect(created.status()).toBe(201);
  const projectId = responseString(record(record(await created.json()).project).id);
  await expect(page.getByTestId('robotics-account-editor')).toBeVisible();
  return { projectId, failures };
}

test('Studio places M3 on the 3D chassis, moves a screw on mobile and exports the actual parts', async ({
  page,
}) => {
  test.setTimeout(150_000);
  const directory = 'e2e/artifacts/robotics-studio-workspace';
  const { projectId, failures } = await createStudioAccountProject(page, 'Автор сборки TT');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const tab = (name: string) => page.getByRole('tab', { name, exact: true }).click();
  const place = button('Разместить крепёж на модели');
  const overlay = page.getByRole('group', { name: 'Монтаж крепежа' });
  const marker = overlay.locator('[data-mount-index="0"]');
  const kind = page.getByRole('combobox', { name: 'Новый крепёж' });
  const current = page.getByRole('combobox', { name: 'Экземпляр крепежа' });
  await tab('Робот');
  await page.getByRole('combobox', { name: 'Модель робота', exact: true }).selectOption('user');
  await button('Создать своего робота').click();
  await page.getByRole('textbox', { name: 'Название робота' }).fill('Ровер TT');
  await button('Создать').click();
  await page.locator('.studio-fittings summary').click();
  await kind.selectOption('washer');
  await place.click();
  await expect(overlay.locator('[data-mount-index]')).toHaveCount(23);
  await expect(button('Установить')).toBeDisabled();
  await marker.click();
  await expect(button('Установить')).toBeEnabled();
  const before = await marker.evaluate((el) => el.style.left);
  await button('Приблизить модель').click();
  await expect.poll(() => marker.evaluate((el) => el.style.left)).not.toBe(before);
  await page.keyboard.press('Escape');
  await expect(overlay).toHaveCount(0);
  await expect(current).toHaveCount(0);
  await place.click();
  await marker.click();
  await button('Установить').click();
  await expect(current).toHaveValue('m3-1');
  await kind.selectOption('screw12');
  await place.click();
  await expect(marker).toBeDisabled();
  const height = overlay.getByRole('spinbutton', { name: 'Высота крепежа, мм' });
  await height.fill('0.5');
  await marker.click();
  await height.fill('0.4');
  await expect(button('Установить')).toBeDisabled();
  await height.fill('0.5');
  await expect(button('Установить')).toBeEnabled();
  await page.screenshot({ path: directory + '/lab-mounts.png' });
  await button('Установить').click();
  await expect(current).toHaveValue('m3-2');
  const placed = (await saved(page, projectId)).draft.document;
  expect(placed.studioAssembly).toMatchObject({
    garage: {
      entries: [
        {
          settings: {
            fittings: [
              { id: 'm3-1', type: 'washer', x: -18.5, y: 0, z: 19.5 },
              { id: 'm3-2', type: 'screw12', x: -18.5, y: 0.5, z: 19.5 },
            ],
          },
        },
      ],
    },
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await button('Перенести крепёж на модели').click();
  const target = overlay.locator('[data-mount-index="1"]');
  await target.click();
  await expect(button('Перенести')).toBeInViewport();
  await page.screenshot({ path: directory + '/lab-mounts-phone.png' });
  await button('Перенести').click();
  const moved = (await saved(page, projectId)).draft.document;
  expect(moved.studioAssembly).toMatchObject({
    garage: {
      entries: [
        {
          settings: {
            fittings: [
              { id: 'm3-1', type: 'washer', x: -18.5, y: 0, z: 19.5 },
              { id: 'm3-2', type: 'screw12', x: 18.5, y: 0.5, z: 19.5 },
            ],
          },
        },
      ],
    },
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await tab('Робот');
  await page.locator('.studio-assembly-list summary').click();
  const table = page.getByRole('table', { name: 'Детали робота «Ровер TT»' });
  await expect(table).toContainText('screw12');
  await expect(table).toContainText('washer');
  await table.scrollIntoViewIfNeeded();
  await page.screenshot({ path: directory + '/lab-parts-list.png' });
  const [file] = await Promise.all([page.waitForEvent('download'), button('Скачать CSV').click()]);
  expect(file.suggestedFilename()).toBe('asa-lab-tt.csv');
  const csv = readFileSync(await file.path(), 'utf8');
  expect(csv).toContain('"Ровер TT";"screw12";');
  expect(csv).toContain('"Ровер TT";"washer";');
  expect(csv).not.toContain('"screw8"');
  await page.locator('.studio-fittings summary').click();
  await current.selectOption('m3-2');
  await button('Перенести крепёж на модели').click();
  await overlay.getByRole('combobox').selectOption('0');
  await button('Отмена').click();
  await expect(overlay).toHaveCount(0);
  await expect(page.getByRole('spinbutton', { name: 'X, мм' })).toHaveValue('18.5');
  await tab('Поле');
  await expect(
    page
      .locator('#robotics-panel-field canvas[data-studio-assembly="user"][data-studio-cad=ready]')
      .first(),
  ).toBeVisible({ timeout: 20000 });
  failures.assertEmpty();
});

test('Studio custom assembly keeps its field model, fittings and program across account reload', async ({
  page,
}) => {
  test.setTimeout(150000);
  const { projectId, failures } = await createStudioAccountProject(page, 'Автор сборки N20');
  const tab = (name: string) => page.getByRole('tab', { name, exact: true }).click();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const model = page.getByRole('combobox', { name: 'Модель робота', exact: true });
  const canvas = page
    .locator('#robotics-panel-field canvas[data-studio-assembly="round"][data-studio-cad=ready]')
    .first();
  const original = (await readProject(page, projectId)).draft.document;
  await tab('Робот');
  await model.selectOption('round');
  await button('Создать своего робота').click();
  await page.getByRole('textbox', { name: 'Название робота' }).fill('Лунный вездеход');
  await button('Копия сборки').click();
  await button('Создать').click();
  await expect(model).toHaveValue('custom-1');
  await page.locator('.studio-fittings summary').click();
  await button('Разместить крепёж на модели').click();
  const guides = page.getByRole('group', { name: 'Монтаж крепежа' });
  await expect(guides.locator('[data-mount-index]')).toHaveCount(47);
  await guides.getByRole('combobox').selectOption('20');
  await guides.getByRole('button', { name: 'Установить' }).click();
  await button('Разместить крепёж на модели').click();
  await expect(guides.locator('[data-mount-index="28"]')).toBeDisabled();
  await guides.getByRole('button', { name: 'Отмена' }).click();
  await button('Удалить крепёж').click();
  await button('Добавить крепёж').click();
  await page.getByRole('spinbutton', { name: 'X, мм' }).fill('18.5');
  await button('Применить').click();
  await tab('Код');
  await page.getByRole('combobox', { name: 'Режим программирования' }).selectOption('python');
  const source = 'motors.wheels(40,40)\nwait(0.7)\nmotors.stop()';
  await page.getByRole('textbox', { name: 'Простой код робота' }).fill(source);
  const stored = (await saved(page, projectId)).draft.document;
  expect(stored.circuit).toEqual(original.circuit);
  expect(stored.studioAssembly).toMatchObject({
    selected: 'round',
    garage: {
      active: 'custom-1',
      entries: [{ name: 'Лунный вездеход', settings: { fittings: [{ id: 'm3-1', x: 18.5 }] } }],
    },
  });
  expect(stored.studioDrive).toMatchObject({ active: true, source, mode: 'python' });
  expect(stored.world.robot.wheelRadiusMeters).toBe(0.021);
  await page.reload();
  await tab('Поле');
  await expect(canvas).toBeVisible({ timeout: 20000 });
  const state = page.getByTestId('robotics-field-spatial').first();
  const origin = stored.world.initialPose;
  const displacement = async () => {
    const [x, y] = await state.evaluate(
      (el) => [Number(el.dataset.xMeters), Number(el.dataset.yMeters)] as const,
    );
    const dx = x - origin.xMeters,
      dy = y - origin.yMeters;
    return {
      forward: dx * Math.cos(origin.headingRadians) + dy * Math.sin(origin.headingRadians),
      sideways: dy * Math.cos(origin.headingRadians) - dx * Math.sin(origin.headingRadians),
    };
  };
  await button('Запустить').click();
  // The first physics tick after a cold WebGL reload can outlast the default
  // five-second poll on CI. The stopped position and yaw tolerances below are unchanged.
  await expect
    .poll(async () => (await displacement()).forward, { timeout: 15000 })
    .toBeGreaterThan(0.01);
  await expect(button('Запустить')).toBeEnabled({ timeout: 10000 });
  // 40% on wood, including tyre losses from the separate normal forces.
  // The left/right difference follows the signed 0.271 mm mass offset with the M3×8 screw.
  // ROB-12125 at 5.8 V after the bridge. The four headings are checked
  // independently in studio-ramp-contact.spec.ts with the same fastener,
  // mass, contact geometry and kit profile.
  const stopped = await displacement();
  expect(stopped.forward).toBeCloseTo(0.066439, 4);
  expect(stopped.sideways).toBeCloseTo(0.00001145, 5);
  await button('Сбросить').click();
  await expect.poll(displacement).toEqual({ forward: 0, sideways: 0 });
  await fieldPrimaryButton(page, 'Сверху').click();
  await button('Показать поле целиком').click();
  const top = page.getByTestId('robotics-field');
  const hit = top.locator('[data-object-kind="robot"]');
  await expect(top).toHaveAttribute('data-render-layer', 'interaction');
  const bounds = await hit.boundingBox();
  if (!bounds) throw Error('Нет области для переноса робота.');
  const center = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
  await page.mouse.move(center.x, center.y);
  await page.mouse.down();
  try {
    await page.mouse.move(center.x + 32, center.y - 32, { steps: 4 });
    await expect
      .poll(async () => Number(await hit.getAttribute('data-x-meters')))
      .toBeGreaterThan(origin.xMeters);
    await expect(top).toHaveAttribute('data-render-layer', 'interaction');
    await expect(canvas).toBeVisible();
    await expect(top.locator('[data-studio-plan]')).toHaveCount(0);
    await page.mouse.move(center.x, center.y);
  } finally {
    await page.mouse.up();
  }
  await expect.poll(displacement).toEqual({ forward: 0, sideways: 0 });
  await tab('Робот');
  await expect(model).toHaveValue('custom-1');
  await expect(model.locator('option:checked')).toContainText('Лунный вездеход');
  await expect(page.getByRole('checkbox', { name: 'Питание', exact: true })).toHaveCount(0);
  await expect(button('Запустить')).toBeEnabled();
  await model.selectOption('round');
  await expect(button('Запустить')).toBeEnabled();
  failures.assertEmpty();
});

test('Studio workspace visual matches the field and code layout on desktop and remains usable on a phone', async ({
  page,
  browser,
}) => {
  test.setTimeout(150_000);
  const directory = 'e2e/artifacts/robotics-studio-workspace';
  mkdirSync(directory, { recursive: true });
  const viewport = { width: 1440, height: 900 };
  let referenceCard: { x: number; y: number; width: number; height: number } | null = null;
  type Box = NonNullable<Awaited<ReturnType<Locator['boundingBox']>>>;
  const expected: Record<string, Box> = {};
  const capture = async (locator: Locator) => {
    await expect(locator).toBeVisible();
    const box = await locator.boundingBox();
    if (!box) throw new Error('Видимый элемент Studio не получил размеров.');
    return box;
  };
  const referenceFile = process.env['ASA_STUDIO_REFERENCE_FILE'];
  if (referenceFile) {
    const referenceContext = await browser.newContext({ viewport });
    try {
      const reference = await referenceContext.newPage();
      await reference.goto(pathToFileURL(referenceFile).href);
      for (const section of ['field', 'program'] as const) {
        const tab = reference.locator(`.nav-tab[data-tab="${section}"]`);
        await tab.click();
        await expect(tab).toHaveAttribute('aria-selected', 'true');
        if (section === 'field') {
          await expect(reference.locator('#main-host canvas').first()).toBeVisible({
            timeout: 20_000,
          });
          const card = reference.locator('.fu-card-grid .fu-card').first();
          await expect(card).toBeVisible();
          referenceCard = await card.boundingBox();
          expect(referenceCard).not.toBeNull();
        } else {
          await expect(reference.locator('select[data-representation]')).toHaveValue(
            'simple:blocks',
          );
          await expect(
            reference.locator('#main-host .blocklyBlockCanvas > g[data-id]').first(),
          ).toBeVisible({ timeout: 20_000 });
        }
        await reference.evaluate(async () => {
          await document.fonts.ready;
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          );
        });
        if (section === 'program') {
          expected.navigation = await capture(reference.locator('.topnav'));
          expected.play = await capture(reference.locator('.run-control'));
          expected.language = await capture(reference.locator('select[data-representation]'));
          expected.categories = await capture(reference.locator('.ps-categories'));
          const hats = reference.locator('#main-host .blocklyBlockCanvas > g[data-id]:visible');
          await expect(hats).toHaveCount(2);
          const positions = [await capture(hats.nth(0)), await capture(hats.nth(1))].sort(
            (a, b) => a.x - b.x,
          );
          expected.start = positions[0]!;
          expected.loop = positions[1]!;
        }
        await reference.screenshot({ path: `${directory}/studio-${section}.png` });
      }
    } finally {
      await referenceContext.close();
    }
  }
  const { failures } = await createStudioAccountProject(page, 'Автор визуальной проверки');
  const shell = page.getByTestId('robotics-lab');
  const field = shell.locator('#robotics-panel-field .robotics-field-stage');
  const robot = shell.locator('#robotics-panel-robot');
  const form = shell.getByRole('combobox', { name: 'Режим программирования', exact: true });
  const requireBox = async (locator: Locator) => {
    await expect(locator).toBeVisible();
    const box = await locator.boundingBox();
    if (!box || box.width < 1 || box.height < 1)
      throw new Error('Панель не получила видимую область.');
    return box;
  };
  const geometry: Record<string, { x: number; y: number; width: number; height: number }> = {};
  async function expectReadableMode() {
    const selected = await form.evaluate((select: HTMLSelectElement) => {
      const style = getComputedStyle(select);
      const ctx = document.createElement('canvas').getContext('2d')!;
      ctx.font = style.font;
      const label = select.selectedOptions[0]!.textContent!;
      return {
        height:
          select.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom),
        line: parseFloat(style.fontSize),
        width: select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
        label: ctx.measureText(label).width,
      };
    });
    expect(selected.height).toBeGreaterThanOrEqual(selected.line - 1);
    expect(selected.width).toBeGreaterThanOrEqual(selected.label);
  }
  await shell.getByRole('tab', { name: 'Поле', exact: true }).click();
  const navigation = await requireBox(
    shell.getByRole('tablist', { name: 'Разделы робототехники' }),
  );
  const toolbar = await requireBox(shell.locator('.studio-context-toolbar'));
  const brand = await requireBox(shell.locator('.robotics-header-brand-zone'));
  const simulation = await requireBox(
    shell.getByRole('region', { name: 'Управление моделированием' }),
  );
  expect(navigation.width).toBeGreaterThanOrEqual(580);
  expect(brand.x + brand.width).toBeLessThanOrEqual(navigation.x + 1);
  expect(navigation.x + navigation.width).toBeLessThanOrEqual(simulation.x + 1);
  expect(toolbar.y).toBeGreaterThanOrEqual(navigation.y + navigation.height - 5);
  geometry.field = await requireBox(field);
  geometry.observedRobot = await requireBox(robot);
  geometry.catalog = await requireBox(shell.locator('.robotics-scene-inspector'));
  const firstCard = shell.locator('.robotics-field-palette-card').first();
  const actualCard = await requireBox(firstCard);
  geometry.firstCard = actualCard;
  await expect
    .poll(() =>
      firstCard
        .locator('.studio-field-atlas img')
        .evaluate((node: HTMLImageElement) => node.complete && node.naturalWidth > 0),
    )
    .toBe(true);
  if (referenceCard) {
    geometry.referenceCard = referenceCard;
    for (const axis of ['x', 'y', 'width', 'height'] as const) {
      expect(
        Math.abs(actualCard[axis] - referenceCard[axis]),
        'Карточка предмета, ' + axis,
      ).toBeLessThanOrEqual(2);
    }
  }
  expect(geometry.observedRobot.x + geometry.observedRobot.width).toBeLessThanOrEqual(
    geometry.field.x + 3,
  );
  expect(geometry.catalog.x).toBeGreaterThanOrEqual(geometry.field.x + geometry.field.width - 3);
  await expect(robot.locator('canvas[data-studio-cad="ready"]')).toBeVisible();
  await expect(field.locator('canvas[data-studio-cad="ready"]')).toBeVisible();
  type Axle = {
    wheel: [number, number, number];
    motor: [number, number, number];
    encoder: [number, number, number];
  };
  async function cadDriveOffsets(canvas: Locator, track: number) {
    await expect
      .poll(async () => {
        const geometry = JSON.parse((await canvas.getAttribute('data-robot-geometry')) ?? '{}') as {
          wheelTrackMeters?: number;
        };
        return geometry.wheelTrackMeters ?? 0;
      })
      .toBeCloseTo(track, 10);
    const joints = JSON.parse((await canvas.getAttribute('data-studio-axles'))!) as Axle[];
    expect(joints).toHaveLength(2);
    return joints.map(({ wheel, encoder, motor }, i) => {
      expect(wheel[0]).toBeCloseTo(0, 10);
      expect(wheel[1]).toBeCloseTo((i === 0 ? track : -track) / 2, 10);
      expect(wheel[2]).toBeGreaterThan(0);
      expect(encoder).toEqual(wheel);
      expect(motor[0]).toBeCloseTo(wheel[0], 10);
      expect(motor[2]).toBeCloseTo(wheel[2], 10);
      const inset = Math.abs(wheel[1]) - Math.abs(motor[1]);
      expect(inset).toBeGreaterThan(0);
      return inset;
    });
  }
  const robotCanvas = robot.locator('canvas[data-studio-cad="ready"]');
  const defaultOffsets = await cadDriveOffsets(robotCanvas, 0.1252);
  expect(await cadDriveOffsets(field.locator('canvas[data-studio-cad="ready"]'), 0.1252)).toEqual(
    defaultOffsets,
  );

  await page.screenshot({ path: `${directory}/lab-field.png` });

  await shell.getByRole('tab', { name: 'Код', exact: true }).click();
  await expect(form).toHaveValue('blocks');
  await expectReadableMode();
  const blocks = shell.getByRole('region', { name: 'Блоки робота', exact: true });
  await expect(
    blocks.locator('.blocklyBlockCanvas [data-id="studio-start"]').first(),
  ).toBeVisible();
  await expect(field.getByTestId('robotics-field-spatial')).toHaveAttribute(
    'data-field-view',
    'top',
  );
  geometry.previewField = await requireBox(field);
  geometry.previewRobot = await requireBox(robot);
  geometry.program = await requireBox(blocks);
  expect(geometry.previewRobot.y).toBeGreaterThanOrEqual(
    geometry.previewField.y + geometry.previewField.height - 3,
  );
  expect(geometry.program.x).toBeGreaterThanOrEqual(
    geometry.previewField.x + geometry.previewField.width - 3,
  );
  expect(geometry.program.width).toBeGreaterThan(viewport.width * 0.5);
  await expect(robot.locator('canvas[data-studio-cad="ready"]')).toBeVisible();
  geometry.navigation = navigation;
  geometry.play = await requireBox(shell.getByRole('button', { name: 'Запустить', exact: true }));
  geometry.language = await requireBox(form);
  expect(geometry.language.x).toBeGreaterThan(toolbar.x + toolbar.width / 2);
  expect(geometry.language.x + geometry.language.width).toBeLessThanOrEqual(
    (await requireBox(shell.locator('.studio-inspector-toggle:visible'))).x,
  );
  geometry.categories = await requireBox(blocks.getByRole('group', { name: 'Категории блоков' }));
  geometry.start = await requireBox(blocks.locator('[data-id="studio-start"]'));
  geometry.loop = await requireBox(blocks.locator('[data-id="studio-forever"]'));
  await expect(blocks.locator('.studio-block-categories > button')).toHaveText([
    'Движение',
    'Датчики',
    'Управление',
    'Операторы',
    'Переменные',
    'Комментарии',
  ]);
  await page.screenshot({ path: `${directory}/lab-program.png` });
  // ASA branding and playback share the top row. The fixed block palette
  // occupies the right edge and leaves both initial stacks visible.
  const palette = await requireBox(
    blocks.locator('.blocklyFlyout:not(.blocklyTrashcanFlyout)').first(),
  );
  expect(
    Math.abs(palette.x + palette.width - geometry.program.x - geometry.program.width),
  ).toBeLessThanOrEqual(3);
  expect(palette.width).toBeGreaterThanOrEqual(200);
  expect(geometry.start.x).toBeGreaterThanOrEqual(geometry.program.x);
  expect(geometry.start.x + geometry.start.width).toBeLessThan(geometry.loop.x);
  expect(geometry.loop.x + geometry.loop.width).toBeLessThan(palette.x);
  expect(geometry.play.x).toBeGreaterThanOrEqual(navigation.x + navigation.width - 1);
  expect(geometry.play.y + geometry.play.height).toBeLessThanOrEqual(toolbar.y + 2);
  for (const [key, box] of Object.entries(expected)) {
    geometry['reference-' + key] = box;
    for (const axis of ['x', 'y', 'width', 'height'] as const) {
      // Keep v29 sizing. Position depends on the new header and palette.
      if (
        ((key === 'navigation' || key === 'language') && axis === 'x') ||
        (key === 'play' && (axis === 'x' || axis === 'y'))
      )
        continue;
      expect(Math.abs(geometry[key]![axis] - box[axis]), key + ' ' + axis).toBeLessThanOrEqual(2);
    }
  }

  // Keep the first drag attached to the exact grab point, before the first drop.
  const firstCommand = blocks.locator('[data-studio-command="robot_motors"]').first();
  const from = await requireBox(firstCommand);
  const x = from.x + 35,
    y = from.y + 15;
  await page.mouse.move(x, y);
  await page.mouse.down();
  try {
    await page.mouse.move(x - 15, y + 3, { steps: 3 });
    await page.mouse.move(850, y + 190, { steps: 12 });
    const dragged = await requireBox(
      page.locator('.blocklyDragging.robot_motors, .blocklyDragSurface .robot_motors').first(),
    );
    expect(Math.abs(dragged.x + 35 - 850)).toBeLessThan(5);
    expect(Math.abs(dragged.y + 15 - y - 190)).toBeLessThan(5);
    await page.mouse.move(x, y, { steps: 6 });
  } finally {
    await page.mouse.up();
  }
  const right = shell.locator('.studio-context-toolbar .studio-inspector-toggle');
  await right.click();
  await expect(right).toHaveAttribute('aria-expanded', 'false');
  await expect(firstCommand).toBeHidden();
  await right.click();
  await expect(firstCommand).toBeVisible();

  await shell.getByRole('tab', { name: 'Электроника', exact: true }).click();
  geometry.electronics = await requireBox(shell.locator('#robotics-panel-electronics'));
  expect(geometry.electronics.x).toBeGreaterThanOrEqual(
    (await requireBox(field)).x + (await requireBox(field)).width - 3,
  );
  await page.screenshot({ path: `${directory}/lab-electronics.png` });

  await page.setViewportSize({ width: 390, height: 844 });
  await shell.getByRole('tab', { name: 'Код', exact: true }).click();
  // Match the reference capture at 390 × 844. Python is a separate case.
  await form.selectOption('blocks');
  await expect(form).toHaveValue('blocks');
  const mobileTools = shell.locator('.studio-context-toolbar');
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(form).toBeInViewport({ ratio: 1 });
    await expect.poll(() => mobileTools.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  }
  await shell.getByRole('button', { name: 'Показать поле', exact: true }).click();
  geometry.phoneStart = await requireBox(
    blocks.locator('.blocklyBlockCanvas [data-id="studio-start"]').first(),
  );
  geometry.phoneField = await requireBox(field);
  expect(geometry.phoneStart.y + geometry.phoneStart.height).toBeLessThanOrEqual(
    geometry.phoneField.y + 2,
  );
  await noOverflow(page);
  await page.screenshot({ path: directory + '/lab-phone-observe.png' });
  await shell
    .locator('#robotics-panel-field')
    .getByRole('button', { name: 'Свернуть поле', exact: true })
    .click();
  await expect(field).toBeHidden();
  await form.selectOption('python');
  await expectReadableMode();
  await expect(shell.getByRole('textbox', { name: 'Простой код робота' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
  await page.screenshot({ path: `${directory}/lab-phone.png` });
  writeFileSync(
    `${directory}/layout.json`,
    JSON.stringify({ revision: process.env['ASA_BUILD_REVISION'], viewport, geometry }, null, 2),
  );
  await page.setViewportSize(viewport);
  await page.getByRole('button', { name: 'Arduino', exact: true }).click();
  await shell.getByRole('tab', { name: 'Робот', exact: true }).click();
  await openArduinoBindings(page);
  await numberField(page, 'Колея', 190);
  await expect
    .poll(async () =>
      Number(
        await robot
          .locator('.studio-assembly-stage > canvas')
          .getAttribute('data-wheel-track-meters'),
      ),
    )
    .toBeCloseTo(0.19, 8);
  await shell.getByRole('tab', { name: 'Поле', exact: true }).click();
  const widerOffsets = await cadDriveOffsets(robotCanvas, 0.19);
  widerOffsets.forEach((offset, i) => expect(offset).toBeCloseTo(defaultOffsets[i]!, 10));

  failures.assertEmpty();
});

test('Studio workspace visual keeps common navigation and simulation controls reachable', async ({
  page,
}) => {
  test.setTimeout(150_000);
  const directory = 'e2e/artifacts/robotics-studio-workspace';
  mkdirSync(directory, { recursive: true });
  const { projectId, failures } = await createStudioAccountProject(page, 'Автор проверки панели');
  const header = page.locator('.robotics-unified-header');
  const brand = header.locator('.workbench-brand');
  const tabs = header.getByRole('tablist', { name: 'Разделы робототехники' });
  const controls = header.getByRole('region', { name: 'Управление моделированием' });
  const time = controls.getByTestId('robotics-time');
  const run = controls.getByRole('button', { name: 'Запустить', exact: true });
  const save = header.getByRole('button', { name: 'Сохранить', exact: true });
  const layouts = [
    { name: 'desktop', width: 1440, height: 900 },
    { name: 'phone', width: 390, height: 844 },
  ] as const;
  const sections = [
    ['Поле', 'field'],
    ['Робот', 'robot'],
    ['Электроника', 'electronics'],
    ['Код', 'code'],
  ] as const;
  const bounds = async (control: Locator) => {
    await expect(control).toBeInViewport({ ratio: 1 });
    const box = await control.boundingBox();
    if (!box) throw new Error('Видимый элемент панели не получил размеров.');
    return box;
  };
  const centerY = (box: Awaited<ReturnType<typeof bounds>>) => box.y + box.height / 2;
  // Empty stacks finish immediately. Keep this program live while switching sections.
  await tabs.getByRole('tab', { name: 'Код', exact: true }).click();
  const workspace = page.getByRole('region', { name: 'Блоки робота', exact: true });
  const stack = workspace.getByRole('group', { name: 'Куда добавить команду' });
  await stack.locator('button[title^="Выберите"]').click();
  await stack.getByRole('button', { name: 'Повторять всегда', exact: true }).click();
  await workspace.getByRole('button', { name: 'Управление', exact: true }).click();
  await workspace.locator('[data-studio-command="asa_wait"]').press('Enter');
  for (const { name, width, height } of layouts) {
    await page.setViewportSize({ width, height });
    await tabs.getByRole('tab', { name: 'Поле', exact: true }).click();
    await saved(page, projectId);
    await run.click();
    await expect
      .poll(async () => Number(await time.getAttribute('data-microseconds')))
      .toBeGreaterThan(0);
    await controls.getByRole('button', { name: 'Пауза', exact: true }).click();
    const resume = controls.getByRole('button', { name: 'Продолжить', exact: true });
    await expect(resume).toBeEnabled();
    const pausedAt = (await time.getAttribute('data-microseconds'))!;
    for (const [label, section] of sections) {
      const tab = tabs.getByRole('tab', { name: label, exact: true });
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      expect((await bounds(tab)).width).toBeGreaterThanOrEqual(name === 'desktop' ? 140 : 34);
      await expect(page.getByTestId('robotics-time')).toHaveCount(1);
      await expect(time).toHaveAttribute('data-microseconds', pausedAt);
      await noOverflow(page);
      const [logo, actions, saveButton, nav] = await Promise.all([
        bounds(brand),
        bounds(controls),
        bounds(save),
        bounds(tabs),
        bounds(time),
        bounds(resume),
      ]);
      expect(Math.abs(centerY(logo) - centerY(saveButton))).toBeLessThan(5);
      if (name === 'desktop') {
        expect(logo.x + logo.width).toBeLessThanOrEqual(nav.x + 1);
        expect(nav.x + nav.width).toBeLessThanOrEqual(actions.x + 1);
        expect(Math.abs(centerY(logo) - centerY(nav))).toBeLessThan(5);
      } else {
        expect(nav.y).toBeGreaterThanOrEqual(logo.y + logo.height - 1);
      }
      expect(Math.abs(centerY(logo) - centerY(actions))).toBeLessThan(5);
      expect(actions.x + actions.width).toBeLessThanOrEqual(saveButton.x + 1);
      expect((await bounds(header.locator('.studio-context-toolbar'))).y).toBeGreaterThanOrEqual(
        nav.y + nav.height - 1,
      );
      await page.screenshot({
        path: `${directory}/shared-controls-${name}-${section}.png`,
        mask: [header.locator('.robotics-header-profile')],
      });
    }
    await resume.click();
    await expect
      .poll(async () => Number(await time.getAttribute('data-microseconds')))
      .toBeGreaterThan(Number(pausedAt));
    await controls.getByRole('button', { name: 'Сбросить', exact: true }).click();
    await expect(time).toHaveAttribute('data-microseconds', '0');
    await expect(run).toBeEnabled();
  }
  failures.assertEmpty();
});

test('Studio workspace visual captures the native robot catalogue and mobile field preview', async ({
  browser,
}) => {
  const referenceFile = process.env['ASA_STUDIO_REFERENCE_FILE'];
  test.skip(!referenceFile, 'The reference is supplied by the Studio comparison workflow.');
  const directory = 'e2e/artifacts/robotics-studio-workspace';
  mkdirSync(directory, { recursive: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const reference = await context.newPage();
    await reference.goto(pathToFileURL(referenceFile!).href);
    await reference.locator('.nav-tab[data-tab="robot"]').click();
    await expect(reference.locator('[data-cu-action="kit-round"]')).toBeVisible({
      timeout: 20_000,
    });
    await expect(reference.locator('#main-host canvas').first()).toBeVisible();
    await reference.screenshot({ path: directory + '/studio-robot.png' });
    await reference.setViewportSize({ width: 390, height: 844 });
    await reference.locator('.nav-tab[data-tab="program"]').click();
    await reference.locator('button[data-action="toggle-program-preview"]:visible').first().click();
    await expect(reference.locator('#workspace')).toHaveClass(/mobile-program-preview-open/);
    await expect(reference.locator('select[data-representation]')).toHaveValue('simple:blocks');
    await expect(
      reference.locator('#main-host .blocklyBlockCanvas > g[data-id]').first(),
    ).toBeVisible({ timeout: 20000 });
    await reference.screenshot({ path: directory + '/studio-phone-observe.png' });
    await reference.setViewportSize({ width: 1440, height: 900 });
    await reference.locator('.nav-tab[data-tab="robot"]').click();
    await reference.locator('[data-cu-action="kit-arm-articulated"]:visible').first().click();
    const confirm = reference.locator('[data-project-choice="discard"]');
    if (await confirm.isVisible()) await confirm.click();
    await expect(reference.locator('[data-arm-tool="suction"]:visible').first()).toBeVisible();
    await reference.locator('[data-arm-tool="suction"]:visible').first().click();
    await reference.screenshot({ path: directory + '/studio-robot-arm.png' });
  } finally {
    await context.close();
  }
});

// The starting pose in the empty Studio field points along +Y. The EV3
// colour sensor sits 59 mm to the right and 41.79 mm in front of its axle.
async function drawEv3Stripe(page: Page, original: RoboticsProject, travel: number) {
  await fieldPrimaryButton(page, 'Сверху').click();
  await page.getByRole('button', { name: 'Показать поле целиком', exact: true }).click();
  await fieldToolbar(page).getByRole('button', { name: 'Начертить линию', exact: true }).click();
  const field = page.getByTestId('robotics-field');
  const y = original.world.initialPose.yMeters + 0.04179 + travel;
  const line = await field.evaluate(
    (element, { x, y }) => {
      if (!(element instanceof SVGSVGElement)) throw new Error('Нет проекции поля');
      const matrix = element.getScreenCTM();
      if (!matrix) throw new Error('Нет преобразования координат поля');
      return [x - 0.07, x + 0.07].map((endpoint) => {
        const { x, y: screenY } = new DOMPoint(endpoint * 1000, y * 1000).matrixTransform(matrix);
        return { x, y: screenY };
      });
    },
    { x: original.world.initialPose.xMeters + 0.059, y: original.world.field.heightMeters - y },
  );
  // Inspect the middle of the projected stripe, excluding the two endpoint dots.
  // Read the displayed pixels so a hidden or empty 3D preview cannot pass.
  const span = line[1]!.x - line[0]!.x;
  const clip = {
    x: Math.round(line[0]!.x + span / 4),
    y: Math.round(line[0]!.y) - 4,
    width: Math.round(span / 2),
    height: 9,
  };
  const capture = async () => PNG.sync.read(await page.screenshot({ clip, scale: 'css' }));
  const before = await capture();
  await page.mouse.click(line[0]!.x, line[0]!.y);
  await page.mouse.move(line[1]!.x, line[1]!.y);
  await expect(field.locator('.robotics-draft-stroke')).toHaveCount(0);
  await expect(field.locator('[data-object-kind="line"]')).toHaveCount(0);
  await expect
    .poll(
      async () => {
        const preview = await capture();
        let covered = 0;
        for (let x = 0; x < preview.width; x++) {
          for (let y = 0; y < preview.height; y++) {
            const offset = (y * preview.width + x) * 4;
            if (before.data[offset]! - preview.data[offset]! > 50 && preview.data[offset]! < 120) {
              covered++;
              break;
            }
          }
        }
        return covered / preview.width;
      },
      { message: 'A dark 3D stroke must follow the cursor before placement' },
    )
    .toBeGreaterThan(0.5);
  await expect(field).toHaveAttribute('data-render-layer', 'interaction');
  await expect(
    page.locator('#robotics-panel-field canvas[data-studio-cad=ready]').first(),
  ).toBeVisible();
  await page.mouse.click(line[1]!.x, line[1]!.y);
  await page.mouse.click(line[1]!.x, line[1]!.y, { button: 'right' });
  await expect(field.locator('[data-object-kind="line"]')).toHaveCount(1);
}

for (const mode of ['python', 'blocks', 'cpp'] as const) {
  const title = mode === 'cpp' ? 'C++' : mode === 'python' ? 'Python' : 'blocks';
  test(
    'Studio simple EV3 ' + title + ' stops at the actual S3 stripe after account reload',
    async ({ page }) => {
      test.setTimeout(120000);
      await page.setViewportSize({ width: 1440, height: 900 });
      const { projectId, failures } = await createStudioAccountProject(page, 'Автор задания S3');
      const original = (await readProject(page, projectId)).draft.document;
      const tab = (name: string) => page.getByRole('tab', { name, exact: true }).click();
      const button = (name: string) => page.getByRole('button', { name, exact: true });
      await tab('Поле');
      await drawEv3Stripe(page, original, 0.12);
      await tab('Робот');
      await page.getByRole('combobox', { name: 'Модель робота', exact: true }).selectOption('ev3');
      await tab('Код');
      const language = page.getByRole('combobox', { name: 'Режим программирования', exact: true });
      await language.selectOption(mode === 'cpp' ? 'blocks' : mode);
      if (mode === 'blocks') {
        const palette = page.getByRole('region', { name: 'Блоки робота', exact: true });
        await palette.getByRole('button', { name: 'Датчики', exact: true }).click();
        await expect(palette.locator('[data-studio-command="lesson_mark"]')).toBeVisible();
        await expect(palette.locator('[data-studio-command="asa_serial_print"]')).toHaveCount(0);
        await palette.getByRole('button', { name: 'Датчики', exact: true }).click();
      }
      if ((await button('Справочник команд').getAttribute('aria-expanded')) !== 'true')
        await button('Справочник команд').click();
      await button('Остановиться на разметке по S3').click();
      if (mode !== 'python') {
        await button('Блоки + код').click();
        await page
          .getByRole('combobox', { name: 'Язык кода рядом с блоками' })
          .selectOption('python');
        const python = page.getByRole('textbox', { name: 'Python из блоков', exact: true });
        await expect(python).toHaveValue(/SPEED = \(10 \+ 5\)/);
        await expect(python).toHaveValue(/if mark[(][)]:/);
        await page.getByRole('combobox', { name: 'Язык кода рядом с блоками' }).selectOption('cpp');
        await expect(page.getByRole('textbox', { name: 'C++ из блоков', exact: true })).toHaveValue(
          /mark[(][)]/,
        );
        await button('Только блоки').click();
        if (mode === 'cpp') await language.selectOption(mode);
      }
      const savedProject = (await saved(page, projectId)).draft.document;
      expect(savedProject.studioDrive?.mode).toBe(mode);
      if (mode === 'python') expect(savedProject.studioDrive?.source).toContain('if mark():');
      else if (mode === 'cpp') expect(savedProject.studioDrive?.cppSource).toContain('mark()');
      else {
        for (const type of [
          'lesson_if_else',
          'lesson_mark',
          'studio_math',
          'lesson_var_get',
          'lesson_var_set',
        ]) {
          expect(JSON.stringify(savedProject.studioDrive?.workspace)).toContain(type);
        }
        const canvas = page.locator(
          '.robotics-studio-blocks svg.blocklySvg > .blocklyWorkspace > .blocklyBlockCanvas',
        );
        await expect
          .poll(async () => {
            const first = await canvas.locator('[data-id="studio-start"]').boundingBox();
            const loop = await canvas.locator('[data-id="studio-forever"]').boundingBox();
            return Boolean(
              first &&
              loop &&
              (loop.x >= first.x + first.width + 8 || loop.y >= first.y + first.height + 8),
            );
          })
          .toBe(true);
        await page.screenshot({
          path: 'e2e/artifacts/robotics-studio-workspace/lab-s3-program.png',
        });
      }
      expect(savedProject.studioAssembly?.selected).toBe('ev3');
      const stripe = savedProject.world.field.floorMarks[0];
      if (stripe?.kind !== 'line') throw Error('В сохранённом поле отсутствует линия S3.');
      await page.reload();
      await tab('Поле');
      await fieldPrimaryButton(page, 'Перспектива').click();
      const field = page
        .locator('#robotics-panel-field')
        .getByTestId('robotics-field-spatial')
        .first();
      await expect(
        field.locator('canvas[data-studio-assembly="ev3"][data-studio-cad=ready]'),
      ).toBeVisible({ timeout: 20000 });
      const sample = () =>
        field.evaluate((el) => ({
          time: Number(el.dataset.microseconds),
          x: Number(el.dataset.xMeters),
          y: Number(el.dataset.yMeters),
        }));
      const s3 = page.locator(
        '#robotics-panel-robot .studio-robot-readout output[aria-label="Датчик S3"]',
      );
      await expect(s3).toHaveAttribute('data-surface', 'floor');
      const origin = await sample();
      await button('Запустить').click();
      await expect
        .poll(async () => (await sample()).time, { timeout: 40000 })
        .toBeGreaterThan(2400000);
      const stopped = await sample();
      expect(stopped.y - origin.y).toBeGreaterThan(0.08);
      expect(stopped.x).toBeCloseTo(origin.x, 5);
      expect(Math.abs(stopped.y + 0.04179 - stripe.start.yMeters)).toBeLessThanOrEqual(
        stripe.widthMeters / 2,
      );
      await expect
        .poll(async () => (await sample()).time, { timeout: 10000 })
        .toBeGreaterThan(stopped.time + 400000);
      expect((await sample()).y).toBeCloseTo(stopped.y, 5);
      await expect(s3).toHaveAttribute('data-surface', 'mark');
      await button('Остановить').click();
      await page.screenshot({
        path:
          EVIDENCE + (mode === 'python' ? '/ev3-s3-stripe.png' : '/ev3-s3-stripe-' + mode + '.png'),
      });
      await button('Сбросить').click();
      await expect.poll(sample).toEqual(origin);
      await expect(s3).toHaveAttribute('data-surface', 'floor');
      expect((await readProject(page, projectId)).draft.document).toEqual(savedProject);
      failures.assertEmpty();
    },
  );
}

test('Studio workspace visual inspects real robot assemblies and articulates a stationary arm', async ({
  page,
}) => {
  test.setTimeout(150_000);
  const directory = 'e2e/artifacts/robotics-studio-workspace';
  mkdirSync(directory, { recursive: true });
  const modelRequests: string[] = [];
  page.on('request', (request) => {
    const file = new URL(request.url()).pathname.split('/').pop()!;
    if (/^studio-.*\.glb$/.test(file)) modelRequests.push(file);
  });
  const { projectId, failures } = await createStudioAccountProject(page, 'Автор сборки робота');
  const original = (await readProject(page, projectId)).draft.document;
  await page.getByRole('tab', { name: 'Поле', exact: true }).click();
  await expect(
    page.locator('#robotics-panel-field canvas[data-studio-cad=ready]').first(),
  ).toBeVisible({ timeout: 20000 });
  await expect
    .poll(() => modelRequests.some((file) => file.startsWith('studio-tt-lod-')))
    .toBe(true);
  const coldStart = [...modelRequests];
  expect(coldStart.filter((file) => !/^studio-tt-(?:distant|lod)-/.test(file))).toEqual([]);
  await drawEv3Stripe(page, original, (0.028 * Math.PI) / 4);
  await saved(page, projectId);

  await page.getByRole('tab', { name: 'Робот', exact: true }).click();
  const inspector = page.getByRole('region', { name: 'Готовые конструкции роботов' });
  const toolbar = page
    .locator('.robotics-unified-header')
    .getByRole('group', { name: 'Инструменты раздела', exact: true });
  const model = toolbar.getByRole('combobox', { name: 'Модель робота', exact: true });
  const assemblies = page.locator('.robotics-unified-header').getByRole('button', {
    name: 'Показать или скрыть компоненты',
    exact: true,
  });
  const canvas = inspector.locator('canvas[data-assembly-ready="true"]');
  const ev3 = inspector.getByRole('region', { name: 'Ручная проверка колёс EV3' });
  const sensor = ev3.getByLabel('Цвет под датчиком S3', { exact: true });
  expect(modelRequests.filter((file) => /^studio-(ev3|round)-/.test(file))).toEqual([]);
  await model.selectOption('ev3');
  await expect(canvas).toHaveAttribute('data-assembly-preset', 'ev3', { timeout: 20_000 });
  const baseline = (await saved(page, projectId)).draft;
  await expect(ev3.getByRole('img', { name: 'Ход EV3 по разметке поля проекта' })).toHaveCount(0);
  const lift = ev3.getByRole('slider', { name: 'Угол захвата EV3' });
  await expect(lift).toHaveValue('105');
  await lift.press('End');
  await expect(canvas).toHaveAttribute('data-ev3-lift-degrees', '105');
  await lift.press('Home');
  await expect(canvas).toHaveAttribute('data-ev3-lift-degrees', '0');
  await expect(sensor).toHaveAttribute('data-surface', 'floor');
  const forward = ev3.getByRole('button', { name: 'Вперёд', exact: true });
  await forward.focus();
  await forward.press('Enter');
  await expect(forward).toBeFocused();
  await expect(canvas).toHaveAttribute('data-ev3-wheel-b-degrees', '45');
  await expect(canvas).toHaveAttribute('data-ev3-wheel-c-degrees', '45');
  await expect(sensor).toHaveAttribute('data-surface', 'mark');
  await page.screenshot({ path: directory + '/lab-robot-ev3.png' });
  await ev3.getByRole('button', { name: 'Назад', exact: true }).click();
  await expect(canvas).toHaveAttribute('data-ev3-wheel-b-degrees', '0');
  await expect(sensor).toHaveAttribute('data-surface', 'floor');
  await ev3.getByRole('button', { name: 'Повернуть влево' }).click();
  await expect(canvas).toHaveAttribute('data-ev3-wheel-b-degrees', '-45');
  await expect(canvas).toHaveAttribute('data-ev3-wheel-c-degrees', '45');
  await ev3.getByRole('button', { name: 'Повернуть вправо' }).click();
  await expect(canvas).toHaveAttribute('data-ev3-wheel-b-degrees', '0');
  await expect(canvas).toHaveAttribute('data-ev3-wheel-c-degrees', '0');
  await expect(sensor).toHaveAttribute('data-surface', 'floor');
  await ev3.getByRole('button', { name: 'Повернуть вправо' }).click();
  await expect(canvas).toHaveAttribute('data-ev3-wheel-b-degrees', '45');
  await expect(canvas).toHaveAttribute('data-ev3-wheel-c-degrees', '-45');
  await ev3.getByRole('button', { name: 'Повернуть влево' }).click();
  const forwardBox = await forward.boundingBox();
  if (!forwardBox) throw new Error('Кнопка ручного хода недоступна.');
  await page.mouse.move(forwardBox.x + forwardBox.width / 2, forwardBox.y + forwardBox.height / 2);
  await page.mouse.down();
  try {
    await expect
      .poll(async () => Number(await canvas.getAttribute('data-ev3-wheel-b-degrees')))
      .toBeGreaterThan(45);
  } finally {
    await page.mouse.up();
  }
  const stoppedWheel = await canvas.getAttribute('data-ev3-wheel-b-degrees');
  await page.waitForTimeout(220);
  expect(await canvas.getAttribute('data-ev3-wheel-b-degrees')).toBe(stoppedWheel);
  await ev3.getByRole('button', { name: 'Сбросить ход', exact: true }).click();
  await expect(canvas).toHaveAttribute('data-ev3-wheel-b-degrees', '0');
  await expect(sensor).toHaveAttribute('data-surface', 'floor');
  const desktopViewport = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  await assemblies.scrollIntoViewIfNeeded();
  await expect(assemblies).toBeInViewport({ ratio: 1 });
  await assemblies.click();
  await expect(ev3).toBeHidden();
  await assemblies.click();
  await expect(ev3).toBeVisible();
  const catalog = inspector.getByRole('complementary', { name: 'Каталог конструкций' });
  const sources = catalog.locator('summary').filter({ hasText: /^Источники моделей$/ });
  const sourceDetails = sources.locator('..');
  await sources.scrollIntoViewIfNeeded();
  await expect(sources).toBeInViewport({ ratio: 1 });
  await sources.click();
  await expect(sourceDetails).toHaveAttribute('open', '');
  const ev3Source = sourceDetails.getByRole('link', { name: 'Сборка EV3', exact: true });
  await ev3Source.scrollIntoViewIfNeeded();
  await expect(ev3Source).toBeInViewport({ ratio: 1 });
  await sources.click();
  await ev3.getByRole('button', { name: 'Вперёд', exact: true }).click();
  await expect(sensor).toHaveAttribute('data-surface', 'mark');
  await noOverflow(page);
  await page.screenshot({ path: directory + '/lab-robot-ev3-phone.png' });
  const afterPreview = (await readProject(page, projectId)).draft;
  expect(afterPreview.revision).toBe(baseline.revision);
  expect(afterPreview.document.world.initialPose).toEqual(baseline.document.world.initialPose);
  expect(afterPreview.document).toEqual(baseline.document);
  await page.reload();
  await page.getByRole('tab', { name: 'Робот', exact: true }).click();
  await expect(model).toHaveValue('ev3');
  await expect(canvas).toHaveAttribute('data-ev3-wheel-b-degrees', '0');
  await expect(canvas).toHaveAttribute('data-ev3-wheel-c-degrees', '0');
  await expect(canvas).toHaveAttribute('data-assembly-preset', 'ev3');
  await expect(lift).toHaveValue('105');
  await expect(sensor).toHaveAttribute('data-surface', 'floor');
  await page.setViewportSize(desktopViewport);

  // A fresh document may download EV3 again. In the same document the
  // inspector and the field must share one decoded asset, even with HTTP cache off.
  const beforeField = modelRequests.length;
  await page.getByRole('tab', { name: 'Поле', exact: true }).click();
  await fieldPrimaryButton(page, 'Перспектива').click();
  await expect(
    page
      .locator('#robotics-panel-field canvas[data-studio-assembly="ev3"][data-studio-cad=ready]')
      .first(),
  ).toBeVisible({ timeout: 20000 });
  await page.getByRole('tab', { name: 'Робот', exact: true }).click();
  await expect(canvas).toHaveAttribute('data-assembly-preset', 'ev3', { timeout: 20000 });
  const requestsOnReturn = modelRequests.slice(beforeField);
  const transfers = await page.evaluate(() =>
    performance
      .getEntriesByType('resource')
      .filter((entry) => entry.name.endsWith('.glb'))
      .map((entry) => {
        const r = entry as PerformanceResourceTiming;
        return {
          file: new URL(r.name).pathname.split('/').pop(),
          bytes: r.encodedBodySize,
          transfer: r.transferSize,
          ms: Math.round(r.duration),
        };
      }),
  );
  writeFileSync(
    directory + '/robot-model-transfers.json',
    JSON.stringify({ coldStart, modelRequests, requestsOnReturn, transfers }, null, 2),
  );
  expect(
    modelRequests.slice(0, beforeField).filter((file) => /^studio-ev3-/.test(file)),
  ).toHaveLength(2);
  expect(requestsOnReturn.filter((file) => /^studio-ev3-/.test(file))).toEqual([]);

  for (const preset of ['user', 'round', 'arm-parallel', 'arm-articulated']) {
    await model.selectOption(preset);
    await expect(canvas).toHaveAttribute('data-assembly-preset', preset, { timeout: 20_000 });
    await expect(ev3).toBeHidden();
    if (preset === 'user') await page.screenshot({ path: directory + '/lab-robot.png' });
    if (preset === 'round') await page.screenshot({ path: directory + '/lab-robot-round.png' });
  }
  const joint = inspector.getByRole('slider', { name: 'Основание', exact: true });
  const toolPosition = await canvas.getAttribute('data-tool-position');
  expect(toolPosition).toBeTruthy();
  await joint.focus();
  await joint.press('ArrowRight');
  await expect(canvas).not.toHaveAttribute('data-tool-position', toolPosition!);
  const moved = await canvas.getAttribute('data-tool-position');
  await page.getByRole('button', { name: 'Отменить последнее изменение' }).click();
  await expect(canvas).toHaveAttribute('data-tool-position', toolPosition!);
  await page.getByRole('button', { name: 'Повторить последнее изменение' }).click();
  await expect(canvas).toHaveAttribute('data-tool-position', moved!);
  const composition = catalog.getByRole('region', { name: 'Состав сборки' });
  const partsTab = catalog.getByRole('button', { name: 'Сборка', exact: true });
  const catalogTab = catalog.getByRole('button', { name: 'Каталог', exact: true });
  const readyRobots = catalog.getByRole('region', { name: 'Готовые роботы' });
  await expect(readyRobots).toBeVisible();
  await partsTab.click();
  await expect(composition.getByText('Захват', { exact: true })).toBeVisible();
  await inspector.getByRole('button', { name: 'Присоска', exact: true }).click();
  await expect(inspector.getByRole('button', { name: 'Присоска', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const armSensor = catalog.getByRole('checkbox', { name: 'Датчик расстояния', exact: true });
  await armSensor.check();
  await expect(canvas).toHaveAttribute('data-arm-tool', 'suction');
  await expect(composition.getByText('Присоска', { exact: true })).toBeVisible();
  await expect(composition.getByText('Датчик расстояния', { exact: true })).toBeVisible();
  await expect(composition.getByText('Захват', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: directory + '/lab-robot-arm.png' });
  const pose = await canvas.getAttribute('data-tool-position');
  const stored = (await saved(page, projectId)).draft.document;
  expect(stored.studioAssembly).toMatchObject({
    selected: 'arm-articulated',
    arms: { 'arm-articulated': { tool: 'suction', sensors: { distance: true } } },
  });
  await page.reload();
  await page.getByRole('tab', { name: 'Робот', exact: true }).click();
  await expect(model).toHaveValue('arm-articulated');
  await expect(canvas).toHaveAttribute('data-tool-position', pose!);
  await expect(canvas).toHaveAttribute('data-arm-tool', 'suction');
  await expect(armSensor).toBeChecked();
  await expect(inspector.getByRole('button', { name: 'Присоска', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await model.scrollIntoViewIfNeeded();
  // Chromium rounds the overflow container's scroll offset to CSS pixels.
  await expect(model).toBeInViewport({ ratio: 0.997 });
  await visibleControl(page, model);
  expect((await model.boundingBox())!.width).toBeLessThanOrEqual(200);
  await model.click({ trial: true });
  await expect(canvas).toBeVisible();
  await partsTab.click();
  await expect(composition.getByText('Датчик расстояния', { exact: true })).toBeVisible();
  const dockedHeight = (await canvas.boundingBox())!.height;
  await assemblies.click();
  await expect(composition).toBeHidden();
  await expect(assemblies).toBeInViewport({ ratio: 1 });
  await expect.poll(async () => (await canvas.boundingBox())!.height).toBeGreaterThan(dockedHeight);
  await expect(canvas).toHaveAttribute('data-tool-position', pose!);
  await assemblies.click();
  await expect(composition).toBeVisible();
  await expect(composition.getByText('Датчик расстояния', { exact: true })).toBeVisible();
  await catalogTab.click();
  await expect(readyRobots).toBeVisible();
  await noOverflow(page);
  await page.screenshot({ path: directory + '/lab-robot-phone.png' });
  expect((await readProject(page, projectId)).draft.document.circuit).toEqual(original.circuit);
  failures.assertEmpty();
});

test('Studio workspace visual applies a real program and opens the field below its mobile editor', async ({
  page,
}) => {
  test.setTimeout(150_000);
  const directory = 'e2e/artifacts/robotics-studio-workspace';
  mkdirSync(directory, { recursive: true });
  const { projectId, failures } = await createStudioAccountProject(page, 'Автор примеров робота');
  const code = page.getByRole('tab', { name: 'Код', exact: true });
  const mode = page.getByRole('combobox', { name: 'Режим программирования', exact: true });
  const source = page.getByRole('textbox', { name: 'Простой код робота', exact: true });
  const field = page.locator('#robotics-panel-field');
  await code.click();
  await mode.selectOption('python');
  const draft = 'motors.stop()\nwait(0.321)';
  await source.fill(draft);
  await saved(page, projectId);
  await mode.selectOption('blocks');
  await page.getByRole('button', { name: 'Примеры программ', exact: true }).click();
  await page.getByRole('button', { name: /Плавный разгон и остановка/ }).click();
  const details = page.getByRole('dialog').last();
  await expect(details.getByRole('button', { name: 'Открыть программу' })).toBeVisible();
  await page.screenshot({ path: directory + '/lab-code-example.png' });
  await details.getByRole('button', { name: 'Открыть программу' }).click();
  const program = (await saved(page, projectId)).draft.document.studioDrive!;
  expect(JSON.stringify(program.workspace)).toContain('robot_motors');
  expect(program.source).toBe(draft);
  // Large built-in examples must use the responsive anchors too. The repeat
  // stack may require a vertical scroll, but not a horizontal search on a phone.
  await page.setViewportSize({ width: 390, height: 844 });
  const board = page.getByRole('region', { name: 'Блоки робота', exact: true });
  await expect
    .poll(async () => {
      const first = await board.locator('[data-id="studio-start"]').boundingBox();
      const loop = await board.locator('[data-id="studio-forever"]').boundingBox();
      const view = await board.boundingBox();
      return Boolean(
        first &&
        loop &&
        view &&
        loop.y >= first.y + first.height &&
        loop.x >= view.x &&
        loop.x + loop.width <= view.x + view.width,
      );
    })
    .toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await code.click();
  await mode.selectOption('python');
  await expect(source).toHaveValue(draft);

  await mode.selectOption('cpp');
  const cpp = page.getByRole('textbox', { name: 'Простой код робота C++', exact: true });
  await expect(cpp).toHaveValue(/drive\(/);
  const cppDraft =
    'void setup() {\n  motors.wheels(30, 30);\n  wait(0.25);\n  motors.stop(Motor::All);\n}\nvoid loop() {}';
  await cpp.fill(cppDraft);
  await expect(page.getByRole('button', { name: 'Запустить', exact: true })).toBeEnabled();
  expect((await saved(page, projectId)).draft.document.studioDrive).toMatchObject({
    mode: 'cpp',
    cppSource: cppDraft,
    source: draft,
  });
  await page.reload();
  await code.click();
  await expect(mode).toHaveValue('cpp');
  await expect(cpp).toHaveValue(cppDraft);
  await page.screenshot({ path: directory + '/lab-code-cpp.png' });
  await mode.selectOption('python');
  await expect(source).toHaveValue(draft);

  for (const width of [390, 900]) {
    await page.setViewportSize({ width, height: 844 });
    await page.getByRole('button', { name: 'Показать поле', exact: true }).click();
    await expect(source).toBeVisible();
    await expect(field).toBeVisible();
    const editor = (await source.boundingBox())!;
    const preview = (await field.boundingBox())!;
    expect(preview.y).toBeGreaterThanOrEqual(editor.y + editor.height - 2);
    expect(preview.height).toBeGreaterThanOrEqual(135);
    await expect(source).toHaveValue(draft);
    await noOverflow(page);
    if (width === 390) await page.screenshot({ path: directory + '/lab-phone-python-observe.png' });
    await field.getByRole('button', { name: 'Свернуть поле', exact: true }).click();
    await expect(field).toBeHidden();
  }
  await page.setViewportSize({ width: 901, height: 844 });
  await expect(source).toBeVisible();
  await expect(field).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('tab', { name: 'Поле', exact: true }).click();
  const dock = page.locator('#robotics-field-catalog');
  await dock.getByRole('button', { name: 'Свернуть компоненты поля', exact: true }).click();
  await expect(dock.getByRole('tab', { name: 'Предметы', exact: true })).toBeHidden();
  await page.screenshot({ path: directory + '/lab-phone-field.png' });
  await dock.getByRole('button', { name: 'Развернуть компоненты поля', exact: true }).click();
  await expect(dock.getByRole('tab', { name: 'Предметы', exact: true })).toBeVisible();
  failures.assertEmpty();
});

test('Studio workspace visual places a table tennis ball in a new account field and restores its mass', async ({
  page,
}) => {
  const { projectId, failures } = await createStudioAccountProject(page, 'Автор настольного поля');
  const world = (await readProject(page, projectId)).draft.document.world;
  expect(world.field).toMatchObject({
    widthMeters: 1.2,
    heightMeters: 2.4,
    gridMeters: 0.3,
    obstacles: [],
  });
  expect(world.initialPose.xMeters).toBeCloseTo(0.6);
  expect(world.initialPose.headingRadians).toBeCloseTo(Math.PI / 2);
  await page.getByRole('tab', { name: 'Поле', exact: true }).click();
  await fieldPrimaryButton(page, 'Сверху').click();
  await page.getByRole('button', { name: 'Показать поле целиком', exact: true }).click();
  await showObjectCatalog(page);
  await page.locator('[data-robotics-palette-tool="ball-table-tennis"]').click();
  const field = page.getByTestId('robotics-field');
  const target = await field.evaluate((element) => {
    if (!(element instanceof SVGSVGElement)) throw new Error('Нет проекции поля');
    const matrix = element.getScreenCTM();
    if (!matrix) throw new Error('Нет преобразования координат поля');
    const point = new DOMPoint(600, 1200).matrixTransform(matrix);
    return { x: point.x, y: point.y };
  });
  await page.mouse.click(target.x, target.y);
  const placed = (await saved(page, projectId)).draft.document.world.field.balls;
  expect(placed).toHaveLength(1);
  expect(placed![0]).toMatchObject({
    radiusMeters: 0.02,
    massKg: 0.0027,
    appearance: { variantId: 'ball-table-tennis' },
  });
  const directory = 'e2e/artifacts/robotics-studio-workspace';
  mkdirSync(directory, { recursive: true });
  await page.screenshot({ path: directory + '/lab-field-objects.png' });
  await page.reload();
  expect((await readProject(page, projectId)).draft.document.world.field.balls).toEqual(placed);
  failures.assertEmpty();
});

test('Studio drags calibrated objects as 3D meshes in top and perspective views', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { projectId, failures } = await createStudioAccountProject(
    page,
    'Автор проверки объёмных предметов',
  );
  await page.getByRole('tab', { name: 'Поле', exact: true }).click();
  const palette = page.getByTestId('robotics-field-palette');
  const viewport = page.locator('#robotics-panel-field .robotics-field-viewport');
  const scene = viewport.locator('canvas[data-rendered=true]').first();
  const properties = page.getByRole('dialog', { name: 'Параметры выбранного объекта' });
  for (const [view, variant, kind, heading] of [
    ['Сверху', 'ball-table-tennis', 'ball', 'Настольный теннис'],
    ['Перспектива', 'block-wood', 'box', 'Деревянный брусок'],
  ] as const) {
    await fieldPrimaryButton(page, view).click();
    await expect(scene).toHaveAttribute('data-studio-cad', 'ready');
    await fieldToolbar(page)
      .getByRole('button', { name: 'Показать поле целиком', exact: true })
      .click();
    await showObjectCatalog(page);
    for (const label of ['Стена', 'Мяч', 'Банка', 'Брусок']) {
      await expect(palette.getByRole('button', { name: label, exact: true })).toHaveCount(0);
    }
    const card = palette.locator('[data-robotics-palette-tool="' + variant + '"]');
    await card.scrollIntoViewIfNeeded();
    const a = await card.boundingBox();
    const b = await viewport.boundingBox();
    if (!a || !b) throw new Error('Не удалось измерить карточку и сцену');
    const x = Math.round(b.x + b.width / 2);
    const y = Math.round(b.y + b.height / 2);
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(a.x - 12, a.y + a.height / 2, { steps: 5 });
    await page.mouse.move(x - 1, y - 1, { steps: 14 });
    await page.mouse.move(x, y);
    await expect
      .poll(async () => JSON.parse((await scene.getAttribute('data-placement-preview')) ?? 'null'))
      .toMatchObject({ kind, valid: true, meshCount: 1 });
    await expect(viewport.locator('[data-field-ghost]')).toHaveCount(0);
    await page.mouse.up();
    await expect(palette).toBeVisible();
    await expect(properties).toBeHidden();
    await expect(scene).toHaveAttribute('data-placement-preview', 'null');
    const field = (await saved(page, projectId)).draft.document.world.field;
    expect(kind === 'ball' ? field.balls : field.bodies).toContainEqual(
      expect.objectContaining({ appearance: expect.objectContaining({ variantId: variant }) }),
    );
    const controls = viewport.locator('.studio-object-card');
    const width = controls.getByRole('spinbutton', { name: 'Шир., см', exact: true });
    if (kind === 'box') {
      await width.fill('10');
      await width.press('Enter');
    }
    await controls.getByRole('button', { name: 'Свойства', exact: true }).click();
    await expect(properties).toBeVisible();
    await expect(properties).toContainText(heading);
    if (kind === 'box') {
      await expect(
        properties.getByRole('spinbutton', { name: 'Длина бруска', exact: true }),
      ).toHaveValue('0.1');
    }
    await properties.getByRole('button', { name: 'Закрыть параметры объекта' }).click();
    await expect(palette).toBeVisible();
    await expect(controls).toBeVisible();
    if (kind === 'box') {
      await controls
        .getByRole('button', { name: 'Повернуть вокруг X на 90°', exact: true })
        .click();
      await controls.getByLabel('Материал предмета').click();
      await page.getByRole('menuitemradio', { name: 'Вспененный полимер' }).click();
      const revised = (await saved(page, projectId)).draft.document.world.field;
      expect(revised.bodies).toContainEqual(
        expect.objectContaining({
          widthMeters: 0.1,
          // A real rotation preserves local dimensions and changes the body pose.
          depthMeters: 0.06,
          heightMeters: 0.12,
          tiltXRadians: Math.PI / 2,
          massKg: 0.0252,
          slidingFrictionCoefficient: 0.72,
          contactFrictionCoefficient: 0.72,
          appearance: expect.objectContaining({ variantId: variant, material: 'foam' }),
        }),
      );
    } else {
      await expect(width).toHaveCount(0);
    }
    await page.getByRole('button', { name: 'Закрыть карточку предмета', exact: true }).click();
  }
  failures.assertEmpty();
});

test('Studio simple code saves, drives both motors and stops the account robot on the field', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const { projectId, failures } = await createStudioAccountProject(page, 'Автор программы моторов');
  const original = (await readProject(page, projectId)).draft.document;
  const code = page.getByRole('tab', { name: 'Код', exact: true });
  const mode = page.getByRole('combobox', { name: 'Режим программирования', exact: true });
  const editor = page.getByRole('textbox', { name: 'Простой код робота', exact: true });
  const run = page.getByRole('button', { name: 'Запустить', exact: true });
  const source = 'motors.set("all", "forward", 40)\nwait(0.55)\nmotors.stop()';
  await code.click();
  await mode.selectOption('python');
  await editor.fill('motors.stop()\nwait(');
  await expect(page.locator('#robotics-panel-program').getByRole('alert')).toBeVisible();
  await expect(run).toBeDisabled();
  await editor.fill(source);
  await expect(run).toBeEnabled();
  const persisted = (await saved(page, projectId)).draft.document;
  expect(persisted.studioDrive).toMatchObject({ active: true, source, mode: 'python' });
  expect(persisted.circuit).toEqual(original.circuit);
  await page.reload();
  await code.click();
  await expect(mode).toHaveValue('python');
  await expect(editor).toHaveValue(source);
  await page.getByRole('tab', { name: 'Электроника', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Готовая электрическая схема' })).toBeVisible();
  await page.getByRole('button', { name: 'Открыть простой код', exact: true }).click();
  await expect(editor).toBeVisible();
  await page.screenshot({ path: `${EVIDENCE}/studio-simple-code.png`, fullPage: true });

  const motion = await runStudioDriveOnField(page, 550_000);
  await page.screenshot({ path: `${EVIDENCE}/studio-simple-stopped.png`, fullPage: true });
  writeFileSync(
    `${EVIDENCE}/studio-simple-motion.json`,
    JSON.stringify({ source, ...motion }, null, 2),
  );
  await code.click();
  await page.getByRole('button', { name: 'Arduino', exact: true }).click();
  await expect(page.getByTestId('arduino-block-workspace')).toBeVisible();
  const restored = (await saved(page, projectId)).draft.document;
  expect(restored.studioDrive).toMatchObject({ active: false, mode: 'python', source });
  expect(restored.circuit.components).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: 'studio-l298n', componentTypeId: 'l298n-motor-driver' }),
      expect.objectContaining({ id: 'studio-power-switch', componentTypeId: 'switch-spst' }),
      expect.objectContaining({ id: 'left-motor', componentTypeId: 'gearmotor' }),
      expect.objectContaining({ id: 'right-motor', componentTypeId: 'gearmotor' }),
      expect.objectContaining({ id: 'sonar' }),
      expect.objectContaining({ id: 'battery', value: 7.4 }),
    ]),
  );
  const uno = restored.circuit.components.find((part) => part.id === 'uno');
  expect(uno?.stateProperties?.['arduinoCodeMode']).toBe('blocks');
  expect(uno?.stateProperties?.['arduinoSource']).not.toMatch(/digitalWrite|pulseIn|Serial/);
  expect(uno?.stateProperties?.['arduinoSource']).toMatch(
    /void loop\(\)\s*\{\s*delay\(20\);[^\n]*\s*\}/,
  );
  const workspace = JSON.parse(String(uno?.stateProperties?.['arduinoWorkspace'])) as {
    blocks: { blocks: { type: string }[] };
  };
  expect(workspace.blocks.blocks.map((block) => block.type).sort()).toEqual([
    'asa_loop',
    'asa_setup',
  ]);
  expect(restored.circuit.components.some((part) => part.id.endsWith('-fet'))).toBe(false);
  failures.assertEmpty();
});

test('Studio original TT example drives and stops the saved account robot', async ({ page }) => {
  test.setTimeout(210_000);
  const directory = 'e2e/artifacts/robotics-studio-workspace';
  mkdirSync(directory, { recursive: true });
  const { projectId, failures } = await createStudioAccountProject(page, 'Автор заезда Studio');
  const code = page.getByRole('tab', { name: 'Код', exact: true });
  await code.click();
  await page.getByRole('button', { name: 'Примеры программ', exact: true }).click();
  await page.getByRole('button', { name: /Плавный разгон и остановка/ }).click();
  await page.getByRole('dialog').last().getByRole('button', { name: 'Открыть программу' }).click();
  await saved(page, projectId);
  await page.reload();
  const motion = await runStudioDriveOnField(page, 2_400_000, (before, driving) => {
    writeFileSync(
      directory + '/lab-native-example-start.json',
      JSON.stringify(
        { revision: process.env['ASA_BUILD_REVISION'], example: 'drive-ramp', before, driving },
        null,
        2,
      ),
    );
  });
  writeFileSync(
    directory + '/lab-native-example-motion.json',
    JSON.stringify(
      { revision: process.env['ASA_BUILD_REVISION'], example: 'drive-ramp', ...motion },
      null,
      2,
    ),
  );
  await page.screenshot({ path: directory + '/lab-native-example-motion.png' });
  failures.assertEmpty();
});

interface DriveSample {
  time: number;
  x: number;
  y: number;
  leftRpm: number;
  rightRpm: number;
}

async function runStudioDriveOnField(
  page: Page,
  stopAfterMicroseconds: number,
  onDriving?: (before: DriveSample, driving: DriveSample) => void,
) {
  await page.getByRole('tab', { name: 'Поле', exact: true }).click();
  // Sample on browser frames, including a short run on a busy CI worker.
  const readMotion = async (origin?: DriveSample) => {
    const handle = await page.waitForFunction(
      ({ origin, stopAt }) => {
        const metric = (id: string, attribute: string): number => {
          const raw = document.querySelector(`[data-testid="${id}"]`)?.getAttribute(attribute);
          if (!raw || !Number.isFinite(Number(raw))) throw new Error(`Missing ${id} ${attribute}`);
          return Number(raw);
        };
        const sample = {
          time: metric('robotics-time', 'data-microseconds'),
          x: metric('robotics-robot', 'data-x-meters'),
          y: metric('robotics-robot', 'data-y-meters'),
          leftRpm: metric('robotics-left-rpm', 'data-rpm'),
          rightRpm: metric('robotics-right-rpm', 'data-rpm'),
        };
        if (
          origin &&
          sample.time < stopAt &&
          Math.hypot(sample.x - origin.x, sample.y - origin.y) <= 0.01
        )
          return false;
        return sample;
      },
      { origin, stopAt: stopAfterMicroseconds },
      { timeout: 60_000 },
    );
    const sample = await handle.jsonValue();
    await handle.dispose();
    if (!sample) throw Error('Missing drive sample');
    return sample;
  };
  const before = await readMotion();
  expect(before.time).toBe(0);
  const run = page.getByRole('button', { name: 'Запустить', exact: true });
  const [driving] = await Promise.all([readMotion(before), run.click()]);
  expect(driving.time).toBeLessThan(stopAfterMicroseconds);
  expect(Math.min(driving.leftRpm, driving.rightRpm)).toBeGreaterThan(1);
  expect(Math.hypot(driving.x - before.x, driving.y - before.y)).toBeGreaterThan(0.01);
  onDriving?.(before, driving);
  // A finite Studio program runs through braking, then freezes its own clock.
  await expect(run).toBeEnabled({ timeout: 60_000 });
  const stopped = await readMotion();
  expect(stopped.time).toBeGreaterThan(stopAfterMicroseconds);
  expect(Math.max(Math.abs(stopped.leftRpm), Math.abs(stopped.rightRpm))).toBeLessThan(1);
  expect(Math.hypot(stopped.x - before.x, stopped.y - before.y)).toBeGreaterThan(0.01);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  const settled = await readMotion();
  expect(settled.time).toBe(stopped.time);
  expect(Math.hypot(settled.x - stopped.x, settled.y - stopped.y)).toBeLessThan(0.003);
  return { before, driving, stopped, settled };
}

test('Studio simple blocks expose six palettes and keep arithmetic through undo, redo and reload', async ({
  page,
}) => {
  test.setTimeout(120000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { projectId, failures } = await createStudioAccountProject(page, 'Автор вычислений');
  const code = page.getByRole('tab', { name: 'Код', exact: true });
  await code.click();
  await page
    .getByRole('combobox', { name: 'Режим программирования', exact: true })
    .selectOption('blocks');
  const workspace = page.getByRole('region', { name: 'Блоки робота', exact: true });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  for (const [name, type] of Object.entries({
    Движение: 'robot_motors',
    Датчики: 'lesson_range',
    Управление: 'asa_wait',
    Операторы: 'studio_math',
    Комментарии: 'asa_comment',
    Переменные: 'lesson_var_set',
  })) {
    const category = workspace.getByRole('button', { name, exact: true });
    await category.click();
    await expect(category).toHaveAttribute('aria-expanded', 'true');
    if (name === 'Переменные') {
      await expect(workspace.locator('[data-studio-command="lesson_var_get"]')).toHaveCount(0);
      await button('Создать переменную').click();
      await workspace.getByRole('textbox', { name: 'Имя переменной' }).fill('speed');
      await button('Создать').click();
    }
    await expect(workspace.locator('[data-studio-command="' + type + '"]')).toBeVisible();
    if (name === 'Датчики')
      await expect(workspace.locator('[data-studio-command="studio_if_mark"]')).toHaveCount(0);
  }
  await expect(workspace.locator('summary[aria-label="Вставить блок в стек"]')).toHaveCount(0);
  const preview = page.getByRole('textbox', { name: 'Python из блоков', exact: true });
  await button('Блоки + код').click();
  await page.getByRole('combobox', { name: 'Язык кода рядом с блоками' }).selectOption('python');
  await expect(preview).toHaveValue(/speed = 1/);
  await button('Отменить последнее изменение').click();
  await expect(preview).not.toHaveValue(/speed/);
  await button('Повторить последнее изменение').click();
  await expect(preview).toHaveValue(/speed = 1/);
  await button('Только блоки').click();
  await button('Операторы').click();
  await workspace.locator('[data-studio-command="studio_math"]').press('Enter');
  await workspace.locator('.studio-place button').filter({ hasText: 'значение' }).first().click();
  const savedProgram = (await saved(page, projectId)).draft.document.studioDrive;
  expect(JSON.stringify(savedProgram?.workspace)).toContain('studio_math');
  await expect(button('Отменить последнее изменение')).toBeEnabled();
  await page.reload();
  await code.click();
  await button('Блоки + код').click();
  await expect(preview).toHaveValue(/speed = \(20 \+ 20\)/);
  expect((await readProject(page, projectId)).draft.document.studioDrive).toEqual(savedProgram);
  await button('Только блоки').click();
  await workspace.locator('.studio-place button[title^="Выберите"]').click();
  await workspace
    .locator('.studio-place')
    .getByRole('button', { name: 'Повторять всегда', exact: true })
    .click();
  await workspace.getByRole('button', { name: 'Управление', exact: true }).click();
  await workspace.locator('[data-studio-command="asa_wait"]').press('Enter');
  await workspace.getByRole('button', { name: 'Переменные', exact: true }).click();
  await workspace.locator('[data-studio-command="lesson_var_change"]').press('Enter');
  await expect(button('Отменить последнее изменение')).toBeEnabled();
  // Running temporarily locks this graph. Its undo history belongs to it.
  await button('Запустить').click();
  await expect(button('Остановить')).toBeEnabled({ timeout: 20000 });
  await expect(button('Отменить последнее изменение')).toBeDisabled();
  await expect(workspace.getByRole('button', { name: 'Переменные', exact: true })).toBeDisabled();
  await button('Остановить').click();
  await expect(button('Отменить последнее изменение')).toBeEnabled();
  await button('Отменить последнее изменение').click();
  await button('Блоки + код').click();
  await expect(preview).not.toHaveValue(/speed \+= 1/);
  await button('Повторить последнее изменение').click();
  await expect(preview).toHaveValue(/speed \+= 1/);
  await button('Только блоки').click();
  await button('Справочник команд').click();
  page.once('dialog', (dialog) => dialog.accept());
  await button('Остановиться перед препятствием').click();
  await expect(button('Отменить последнее изменение')).toBeDisabled();
  await expect(button('Повторить последнее изменение')).toBeDisabled();
  await button('Блоки + код').click();
  await expect(preview).toHaveValue(/dist[(]1[)] <= 60/);
  failures.assertEmpty();
});

test('Studio simple blocks save their connected program and drive the account robot', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const { projectId, failures } = await createStudioAccountProject(
    page,
    'Автор программы из блоков',
  );
  const code = page.getByRole('tab', { name: 'Код', exact: true });
  const mode = page.getByRole('combobox', { name: 'Режим программирования', exact: true });
  const workspace = page.getByRole('region', { name: 'Блоки робота', exact: true });
  const canvas = workspace.locator('svg.blocklySvg > .blocklyWorkspace > .blocklyBlockCanvas');
  const preview = page.getByRole('textbox', { name: 'Python из блоков', exact: true });
  async function showGenerated() {
    if (!(await preview.isVisible())) {
      await page.getByRole('button', { name: 'Блоки + код', exact: true }).click();
      await page
        .getByRole('combobox', { name: 'Язык кода рядом с блоками' })
        .selectOption('python');
    }
  }
  const empty = 'def setup():\n    pass\n\ndef loop():\n    pass';
  const program = 'drive(42)\nwait(1)\nstop()';
  const personal = 'motors.stop()';

  await code.click();
  await mode.selectOption('blocks');
  await expect(mode).toHaveValue('blocks');
  await expect(canvas.locator('[data-id="studio-start"]')).toBeVisible();
  const forever = canvas.locator('[data-id="studio-forever"]');
  await expect(forever).toBeVisible();
  await showGenerated();
  await expect(preview).not.toBeEditable();
  await expect.poll(async () => (await preview.inputValue()).trim()).toBe(empty);
  const hatPosition = () =>
    forever.evaluate((element) => {
      const block = element as SVGGraphicsElement;
      const position = block.transform.baseVal.getItem(0).matrix;
      return { x: position.e, y: position.f };
    });
  const beforeDrag = await hatPosition();
  const grip = await forever.getByText('повторять всегда', { exact: true }).boundingBox();
  if (!grip) throw new Error('The repeat hat has no visible drag handle');
  const x = grip.x + grip.width / 2;
  const y = grip.y + grip.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y + 44, { steps: 12 });
  await page.mouse.up();
  await expect.poll(async () => (await hatPosition()).x - beforeDrag.x).toBeGreaterThan(30);
  const afterDrag = await hatPosition();
  expect(afterDrag.y - beforeDrag.y).toBeGreaterThan(20);
  await expect.poll(async () => (await preview.inputValue()).trim()).toBe(empty);
  for (const [category, type] of [
    ['Движение', 'robot_motors'],
    ['Управление', 'asa_wait'],
    ['Движение', 'robot_motor_stop'],
  ] as const) {
    await workspace.getByRole('button', { name: category, exact: true }).click();
    await workspace.locator('[data-studio-command="' + type + '"]').press('Enter');
  }
  async function changePower(from: string, to: string) {
    await canvas.getByText(from, { exact: true }).dblclick();
    const number = page.locator('input.blocklyHtmlInput:focus');
    await expect(number).toHaveValue(from);
    await number.fill(to);
    await number.press('Enter');
  }
  await changePower('40', '101');
  const error = page.locator('#robotics-panel-program').getByRole('alert');
  const run = page.getByRole('button', { name: 'Запустить', exact: true });
  await expect(error).toBeVisible();
  await expect(error).toContainText('от 0 до 100');
  await expect(run).toBeDisabled();
  await mode.selectOption('python');
  await expect(mode).toHaveValue('blocks');
  await expect(error).toBeVisible();
  await expect(run).toBeDisabled();
  await changePower('101', '42');
  await expect(error).not.toBeVisible();
  await expect(run).toBeEnabled();
  await expect(canvas.getByText('42', { exact: true })).toBeVisible();
  await showGenerated();
  await expect.poll(async () => (await preview.inputValue()).trim()).toBe(program);

  await mode.selectOption('python');
  const draft = page.getByRole('textbox', { name: 'Простой код робота', exact: true });
  await expect.poll(async () => (await draft.inputValue()).trim()).toBe(program);
  await draft.fill(personal);
  await mode.selectOption('blocks');
  await showGenerated();
  await expect.poll(async () => (await preview.inputValue()).trim()).toBe(program);
  const persisted = (await saved(page, projectId)).draft.document.studioDrive;
  expect(persisted).toMatchObject({
    active: true,
    mode: 'blocks',
    source: personal,
    workspace: {
      blocks: {
        blocks: expect.arrayContaining([
          expect.objectContaining({
            type: 'robot_start',
            inputs: {
              DO: {
                block: expect.objectContaining({
                  type: 'robot_motors',
                  next: {
                    block: expect.objectContaining({
                      type: 'asa_wait',
                      next: { block: expect.objectContaining({ type: 'robot_motor_stop' }) },
                    }),
                  },
                }),
              },
            },
          }),
          expect.objectContaining({ type: 'robot_forever' }),
        ]),
      },
    },
  });
  const savedHat = persisted?.workspace?.blocks.blocks.find(
    (block) => block.id === 'studio-forever',
  );
  if (typeof savedHat?.x !== 'number' || typeof savedHat.y !== 'number')
    throw new Error('The saved repeat hat has no coordinates');
  expect(Math.abs(savedHat.x - afterDrag.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(savedHat.y - afterDrag.y)).toBeLessThanOrEqual(1);
  await page.reload();
  await code.click();
  await expect(mode).toHaveValue('blocks');
  await expect(canvas.getByText('42', { exact: true })).toBeVisible();
  const reopened = await hatPosition();
  expect(Math.abs(reopened.x - savedHat.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(reopened.y - savedHat.y)).toBeLessThanOrEqual(1);
  await showGenerated();
  await expect.poll(async () => (await preview.inputValue()).trim()).toBe(program);
  await mode.selectOption('python');
  await expect(draft).toHaveValue(personal);
  await mode.selectOption('blocks');
  await expect(canvas.getByText('42', { exact: true })).toBeVisible();
  await page.screenshot({ path: `${EVIDENCE}/studio-blocks-editor.png`, fullPage: true });

  // Only the connected block stack moves the robot. The saved Python draft stops it.
  const motion = await runStudioDriveOnField(page, 1_000_000);
  await page.screenshot({ path: `${EVIDENCE}/studio-blocks-field.png`, fullPage: true });
  writeFileSync(
    `${EVIDENCE}/studio-blocks-motion.json`,
    JSON.stringify(
      { program, personal, drag: { beforeDrag, afterDrag, reopened }, ...motion },
      null,
      2,
    ),
  );
  failures.assertEmpty();
});

test('FIELD-EDIT-GESTURES UI_ONLY drags one Top candidate and moves the same saved object in Perspective', async ({
  page,
}) => {
  test.setTimeout(180_000);
  mkdirSync(EVIDENCE, { recursive: true });
  const failures = collectBrowserFailures(page, {
    allowAnonymousSessionProbe: true,
    allowAdminAccessProbe: true,
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await register(page, 'Автор проверки перемещения поля');
  await page.locator('.portal-header .portal-quick-create > summary').click();
  const response = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/projects' && r.request().method() === 'POST',
  );
  await page
    .locator('.portal-header .portal-create-options')
    .getByRole('button', { name: /^Робототехника/ })
    .click();
  const created = await response;
  expect(created.status()).toBe(201);
  const projectId = (await created.json()).project.id as string;
  await expect(page.getByTestId('robotics-account-editor')).toBeVisible({ timeout: 15_000 });
  // The generic 120 mm ball and SVG placement handles belong to Lab's detailed editor.
  await selectArduinoProjectMode(page);
  await fieldPrimaryButton(page, 'Сверху').click();
  await numberField(page, 'Шаг сетки', 0.1);
  const initial = await saved(page, projectId);
  await showObjectCatalog(page);
  const paletteBall = page
    .getByTestId('robotics-field-palette')
    .getByRole('button', { name: 'Мяч', exact: true });
  await paletteBall.scrollIntoViewIfNeeded();
  await expect(paletteBall).toBeInViewport();
  const card = await paletteBall.boundingBox();
  const svg = page.getByTestId('robotics-field');
  await expect(page.getByLabel('Масштаб поля', { exact: true })).toHaveText('100%');
  await expect(svg).toHaveAttribute('data-render-layer', 'interaction');
  await expect(page.getByTestId('robotics-field-spatial').locator('canvas')).toHaveAttribute(
    'data-rendered',
    'true',
  );
  await expect(page.getByRole('checkbox', { name: 'Привязка', exact: true })).not.toBeChecked();
  await page.screenshot({ path: `${EVIDENCE}/field-visual-default100-1440.png`, fullPage: true });
  const radiusMeters = createRoboticsBall('drop-probe', { xMeters: 0, yMeters: 0 }).radiusMeters;
  const drop = await svg.evaluate(
    (element, { world, radiusMeters }) => {
      if (!(element instanceof SVGSVGElement)) throw new Error('Actual Top SVG missing');
      const matrix = element.getScreenCTM();
      // Chromium can return SVGMatrix: its public affine a–f/inverse API has no is2D.
      const determinant = matrix ? matrix.a * matrix.d - matrix.b * matrix.c : NaN;
      if (
        !matrix ||
        !Number.isFinite(determinant) ||
        determinant === 0 ||
        ![matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f].every(Number.isFinite) ||
        matrix.a <= 0 ||
        matrix.d <= 0
      )
        throw new Error('Actual affine Top projection missing');
      const area = element.getBoundingClientRect();
      if (!(area.width > 0 && area.height > 0)) throw new Error('Actual Top viewport missing');
      const inverse = matrix.inverse();
      const clearance = radiusMeters + 0.03;
      const free = (xMeters: number, yMeters: number) => {
        if (![xMeters, yMeters].every(Number.isFinite)) return false;
        if (
          xMeters <= clearance ||
          yMeters <= clearance ||
          xMeters >= world.field.widthMeters - clearance ||
          yMeters >= world.field.heightMeters - clearance
        )
          return false;
        const robotRadius = Math.max(
          Math.hypot(world.robot.bodyLengthMeters, world.robot.bodyWidthMeters) / 2,
          world.robot.wheelTrackMeters / 2 + world.robot.wheelWidthMeters,
          Math.abs(world.robot.sensorForwardMeters) + 0.05,
        );
        if (
          Math.hypot(xMeters - world.initialPose.xMeters, yMeters - world.initialPose.yMeters) <=
          robotRadius + clearance
        )
          return false;
        if (
          world.field.balls.some(
            (ball) =>
              Math.hypot(xMeters - ball.xMeters, yMeters - ball.yMeters) <=
              ball.radiusMeters + clearance,
          )
        )
          return false;
        if (
          (world.field.bodies ?? []).some(
            (body) =>
              Math.hypot(xMeters - body.xMeters, yMeters - body.yMeters) <=
              (body.kind === 'can'
                ? body.radiusMeters
                : Math.hypot(body.widthMeters, body.depthMeters) / 2) +
                clearance,
          )
        )
          return false;
        return !world.field.obstacles.some(
          (wall) =>
            Math.hypot(
              xMeters - wall.xMeters - wall.widthMeters / 2,
              yMeters - wall.yMeters - wall.heightMeters / 2,
            ) <=
            Math.hypot(wall.widthMeters, wall.heightMeters) / 2 + clearance,
        );
      };
      for (const fy of [0.3, 0.45, 0.6, 0.75])
        for (const fx of [0.3, 0.45, 0.6, 0.75]) {
          const x = Math.round(area.left + area.width * fx),
            y = Math.round(area.top + area.height * fy);
          // Native HTML DnD uses integer CSS coordinates. Include the final +1 move
          // and enough screen-space room for the complete real candidate footprint.
          const inset = radiusMeters * matrix.a * 1000 + 12;
          if (
            x - inset <= area.left ||
            x + inset + 1 >= area.right ||
            y - inset <= area.top ||
            y + inset + 1 >= area.bottom
          )
            continue;
          let final: { xMeters: number; yMeters: number } | null = null;
          let accessible = true;
          for (const delta of [0, 1]) {
            const hit = document.elementFromPoint(x + delta, y + delta);
            if (!hit || !element.contains(hit) || hit.closest('[data-scene-key]')) {
              accessible = false;
              break;
            }
            const ground = new DOMPoint(x + delta, y + delta).matrixTransform(inverse);
            const point = {
              xMeters: Math.round(ground.x * 10) / 10000,
              yMeters: Math.round((world.field.heightMeters * 1000 - ground.y) * 10) / 10000,
            };
            if (!free(point.xMeters, point.yMeters)) {
              accessible = false;
              break;
            }
            final = point;
          }
          if (accessible && final)
            return {
              x,
              y,
              final,
              viewport: area.toJSON(),
              matrix: [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f],
            };
        }
      throw new Error('No accessible free ground point in the actual default100% viewport');
    },
    { world: initial.draft.document.world, radiusMeters },
  );
  if (!card) throw new Error('Palette card is not visible');
  await page.mouse.move(card.x + card.width / 2, card.y + card.height / 2);
  await page.mouse.down();
  await page.mouse.move(card.x - 12, card.y + card.height / 2, { steps: 4 });
  await page.mouse.move(drop.x, drop.y, { steps: 12 });
  await page.mouse.move(drop.x + 1, drop.y + 1);
  const ghost = svg.locator('[data-field-ghost]');
  await expect(ghost).toHaveCount(1);
  const ghostKey = await ghost.getAttribute('data-scene-key');
  expect(ghostKey).toMatch(/^ball:/);
  await expect(ghost).toHaveAttribute('data-field-ghost', 'valid');
  expect(Number(await ghost.getAttribute('data-x-meters'))).toBeCloseTo(drop.final.xMeters, 8);
  expect(Number(await ghost.getAttribute('data-y-meters'))).toBeCloseTo(drop.final.yMeters, 8);
  expect((await readProject(page, projectId)).draft.document).toEqual(initial.draft.document);
  await page.screenshot({ path: `${EVIDENCE}/field-edit-top-candidate-1440.png`, fullPage: true });
  await page.mouse.up();
  await expect(ghost).toHaveCount(0);
  let committed = await saved(page, projectId);
  expect(committed.draft.document.world.field.balls).toHaveLength(
    initial.draft.document.world.field.balls.length + 1,
  );
  const id = ghostKey!.slice('ball:'.length);
  const placed = committed.draft.document.world.field.balls.find((ball) => ball.id === id);
  expect(placed).toBeDefined();
  expect(placed!.xMeters).toBeCloseTo(drop.final.xMeters, 8);
  expect(placed!.yMeters).toBeCloseTo(drop.final.yMeters, 8);
  expect(placed!.radiusMeters).toBe(radiusMeters);
  // Observe after the actual renderer RAF, including the final coalesced pointer event.
  const rendered = (canvas: Locator) =>
    canvas.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
  // The desktop dock becomes an overlay at the compact breakpoint. Close it
  // through its real user control before navigating to the camera underneath.
  const closeFieldOverlay = async () => {
    const close = page.getByRole('button', { name: 'Закрыть панель поля', exact: true });
    if (await close.isVisible()) {
      await close.click();
      await expect(
        page.locator('.robotics-field-toolbar .robotics-field-catalog-toggle'),
      ).toHaveAttribute('aria-expanded', 'false');
    }
  };
  const observations: unknown[] = [];
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await closeFieldOverlay();
    await fieldPrimaryButton(page, 'Сверху').click();
    await page.getByRole('checkbox', { name: 'Привязка', exact: true }).check();
    await expect(page.getByRole('checkbox', { name: 'Привязка', exact: true })).toBeChecked();
    await selectFieldObject(page, 'ball:' + id);
    const close = page.getByRole('button', { name: 'Закрыть параметры объекта' });
    if (await close.isVisible()) await close.click();
    await closeFieldOverlay();
    await fieldPrimaryButton(page, 'Перспектива').click();
    const canvas = page.getByTestId('robotics-field-spatial').locator('canvas');
    await expect(canvas).toBeVisible();
    await expect(page.locator('.robotics-spatial-notice')).toHaveCount(0);
    if (width === 1440) {
      await rendered(canvas);
      await expect(page.getByLabel('Масштаб поля', { exact: true })).toHaveText('100%');
      await page.screenshot({
        path: `${EVIDENCE}/field-visual-perspective-default100-1440.png`,
        fullPage: true,
      });
    }
    await page.getByRole('button', { name: 'К выделенному', exact: true }).click();
    await expect(canvas).toHaveAttribute('data-camera', /./);
    await rendered(canvas);
    const camera = await canvas.getAttribute('data-camera');
    const clock = await page.getByTestId('robotics-time').getAttribute('data-microseconds');
    const rect = await canvas.boundingBox();
    if (!rect) throw new Error('Actual Perspective canvas missing');
    const x = rect.x + rect.width / 2,
      y = rect.y + rect.height / 2;
    const source = committed.draft.document;
    const ball = source.world.field.balls.find((item) => item.id === id)!;
    // Focus aims the actual camera at the selected ball. Hit-test and pointer capture
    // run normally; no DOM pose injection, network route, or renderer fallback.
    await page.mouse.move(x + 3, y - 3);
    await page.mouse.down();
    await page.mouse.move(x + 47, y - 16, { steps: 8 });
    await expect(canvas).toHaveAttribute('data-edit-preview', /"key":"ball:/);
    await rendered(canvas);
    const delta = JSON.parse((await canvas.getAttribute('data-edit-preview'))!) as {
      dxMeters: number;
      dyMeters: number;
    };
    expect(await canvas.getAttribute('data-camera')).toBe(camera);
    expect((await readProject(page, projectId)).draft.document).toEqual(source);
    await page.screenshot({
      path: `${EVIDENCE}/field-edit-perspective-draft-${width}.png`,
      fullPage: true,
    });
    await page.mouse.up();
    await expect(canvas).toHaveAttribute('data-edit-preview', 'null');
    committed = await saved(page, projectId);
    const moved = committed.draft.document.world.field.balls.find((item) => item.id === id)!;
    expect(moved).not.toEqual(ball);
    expect(moved.xMeters).toBeCloseTo(ball.xMeters + delta.dxMeters, 8);
    expect(moved.yMeters).toBeCloseTo(ball.yMeters + delta.dyMeters, 8);
    expect(moved.id).toBe(ball.id);
    expect(moved.radiusMeters).toBe(ball.radiusMeters);
    const grid = source.world.field.gridMeters;
    expect(moved.xMeters / grid).toBeCloseTo(Math.round(moved.xMeters / grid), 8);
    expect(moved.yMeters / grid).toBeCloseTo(Math.round(moved.yMeters / grid), 8);
    expect(committed.draft.document.world).toEqual({
      ...source.world,
      field: {
        ...source.world.field,
        balls: source.world.field.balls.map((item) => (item.id === id ? moved : item)),
      },
    });
    expect(committed.draft.document.circuit).toEqual(source.circuit);
    expect(await page.getByTestId('robotics-time').getAttribute('data-microseconds')).toBe(clock);
    await page.getByRole('button', { name: 'Отменить', exact: true }).click();
    expect((await saved(page, projectId)).draft.document).toEqual(source);
    await page.getByRole('button', { name: 'Повторить', exact: true }).click();
    expect((await saved(page, projectId)).draft.document).toEqual(committed.draft.document);
    // Empty space keeps the real camera's native orbit gesture and never changes source.
    const emptyCamera = await canvas.getAttribute('data-camera');
    await page.mouse.move(rect.x + 8, rect.y + 8);
    await page.mouse.down();
    await page.mouse.move(rect.x + 34, rect.y + 20, { steps: 8 });
    await page.mouse.up();
    await expect(canvas).not.toHaveAttribute('data-camera', emptyCamera!);
    await expect(canvas).toHaveAttribute('data-edit-preview', 'null');
    expect((await readProject(page, projectId)).draft.document).toEqual(committed.draft.document);
    // An actual captured drag cancelled with Escape must not create a history entry.
    await page.getByRole('button', { name: 'К выделенному', exact: true }).click();
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 44, y - 13, { steps: 8 });
    await expect(canvas).toHaveAttribute('data-edit-preview', /"key":"ball:/);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(canvas).toHaveAttribute('data-edit-preview', 'null');
    expect((await saved(page, projectId)).draft.document).toEqual(committed.draft.document);
    // Captured pointer outside the actual viewport is rejected, not clamped into a commit.
    await page.getByRole('button', { name: 'К выделенному', exact: true }).click();
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(rect.x - 10, rect.y + rect.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(canvas).toHaveAttribute('data-edit-preview', 'null');
    expect((await saved(page, projectId)).draft.document).toEqual(committed.draft.document);
    observations.push({
      width,
      id,
      from: ball,
      to: moved,
      camera,
      clock,
      document: digest(committed.draft.document),
    });
    await page.screenshot({
      path: `${EVIDENCE}/field-edit-perspective-${width}.png`,
      fullPage: true,
    });
  }
  const url = page.url();
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('robotics-account-editor')).toBeVisible();
  expect((await readProject(page, projectId)).draft.document).toEqual(committed.draft.document);
  await page.getByRole('tab', { name: 'Поле', exact: true }).click();
  await closeFieldOverlay();
  await fieldPrimaryButton(page, 'Сверху').click();
  await selectFieldObject(page, 'ball:' + id);
  const inspector = page.getByRole('button', { name: 'Закрыть параметры объекта' });
  if (await inspector.isVisible()) await inspector.click();
  await closeFieldOverlay();
  await page.getByRole('button', { name: 'Запустить', exact: true }).click();
  await expect
    .poll(async () =>
      Number(await page.getByTestId('robotics-time').getAttribute('data-microseconds')),
    )
    .toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Пауза', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Продолжить', exact: true })).toBeEnabled();
  await fieldPrimaryButton(page, 'Перспектива').click();
  const paused = await page.getByTestId('robotics-time').getAttribute('data-microseconds');
  const canvas = page.getByTestId('robotics-field-spatial').locator('canvas');
  await page.getByRole('button', { name: 'К выделенному', exact: true }).click();
  const lockedRect = await canvas.boundingBox();
  if (!lockedRect) throw new Error('Paused actual canvas missing');
  await page.mouse.move(lockedRect.x + lockedRect.width / 2, lockedRect.y + lockedRect.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    lockedRect.x + lockedRect.width / 2 + 35,
    lockedRect.y + lockedRect.height / 2 - 10,
    { steps: 8 },
  );
  await page.mouse.up();
  await expect(canvas).toHaveAttribute('data-edit-preview', 'null');
  await fieldPrimaryButton(page, 'Сбоку').click();
  await sideRuler(page);
  await canvas.focus();
  await canvas.press('ArrowRight');
  expect(await page.getByTestId('robotics-time').getAttribute('data-microseconds')).toBe(paused);
  expect((await saved(page, projectId)).draft.document).toEqual(committed.draft.document);
  writeFileSync(
    `${EVIDENCE}/field-edit-gestures.json`,
    JSON.stringify(
      { projectId, drop, placed, observations, paused, source: digest(committed.draft.document) },
      null,
      2,
    ),
  );
  failures.assertEmpty();
});

test('SIDE-SCALE UI_ONLY calibrates the real side camera without changing the saved world or paused clock', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  mkdirSync(EVIDENCE, { recursive: true });
  await register(page, 'Автор проверки масштаба поля');
  await page.locator('.portal-header .portal-quick-create > summary').click();
  const createdResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/projects' &&
      response.request().method() === 'POST',
  );
  await page
    .locator('.portal-header .portal-create-options')
    .getByRole('button', { name: /^Робототехника/ })
    .click();
  const created = await createdResponse;
  expect(created.status()).toBe(201);
  const projectId = (await created.json()).project.id as string;
  await expect(page.getByTestId('robotics-account-editor')).toBeVisible({ timeout: 15_000 });
  await selectArduinoProjectMode(page);
  const before = await saved(page, projectId);
  const sourceDigest = digest(before.draft.document);
  const url = page.url();
  const baseURL = origin(page);
  const storageState = await page.context().storageState();
  const measurements: unknown[] = [];
  const topMeasurements: unknown[] = [];
  const toolbarMeasurements: unknown[] = [];

  for (const dpr of [1, 2]) {
    const context = await browser.newContext({
      baseURL,
      storageState,
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: dpr,
    });
    await isolateExternalLogin(context);
    try {
      const target = await context.newPage();
      const failures = collectBrowserFailures(target, {
        allowAnonymousSessionProbe: true,
        allowAdminAccessProbe: true,
      });
      await target.goto(url, { waitUntil: 'domcontentloaded' });
      await expect(target.getByTestId('robotics-account-editor')).toBeVisible();
      await target.getByRole('tab', { name: 'Поле', exact: true }).click();
      await fieldPrimaryButton(target, 'Сверху').click();
      await expect(target.getByLabel('Масштаб поля', { exact: true })).toHaveText('100%');
      await expect(target.getByTestId('robotics-field-spatial').locator('canvas')).toHaveAttribute(
        'data-rendered',
        'true',
      );
      await expect(target.getByTestId('robotics-field')).toHaveAttribute(
        'data-render-layer',
        'interaction',
      );
      await target.getByRole('button', { name: 'Запустить', exact: true }).click();
      await expect
        .poll(
          async () =>
            Number(await target.getByTestId('robotics-time').getAttribute('data-microseconds')),
          { timeout: 60_000 },
        )
        .toBeGreaterThan(200_000);
      await target.getByRole('button', { name: 'Пауза', exact: true }).click();
      await expect(target.getByRole('button', { name: 'Продолжить', exact: true })).toBeEnabled();
      await measurePrimaryFieldControls(target);
      await clickPrimaryFieldControl(target, 'Сбоку');
      const spatial = target.getByTestId('robotics-field-spatial');
      const sideCanvas = spatial.locator('canvas');
      const snapshot = () =>
        spatial.evaluate((element) =>
          [
            'data-microseconds',
            'data-physics-microseconds',
            'data-x-meters',
            'data-y-meters',
            'data-heading-radians',
          ].map((name) => element.getAttribute(name)),
        );
      await sideRuler(target);
      const paused = await snapshot();
      expect(Number(paused[0])).toBeGreaterThan(200_000);
      const revision = (await readProject(target, projectId)).draft.revision;

      for (const width of [1440, 320]) {
        const cameraBeforeResize = await sideCanvas.getAttribute('data-camera');
        const zoomBeforeResize = (await sideRuler(target)).zoom;
        await expect(fieldPrimaryButton(target, 'Сбоку')).toBeFocused();
        await target.setViewportSize({ width, height: 900 });
        const primary = await measurePrimaryFieldControls(target);
        await expect(spatial).toHaveAttribute('data-field-view', 'side');
        await expect(fieldPrimaryButton(target, 'Сбоку')).toBeFocused();
        const resized = await sideRuler(target);
        expect(resized.zoom).toBe(zoomBeforeResize);
        expect(await sideCanvas.getAttribute('data-camera')).toBe(cameraBeforeResize);
        expect(await snapshot()).toEqual(paused);
        const closeDock = target.getByRole('button', { name: 'Закрыть панель поля', exact: true });
        if (await closeDock.isVisible()) await closeDock.click();
        await target.getByRole('button', { name: 'Показать поле целиком', exact: true }).click();
        await expect.poll(async () => (await sideRuler(target)).zoom).toBe(1);
        const fitted = await sideRuler(target);
        expect(fitted.zoom).toBe(1);
        // Independent known-field projection at Fit, not a scale helper result.
        const verticalSpan =
          Math.max(
            1.25,
            before.draft.document.world.field.widthMeters /
              (fitted.viewport.width / fitted.viewport.height),
          ) * 1.22;
        expect(fitted.pixelsPerMeter).toBeCloseTo(fitted.viewport.height / verticalSpan, 8);
        await clickPrimaryFieldControl(target, 'Приблизить поле');
        await expect.poll(async () => (await sideRuler(target)).zoom).toBe(1.25);
        const zoomed = await sideRuler(target);
        expect(zoomed.pixelsPerMeter / fitted.pixelsPerMeter).toBeCloseTo(1.25, 8);
        await clickPrimaryFieldControl(target, 'Отдалить поле');
        await expect.poll(async () => (await sideRuler(target)).zoom).toBe(1);
        expect((await sideRuler(target)).pixelsPerMeter).toBeCloseTo(fitted.pixelsPerMeter, 8);
        await clickPrimaryFieldControl(target, 'Приблизить поле');
        await expect.poll(async () => (await sideRuler(target)).zoom).toBe(1.25);
        const canvas = target
          .getByRole('img', { name: 'Масштаб бокового вида: ' + zoomed.label })
          .locator('..')
          .locator('canvas');
        await canvas.focus();
        await canvas.press('ArrowRight');
        expect((await sideRuler(target)).pixelsPerMeter).toBeCloseTo(zoomed.pixelsPerMeter, 8);
        await canvas.press('Home');
        await expect.poll(async () => (await sideRuler(target)).zoom).toBe(1);
        await target.getByRole('button', { name: 'К роботу', exact: true }).click();
        await expect.poll(async () => (await sideRuler(target)).zoom).toBeGreaterThan(1);
        const focused = await sideRuler(target);
        expect(focused.zoom).toBeGreaterThan(1);
        expect(await snapshot()).toEqual(paused);
        expect(await target.getByTestId('robotics-time').getAttribute('data-microseconds')).toBe(
          paused[0],
        );
        await spatial.screenshot({ path: `${EVIDENCE}/side-scale-${width}-dpr${dpr}.png` });
        measurements.push({ width, dpr, fitted, zoomed, focused, paused });
        // Same actual WebGL scene above its authoritative SVG ground transform.
        await clickPrimaryFieldControl(target, 'Сверху');
        await expect(spatial).toHaveAttribute('data-field-view', 'top');
        await expect(target.getByTestId('robotics-field')).toHaveAttribute(
          'data-render-layer',
          'interaction',
        );
        await expect(target.getByTestId('robotics-field-fallback')).toHaveCount(0);
        await expect(target.locator('.robotics-field-toolbar')).toHaveCount(1);
        await expect(
          target.locator('.robotics-spatial-controls, .robotics-field-stage-toolbar'),
        ).toHaveCount(0);
        const topCanvas = spatial.locator('canvas');
        await expect(topCanvas).toHaveAttribute('data-rendered', 'true');
        await expect(target.getByTestId('robotics-top-scale')).toBeVisible();
        // Let both layout ResizeObserver and the actual on-demand renderer commit.
        await topCanvas.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            ),
        );
        const top = await target.getByTestId('robotics-field').evaluate((svg, fieldHeight) => {
          if (!(svg instanceof SVGSVGElement)) throw new Error('Missing real edit overlay');
          const matrix = svg.getScreenCTM();
          const canvas = document.querySelector<HTMLCanvasElement>(
            '#robotics-panel-field .robotics-field-spatial canvas',
          );
          const ruler = document.querySelector<HTMLElement>('[data-testid="robotics-top-scale"]');
          if (!matrix || !canvas || !ruler) throw new Error('Missing real camera/ruler');
          const projection: number[] = JSON.parse(canvas.dataset.projection!);
          const [position, quaternion]: number[][] = JSON.parse(canvas.dataset.camera!);
          if (!projection || projection.length !== 16 || !position || !quaternion)
            throw new Error('Missing rendered camera readback');
          const area = canvas.getBoundingClientRect();
          const errors = [
            [0, 0],
            [0.8, 1.2],
            [2.5, fieldHeight],
          ].map(([x, y]) => {
            const expected = new DOMPoint(x! * 1000, (fieldHeight - y!) * 1000).matrixTransform(
              matrix,
            );
            const nx = projection[0]! * (x! - position[0]!) + projection[12]!;
            const ny = projection[5]! * (y! - position[1]!) + projection[13]!;
            return Math.hypot(
              expected.x - (area.x + ((1 + nx) * area.width) / 2),
              expected.y - (area.y + ((1 - ny) * area.height) / 2),
            );
          });
          const meters = Number(ruler.dataset.meters);
          const bar = ruler
            .querySelector<HTMLElement>('.robotics-side-scale-bar')!
            .getBoundingClientRect();
          return {
            errors,
            quaternion,
            meters,
            cssPixels: bar.width,
            expectedPixels: meters * matrix.a * 1000,
            canvasCount: document.querySelectorAll(
              '#robotics-panel-field .robotics-field-spatial canvas',
            ).length,
          };
        }, before.draft.document.world.field.heightMeters);
        expect(top.canvasCount).toBe(1);
        expect(Math.max(...top.errors)).toBeLessThan(0.05);
        expect(top.quaternion).toEqual([0, 0, 0, 1]);
        expect(Math.abs(top.cssPixels - top.expectedPixels)).toBeLessThan(0.05);
        const grid = target.getByRole('checkbox', { name: 'Сетка', exact: true });
        await grid.uncheck();
        await expect(topCanvas).toHaveAttribute('data-grid-rendered', 'false');
        await grid.check();
        await expect(topCanvas).toHaveAttribute('data-grid-rendered', 'true');
        const topZoom = await roundTripFieldZoom(target, 'data-projection');
        await target.getByRole('button', { name: 'Показать поле целиком', exact: true }).click();
        await expect(target.getByLabel('Масштаб поля', { exact: true })).toHaveText('50%');
        expect(await snapshot()).toEqual(paused);
        topMeasurements.push({ width, dpr, top, paused });
        await target.screenshot({
          path: `${EVIDENCE}/field-visual-top-${width}-dpr${dpr}.png`,
          fullPage: true,
        });
        await clickPrimaryFieldControl(target, 'Перспектива');
        await expect(spatial).toHaveAttribute('data-field-view', 'orbit');
        await expect(target.getByTestId('robotics-side-scale')).toHaveCount(0);
        const perspectiveZoom = await roundTripFieldZoom(target, 'data-camera');
        await clickPrimaryFieldControl(target, 'Сверху');
        await expect(target.getByTestId('robotics-side-scale')).toHaveCount(0);
        await clickPrimaryFieldControl(target, 'Сбоку');
        await sideRuler(target);
        toolbarMeasurements.push({ dpr, primary, topZoom, perspectiveZoom, zoomBeforeResize });
      }
      await target.getByRole('tab', { name: 'Робот', exact: true }).click();
      await expect(target.getByTestId('robotics-side-scale')).toBeHidden();
      await target.getByRole('tab', { name: 'Поле', exact: true }).click();
      await sideRuler(target);
      const afterCamera = await readProject(target, projectId);
      expect(afterCamera.draft.revision).toBe(revision);
      expect(digest(afterCamera.draft.document)).toBe(sourceDigest);
      expect(await snapshot()).toEqual(paused);
      expect(digest((await saved(target, projectId)).draft.document)).toBe(sourceDigest);
      await target.reload();
      await expect(target.getByTestId('robotics-account-editor')).toBeVisible();
      expect(digest((await readProject(target, projectId)).draft.document)).toBe(sourceDigest);
      failures.assertEmpty();
    } finally {
      await context.close();
    }
  }
  writeFileSync(
    `${EVIDENCE}/side-scale.json`,
    JSON.stringify(
      {
        profile: 'UI_ONLY',
        projectId,
        sourceDigest,
        measurements,
        topMeasurements,
        toolbarMeasurements,
      },
      null,
      2,
    ),
  );
});

async function openArduinoBindings(page: Page) {
  const panel = page.locator('.studio-context-toolbar .studio-inspector-toggle');
  if ((await panel.getAttribute('aria-expanded')) === 'false') await panel.click();
  const details = page.locator('.studio-arduino-bindings');
  if (!(await details.evaluate((node) => node.hasAttribute('open'))))
    await details.locator(':scope > summary').click();
}

async function inspectRobotConstruction(page: Page, projectId: string) {
  const source = await saved(page, projectId);
  const revision = source.draft.revision;
  const panel = page.locator('#robotics-panel-robot');
  const canvas = panel.locator('.studio-assembly-stage > canvas');
  const controls = page.locator('.studio-assembly-tools');
  const camera = (name: string) => controls.getByRole('button', { name, exact: true });
  const distance = async () => Number(await canvas.getAttribute('data-camera-distance'));
  const frame = () =>
    canvas.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
  const observations: unknown[] = [];
  let identity: Awaited<ReturnType<typeof canvas.elementHandle>> = null;
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await page.getByRole('tab', { name: 'Робот', exact: true }).click();
    await camera('Перспектива').click();
    await expect(canvas).toHaveAttribute('data-assembly-ready', 'true');
    await expect(canvas).toHaveAttribute('data-assembly-preset', 'user');
    await expect
      .poll(async () => Number(await canvas.getAttribute('data-wheel-track-meters')))
      .toBeCloseTo(source.draft.document.world.robot.wheelTrackMeters, 7);
    await frame();
    await noOverflow(page);
    if (!identity) identity = await canvas.elementHandle();
    else expect(await canvas.evaluate((element, first) => element === first, identity)).toBe(true);
    const area = await canvas.boundingBox();
    if (!area || area.width < 100 || area.height < 100)
      throw new Error('Construction viewport inaccessible');
    const initial = await canvas.getAttribute('data-orbit');
    await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(area.x + area.width / 2 + 36, area.y + area.height / 2 + 18, {
      steps: 9,
    });
    await page.mouse.up({ button: 'right' });
    await expect(canvas).not.toHaveAttribute('data-orbit', initial!);
    await frame();
    const cameras: unknown[] = [];
    for (const [label, expected] of [
      ['Вид спереди', [0, 0.12, -1]],
      ['Вид сверху', [0, 1, 0.001]],
      ['Вид сбоку', [1, 0, 0]],
      ['Перспектива', [0.8, 0.62, -1]],
    ] as const) {
      await camera(label).click();
      await expect(camera(label)).toHaveAttribute('aria-pressed', 'true');
      await frame();
      expect(await canvas.evaluate((element, first) => element === first, identity)).toBe(true);
      const direction = (await canvas.getAttribute('data-camera-direction'))!
        .split(',')
        .map(Number);
      expect(direction).toHaveLength(3);
      const norm = Math.hypot(...expected);
      direction.forEach((v, i) => expect(v).toBeCloseTo(expected[i]! / norm, 5));
      cameras.push({ label, direction, distance: await distance() });
    }
    await camera('Показать модель целиком').click();
    await frame();
    const fitted = await distance();
    expect(fitted).toBeGreaterThan(0);
    await camera('Приблизить модель').click();
    await expect.poll(distance).toBeCloseTo(fitted / 1.25, 5);
    await camera('Показать модель целиком').click();
    await expect.poll(distance).toBeCloseTo(fitted, 5);
    await page.getByRole('tab', { name: 'Поле', exact: true }).click();
    await frame();
    await expect(canvas).toBeHidden();
    const stopped = await canvas.getAttribute('data-render-count');
    await frame();
    await expect(canvas).toHaveAttribute('data-render-count', stopped!);
    if (width >= 1024) {
      const observer = panel.getByTestId('robotics-assembly-spatial');
      await expect(observer).toHaveAttribute('data-coordinate-frame', 'construction-local');
      await expect(panel.getByRole('combobox', { name: 'Ракурс модели робота' })).toBeVisible();
      await expect
        .poll(async () =>
          JSON.parse(
            (await observer.locator('canvas').getAttribute('data-robot-geometry')) ?? 'null',
          ),
        )
        .toEqual(source.draft.document.world.robot);
    } else await expect(panel).toBeHidden();
    const fieldCanvas = page.getByTestId('robotics-field-spatial').locator('canvas');
    await expect(fieldCanvas).toHaveAttribute('data-rendered', 'true');
    await fieldCanvas.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    expect(JSON.parse((await fieldCanvas.getAttribute('data-robot-geometry'))!)).toEqual(
      source.draft.document.world.robot,
    );
    const after = await readProject(page, projectId);
    expect(after.draft.revision).toBe(revision);
    expect(after.draft.document).toEqual(source.draft.document);
    observations.push({ width, cameras, stopped, document: digest(after.draft.document) });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('tab', { name: 'Робот', exact: true }).click();
  writeFileSync(
    `${EVIDENCE}/robot-visual.json`,
    JSON.stringify(
      { projectId, sourceDigest: digest(source.draft.document), observations },
      null,
      2,
    ),
  );
}

async function inspectHeaderControls(page: Page, projectId: string) {
  const source = await saved(page, projectId);
  const header = page.locator('.robotics-unified-header');
  const group = header.locator('.robotics-run-bar');
  const identity = await group.elementHandle();
  const stage = await page.locator('.workbench-canvas').elementHandle();
  const code = page.locator('.robotics-program-shell textarea[aria-label="Код Arduino C++"]');
  await page.getByRole('tab', { name: 'Код', exact: true }).click();
  const codeIdentity = await code.elementHandle();
  if (!identity || !stage || !codeIdentity) throw new Error('Missing real shared header/editors');
  const pose = () =>
    page
      .getByTestId('robotics-field-spatial')
      .evaluate((element) =>
        ['data-x-meters', 'data-y-meters', 'data-heading-radians'].map((key) =>
          element.getAttribute(key),
        ),
      );
  const clock = () => page.getByTestId('robotics-time').getAttribute('data-microseconds');
  const measurements: unknown[] = [];
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await group.getByRole('button', { name: 'Запустить', exact: true }).click();
    await expect
      .poll(async () => Number(await clock()), { timeout: 60_000 })
      .toBeGreaterThan(100_000);
    await group.getByRole('button', { name: 'Пауза', exact: true }).click();
    await expect(group.getByRole('button', { name: 'Продолжить', exact: true })).toBeEnabled();
    const paused = await clock();
    const pausedPose = await pose();
    const views: unknown[] = [];
    for (const tab of ['Поле', 'Робот', 'Электроника', 'Код']) {
      await page.getByRole('tab', { name: tab, exact: true }).click();
      await expect(page.locator('.robotics-run-bar')).toHaveCount(1);
      await expect(page.getByTestId('robotics-time')).toHaveCount(1);
      await expect(group).toBeVisible();
      expect(await group.evaluate((element, first) => element === first, identity)).toBe(true);
      expect(
        await page
          .locator('.workbench-canvas')
          .evaluate((element, first) => element === first, stage),
      ).toBe(true);
      expect(await code.evaluate((element, first) => element === first, codeIdentity)).toBe(true);
      expect(await clock()).toBe(paused);
      expect(await pose()).toEqual(pausedPose);
      const geometry = await group.evaluate((element) => {
        const header = element.closest('header')!;
        const bounds = header.getBoundingClientRect();
        const workspace = header
          .parentElement!.querySelector('.robotics-workspace')!
          .getBoundingClientRect();
        const controls = [
          element.querySelector('.workbench-simulation-clock-button')!,
          ...element.querySelectorAll('.robotics-run-buttons button'),
        ];
        const rects = controls.map((control) => control.getBoundingClientRect());
        const other = [
          ...header.querySelectorAll(
            '.robotics-header-save, .robotics-header-brand-zone, .robotics-header-controls',
          ),
        ].map((node) => node.getBoundingClientRect());
        const children = [...other, element.getBoundingClientRect()];
        const overlaps = (a: DOMRect, b: DOMRect) =>
          Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
          Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
        return {
          header: bounds.toJSON(),
          workspace: workspace.toJSON(),
          children: children.map((rect) => rect.toJSON()),
          childrenContained: children.every(
            (rect) =>
              rect.left >= bounds.left &&
              rect.right <= bounds.right + 1 &&
              rect.top >= bounds.top &&
              rect.bottom <= bounds.bottom + 1,
          ),
          controls: rects.map((rect) => rect.toJSON()),
          contained: rects.every(
            (rect) =>
              rect.width > 0 &&
              rect.height > 0 &&
              rect.left >= bounds.left &&
              rect.right <= bounds.right + 1 &&
              rect.top >= bounds.top &&
              rect.bottom <= bounds.bottom + 1,
          ),
          reachable: controls.every((control, i) => {
            const rect = rects[i]!;
            const hit = document.elementFromPoint(
              rect.x + rect.width / 2,
              rect.y + rect.height / 2,
            );
            return hit !== null && control.contains(hit);
          }),
          separate: rects.every(
            (rect, i) =>
              !rects.some((other, j) => i !== j && overlaps(rect, other)) &&
              !other.some((other) => overlaps(rect, other)),
          ),
        };
      });
      expect(geometry.contained).toBe(true);
      expect(geometry.reachable).toBe(true);
      expect(geometry.separate).toBe(true);
      expect(geometry.childrenContained).toBe(true);
      expect(geometry.workspace.top).toBeGreaterThanOrEqual(geometry.header.bottom);
      if (width === 320)
        for (const bounds of geometry.controls) {
          expect(bounds.width).toBeGreaterThanOrEqual(44);
          expect(bounds.height).toBeGreaterThanOrEqual(44);
        }
      await noOverflow(page);
      if (tab === 'Поле') {
        const close = page.getByRole('button', { name: 'Закрыть панель поля', exact: true });
        if (await close.isVisible()) {
          await close.click();
          await expect(page.locator('.robotics-field-catalog-toggle')).toHaveAttribute(
            'aria-expanded',
            'false',
          );
        }
        await fieldPrimaryButton(page, 'Сбоку').click();
        await expect(page.getByTestId('robotics-field-spatial')).toHaveAttribute(
          'data-field-view',
          'side',
        );
        await fieldPrimaryButton(page, 'Сверху').click();
        await expect(page.getByTestId('robotics-field-spatial')).toHaveAttribute(
          'data-field-view',
          'top',
        );
        expect(await clock()).toBe(paused);
        expect(await pose()).toEqual(pausedPose);
      }
      if (tab === 'Код') {
        const board = page.locator('.robotics-program-shell .arduino-board-select');
        await expect(board).toHaveValue(source.draft.document.world.bindings.boardId);
        await expect(board).toHaveAttribute('data-single', 'true');
        await expect(board).toBeHidden();
        for (const control of [
          page.getByRole('button', { name: 'Arduino', exact: true }),
          page.locator('.arduino-mode-menu > summary'),
          page.getByRole('button', {
            name:
              width === 320
                ? 'Проверить совместимость кода с симулятором (не компиляция)'
                : 'Проверить код',
            exact: true,
          }),
          page.getByRole('button', { name: 'Скачать .ino', exact: true }),
          page.locator('.robotics-code-extras > summary'),
        ])
          await visibleControl(page, control);
      }
      views.push({ tab, ...geometry, time: await clock(), pose: await pose() });
      await page.screenshot({
        path: `${EVIDENCE}/header-controls-${tab}-${width}.png`,
        fullPage: true,
      });
    }
    expect((await readProject(page, projectId)).draft.document).toEqual(source.draft.document);
    await group.getByRole('button', { name: 'Продолжить', exact: true }).click();
    await expect
      .poll(async () => Number(await clock()), { timeout: 60_000 })
      .toBeGreaterThan(Number(paused));
    await group.getByRole('button', { name: 'Пауза', exact: true }).click();
    await expect(group.getByRole('button', { name: 'Продолжить', exact: true })).toBeEnabled();
    const resumed = await clock();
    await group.getByRole('button', { name: 'Сбросить', exact: true }).click();
    await expect(page.getByTestId('robotics-time')).toHaveAttribute('data-microseconds', '0');
    await expect(group.getByRole('button', { name: 'Запустить', exact: true })).toBeEnabled();
    await expect(group.getByRole('button', { name: 'Пауза', exact: true })).toBeDisabled();
    expect((await readProject(page, projectId)).draft.document).toEqual(source.draft.document);
    const initial = source.draft.document.world.initialPose;
    expect(await pose()).toEqual([
      String(initial.xMeters),
      String(initial.yMeters),
      String(initial.headingRadians),
    ]);
    measurements.push({
      width,
      paused,
      resumed,
      resetTime: await clock(),
      resetPose: await pose(),
      views,
    });
  }
  writeFileSync(
    `${EVIDENCE}/header-controls.json`,
    JSON.stringify(
      { projectId, sourceDigest: digest(source.draft.document), measurements },
      null,
      2,
    ),
  );
}

test('Robotics uses account projects, the main portal and an immutable publication for a second user', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  mkdirSync(EVIDENCE, { recursive: true });
  const failures = [
    collectBrowserFailures(page, { allowAnonymousSessionProbe: true, allowAdminAccessProbe: true }),
  ];
  const contexts: BrowserContext[] = [];
  const serverWrites: { method: string; path: string; status: number }[] = [];
  const observe = (target: Page): void => {
    target.on('response', (response) => {
      const path = new URL(response.url()).pathname;
      if (
        /^\/api\/projects(?:\/|$)/.test(path) &&
        ['POST', 'PUT', 'PATCH'].includes(response.request().method())
      )
        serverWrites.push({ method: response.request().method(), path, status: response.status() });
    });
    target.on('dialog', (dialog) => {
      void dialog.accept();
    });
  };
  observe(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const credentials = await register(page, 'Автор робототехники');
  const title = `Робот для исследования движения, датчика расстояния и собственного высокого поля — ${randomUUID().slice(0, 8)}`;

  await page.locator('.portal-header .portal-quick-create > summary').click();
  const createdResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/projects' &&
      response.request().method() === 'POST',
  );
  await page
    .locator('.portal-header .portal-create-options')
    .getByRole('button', { name: /^Робототехника/ })
    .click();
  const created = await createdResponse;
  expect(created.status()).toBe(201);
  const projectId = (await created.json()).project.id as string;
  await expect(page).toHaveURL(new RegExp(`${projectId}.*module=robotics`));
  await expect(page.getByTestId('robotics-account-editor')).toBeVisible({ timeout: 15_000 });
  await selectArduinoProjectMode(page);
  await expect(page.getByRole('tab', { name: 'Поле', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.getByRole('textbox', { name: 'Название проекта', exact: true }).fill(title);
  await page.getByRole('textbox', { name: 'Название проекта', exact: true }).press('Tab');
  const initial = await saved(page, projectId);
  expect(initial.project.moduleKey).toBe('robotics');
  expect(initial.draft.document.schemaVersion).toBe(3);
  const initialUno = initial.draft.document.circuit.components.find((part) => part.id === 'uno')!;
  expect(initialUno.stateProperties?.['arduinoCodeMode']).toBe('blocks');
  expect(String(initialUno.stateProperties?.['arduinoWorkspace'])).toContain('blocks');

  expect(initial.draft.document.world.field.obstacles).toEqual([]);
  await fieldPrimaryButton(page, 'Сверху').click();
  await numberField(page, 'Высота поля', 2.4);
  await numberField(page, 'Ширина поля', 0.8);
  await numberField(page, 'Шаг сетки', 0.2);
  for (const tool of ['Стена', 'Мяч', 'Зона']) {
    await showObjectCatalog(page, tool === 'Зона' ? 'Трасса' : 'Предметы');
    await page
      .getByTestId('robotics-field-palette')
      .getByRole('button', { name: tool, exact: true })
      .click();
    await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  }
  await page.getByRole('tab', { name: 'Робот', exact: true }).click();
  // Assembly inputs use millimetres; the saved document and publication use metres.
  await openArduinoBindings(page);
  await numberField(page, 'Длина корпуса', 180);
  await inspectRobotConstruction(page, projectId);
  await page.getByRole('tab', { name: 'Электроника', exact: true }).click();
  await expect(
    page.locator('.workbench-canvas [data-testid="schematic-component"][data-component-id="uno"]'),
  ).toBeVisible();
  await page.getByRole('tab', { name: 'Код', exact: true }).click();
  await expect(page.getByTestId('arduino-block-workspace')).toBeVisible();
  await page.locator('.robotics-code-extras > summary').click();
  await page
    .getByRole('combobox', { name: 'Пример программы', exact: true })
    .selectOption('turn-left');
  const blocksSaved = await saved(page, projectId);
  const blockProgram = blocksSaved.draft.document.circuit.components.find(
    (part) => part.id === 'uno',
  )!.stateProperties!;
  expect(blockProgram['arduinoCodeMode']).toBe('blocks');
  expect(blockProgram['arduinoWorkspace']).not.toBe(
    initialUno.stateProperties?.['arduinoWorkspace'],
  );

  // Navigation through the common header must retain the actual Blockly DOM
  // and its already-saved workspace, before changing editing modes below.
  if ((await page.locator('.robotics-code-extras').getAttribute('open')) !== null)
    await page.locator('.robotics-code-extras > summary').click();
  const blockWorkspace = page.getByTestId('arduino-block-workspace');
  const blockIdentity = await blockWorkspace.elementHandle();
  if (!blockIdentity) throw new Error('Actual Blockly workspace missing');
  for (const tab of ['Поле', 'Робот', 'Электроника', 'Код']) {
    await page.getByRole('tab', { name: tab, exact: true }).click();
    expect(
      await blockWorkspace.evaluate((element, first) => element === first, blockIdentity),
    ).toBe(true);
    expect((await readProject(page, projectId)).draft.document).toEqual(blocksSaved.draft.document);
  }

  await page.locator('.arduino-mode-menu > summary').click();
  await page.getByRole('button', { name: 'Текст', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Продолжить?', exact: true })
    .getByRole('button', { name: 'Продолжить', exact: true })
    .click();
  const code = page.getByRole('textbox', { name: 'Код Arduino C++', exact: true });
  const source = `// ${PRIVATE_SOURCE}\n${await code.inputValue()}`;
  await code.fill(source);
  const confirmed = await saved(page, projectId);
  expect(confirmed.project.title).toBe(title);
  expect(confirmed.draft.document.world.field).toMatchObject({
    widthMeters: 0.8,
    heightMeters: 2.4,
    gridMeters: 0.2,
  });
  expect(confirmed.draft.document.world.field.obstacles).toHaveLength(1);
  expect(confirmed.draft.document.world.field.balls).toHaveLength(1);
  expect(confirmed.draft.document.world.field.floorMarks).toHaveLength(1);
  expect(confirmed.draft.document.world.robot.bodyLengthMeters).toBe(0.18);
  expect(
    confirmed.draft.document.circuit.components.find((part) => part.id === 'uno')!
      .stateProperties?.['arduinoSource'],
  ).toBe(source);
  expect(confirmed.draft.document.circuit.simulation.running).toBe(false);

  await page.getByRole('tab', { name: 'Поле', exact: true }).click();
  await page.getByRole('button', { name: 'Запустить', exact: true }).click();
  await expect
    .poll(
      async () => Number(await page.getByTestId('robotics-time').getAttribute('data-microseconds')),
      { timeout: 60_000 },
    )
    .toBeGreaterThan(200_000);
  const duringRun = await saved(page, projectId);
  expect(duringRun.draft).toEqual(confirmed.draft);
  await page.getByRole('tab', { name: 'Робот', exact: true }).click();
  await openArduinoBindings(page);
  await expect(page.getByRole('spinbutton', { name: 'Длина корпуса', exact: true })).toBeDisabled();
  await expect(
    page
      .locator('#robotics-panel-robot')
      .getByRole('combobox', { name: 'Левый мотор', exact: true }),
  ).toBeDisabled();
  await page.getByRole('button', { name: 'Пауза', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Продолжить', exact: true })).toBeEnabled();
  const pausedTime = await page.getByTestId('robotics-time').getAttribute('data-microseconds');
  await page.getByRole('tab', { name: 'Поле', exact: true }).click();
  const fieldPose = await page
    .getByTestId('robotics-field-spatial')
    .evaluate((element) =>
      ['data-x-meters', 'data-y-meters', 'data-heading-radians'].map((key) =>
        element.getAttribute(key),
      ),
    );
  for (const tab of ['Электроника', 'Код', 'Робот', 'Поле']) {
    await page.getByRole('tab', { name: tab, exact: true }).click();
    expect(await page.getByTestId('robotics-time').getAttribute('data-microseconds')).toBe(
      pausedTime,
    );
    if (tab === 'Код') await expect(code).toHaveValue(source);
  }
  expect(
    await page
      .getByTestId('robotics-field-spatial')
      .evaluate((element) =>
        ['data-x-meters', 'data-y-meters', 'data-heading-radians'].map((key) =>
          element.getAttribute(key),
        ),
      ),
  ).toEqual(fieldPose);
  expect((await saved(page, projectId)).draft.document).toEqual(confirmed.draft.document);
  await page.getByRole('button', { name: 'Остановить', exact: true }).click();

  await inspectHeaderControls(page, projectId);

  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await page.getByRole('tab', { name: 'Поле', exact: true }).click();
    await noOverflow(page);
    for (const label of ['Поле', 'Робот', 'Электроника', 'Код'])
      await visibleControl(page, page.getByRole('tab', { name: label, exact: true }));
    await visibleControl(page, page.getByRole('button', { name: 'Сохранить', exact: true }));
    for (const label of ['Публикация', 'Аккаунт'] as const) await roboticsHeaderAction(page, label);
    await page.screenshot({ path: `${EVIDENCE}/editor-field-${width}.png`, fullPage: true });
    await page.getByRole('tab', { name: 'Код', exact: true }).click();
    await expect(code).toBeVisible();
    await expect(code).toHaveValue(source);
    await noOverflow(page);
    await page.screenshot({ path: `${EVIDENCE}/editor-program-${width}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await roboticsHeaderAction(page, 'Главная', true);
  await expect(page).toHaveURL(/#\/home$/);
  await expect(page.getByRole('heading', { name: 'Робототехника', exact: true })).toBeVisible();
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await cardPreview(page, title);
    await noOverflow(page);
    await page.screenshot({ path: `${EVIDENCE}/home-${width}.png`, fullPage: true });
  }
  await openPortalSection(page, 'Проекты');
  await page.getByRole('tab', { name: 'Виртуальная робототехника', exact: true }).click();
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await cardPreview(page, title);
    await noOverflow(page);
    await page.screenshot({ path: `${EVIDENCE}/my-projects-${width}.png`, fullPage: true });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAccountMenu(page);
  await accountMenu(page).getByRole('button', { name: 'Выход', exact: true }).click();
  await expect(page.locator('.public-home-header-actions')).toBeVisible();

  try {
    // A fresh context has no cookies/localStorage from the authoring device.
    const secondDevice = await browser.newContext({
      baseURL: origin(page),
      viewport: { width: 1440, height: 900 },
    });
    await isolateExternalLogin(secondDevice);
    contexts.push(secondDevice);
    expect((await secondDevice.storageState()).origins).toEqual([]);
    const restored = await secondDevice.newPage();
    failures.push(
      collectBrowserFailures(restored, {
        allowAnonymousSessionProbe: true,
        allowAdminAccessProbe: true,
      }),
    );
    observe(restored);
    await login(restored, credentials);
    await openPortalSection(restored, 'Проекты');
    await (
      await cardPreview(restored, title)
    )
      .getByRole('link', { name: title, exact: true })
      .click();
    await expect(restored.getByTestId('robotics-account-editor')).toBeVisible();
    const reopened = await readProject(restored, projectId);
    expect(reopened.draft.document).toEqual(confirmed.draft.document);
    expect(reopened.draft.revision).toBe(confirmed.draft.revision);
    await restored.getByRole('tab', { name: 'Робот', exact: true }).click();
    await openArduinoBindings(restored);
    const restoredRobot = restored.locator('.studio-assembly-stage > canvas');
    await expect(restoredRobot).toHaveAttribute('data-assembly-ready', 'true');
    await expect
      .poll(async () => Number(await restoredRobot.getAttribute('data-wheel-track-meters')))
      .toBeCloseTo(confirmed.draft.document.world.robot.wheelTrackMeters, 7);
    await expect(
      restored.getByRole('spinbutton', { name: 'Длина корпуса', exact: true }),
    ).toHaveValue('180');
    await restored.screenshot({
      path: `${EVIDENCE}/robot-visual-restored-1440.png`,
      fullPage: true,
    });
    await restored.getByRole('tab', { name: 'Код', exact: true }).click();
    await expect(
      restored.getByRole('textbox', { name: 'Код Arduino C++', exact: true }),
    ).toHaveValue(source);
    await restored.getByRole('tab', { name: 'Поле', exact: true }).click();
    await openPrecisionField(restored);
    await openFieldSettings(restored);
    await expect(
      restored.getByRole('spinbutton', { name: 'Высота поля', exact: true }),
    ).toHaveValue('2.4');
    await roboticsHeaderAction(restored, 'Публикация', true);
    const publicationDialog = restored.getByRole('dialog', {
      name: 'Публикация проекта',
      exact: true,
    });
    await expect(publicationDialog).toBeVisible();
    await publicationDialog
      .getByLabel('Описание проекта', { exact: true })
      .fill('Собственное высокое поле, стена, мяч, разметка и конструкция робота.');
    await publicationDialog.getByTestId('publication-publish').click();
    await expect(publicationDialog.getByTestId('publication-status')).toContainText('Опубликовано');
    for (const width of WIDTHS) {
      await restored.setViewportSize({ width, height: 900 });
      await noOverflow(restored);
      await publicationDialog.screenshot({ path: `${EVIDENCE}/publication-${width}.png` });
    }
    const statusResponse = await restored.request.get(`/api/projects/${projectId}/publication`);
    expect(statusResponse.status()).toBe(200);
    const publicationRecord = record(record(await statusResponse.json()).publication);
    const publication = {
      publicationId: responseString(publicationRecord.publicationId),
      revisionId: responseString(publicationRecord.revisionId),
      revisionNo: responseRevision(publicationRecord.revisionNo),
      state: responseString(publicationRecord.state),
    };
    expect(publication.state).toBe('public');
    await publicationDialog
      .locator('.project-properties-head')
      .getByRole('button', { name: 'Закрыть', exact: true })
      .click();

    const otherAccount = await browser.newContext({
      baseURL: origin(restored),
      viewport: { width: 1440, height: 900 },
    });
    await isolateExternalLogin(otherAccount);
    contexts.push(otherAccount);
    const viewer = await otherAccount.newPage();
    failures.push(
      collectBrowserFailures(viewer, {
        allowAnonymousSessionProbe: true,
        allowAdminAccessProbe: true,
      }),
    );
    observe(viewer);
    await register(viewer, 'Читатель робототехники');
    await portalTopBar(viewer).getByRole('link', { name: 'Проекты', exact: true }).click();
    await viewer
      .getByRole('group', { name: 'Среда проекта' })
      .getByRole('button', { name: 'Робототехника', exact: true })
      .click();
    await viewer.getByRole('searchbox', { name: 'Поиск по названию и описанию' }).fill(title);
    await viewer.getByRole('button', { name: 'Найти', exact: true }).click();
    await expect(viewer).toHaveURL(/module=robotics/);
    const publicCard = viewer.getByTestId('public-project-card').filter({ hasText: title });
    await expect(publicCard).toBeVisible();
    await viewer.screenshot({ path: `${EVIDENCE}/community-1440.png`, fullPage: true });
    await publicCard.getByRole('link', { name: `Открыть проект «${title}»`, exact: true }).click();
    const publicView = viewer.getByTestId('public-robotics-viewer');
    await expect(publicView).toBeVisible();
    await expect(publicView).toHaveAttribute(
      'data-revision-number',
      String(publication.revisionNo),
    );
    const publicResponse = await viewer.request.get(
      `/api/public-projects/${publication.publicationId}`,
    );
    expect(publicResponse.status()).toBe(200);
    const publicMetadata = record(record(await publicResponse.json()).publication);
    expect(publicMetadata.capabilities).toMatchObject({ canCopy: false, downloadFormats: [] });
    const artifactPath = `/api/public-projects/${publication.publicationId}/artifact?revisionId=${publication.revisionId}`;
    const artifactResponse = await viewer.request.get(artifactPath);
    expect(artifactResponse.status()).toBe(200);
    const artifact = (await artifactResponse.json()).artifact as PublicRoboticsArtifactV6;
    expect(artifact).toMatchObject({
      schemaVersion: 6,
      viewerFamily: 'robotics',
      capabilities: { readOnly: true, download: false },
      world: {
        field: { widthMeters: 0.8, heightMeters: 2.4 },
        robot: { bodyLengthMeters: 0.18 },
        initialPose: confirmed.draft.document.world.initialPose,
      },
    });
    expect(JSON.stringify(artifact)).not.toMatch(
      /arduinoSource|arduinoWorkspace|bindings|circuit|ROBOTICS_PRIVATE_PROGRAM/,
    );
    expect((await viewer.request.get(`/api/projects/${projectId}`)).status()).toBe(404);
    const ownerRoute = await viewer.request.get(
      `/api/public-projects/${publication.publicationId}/editor`,
    );
    expect(ownerRoute.status()).toBe(200);
    expect(await ownerRoute.json()).toEqual({ editor: null });

    const gridControl = publicView.getByRole('checkbox', { name: 'Сетка', exact: true });
    for (const width of WIDTHS) {
      await viewer.setViewportSize({ width, height: 900 });
      await noOverflow(viewer);
      await publicView.getByRole('button', { name: 'Поле', exact: true }).click();
      await expect(gridControl).toBeEnabled();
      await expect(gridControl).toBeChecked();
      await gridControlGeometry(gridControl);
      if (width === WIDTHS[0]) {
        await gridControl.focus();
        await expect(gridControl).toBeFocused();
        await gridControl.press('Space');
        await expect(gridControl).not.toBeChecked();
        await gridControl.press('Space');
        await expect(gridControl).toBeChecked();
      }
      await publicView.getByRole('button', { name: 'Приблизить поле', exact: true }).click();
      await expect(publicView.getByLabel('Текущий масштаб')).toHaveText('125%');
      await publicView.getByRole('button', { name: 'Показать целиком', exact: true }).click();
      await expect(publicView.getByLabel('Текущий масштаб')).toHaveText('100%');
      await expect(viewer.getByTestId('public-robotics-field')).toHaveAttribute(
        'preserveAspectRatio',
        'xMidYMid meet',
      );
      await viewer.screenshot({ path: `${EVIDENCE}/viewer-field-${width}.png`, fullPage: true });
      await publicView.getByRole('button', { name: 'Конструкция', exact: true }).click();
      await expect(gridControl).toBeDisabled();
      await expect(gridControl).toBeChecked();
      await gridControlGeometry(gridControl);
      await noOverflow(viewer);
      await viewer.screenshot({ path: `${EVIDENCE}/viewer-assembly-${width}.png`, fullPage: true });
    }
    // Updating the private project must leave the already published revision frozen.
    await restored.setViewportSize({ width: 1440, height: 900 });
    await restored.getByRole('tab', { name: 'Поле', exact: true }).click();
    await numberField(restored, 'Шаг сетки', 0.1);
    const changed = await saved(restored, projectId);
    expect(changed.draft.revision).toBeGreaterThan(confirmed.draft.revision);
    await viewer.reload();
    await expect(publicView).toHaveAttribute(
      'data-revision-number',
      String(publication.revisionNo),
    );
    const unchanged = await viewer.request.get(artifactPath);
    expect(unchanged.status()).toBe(200);
    expect((await unchanged.json()).artifact).toEqual(artifact);
    expect(
      serverWrites.some(
        (write) => write.path === `/api/projects/${projectId}/draft` && write.status === 200,
      ),
    ).toBe(true);
    expect(
      serverWrites.some(
        (write) => write.path === `/api/projects/${projectId}/publication` && write.status === 200,
      ),
    ).toBe(true);
    for (const failure of failures) failure.assertEmpty();
    writeFileSync(
      `${EVIDENCE}/lifecycle.json`,
      JSON.stringify(
        {
          projectId,
          revisionBeforePublication: confirmed.draft.revision,
          revisionAfterPrivateEdit: changed.draft.revision,
          publicationId: publication.publicationId,
          publicationRevisionId: publication.revisionId,
          sourceDigest: digest(confirmed.draft.document),
          artifactDigest: digest(artifact),
          freshBrowserContextRestored: true,
          secondAccountPrivateAccess: 404,
          viewportWidths: WIDTHS,
          serverWrites,
        },
        null,
        2,
      ),
    );
  } finally {
    for (const context of contexts) await context.close();
  }
});

test('FIELD v3 authors tiled tracks and real objects, runs Arduino contacts, and publishes frozen v6 geometry', async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  mkdirSync(EVIDENCE, { recursive: true });
  const failures = [
    collectBrowserFailures(page, { allowAnonymousSessionProbe: true, allowAdminAccessProbe: true }),
  ];
  const contexts: BrowserContext[] = [];
  page.on('dialog', (dialog) => {
    void dialog.accept();
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  const credentials = await register(page, 'Автор исследования физики поля');
  const title = `Плитки 30 см, банка, мяч и брусок — ${randomUUID().slice(0, 8)}`;
  await page.locator('.portal-header .portal-quick-create > summary').click();
  const createdResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/projects' &&
      response.request().method() === 'POST',
  );
  await page
    .locator('.portal-header .portal-create-options')
    .getByRole('button', { name: /^Робототехника/ })
    .click();
  const created = await createdResponse;
  expect(created.status()).toBe(201);
  const projectId = (await created.json()).project.id as string;
  await expect(page.getByTestId('robotics-account-editor')).toBeVisible({ timeout: 15_000 });
  await selectArduinoProjectMode(page);
  await page.getByRole('textbox', { name: 'Название проекта', exact: true }).fill(title);
  await page.getByRole('textbox', { name: 'Название проекта', exact: true }).press('Tab');
  const initial = await readProject(page, projectId);
  expect(initial.draft.document.schemaVersion).toBe(3);
  expect(initial.draft.document.world.physicsProfile).toBe('rigid-body-3d-v1');
  await openFieldSettings(page);
  const physicsMode = page.getByRole('combobox', { name: 'Режим физики', exact: true });
  await expect(physicsMode).toHaveValue('spatial');
  // Exercise the previous profile explicitly, including its Arduino contact and reload contract.
  await physicsMode.selectOption('dynamic');
  await expect(physicsMode).toHaveValue('dynamic');
  expect((await saved(page, projectId)).draft.document.world.physicsProfile).toBe(
    'rigid-body-2d-v1',
  );
  expect(initial.draft.document.world.field.obstacles).toEqual([]);
  await fieldPrimaryButton(page, 'Сверху').click();
  await page
    .locator('summary')
    .filter({ hasText: /^Плитки и размер поля$/ })
    .click();
  const columnsInput = page.getByRole('spinbutton', { name: 'Плиток по ширине', exact: true });
  await columnsInput.fill('4.5');
  await columnsInput.press('Tab');
  await expect(columnsInput).toHaveAttribute('aria-invalid', 'true');
  await expect(
    page.getByRole('button', { name: 'Применить размер по плиткам', exact: true }),
  ).toBeDisabled();
  await columnsInput.focus();
  await columnsInput.press('Escape');
  await numberField(page, 'Плиток по ширине', 4);
  await numberField(page, 'Плиток по высоте', 6);
  await page.getByRole('button', { name: 'Применить размер по плиткам', exact: true }).click();
  await numberField(page, 'Шаг сетки', 0.1);
  await page
    .getByRole('combobox', { name: 'Точность расчёта', exact: true })
    .selectOption('precise');
  await page.getByRole('combobox', { name: 'Покрытие поля', exact: true }).selectOption('carpet');
  const tiled = await saved(page, projectId);
  expect(tiled.draft.document.world.field).toMatchObject({
    widthMeters: 1.2,
    heightMeters: 1.8,
    gridMeters: 0.1,
    tiles: { enabled: true, sizeMeters: 0.3 },
    surface: 'carpet',
  });
  expect(tiled.draft.document.world.physics?.accuracy).toBe('precise');
  await page.getByRole('combobox', { name: 'Покрытие поля', exact: true }).selectOption('wood');

  await fieldToolbar(page)
    .getByRole('button', { name: 'Показать поле целиком', exact: true })
    .click();
  const add = async (label: string) => {
    await showObjectCatalog(page, label === 'Линия' || label === 'Кривая' ? 'Трасса' : 'Предметы');
    await page
      .getByTestId('robotics-field-palette')
      .getByRole('button', { name: label, exact: true })
      .click();
    // Lines and curves are drawn directly on the SVG canvas, not inserted
    // through the ordinary object "Добавить" button.
    if (label === 'Линия' || label === 'Кривая') {
      const canvas = page.locator('.robotics-field-canvas svg.robotics-field');
      const widthMeters = tiled.draft.document.world.field.widthMeters;
      const heightMeters = tiled.draft.document.world.field.heightMeters;
      // Use the actual scene transformation, not a fraction of an SVG box
      // containing padding, letterboxing and scroll offsets.
      const click = async (x: number, y: number, button: 'left' | 'right' = 'left') => {
        const target = await canvas.evaluate(
          (svg, { x, y, widthMeters, heightMeters }) => {
            if (!(svg instanceof SVGSVGElement)) {
              throw new Error('Field canvas must be an SVGSVGElement.');
            }
            const matrix = svg.getScreenCTM();
            if (!matrix) throw new Error('Field SVG screen transform is unavailable.');
            const point = svg.createSVGPoint();
            point.x = x * widthMeters * 1000;
            point.y = (1 - y) * heightMeters * 1000;
            const screen = point.matrixTransform(matrix);
            const hit = document.elementFromPoint(screen.x, screen.y);
            return {
              x: screen.x,
              y: screen.y,
              onField: hit === svg || (hit !== null && svg.contains(hit)),
              hitTag: hit?.tagName ?? null,
            };
          },
          { x, y, widthMeters, heightMeters },
        );
        if (!target.onField)
          throw new Error('Vector click was outside visible canvas: ' + JSON.stringify(target));
        await page.mouse.click(target.x, target.y, { button });
      };
      if (label === 'Линия') {
        const before = await page
          .locator('#robotics-panel-field [data-object-kind="line"]')
          .count();
        await click(0.18, 0.74);
        await click(0.47, 0.74);
        await click(0.47, 0.74, 'right'); // finish the authored polyline
        await expect(page.locator('#robotics-panel-field [data-object-kind="line"]')).toHaveCount(
          before + 1,
        );
      } else {
        const before = await page
          .locator('#robotics-panel-field [data-object-kind="curve"]')
          .count();
        await click(0.2, 0.48); // start
        await click(0.35, 0.37); // Bézier control
        await click(0.52, 0.48); // end
        await expect(page.locator('#robotics-panel-field [data-object-kind="curve"]')).toHaveCount(
          before + 1,
        );
      }
      await expect(
        page.getByRole('dialog', { name: 'Параметры выбранного объекта' }),
      ).toBeVisible();
      return;
    }
    await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  };
  const nameObject = async (label: string) => {
    await page.getByRole('textbox', { name: 'Название предмета', exact: true }).fill(label);
    await page.getByRole('textbox', { name: 'Название предмета', exact: true }).press('Tab');
  };
  await add('Мяч');
  await numberField(page, 'X мяча', 0.82);
  await numberField(page, 'Y мяча', 0.9);
  await add('Банка');
  await numberField(page, 'X банки', 0.99);
  await numberField(page, 'Y банки', 0.9);
  await numberField(page, 'Масса банки', 0.06);
  const longLabel = 'Металлическая банка для опыта со столкновением и сопротивлением покрытия поля';
  await nameObject(longLabel);
  await add('Брусок');
  await numberField(page, 'X бруска', 0.9);
  await numberField(page, 'Y бруска', 1.3);
  await numberField(page, 'Угол предмета', 30);
  await add('Линия');
  await numberField(page, 'Начало линии X', 0.15);
  await numberField(page, 'Начало линии Y', 0.3);
  await numberField(page, 'Конец линии X', 1.05);
  await numberField(page, 'Конец линии Y', 0.3);
  await add('Кривая');
  await numberField(page, 'Начало линии Y', 1.2);
  await numberField(page, 'Конец линии Y', 1.5);
  await numberField(page, 'Изгиб Y', 1.2);

  for (const [kind, label, x, y] of [
    ['straight', 'Прямая', 0.15, 0.15],
    ['turn', 'Поворот', 0.45, 0.15],
    ['t-junction', 'Т-развилка', 0.75, 0.15],
  ] as const) {
    await showObjectCatalog(page, 'Трасса');
    await page
      .getByTestId('robotics-field-palette')
      .getByRole('button', { name: label, exact: true })
      .click();
    await expect(page.getByRole('combobox', { name: 'Штамп трассы', exact: true })).toHaveValue(
      kind,
    );
    await page.getByRole('button', { name: 'Добавить', exact: true }).click();
    await numberField(page, 'Центр штампа X', x);
    await numberField(page, 'Центр штампа Y', y);
  }
  const beforeCross = await saved(page, projectId);
  await showObjectCatalog(page, 'Трасса');
  await page
    .getByTestId('robotics-field-palette')
    .getByRole('button', { name: 'Перекрёсток', exact: true })
    .click();
  await expect(page.getByRole('combobox', { name: 'Штамп трассы', exact: true })).toHaveValue(
    'cross',
  );
  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  const withCross = await saved(page, projectId);
  expect(withCross.draft.document.world.field.floorMarks).toHaveLength(
    beforeCross.draft.document.world.field.floorMarks.length + 2,
  );
  await page.getByRole('button', { name: 'Отменить', exact: true }).click();
  expect((await saved(page, projectId)).draft.document.world).toEqual(
    beforeCross.draft.document.world,
  );
  await page.getByRole('button', { name: 'Повторить', exact: true }).click();
  expect((await saved(page, projectId)).draft.document.world).toEqual(
    withCross.draft.document.world,
  );
  await numberField(page, 'Центр штампа X', 0.75);
  await numberField(page, 'Центр штампа Y', 0.45);
  await nameObject('Перекрёсток 30 см');
  const beforeRotation = await saved(page, projectId);
  const cross = beforeRotation.draft.document.world.field.floorMarks.find(
    (mark) => mark.label === 'Перекрёсток 30 см',
  )!;
  expect(cross.groupId).toBeTruthy();
  const crossMembers = (source: RoboticsProject) =>
    source.world.field.floorMarks.filter((mark) => mark.groupId === cross.groupId);
  await page.getByRole('button', { name: 'Повернуть на 90°', exact: true }).click();
  const rotated = await saved(page, projectId);
  expect(crossMembers(rotated.draft.document)).toHaveLength(2);
  expect(crossMembers(rotated.draft.document)).not.toEqual(
    crossMembers(beforeRotation.draft.document),
  );
  for (const mark of crossMembers(rotated.draft.document)) {
    expect(mark.groupPivot).toEqual(cross.groupPivot);
    expect(mark.tileWidthMeters).toBe(0.3);
    expect(mark.tileDepthMeters).toBe(0.3);
    expect(mark.tileHeadingRadians).toBeCloseTo(Math.PI / 2, 9);
  }
  await page.getByRole('button', { name: 'Дублировать предмет', exact: true }).click();
  const duplicated = await saved(page, projectId);
  expect(duplicated.draft.document.world.field.floorMarks).toHaveLength(
    rotated.draft.document.world.field.floorMarks.length + 2,
  );
  await page.getByRole('button', { name: 'Удалить предмет', exact: true }).click();
  expect((await saved(page, projectId)).draft.document.world).toEqual(rotated.draft.document.world);
  await page.getByRole('button', { name: 'Отменить', exact: true }).click();
  expect((await saved(page, projectId)).draft.document.world).toEqual(
    duplicated.draft.document.world,
  );

  // Dragging a grouped stamp moves all members and commits one history entry.
  await selectFieldObject(page, `mark-group:${cross.groupId}`);
  const beforeDrag = await saved(page, projectId);
  await page.getByRole('checkbox', { name: 'Привязка', exact: true }).check();
  const stampShape = page
    .locator(`#robotics-panel-field [data-scene-key="mark-group:${cross.groupId}"]`)
    .first();
  const box = await stampShape.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width / 2 - 64, box!.y + box!.height / 2 - 12, { steps: 4 });
  await page.mouse.up();
  const afterDrag = await saved(page, projectId);
  const beforeMembers = crossMembers(beforeDrag.draft.document);
  const afterMembers = crossMembers(afterDrag.draft.document);
  expect(afterMembers).not.toEqual(beforeMembers);
  expect(afterMembers).toHaveLength(2);
  const dx = afterMembers[0]!.groupPivot!.xMeters - beforeMembers[0]!.groupPivot!.xMeters;
  const dy = afterMembers[0]!.groupPivot!.yMeters - beforeMembers[0]!.groupPivot!.yMeters;
  expect(dx / 0.1).toBeCloseTo(Math.round(dx / 0.1), 9);
  expect(dy / 0.1).toBeCloseTo(Math.round(dy / 0.1), 9);
  for (let index = 0; index < afterMembers.length; index++) {
    const before = beforeMembers[index]!,
      after = afterMembers[index]!;
    expect(after.groupPivot!.xMeters - before.groupPivot!.xMeters).toBeCloseTo(dx, 9);
    expect(after.groupPivot!.yMeters - before.groupPivot!.yMeters).toBeCloseTo(dy, 9);
    if (before.kind === 'line' && after.kind === 'line') {
      expect(after.start.xMeters - before.start.xMeters).toBeCloseTo(dx, 9);
      expect(after.end.yMeters - before.end.yMeters).toBeCloseTo(dy, 9);
    }
  }
  await page.getByRole('button', { name: 'Отменить', exact: true }).click();
  expect((await saved(page, projectId)).draft.document.world).toEqual(
    beforeDrag.draft.document.world,
  );
  await page.getByRole('checkbox', { name: 'Привязка', exact: true }).uncheck();

  await selectFieldObject(page, 'robot');
  await numberField(page, 'Старт Y', 0.9);
  await numberField(page, 'Направление робота', 0);
  await page.getByRole('tab', { name: 'Робот', exact: true }).click();
  await openArduinoBindings(page);
  await numberField(page, 'Датчик: вперёд от центра', 0);
  await numberField(page, 'Датчик: влево от центра', 100);
  await numberField(page, 'Направление датчика', 90);
  await page.getByRole('tab', { name: 'Код', exact: true }).click();
  await expect(page.getByTestId('arduino-block-workspace')).toBeVisible();
  await page.locator('.robotics-code-extras > summary').click();
  await page
    .getByRole('combobox', { name: 'Пример программы', exact: true })
    .selectOption('push-one-shot');
  await page.getByRole('tab', { name: 'Поле', exact: true }).click();
  const authored = await saved(page, projectId);
  const source = authored.draft.document;
  expect(source.schemaVersion).toBe(3);
  expect(source.world.physicsProfile).toBe('rigid-body-2d-v1');
  expect(source.world.field.bodies).toHaveLength(2);
  const uno = source.circuit.components.find((part) => part.id === 'uno')!;
  expect(uno.stateProperties?.['arduinoCodeMode']).toBe('blocks');
  expect(String(uno.stateProperties?.['arduinoSource'])).toMatch(/delay\(800\)/);
  expect(String(uno.stateProperties?.['arduinoWorkspace'])).toContain('blocks');
  const ballId = source.world.field.balls[0]!.id;
  const canId = source.world.field.bodies!.find((body) => body.kind === 'can')!.id;
  const observePhysics = async () => {
    const attr = async (locator: Locator, name: string) => Number(await locator.getAttribute(name));
    const ball = page.locator(`#robotics-panel-field [data-ball-id="${ballId}"]`);
    const can = page.locator(`#robotics-panel-field [data-body-id="${canId}"]`);
    return {
      time: await attr(page.getByTestId('robotics-time'), 'data-microseconds'),
      leftRpm: await attr(page.getByTestId('robotics-left-rpm'), 'data-rpm'),
      rightRpm: await attr(page.getByTestId('robotics-right-rpm'), 'data-rpm'),
      robotX: await attr(page.getByTestId('robotics-robot'), 'data-x-meters'),
      ballX: await attr(ball, 'data-x-meters'),
      ballY: await attr(ball, 'data-y-meters'),
      ballVx: await attr(ball, 'data-velocity-x'),
      canX: await attr(can, 'data-x-meters'),
      canY: await attr(can, 'data-y-meters'),
      canVx: await attr(can, 'data-velocity-x'),
    };
  };
  const beforeRun = await observePhysics();
  await page.screenshot({ path: `${EVIDENCE}/field-v3-before-run-1440.png`, fullPage: true });
  await page.getByRole('button', { name: 'Запустить', exact: true }).click();
  await expect
    .poll(
      async () => {
        const observed = await observePhysics();
        return observed.leftRpm > 0 && observed.rightRpm > 0;
      },
      { timeout: 60_000, intervals: [25, 50, 100] },
    )
    .toBe(true);
  const driving = await observePhysics();
  await expect
    .poll(
      async () => {
        const observed = await observePhysics();
        return observed.time > 200_000 && observed.ballX > 0.835 && observed.canX > 1.005;
      },
      { timeout: 60_000 },
    )
    .toBe(true);
  const atContact = await observePhysics();
  await page.getByRole('button', { name: 'Пауза', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Продолжить', exact: true })).toBeEnabled();
  const paused = await observePhysics();
  await page.screenshot({ path: `${EVIDENCE}/field-v3-after-contact-1440.png`, fullPage: true });
  // Sampling after real UI work verifies an acknowledged pause, with no synthetic clock advance.
  expect((await saved(page, projectId)).draft.document).toEqual(source);
  expect(await observePhysics()).toEqual(paused);
  await showObjectCatalog(page);
  await expect(
    page.getByTestId('robotics-field-palette').getByRole('button', { name: 'Банка', exact: true }),
  ).toBeDisabled();
  await page.getByRole('button', { name: 'Сбросить', exact: true }).click();
  await expect.poll(async () => (await observePhysics()).time).toBe(0);
  const reset = await observePhysics();
  expect(reset.robotX).toBe(source.world.initialPose.xMeters);
  expect(reset.ballX).toBe(0.82);
  expect(reset.canX).toBe(0.99);
  expect(reset.ballVx).toBe(0);
  expect(reset.canVx).toBe(0);
  await openFieldSettings(page);
  await page
    .getByRole('combobox', { name: 'Режим физики', exact: true })
    .selectOption('educational');
  expect((await saved(page, projectId)).draft.document.world.physicsProfile).toBe(
    'kinematic-rover-bodies-v2',
  );
  await expect(page.getByTestId('robotics-physics-mode')).toHaveText('Учебный');
  await page.getByRole('combobox', { name: 'Режим физики', exact: true }).selectOption('dynamic');
  expect((await saved(page, projectId)).draft.document).toEqual(source);

  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    const properties = page.getByRole('button', { name: 'Элементы поля', exact: true });
    if (await properties.isVisible()) {
      if ((await properties.getAttribute('aria-expanded')) !== 'true') await properties.click();
    }
    await showObjectCatalog(page);
    await noOverflow(page);
    const checkCatalogCards = async (labels: string[]) => {
      const palette = page.getByTestId('robotics-field-palette');
      for (const label of labels) {
        const card = palette.getByRole('button', { name: label, exact: true });
        await card.scrollIntoViewIfNeeded();
        await visibleControl(page, card);
        await expect(card).toBeInViewport();
      }
    };
    await checkCatalogCards(['Мяч', 'Банка', 'Брусок', 'Стена']);
    await showObjectCatalog(page, 'Трасса');
    await checkCatalogCards(['Кривая', 'Прямая', 'Поворот', 'Т-развилка', 'Перекрёсток']);
    await page.getByRole('button', { name: 'Показать поле целиком', exact: true }).click();
    for (let step = 0; step < 3; step++)
      await page.getByRole('button', { name: 'Приблизить поле', exact: true }).click();
    await expect(page.getByLabel('Масштаб поля', { exact: true })).toHaveText('100%');
    await page.getByRole('button', { name: 'Приблизить поле', exact: true }).click();
    await expect(page.getByLabel('Масштаб поля', { exact: true })).toHaveText('125%');
    await page.getByRole('button', { name: 'Показать поле целиком', exact: true }).click();
    await page.getByRole('checkbox', { name: 'Привязка', exact: true }).check();
    await page.screenshot({ path: `${EVIDENCE}/field-v3-tools-${width}.png`, fullPage: true });
    await selectFieldObject(page, `body:${canId}`);
    const name = page.getByRole('textbox', { name: 'Название предмета', exact: true });
    await name.scrollIntoViewIfNeeded();
    await expect(name).toHaveValue(longLabel);
    await noOverflow(page);
    await page.screenshot({ path: `${EVIDENCE}/field-v3-inspector-${width}.png`, fullPage: true });
    // Selecting a scene object closes the mobile catalog. Reopen settings
    // explicitly before editing field dimensions on a narrow screen.
    await openFieldSettings(page);
    const widthInput = page.getByRole('spinbutton', { name: 'Ширина поля', exact: true });
    await widthInput.fill('0.8');
    await widthInput.press('Tab');
    await expect(widthInput).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByRole('alert').first()).toBeVisible();
    await fieldErrorLeavesFocusUncovered(
      widthInput,
      page.getByRole('spinbutton', { name: 'Высота поля', exact: true }),
    );
    await noOverflow(page);
    await page.screenshot({
      path: `${EVIDENCE}/field-v3-invalid-shrink-${width}.png`,
      fullPage: true,
    });
    await widthInput.focus();
    await widthInput.press('Escape');
    if (await properties.isVisible()) {
      await expect(properties).toBeFocused();
      await expect(properties).toHaveAttribute('aria-expanded', 'false');
    }
    // The Select palette card was removed. Escape on the field canvas is
    // the supported way to return to selection mode without another edit.
    const fieldCanvas = page.getByRole('group', { name: 'Полотно поля' });
    await fieldCanvas.focus();
    await fieldCanvas.press('Escape');
    expect(await page.evaluate(() => !!document.activeElement?.closest('[hidden], [inert]'))).toBe(
      false,
    );
  }
  expect((await saved(page, projectId)).draft.document).toEqual(source);

  try {
    const secondDevice = await browser.newContext({
      baseURL: origin(page),
      viewport: { width: 1440, height: 900 },
    });
    await isolateExternalLogin(secondDevice);
    contexts.push(secondDevice);
    expect((await secondDevice.storageState()).origins).toEqual([]);
    const restored = await secondDevice.newPage();
    failures.push(
      collectBrowserFailures(restored, {
        allowAnonymousSessionProbe: true,
        allowAdminAccessProbe: true,
      }),
    );
    restored.on('dialog', (dialog) => {
      void dialog.accept();
    });
    await login(restored, credentials);
    await openPortalSection(restored, 'Проекты');
    await (
      await cardPreview(restored, title)
    )
      .getByRole('link', { name: title, exact: true })
      .click();
    await expect(restored.getByTestId('robotics-account-editor')).toBeVisible();
    expect((await readProject(restored, projectId)).draft.document).toEqual(source);
    await openPrecisionField(restored);
    await openFieldSettings(restored);
    await expect(restored.getByRole('combobox', { name: 'Режим физики', exact: true })).toHaveValue(
      'dynamic',
    );
    await expect(
      restored.getByRole('combobox', { name: 'Точность расчёта', exact: true }),
    ).toHaveValue('precise');
    await selectFieldObject(restored, `mark-group:${cross.groupId}`);
    await expect(
      restored.locator(
        `#robotics-panel-field [data-scene-key="mark-group:${cross.groupId}"].selected`,
      ),
    ).toHaveCount(2);
    await restored.getByRole('button', { name: 'Повернуть на 90°', exact: true }).click();
    const rotatedReopened = await saved(restored, projectId);
    expect(crossMembers(rotatedReopened.draft.document)).not.toEqual(crossMembers(source));
    for (const member of crossMembers(rotatedReopened.draft.document))
      expect(member.groupPivot).toEqual(cross.groupPivot);
    await restored.getByRole('button', { name: 'Отменить', exact: true }).click();
    expect((await saved(restored, projectId)).draft.document).toEqual(source);
    await restored.getByRole('button', { name: 'Дублировать предмет', exact: true }).click();
    const copiedReopened = await saved(restored, projectId);
    expect(copiedReopened.draft.document.world.field.floorMarks).toHaveLength(
      source.world.field.floorMarks.length + 2,
    );
    await restored.getByRole('button', { name: 'Отменить', exact: true }).click();
    expect((await saved(restored, projectId)).draft.document).toEqual(source);
    await roboticsHeaderAction(restored, 'Публикация', true);
    const dialog = restored.getByRole('dialog', { name: 'Публикация проекта', exact: true });
    await dialog
      .getByLabel('Описание проекта', { exact: true })
      .fill(
        'Поле из плиток 30 см, цельная трасса и столкновение мяча с металлической банкой от программы Arduino.',
      );
    await dialog.getByTestId('publication-publish').click();
    await expect(dialog.getByTestId('publication-status')).toContainText('Опубликовано');
    const status = await restored.request.get(`/api/projects/${projectId}/publication`);
    expect(status.status()).toBe(200);
    const publication = record(record(await status.json()).publication);
    const publicationId = responseString(publication.publicationId),
      revisionId = responseString(publication.revisionId);
    await dialog
      .locator('.project-properties-head')
      .getByRole('button', { name: 'Закрыть', exact: true })
      .click();
    const otherAccount = await browser.newContext({
      baseURL: origin(restored),
      viewport: { width: 1440, height: 900 },
    });
    await isolateExternalLogin(otherAccount);
    contexts.push(otherAccount);
    const viewer = await otherAccount.newPage();
    failures.push(
      collectBrowserFailures(viewer, {
        allowAnonymousSessionProbe: true,
        allowAdminAccessProbe: true,
      }),
    );
    await register(viewer, 'Читатель физики поля');
    await portalTopBar(viewer).getByRole('link', { name: 'Проекты', exact: true }).click();
    await viewer
      .getByRole('group', { name: 'Среда проекта' })
      .getByRole('button', { name: 'Робототехника', exact: true })
      .click();
    await viewer.getByRole('searchbox', { name: 'Поиск по названию и описанию' }).fill(title);
    await viewer.getByRole('button', { name: 'Найти', exact: true }).click();
    await viewer
      .getByTestId('public-project-card')
      .filter({ hasText: title })
      .getByRole('link', { name: `Открыть проект «${title}»`, exact: true })
      .click();
    await expect(viewer.getByTestId('public-robotics-viewer')).toBeVisible();
    const artifactPath = `/api/public-projects/${publicationId}/artifact?revisionId=${revisionId}`;
    const publicResponse = await viewer.request.get(artifactPath);
    expect(publicResponse.status()).toBe(200);
    const artifact = (await publicResponse.json()).artifact as PublicRoboticsArtifactV6;
    expect(artifact.schemaVersion).toBe(6);
    expect(artifact.world.field).toMatchObject({
      widthMeters: 1.2,
      heightMeters: 1.8,
      gridMeters: 0.1,
      tiles: { enabled: true, sizeMeters: 0.3 },
      surface: 'wood',
    });
    expect(artifact.world.field.bodies).toHaveLength(2);
    expect(artifact.world.field.floorMarks).toEqual(
      source.world.field.floorMarks.map((mark) => {
        const geometry = { ...mark };
        // The v6 viewer gets the transformed stroke points, not the editor's
        // frame for subsequent resizes. Keep comparing every published point.
        delete geometry.groupId;
        delete geometry.groupPivot;
        delete geometry.tileWidthMeters;
        delete geometry.tileDepthMeters;
        delete geometry.tileHeadingRadians;
        return geometry;
      }),
    );
    expect(artifact.world.field.bodies.find((body) => body.id === canId)?.xMeters).toBe(0.99);
    expect(JSON.stringify(artifact)).not.toMatch(
      /physics|massKg|Coefficient|restitution|groupId|groupPivot|tileWidthMeters|tileDepthMeters|tileHeadingRadians|editLocked|arduino|bindings|circuit|atMicroseconds|robotVelocity/,
    );
    expect((await viewer.request.get(`/api/projects/${projectId}`)).status()).toBe(404);
    for (const width of WIDTHS) {
      await viewer.setViewportSize({ width, height: 900 });
      await noOverflow(viewer);
      await expect(viewer.getByTestId('public-robotics-tiles')).toBeVisible();
      await expect(
        viewer.locator('[data-testid="public-robotics-field"] [data-body-id]'),
      ).toHaveCount(2);
      await expect(
        viewer.locator('[data-testid="public-robotics-field"] [data-object-kind="curve"]'),
      ).toHaveCount(2);
      await expect(viewer.getByTestId('public-robotics-field')).toHaveAttribute(
        'data-editable',
        'false',
      );
      await expect(
        viewer.locator('[data-testid="public-robotics-field"] [data-velocity-x]'),
      ).toHaveCount(0);
      await viewer.screenshot({ path: `${EVIDENCE}/field-v6-public-${width}.png`, fullPage: true });
    }
    await numberField(restored, 'Шаг сетки', 0.05);
    const privateEdit = await saved(restored, projectId);
    expect(privateEdit.draft.document.world.field.gridMeters).toBe(0.05);
    await viewer.reload();
    await expect(viewer.getByTestId('public-robotics-viewer')).toBeVisible();
    expect((await (await viewer.request.get(artifactPath)).json()).artifact).toEqual(artifact);
    for (const failure of failures) failure.assertEmpty();
    writeFileSync(
      `${EVIDENCE}/field-v3-lifecycle.json`,
      JSON.stringify(
        {
          projectId,
          sourceSchema: 3,
          publicSchema: 6,
          publicationId,
          revisionId,
          sourceDigest: digest(source),
          artifactDigest: digest(artifact),
          beforeRun,
          driving,
          atContact,
          paused,
          reset,
          persistedGroupId: cross.groupId,
          wholeGroupAfterReopen: true,
          freshBrowserContextRestored: true,
          secondAccountPrivateAccess: 404,
          viewportWidths: WIDTHS,
        },
        null,
        2,
      ),
    );
  } finally {
    for (const context of contexts) await context.close();
  }
});

test('SPLIT-WORKSPACE UI_ONLY retains real editors and Field through resize, focus and compact switching', async ({
  page,
}) => {
  test.setTimeout(240_000);
  mkdirSync(EVIDENCE, { recursive: true });
  const failures = collectBrowserFailures(page, {
    allowAnonymousSessionProbe: true,
    allowAdminAccessProbe: true,
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await register(page, 'Автор проверки общего рабочего пространства');
  await page.locator('.portal-header .portal-quick-create > summary').click();
  const response = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/projects' && r.request().method() === 'POST',
  );
  await page
    .locator('.portal-header .portal-create-options')
    .getByRole('button', { name: /^Робототехника/ })
    .click();
  const created = await response;
  expect(created.status()).toBe(201);
  const projectId = (await created.json()).project.id as string;
  await expect(page.getByTestId('robotics-account-editor')).toBeVisible({ timeout: 15_000 });
  await selectArduinoProjectMode(page);
  const workspace = page.locator('.robotics-workspace');
  const field = page.locator('#robotics-panel-field');
  const spatial = page.getByTestId('robotics-field-spatial');
  const fieldCanvas = spatial.locator('canvas');
  const stage = page.locator('#robotics-scheme .workbench-canvas');
  const separator = page.getByRole('separator', { name: 'Ширина редактора', exact: true });
  const observationSeparator = page.getByRole('separator', {
    name: 'Ширина панели наблюдения',
    exact: true,
  });
  const observation = page.getByTestId('robotics-observation-switch');
  const observeField = observation.getByRole('button', { name: 'Поле', exact: true });
  const observeRobot = observation.getByRole('button', { name: 'Робот', exact: true });
  const robot = page.locator('#robotics-panel-robot');
  const assembly = robot.getByTestId('robotics-assembly-viewport');
  const robotCanvas = assembly.locator('canvas');
  const editorWidthKey = 'asa-lab:robotics:editor-width:v1';
  const observationWidthKey = 'asa-lab:robotics:electronics-observation-width:v1';
  const storedWidth = (key: string) => page.evaluate((name) => localStorage.getItem(name), key);
  const header = page.locator('.robotics-unified-header');
  const clock = () => header.getByTestId('robotics-time').getAttribute('data-microseconds');
  const pose = () =>
    spatial.evaluate((element) =>
      ['data-x-meters', 'data-y-meters', 'data-heading-radians'].map((k) =>
        element.getAttribute(k),
      ),
    );
  const frames = () =>
    page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
  const rect = async (locator: Locator) => {
    const value = await locator.boundingBox();
    if (!value || value.width <= 0 || value.height <= 0)
      throw new Error('Actual pane bounds missing');
    return value;
  };
  const inspectStatusClearance = async (label: string) => {
    const status = field.locator('.robotics-field-viewport > .robotics-observation');
    const details = status.locator(':scope > .robotics-status-popover');
    const trigger = details.locator(':scope > summary');
    const ruler = field.locator('.robotics-side-scale:visible');
    const dimensions = field.locator('.robotics-field-stage-status');
    await expect(fieldCanvas).toHaveAttribute('data-rendered', 'true');
    await expect(ruler).toHaveCount(1);
    await expect(dimensions).toBeVisible();
    const before = {
      time: await clock(),
      pose: await pose(),
      camera: await fieldCanvas.getAttribute('data-camera'),
      document: (await readProject(page, projectId)).draft.document,
    };
    if ((await details.getAttribute('open')) !== null) await trigger.click();
    const measure = async (open: boolean) => {
      await visibleControl(page, trigger);
      const [popover, summary, scale, size, viewport] = await Promise.all([
        rect(status),
        rect(trigger),
        rect(ruler),
        rect(dimensions),
        rect(field.locator('.robotics-field-viewport')),
      ]);
      const disjoint = (a: typeof popover, b: typeof popover) =>
        Math.min(a.x + a.width, b.x + b.width) <= Math.max(a.x, b.x) ||
        Math.min(a.y + a.height, b.y + b.height) <= Math.max(a.y, b.y);
      for (const box of [popover, summary]) {
        expect(disjoint(box, scale)).toBe(true);
        expect(disjoint(box, size)).toBe(true);
        expect(box.x).toBeGreaterThanOrEqual(viewport.x);
        expect(box.x + box.width).toBeLessThanOrEqual(viewport.x + viewport.width + 1);
        expect(box.y).toBeGreaterThanOrEqual(viewport.y);
        expect(box.y + box.height).toBeLessThanOrEqual(viewport.y + viewport.height + 1);
      }
      expect((await details.getAttribute('open')) !== null).toBe(open);
      return { open, popover, summary, scale, size, viewport };
    };
    const closed = await measure(false);
    await trigger.click();
    await expect(status.getByText('До препятствия', { exact: true })).toBeVisible();
    const serial = details.locator('.robotics-drive');
    if ((await serial.getAttribute('open')) === null)
      await serial.locator(':scope > summary').click();
    await expect(serial.getByRole('button', { name: /Вперёд/ })).toBeVisible();
    const open = await measure(true);
    await page.screenshot({ path: `${EVIDENCE}/split-status-open-${label}.png`, fullPage: true });
    await trigger.click();
    const closedAgain = await measure(false);
    expect(await clock()).toBe(before.time);
    expect(await pose()).toEqual(before.pose);
    expect(await fieldCanvas.getAttribute('data-camera')).toBe(before.camera);
    expect((await readProject(page, projectId)).draft.document).toEqual(before.document);
    return { label, closed, open, closedAgain };
  };
  const width = async () => Number(await separator.getAttribute('aria-valuenow'));
  const closeFieldDrawer = async () => {
    const close = page.getByRole('button', { name: 'Закрыть панель поля', exact: true });
    if (await close.isVisible()) await close.click();
  };
  const expectSame = async (
    locator: Locator,
    handle: NonNullable<Awaited<ReturnType<Locator['elementHandle']>>>,
  ) => expect(await locator.evaluate((element, first) => element === first, handle)).toBe(true);
  const circuitPart = (id: string) =>
    stage
      .locator(`[data-testid="schematic-component"][data-component-id="${id}"] [role="button"]`)
      .first();
  const source = await saved(page, projectId);
  await showObjectCatalog(page);
  await page
    .getByTestId('robotics-field-palette')
    .getByRole('button', { name: 'Мяч', exact: true })
    .click();
  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  const withBall = await saved(page, projectId);
  const ball = withBall.draft.document.world.field.balls.find(
    (item) => !source.draft.document.world.field.balls.some((old) => old.id === item.id),
  );
  if (!ball) throw new Error('Real placed Field ball missing');
  await closeFieldDrawer();
  await expect(fieldCanvas).toHaveAttribute('data-rendered', 'true');
  const fieldIdentity = await fieldCanvas.elementHandle();
  const stageIdentity = await stage.elementHandle();
  const controlsIdentity = await header.locator('.robotics-run-bar').elementHandle();
  if (!fieldIdentity || !stageIdentity || !controlsIdentity)
    throw new Error('Shared instances missing');
  const electronicsTab = page.getByRole('tab', { name: 'Электроника', exact: true });
  const codeTab = page.getByRole('tab', { name: 'Код', exact: true });
  const robotTab = page.getByRole('tab', { name: 'Робот', exact: true });
  const electronics = page.locator('#robotics-panel-electronics');
  const programPanel = page.locator('#robotics-panel-program');
  const circuit = page.locator('#robotics-scheme');
  const blocks = page.getByTestId('arduino-block-workspace');
  const focusWithin = (locator: Locator) =>
    expect
      .poll(() => locator.evaluate((element) => element.contains(document.activeElement)))
      .toBe(true);
  const sameCamera = async (canvas: Locator, sample: number[][]) => {
    await expect(canvas).toHaveAttribute('data-rendered', 'true');
    await frames();
    await expect
      .poll(async () => {
        const current = JSON.parse((await canvas.getAttribute('data-camera')) ?? 'null') as
          number[][] | null;
        if (!current || current.length !== sample.length) return Number.POSITIVE_INFINITY;
        return Math.max(
          ...sample.flatMap((row, i) =>
            row.map((value, j) => Math.abs(value - (current[i]?.[j] ?? Infinity))),
          ),
        );
      })
      .toBeLessThan(0.000001);
  };
  const cameraSample = async (canvas: Locator) => {
    await expect(canvas).toHaveAttribute('data-rendered', 'true');
    await frames();
    return JSON.parse((await canvas.getAttribute('data-camera'))!) as number[][];
  };
  const widthOf = async (divider: Locator) => Number(await divider.getAttribute('aria-valuenow'));
  const dragRight = async (divider: Locator, pixels: number) => {
    const { x, y, width, height } = await rect(divider);
    const from = { x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + pixels, from.y, { steps: 10 });
    await page.mouse.up();
  };
  const observerBounds = async (subject: Locator) => {
    const [left, right, canvas, divider, area] = await Promise.all([
      rect(subject),
      rect(circuit),
      rect(stage),
      rect(observationSeparator),
      rect(workspace),
    ]);
    const width = await widthOf(observationSeparator);
    expect(Math.abs(left.width - width)).toBeLessThanOrEqual(1);
    expect(left.x + left.width).toBeLessThanOrEqual(right.x + 1);
    expect(Math.abs(divider.x + divider.width / 2 - right.x)).toBeLessThanOrEqual(
      divider.width + 2,
    );
    expect(right.width).toBeGreaterThanOrEqual(640);
    expect(canvas.width).toBeGreaterThan(left.width);
    expect(canvas.x).toBeGreaterThanOrEqual(right.x - 1);
    expect(right.x + right.width).toBeLessThanOrEqual(area.x + area.width + 1);
    await noOverflow(page);
    return { left, right, canvas, divider, area, width };
  };
  const observerStatus = async (container = workspace) => {
    const details = container.locator(':scope > .robotics-observation > .robotics-status-popover');
    const trigger = details.locator(':scope > summary');
    await visibleControl(page, trigger);
    if ((await details.getAttribute('open')) === null) await trigger.click();
    await expect(details.getByText('До препятствия', { exact: true })).toBeVisible();
    const serial = details.locator('.robotics-drive');
    if ((await serial.getAttribute('open')) === null)
      await serial.locator(':scope > summary').click();
    await expect(serial.getByRole('button', { name: /Вперёд/ })).toBeVisible();
    await trigger.click();
  };
  const observerFieldControls = async () => {
    await expect(fieldToolbar(page)).toHaveCount(1);
    await expect(fieldScale(page)).toHaveText(/^\d+%$/);
    const buttons = [];
    for (const name of FIELD_PRIMARY_BUTTONS)
      buttons.push({
        name,
        ...(await measurePrimaryControl(
          fieldPrimaryButton(page, name),
          true,
          page.viewportSize()!.width === 320 ? 44 : 1,
        )),
      });
    return { buttons, scale: await measurePrimaryControl(fieldScale(page), false, 1) };
  };
  const measureObserverRobot = async () => {
    const controls = robot.getByRole('group', { name: 'Камера конструкции робота', exact: true });
    await expect(assembly).toHaveAttribute('data-renderer', 'webgl');
    await expect(robot.getByTestId('robotics-assembly-spatial')).toHaveAttribute(
      'data-coordinate-frame',
      'construction-local',
    );
    await expect(robotCanvas).toHaveAttribute('data-rendered', 'true');
    await frames();
    expect(JSON.parse((await robotCanvas.getAttribute('data-robot-geometry'))!)).toEqual(
      withBall.draft.document.world.robot,
    );
    const [left, toolbar, canvas, area] = await Promise.all([
      rect(robot),
      rect(controls),
      rect(robotCanvas),
      rect(workspace),
    ]);
    const withinLeft = (bounds: { left: number; right: number }) => {
      expect(bounds.left).toBeGreaterThanOrEqual(left.x - 2);
      expect(bounds.right).toBeLessThanOrEqual(left.x + left.width + 2);
    };
    const camera = controls.getByRole('combobox', { name: 'Ракурс модели робота', exact: true });
    await expect(camera.locator('option')).toHaveText(['Модель', 'Спереди', 'Сверху', 'Сбоку']);
    const original = await camera.inputValue();
    const cameraControl = await measurePrimaryControl(camera, true, 1);
    withinLeft(cameraControl.bounds);
    for (const view of ['front', 'top', 'side', 'orbit', original]) {
      await camera.selectOption(view);
      await expect(assembly).toHaveAttribute('data-view', view);
    }
    const fit = controls.getByRole('button', { name: 'Показать конструкцию целиком', exact: true });
    await expect(fit).toBeEnabled();
    const fitControl = await measurePrimaryControl(fit, true, 1);
    withinLeft(fitControl.bounds);
    const telemetry = [];
    for (const name of [
      'Обороты левого колеса',
      'Обороты правого колеса',
      'Дистанция по дальномеру',
    ]) {
      const output = controls.getByLabel(name, { exact: true });
      await expect(output).toContainText(/\d|—/);
      const measured = await measurePrimaryControl(output, false, 1);
      withinLeft(measured.bounds);
      telemetry.push({ name, ...measured });
    }
    expect(Math.abs(canvas.x - left.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(canvas.x + canvas.width - left.x - left.width)).toBeLessThanOrEqual(2);
    expect(Math.abs(canvas.y - toolbar.y - toolbar.height)).toBeLessThanOrEqual(2);
    expect(Math.abs(canvas.y + canvas.height - left.y - left.height)).toBeLessThanOrEqual(2);
    const contentBottom = await workspace.evaluate((element) => {
      const style = getComputedStyle(element);
      return (
        element.getBoundingClientRect().bottom -
        parseFloat(style.paddingBottom) -
        parseFloat(style.borderBottomWidth)
      );
    });
    expect(Math.abs(left.y + left.height - contentBottom)).toBeLessThanOrEqual(2);
    await noOverflow(page);
    return { left, toolbar, canvas, area, cameraControl, fitControl, telemetry };
  };
  const dragCamera = async (canvas: Locator, button: 'left' | 'right') => {
    const before = await canvas.getAttribute('data-camera');
    const { x, y, width, height } = await rect(canvas);
    const start = { x: Math.round(x + width * 0.4), y: Math.round(y + height * 0.28) };
    expect(
      await canvas.evaluate(
        (element, point) => document.elementFromPoint(point.x, point.y) === element,
        start,
      ),
    ).toBe(true);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down({ button });
    await page.mouse.move(start.x + 32, start.y + 20, { steps: 8 });
    await page.mouse.up({ button });
    await expect(canvas).not.toHaveAttribute('data-camera', before!);
  };

  const priorCodeWidth = await storedWidth(editorWidthKey);
  await electronicsTab.click();
  await expect(workspace).toHaveAttribute('data-electronics-observer', 'true');
  await expect(workspace).toHaveAttribute('data-observation-subject', 'both');
  await expect(field).toBeVisible();
  await expect(robot).toBeVisible();
  await observeField.click();
  await expect(observeField).toHaveAttribute('aria-pressed', 'true');
  await expect(field.locator('.robotics-field-editor-body')).toHaveAttribute(
    'data-observation',
    'true',
  );
  await expect(fieldCanvas).toBeVisible();
  await expect(stage).toBeVisible();
  await expectSame(fieldCanvas, fieldIdentity);
  await expectSame(stage, stageIdentity);
  await expect(field.getByTestId('robotics-field-palette')).toBeHidden();
  await expect(field.getByRole('button', { name: 'Отменить', exact: true })).toBeHidden();
  await expect(field.getByRole('checkbox', { name: 'Привязка', exact: true })).toBeHidden();
  const initialBounds = await observerBounds(field);
  expect(initialBounds.width).toBe(240);
  await expect(observationSeparator).toHaveAttribute('aria-valuemin', '200');
  await expect(observationSeparator).toHaveAttribute('aria-valuemax', '360');
  await observationSeparator.press('Home');
  const minimumBounds = await observerBounds(field);
  expect(minimumBounds.width).toBe(200);
  const desktopFieldControls = await observerFieldControls();
  for (const control of [...desktopFieldControls.buttons, desktopFieldControls.scale]) {
    expect(control.bounds.left).toBeGreaterThanOrEqual(minimumBounds.left.x - 1);
    expect(control.bounds.right).toBeLessThanOrEqual(
      minimumBounds.left.x + minimumBounds.left.width + 1,
    );
  }
  // The Top percent is relative to the current viewport fit. Compare the
  // real orthographic projection and displayed scale at the same pane width.
  await expect(spatial).toHaveAttribute('data-field-view', 'top');
  const minimumTopCamera = await cameraSample(fieldCanvas);
  const minimumTopProjection = await fieldCanvas.getAttribute('data-projection');
  const minimumTopScale = await fieldScale(page).textContent();
  if (!minimumTopProjection || !minimumTopScale)
    throw new Error('Top camera projection and scale are required at 200 px');
  await clickPrimaryFieldControl(page, 'Сбоку');
  const metric = await sideRuler(page);
  const dimensions = await rect(field.locator('.robotics-field-stage-status'));
  expect(
    metric.bounds.right <= dimensions.x ||
      metric.bounds.bottom <= dimensions.y ||
      dimensions.x + dimensions.width <= metric.bounds.left ||
      dimensions.y + dimensions.height <= metric.bounds.top,
  ).toBe(true);
  const observerSideZoom = await roundTripFieldZoom(page, 'data-projection');
  expect(observerSideZoom.decreased).toBe(observerSideZoom.before);
  await clickPrimaryFieldControl(page, 'Сверху');
  await expect(spatial).toHaveAttribute('data-field-view', 'top');
  await expect(observationSeparator).toHaveAttribute('aria-valuenow', '200');
  await sameCamera(fieldCanvas, minimumTopCamera);
  await expect(fieldCanvas).toHaveAttribute('data-projection', minimumTopProjection);
  await expect(fieldScale(page)).toHaveText(minimumTopScale);
  await observationSeparator.press('ArrowRight');
  expect(await widthOf(observationSeparator)).toBe(216);
  await observationSeparator.press('End');
  const maximumBounds = await observerBounds(field);
  expect(maximumBounds.width).toBe(360);
  await observationSeparator.press('Home');
  await dragRight(observationSeparator, 100);
  expect(await widthOf(observationSeparator)).toBe(300);
  const observationPreference = await storedWidth(observationWidthKey);
  expect(observationPreference).not.toBeNull();
  expect(await storedWidth(editorWidthKey)).toBe(priorCodeWidth);
  const resizedBounds = await observerBounds(field);
  await observerStatus();

  const library = circuit.getByRole('complementary', {
    name: 'Библиотека компонентов',
    exact: true,
  });
  const openLibrary = library.getByRole('button', { name: 'Открыть библиотеку', exact: true });
  if (await openLibrary.isVisible()) await openLibrary.click();
  await expect(
    library.getByRole('combobox', { name: 'Категория компонентов', exact: true }),
  ).toBeVisible();
  const closeLibrary = library.getByRole('button', { name: 'Свернуть библиотеку', exact: true });
  await closeLibrary.click();
  await electronics.getByRole('button', { name: 'Открыть код', exact: true }).click();
  await expect(programPanel).toHaveAttribute('data-drawer-open', 'true');
  await expect(blocks).toBeVisible();
  const [drawer, main] = await Promise.all([rect(programPanel), rect(circuit)]);
  expect(drawer.x).toBeGreaterThanOrEqual(main.x - 1);
  expect(drawer.x + drawer.width).toBeLessThanOrEqual(main.x + main.width + 1);
  const firstBlocks = await blocks.elementHandle();
  if (!firstBlocks) throw new Error('Electronics must show the real shared Blockly instance');
  await electronics.getByRole('button', { name: 'Закрыть код', exact: true }).click();
  await expect(programPanel).toBeHidden();
  await codeTab.click();
  await expect(blocks).toBeVisible();
  await expectSame(blocks, firstBlocks);
  await electronicsTab.click();
  await expect(stage).toBeVisible();
  await expectSame(stage, stageIdentity);
  await expectSame(fieldCanvas, fieldIdentity);

  const bounds = async (editor: Locator) => {
    const [left, right, divider, area] = await Promise.all([
      rect(field),
      rect(editor),
      rect(separator),
      rect(workspace),
    ]);
    expect(left.width).toBeGreaterThan(100);
    expect(right.width).toBeGreaterThanOrEqual(320);
    expect(left.x + left.width).toBeLessThanOrEqual(right.x + 1);
    expect(divider.x + divider.width / 2).toBeGreaterThan(left.x);
    expect(Math.abs(divider.x + divider.width / 2 - right.x)).toBeLessThanOrEqual(
      divider.width + 1,
    );
    expect(right.x + right.width).toBeLessThanOrEqual(area.x + area.width + 1);
    expect(Math.abs(right.width - (await width()))).toBeLessThanOrEqual(1);
    await noOverflow(page);
    return { left, right, divider, area, width: await width() };
  };
  // Each real editor owns its navigation. Wheel over the circuit cannot zoom Field.
  const fieldZoom = page.getByLabel('Масштаб поля', { exact: true });
  const circuitZoom = circuit.locator('.workbench-stage-controls > span[aria-label^="Масштаб "]');
  const beforeCircuitZoom = await circuitZoom.textContent();
  const beforeFieldZoom = await fieldZoom.textContent();
  const circuitArea = await rect(stage);
  const wheelPoint = await stage.evaluate((element) => {
    const area = element.getBoundingClientRect();
    for (const fy of [0.25, 0.5, 0.75])
      for (const fx of [0.25, 0.5, 0.75]) {
        const x = Math.round(area.x + area.width * fx),
          y = Math.round(area.y + area.height * fy);
        const hit = document.elementFromPoint(x, y);
        if (hit && element.contains(hit)) return { x, y };
      }
    throw new Error('No reachable real circuit point');
  });
  expect(circuitArea.width).toBeGreaterThan(100);
  await page.mouse.move(wheelPoint.x, wheelPoint.y);
  await page.mouse.wheel(0, -180);
  await expect(circuitZoom).not.toHaveText(beforeCircuitZoom!);
  expect(await fieldZoom.textContent()).toBe(beforeFieldZoom);
  const afterCircuitZoom = await circuitZoom.textContent();
  const circuitViewBox = await stage.getAttribute('viewBox');
  await clickPrimaryFieldControl(page, 'Приблизить поле');
  await expect(fieldZoom).not.toHaveText(beforeFieldZoom!);
  expect(await circuitZoom.textContent()).toBe(afterCircuitZoom);
  expect(await stage.getAttribute('viewBox')).toBe(circuitViewBox);
  await expect(field.getByRole('checkbox', { name: 'Сетка', exact: true })).toBeHidden();
  await clickPrimaryFieldControl(page, 'Перспектива');
  await expect(spatial).toHaveAttribute('data-field-view', 'orbit');
  await dragCamera(fieldCanvas, 'right');
  const observedFieldCamera = await cameraSample(fieldCanvas);
  await page.screenshot({
    path: `${EVIDENCE}/split-workspace-electronics-1440.png`,
    fullPage: true,
  });
  await observeRobot.click();
  await expect(workspace).toHaveAttribute('data-observation-subject', 'robot');
  await expect(observeRobot).toHaveAttribute('aria-pressed', 'true');
  await expect(field).toBeHidden();
  await expect(robot.getByText('Компоненты робота', { exact: true })).toBeHidden();
  await expect(assembly).toHaveAttribute('data-renderer', 'webgl');
  await expect(assembly).toHaveAttribute('data-view', 'orbit');
  await observationSeparator.press('Home');
  await expect(observationSeparator).toHaveAttribute('aria-valuenow', '200');
  const minimumRobot = await measureObserverRobot();
  expect(Math.abs(minimumRobot.left.width - 200)).toBeLessThanOrEqual(2);
  await page.screenshot({
    path: `${EVIDENCE}/electronics-observer-robot-min200-1440.png`,
    fullPage: true,
  });
  await dragRight(observationSeparator, 100);
  await expect(observationSeparator).toHaveAttribute('aria-valuenow', '300');
  const robotBounds = await observerBounds(robot);
  const nativeRobot = await robotCanvas.elementHandle();
  if (!nativeRobot) throw new Error('Observer has no real Robot WebGL canvas');
  await cameraSample(robotCanvas);
  await dragCamera(robotCanvas, 'left');
  const observedRobotCamera = await cameraSample(robotCanvas);
  await observerStatus();
  await page.screenshot({
    path: `${EVIDENCE}/electronics-observer-robot-1440.png`,
    fullPage: true,
  });
  await robotTab.click();
  await openArduinoBindings(page);
  await expect(robot.getByText('Компоненты робота', { exact: true })).toBeVisible();
  await expectSame(robotCanvas, nativeRobot);
  await electronicsTab.click();
  await expect(observeRobot).toHaveAttribute('aria-pressed', 'true');
  await sameCamera(robotCanvas, observedRobotCamera);
  await observeField.click();
  await sameCamera(fieldCanvas, observedFieldCamera);
  await expectSame(fieldCanvas, fieldIdentity);
  await expectSame(stage, stageIdentity);
  expect((await readProject(page, projectId)).draft.document).toEqual(withBall.draft.document);

  // A shortcut over the observer cannot act on a selected circuit component or on the Field.
  const uno = circuitPart('uno');
  const unoComponent = stage.locator(
    '[data-component-id="uno"][data-testid="schematic-component"]',
  );
  await uno.focus();
  await uno.press('Enter');
  await expect(unoComponent).toHaveClass(/workbench-component-selected/);
  const topCamera = fieldPrimaryButton(page, 'Сверху');
  await topCamera.click();
  await expect(topCamera).toBeFocused();
  await expect(workspace).toHaveAttribute('data-shortcut-owner', 'field');
  await topCamera.press('Delete');
  await topCamera.press('Control+z');
  await expect(workspace).toHaveAttribute('data-shortcut-owner', 'field');
  await expect(unoComponent).toHaveClass(/workbench-component-selected/);
  expect((await readProject(page, projectId)).draft).toEqual(withBall.draft);
  await uno.focus();
  await uno.press('Enter');
  await expect(workspace).toHaveAttribute('data-shortcut-owner', 'editor');
  await uno.press('Delete');
  const circuitDeleted = await saved(page, projectId);
  expect(circuitDeleted.draft.document.circuit.components.some((item) => item.id === 'uno')).toBe(
    false,
  );
  expect(circuitDeleted.draft.document.world).toEqual(withBall.draft.document.world);
  const fitCircuit = circuit.getByRole('button', { name: 'Подогнать проект', exact: true });
  await fitCircuit.focus();
  await fitCircuit.press('Control+z');
  const restoredCircuit = (await saved(page, projectId)).draft.document;
  expect(restoredCircuit).toEqual(withBall.draft.document);

  // Restoring a deleted board reloads its saved Blockly program. Check the
  // actual rendered blocks here, after testing unmodified workspace identity.
  const restoredUno = restoredCircuit.circuit.components.find((item) => item.id === 'uno');
  const workspaceJson = restoredUno?.stateProperties?.['arduinoWorkspace'];
  if (typeof workspaceJson !== 'string') throw new Error('Restored Arduino block program missing');
  const restoredProgram = JSON.parse(workspaceJson) as { blocks: { blocks: { id: string }[] } };
  expect(restoredProgram.blocks.blocks.length).toBeGreaterThan(0);
  await codeTab.click();
  await expect(blocks).toBeVisible();
  for (const { id } of restoredProgram.blocks.blocks) {
    await expect(blocks.locator(`.blocklyDraggable[data-id=${JSON.stringify(id)}]`)).toBeAttached();
  }
  const codeBounds = await bounds(programPanel);
  expect(codeBounds.width).toBe(Math.round(codeBounds.area.width * 0.615));
  const codeZoomBeforeResize = await page.getByLabel('Масштаб поля', { exact: true }).textContent();
  await separator.focus();
  await separator.press('Home');
  const minimum = Number(await separator.getAttribute('aria-valuemin'));
  const maximum = Number(await separator.getAttribute('aria-valuemax'));
  expect(await width()).toBe(minimum);
  await separator.press('ArrowRight');
  expect(await width()).toBe(minimum + 16);
  await separator.press('Shift+ArrowRight');
  expect(await width()).toBe(minimum + 56);
  await separator.press('End');
  expect(await width()).toBe(maximum);
  const codeMaximumBounds = await bounds(programPanel);
  await separator.press('Home');
  const divider = await rect(separator);
  const startX = Math.round(divider.x + divider.width / 2),
    startY = Math.round(divider.y + divider.height / 2);
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX - 160, startY, { steps: 10 });
  await page.mouse.up();
  expect(await width()).toBe(minimum + 160);
  await separator.focus();
  await separator.press('Shift+ArrowRight');
  const preferredWidth = await width();
  const preferredBytes = await storedWidth(editorWidthKey);
  expect(preferredBytes).not.toBeNull();
  const codeResizedBounds = await bounds(programPanel);
  expect(await page.getByLabel('Масштаб поля', { exact: true }).textContent()).toBe(
    codeZoomBeforeResize,
  );
  expect((await readProject(page, projectId)).draft.document).toEqual(withBall.draft.document);

  expect(await storedWidth(observationWidthKey)).toBe(observationPreference);
  await page.getByRole('tab', { name: 'Поле', exact: true }).click();
  await fieldPrimaryButton(page, 'Сверху').click();
  const grid = page.getByRole('checkbox', { name: 'Сетка', exact: true });
  await grid.uncheck();
  await expect(fieldCanvas).toHaveAttribute('data-grid-rendered', 'false');
  await grid.check();
  await expect(fieldCanvas).toHaveAttribute('data-grid-rendered', 'true');
  const viewport = field.locator('.robotics-field-viewport');
  await showObjectCatalog(page);
  await expect(viewport).toBeVisible();
  const catalog = await rect(page.locator('#robotics-field-catalog'));
  const stageBounds = await rect(viewport);
  expect(catalog.x).toBeGreaterThanOrEqual(stageBounds.x + stageBounds.width - 2);
  await closeFieldDrawer();
  await selectFieldObject(page, 'ball:' + ball.id);
  await closeFieldDrawer();
  const fieldInput = page.getByRole('group', { name: 'Полотно поля', exact: true });
  await fieldInput.focus();
  await expect(workspace).toHaveAttribute('data-shortcut-owner', 'field');
  await fieldInput.press('Delete');
  const fieldDeleted = await saved(page, projectId);
  expect(fieldDeleted.draft.document.world.field.balls.some((item) => item.id === ball.id)).toBe(
    false,
  );
  const editedWorld = fieldDeleted.draft.document.world;
  const sonar = measureRoboticsDistance(editedWorld, editedWorld.initialPose);
  if (sonar.status !== 'ok') throw new Error(sonar.message);
  expect(fieldDeleted.draft.document.circuit).toEqual({
    ...withBall.draft.document.circuit,
    components: withBall.draft.document.circuit.components.map((component) =>
      component.id === editedWorld.bindings.distanceSensorId
        ? {
            ...component,
            stateProperties: {
              ...component.stateProperties,
              distanceMeters: sonar.distanceMeters,
              echoAvailable: true,
            },
          }
        : component,
    ),
  });
  await fieldInput.focus();
  await fieldInput.press('Control+z');
  expect((await saved(page, projectId)).draft.document).toEqual(withBall.draft.document);
  await codeTab.click();
  await page.locator('.robotics-code-extras > summary').click();
  const presetBoard = (await readProject(page, projectId)).draft.document.circuit.components.find(
    (item) => item.id === withBall.draft.document.world.bindings.boardId,
  )!;
  const confirmPreset = page.waitForEvent('dialog').then(async (dialog) => {
    expect(dialog.type()).toBe('confirm');
    expect(dialog.message()).toBe(
      `Заменить программу платы робота «${presetBoard.name?.trim() || 'Arduino Uno R3'}» (${presetBoard.id}) примером «Поворот налево»? Редактор откроет эту плату. Программы других плат, схема и поле сохранятся. Изменение можно отменить.`,
    );
    await dialog.accept();
  });
  await Promise.all([
    confirmPreset,
    page.getByRole('combobox', { name: 'Пример программы', exact: true }).selectOption('turn-left'),
  ]);
  await expect(
    blocks.locator('.blocklyDraggable[data-id^="robotics-turn-left-"]').first(),
  ).toBeAttached();
  const preset = await saved(page, projectId);
  const program = preset.draft.document.circuit.components.find(
    (item) => item.id === 'uno',
  )!.stateProperties!;
  expect(program['arduinoCodeMode']).toBe('blocks');
  const blockSource = String(program['arduinoWorkspace']);
  expect(blockSource).toContain('robotics-turn-left-');
  expect(blockSource).toContain('asa_setup');
  expect(blockSource).toContain('asa_loop');
  const blockIdentity = await blocks.elementHandle();
  if (!blockIdentity) throw new Error('Actual Blockly workspace missing');
  if ((await page.locator('.robotics-code-extras').getAttribute('open')) !== null)
    await page.locator('.robotics-code-extras > summary').click();
  const blockCanvas = blocks.locator('svg.blocklySvg > .blocklyWorkspace > .blocklyBlockCanvas');
  const blockScale = () =>
    blockCanvas.evaluate((element) => {
      const matrix = (element as SVGGraphicsElement).getScreenCTM();
      if (!matrix) throw new Error('Actual Blockly projection missing');
      return Math.hypot(matrix.a, matrix.b);
    });
  const beforeBlockScale = await blockScale();
  const beforeBlockFieldZoom = await fieldZoom.textContent();
  await blocks.locator('.blocklyZoomIn').click();
  await expect.poll(blockScale).toBeGreaterThan(beforeBlockScale);
  expect(await fieldZoom.textContent()).toBe(beforeBlockFieldZoom);
  const zoomedBlockScale = await blockScale();
  await page.getByRole('button', { name: 'Приблизить поле', exact: true }).click();
  await expect(fieldZoom).not.toHaveText(beforeBlockFieldZoom!);
  expect(await blockScale()).toBeCloseTo(zoomedBlockScale, 8);
  const blockIds = await blocks
    .locator('.blocklyDraggable[data-id]')
    .evaluateAll((elements) => elements.map((e) => e.getAttribute('data-id')));
  for (const tab of ['Поле', 'Электроника', 'Робот', 'Код']) {
    await page.getByRole('tab', { name: tab, exact: true }).click();
    await expectSame(blocks, blockIdentity);
    await expectSame(fieldCanvas, fieldIdentity);
    await expectSame(stage, stageIdentity);
    if (tab === 'Поле') {
      await expect(workspace).toHaveAttribute('data-split', 'false');
      await expect(fieldCanvas).toBeVisible();
      await expect(separator).toBeHidden();
      await expect(observationSeparator).toBeVisible();
    }
  }
  expect(
    await blocks
      .locator('.blocklyDraggable[data-id]')
      .evaluateAll((elements) => elements.map((e) => e.getAttribute('data-id'))),
  ).toEqual(blockIds);
  expect((await readProject(page, projectId)).draft.document).toEqual(preset.draft.document);

  await page.locator('.arduino-mode-menu > summary').click();
  await page.getByRole('button', { name: 'Текст', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Продолжить?', exact: true })
    .getByRole('button', { name: 'Продолжить', exact: true })
    .click();
  const code = page.locator('.robotics-program-shell textarea[aria-label="Код Arduino C++"]');
  await expect(code).toBeVisible();
  const text = '// split workspace draft\n' + (await code.inputValue());
  await code.fill(text);
  // Start uses the real pending-code flush; no test substitutes a Worker or its clock.
  await header.getByRole('button', { name: 'Запустить', exact: true }).click();
  await expect
    .poll(async () => Number(await clock()), { timeout: 60_000 })
    .toBeGreaterThan(100_000);
  await header.getByRole('button', { name: 'Пауза', exact: true }).click();
  await expect(header.getByRole('button', { name: 'Продолжить', exact: true })).toBeEnabled();
  const confirmed = await saved(page, projectId);
  expect(
    confirmed.draft.document.circuit.components.find((item) => item.id === 'uno')!.stateProperties![
      'arduinoSource'
    ],
  ).toBe(text);
  const previousSubject = await observation.getByRole('button', { pressed: true }).innerText();
  await observeRobot.click();
  await expect(field).toBeHidden();
  await expect(robot).toBeVisible();
  await observerStatus(assembly);
  await observation.getByRole('button', { name: previousSubject, exact: true }).click();
  await code.press('Control+Home');
  await code.press('Shift+ArrowRight');
  const selection = () =>
    code.evaluate((element) => {
      const input = element as HTMLTextAreaElement;
      return [input.selectionStart, input.selectionEnd, input.selectionDirection];
    });
  const selectedText = await selection();
  expect(Number(selectedText[1])).toBeGreaterThan(Number(selectedText[0]));
  const codeIdentity = await code.elementHandle();
  if (!codeIdentity) throw new Error('Actual text editor missing');
  const paused = { time: await clock(), pose: await pose() };
  const currentView = await spatial.getAttribute('data-field-view');
  const desktopZoom = await fieldZoom.textContent();
  await frames();
  const desktopCamera = JSON.parse((await fieldCanvas.getAttribute('data-camera'))!) as number[][];
  const statusDesktop = await inspectStatusClearance('1440');
  await page.screenshot({ path: `${EVIDENCE}/split-workspace-code-1440.png`, fullPage: true });

  // A real captured resize must be cancelled when its separator becomes hidden.
  // Moving/releasing the original pointer afterwards cannot overwrite the preference.
  const pendingDivider = await rect(separator);
  await page.mouse.move(
    pendingDivider.x + pendingDivider.width / 2,
    pendingDivider.y + pendingDivider.height / 2,
  );
  await page.mouse.down();
  await page.setViewportSize({ width: 320, height: 900 });
  const compact = page.getByRole('group', { name: 'Рабочая область', exact: true });
  await expect(compact).toBeVisible();
  await expect(separator).toBeHidden();
  await page.mouse.move(300, 400);
  await page.mouse.up();
  await compact.getByRole('button', { name: 'Редактор', exact: true }).click();
  await expect(code).toBeVisible();
  await expect(field).toBeHidden();
  await frames();
  const stoppedRenderCount = await fieldCanvas.getAttribute('data-render-count');
  await frames();
  expect(await fieldCanvas.getAttribute('data-render-count')).toBe(stoppedRenderCount);
  await expectSame(code, codeIdentity);
  expect(await code.inputValue()).toBe(text);
  expect(await selection()).toEqual(selectedText);
  expect(await page.evaluate(() => localStorage.getItem('asa-lab:robotics:editor-width:v1'))).toBe(
    preferredBytes,
  );
  await compact.getByRole('button', { name: 'Поле', exact: true }).click();
  await expect(fieldCanvas).toBeVisible();
  await expect(code).toBeHidden();
  await expect
    .poll(() =>
      page
        .locator('#robotics-panel-field')
        .evaluate((element) => element.contains(document.activeElement)),
    )
    .toBe(true);
  await expectSame(fieldCanvas, fieldIdentity);
  await expect(spatial).toHaveAttribute('data-field-view', currentView!);
  await closeFieldDrawer();
  const compactFieldControls = await measurePrimaryFieldControls(page);
  await clickPrimaryFieldControl(page, 'Сбоку');
  const compactMetric = await sideRuler(page);
  const compactSideZoom = await roundTripFieldZoom(page, 'data-projection');
  expect(compactSideZoom.decreased).toBe(compactSideZoom.before);
  await clickPrimaryFieldControl(page, 'Сверху');
  await fieldInput.focus();
  await fieldInput.press('Delete');
  expect((await readProject(page, projectId)).draft.document).toEqual(confirmed.draft.document);
  const statusCompact = await inspectStatusClearance('320');
  await page.screenshot({ path: `${EVIDENCE}/split-workspace-field-320.png`, fullPage: true });
  await compact.getByRole('button', { name: 'Редактор', exact: true }).click();
  await expect
    .poll(() =>
      page
        .locator('#robotics-panel-program')
        .evaluate((element) => element.contains(document.activeElement)),
    )
    .toBe(true);
  await expectSame(code, codeIdentity);
  expect(await selection()).toEqual(selectedText);
  expect({ time: await clock(), pose: await pose() }).toEqual(paused);
  await noOverflow(page);
  await page.screenshot({ path: `${EVIDENCE}/split-workspace-code-320.png`, fullPage: true });

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(fieldCanvas).toBeVisible();
  await expect(code).toBeVisible();
  await expect(separator).toBeVisible();
  expect(await width()).toBe(preferredWidth);
  expect(await fieldZoom.textContent()).toBe(desktopZoom);
  await frames();
  const restoredCamera = JSON.parse((await fieldCanvas.getAttribute('data-camera'))!) as number[][];
  restoredCamera.forEach((row, i) =>
    row.forEach((v, j) => expect(v).toBeCloseTo(desktopCamera[i]![j]!, 7)),
  );
  await expectSame(fieldCanvas, fieldIdentity);
  await expectSame(stage, stageIdentity);
  await expectSame(code, codeIdentity);
  await expectSame(header.locator('.robotics-run-bar'), controlsIdentity);
  expect(await selection()).toEqual(selectedText);
  expect({ time: await clock(), pose: await pose() }).toEqual(paused);
  const stable = await saved(page, projectId);
  expect(stable.draft.document).toEqual(confirmed.draft.document);
  expect(stable.draft.revision).toBe(confirmed.draft.revision);

  await electronicsTab.click();
  await expect(workspace).toHaveAttribute('data-electronics-observer', 'true');
  await expect(observationSeparator).toHaveAttribute('aria-valuenow', '300');
  const pausedFieldCamera = await cameraSample(fieldCanvas);
  const pausedSchematicView = await stage.getAttribute('viewBox');
  await observeRobot.click();
  const pausedRobotCamera = await cameraSample(robotCanvas);
  await expectSame(robotCanvas, nativeRobot);
  await observerStatus();
  await page.setViewportSize({ width: 320, height: 900 });
  await expect(compact).toBeVisible();
  await expect(observationSeparator).toBeHidden();
  const compactObservation = compact.getByRole('button', { name: 'Наблюдение', exact: true });
  const compactSchematic = compact.getByRole('button', { name: 'Редактор', exact: true });
  await compactObservation.click();
  await expect(circuit).toBeHidden();
  await expect(robotCanvas).toBeVisible();
  await expect(observeRobot).toHaveAttribute('aria-pressed', 'true');
  await focusWithin(robot);
  await expectSame(robotCanvas, nativeRobot);
  const compactRobot = await measureObserverRobot();
  await page.screenshot({ path: `${EVIDENCE}/electronics-observer-robot-320.png`, fullPage: true });
  await observeField.click();
  await expect(fieldCanvas).toBeVisible();
  await expect(robot).toBeHidden();
  const compactObserverFieldControls = await observerFieldControls();
  await clickPrimaryFieldControl(page, 'Сбоку');
  const compactObserverMetric = await sideRuler(page);
  await clickPrimaryFieldControl(page, 'Сверху');
  await expectSame(fieldCanvas, fieldIdentity);
  await noOverflow(page);
  await page.screenshot({ path: `${EVIDENCE}/electronics-observer-field-320.png`, fullPage: true });
  await compactSchematic.click();
  await expect(stage).toBeVisible();
  await expect(field).toBeHidden();
  await expect(robot).toBeHidden();
  await expect
    .poll(() =>
      workspace.evaluate((node) =>
        Boolean(
          document.activeElement?.closest('#robotics-panel-electronics, #robotics-scheme') &&
          node.contains(document.activeElement),
        ),
      ),
    )
    .toBe(true);
  const hiddenRenderCounts = async () =>
    Promise.all(
      [fieldCanvas, robotCanvas].map((canvas) => canvas.getAttribute('data-render-count')),
    );
  await frames();
  const hiddenObserverFrames = await hiddenRenderCounts();
  expect(hiddenObserverFrames.every((count) => Number(count) > 0)).toBe(true);
  await frames();
  expect(await hiddenRenderCounts()).toEqual(hiddenObserverFrames);
  await expectSame(stage, stageIdentity);
  await noOverflow(page);
  await page.screenshot({
    path: `${EVIDENCE}/electronics-observer-circuit-320.png`,
    fullPage: true,
  });
  await compactObservation.click();
  await expect(observeField).toHaveAttribute('aria-pressed', 'true');
  await focusWithin(field);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(fieldCanvas).toBeVisible();
  await expect(stage).toBeVisible();
  await expect(observationSeparator).toHaveAttribute('aria-valuenow', '300');
  await sameCamera(fieldCanvas, pausedFieldCamera);
  await observeRobot.click();
  await sameCamera(robotCanvas, pausedRobotCamera);
  await expectSame(robotCanvas, nativeRobot);
  await expectSame(stage, stageIdentity);
  await expectSame(header.locator('.robotics-run-bar'), controlsIdentity);
  expect(await stage.getAttribute('viewBox')).toBe(pausedSchematicView);
  expect(await storedWidth(observationWidthKey)).toBe(observationPreference);
  expect(await storedWidth(editorWidthKey)).toBe(preferredBytes);
  expect({ time: await clock(), pose: await pose() }).toEqual(paused);
  const afterObservation = await saved(page, projectId);
  expect(afterObservation.draft.document).toEqual(confirmed.draft.document);
  expect(afterObservation.draft.revision).toBe(confirmed.draft.revision);
  await header.getByRole('button', { name: 'Остановить', exact: true }).click();
  const url = page.url();
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('robotics-account-editor')).toBeVisible();
  await electronicsTab.click();
  await expect(observationSeparator).toHaveAttribute('aria-valuenow', '300');
  expect(await storedWidth(observationWidthKey)).toBe(observationPreference);
  await codeTab.click();
  await expect(code).toHaveValue(text);
  await expect(separator).toBeVisible();
  expect(await width()).toBe(preferredWidth);
  expect((await readProject(page, projectId)).draft.document).toEqual(confirmed.draft.document);
  writeFileSync(
    `${EVIDENCE}/split-workspace.json`,
    JSON.stringify(
      {
        profile: 'UI_ONLY',
        projectId,
        sourceDigest: digest(confirmed.draft.document),
        initialBounds,
        resizedBounds,
        maximumBounds,
        minimumBounds,
        robotBounds,
        robotCameraControls: [minimumRobot, compactRobot],
        codeBounds,
        codeResizedBounds,
        codeMaximumBounds,
        observerSideZoom,
        compactObserverMetric,
        observationPreference,
        observerCameraSamples: {
          observedFieldCamera,
          observedRobotCamera,
          pausedFieldCamera,
          pausedRobotCamera,
        },
        hiddenObserverFrames,
        preferredWidth,
        circuitZoom: { before: beforeCircuitZoom, after: afterCircuitZoom },
        blockScale: { before: beforeBlockScale, after: zoomedBlockScale },
        metric,
        compactMetric,
        selectedText,
        paused,
        stoppedRenderCount,
        statusClearances: [statusDesktop, statusCompact],
        fieldControls: [desktopFieldControls, compactFieldControls, compactObserverFieldControls],
        compactSideZoom,
        sameInstancesBeforeReload: true,
      },
      null,
      2,
    ),
  );
  failures.assertEmpty();
});

test('PERSPECTIVE-PLACE UI_ONLY places four real palette objects by native drag and preserves the saved world', async ({
  page,
}) => {
  test.setTimeout(180_000);
  mkdirSync(EVIDENCE, { recursive: true });
  const failures = collectBrowserFailures(page, {
    allowAnonymousSessionProbe: true,
    allowAdminAccessProbe: true,
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await register(page, 'Автор проверки размещения в перспективе');
  await page.locator('.portal-header .portal-quick-create > summary').click();
  const response = page.waitForResponse(
    (event) =>
      new URL(event.url()).pathname === '/api/projects' && event.request().method() === 'POST',
  );
  await page
    .locator('.portal-header .portal-create-options')
    .getByRole('button', { name: /^Робототехника/ })
    .click();
  const created = await response;
  expect(created.status()).toBe(201);
  const projectId = (await created.json()).project.id as string;
  await expect(page.getByTestId('robotics-account-editor')).toBeVisible();
  // Exercise all four generic primitives, including Lab's wall and strict grid snapping.
  await selectArduinoProjectMode(page);
  await saved(page, projectId);
  const spatial = page.getByTestId('robotics-field-spatial');
  const canvas = spatial.locator('canvas');
  const orbit = fieldPrimaryButton(page, 'Перспектива');
  const top = fieldPrimaryButton(page, 'Сверху');
  const snap = page.getByRole('checkbox', { name: 'Привязка', exact: true });
  await expect(snap).not.toBeChecked();
  await orbit.click();
  await page.getByRole('button', { name: 'Показать поле целиком', exact: true }).click();
  await expect(spatial).toHaveAttribute('data-field-view', 'orbit');
  await expect(canvas).toHaveAttribute('data-rendered', 'true');

  type NativeDrag = { type: 'dragover' | 'drop'; x: number; y: number; paletteKind: string | null };
  const originalCanvas = await canvas.elementHandle();
  if (!originalCanvas) throw new Error('Original Perspective canvas missing');
  const native: NativeDrag[] = [];
  await page.exposeFunction('recordPerspectivePaletteDrag', (event: NativeDrag) =>
    native.push(event),
  );
  await canvas.evaluate((element) => {
    if (!(element instanceof HTMLCanvasElement)) throw new Error('Native field canvas missing');
    const capture = (
      window as Window & {
        recordPerspectivePaletteDrag?: (entry: NativeDrag) => Promise<unknown>;
      }
    ).recordPerspectivePaletteDrag;
    if (!capture) throw new Error('Native drag evidence binding missing');
    for (const type of ['dragover', 'drop'] as const) {
      element.addEventListener(
        type,
        (event) => {
          const format = 'application/x-asa-robotics-field-tool';
          if (!event.isTrusted || !event.dataTransfer?.types.includes(format)) return;
          void capture({
            type,
            x: event.clientX,
            y: event.clientY,
            paletteKind: type === 'drop' ? event.dataTransfer.getData(format) : null,
          });
        },
        { capture: true },
      );
    }
  });
  const writes: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (
      (path === `/api/projects/${projectId}` || path.startsWith(`/api/projects/${projectId}/`)) &&
      ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method())
    ) {
      writes.push(`${request.method()} ${path}`);
    }
  });
  type ScreenPoint = { x: number; y: number };
  type PlacementKind = 'wall' | 'ball' | 'can' | 'box';
  type Candidate = {
    kind: PlacementKind;
    key: string;
    xMeters: number;
    yMeters: number;
    valid: boolean;
    meshCount: number;
  };
  type PointMode = 'free' | 'outside-field' | 'invalid-wall-footprint';
  const renderSettled = () =>
    canvas.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
  const rayTarget = async (project: RoboticsProject, mode: PointMode, snapped: boolean) => {
    await renderSettled();
    return canvas.evaluate(
      (element, { world, mode, snapped }) => {
        if (!(element instanceof HTMLCanvasElement) || element.dataset.rendered !== 'true')
          throw new Error('A rendered Perspective canvas is required');
        const rect = element.getBoundingClientRect();
        const projection = JSON.parse(element.dataset.projection ?? 'null') as number[];
        const camera = JSON.parse(element.dataset.camera ?? 'null') as number[][];
        const position = camera?.[0],
          quaternion = camera?.[1];
        if (
          rect.width <= 0 ||
          rect.height <= 0 ||
          projection?.length !== 16 ||
          position?.length !== 3 ||
          quaternion?.length !== 4 ||
          ![...projection, ...position, ...quaternion].every(Number.isFinite)
        )
          throw new Error('Live Perspective camera readback is incomplete');

        // Independently unproject the actual CSS event point through the rendered matrix.
        // Use the public DOMMatrix and quaternion vector formula, not the application raycaster.
        const inverse = new DOMMatrix(projection).inverse();
        const [ox, oy, oz] = position as [number, number, number];
        const [qx, qy, qz, qw] = quaternion as [number, number, number, number];
        const groundAt = (x: number, y: number) => {
          const local = new DOMPoint(
            ((x - rect.left) / rect.width) * 2 - 1,
            1 - ((y - rect.top) / rect.height) * 2,
            0,
            1,
          ).matrixTransform(inverse);
          if (!local.w) return null;
          const vx = local.x / local.w,
            vy = local.y / local.w,
            vz = local.z / local.w;
          const tx = 2 * (qy * vz - qz * vy);
          const ty = 2 * (qz * vx - qx * vz);
          const tz = 2 * (qx * vy - qy * vx);
          const dx = vx + qw * tx + qy * tz - qz * ty;
          const dy = vy + qw * ty + qz * tx - qx * tz;
          const dz = vz + qw * tz + qx * ty - qy * tx;
          const t = -oz / dz;
          return Number.isFinite(t) && t >= 0
            ? { xMeters: ox + dx * t, yMeters: oy + dy * t }
            : null;
        };
        const field = world.field;
        const occupied = [
          {
            x: world.initialPose.xMeters,
            y: world.initialPose.yMeters,
            r: Math.hypot(world.robot.bodyLengthMeters, world.robot.bodyWidthMeters) / 2 + 0.09,
          },
          ...field.obstacles.map((wall) => ({
            x: wall.xMeters + wall.widthMeters / 2,
            y: wall.yMeters + wall.heightMeters / 2,
            r: Math.hypot(wall.widthMeters, wall.heightMeters) / 2,
          })),
          ...field.balls.map((ball) => ({
            x: ball.xMeters,
            y: ball.yMeters,
            r: ball.radiusMeters,
          })),
          ...(field.bodies ?? []).map((body) => ({
            x: body.xMeters,
            y: body.yMeters,
            r:
              body.kind === 'can'
                ? body.radiusMeters
                : Math.hypot(body.widthMeters, body.depthMeters) / 2,
          })),
        ];
        const round = (n: number) => Math.round(n * 10000) / 10000;
        const anchorAt = (ground: NonNullable<ReturnType<typeof groundAt>>) => {
          const grid = field.gridMeters;
          const coordinate = (n: number) =>
            snapped ? round(Math.round(round(n) / grid) * grid) : round(n);
          return { xMeters: coordinate(ground.xMeters), yMeters: coordinate(ground.yMeters) };
        };
        const admits = (ground: ReturnType<typeof groundAt>) => {
          if (mode === 'outside-field')
            return (
              !ground ||
              ground.xMeters < -0.04 ||
              ground.yMeters < -0.04 ||
              ground.xMeters > field.widthMeters + 0.04 ||
              ground.yMeters > field.heightMeters + 0.04
            );
          if (!ground) return false;
          const { xMeters: x, yMeters: y } = anchorAt(ground);
          if (mode === 'invalid-wall-footprint')
            return (
              x > field.widthMeters - 0.22 &&
              x < field.widthMeters - 0.035 &&
              y > 0.2 &&
              y < field.heightMeters - 0.2
            );
          // Leave clearance for the largest palette footprint and one pixel of native drag sampling.
          return (
            x >= 0.22 &&
            y >= 0.22 &&
            x <= field.widthMeters - 0.38 &&
            y <= field.heightMeters - 0.22 &&
            occupied.every((item) => Math.hypot(x - item.x, y - item.y) > item.r + 0.22)
          );
        };
        for (let y = Math.ceil(rect.top + 25); y < rect.bottom - 25; y += 9) {
          for (let x = Math.ceil(rect.left + 25); x < rect.right - 25; x += 9) {
            const hover = { x: x + 1, y: y + 1 };
            const ground = groundAt(hover.x, hover.y);
            if (!admits(groundAt(x, y)) || !admits(ground)) continue;
            if (
              document.elementFromPoint(x, y) !== element ||
              document.elementFromPoint(hover.x, hover.y) !== element
            )
              continue;
            return {
              approach: { x, y },
              hover,
              ground,
              anchor: ground ? anchorAt(ground) : null,
              viewport: rect.toJSON(),
              projection,
              camera,
            };
          }
        }
        throw new Error('No native Perspective target found for ' + mode);
      },
      { world: project.world, mode, snapped },
    );
  };
  const palette = page.getByTestId('robotics-field-palette');
  const readPreview = async () =>
    JSON.parse((await canvas.getAttribute('data-placement-preview')) ?? 'null') as Candidate | null;
  const nativeAt = async (
    start: number,
    type: NativeDrag['type'],
    point: ScreenPoint,
    paletteKind: PlacementKind | null = null,
  ) => {
    await expect
      .poll(() =>
        native
          .slice(start)
          .filter((event) => event.type === type)
          .at(-1),
      )
      .toEqual({
        type,
        x: point.x,
        y: point.y,
        paletteKind,
      });
  };
  const dragCardTo = async (card: Locator, target: Awaited<ReturnType<typeof rayTarget>>) => {
    await card.scrollIntoViewIfNeeded();
    const rect = await card.boundingBox();
    if (!rect) throw new Error('Visible native drag source is missing');
    const x = Math.round(rect.x + rect.width / 2),
      y = Math.round(rect.y + rect.height / 2);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(Math.round(rect.x) - 12, y, { steps: 4 });
    await page.mouse.move(target.approach.x, target.approach.y, { steps: 12 });
    await page.mouse.move(target.hover.x, target.hover.y);
  };
  const beginDrag = async (label: string, target: Awaited<ReturnType<typeof rayTarget>>) => {
    const card = palette.getByRole('button', { name: label, exact: true });
    await expect(card).toHaveAttribute('draggable', 'true');
    const start = native.length;
    await dragCardTo(card, target);
    await nativeAt(start, 'dragover', target.hover);
    return start;
  };
  const unchangedBeforeDrop = async (
    draft: Awaited<ReturnType<typeof readProject>>['draft'],
    writeCount: number,
  ) => {
    const row = (await readProject(page, projectId)).draft;
    expect(row.document).toEqual(draft.document);
    expect(row.revision).toBe(draft.revision);
    expect(writes).toHaveLength(writeCount);
  };

  const cases = [
    {
      kind: 'wall',
      label: 'Стена',
      list: 'obstacles',
      meshCount: 2,
      dimensions: { widthMeters: 0.3, heightMeters: 0.05 },
    },
    { kind: 'ball', label: 'Мяч', list: 'balls', meshCount: 3, dimensions: { radiusMeters: 0.06 } },
    {
      kind: 'can',
      label: 'Банка',
      list: 'bodies',
      // The lid now includes a separate recessed ring and drinking aperture.
      meshCount: 8,
      dimensions: { kind: 'can', radiusMeters: 0.033, heightMeters: 0.115 },
    },
    {
      kind: 'box',
      label: 'Брусок',
      list: 'bodies',
      meshCount: 1,
      dimensions: { kind: 'box', widthMeters: 0.03, depthMeters: 0.03, heightMeters: 0.03 },
    },
  ] as const;
  const initial = (await saved(page, projectId)).draft;
  let current = initial;
  let previous = initial;
  const observations: unknown[] = [];
  for (const item of cases) {
    const snapped = item.kind === 'box';
    if (snapped) {
      await top.click();
      await snap.check();
      await orbit.click();
      await expect(spatial).toHaveAttribute('data-field-view', 'orbit');
    }
    await showObjectCatalog(page);
    const target = await rayTarget(current.document, 'free', snapped);
    if (!target.anchor) throw new Error('Expected a feasible ground-plane anchor');
    const camera = await canvas.getAttribute('data-camera');
    const clock = await page.getByTestId('robotics-time').getAttribute('data-microseconds');
    const writeCount = writes.length;
    const start = await beginDrag(item.label, target);
    // The final native dragover can arrive before WebGL draws its frame.
    // Wait for that anchor, not an earlier valid point along the drag path.
    await expect.poll(readPreview).toMatchObject({
      kind: item.kind,
      valid: true,
      xMeters: expect.closeTo(target.anchor.xMeters, 8),
      yMeters: expect.closeTo(target.anchor.yMeters, 8),
    });
    const ghost = (await readPreview())!;
    expect(ghost.meshCount).toBe(item.meshCount);
    expect(ghost.xMeters).toBeCloseTo(target.anchor.xMeters, 8);
    expect(ghost.yMeters).toBeCloseTo(target.anchor.yMeters, 8);
    expect(await canvas.evaluate((node, original) => node === original, originalCanvas)).toBe(true);
    expect(await canvas.getAttribute('data-camera')).toBe(camera);
    await expect(spatial).toHaveAttribute('data-field-view', 'orbit');
    await unchangedBeforeDrop(current, writeCount);
    await page.screenshot({ path: `${EVIDENCE}/perspective-place-ghost-${item.kind}.png` });
    await page.mouse.up();
    await nativeAt(start, 'drop', target.hover, item.kind);
    await expect(canvas).toHaveAttribute('data-placement-preview', 'null');
    previous = current;
    current = (await saved(page, projectId)).draft;
    const keyKind = item.list === 'bodies' ? 'body' : item.kind;
    expect(ghost.key).toMatch(new RegExp('^' + keyKind + ':.'));
    const id = ghost.key.slice(keyKind.length + 1);
    const beforeList = previous.document.world.field[item.list] ?? [];
    const afterList = current.document.world.field[item.list] ?? [];
    expect(afterList).toHaveLength(beforeList.length + 1);
    const object = afterList.find((candidate) => candidate.id === id);
    if (!object) throw new Error('Committed native candidate key absent: ' + ghost.key);
    expect(object).toMatchObject({ id, ...item.dimensions });
    expect(object.xMeters).toBeCloseTo(target.anchor.xMeters, 8);
    expect(object.yMeters).toBeCloseTo(target.anchor.yMeters, 8);
    // A real Arduino field edit also refreshes the bound HC-SR04 at the
    // starting pose. Derive its echo from the expected geometry, keeping
    // the full-document equality check for unrelated circuit edits.
    const expectedWorld = {
      ...previous.document.world,
      field: { ...previous.document.world.field, [item.list]: [...beforeList, object] },
    };
    const sonar = measureRoboticsDistance(expectedWorld, expectedWorld.initialPose);
    if (sonar.status !== 'ok') throw new Error(sonar.message);
    const circuit = previous.document.circuit;
    expect(current.document).toEqual({
      ...previous.document,
      world: expectedWorld,
      circuit: {
        ...circuit,
        components: circuit.components.map((component) =>
          component.id === expectedWorld.bindings.distanceSensorId
            ? {
                ...component,
                stateProperties: {
                  ...component.stateProperties,
                  distanceMeters: sonar.distanceMeters,
                  echoAvailable: true,
                },
              }
            : component,
        ),
      },
    });
    expect(current.revision).toBe(previous.revision + 1);
    expect(await canvas.getAttribute('data-camera')).toBe(camera);
    expect(await page.getByTestId('robotics-time').getAttribute('data-microseconds')).toBe(clock);
    await expect(spatial).toHaveAttribute('data-field-view', 'orbit');
    observations.push({
      kind: item.kind,
      snapped,
      target,
      ghost,
      object,
      revision: current.revision,
    });
  }

  await top.click();
  await snap.uncheck();
  await orbit.click();
  await expect(spatial).toHaveAttribute('data-field-view', 'orbit');
  const negativeChecks: unknown[] = [];
  for (const mode of [
    'escape',
    'outside-viewport',
    'outside-field',
    'invalid-wall-footprint',
  ] as const) {
    await showObjectCatalog(page);
    const target = await rayTarget(
      current.document,
      mode === 'escape' || mode === 'outside-viewport' ? 'free' : mode,
      false,
    );
    const writesBefore = writes.length;
    const camera = await canvas.getAttribute('data-camera');
    const start = await beginDrag('Стена', target);
    if (mode === 'escape' || mode === 'outside-viewport') {
      await expect.poll(readPreview).toMatchObject({ valid: true });
      if (mode === 'escape') await page.keyboard.press('Escape');
      else await page.mouse.move(target.hover.x, Math.round(target.viewport.top) - 8, { steps: 5 });
      await expect(canvas).toHaveAttribute('data-placement-preview', 'null');
      if (mode === 'outside-viewport') {
        const reentered = native.length;
        await page.mouse.move(target.hover.x, target.hover.y, { steps: 5 });
        await nativeAt(reentered, 'dragover', target.hover);
        await expect(canvas).toHaveAttribute('data-placement-preview', 'null');
      }
    } else if (mode === 'invalid-wall-footprint') {
      await expect.poll(readPreview).toMatchObject({ kind: 'wall', valid: false, meshCount: 2 });
    } else {
      await expect(canvas).toHaveAttribute('data-placement-preview', 'null');
    }
    await unchangedBeforeDrop(current, writesBefore);
    await page.mouse.up();
    await expect(canvas).toHaveAttribute('data-placement-preview', 'null');
    await unchangedBeforeDrop(current, writesBefore);
    expect(await canvas.getAttribute('data-camera')).toBe(camera);
    negativeChecks.push({ mode, target, native: native.slice(start) });
  }
  await page.getByRole('button', { name: 'Отменить', exact: true }).click();
  expect((await saved(page, projectId)).draft.document).toEqual(previous.document);
  await page.getByRole('button', { name: 'Повторить', exact: true }).click();
  const redone = (await saved(page, projectId)).draft;
  expect(redone.document).toEqual(current.document);
  await page.screenshot({ path: `${EVIDENCE}/perspective-place-final-1440.png` });

  await showObjectCatalog(page);
  const blockedCard = palette.getByRole('button', { name: 'Стена', exact: true });
  await page.getByRole('button', { name: 'Запустить', exact: true }).click();
  await expect(blockedCard).toBeDisabled();
  await expect
    .poll(async () =>
      Number(await page.getByTestId('robotics-time').getAttribute('data-microseconds')),
    )
    .toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Пауза', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Продолжить', exact: true })).toBeEnabled();
  const paused = await page.getByTestId('robotics-time').getAttribute('data-microseconds');
  const pausedWrites = writes.length;
  await expect(blockedCard).toBeDisabled();
  await expect(blockedCard).toHaveAttribute('draggable', 'false');
  await dragCardTo(blockedCard, await rayTarget(redone.document, 'free', false));
  await page.mouse.up();
  await expect(canvas).toHaveAttribute('data-placement-preview', 'null');
  await unchangedBeforeDrop(redone, pausedWrites);
  expect(await page.getByTestId('robotics-time').getAttribute('data-microseconds')).toBe(paused);
  await page.getByRole('button', { name: 'Остановить', exact: true }).click();

  const url = page.url();
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('robotics-account-editor')).toBeVisible();
  const reopened = (await readProject(page, projectId)).draft;
  expect(reopened.document).toEqual(redone.document);
  expect(reopened.revision).toBe(redone.revision);
  writeFileSync(
    `${EVIDENCE}/perspective-place.json`,
    JSON.stringify(
      {
        profile: 'UI_ONLY',
        projectId,
        source: digest(reopened.document),
        observations,
        negativeChecks,
        paused,
      },
      null,
      2,
    ),
  );
  failures.assertEmpty();
});
