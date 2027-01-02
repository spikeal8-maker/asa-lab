import { setEditToolsOpen } from './electronics-edit-tools';
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { devices, expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import type { SchematicDocument } from '../apps/web/src/api';
import { collectBrowserFailures } from './browser-failures';
import { loginWithOrganization } from './organization-login';
import { e2eAdminPool, seedTeacher } from './seed';

// Immutable public revision dc6cd288-1334-429e-95be-d9edd952b86a. Only the
// public-view wrapper is converted to an editable project; owner data is intact.
const owner = JSON.parse(
  readFileSync(resolve('e2e/fixtures/owner-7ad29bb5-pin-setup-document.json'), 'utf8'),
) as SchematicDocument;
const ownerBoard = owner.components.find((c) => c.componentTypeId === 'arduino-uno')!;
const pins = [
  ...Array.from({ length: 14 }, (_, n) => String(n)),
  ...Array.from({ length: 6 }, (_, n) => `A${n}`),
];
const board = (doc: SchematicDocument, id = ownerBoard.id) =>
  doc.components.find((c) => c.id === id)!;
const source = (doc: SchematicDocument, id = ownerBoard.id) =>
  String(board(doc, id).stateProperties?.['arduinoSource']);
const workspace = (doc: SchematicDocument, id = ownerBoard.id) =>
  JSON.parse(String(board(doc, id).stateProperties?.['arduinoWorkspace']));

const touchPages = new WeakSet<Page>();

async function activate(control: Locator) {
  if (touchPages.has(control.page())) await control.tap();
  else await control.click();
}

async function checkInput(control: Locator) {
  await expect(control).not.toBeChecked();
  await activate(control);
  await expect(control).toBeChecked();
}

// Inspect rendered text, not just the checkbox rectangle. Each control may be
// scrolled into view, but only the modal may own that vertical scrolling.
async function settingsLayout(page: Page, dialog: Locator, info: TestInfo, evidencePrefix = '') {
  const snapshot = () =>
    dialog.evaluate((element) => ({
      top: element.scrollTop,
      height: element.clientHeight,
      contentHeight: element.scrollHeight,
      overflowY: getComputedStyle(element).overflowY,
      rect: element.getBoundingClientRect().toJSON(),
      pageX: window.scrollX,
      pageY: window.scrollY,
      ancestors: Array.from(
        (function* () {
          for (let node = element.parentElement; node; node = node.parentElement) yield node;
        })(),
      ).map((node) => ({ tag: node.tagName, top: node.scrollTop, left: node.scrollLeft })),
    }));
  const before = await snapshot();
  expect(before.overflowY).toMatch(/auto|scroll/);
  const evidence: unknown[] = [];
  const captions = dialog.locator('header strong, p, legend, label, footer button');
  for (const caption of await captions.all()) {
    await caption.scrollIntoViewIfNeeded();
    await expect(caption).toBeInViewport();
    const bounds = await caption.evaluate((element) => {
      const modal = element.closest('[role="dialog"]')!;
      const modalRect = modal.getBoundingClientRect();
      const rect = element.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(element);
      const lines = [...range.getClientRects()];
      const tolerance = 1;
      const inside = (r: DOMRect, outer: DOMRect) =>
        r.left >= outer.left - tolerance &&
        r.right <= outer.right + tolerance &&
        r.top >= outer.top - tolerance &&
        r.bottom <= outer.bottom + tolerance;
      return {
        text: element.textContent,
        bounded:
          inside(rect, modalRect) &&
          rect.left >= 0 &&
          rect.right <= innerWidth &&
          rect.top >= 0 &&
          rect.bottom <= innerHeight,
        fullText: lines.length > 0 && lines.every((line) => inside(line, rect)),
        noClipping: [...element.querySelectorAll('*'), element].every(
          (node) =>
            node.scrollWidth <= node.clientWidth + tolerance &&
            node.scrollHeight <= node.clientHeight + tolerance,
        ),
        modalNoHorizontalOverflow: modal.scrollWidth <= modal.clientWidth + tolerance,
        pageNoHorizontalOverflow:
          document.documentElement.scrollWidth <= innerWidth &&
          document.body.scrollWidth <= innerWidth,
      };
    });
    expect(bounds, `complete caption: ${bounds.text}`).toMatchObject({
      bounded: true,
      fullText: true,
      noClipping: true,
      modalNoHorizontalOverflow: true,
      pageNoHorizontalOverflow: true,
    });
    evidence.push(bounds);
  }
  for (const name of ['Применить', 'Отмена']) {
    const action = dialog.getByRole('button', { name, exact: true });
    await action.focus();
    await expect(action).toBeFocused();
    await expect(action).toBeInViewport();
  }
  const after = await snapshot();
  expect(after.pageX).toBe(before.pageX);
  expect(after.pageY).toBe(before.pageY);
  expect(after.ancestors).toEqual(before.ancestors);
  expect(after.rect).toEqual(before.rect);
  if (before.contentHeight > before.height) expect(after.top).toBeGreaterThan(before.top);
  await receipt(info, `${evidencePrefix}settings-layout`, { before, after, captions: evidence });
  await screenshot(info, `${evidencePrefix}settings-actions-reached`, dialog);
  // Restore the initial keyboard-trap position for the rest of the journey.
  const close = dialog.getByRole('button', { name: 'Закрыть настройки блоков' });
  await close.focus();
  await expect(close).toBeFocused();
  await expect(close).toBeInViewport();
}

async function receipt(info: TestInfo, name: string, value: unknown) {
  const path = info.outputPath(`${name}.json`);
  await writeFile(path, JSON.stringify(value, null, 2));
  await info.attach(name, { path, contentType: 'application/json' });
}

async function screenshot(info: TestInfo, name: string, target: Page | Locator) {
  const path = info.outputPath(`${name}.png`);
  await target.screenshot({ path });
  await info.attach(name, { path, contentType: 'image/png' });
}

async function serverDocument(page: Page, id: string): Promise<SchematicDocument> {
  const response = await page.request.get(`/api/projects/${id}`);
  expect(response.status()).toBe(200);
  return (await response.json()).draft.document;
}

async function project(page: Page, document: SchematicDocument) {
  const origin = new URL(page.url()).origin;
  const created = await page.request.post('/api/projects', {
    headers: { origin, 'idempotency-key': crypto.randomUUID() },
    data: {
      scope: 'personal',
      classroomId: null,
      module: 'electronics',
      title: '944 owner pin setup',
    },
  });
  expect(created.status()).toBe(201);
  const id = (await created.json()).project.id as string;
  const opened = await page.request.get(`/api/projects/${id}`);
  expect(opened.status()).toBe(200);
  const saved = await page.request.put(`/api/projects/${id}/draft`, {
    headers: { origin },
    data: {
      document,
      baseRevision: (await opened.json()).draft.revision,
      mutationId: crypto.randomUUID(),
    },
  });
  expect(saved.status()).toBe(200);
  await page.goto(`/#/home/${id}`);
  await expect(page.locator('.workbench-stage')).toBeVisible();
  await activate(page.getByRole('button', { name: 'Открыть редактор кода', exact: true }));
  return id;
}

async function settings(page: Page) {
  const menu = page.locator('.arduino-mode-menu');
  if ((await menu.getAttribute('open')) === null) await activate(menu.locator('summary'));
  await activate(page.getByRole('button', { name: 'Настройки блоков', exact: true }));
  const dialog = page.getByRole('dialog', {
    name: 'Настройки блоков — входные порты',
    exact: true,
  });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('checkbox')).toHaveCount(20);
  await expect(dialog.getByRole('button', { name: 'Закрыть настройки блоков' })).toBeFocused();
  return dialog;
}

