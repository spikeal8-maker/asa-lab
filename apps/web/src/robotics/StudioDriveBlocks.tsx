import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import * as Scratch from 'scratch-blocks';
import { parseStudioBlockWorkspace, type StudioBlockWorkspace } from '@asa-lab/robotics/document';
import scratchZoomInUrl from '../../node_modules/scratch-blocks/media/zoom-in.svg?url';
import { ARDUINO_SCRATCH_THEME } from '../electronics/arduino-block-appearance';
import { registerArduinoBlockDefinitions } from '../electronics/arduino-block-definitions';
import { migrateLegacyArduinoWorkspaceState } from '../electronics/arduino-block-schema';

// The robot_* types, field names and DO inputs are Studio's simple drive vocabulary.
const choices = [
  ['robot_motors', 'Оба мотора', 'Движение'],
  ['robot_motor', 'Один мотор', 'Движение'],
  ['robot_wheels', 'Скорость колёс', 'Движение'],
  ['robot_turn', 'Разворот', 'Движение'],
  ['asa_wait', 'Ожидание', 'Управление'],
  ['robot_motor_stop', 'Остановка', 'Движение'],
  ['asa_repeat', 'Повторить', 'Управление'],
  ['asa_serial_print', 'Вывести на монитор', 'Датчики'],
  ['asa_comment', 'Замечание', 'Комментарии'],
] as const;
type Command = (typeof choices)[number][0];
type Category = (typeof choices)[number][2];
const categories: readonly Category[] = ['Движение', 'Датчики', 'Управление', 'Комментарии'];
const bothDirections = [
  ['вперёд', 'FORWARD'],
  ['назад', 'BACKWARD'],
];
const motorSides = [
  ['левый', 'LEFT'],
  ['правый', 'RIGHT'],
];
const numberSlot = (name: string) => ({ type: 'input_value', name, check: 'Number' });
const dropdown = (name: string, options: string[][]) => ({ type: 'field_dropdown', name, options });
const motion = (type: string, message0: string, args0: object[]) => ({
  type,
  message0,
  args0,
  previousStatement: null,
  nextStatement: null,
  inputsInline: true,
  style: 'motion',
});
function registerDriveBlocks() {
  registerArduinoBlockDefinitions();
  if (Scratch.Blocks['robot_start']) return;
  // Scratch's shape_hat creates a bottom connector. Studio executes only DO.
  Scratch.Extensions.register('studio_drive_hat_body', function () {
    this.setNextStatement(false);
  });
  const lifecycle = (type: string, message0: string) => ({
    type,
    message0,
    message1: '%1',
    args1: [{ type: 'input_statement', name: 'DO' }],
    colour: '#ed9824',
    extensions: ['shape_hat', 'studio_drive_hat_body'],
  });
  Scratch.defineBlocksWithJsonArray([
    lifecycle('robot_start', 'При запуске'),
    lifecycle('robot_forever', 'Повторять всегда'),
    motion('robot_motors', 'оба мотора %1 · скорость %2 %', [
      dropdown('DIRECTION', bothDirections),
      numberSlot('SPEED'),
    ]),
    motion('robot_motor', 'мотор %1 %2 · скорость %3 %', [
      dropdown('MOTOR', motorSides),
      dropdown('DIRECTION', bothDirections),
      numberSlot('SPEED'),
    ]),
    motion('robot_wheels', 'колёса: левое %1 % правое %2 %', [
      numberSlot('LEFT'),
      numberSlot('RIGHT'),
    ]),
    motion('robot_turn', 'разворот %1 · скорость %2 %', [
      dropdown('DIRECTION', [
        ['налево', 'LEFT'],
        ['направо', 'RIGHT'],
      ]),
      numberSlot('SPEED'),
    ]),
    motion('robot_motor_stop', 'остановить %1', [
      dropdown('MOTOR', [
        ['оба мотора', 'ALL'],
        ['левый мотор', 'LEFT'],
        ['правый мотор', 'RIGHT'],
      ]),
    ]),
    motion('robot_stop', 'остановить оба мотора', []),
  ]);
}
function blockTemplate(type: Command): Scratch.serialization.blocks.State {
  const shadow = (value: number) => ({ shadow: { type: 'asa_number', fields: { VALUE: value } } });
  switch (type) {
    case 'asa_wait':
      return { type, fields: { UNIT: 'SECONDS' }, inputs: { TIME: shadow(0.55) } };
    case 'asa_repeat':
      return { type, inputs: { COUNT: shadow(4) } };
    case 'asa_serial_print':
      return {
        type,
        fields: { ENDING: 'LINE' },
        inputs: { TEXT: { shadow: { type: 'asa_text', fields: { VALUE: '' } } } },
      };
    case 'asa_comment':
      return { type };
    case 'robot_wheels':
      return { type, inputs: { LEFT: shadow(40), RIGHT: shadow(40) } };
    case 'robot_motor_stop':
      return { type };
    default:
      return { type, inputs: { SPEED: shadow(40) } };
  }
}
const flyoutItems = choices.map(([command]) => ({ kind: 'block', ...blockTemplate(command) }));

