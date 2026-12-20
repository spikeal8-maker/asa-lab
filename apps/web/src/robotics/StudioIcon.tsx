import type { SVGProps } from 'react';

// Toolbar geometry from the published Studio v29 interface.
const paths = {
  lock: <path d="M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 4v3" />,
  unlock: <path d="M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0m-4 7v3" />,
  pin: <path d="M7 3h10M9 3v7l-4 4v1h14v-1l-4-4V3m-3 12v7" />,
  tune: <path d="M4 6h9m4 0h3M4 12h3m4 0h9M4 18h10m4 0h2M15 3v6M9 9v6m7 0v6" />,
  gauge: (
    <>
      <path d="M3 19a10 10 0 1 1 18 0H3Zm9-4 5-6M6 13h1m0-5 1 1m4-3v1m5 6h1" />
      <circle cx="12" cy="15" r="1.25" />
    </>
  ),
  split: <path d="M3 4h18v16H3zM3 12h18M8 8h8M8 16h8" />,
  track: <path d="M3 4h18v16H3zM7 16h6a2 2 0 0 0 0-4h-2a2 2 0 0 1 0-4h6" />,
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5m0-9v.5" />
    </>
  ),
  rotate: <path d="M3 11a9 9 0 1 1 2.6 7.3M3 5v6h6" />,
  side: <path d="M2 19h20M4 16h16V8H4zM8 5h8" />,
  pencil: <path d="m4 16-1 5 5-1L20 8l-4-4L4 16Zm10-10 4 4" />,
  erase: <path d="m3 14 10-11 8 8-8 10H9l-6-7Zm4-4 8 8M13 21h9" />,
  flag: <path d="M5 22V3m0 0h14l-4 5 4 5H5" />,
  paste: (
    <>
      <rect x="5" y="5" width="15" height="17" rx="2" />
      <rect x="9" y="2" width="7" height="6" rx="2" />
      <path d="M9 13h7M9 17h5" />
    </>
  ),
  copy: (
    <>
      <rect x="8" y="8" width="13" height="13" rx="2" />
      <path d="M16 8V3H3v13h5" />
    </>
  ),
  check: <path d="m4 12 5 5L20 6" />,
  more: <path strokeWidth={3} d="M12 5h.01M12 12h.01M12 19h.01" />,
  fontSize: <path d="M2 19 8 5l6 14m-9-5h6M16 7h6m-3 0v12m-3 0h6" />,
  expand: <path d="M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6" />,
  preview: <path d="M3 4h18v16H3ZM11 4v16m3-11 3 3-3 3M5 8h3m-3 4h3" />,
  cube: <path d="m12 2 9 5v10l-9 5-9-5V7Zm-9 5 9 5 9-5m-9 5v10" />,
  help: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.3 9a2.7 2.7 0 1 1 4.2 2.3c-1 .6-1.5 1-1.5 2.2m0 3h.01" />
    </>
  ),
  undo: <path d="m7 5-5 5 5 5m-5-5h12a6 6 0 0 1 6 6v2" />,
  redo: <path d="m17 5 5 5-5 5m5-5H10a6 6 0 0 0-6 6v2" />,
  code: <path d="m7 6-5 6 5 6m10-12 5 6-5 6M14 4l-4 16" />,
  terminal: (
    <>
      <rect x="3" y="4" width="18" height="13" rx="2" />
      <path d="m6 8 3 2-3 2m6 0h4m-4 5v3m-4 0h8" />
    </>
  ),
  examples: (
    <>
      <rect x="3" y="3" width="8" height="8" rx="1" />
      <rect x="13" y="3" width="8" height="8" rx="1" />
      <rect x="3" y="13" width="8" height="8" rx="1" />
      <rect x="13" y="13" width="8" height="8" rx="1" />
    </>
  ),
  catalog: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M9 3v18M15 3v18M3 9h18M3 15h18" />
    </>
  ),
  chassis: (
    <>
      <path d="m3 8 9-5 9 5v8l-9 5-9-5V8Zm0 0 9 5 9-5M12 13v8" />
      <path d="m8 7 4-2 4 2-4 2-4-2Z" />
    </>
  ),
  motor: (
    <>
      <rect x="4" y="6" width="13" height="12" rx="3" />
      <path d="M17 10h5v4h-5M2 9h2M2 15h2" />
      <circle cx="11" cy="12" r="3" />
    </>
  ),
  wheel: (
    <>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="3" />
      <path d="M12 3v6M21 12h-6M12 21v-6M3 12h6" />
    </>
  ),
  electronics: (
    <>
      <rect x="6" y="6" width="12" height="12" rx="2" />
      <path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4" />
      <rect x="9" y="9" width="6" height="6" rx="1" />
    </>
  ),
  battery: (
    <>
      <rect x="3" y="5" width="18" height="15" rx="2" />
      <path d="M8 5V2h8v3M7 9v7M5 12h4M15 12h4" />
    </>
  ),
  sensor: (
    <>
      <circle cx="12" cy="12" r="2" />
      <path d="M7 7a7 7 0 0 0 0 10M17 7a7 7 0 0 1 0 10M4 4a11 11 0 0 0 0 16M20 4a11 11 0 0 1 0 16" />
    </>
  ),
  support: (
    <>
      <path d="m7 3 10 0 4 5-4 5H7L3 8l4-5Zm3 10v8h4v-8M10 16h4M10 19h4" />
      <circle cx="12" cy="8" r="2" />
    </>
  ),

  panel: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M9 3v18" />
    </>
  ),
  select: <path d="m5 3 1.8 17 4.2-5.1 4 6.1 3-2-4-6.1 6-1.2L5 3Z" />,
  move: <path d="M12 2v20M2 12h20m-13-7 3-3 3 3m-6 14 3 3 3-3M5 9l-3 3 3 3m14-6 3 3-3 3" />,
  orbit: (
    <path d="M7 12V6.5a1.5 1.5 0 0 1 3 0V12M10 10V3.5a1.5 1.5 0 0 1 3 0V12M13 10V5a1.5 1.5 0 0 1 3 0v7M16 10V7.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-1c-2.2 0-4-1-5.3-2.8l-3.3-4.5a1.6 1.6 0 0 1 2.4-2.1L8 14" />
  ),
  measure: <path d="m3 17 14-14 4 4L7 21l-4-4Zm3-3 2 2m2-6 2 2m2-6 2 2" />,
  spread: <path d="m12 3 10 5-10 5L2 8l10-5Zm-9 9 9 5 9-5M3 16l9 5 9-5" />,
  target: (
    <>
      <circle cx="12" cy="12" r="7" />
      <circle cx="12" cy="12" r="2" />
      <path d="M12 2v5M12 17v5M2 12h5M17 12h5" />
    </>
  ),
  balance: (
    <>
      <circle cx="12" cy="12" r="7" />
      <circle cx="12" cy="12" r="2" />
      <path d="M12 2v5M12 17v5M2 12h5M17 12h5" />
    </>
  ),
  top: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="1" />
      <path d="M4 9h16M9 4v16" />
    </>
  ),
  front: (
    <>
      <rect x="4" y="5" width="16" height="14" rx="1" />
      <path d="M4 14h16M8 19v2M16 19v2" />
    </>
  ),
  fit: (
    <>
      <path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21v-2a8 8 0 0 1 16 0v2" />
    </>
  ),
  gripper: <path d="M7 3h10v5H7zM5 9h14M6 10v8h3m9-8v8h-3M9 18v3m6-3v3" />,
  suction: <path d="M9 3h6v7H9zM12 10v4m-3 0-5 6h16l-5-6zM7 20v1m10-1v1" />,
  pen: <path d="m9 3 6 0 0 14-3 4-3-4zM9 7h6M9 17h6M5 10h3m8 0h3" />,
  forward: <path d="M12 20V4m-6 6 6-6 6 6" />,
  backward: <path d="M12 4v16m-6-6 6 6 6-6" />,
  left: <path d="M5 11h10a5 5 0 0 1 5 5v4M5 11l5-5m-5 5 5 5" />,
  right: <path d="M19 11H9a5 5 0 0 0-5 5v4m15-9-5-5m5 5-5 5" />,
} as const;

export function StudioIcon({
  name,
  ...props
}: SVGProps<SVGSVGElement> & { name: keyof typeof paths }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {paths[name]}
    </svg>
  );
}
