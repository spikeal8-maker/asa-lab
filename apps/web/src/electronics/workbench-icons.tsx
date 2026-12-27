import type { SVGProps } from 'react';

export type IconProps = SVGProps<SVGSVGElement>;

function IconBase({ children, ...props }: IconProps): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {children}
    </svg>
  );
}

export function ArrowLeftIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <path d="M19 12H5" />
      <path d="m11 18-6-6 6-6" />
    </IconBase>
  );
}
export function DuplicateIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <rect x="8" y="8" width="13" height="13" rx="2.5" />
      <path d="M15.5 5V4.5a2 2 0 0 0-2-2H5a2.5 2.5 0 0 0-2.5 2.5v8.5a2 2 0 0 0 2 2H5" />
    </IconBase>
  );
}
export function CloneIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <rect x="3" y="3" width="18" height="18" rx="4" />
      <path d="M7.5 12h9M12 7.5v9" />
    </IconBase>
  );
}
export function PasteIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <path d="M8 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 12h6M9 16h4" />
      <rect x="8" y="2.5" width="8" height="5" rx="2" />
    </IconBase>
  );
}
export function DeleteIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <path d="M3 6h18M9 6V3h6v3M5.5 6l1 13a2 2 0 0 0 2 2h7a2 2 0 0 0 2-2l1-13M10 10v7m4-7v7" />
    </IconBase>
  );
}
export function UndoIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <path d="m9 4-6 6 6 6M4 10h10a7 7 0 0 1 7 7v2" />
    </IconBase>
  );
}
export function RedoIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <path d="m15 4 6 6-6 6m5-6H10a7 7 0 0 0-7 7v2" />
    </IconBase>
  );
}
export function CommentIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <path d="M6 3.5h12a3 3 0 0 1 3 3V15a3 3 0 0 1-3 3h-8l-6 3v-4a3 3 0 0 1-1-2V6.5a3 3 0 0 1 3-3Z M7.5 9h9m-9 4h6" />
    </IconBase>
  );
}
export function TextIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <path d="M4 8V4h16v4M12 4v16m-4 0h8" />
    </IconBase>
  );
}
export function AngleIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <path d="M4 4v16h16M4 14h6v6" />
      <path d="M9 4a11 11 0 0 1 11 11" strokeDasharray="2 3" />
    </IconBase>
  );
}
export function InspectIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <rect x="3" y="3" width="18" height="18" rx="3" />
      <circle cx="12" cy="12" r="3" />
      <path d="M12 7V5M12 19v-2M7 12H5M19 12h-2" />
    </IconBase>
  );
}
export function ViewIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <path d="M3 3h18v14H9l-6 4z" />
      <path d="M6 10s2.2-3.2 6-3.2 6 3.2 6 3.2-2.2 3.2-6 3.2S6 10 6 10Z" />
      <circle cx="12" cy="10" r="2.1" />
    </IconBase>
  );
}
export function FitIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5" />
      <path d="m3 8 5-5M21 8l-5-5M3 16l5 5M21 16l-5 5" />
    </IconBase>
  );
}
export function ZoomInIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m16 16 5 5M10.5 7.5v6M7.5 10.5h6" />
    </IconBase>
  );
}
export function ZoomOutIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m16 16 5 5M7.5 10.5h6" />
    </IconBase>
  );
}
export function PlayIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <path
        d="M5.5 4.65A1.7 1.7 0 0 1 8.08 3.2l12.05 7.35a1.7 1.7 0 0 1 0 2.9L8.08 20.8a1.7 1.7 0 0 1-2.58-1.45Z"
        fill="currentColor"
        stroke="none"
      />
    </IconBase>
  );
}
export function StopIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <rect x="4" y="4" width="16" height="16" rx="3" fill="currentColor" stroke="none" />
    </IconBase>
  );
}
export function SaveIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <path d="M5 3h11l5 5v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM8 3v6h7V3M7 21v-7h10v7" />
    </IconBase>
  );
}
export function ShareIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <circle cx="18" cy="5" r="2.5" />
      <circle cx="6" cy="12" r="2.5" />
      <circle cx="18" cy="19" r="2.5" />
      <path d="m8.2 10.8 7.6-4.5M8.2 13.2l7.6 4.5" />
    </IconBase>
  );
}
export function CodeIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <path d="m7 6-5 6 5 6m10-12 5 6-5 6M14 3l-4 18" />
    </IconBase>
  );
}
export function CircuitIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <rect x="2.5" y="4" width="19" height="16" rx="3" />
      <path d="M3 10h6V7m12 7h-6v3M7 15h2m6-6h2" />
    </IconBase>
  );
}
export function SchematicIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <path d="M2 12h4l2-5 3 10 3-10 3 10 1.5-5H22" />
    </IconBase>
  );
}
export function GridIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
    </IconBase>
  );
}
export function ListIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <path d="M8 6h13M8 12h13M8 18h13" />
      <circle cx="3.5" cy="6" r=".8" fill="currentColor" stroke="none" />
      <circle cx="3.5" cy="12" r=".8" fill="currentColor" stroke="none" />
      <circle cx="3.5" cy="18" r=".8" fill="currentColor" stroke="none" />
    </IconBase>
  );
}
export function SearchIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m16 16 5 5" />
    </IconBase>
  );
}
export function ChevronIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <path d="m8 10 4 4 4-4" />
    </IconBase>
  );
}
export function CollapseIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <path d="m14 6-6 6 6 6" />
    </IconBase>
  );
}
export function ExpandIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <path d="m10 6 6 6-6 6" />
    </IconBase>
  );
}
export function RotateIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <path d="M20 5v6h-6M20 11a8.5 8.5 0 1 0-2 7" />
    </IconBase>
  );
}
export function MirrorIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <path d="M12 2v20" strokeDasharray="2 3" />
      <path d="M3 6l6 4v9H3zM21 6l-6 4v9h6z" />
    </IconBase>
  );
}
export function WireIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <path d="M4 12h16" strokeWidth="3.2" />
      <rect x="2.5" y="10.5" width="3" height="3" fill="currentColor" stroke="none" />
      <rect x="18.5" y="10.5" width="3" height="3" fill="currentColor" stroke="none" />
    </IconBase>
  );
}
export function FolderIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <path d="M3 6h7l2 2h9v11H3z" />
    </IconBase>
  );
}
export function ClassesIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <circle cx="8" cy="8" r="3" />
      <circle cx="17" cy="9" r="2.5" />
      <path d="M2.5 20c.5-4 2.3-6 5.5-6s5 2 5.5 6M14 15c3.5-.5 6 1.2 7 5" />
    </IconBase>
  );
}
export function UserIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c.8-5 3.5-7 8-7s7.2 2 8 7" />
    </IconBase>
  );
}
export function CloseIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <path d="m6 6 12 12M18 6 6 18" />
    </IconBase>
  );
}
export function MoreIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <circle cx="5" cy="12" r="1" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1" fill="currentColor" stroke="none" />
    </IconBase>
  );
}
export function CheckIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <path d="m5 12 4 4L19 6" />
    </IconBase>
  );
}
export function MinusIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <path d="M5 12h14" />
    </IconBase>
  );
}
export function PlusIcon(props: IconProps): JSX.Element {
  return (
    <IconBase {...props}>
      <path d="M12 5v14M5 12h14" />
    </IconBase>
  );
}
