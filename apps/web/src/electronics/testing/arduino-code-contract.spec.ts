import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ARDUINO_BLOCK_SUPPORT, ARDUINO_TEXT_COMMAND_SUPPORT } from '@asa-lab/electronics';
import { ARDUINO_COMPLETIONS } from '../arduino-source-language';
import webViteConfig from '../../../vite.config';

const electronicsRoot = resolve(process.cwd(), 'apps/web/src/electronics');
// Definitions/format/theme are now shared with the read-only viewer. Keep the
// same contract assertions over their canonical sources rather than the old file layout.
const blocksSource = [
  'arduino-blocks.ts',
  'arduino-block-definitions.ts',
  'arduino-block-schema.ts',
]
  .map((file) => readFileSync(resolve(electronicsRoot, file), 'utf8'))
  .join('\n');
const blockUiSource = ['arduino-block-ui.ts', 'arduino-block-appearance.ts']
  .map((file) => readFileSync(resolve(electronicsRoot, file), 'utf8'))
  .join('\n');
const panelShell = readFileSync(resolve(electronicsRoot, 'ArduinoCodePanel.tsx'), 'utf8');
const blockEditor = readFileSync(resolve(electronicsRoot, 'ArduinoBlocksEditor.tsx'), 'utf8');
const blockCopy = readFileSync(resolve(electronicsRoot, 'arduino-block-copy.ts'), 'utf8');
const panelSource = [panelShell, blockEditor, blockCopy].join('\n');
const serialMonitorSource = readFileSync(
  resolve(electronicsRoot, 'ArduinoSerialMonitor.tsx'),
  'utf8',
);
const commandReferenceSource = readFileSync(
  resolve(electronicsRoot, 'ArduinoCommandReference.tsx'),
  'utf8',
);
const controllerSource = readFileSync(
  resolve(electronicsRoot, 'use-electronics-workbench.ts'),
  'utf8',
);
const visualSource = readFileSync(
  resolve(electronicsRoot, 'ProductionComponentVisual.tsx'),
  'utf8',
);
const sidebarSource = readFileSync(resolve(electronicsRoot, 'WorkbenchSidebars.tsx'), 'utf8');
const pinLabelSource = readFileSync(resolve(electronicsRoot, 'arduino-pin-label.ts'), 'utf8');
const stageSource = readFileSync(resolve(electronicsRoot, 'WorkbenchStage.tsx'), 'utf8');
const editorSource = readFileSync(
  resolve(process.cwd(), 'apps/web/src/pages/SchematicEditor.tsx'),
  'utf8',
);
const css = ['workbench.css', 'workbench-responsive.css']
  .map((file) => readFileSync(resolve(electronicsRoot, file), 'utf8'))
  .join('\n');

