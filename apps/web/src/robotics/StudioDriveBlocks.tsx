import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import * as Scratch from 'scratch-blocks';
import { parseStudioBlockWorkspace, type StudioBlockWorkspace } from '@asa-lab/robotics/document';
import scratchZoomInUrl from '../../node_modules/scratch-blocks/media/zoom-in.svg?url';
import { ARDUINO_SCRATCH_THEME } from '../electronics/arduino-block-appearance';
import { registerArduinoBlockDefinitions } from '../electronics/arduino-block-definitions';

// The robot_* types, field names and DO inputs are Studio's simple drive vocabulary.
const choices = [
  ['robot_motors', 'Оба мотора'],
  ['robot_motor', 'Один мотор'],
  ['robot_wheels', 'Скорость колёс'],
  ['robot_turn', 'Разворот'],
  ['asa_wait', 'Ожидание'],
  ['robot_motor_stop', 'Остановка'],
] as const;
type Command = (typeof choices)[number][0];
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
  const [palette, setPalette] = useState(false);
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
    setPalette(false);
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
  function togglePalette() {
    const flyout = workspace.current?.getFlyout();
    if (!flyout || readOnly) return;
    if (palette) flyout.hide();
    else flyout.show(flyoutItems);
    setPalette(!palette);
  }

  return (
    <section className="robotics-studio-blocks" aria-label="Блоки робота">
      <div className="robotics-studio-block-tools">
        <button type="button" aria-pressed={palette} disabled={readOnly} onClick={togglePalette}>
          Палитра
        </button>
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
      <div ref={host} className="robotics-studio-workspace" />
      {notice ? (
        <p className="robotics-studio-error" role="alert">
          {notice}
        </p>
      ) : null}
    </section>
  );
});