export interface StudioBlocksHandle {
  flush(): StudioBlockWorkspace;
}

export const StudioDriveBlocks = forwardRef<
  StudioBlocksHandle,
  {
    readonly value: StudioBlockWorkspace;
    readonly readOnly: boolean;
    readonly onChange: (value: StudioBlockWorkspace) => void;
  }
>(function StudioDriveBlocks({ value, readOnly, onChange }, ref) {
  const host = useRef<HTMLDivElement>(null);
  const workspace = useRef<Scratch.WorkspaceSvg | null>(null);
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };
  const accepted = useRef(value);
  const nativeStamp = useRef('');
  const [target, setTarget] = useState('robot_start');
  const [command, setCommand] = useState<Command>('robot_motors');
  const [palette, setPalette] = useState<Category | null>(null);
  const [notice, setNotice] = useState('');

  function snapshot(board: Scratch.WorkspaceSvg) {
    const saved = Scratch.serialization.workspaces.save(board);
    return { blocks: saved.blocks };
  }
  function restore(board: Scratch.WorkspaceSvg, graph: StudioBlockWorkspace) {
    Scratch.serialization.workspaces.load({ blocks: graph.blocks }, board);
    for (const block of board.getTopBlocks(false)) {
      if (block.type === 'robot_start' || block.type === 'robot_forever') block.setDeletable(false);
    }
    accepted.current = graph;
    nativeStamp.current = JSON.stringify(snapshot(board));
  }
  function flush() {
    const board = workspace.current;
    if (!board || board.options.readOnly) return accepted.current;
    const saved = snapshot(board);
    const stamp = JSON.stringify(saved);
    if (stamp !== nativeStamp.current) {
      try {
        const parsed = parseStudioBlockWorkspace(saved);
        nativeStamp.current = stamp;
        accepted.current = parsed;
        setNotice('');
        latest.current.onChange(parsed);
      } catch (cause) {
        restore(board, accepted.current);
        setNotice(
          cause instanceof Error ? cause.message : 'Не удалось сохранить соединение блоков.',
        );
      }
    }
    return accepted.current;
  }
  useImperativeHandle(ref, () => ({ flush }), []);

  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    registerDriveBlocks();
    const board = Scratch.inject(element, {
      media: new URL('.', new URL(scratchZoomInUrl, document.baseURI)).href,
      scratchTheme: Scratch.ScratchBlocksTheme.CLASSIC,
      theme: ARDUINO_SCRATCH_THEME,
      readOnly,
      ...(readOnly ? {} : { toolbox: { kind: 'flyoutToolbox', contents: flyoutItems } }),
      trashcan: !readOnly,
      sounds: false,
      zoom: {
        controls: true,
        wheel: true,
        startScale: element.clientWidth < 390 ? 0.63 : 0.8,
        minScale: 0.45,
        maxScale: 1.5,
      },
      move: { scrollbars: true, drag: true, wheel: true },
      grid: { spacing: 20, length: 1, colour: '#c4d5de', snap: false },
    });
    workspace.current = board;
    board.getFlyout()?.hide();
    setPalette(null);
    restore(board, latest.current.value);
    const publish = (event: Scratch.Events.Abstract) => {
      if (!readOnly && !event.isUiEvent && workspace.current === board && !board.isDragging())
        flush();
    };
    board.addChangeListener(publish);
    const observer = new ResizeObserver(() => {
      if (workspace.current === board && element.clientWidth && element.clientHeight)
        Scratch.svgResize(board);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      board.removeChangeListener(publish);
      workspace.current = null;
      board.dispose();
    };
  }, [readOnly]);

  useLayoutEffect(() => {
    const board = workspace.current;
    if (board && value !== accepted.current) restore(board, value);
  }, [value]);

  function append() {
    const board = workspace.current;
    if (!board || readOnly) return;
    const hat = board.getTopBlocks(false).find((block) => block.type === target);
    let connection = hat?.getInput('DO')?.connection;
    while (connection?.targetBlock()) connection = connection.targetBlock()!.nextConnection;
    if (!connection) return;
    Scratch.Events.setGroup(true);
    try {
      const block = Scratch.serialization.blocks.append(blockTemplate(command), board, {
        recordUndo: true,
      });
      if (block.previousConnection) connection.connect(block.previousConnection);
      if (block instanceof Scratch.BlockSvg) {
        const bounds = block.getSvgRoot().getBoundingClientRect();
        const viewport = board.getParentSvg().getBoundingClientRect();
        if (
          bounds.right > viewport.right ||
          bounds.bottom > viewport.bottom ||
          bounds.left < viewport.left ||
          bounds.top < viewport.top
        )
          board.centerOnBlock(block.id, true);
      }
    } finally {
      Scratch.Events.setGroup(false);
    }
    flush();
  }
  function togglePalette(category: Category) {
    const flyout = workspace.current?.getFlyout();
    if (!flyout || readOnly) return;
    if (palette === category) {
      flyout.hide();
      setPalette(null);
    } else {
      flyout.show(
        choices
          .filter(([, , group]) => group === category)
          .map(([type]) => ({ kind: 'block', ...blockTemplate(type) })),
      );
      setPalette(category);
    }
  }

  return (
    <section className="robotics-studio-blocks" aria-label="Блоки робота">
      <div className="studio-block-categories" role="group" aria-label="Категории блоков">
        <details className="studio-block-insert">
          <summary aria-label="Вставить блок в стек" title="Вставить блок в стек">
            ☰
          </summary>
          <div className="robotics-studio-block-tools">
            <select
              aria-label="Стек программы"
              value={target}
              disabled={readOnly}
              onChange={(event) => setTarget(event.target.value)}
            >
              <option value="robot_start">При запуске</option>
              <option value="robot_forever">Повторять всегда</option>
            </select>
            <select
              aria-label="Команда"
              value={command}
              disabled={readOnly}
              onChange={(event) => setCommand(event.target.value as Command)}
            >
              {choices.map(([type, label]) => (
                <option key={type} value={type}>
                  {label}
                </option>
              ))}
            </select>
            <button type="button" disabled={readOnly} onClick={append}>
              Добавить блок
            </button>
          </div>
        </details>
        {categories.map((category) => (
          <button
            type="button"
            key={category}
            data-category={category}
            aria-pressed={palette === category}
            disabled={readOnly}
            onClick={() => togglePalette(category)}
          >
            {category}
          </button>
        ))}
      </div>
      <div ref={host} className="robotics-studio-workspace" />
      {notice ? (
        <p className="robotics-studio-error" role="alert">
          {notice}
        </p>
      ) : null}
    </section>
  );
});

