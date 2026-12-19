import { useRef, useId } from 'react';
import { AiChatIcon } from './AiChatIcon';

export function AiThreadActions({
  title,
  archived,
  disabled,
  rename,
  archive,
  remove,
}: {
  title: string;
  archived: boolean;
  disabled: boolean;
  rename: () => void;
  archive: () => void;
  remove: () => void;
}) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => {
    panel.current?.hidePopover();
    trigger.current?.focus();
  };
  const toggle = () => {
    const p = panel.current,
      b = trigger.current;
    if (!p || !b) return;
    if (p.matches(':popover-open')) {
      close();
      return;
    }
    p.showPopover();
    const rect = b.getBoundingClientRect();
    p.style.left =
      Math.max(8, Math.min(innerWidth - p.offsetWidth - 8, rect.right - p.offsetWidth)) + 'px';
    p.style.top =
      Math.max(
        8,
        rect.bottom + p.offsetHeight + 8 <= innerHeight
          ? rect.bottom + 3
          : rect.top - p.offsetHeight - 3,
      ) + 'px';
    p.querySelector('button')?.focus();
  };
  return (
    <div className="asa-ai-thread-actions">
      <button
        type="button"
        ref={trigger}
        className="asa-ai-thread-action"
        aria-controls={id}
        aria-label={'Действия: ' + title}
        disabled={disabled}
        onClick={toggle}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true">
          {[5, 12, 19].map((x) => (
            <circle key={x} cx={x} cy="12" r="1.7" />
          ))}
        </svg>
      </button>
      <div
        className="chat-thread-popover"
        id={id}
        role="group"
        aria-label="Действия с диалогом"
        ref={panel}
        {...{ popover: 'auto' }}

        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            close();
          }
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const nodes = Array.from(e.currentTarget.querySelectorAll('button'));
            nodes[
              (nodes.indexOf(document.activeElement as HTMLButtonElement) +
                (e.key === 'ArrowDown' ? 1 : -1) +
                nodes.length) %
                nodes.length
            ]?.focus();
          }
        }}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget) && e.relatedTarget !== trigger.current)
            e.currentTarget.hidePopover();
        }}
      >
        <button
          type="button"
          disabled={disabled}
          aria-label={'Переименовать: ' + title}
          onClick={() => {
            close();
            rename();
          }}
        >
          <AiChatIcon name="edit" size={16} />
          Переименовать
        </button>
        <button
          type="button"
          disabled={disabled}
          aria-label={(archived ? 'Восстановить: ' : 'В архив: ') + title}
          onClick={() => {
            close();
            archive();
          }}
        >
          <AiChatIcon name="archive" size={16} />
          {archived ? 'Восстановить' : 'В архив'}
        </button>
        <button
          type="button"
          disabled={disabled}
          aria-label={'Удалить: ' + title}
          onClick={() => {
            close();
            remove();
          }}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            stroke="currentColor"
            fill="none"
            strokeWidth="1.7"
            aria-hidden="true"
          >
            <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7" />
          </svg>
          Удалить
        </button>
      </div>
    </div>
  );
}