describe('Arduino programming room contract', () => {
  it('warms blocks only for block programs and shares the import across both block modes', async () => {
    const load = vi.fn(() => ({}));
    vi.doMock('../ArduinoBlocksEditor', load);
    vi.doMock('scratch-blocks', () => {
      throw new Error('Text editor imported Scratch');
    });
    try {
      const { warmArduinoBlocks } = await import('../ArduinoCodePanel');
      await warmArduinoBlocks({ arduinoSource: 'void setup(){}' });
      await warmArduinoBlocks({ arduinoCodeMode: 'text', arduinoWorkspace: '{}' });
      expect(load).not.toHaveBeenCalled();
      await Promise.all([
        warmArduinoBlocks(undefined),
        warmArduinoBlocks({ arduinoCodeMode: 'blocks-text' }),
      ]);
      expect(load).toHaveBeenCalledTimes(1);
    } finally {
      vi.doUnmock('../ArduinoBlocksEditor');
      vi.doUnmock('scratch-blocks');
    }
  });

  it('primes only the current idle text sketch and leaves the visible editor in charge of diagnostics', async () => {
    const electronics = await import('@asa-lab/electronics');
    const analyse = vi.spyOn(electronics, 'analyseArduinoSourceSupport');
    const { warmArduinoBlocks } = await import('../ArduinoCodePanel');
    const idle: (() => void)[] = [];
    vi.stubGlobal('window', { requestIdleCallback: (callback: () => void) => idle.push(callback) });
    try {
      const previous = { arduinoSource: 'void setup(){}\nvoid loop(){ Serial.begin(9600); }' };
      const current = { arduinoSource: 'void setup(){}\nvoid loop(){ delay(10); }' };
      let active = true;
      const aborted = warmArduinoBlocks(previous, () => active);
      active = false;
      await warmArduinoBlocks(previous, () => false);
      const pending = warmArduinoBlocks(current, () => true);
      expect(idle).toHaveLength(2);
      expect(analyse).not.toHaveBeenCalled();
      idle.forEach((wake) => wake());
      await Promise.all([aborted, pending]);
      expect(analyse).toHaveBeenCalledTimes(1);
      expect(analyse).toHaveBeenCalledWith(current.arduinoSource);
      expect(panelShell).not.toContain('arduinoSourceHasUnsupportedFeatures');
      expect(panelShell).toContain('requestedDiagnosticsOpen ?? unsupportedCount > 0');
    } finally {
      vi.unstubAllGlobals();
      analyse.mockRestore();
    }
  });

  it('keeps shared static block metadata outside the executable solver chunk', () => {
    if (typeof webViteConfig !== 'function') throw new Error('Expected the canonical Vite config');
    const config = webViteConfig({ command: 'build', mode: 'production' });
    if (config instanceof Promise) throw new Error('Expected synchronous Vite config');
    const output = config.build?.rollupOptions?.output;
    if (!output || Array.isArray(output) || typeof output.manualChunks !== 'function')
      throw new Error('Expected canonical chunk boundaries');
    const graph = { getModuleInfo: () => null, getModuleIds: () => ([] as string[]).values() };
    expect(
      output.manualChunks('/repo/contexts/electronics/domain/arduino-block-support.ts', graph),
    ).toBe('electronics-block-support');
    expect(output.manualChunks('/repo/contexts/electronics/domain/solver.ts', graph)).toBe(
      'electronics-simulation-core',
    );
  });
  it('initializes Scratch media with the same local directory as the emitted pinned assets', () => {
    expect(panelSource).toContain(
      "media: new URL('.', new URL(scratchZoomInUrl, document.baseURI)).href",
    );
    for (const name of ['sprites.png', 'zoom-in.svg', 'zoom-out.svg', 'zoom-reset.svg']) {
      expect(panelSource).toContain(`scratch-blocks/media/${name}?url`);
    }
    if (typeof webViteConfig !== 'function') throw new Error('Expected the canonical Vite config');
    const config = webViteConfig({ command: 'build', mode: 'production' });
    if (config instanceof Promise) throw new Error('Expected synchronous Vite config');
    const output = config.build?.rollupOptions?.output;
    if (!output || Array.isArray(output) || typeof output.assetFileNames !== 'function') {
      throw new Error('Expected the canonical asset filename resolver');
    }
    const resolver = output.assetFileNames;
    const inlineLimit = config.build?.assetsInlineLimit;
    if (typeof inlineLimit !== 'function') throw new Error('Expected selective asset inlining');
    const emittedName = (path: string) =>
      resolver({
        type: 'asset',
        name: path.split('/').at(-1)!,
        names: [path.split('/').at(-1)!],
        originalFileName: path,
        originalFileNames: [path],
        source: '',
      });
    for (const name of ['sprites.png', 'zoom-in.svg', 'zoom-out.svg', 'zoom-reset.svg']) {
      expect(inlineLimit(`node_modules/scratch-blocks/media/${name}`, Buffer.from('vendor'))).toBe(
        false,
      );
      expect(
        inlineLimit(`node_modules/other-package/media/${name}`, Buffer.from('other')),
      ).toBeUndefined();
      expect(emittedName(`node_modules/scratch-blocks/media/${name}`)).toMatch(
        /^assets\/arduino-blockly-[a-f0-9]{16}\/\[name\]\[extname\]$/,
      );
      expect(emittedName(`node_modules/scratch-blocks/media/${name}`)).toBe(
        emittedName('node_modules/scratch-blocks/media/zoom-in.svg'),
      );
      expect(emittedName(`node_modules/other-package/media/${name}`)).toBe(
        'assets/[name]-[hash][extname]',
      );
    }
    expect(emittedName('node_modules/scratch-blocks/media/other.svg')).toBe(
      'assets/[name]-[hash][extname]',
    );
    expect(emittedName('public/assets/electronics/owner-supplied/zoom-in.svg')).toBe(
      'assets/[name]-[hash][extname]',
    );
  });

  it('uses the Scratch renderer and preserves all three editing modes', () => {
    expect(blocksSource).toContain("from 'scratch-blocks'");
    expect(panelSource).toContain('ScratchBlocks.inject(host');
    expect(panelSource).toContain('ScratchBlocks.ScratchBlocksTheme.CLASSIC');
    expect(blockUiSource).toContain("ScratchBlocks.Theme.defineTheme('asa-arduino'");
    expect(blockUiSource).toContain("colourPrimary: '#4C97FF'");
    expect(blockUiSource).toContain("colourPrimary: '#FFAB19'");
    expect(panelSource).toContain('applyScratchMediaAssets(host)');
    expect(panelSource).toContain('scratch-blocks/media/zoom-in.svg?url');
    expect(panelSource).toContain('scratch-blocks/media/sprites.png?url');
    expect(panelSource).toContain("blocks: 'Блоки'");
    expect(panelSource).toContain("'blocks-text': 'Блоки с текстом'");
    expect(panelSource).toContain("text: 'Текст'");
    expect(panelSource).toContain('Закрыть редактор блоков?');
    expect(css).toContain('.arduino-block-editor .blocklyFlyoutBackground');
    expect(css).toMatch(
      /\.arduino-block-editor \.blocklyText,[^{]+\{[^}]*font-weight: 600 !important/,
    );
    expect(blockUiSource).toContain("weight: '600'");
    expect(css).toContain('.arduino-block-editor .blocklyLabelField > .blocklyText');
    expect(css).not.toContain('text-shadow: 0 1px 1px rgba(48, 51, 39, 0.42)');
    expect(css).toContain('grid-template-columns: minmax(500px, 2fr) minmax(330px, 1fr)');
  });

  it('provides Arduino C++ syntax highlighting and contextual completions', () => {
    expect(panelSource).toContain('tokenizeArduinoSource(source)');
    expect(panelSource).toContain('arduinoCompletionsAt(source, cursor)');
    expect(panelSource).toContain('aria-label="Подсказки Arduino"');
    expect(panelSource).toContain('Enter — строка · Tab — вставить · Esc — закрыть');
    expect(panelSource).toContain('insertArduinoCompletion(');
    expect(panelSource).toContain('setCompletionDismissed(true)');
    expect(panelSource).toContain('item.example');
    for (const token of [
      '.token-keyword',
      '.token-type',
      '.token-builtin',
      '.token-constant',
      '.token-string',
      '.token-comment',
      '.token-preprocessor',
    ]) {
      expect(css).toContain(token);
    }
  });

  it('opens as independent resizable drawer and palette without moving the circuit', () => {
    expect(editorSource).toContain("codeOpen ? ' code-open' : ''");
    expect(editorSource).toContain("'--arduino-code-panel-width'");
    expect(panelSource).toContain('HorizontalResizeHandle');
    expect(panelSource).toContain('role="separator"');
    expect(panelSource).toContain('ARDUINO_FLYOUT_MIN_WIDTH = 220');
    expect(panelSource).toContain('ARDUINO_FLYOUT_MAX_WIDTH = 520');
    expect(panelSource).toContain('ARDUINO_FLYOUT_DEFAULT_WIDTH = 290');
    expect(panelSource).toContain('kind="palette"');
    expect(panelSource).toContain('Изменить ширину палитры блоков');
    expect(panelSource).toContain('Уменьшить блоки в палитре');
    expect(panelSource).toContain('Увеличить блоки в палитре');
    expect(panelSource).toContain('responsiveFlyoutScale');
    expect(panelSource).toContain('ARDUINO_PALETTE_VISUAL_BASELINE = 1.25');
    expect(panelSource).toContain('arduino-palette-scale-v2');
    expect(panelSource).toContain("getFlyoutScale'");
    expect(editorSource).toMatch(/loadArduinoCodePanel\(\)\s*\.then/);
    expect(editorSource).toContain('if (!firstBoard || codePanelMounted) return;');
    expect(editorSource).toContain('codePanelMounted ?');
    expect(css).toContain('.arduino-code-panel.closed');
    expect(css).toContain('.arduino-palette-scale');
    expect(panelSource).toContain('centerArduinoProgram(workspace)');
    expect(panelSource).toContain("image.setAttribute('href', url)");
    expect(blocksSource).toContain("definition['style'] = 'operators'");
    expect(css.slice(0, css.indexOf('@media (max-width: 980px)'))).not.toContain(
      '.workbench-shell.code-open .workbench-stage',
    );
    expect(css).toContain('.workbench-shell.code-open .workbench-stage');
    expect(panelSource).toContain('MobileCodeHandle');
    expect(css).toContain('.arduino-palette-resize-handle');
    expect(css).toContain('inset: 0 0 0 auto');
    expect(css).toContain('.arduino-scratch-host');
    expect(css).toContain('inset: 0;');
    expect(css).toContain('grid-template-columns: minmax(72px, 1fr) repeat(4, 40px)');
    expect(css).toMatch(
      /\.arduino-code-body\.mode-text\.commands-open \.arduino-command-reference\s*\{[^}]*width: min\(94%, 340px\)/,
    );
    expect(css).toContain('grid-template-rows: minmax(0, 3fr) minmax(0, 2fr)');
    expect(blocksSource).toContain('ARDUINO_FLYOUT_HEADER_GAP = 98');
    expect(blocksSource).toContain("kind: 'sep'");
    expect(blocksSource).toContain('ARDUINO_FLYOUT_HEADER_GAP / Math.max(0.1, flyoutScale)');
    expect(panelSource.indexOf('<ScratchWorkspace')).toBeLessThan(
      panelSource.indexOf('className="arduino-block-categories"'),
    );
    expect(css).not.toContain('transform: translate(0, 98px) !important');
  });

  it('offers the six measured categories and Arduino-specific blocks', () => {
    for (const label of ['Выход', 'Управление', 'Вход', 'Мат. данные', 'Замечание', 'Переменные']) {
      expect(panelSource).toContain(`label: '${label}'`);
    }
    for (const block of [
      'asa_builtin_led',
      'asa_digital_write',
      'asa_analog_write',
      'asa_servo_write',
      'asa_servo_read',
      'asa_serial_print',
      'asa_serial_available',
      'asa_lcd_print',
      'asa_lcd_i2c_setup',
      'asa_7seg_print',
      'asa_neopixel_set',
      'asa_digital_read',
      'asa_ultrasonic',
      'asa_if_else',
      'asa_for',
      'asa_map',
      'asa_constrain',
      'asa_var_set',
    ]) {
      expect(blocksSource).toContain(`type: '${block}'`);
    }
  });

  it('marks every offered block and diagnoses unsupported text before simulation', () => {
    const toolboxMatch = blocksSource.match(
      /const TOOLBOX_BY_CATEGORY:[\s\S]*?= \{([\s\S]*?)\n\};/,
    );
    const offeredBlocks = [...(toolboxMatch?.[1] ?? '').matchAll(/'(asa_[a-z0-9_]+)'/g)].map(
      (match) => match[1],
    );
    expect(offeredBlocks.length).toBeGreaterThan(50);
    expect(offeredBlocks.filter((block) => !(block in ARDUINO_BLOCK_SUPPORT))).toEqual([]);
    expect(
      ARDUINO_COMPLETIONS.filter(
        (completion) => !(completion.label in ARDUINO_TEXT_COMMAND_SUPPORT),
      ),
    ).toEqual([]);
    expect(blocksSource).toContain("const UNSUPPORTED_BLOCK = '#59636b'");
    expect(blocksSource).toContain(
      "support.status === 'unsupported' ? { colour: UNSUPPORTED_BLOCK }",
    );
    expect(blocksSource).toContain('arduinoBlockTooltip(blockType)');
    expect(blockUiSource).not.toContain('Работает с ограничениями модели');
    expect(blocksSource).not.toContain('message0: `${marker}');
    expect(panelSource).toContain('analyseArduinoSourceSupport(source)');
    expect(panelSource).toContain('<strong>Проверка кода</strong>');
    expect(panelSource).toContain('Блокирующих: {unsupportedCount}');
    expect(panelSource).toContain('Примечаний: {limitedCount}');
    expect(panelSource).toContain('Моделирование заблокировано');
    expect(panelSource).toContain('Это проверка симулятора, не компиляция C++');
    expect(panelSource).toContain('onDiagnosticsOpenChange');
    expect(panelSource).toContain('previousUnsupportedCountRef');
    expect(panelSource).toContain('unsupportedCount > previousCount');
    expect(panelSource).not.toContain('arduino-support-legend');
    expect(css).toContain('.arduino-code-check.has-blockers');
    expect(css).toContain('.arduino-code-check.has-limitations');
    expect(css).toContain('.arduino-code-check.open');
    expect(css).not.toContain('.arduino-source-diagnostics.has-errors');
    expect(css).not.toContain('.arduino-support-legend');
  });

  it('keeps block inputs visible and supports complete stack actions', () => {
    expect(blocksSource).toContain("type: 'input_value', name: 'TIME', check: 'Number'");
    expect(blocksSource).toContain("name: 'VALUE', value: '0'");
    expect(blocksSource).toContain('TOOLBOX_INPUT_DEFAULTS');
    expect(blocksSource).toContain('applyArduinoBlockDefaults');
    expect(blocksSource).toContain('asa_var_set: { VALUE: NUMBER_SHADOW() }');
    expect(blocksSource).toContain("asa_analog_write: { VALUE: NUMBER_SHADOW('0') }");
    expect(blocksSource).toContain("TOOLBOX_INPUT_DEFAULTS[node['type']]");
    expect(blocksSource).toContain("current.getInputTargetBlock('VALUE')");
    expect(panelSource).toContain('arduino-block-context-menu');
    expect(panelSource).toContain('block.toCopyData(true)');
    expect(panelSource).toContain('block.dispose(false, true)');
    expect(panelSource).toContain('workspace.cancelCurrentGesture()');
    expect(css).toContain('.arduino-block-context-menu');
    expect(css).toContain('.arduino-block-editor-active .blocklyWidgetDiv .blocklyHtmlInput');
  });

  it('creates and persists genuine Blockly variables', () => {
    expect(blocksSource).toContain("ARDUINO_CREATE_VARIABLE_CALLBACK = 'CREATE_ARDUINO_VARIABLE'");
    expect(blocksSource).toContain("type: 'field_variable'");
    expect(blocksSource).toContain('migrateLegacyArduinoWorkspaceState');
    expect(blocksSource).toContain("text: 'Создать переменную'");
    expect(blocksSource).toContain('Переименовать «${variable.name}»');
    expect(blocksSource).toContain('Удалить «${variable.name}»');
    expect(panelSource).toContain('ScratchBlocks.ScratchVariables.setPromptHandler');
    expect(panelSource).toContain('ScratchBlocks.ScratchVariables.createVariable');
    expect(panelSource).toContain('arduino-variable-dialog');
    expect(css).toContain('.arduino-variable-dialog');
  });

  it('generates an Arduino sketch and persists it on the selected Uno', () => {
    expect(blocksSource).toContain('void setup()');
    expect(blocksSource).toContain('void loop()');
    expect(blocksSource).toContain('digitalWrite(LED_BUILTIN');
    expect(blocksSource).toContain('Serial.begin(9600)');
    expect(blocksSource).toContain('#include <Servo.h>');
    expect(blocksSource).toContain('#include <LiquidCrystal.h>');
    expect(panelSource).toContain('arduinoWorkspace: next.workspaceJson');
    expect(panelSource).toContain('arduinoSource: next.source');
    expect(controllerSource).toContain('function updateArduinoProgram(');
    expect(controllerSource).toContain("component.componentTypeId !== 'arduino-uno'");
  });

  it('keeps the ARD-1 toolbar compact and synchronises multiple boards', () => {
    expect(panelSource).toContain('Проверить совместимость кода с симулятором (не компиляция)');
    expect(panelSource).toContain('<span>Проверить код</span>');
    expect(panelSource).not.toContain("? '◐ Ограничено · '");
    expect(panelSource).toContain('Справочник команд Arduino');
    expect(panelSource).toContain('aria-label="Размер текста Arduino"');
    expect(panelSource).toContain('ARDUINO_FONT_SIZE_STORAGE_KEY');
    expect(panelSource).toContain('ARDUINO_AUTOCOMPLETE_STORAGE_KEY');
    expect(panelSource).toContain('aria-pressed={autocompleteEnabled}');
    expect(panelSource).toContain('Отключить автодополнение');
    expect(panelSource).toContain('const suggestionWidth = Math.min(680');
    expect(panelSource).toContain('width: suggestionWidth');
    expect(panelSource).toContain('`arduino-code-toolbar mode-${program.mode}`');
    expect(panelSource).toContain("if (program.mode === 'blocks' && commandReferenceOpen)");
    expect(panelSource).toContain("open={commandReferenceOpen && program.mode !== 'blocks'}");
    expect(panelSource).toContain('c.updateArduinoProgram(selectedBoard.id, properties)');
    expect(panelSource).toContain('programRef.current = next');
    expect(panelSource).toContain('const activateBoard = useCallback');
    expect(panelSource).toContain('preferredBoard.id !== boardId');
    expect(panelSource).toContain('c.selectComponent(nextBoard.id, false)');
    expect(controllerSource).toContain('const currentDocument = getCurrentDocument()');
    expect(panelSource).not.toContain('title="Библиотеки Arduino"');
    expect(commandReferenceSource).toContain('Поиск команды Arduino');
    expect(commandReferenceSource).toContain('Категория команд Arduino');
    expect(commandReferenceSource).toContain('перетащите команду в код');
    expect(commandReferenceSource).toContain('Развернуть');
    expect(commandReferenceSource).toContain('ARDUINO_COMMAND_CATEGORY_LABELS');
    expect(panelSource).toContain('ARDUINO_SNIPPET_MIME');
    expect(panelSource).toContain('insertArduinoSnippet(source, snippet, position)');
    expect(panelSource).toContain('arduinoSnippetDropTarget(');
    expect(panelSource).toContain('Вставить перед строкой');
    expect(panelSource).toContain('event.dataTransfer.getData(ARDUINO_SNIPPET_MIME)');
    expect(commandReferenceSource).toContain(
      'event.dataTransfer.setData(ARDUINO_SNIPPET_MIME, entry.example)',
    );
    expect(css).toContain('.arduino-code-body.mode-text.commands-open');
    expect(css).toContain('align-self: center;');
    expect(css).toContain('.arduino-command-reference');
    expect(css).toContain('border-right: 1px solid #bdc8d0;');
    expect(css).toContain('.arduino-snippet-drop-line');
    expect(css).not.toContain('Отпустите, чтобы вставить команду');
    expect(commandReferenceSource).toContain('entry.title');
    expect(commandReferenceSource).toContain("entry.status === 'supported' ? null");
    expect(css).toContain("grid-template-areas: 'command expand'");
    expect(css).toContain("'status status'");
    expect(css).toContain('--arduino-ui-font');
    expect(css).toContain('--arduino-code-font');
    expect(css).toContain('.arduino-toolbar-button.active:hover');
    expect(css).toContain('width: min(680px, calc(100% - 64px));');
    expect(css).toContain('min-height: 34px;');
    expect(css).toContain('.arduino-code-toolbar.mode-blocks .arduino-download-button');
  });

  it('uses the extracted real Serial Monitor without fake local output or runtime baud selector', () => {
    expect(panelSource).toContain("from './ArduinoSerialMonitor'");
    expect(panelSource).not.toContain('function SerialMonitor(');
    expect(serialMonitorSource).toContain('Монитор последовательного интерфейса');
    expect(serialMonitorSource).toContain('Сообщение в последовательный порт');
    expect(serialMonitorSource).toContain('serial?.baudRate');
    expect(serialMonitorSource).toContain('onSend(boardId, input)');
    expect(serialMonitorSource).toContain('clearedThroughByBoard');
    expect(serialMonitorSource).not.toContain('`> ${input}`');
    expect(serialMonitorSource).not.toContain('<select');
    expect(serialMonitorSource).not.toContain('JSON.parse');
    expect(serialMonitorSource).toContain('Отпр.');
    expect(serialMonitorSource).toContain('Очист.');
    expect(css).toContain('.arduino-serial-monitor.open');
    expect(css).toContain('height: calc(100% - 34px);');
  });

  it('shows live Uno indicators, restarts the program and keeps pin details compact', () => {
    expect(visualSource).toContain('data-testid={`arduino-led-${indicator.id}`}');
    for (const indicator of ['l', 'tx', 'rx', 'on']) {
      expect(visualSource).toContain(`id: '${indicator}'`);
    }
    expect(visualSource).toContain('data-testid="arduino-reset-button"');
    expect(controllerSource).toContain(
      'hostClock.startedAt = initialReceipt ?? window.performance.now()',
    );
    expect(controllerSource).toMatch(/function resetHostClock\(\): void \{\s*hostClock\.reset\(\)/);
    const restart = controllerSource.split('function resetArduinoRuntime(')[1]?.split('\n  }')[0];
    expect(restart).toMatch(
      /resetHostClock\(\);\s*hostClock\.offset = 0;[\s\S]*worker\.restart\(currentRuntimeDocument\)/,
    );
    expect(controllerSource).toContain('function resetArduinoRuntime(');
    expect(stageSource).toContain('simulationTimeMs={c.simulationTimeMs}');
    expect(stageSource).not.toContain('<title>{diagnosticText}</title>');
    expect(sidebarSource).toContain('data-testid="arduino-compact-summary"');
    expect(sidebarSource).toContain('selectedIsArduino && stateOpen');
    expect(sidebarSource).toContain("data-testid={selectedIsArduino ? 'arduino-pin-details'");
    expect(sidebarSource).toContain("selectedIsArduino ? ' arduino-pin-status' : ''");
    expect(sidebarSource).toContain('arduinoPinRuntimeLabel(terminal, measurement)');
    expect(pinLabelSource).toContain('` · АЦП ${reading}/1023`');
    expect(pinLabelSource).toContain("relative >= reference * 0.5 ? 'HIGH' : 'LOW'");
    expect(css).toContain('.workbench-terminal-status.arduino-pin-status');
  });
});
