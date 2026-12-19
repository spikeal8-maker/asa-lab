import { useState, useEffect, useRef, type PointerEvent } from 'react';
export function MobileCodeHandle({
  height,
  onHeightChange,
  onClose,
}: {
  height: number;
  onHeightChange: (value: number) => void;
  onClose: () => void;
}): JSX.Element {
  const [side, setSide] = useState(false);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(
      '(max-width:980px) and (orientation:landscape) and (max-height:550px)',
    );
    const update = () => setSide(media.matches);
    update();
    media.addEventListener?.('change', update);
    return () => media.removeEventListener?.('change', update);
  }, []);
  const drag = useRef<{ id: number; y: number; height: number; available: number } | null>(null);
  const stop = (event: PointerEvent<HTMLDivElement>) => {
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };
  return (
    <div className="arduino-mobile-panel-header">
      <div
        role="separator"
        tabIndex={0}
        aria-label={side ? 'Изменить ширину редактора кода' : 'Изменить высоту редактора кода'}
        aria-orientation={side ? 'vertical' : 'horizontal'}
        aria-valuemin={30}
        aria-valuemax={100}
        aria-valuenow={Math.round(height)}
        className="arduino-mobile-panel-grip"
        title="Потяните, чтобы изменить размер редактора"
        onDoubleClick={() => onHeightChange(50)}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          const available =
            event.currentTarget.closest('.workbench-main')?.getBoundingClientRect()[
              side ? 'width' : 'height'
            ] || 1;
          drag.current = {
            id: event.pointerId,
            y: side ? event.clientX : event.clientY,
            height,
            available,
          };
          event.currentTarget.setPointerCapture(event.pointerId);
          event.preventDefault();
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          if (start?.id !== event.pointerId) return;
          onHeightChange(
            Math.max(
              30,
              Math.min(
                100,
                start.height +
                  ((start.y - (side ? event.clientX : event.clientY)) / start.available) * 100,
              ),
            ),
          );
        }}
        onPointerUp={stop}
        onPointerCancel={stop}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
        onKeyDown={(event) => {
          const increase = side ? 'ArrowLeft' : 'ArrowUp';
          if (event.key !== increase && event.key !== (side ? 'ArrowRight' : 'ArrowDown')) return;
          event.preventDefault();
          event.stopPropagation();
          onHeightChange(Math.max(30, Math.min(100, height + (event.key === increase ? 10 : -10))));
        }}
      >
        <span aria-hidden="true" />
      </div>
      <button
        type="button"
        aria-label={height >= 95 ? 'Код на половину экрана' : 'Развернуть код'}
        aria-pressed={height >= 95}
        onClick={() => onHeightChange(height >= 95 ? 50 : 100)}
      >
        {height >= 95 ? '½' : '↕'}
      </button>
      <button type="button" aria-label="Закрыть панель кода" onClick={onClose}>
        ×
      </button>
    </div>
  );
}
