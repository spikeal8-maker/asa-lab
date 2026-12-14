/** Original, deterministic portraits. No images or external requests. */
export function Robot({ name, tier, size = 42 }: { name: string; tier: number; size?: number }) {
  const variant = Array.from(name).reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 0) >>> 0;
  const [body, light] =
    tier >= 4
      ? ['#51286e', '#ffad8b']
      : tier >= 3
        ? ['#293458', '#ffce63']
        : tier === 2
          ? ['#375daf', '#a6ecff']
          : ['#087871', '#95ffe0'];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      aria-hidden="true"
      style={{ verticalAlign: 'middle', flexShrink: 0, marginRight: size === 32 ? 0 : 6 }}
    >
      <circle cx="32" cy="32" r="31" fill={light} />
      <path fill={body} d="M13 55Q32 37 51 55Q32 70 13 55M5 26H59V39H5Z" />
      <rect x="10" y="15" width="44" height="35" rx={variant % 2 ? 16 : 10} fill={body} />
      {tier >= 3 ? (
        <path
          fill={light}
          stroke={body}
          strokeWidth="2"
          d="M21 18 18 7 27 12 32 4 37 12 46 7 43 18Z"
        />
      ) : (
        <path
          stroke={body}
          strokeWidth="4"
          strokeLinecap="round"
          d={variant % 3 ? 'M32 17V8' : 'M23 18L18 9M41 18L46 9'}
        />
      )}
      <rect x="14" y="22" width="36" height="19" rx="9" fill="#121d35" />
      <path
        d={
          tier >= 3
            ? 'M21 29L27 32M43 29L37 32'
            : variant % 2
              ? 'M22 30V33M42 30V33'
              : 'M21 33L24 30 27 33M37 33L40 30 43 33'
        }
        stroke={light}
        strokeWidth="4"
        strokeLinecap="round"
        fill="none"
      />
      <path stroke={light} strokeWidth="2" d="M28 45H36" />
    </svg>
  );
}