/** Read-only observer for the authored graph. It never writes back into the editor. */
export function StudioProgramMonitor({
  workspace,
  arduinoWorkspace,
  source,
}: {
  readonly workspace: StudioBlockWorkspace | undefined;
  readonly arduinoWorkspace: string;
  readonly source: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    const el = host.current;
    if (!el || !el.clientWidth || (!workspace && !arduinoWorkspace)) {
      setReady(false);
      return;
    }
    registerDriveBlocks();
    let board: Scratch.WorkspaceSvg | undefined;
    let observer: ResizeObserver | undefined;
    try {
      const state = workspace
        ? { blocks: workspace.blocks }
        : migrateLegacyArduinoWorkspaceState(JSON.parse(arduinoWorkspace));
      board = Scratch.inject(el, {
        media: new URL('.', new URL(scratchZoomInUrl, document.baseURI)).href,
        readOnly: true,
        sounds: false,
        trashcan: false,
        // Without a movable viewport Blockly relocates stacks on load and ignores zoomToFit().
        // Keep the viewport available for fitting only, with no user pan controls.
        move: { scrollbars: true, drag: false, wheel: false },
        scratchTheme: Scratch.ScratchBlocksTheme.CLASSIC,
        theme: ARDUINO_SCRATCH_THEME,
        zoom: { controls: false, wheel: false, startScale: 0.6, minScale: 0.12, maxScale: 0.82 },
      });
      const group = Scratch.Events.getGroup();
      const recordUndo = Scratch.Events.getRecordUndo();
      try {
        Scratch.serialization.workspaces.load(state, board);
      } catch (error) {
        Scratch.Events.setGroup(group);
        Scratch.Events.setRecordUndo(recordUndo);
        Scratch.utils.dom.stopTextWidthCache();
        board.setResizesEnabled(true);
        throw error;
      }
      const fit = () => {
        if (board && el.clientWidth && el.clientHeight) {
          Scratch.svgResize(board);
          board.zoomToFit();
          board.scrollbar?.setVisible(false);
        }
      };
      void Scratch.renderManagement.finishQueuedRenders().then(fit);
      observer = new ResizeObserver(fit);
      observer.observe(el);
      setReady(true);
    } catch {
      board?.dispose();
      board = undefined;
      setReady(false);
    }
    return () => {
      observer?.disconnect();
      board?.dispose();
      board = undefined;
    };
  }, [workspace, arduinoWorkspace]);
  return (
    <div className="studio-code-monitor-body">
      <div className="studio-monitor-scratch" ref={host} aria-label="Блоки наблюдаемой программы" />
      {!ready && (
        <pre className="studio-monitor-source" tabIndex={0} aria-label="Код наблюдаемой программы">
          {source}
        </pre>
      )}
    </div>
  );
}
