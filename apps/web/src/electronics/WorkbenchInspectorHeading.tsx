import { useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import type { SchematicComponent } from '../api';
import { ChevronIcon } from './workbench-icons';

export function TechnicalInfoIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <circle cx="10" cy="4.25" r="1.55" />
      <path
        d="M8 8h2.5v8M8 16h5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function InspectorHelpIcon(): JSX.Element {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M6 6a4 3.45 0 0 1 8 .1c0 3-4 3.1-4 5.7" />
      <circle cx="10" cy="16" r="1.3" stroke="none" fill="currentColor" />
    </svg>
  );
}

function PropertiesIcon(): JSX.Element {
  return (
    <svg
      className="properties-sliders"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M2 6h3m5 0h8M2 14h8m5 0h3" />
      <circle cx="7.5" cy="6" r="2.4" />
      <circle cx="12.5" cy="14" r="2.4" />
    </svg>
  );
}

// Measure the selected body, never resize or refit the canvas. Prefer a
// full side column. On smaller laptops use the space above/below a wide Uno.
function placeInspector(panel: HTMLElement, stage: Element) {
  const part = stage.querySelector('.workbench-component-selected .workbench-part');
  if (!part) return;
  const target = part.getBoundingClientRect();
  const area = stage.getBoundingClientRect();
  const right = area.right - target.right - 8;
  const left = target.left - area.left - 54;
  const top = target.top - area.top - 16;
  const bottom = area.bottom - target.bottom - 16;
  const compact = window.innerWidth <= 980;
  const width = compact ? Math.min(310, area.width * 0.44) : panel.offsetWidth;
  let dock = 'right';
  if (right < width) {
    if (left >= width) dock = 'left';
    else if (!compact && Math.max(top, bottom) >= 160) {
      dock = top > bottom ? 'above' : 'below';
      panel.style.setProperty('--properties-room', Math.floor(Math.max(top, bottom)) + 'px');
    } else if (left > right) dock = 'left';
  }
  if (dock === 'left' || dock === 'right') panel.style.removeProperty('--properties-room');
  panel.dataset['dock'] = dock;
}

interface Props {
  component: SchematicComponent;
  title: string;
  name: string;
  propertiesId: string;
  disclosureRef: Ref<HTMLButtonElement>;
  mobileOpen: boolean;
  onToggle: () => void;
  children: ReactNode;
}

export function WorkbenchInspectorHeading({
  component,
  title,
  name,
  propertiesId,
  disclosureRef,
  mobileOpen,
  onToggle,
  children,
}: Props): JSX.Element {
  const heading = useRef<HTMLDivElement>(null);
  const [folded, setFolded] = useState(false);
  useLayoutEffect(() => {
    const panel = heading.current?.closest('aside');
    const stage = panel?.closest('.workbench-main')?.querySelector('.workbench-stage');
    if (!panel || !stage) return;
    const position = () => placeInspector(panel, stage);
    position();
    // Library/rotation changes may leave a different amount of free space.
    // Observing the stage only avoids feedback from edits inside the panel.
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(position);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [
    component.position.x,
    component.position.y,
    component.rotation,
    component.componentTypeId,
    component.variantId,
  ]);
  return (
    <div className="workbench-inspector-heading" ref={heading} data-desktop-folded={folded}>
      {/* Wait for native click. Moving the sheet on pointerup would let the
          browser send that click to a different part underneath it. */}
      <button
        type="button"
        ref={disclosureRef}
        className="workbench-properties-disclosure"
        aria-label={mobileOpen ? 'Свернуть параметры компонента' : 'Открыть параметры компонента'}
        aria-expanded={mobileOpen}
        aria-controls={propertiesId}
        onClick={onToggle}
      >
        <PropertiesIcon />
        <span>{mobileOpen ? name : 'Свойства'}</span>
        <ChevronIcon className="properties-chevron" />
      </button>
      <button
        type="button"
        className="workbench-inspector-title"
        aria-label={folded ? 'Развернуть свойства' : 'Свернуть свойства'}
        aria-expanded={!folded}
        aria-controls={propertiesId}
        onClick={() => setFolded((value) => !value)}
      >
        <span>{title}</span>
        <ChevronIcon />
      </button>
      {children}
    </div>
  );
}
