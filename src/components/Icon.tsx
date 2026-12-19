import { useId, type CSSProperties, type ReactNode } from 'react';

export type IconName =
  | 'home'
  | 'chart'
  | 'gear'
  | 'power'
  | 'chevron-left'
  | 'chevron-right'
  | 'chevron-down'
  | 'plus'
  | 'close'
  | 'pin'
  | 'refresh'
  | 'bolt'
  | 'check'
  | 'eye-off'
  | 'eye'
  | 'trash'
  | 'copy'
  | 'globe'
  | 'wifi-off'
  | 'shield'
  | 'arrow-down'
  | 'arrow-up'
  | 'arrow-up-down'
  | 'more'
  | 'link'
  | 'file'
  | 'clipboard'
  | 'list'
  | 'sort'
  | 'info'
  | 'pause'
  | 'edit'
  | 'clock'
  | 'server'
  | 'arrow-right';

interface IconProps {
  name: IconName;
  size?: number;
  stroke?: number;
  className?: string;
  style?: CSSProperties;
  filled?: boolean;
}

/* Single-weight, 24-grid line icons drawn in the SF Symbols spirit:
   rounded caps and joins, consistent 1.7 optical stroke. */
const PATHS: Record<IconName, ReactNode> = {
  home: (
    <>
      <path d="M4 10.4 12 4l8 6.4v8.1a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5z" />
      <path d="M9.6 20v-5.6a1 1 0 0 1 1-1h2.8a1 1 0 0 1 1 1V20" />
    </>
  ),
  chart: (
    <>
      <path d="M4 4v15.2A.8.8 0 0 0 4.8 20H20" />
      <path d="m7.5 15 3.6-4.2 3 2.4 4.9-6" />
    </>
  ),
  gear: (
    <>
      <circle cx="12" cy="12" r="2.7" />
      <path d="M 9.93 6.15 L 10.45 3.95 A 8.2 8.2 0 0 1 13.55 3.95 L 14.07 6.15 A 6.2 6.2 0 0 1 14.67 6.40 L 16.60 5.21 A 8.2 8.2 0 0 1 18.79 7.40 L 17.60 9.33 A 6.2 6.2 0 0 1 17.85 9.93 L 20.05 10.45 A 8.2 8.2 0 0 1 20.05 13.55 L 17.85 14.07 A 6.2 6.2 0 0 1 17.60 14.67 L 18.79 16.60 A 8.2 8.2 0 0 1 16.60 18.79 L 14.67 17.60 A 6.2 6.2 0 0 1 14.07 17.85 L 13.55 20.05 A 8.2 8.2 0 0 1 10.45 20.05 L 9.93 17.85 A 6.2 6.2 0 0 1 9.33 17.60 L 7.40 18.79 A 8.2 8.2 0 0 1 5.21 16.60 L 6.40 14.67 A 6.2 6.2 0 0 1 6.15 14.07 L 3.95 13.55 A 8.2 8.2 0 0 1 3.95 10.45 L 6.15 9.93 A 6.2 6.2 0 0 1 6.40 9.33 L 5.21 7.40 A 8.2 8.2 0 0 1 7.40 5.21 L 9.33 6.40 A 6.2 6.2 0 0 1 9.93 6.15 Z" />
    </>
  ),
  power: (
    <>
      <path d="M12 3.5v8.2" />
      <path d="M7.05 6.9a7.2 7.2 0 1 0 9.9 0" />
    </>
  ),
  'chevron-left': <path d="m14.5 5.5-6.5 6.5 6.5 6.5" />,
  'chevron-right': <path d="m9.5 5.5 6.5 6.5-6.5 6.5" />,
  'chevron-down': <path d="m5.5 9.5 6.5 6.5 6.5-6.5" />,
  plus: <path d="M12 5v14M5 12h14" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  pin: (
    <>
      <path d="M9.2 3.8h5.6l-.9 5.3 3.3 3.3H6.8l3.3-3.3z" />
      <path d="M12 12.4V20.2" />
    </>
  ),
  refresh: (
    <>
      <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" />
      <path d="M19.7 4.2v4.6h-4.6" />
    </>
  ),
  bolt: <path d="M13.2 2.8 5.4 13.3h5.4l-1 7.9 7.8-10.5h-5.4z" />,
  check: <path d="m5 12.6 4.5 4.4L19 7.4" />,
  'eye-off': (
    <>
      <path d="M4 4l16 16" />
      <path d="M9.9 5.3A9.8 9.8 0 0 1 12 5c5 0 8.5 4.3 9.6 6a1 1 0 0 1 0 1.1 15 15 0 0 1-2.7 3.3M6.4 7.4A15.5 15.5 0 0 0 2.4 11a1 1 0 0 0 0 1.1C3.5 13.7 7 18 12 18a9.4 9.4 0 0 0 4.2-1" />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
    </>
  ),
  eye: (
    <>
      <path d="M2.4 11.9a1 1 0 0 1 0-1.1C3.5 9.2 7 5 12 5s8.5 4.2 9.6 5.8a1 1 0 0 1 0 1.1C20.5 13.5 17 18 12 18s-8.5-4.5-9.6-6.1z" />
      <circle cx="12" cy="11.5" r="2.6" />
    </>
  ),
  trash: (
    <>
      <path d="M4.5 6.5h15M9.5 6.5V4.8a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1.7" />
      <path d="M6.5 6.5 7.4 19a1.5 1.5 0 0 0 1.5 1.4h6.2a1.5 1.5 0 0 0 1.5-1.4l.9-12.5M10 10.5v6M14 10.5v6" />
    </>
  ),
  copy: (
    <>
      <rect x="8.5" y="8.5" width="11" height="11" rx="2.2" />
      <path d="M15.5 8.5V6.7a2.2 2.2 0 0 0-2.2-2.2H6.7a2.2 2.2 0 0 0-2.2 2.2v6.6a2.2 2.2 0 0 0 2.2 2.2h1.8" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.6 12h16.8M12 3.5c2.3 2.4 3.5 5.3 3.5 8.5s-1.2 6.1-3.5 8.5c-2.3-2.4-3.5-5.3-3.5-8.5s1.2-6.1 3.5-8.5z" />
    </>
  ),
  'wifi-off': (
    <>
      <path d="M3 3l18 18" />
      <path d="M8.6 15.2a4.9 4.9 0 0 1 6.9 0" />
      <path d="M5.2 11.6a9.8 9.8 0 0 1 3.2-2.1M18.8 11.6a9.8 9.8 0 0 0-6.4-2.6" />
      <path d="M2 8.2a14.4 14.4 0 0 1 3.7-2.5M22 8.2a14.4 14.4 0 0 0-9.5-3.1" />
      <circle cx="12" cy="19" r="0.6" fill="currentColor" stroke="none" />
    </>
  ),
  shield: (
    <>
      <path d="M12 3.2 5 6v5.6c0 4.2 2.8 7.4 7 9.2 4.2-1.8 7-5 7-9.2V6z" />
      <path d="m9.2 12 2 2 3.6-3.8" />
    </>
  ),
  'arrow-down': <path d="M12 4.5v15M6.5 14l5.5 5.5 5.5-5.5" />,
  'arrow-up': <path d="M12 19.5v-15M6.5 10 12 4.5 17.5 10" />,
  'arrow-up-down': <path d="M8 4.5v15M4.5 8 8 4.5 11.5 8M16 19.5v-15M12.5 16l3.5 3.5 3.5-3.5" />,
  more: (
    <>
      <circle cx="5.5" cy="12" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="18.5" cy="12" r="1.2" fill="currentColor" stroke="none" />
    </>
  ),
  link: (
    <>
      <path d="M10.2 13.8a4.2 4.2 0 0 0 5.9 0l2.8-2.8a4.2 4.2 0 0 0-5.9-5.9l-1.1 1.1" />
      <path d="M13.8 10.2a4.2 4.2 0 0 0-5.9 0l-2.8 2.8a4.2 4.2 0 0 0 5.9 5.9l1.1-1.1" />
    </>
  ),
  file: (
    <>
      <path d="M13.5 3.5H7.4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h9.2a2 2 0 0 0 2-2V8.6z" />
      <path d="M13.5 3.5v5.1h5.1" />
    </>
  ),
  clipboard: (
    <>
      <rect x="5.5" y="4.8" width="13" height="15.7" rx="2.2" />
      <path d="M9.2 4.8a2.8 2.8 0 0 1 5.6 0M9 11h6M9 14.6h4.2" />
    </>
  ),
  list: <path d="M8.5 6.5h11M8.5 12h11M8.5 17.5h11M4.6 6.5h.01M4.6 12h.01M4.6 17.5h.01" />,
  sort: <path d="M7 4.5v15M3.8 7.7 7 4.5l3.2 3.2M17 19.5v-15M13.8 16.3 17 19.5l3.2-3.2" />,
  info: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5.2M12 7.8h.01" />
    </>
  ),
  pause: <path d="M9 5.5v13M15 5.5v13" />,
  edit: <path d="M4.5 19.5h4l10.2-10.2a2.2 2.2 0 0 0-3.1-3.1L5.4 16.4l-.9 3.1zM13.8 7.8l2.6 2.6" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5v4.8l3.2 1.9" />
    </>
  ),
  server: (
    <>
      <rect x="3.5" y="4.2" width="17" height="6.6" rx="2" />
      <rect x="3.5" y="13.2" width="17" height="6.6" rx="2" />
      <path d="M7 7.5h.01M7 16.5h.01M10.5 7.5h4M10.5 16.5h4" />
    </>
  ),
  'arrow-right': <path d="M4.5 12h15M14 6.5l5.5 5.5-5.5 5.5" />,
};

