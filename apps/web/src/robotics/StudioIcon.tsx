import type { SVGProps } from 'react';

// Toolbar geometry from the published Studio v29 interface.
const paths = {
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