async function selectCodeMode(page: Page, label: 'Блоки' | 'Блоки с текстом' | 'Текст') {
  const menu = page.locator('.arduino-mode-menu');
  const previous = await menu.locator('summary').innerText();
  if ((await menu.getAttribute('open')) === null) await activate(menu.locator('summary'));
  await activate(menu.getByRole('button', { name: label, exact: true }));
  if ((previous === 'Текст') !== (label === 'Текст')) {
    const confirmation = page.getByRole('dialog', { name: 'Продолжить?', exact: true });
    await expect(confirmation).toBeVisible();
    await activate(confirmation.getByRole('button', { name: 'Продолжить', exact: true }));
    await expect(confirmation).toHaveCount(0);
  }
  await expect(menu.locator('summary')).toHaveText(label);
}

// Robotics embeds the same dialog inside a clipped panel, in two different
// hosts. Viewport bounds alone cannot prove that its native targets are exposed.
async function settingsHostTargets(dialog: Locator, info: TestInfo, prefix: string) {
  const targets = [];
  for (const target of await dialog.locator('header button, label, footer button').all()) {
    await target.scrollIntoViewIfNeeded();
    await expect(target).toBeInViewport();
    const evidence = await target.evaluate((element) => {
      const modal = element.closest('[role="dialog"]')!.getBoundingClientRect();
      const host = element.closest('.arduino-code-panel')!.getBoundingClientRect();
      const rect = element.getBoundingClientRect();
      const input = element.querySelector('input');
      const inset = Math.min(4, rect.width / 4, rect.height / 4);
      const xs = [rect.left + inset, rect.left + rect.width / 2, rect.right - inset];
      const ys = [rect.top + inset, rect.top + rect.height / 2, rect.bottom - inset];
      const insideHost = (bounds: DOMRect) =>
        bounds.left >= host.left - 1 &&
        bounds.right <= host.right + 1 &&
        bounds.top >= host.top - 1 &&
        bounds.bottom <= host.bottom + 1;
      const inputRect = input?.getBoundingClientRect();
      const captionRect = element.querySelector(':scope > span')?.getBoundingClientRect();
      const inputHit = inputRect
        ? document.elementFromPoint(
            inputRect.left + inputRect.width / 2,
            inputRect.top + inputRect.height / 2,
          )
        : null;
      return {
        text: element.textContent,
        pin: input?.getAttribute('aria-label') ?? null,
        checked: input?.checked ?? null,
        disabled: input?.disabled ?? false,
        host: host.toJSON(),
        dialog: modal.toJSON(),
        rect: rect.toJSON(),
        inputRect: inputRect?.toJSON() ?? null,
        captionRect: captionRect?.toJSON() ?? null,
        checkboxAndNumberSameRow:
          !input ||
          Boolean(
            inputRect &&
            captionRect &&
            Math.max(inputRect.top, captionRect.top) <
              Math.min(inputRect.bottom, captionRect.bottom),
          ),
        dialogInsideHost: insideHost(modal),
        targetInsideHost: insideHost(rect),
        nativeHit: xs.every((x) =>
          ys.every((y) => element.contains(document.elementFromPoint(x, y))),
        ),
        nativeCheckboxTarget:
          !input || (input.disabled ? element.contains(inputHit) : inputHit === input),
      };
    });
    expect(evidence, `native Robotics target: ${evidence.pin ?? evidence.text}`).toMatchObject({
      dialogInsideHost: true,
      targetInsideHost: true,
      nativeHit: true,
      nativeCheckboxTarget: true,
      checkboxAndNumberSameRow: true,
    });
    if (evidence.disabled) {
      expect(evidence.checked).toBe(true);
      expect(evidence.text).toContain('(авто)');
    }
    targets.push(evidence);
  }
  expect(targets.filter((target) => target.pin).map((target) => target.pin)).toEqual(
    pins.map((pin) => `Входной порт ${pin}`),
  );
  expect(targets.filter((target) => target.disabled).map((target) => target.pin)).toEqual([
    'Входной порт 0',
    'Входной порт 2',
  ]);
  await receipt(info, `${prefix}native-targets`, targets);
  const close = dialog.getByRole('button', { name: 'Закрыть настройки блоков' });
  await close.scrollIntoViewIfNeeded();
  await close.focus();
  await expect(close).toBeFocused();
  await expect(close).toBeInViewport();
}