export function Icon({ name, size = 22, stroke = 1.7, className, style, filled }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={filled ? 0 : stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={style}
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}

/**
 * The Detent logo: the app icon orb in miniature. The base takes `currentColor`
 * (`--live`, i.e. the selected accent palette); shading/sheen are neutral overlays,
 * so the mark recolours with the accent just like the connection controls.
 */
export function DetentMark({ size = 16, className, style }: { size?: number; className?: string; style?: CSSProperties }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const shade = `orb-shade-${uid}`;
  const sheen = `orb-sheen-${uid}`;
  const clip = `orb-clip-${uid}`;
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" className={className} style={style} aria-hidden="true">
      <defs>
        <radialGradient id={shade} cx="50%" cy="50%" r="52%">
          <stop offset="0%" stopColor="#000000" stopOpacity="0" />
          <stop offset="58%" stopColor="#000000" stopOpacity="0" />
          <stop offset="82%" stopColor="#000000" stopOpacity="0.24" />
          <stop offset="100%" stopColor="#000000" stopOpacity="0.56" />
        </radialGradient>
        <linearGradient id={sheen} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.82" />
          <stop offset="18%" stopColor="#ffffff" stopOpacity="0.5" />
          <stop offset="42%" stopColor="#ffffff" stopOpacity="0.2" />
          <stop offset="62%" stopColor="#ffffff" stopOpacity="0.04" />
          <stop offset="78%" stopColor="#ffffff" stopOpacity="0" />
        </linearGradient>
        <clipPath id={clip}>
          <circle cx="32" cy="32" r="29" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clip})`}>
        <circle cx="32" cy="32" r="29" fill="currentColor" />
        <ellipse cx="32" cy="18" rx="21" ry="13" fill={`url(#${sheen})`} />
        <ellipse cx="27" cy="13.5" rx="8" ry="3" fill="#ffffff" opacity="0.85" />
        <ellipse cx="32" cy="51" rx="17" ry="8" fill="#ffffff" opacity="0.16" />
        <circle cx="32" cy="32" r="29" fill={`url(#${shade})`} />
        <circle cx="32" cy="32" r="29" stroke="#000000" strokeOpacity="0.35" strokeWidth="3" />
      </g>
    </svg>
  );
}
