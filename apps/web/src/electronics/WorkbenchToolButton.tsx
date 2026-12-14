import { useEffect, useRef, type Ref } from 'react';
import type { ToolButtonProps } from './workbench-model';

export function ToolButton({
  label,
  disabled = false,
  active = false,
  danger = false,
  onClick,
  children,
  touchCommand = false,
  buttonRef,
  expanded,
  controls,
  className,
  title = label,
  'aria-label': ariaLabel = label,
}: ToolButtonProps & {
  touchCommand?: boolean;
  controls?: string;
  buttonRef?: Ref<HTMLButtonElement>;
  expanded?: boolean;
  className?: string;
  title?: string;
  'aria-label'?: string;
}): JSX.Element {
  const tap = useRef<{ id: number; x: number; y: number } | null>(null);
  const suppressTouchClick = useRef(false);
  useEffect(() => {
    if (!touchCommand) return;
    const cancel = () => {
      tap.current = null;
    };
    const otherPointer = (event: PointerEvent) => {
      if (tap.current && event.pointerId !== tap.current.id) cancel();
    };
    window.addEventListener('pointerdown', otherPointer, true);
    window.addEventListener('blur', cancel);
    document.addEventListener('visibilitychange', cancel);
    return () => {
      window.removeEventListener('pointerdown', otherPointer, true);
      window.removeEventListener('blur', cancel);
      document.removeEventListener('visibilitychange', cancel);
    };
  }, [touchCommand]);
  return (
    <button
      type="button"
      className={className ?? `workbench-tool${active ? ' active' : ''}${danger ? ' danger' : ''}`}
      aria-label={ariaLabel}
      ref={buttonRef}
      aria-expanded={expanded}
      aria-controls={controls}
      data-workbench-tooltip={title || undefined}
      disabled={disabled}
      onPointerDown={(event) => {
        suppressTouchClick.current = false;
        tap.current =
          touchCommand && event.pointerType === 'touch' && event.isPrimary
            ? { id: event.pointerId, x: event.clientX, y: event.clientY }
            : null;
      }}
      onPointerMove={(event) => {
        const start = tap.current;
        if (
          start?.id === event.pointerId &&
          Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5
        ) {
          tap.current = null;
          suppressTouchClick.current = true;
        }
      }}
      onPointerCancel={() => {
        tap.current = null;
      }}
      onLostPointerCapture={() => {
        tap.current = null;
      }}
      onPointerUp={(event) => {
        if (!touchCommand || event.pointerType !== 'touch') return;
        const start = tap.current;
        tap.current = null;
        // Chromium may omit click after a native drag. Activate one bounded
        // touch tap, and consume its compatibility click when one is emitted.
        // No capture here: native scrolling and cancellation stay native.
        suppressTouchClick.current = true;
        if (
          !start ||
          start.id !== event.pointerId ||
          disabled ||
          Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5
        )
          return;
        const box = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < box.left ||
          event.clientX > box.right ||
          event.clientY < box.top ||
          event.clientY > box.bottom
        )
          return;
        onClick?.();
      }}
      onClick={(event) => {
        if (touchCommand && suppressTouchClick.current && event.detail > 0) {
          suppressTouchClick.current = false;
          return;
        }
        suppressTouchClick.current = false;
        onClick?.();
      }}
    >
      {children}
    </button>
  );
}
