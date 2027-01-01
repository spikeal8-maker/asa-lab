import * as ScratchBlocks from 'scratch-blocks';

type PointerPosition = Pick<PointerEvent, 'clientX' | 'clientY'>;
const { Events, utils } = ScratchBlocks;

// Blockly's event controls are shared by all workspaces. Never hold them
// across a render, a pointer event or a call to the editor's publish hook.
function withoutEvents<T>(action: () => T): T {
  const group = Events.getGroup();
  const record = Events.getRecordUndo();
  Events.disable();
  try {
    return action();
  } finally {
    Events.setGroup(group);
    Events.setRecordUndo(record);
    Events.enable();
  }
}

// Removing a Blockly insertion marker above a stack appends that stack to
// the root list. Its order is part of both serialization and generated code.
function restoreOrder(workspace: ScratchBlocks.Workspace, ids: readonly string[]): void {
  const roots = workspace.getTopBlocks(false);
  const byId = new Map(roots.map((root) => [root.id, root]));
  const wanted = ids.flatMap((id) => byId.get(id) ?? []);
  if (wanted.length !== roots.length || wanted.every((root, i) => root === roots[i])) return;
  for (const root of wanted) {
    workspace.removeTopBlock(root);
    workspace.addTopBlock(root);
  }
}

// Undo disconnects the original stack before removing the copy. Redo
// recreates the copy first, then reconnects the original underneath it.
class StackCreate extends Events.BlockCreate {
  private readonly order: string[];

  constructor(block: ScratchBlocks.BlockSvg, roots: readonly string[]) {
    super(block);
    this.order = [...roots];
  }

  placed(copy: ScratchBlocks.BlockSvg): void {
    const workspace = copy.workspace;
    const index = this.order.findIndex((id) => workspace.getBlockById(id)?.getRootBlock() === copy);
    // Keep both IDs: depending on undo/redo only one may currently be a root.
    this.order.splice(index < 0 ? this.order.length : index, 0, copy.id);
    restoreOrder(workspace, this.order);
  }

  override run(forward: boolean): void {
    super.run(forward);
    restoreOrder(this.getEventWorkspace_(), this.order);
  }
}

/** Place a copy of the complete stack with the next click or tap. */
export function beginArduinoBlockCopy(
  workspace: ScratchBlocks.WorkspaceSvg,
  block: ScratchBlocks.BlockSvg,
  pointer: PointerPosition,
  finish: (placed: boolean) => void,
): () => void {
  const listeners = new AbortController();
  const capture = { capture: true, signal: listeners.signal };
  let copy: ScratchBlocks.BlockSvg | null = null;
  const roots = workspace.getTopBlocks(false).map((root) => root.id);
  let created: StackCreate | null = null;
  let dragging = false;
  let moving = false;
  let dropRequested = false;
  let position = pointer;

  function cancel(): void {
    if (listeners.signal.aborted) return;
    listeners.abort();
    try {
      const root = copy;
      if (root && !root.isDeadOrDying()) {
        withoutEvents(() => {
          // Remove the insertion marker and restore any neighbouring stack
          // before ending the drag. Otherwise endDrag would connect it.
          if (dragging) {
            root.revertDrag();
            root.endDrag();
          }
          root.dispose(false);
          restoreOrder(workspace, roots);
        });
      }
    } finally {
      if (moving) workspace.setKeyboardMoveInProgress(false);
      finish(false);
    }
  }

  function move(): void {
    if (!copy || !created || !dragging || listeners.signal.aborted) return;
    try {
      if (copy.isDeadOrDying() || !workspace.rendered) return cancel();
      const at = utils.svgMath.screenToWsCoordinates(
        workspace,
        new utils.Coordinate(position.clientX, position.clientY),
      );
      // Grab just inside the first block, leaving its upper connector visible.
      at.translate(-12, -10);
      copy.drag(at);
      if (!dropRequested) return;

      // The create event describes just the detached copy. Let Blockly record
      // the actual move and any connections in the same undo group.
      const group = Events.getGroup();
      Events.setGroup(true);
      try {
        created.group = Events.getGroup();
        Events.fire(created);
        copy.endDrag();
        created.placed(copy);
      } finally {
        Events.setGroup(group);
      }
    } catch {
      return cancel();
    }
    listeners.abort();
    workspace.setKeyboardMoveInProgress(false);
    finish(true);
  }

  try {
    workspace.cancelCurrentGesture();
    const data = block.toCopyData(true);
    if (!data || workspace.isDragging() || block.isShadow() || block.workspace !== workspace) {
      cancel();
      return cancel;
    }
    // This is a button-free move. Use Blockly's non-gesture drag flag to
    // prevent render-time neighbour bumps from moving the original blocks.
    workspace.setKeyboardMoveInProgress(true);
    moving = true;
    window.addEventListener(
      'pointermove',
      (event) => {
        if (!event.isPrimary || dropRequested) return;
        position = event;
        move();
      },
      capture,
    );
    window.addEventListener(
      'pointerdown',
      (event) => {
        const target = event.target;
        if (!(target instanceof Element) || !workspace.getInjectionDiv().contains(target))
          return cancel();
        event.preventDefault();
        event.stopImmediatePropagation();
        if (
          event.button !== 0 ||
          !event.isPrimary ||
          !workspace.getParentSvg().contains(target) ||
          target.closest('.blocklyFlyout, .blocklyTrash, .blocklyZoom, .blocklyScrollbarHandle')
        ) {
          return cancel();
        }
        position = event;
        dropRequested = true;
        move();
      },
      capture,
    );
    window.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        if (!['Control', 'Alt', 'Meta', 'Shift'].includes(event.key)) cancel();
      },
      capture,
    );
    window.addEventListener('pointercancel', cancel, capture);
    window.addEventListener('blur', cancel, { signal: listeners.signal });
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden) cancel();
      },
      capture,
    );
    // Wait before pasting: Blockly schedules its own focus after paste.
    // A synchronous cancel must not leave it targeting a disposed copy.
    void ScratchBlocks.renderManagement
      .finishQueuedRenders()
      .then(() => {
        if (listeners.signal.aborted) return;
        if (!workspace.rendered || block.isDeadOrDying()) return cancel();
        const pasted = withoutEvents(() => ScratchBlocks.clipboard.paste(data, workspace));
        if (!(pasted instanceof ScratchBlocks.BlockSvg)) return cancel();
        copy = pasted;
        if (pasted.isDeadOrDying() || !pasted.isMovable()) return cancel();
        created = new StackCreate(pasted, roots);
        // No modifier keys: Ctrl/Alt would detach the rest of the copied stack.
        pasted.startDrag();
        dragging = true;
        move();
      })
      .catch(cancel);
  } catch {
    cancel();
  }
  return cancel;
}