async function generated(page: Page) {
  const editor = page.getByRole('textbox', { name: 'Сгенерированный код Arduino', exact: true });
  await expect(editor).toBeVisible();
  return editor.inputValue();
}

function assertModes(text: string, inputs: string[]) {
  expect([...text.matchAll(/pinMode\((\w+), (INPUT|OUTPUT)\);/g)].map((m) => [m[1], m[2]])).toEqual(
    pins.map((pin) => [pin, inputs.includes(pin) ? 'INPUT' : 'OUTPUT']),
  );
  expect(text.split('void loop()')[1]).not.toContain('pinMode');
  expect(text).not.toContain('asaOutputPin');
}

async function save(page: Page, id: string, expected?: SchematicDocument) {
  const request = page.waitForRequest(
    (r) => r.method() === 'PUT' && new URL(r.url()).pathname === `/api/projects/${id}/draft`,
  );
  const saveButton = page.getByRole('button', { name: 'Сохранить проект', exact: true });
  await saveButton.scrollIntoViewIfNeeded();
  await expect(saveButton).toBeInViewport();
  await activate(saveButton);
  const sent = (await request).postDataJSON().document as SchematicDocument;
  if (expected) expect(sent).toEqual(expected);
  await expect(page.locator('.workbench-main')).toHaveAttribute(
    'data-project-save-status',
    'saved',
  );
  const persisted = await serverDocument(page, id);
  expect(persisted).toEqual(sent);
  return { sent, persisted };
}

// Observe real production Worker messages without intercepting requests, clock,
// calculations or delivery. Keep full preflight documents and compact electrical
// samples; the engine's opaque continuation is deliberately not interpreted.
async function observeWorker(page: Page) {
  await page.addInitScript(() => {
    const journal = { documents: [] as unknown[], samples: [] as unknown[] };
    (window as Window & { pinSetupWorker?: typeof journal }).pinSetupWorker = journal;
    window.Worker = new Proxy(window.Worker, {
      construct(target, args, newTarget) {
        const worker = Reflect.construct(target, args, newTarget) as Worker;
        if ((args[1] as WorkerOptions | undefined)?.name !== 'asa-electronics-simulation')
          return worker;
        const original = worker.postMessage.bind(worker);
        worker.postMessage = ((message: { kind?: string; document?: unknown }) => {
          if (message.kind === 'preflight') journal.documents.push(message.document);
          original(message);
        }) as Worker['postMessage'];
        worker.addEventListener('message', (event) => {
          const r = event.data;
          if (r.kind !== 'advance' || !r.ok || !r.advance.result) return;
          journal.samples.push({
            at: r.advance.committedHorizonMicroseconds,
            status: r.advance.executionStatus,
            solved: r.advance.result.solved,
            leds: r.advance.result.components.map(
              (c: {
                componentId: string;
                brightness?: number;
                current: number;
                terminalVoltages: Record<string, number>;
              }) => ({
                id: c.componentId,
                brightness: c.brightness,
                current: c.current,
                terminalVoltages: c.terminalVoltages,
              }),
            ),
            diagnostics: r.advance.diagnostics,
          });
        });
        return worker;
      },
    });
  });
}

