import { useLayoutEffect, useRef, type RefObject } from 'react';

// The toolbar is portalled and can scroll independently of the editor.
export function useAnchoredMenu<T extends HTMLElement>(
  open: boolean,
  anchor: RefObject<HTMLElement | null>,
  close: () => void,
) {
  const menu = useRef<T>(null);
  const dismiss = useRef(close);
  dismiss.current = close;
  useLayoutEffect(() => {
    const trigger = anchor.current,
      node = menu.current;
    if (!open || !trigger || !node) return;
    function position() {
      const rect = trigger!.getBoundingClientRect();
      const top = rect.bottom + 5;
      node!.style.position = 'fixed';
      node!.style.top = top + 'px';
      node!.style.right = 'auto';
      node!.style.maxHeight = Math.max(0, window.innerHeight - top - 6) + 'px';
      node!.style.left =
        Math.max(
          6,
          Math.min(
            rect.left + (rect.width - node!.offsetWidth) / 2,
            window.innerWidth - node!.offsetWidth - 6,
          ),
        ) + 'px';
    }
    function outside(e: PointerEvent) {
      if (!trigger!.contains(e.target as Node) && !node!.contains(e.target as Node))
        dismiss.current();
    }
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.stopPropagation();
        dismiss.current();
        trigger!.focus({ preventScroll: true });
      }
    }
    position();
    const observer = new ResizeObserver(position);
    observer.observe(trigger);
    observer.observe(node);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape, true);
    };
  }, [open, anchor]);
  return menu;
}