async function boardIsolation(page: Page, info: TestInfo) {
  const text =
    '// owner text: retain spaces and newline\nvoid setup() { }\nvoid loop() { delay(10); }\n';
  const read = (id: string, type: string, pin: string, next?: unknown) => ({
    type: 'asa_var_set',
    id,
    fields: { NAME: { id: 'reading-variable' } },
    inputs: {
      VALUE: {
        block: {
          type,
          id: `${id}-read`,
          inputs: {
            PIN: {
              shadow: {
                type: type === 'asa_analog_read' ? 'asa_analog_pin' : 'asa_pin',
                id: `${id}-pin`,
                fields: { VALUE: pin },
              },
            },
          },
        },
      },
    },
    ...(next ? { next: { block: next } } : {}),
  });
  const blocks = JSON.stringify({
    blocks: {
      languageVersion: 0,
      blocks: [
        {
          type: 'asa_setup',
          id: 'settings-setup',
          x: 24,
          y: 24,
          inputs: {
            DO: {
              block: {
                type: 'asa_comment',
                id: 'settings-comment',
                fields: { TEXT: 'native settings edit' },
                next: {
                  block: read(
                    'digital',
                    'asa_digital_read',
                    '2',
                    read('analog', 'asa_analog_read', 'A1'),
                  ),
                },
              },
            },
          },
        },
        { type: 'asa_loop', id: 'settings-loop', x: 24, y: 240 },
      ],
    },
    variables: [{ name: 'reading', id: 'reading-variable', type: '' }],
  });
  const a = structuredClone(ownerBoard);
  a.id = 'input-board';
  a.name = 'Input board';
  a.position = { x: 200, y: 200 };
  a.stateProperties = {
    arduinoCodeMode: 'blocks-text',
    arduinoWorkspace: blocks,
    arduinoSource: '',
    arduinoInputPins: [],
  };
  const b = structuredClone(a);
  b.id = 'text-board';
  b.name = 'Text board';
  b.position = { x: 600, y: 200 };
  b.stateProperties = {
    arduinoCodeMode: 'text',
    arduinoWorkspace: '',
    arduinoSource: text,
    arduinoInputPins: ['13'],
    arduinoSerialOpen: false,
    arduinoBaudRate: 9600,
  };
  const fixture: SchematicDocument = {
    schemaVersion: 4,
    components: [a, b],
    connections: [],
    viewport: { x: 0, y: 0, zoom: 1 },
    simulation: { running: false, maxIterations: 24 },
  };
  const id = await project(page, fixture);
  let dialog = await settings(page);
  for (const pin of ['2', 'A1']) {
    const input = dialog.getByRole('checkbox', { name: `Входной порт ${pin}`, exact: true });
    await expect(input).toBeChecked();
    await expect(input).toBeDisabled();
    await expect(input.locator('..')).toContainText('(авто)');
  }
  await activate(dialog.getByRole('button', { name: 'Применить', exact: true }));
  assertModes(await generated(page), ['2', 'A1']);
  const baseline = await save(page, id);
  const blockWorkspace = page.getByTestId('arduino-block-workspace');
  const edited = blockWorkspace.locator('[data-id="settings-comment"] > .blocklyEditableField');
  await expect(edited).toHaveCount(1);
  await expect(edited).toBeVisible();
  const programGeometry = () =>
    blockWorkspace.locator('.blocklyDraggable[data-id]').evaluateAll((elements) =>
      elements
        .filter((element) => !element.closest('.blocklyFlyout'))
        .map((element) => ({
          id: element.getAttribute('data-id'),
          transform: element.getAttribute('transform'),
          fields: Array.from(
            element.querySelectorAll('.blocklyFieldText'),
            (field) => field.textContent,
          ),
        })),
    );
  const beforeCenter = await programGeometry();
  if (touchPages.has(page)) {
    await activate(page.getByRole('button', { name: 'Развернуть код', exact: true }));
    await expect(page.locator('.workbench-shell')).toHaveClass(/\bcode-expanded\b/);
    await expect(
      page.getByRole('button', { name: 'Код на половину экрана', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
    await expect(blockWorkspace).toBeVisible();
    await expect
      .poll(() =>
        blockWorkspace.locator('g.blocklyZoomReset').evaluate((element) => {
          const bounds = element
            .closest('[data-testid="arduino-block-workspace"]')!
            .getBoundingClientRect();
          const rect = element.getBoundingClientRect();
          return (
            rect.top >= bounds.top &&
            rect.bottom <= bounds.bottom &&
            rect.left >= bounds.left &&
            rect.right <= bounds.right
          );
        }),
      )
      .toBe(true);
  }
  // Use the user's native viewport control, preserving saved block coordinates.
  // Tapping outside the mode menu must dismiss its overlay on narrow screens.
  await activate(blockWorkspace.locator('g.blocklyZoomReset'));
  await expect(page.locator('.arduino-mode-menu')).not.toHaveAttribute('open', '');
  if (page.viewportSize()?.width === 320) {
    // The 320px workspace needs native zoom and pan: the fixed category bar
    // can cover an editable field. Keep saved block coordinates exact.
    for (let i = 0; i < 4; i++) {
      await activate(blockWorkspace.locator('g.blocklyZoomOut'));
    }
    // A 320px viewport leaves a narrow canvas beside the fixed Blockly
    // categories. Pan the native workspace, not the saved blocks, until the
    // real editable field can receive a touch at its centre.
    const host = await blockWorkspace.boundingBox();
    if (!host) throw new Error('Blockly canvas is not visible');
    const canHitField = () =>
      edited.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return element.contains(
          document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
        );
      });
    for (let attempt = 0; attempt < 3 && !(await canHitField()); attempt++) {
      const y = host.y + host.height - 42;
      await page.mouse.move(host.x + host.width - 55, y);
      await page.mouse.down();
      await page.mouse.move(host.x + host.width - 8, y, { steps: 8 });
      await page.mouse.up();
    }
    // The following hit-test and programGeometry assertion verify that this
    // user gesture exposes the field without moving any stored block.
  }
  await expect
    .poll(() =>
      edited.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return element.contains(
          document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
        );
      }),
    )
    .toBe(true);
  expect(await programGeometry()).toEqual(beforeCenter);
  if (touchPages.has(page)) {
    // Pinned Blockly uses the browser's native prompt for mobile text fields.
    const edit = page.waitForEvent('dialog').then(async (dialog) => {
      expect(dialog.type()).toBe('prompt');
      expect(dialog.defaultValue()).toBe('native settings edit');
      await dialog.accept('native settings edit committed');
    });
    await Promise.all([edit, activate(edited)]);
  } else {
    await activate(edited);
    const field = page.locator('input.blocklyHtmlInput');
    await expect(field).toBeVisible();
    await field.fill('native settings edit committed');
    await field.press('Enter');
  }
  // Open settings immediately after a genuine Blockly field event. No fake DOM
  // input or workspace API substitutes for the pending native edit.
  dialog = await settings(page);
  await checkInput(dialog.getByRole('checkbox', { name: 'Входной порт 12', exact: true }));
  await activate(dialog.getByRole('button', { name: 'Применить', exact: true }));
  const native = await save(page, id);
  assertModes(source(native.sent, a.id), ['2', 'A1', '12']);
  expect(source(native.sent, a.id)).toContain('// native settings edit committed');
  const expectedWorkspace = workspace(baseline.sent, a.id);
  expectedWorkspace.blocks.blocks[0].inputs.DO.block.fields.TEXT = 'native settings edit committed';
  const nativeWorkspace = workspace(native.sent, a.id);
  // Blockly's native field edit omits only the optional empty variable type.
  // Assert that exact canonicalization; compare every other workspace field strictly.
  const expectedReading = expectedWorkspace.variables?.find(
    (variable) => variable.id === 'reading-variable',
  );
  const actualReading = nativeWorkspace.variables?.find(
    (variable) => variable.id === 'reading-variable',
  );
  if (!expectedReading || !actualReading) {
    throw new Error('Blockly lost the reading variable after native edit');
  }
  expect(expectedReading.type).toBe('');
  expect(actualReading.type).toBeUndefined();
  delete expectedReading.type;
  expect(nativeWorkspace).toEqual(expectedWorkspace);
  expect(board(native.sent, b.id)).toEqual(board(baseline.sent, b.id));
  const select = page.getByRole('combobox', { name: 'Программируемая плата', exact: true });
  await select.selectOption(b.id);
  const editor = page.getByRole('textbox', { name: 'Код Arduino C++', exact: true });
  await expect(editor).toHaveValue(text);
  // Text C++ must not expose inert block-only GPIO settings. Keep the
  // pre-existing inputPins as stored data for the other editor modes.
  const textModeMenu = page.locator('.arduino-mode-menu');
  if ((await textModeMenu.getAttribute('open')) === null) {
    await activate(textModeMenu.locator('summary'));
  }
  await expect(
    textModeMenu.getByRole('button', { name: 'Настройки блоков', exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole('dialog', { name: 'Настройки блоков — входные порты', exact: true }),
  ).toHaveCount(0);
  await activate(textModeMenu.getByRole('button', { name: 'Блоки', exact: true }));
  const confirmation = page.getByRole('dialog', { name: 'Продолжить?', exact: true });
  // An explicitly stored empty workspace is preserved (Issue #865); unlike
  // an absent workspace, it must not trigger starter-block replacement.
  await expect(confirmation).toContainText('Текущий текстовый код сохранится до изменения блоков.');
  await expect(confirmation).not.toContainText('будет заменён стартовым примером');
  await activate(confirmation.getByRole('button', { name: 'Отмена', exact: true }));
  await expect(editor).toHaveValue(text);

  const editedText = text.replace('delay(10)', 'delay(11)');
  await editor.fill(editedText);
  await expect(editor).toHaveValue(editedText);
  const expected = structuredClone(native.persisted);
  board(expected, b.id).stateProperties!['arduinoSource'] = editedText;
  expect(board(expected, b.id).stateProperties!['arduinoInputPins']).toEqual(['13']);
  const saved = await save(page, id, expected);
  await expect(editor).toHaveValue(editedText);
  await select.selectOption(a.id);
  dialog = await settings(page);
  await expect(
    dialog.getByRole('checkbox', { name: 'Входной порт 12', exact: true }),
  ).toBeChecked();
  await expect(
    dialog.getByRole('checkbox', { name: 'Входной порт A0', exact: true }),
  ).not.toBeChecked();
  await activate(dialog.getByRole('button', { name: 'Отмена', exact: true }));
  await page.reload();
  await expect(page.locator('.workbench-stage')).toBeVisible();
  await activate(page.getByRole('button', { name: 'Открыть редактор кода', exact: true }));
  await select.selectOption(b.id);
  await expect(editor).toHaveValue(editedText);
  const reopenedMenu = page.locator('.arduino-mode-menu');
  if ((await reopenedMenu.getAttribute('open')) === null) {
    await activate(reopenedMenu.locator('summary'));
  }
  await expect(
    reopenedMenu.getByRole('button', { name: 'Настройки блоков', exact: true }),
  ).toHaveCount(0);
  expect(await serverDocument(page, id)).toEqual(expected);
  await receipt(info, 'native-edit-board-isolation-text-preservation', {
    baseline,
    native,
    expected,
    ...saved,
    reopened: await serverDocument(page, id),
  });
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
  { width: 320, height: 700 },
]) {
  const mobile = viewport.width <= 390;
  const run = test.extend({
    viewport,
    isMobile: mobile,
    hasTouch: mobile,
    ...(mobile
      ? {
          userAgent: devices['Pixel 7'].userAgent,
          deviceScaleFactor: devices['Pixel 7'].deviceScaleFactor,
        }
      : {}),
  });
  run(
    `944 owner setup and input settings ${viewport.width}x${viewport.height}`,
    async ({ page }, info) => {
      // New full journey budget, including real multi-effect simulation; no retries.
      test.setTimeout(180_000);
      expect(page.context().browser()?.browserType().name()).toBe('chromium');
      if (mobile) touchPages.add(page);
      const capabilities = await page.evaluate(() => ({
        touch: navigator.maxTouchPoints > 0,
        coarse: matchMedia('(pointer: coarse)').matches,
        mobileAgent: /Mobile/.test(navigator.userAgent),
      }));
      expect(capabilities).toEqual({ touch: mobile, coarse: mobile, mobileAgent: mobile });
      expect(page.viewportSize()).toEqual(viewport);
      await receipt(info, 'browser-capabilities', { viewport, mobile, ...capabilities });
      const failures = collectBrowserFailures(page, { allowAnonymousSessionProbe: true });
      const events: unknown[] = [];
      page.on('console', (m) =>
        events.push({ kind: 'console', type: m.type(), text: m.text(), location: m.location() }),
      );
      page.on('pageerror', (e) => events.push({ kind: 'pageerror', message: e.message }));
      await observeWorker(page);
      const pool = e2eAdminPool();
      try {
        const teacher = await seedTeacher(pool, `pin-setup-944-${viewport.width}`);
        await loginWithOrganization(page, teacher);
        const document = structuredClone(owner);
        board(document).stateProperties!['arduinoCodeMode'] = 'blocks-text';
        expect(document.components).toHaveLength(21);
        expect(document.connections).toHaveLength(30);
        const id = await project(page, document);
        const originalBlocks = workspace(owner);
        // Preserve the owner's complete Blockly variable metadata, including empty type.
        // Native Save must retain all saved blocks and their coordinates exactly.
        let dialog = await settings(page);
        await settingsLayout(page, dialog, info);
        for (const pin of pins) {
          const checkbox = dialog.getByRole('checkbox', {
            name: `Входной порт ${pin}`,
            exact: true,
          });
          await checkbox.scrollIntoViewIfNeeded();
          await expect(checkbox).toBeInViewport();
          await expect(checkbox).not.toBeChecked();
          expect(
            await checkbox.evaluate((element) => {
              const rect = element.getBoundingClientRect();
              if (
                !(element instanceof HTMLInputElement) ||
                element.type !== 'checkbox' ||
                !(element.parentElement instanceof HTMLLabelElement) ||
                element.parentElement.control !== element ||
                element.closest('[role="dialog"]')?.getAttribute('aria-label') !==
                  'Настройки блоков — входные порты'
              )
                return false;
              return (
                document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) ===
                element
              );
            }),
            `native hit target for ${pin}`,
          ).toBe(true);
        }
        // Apply commits regenerated source and the original block document together.
        await activate(dialog.getByRole('button', { name: 'Применить', exact: true }));
        const initialSource = await generated(page);
        assertModes(initialSource, []);
        const expanded = String(ownerBoard.stateProperties!['arduinoSource']).replace(
          /\{\s*int asaOutputPin = ([^;]+);\s*pinMode\(asaOutputPin, OUTPUT\);\s*digitalWrite\(asaOutputPin, (HIGH|LOW)\);\s*\}/g,
          'digitalWrite($1, $2);',
        );
        expect(initialSource.split('void loop()')[1]!.replace(/\s/g, '')).toBe(
          expanded.split('void loop()')[1]!.replace(/\s/g, ''),
        );
        const baseline = await save(page, id);
        expect(workspace(baseline.sent)).toEqual(originalBlocks);
        expect(baseline.sent.connections).toEqual(owner.connections);
        await receipt(info, 'owner-baseline', baseline);

        dialog = await settings(page);
        await checkInput(dialog.getByRole('checkbox', { name: 'Входной порт 12', exact: true }));
        await activate(dialog.getByRole('button', { name: 'Отмена', exact: true }));
        expect(await generated(page)).toBe(initialSource);
        dialog = await settings(page);
        await expect(
          dialog.getByRole('checkbox', { name: 'Входной порт 12', exact: true }),
        ).not.toBeChecked();
        await checkInput(dialog.getByRole('checkbox', { name: 'Входной порт A0', exact: true }));
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
        await expect(
          page.getByRole('button', { name: 'Настройки блоков', exact: true }),
        ).toBeFocused();
        dialog = await settings(page);
        await expect(
          dialog.getByRole('checkbox', { name: 'Входной порт A0', exact: true }),
        ).not.toBeChecked();
        const close = dialog.getByRole('button', { name: 'Закрыть настройки блоков' });
        await close.press('Shift+Tab');
        await expect(dialog.getByRole('button', { name: 'Отмена', exact: true })).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(close).toBeFocused();
        for (const pin of ['12', 'A0']) {
          const checkbox = dialog.getByRole('checkbox', {
            name: `Входной порт ${pin}`,
            exact: true,
          });
          await checkbox.scrollIntoViewIfNeeded();
          if (mobile) await activate(checkbox);
          else await checkbox.press('Space');
          await expect(checkbox).toBeChecked();
        }
        await screenshot(info, 'settings', dialog);
        await activate(dialog.getByRole('button', { name: 'Применить', exact: true }));
        // No debounce sleep or intermediate server poll between Apply and Save.
        const expected = structuredClone(baseline.persisted);
        board(expected).stateProperties!['arduinoInputPins'] = ['12', 'A0'];
        board(expected).stateProperties!['arduinoSource'] = initialSource
          .replace('pinMode(12, OUTPUT)', 'pinMode(12, INPUT)')
          .replace('pinMode(A0, OUTPUT)', 'pinMode(A0, INPUT)');
        const changed = await save(page, id, expected);
        assertModes(await generated(page), ['12', 'A0']);
        await receipt(info, 'desired-request-server', { expected, ...changed });

        await setEditToolsOpen(page, true, touchPages.has(page));
        await activate(page.getByRole('button', { name: 'Отменить (Ctrl+Z)', exact: true }));
        await setEditToolsOpen(page, false, touchPages.has(page));
        expect(await generated(page)).toBe(initialSource);
        dialog = await settings(page);
        await expect(
          dialog.getByRole('checkbox', { name: 'Входной порт 12', exact: true }),
        ).not.toBeChecked();
        await activate(dialog.getByRole('button', { name: 'Отмена', exact: true }));
        await setEditToolsOpen(page, true, touchPages.has(page));
        await activate(page.getByRole('button', { name: 'Повторить (Ctrl+Shift+Z)', exact: true }));
        await setEditToolsOpen(page, false, touchPages.has(page));
        expect(await generated(page)).toBe(source(expected));
        dialog = await settings(page);
        for (const pin of ['12', 'A0'])
          await expect(
            dialog.getByRole('checkbox', { name: `Входной порт ${pin}`, exact: true }),
          ).toBeChecked();
        await activate(dialog.getByRole('button', { name: 'Отмена', exact: true }));
        await page.reload();
        await expect(page.locator('.workbench-stage')).toBeVisible();
        await activate(page.getByRole('button', { name: 'Открыть редактор кода', exact: true }));
        expect(await generated(page)).toBe(source(expected));
        expect(await serverDocument(page, id)).toEqual(expected);
        dialog = await settings(page);
        for (const pin of ['12', 'A0'])
          await expect(
            dialog.getByRole('checkbox', { name: `Входной порт ${pin}`, exact: true }),
          ).toBeChecked();
        await activate(dialog.getByRole('button', { name: 'Отмена', exact: true }));
        await receipt(info, 'reopened', await serverDocument(page, id));

        await activate(page.getByRole('button', { name: 'Закрыть редактор кода', exact: true }));
        await activate(page.getByRole('button', { name: 'Начать моделирование', exact: true }));
        const observations = () =>
          page.evaluate(
            () =>
              (
                window as Window & {
                  pinSetupWorker?: {
                    documents: SchematicDocument[];
                    samples: Array<{
                      at: number;
                      solved: boolean;
                      status: string;
                      diagnostics: unknown[];
                      leds: Array<{
                        id: string;
                        brightness?: number;
                        current: number;
                        terminalVoltages: Record<string, number>;
                      }>;
                    }>;
                  };
                }
              ).pinSetupWorker!,
          );
        // Cross multiple phases of the actual owner effect sequence using committed
        // engine horizons. This is output evidence, never a wall-clock speed claim.
        await expect
          .poll(
            () =>
              page.evaluate(() =>
                (
                  window as Window & {
                    pinSetupWorker?: { samples: Array<{ at: number }> };
                  }
                ).pinSetupWorker!.samples.some((s) => s.at >= 22_000_000),
              ),
            { timeout: 120_000 },
          )
          .toBe(true);
        const worker = await observations();
        expect(worker.documents.some((d) => source(d) === source(expected))).toBe(true);
        const ledIds = owner.components
          .filter((c) => c.componentTypeId === 'led-5mm')
          .map((c) => c.id);
        const samples = worker.samples.filter((s) => s.solved);
        expect(samples.length).toBeGreaterThan(2);
        expect(samples.every((s) => s.status !== 'fault' && s.diagnostics.length === 0)).toBe(true);
        // Inspect the complete journal in JS; per-value Playwright assertions would
        // create tens of thousands of reporter steps before the next native action.
        const invalidElectricalValues: string[] = [];
        for (const [sampleIndex, sample] of worker.samples.entries()) {
          for (const component of sample.leds) {
            const location = `sample ${sampleIndex} at ${sample.at}us component ${component.id}`;
            if (!Number.isFinite(component.current))
              invalidElectricalValues.push(`${location} current=${String(component.current)}`);
            for (const [pin, voltage] of Object.entries(component.terminalVoltages)) {
              if (!Number.isFinite(voltage))
                invalidElectricalValues.push(
                  `${location} terminalVoltages.${pin}=${String(voltage)}`,
                );
            }
          }
        }
        expect(invalidElectricalValues).toEqual([]);
        const highPins = new Set<string>();
        for (const sample of samples) {
          for (const component of sample.leds) {
            if (component.id !== ownerBoard.id) continue;
            for (const [pin, voltage] of Object.entries(component.terminalVoltages)) {
              if (/^d(?:[0-9]|1[01])$/.test(pin) && voltage > 4) highPins.add(pin);
            }
          }
        }
        expect([...highPins].sort()).toEqual(
          Array.from({ length: 12 }, (_, pin) => `d${pin}`).sort(),
        );
        const signatures = new Set(
          samples.map((s) =>
            JSON.stringify(
              s.leds.filter((c) => ledIds.includes(c.id)).map((c) => (c.brightness ?? 0) > 0),
            ),
          ),
        );
        expect(signatures.size).toBeGreaterThan(2);
        for (const phase of [
          [0, 5_000_000],
          [5_000_000, 10_000_000],
          [10_000_000, 20_000_000],
          [20_000_000, 22_000_001],
        ]) {
          expect(
            samples.some(
              (s) =>
                s.at >= phase[0]! &&
                s.at < phase[1]! &&
                s.leds.some((c) => ledIds.includes(c.id) && (c.brightness ?? 0) > 0),
            ),
          ).toBe(true);
        }
        await receipt(info, 'worker-electrical-effects', worker);
        await screenshot(info, 'owner-effects', page);
        await activate(page.getByRole('button', { name: 'Остановить моделирование', exact: true }));
        await page.goto('/#/home');
        await boardIsolation(page, info);
        failures.assertEmpty();
      } finally {
        await receipt(info, 'complete-console-journal', { events, counts: failures.counts });
        await pool.end();
      }
    },
  );

  run(
    `1220 shared Arduino settings in Robotics ${viewport.width}x${viewport.height}`,
    async ({ page }, info) => {
      // Initial UI-only budget: real login plus two hosts with two modal modes.
      test.setTimeout(120_000);
      expect(page.context().browser()?.browserType().name()).toBe('chromium');
      expect(page.viewportSize()).toEqual(viewport);
      if (mobile) touchPages.add(page);
      const failures = collectBrowserFailures(page, { allowAnonymousSessionProbe: true });
      const events: unknown[] = [];
      const hosts: unknown[] = [];
      page.on('console', (m) =>
        events.push({ kind: 'console', type: m.type(), text: m.text(), location: m.location() }),
      );
      page.on('pageerror', (e) => events.push({ kind: 'pageerror', message: e.message }));
      const pool = e2eAdminPool();
      try {
        const teacher = await seedTeacher(pool, `robotics-settings-1220-${viewport.width}`);
        await loginWithOrganization(page, teacher);
        const created = await page.request.post('/api/projects', {
          headers: { origin: new URL(page.url()).origin, 'idempotency-key': crypto.randomUUID() },
          data: {
            scope: 'personal',
            classroomId: null,
            module: 'robotics',
            title: '1220 shared Arduino settings',
          },
        });
        expect(created.status()).toBe(201);
        const id = (await created.json()).project.id as string;
        await page.goto(`/#/home/${id}?module=robotics`);
        await expect(page.getByTestId('robotics-account-editor')).toBeVisible();
        const panel = page.locator('#robotics-panel-program');
        const textEditor = page.getByRole('textbox', { name: 'Код Arduino C++', exact: true });
        let manualSource: string | undefined;
        for (const host of ['code-tab', 'electronics-drawer']) {
          if (host === 'code-tab') {
            await activate(page.getByRole('tab', { name: 'Код', exact: true }));
            const arduino = page.getByRole('button', { name: 'Arduino', exact: true });
            await activate(arduino);
            await expect(arduino).toHaveAttribute('aria-pressed', 'true');
            const workspace = panel.getByTestId('arduino-block-workspace');
            await expect(workspace).toBeVisible();
            // The blank program has no inferred inputs. Load the real Serial +
            // ultrasonic example to exercise automatic D0 and D2 on both hosts.
            await activate(panel.locator('.robotics-code-extras > summary'));
            page.once('dialog', (dialog) => dialog.accept());
            await panel
              .getByRole('combobox', { name: 'Пример программы', exact: true })
              .selectOption('safe-rover');
            await expect(
              workspace.locator('.blocklyBlockCanvas .asa_serial_read').first(),
            ).toBeAttached();
            const extras = panel.locator('.robotics-code-extras');
            if (await extras.evaluate((node) => node.hasAttribute('open')))
              await activate(extras.locator(':scope > summary'));
            await expect(panel).toHaveAttribute('role', 'tabpanel');
            await expect(panel).toHaveAttribute('data-drawer-open', 'false');
          } else {
            await activate(page.getByRole('tab', { name: 'Электроника', exact: true }));
            await activate(page.getByRole('button', { name: 'Открыть код', exact: true }));
            await expect(panel).toHaveAttribute('role', 'region');
            await expect(panel).toHaveAttribute('aria-label', 'Выдвижной редактор кода Arduino');
            await expect(panel).toHaveAttribute('data-drawer-open', 'true');
          }
          await expect(panel).toBeVisible();
          if (manualSource !== undefined) await expect(textEditor).toHaveValue(manualSource);
          for (const [mode, label] of [
            ['blocks', 'Блоки'],
            ['blocks-text', 'Блоки с текстом'],
          ] as const) {
            await selectCodeMode(page, label);
            const prefix = `robotics-${host}-${mode}-`;
            let dialog = await settings(page);
            await expect(dialog).toContainText('Ручной C++ не изменяется.');
            await settingsLayout(page, dialog, info, prefix);
            await settingsHostTargets(dialog, info, prefix);
            await screenshot(info, `${prefix}settings`, page);
            // Inferred GPIO remain checked/read-only; exercise a real editable pin.
            const editable = dialog.locator('input[type="checkbox"]:not(:disabled)').first();
            const original = await editable.isChecked();
            await activate(editable);
            await expect(editable).toBeChecked({ checked: !original });
            await activate(dialog.getByRole('button', { name: 'Отмена', exact: true }));
            await expect(dialog).toHaveCount(0);
            await expect(
              page.getByRole('button', { name: 'Настройки блоков', exact: true }),
            ).toBeFocused();
            dialog = await settings(page);
            await expect(editable).toBeChecked({ checked: original });
            await activate(editable);
            await expect(editable).toBeChecked({ checked: !original });
            await page.keyboard.press('Escape');
            await expect(dialog).toHaveCount(0);
            await expect(
              page.getByRole('button', { name: 'Настройки блоков', exact: true }),
            ).toBeFocused();
            dialog = await settings(page);
            await expect(editable).toBeChecked({ checked: original });
            const close = dialog.getByRole('button', { name: 'Закрыть настройки блоков' });
            await close.press('Shift+Tab');
            await expect(dialog.getByRole('button', { name: 'Отмена', exact: true })).toBeFocused();
            await page.keyboard.press('Tab');
            await expect(close).toBeFocused();
            await activate(dialog.getByRole('button', { name: 'Применить', exact: true }));
            await expect(dialog).toHaveCount(0);
            await expect(
              page.getByRole('button', { name: 'Настройки блоков', exact: true }),
            ).toBeFocused();
          }
          const generatedSource = await generated(page);
          await selectCodeMode(page, 'Текст');
          await expect(textEditor).toHaveValue(generatedSource);
          manualSource = `// 1220 ${host}: preserve manual C++ and newline\n${generatedSource}`;
          await textEditor.fill(manualSource);
          const menu = page.locator('.arduino-mode-menu');
          await activate(menu.locator('summary'));
          await expect(
            menu.getByRole('button', { name: 'Настройки блоков', exact: true }),
          ).toHaveCount(0);
          await expect(
            page.getByRole('dialog', { name: 'Настройки блоков — входные порты', exact: true }),
          ).toHaveCount(0);
          await expect(textEditor).toHaveValue(manualSource);
          await screenshot(info, `robotics-${host}-text`, page);
          await activate(menu.locator('summary'));
          // A mode-only round trip preserves manual text; Apply in a block
          // mode is a separate, explicit regeneration operation tested above.
          await selectCodeMode(page, 'Блоки с текстом');
          expect(await generated(page)).toBe(manualSource);
          await selectCodeMode(page, 'Текст');
          await expect(textEditor).toHaveValue(manualSource);
          hosts.push({ host, generatedSource, manualSource });
        }
        await activate(page.getByRole('tab', { name: 'Код', exact: true }));
        await expect(textEditor).toHaveValue(manualSource!);
        failures.assertEmpty();
      } finally {
        await receipt(info, 'robotics-shared-hosts', {
          viewport,
          mobile,
          hosts,
          events,
          counts: failures.counts,
        });
        await pool.end();
      }
    },
  );
}
