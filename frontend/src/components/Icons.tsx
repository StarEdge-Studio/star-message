import React from 'react';

interface IconProps {
  size?: number;
  className?: string;
}

const baseProps = (size: number, className?: string) => ({
  width: size,
  height: size,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.9,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  className,
  'aria-hidden': true as const,
});

export const IconShield: React.FC<IconProps> = ({ size = 20, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M12 2.5 4.5 5.6v5.6c0 5.1 3.2 9.4 7.5 10.8 4.3-1.4 7.5-5.7 7.5-10.8V5.6L12 2.5Z" />
    <path d="m9 12.2 2 2 4.2-4.4" />
  </svg>
);

export const IconLock: React.FC<IconProps> = ({ size = 20, className }) => (
  <svg {...baseProps(size, className)}>
    <rect x="4.5" y="10.5" width="15" height="10" rx="3" />
    <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" />
    <circle cx="12" cy="15.5" r="1.2" fill="currentColor" stroke="none" />
  </svg>
);

export const IconKey: React.FC<IconProps> = ({ size = 20, className }) => (
  <svg {...baseProps(size, className)}>
    <circle cx="8" cy="12" r="4" />
    <path d="M12 12h9" />
    <path d="M18 12v3" />
    <path d="M21 12v2.2" />
  </svg>
);

export const IconSparkle: React.FC<IconProps> = ({ size = 20, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M12 3c.6 4.4 2.6 6.4 7 7-4.4.6-6.4 2.6-7 7-.6-4.4-2.6-6.4-7-7 4.4-.6 6.4-2.6 7-7Z" />
  </svg>
);

export const IconSend: React.FC<IconProps> = ({ size = 20, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M3.5 11.5 20.5 4l-4.5 16.5-4.3-6.2-8.2-2.8Z" />
    <path d="m11.7 14.3 8.8-10.3" />
  </svg>
);

export const IconAttach: React.FC<IconProps> = ({ size = 20, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="m20.5 11.3-8.6 8.6a5.2 5.2 0 0 1-7.4-7.4l9.2-9.2a3.4 3.4 0 0 1 4.8 4.8l-9 9a1.7 1.7 0 0 1-2.4-2.4l8.1-8.1" />
  </svg>
);

export const IconImage: React.FC<IconProps> = ({ size = 20, className }) => (
  <svg {...baseProps(size, className)}>
    <rect x="3.5" y="4.5" width="17" height="15" rx="3" />
    <circle cx="8.8" cy="9.5" r="1.4" />
    <path d="m4.5 16.5 4.8-4.5 3.4 3.2 2.7-2.5 4.1 3.8" />
  </svg>
);

export const IconFile: React.FC<IconProps> = ({ size = 20, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M6.5 3.5h7l4.5 4.5v12.5a1.5 1.5 0 0 1-1.5 1.5h-10A1.5 1.5 0 0 1 5 20.5v-15.5A1.5 1.5 0 0 1 6.5 3.5Z" />
    <path d="M13.5 3.5V8H18" />
  </svg>
);

export const IconDownload: React.FC<IconProps> = ({ size = 20, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M12 4v11" />
    <path d="m7.5 11.2 4.5 4.5 4.5-4.5" />
    <path d="M5 19.5h14" />
  </svg>
);

export const IconCopy: React.FC<IconProps> = ({ size = 18, className }) => (
  <svg {...baseProps(size, className)}>
    <rect x="8.5" y="8.5" width="11" height="11" rx="2.5" />
    <path d="M5.5 15.5h-1a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 4.5 3.5h9a1.5 1.5 0 0 1 1.5 1.5v1" />
  </svg>
);

export const IconCheck: React.FC<IconProps> = ({ size = 18, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="m5 12.5 4.5 4.5L19 7.5" />
  </svg>
);

export const IconFlame: React.FC<IconProps> = ({ size = 20, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M12.2 2.8c.5 3.5-2.6 5.2-2.6 8.2a2.6 2.6 0 0 0 5.1.8c.8 1.2 1.3 2.6 1.3 4a4.8 4.8 0 0 1-9.6 0c0-3.2 2.1-5.9 5.8-13Z" />
  </svg>
);

export const IconExit: React.FC<IconProps> = ({ size = 20, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M9.5 4.5h-4a1.5 1.5 0 0 0-1.5 1.5v12a1.5 1.5 0 0 0 1.5 1.5h4" />
    <path d="M15.5 16.5 20 12l-4.5-4.5" />
    <path d="M20 12H9.5" />
  </svg>
);

export const IconPalette: React.FC<IconProps> = ({ size = 20, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M12 3a9 9 0 1 0 0 18h1.5a2.3 2.3 0 0 0 1.7-3.9 2.3 2.3 0 0 1 1.7-3.8H18a3 3 0 0 0 3-3A7.3 7.3 0 0 0 12 3Z" />
    <circle cx="8" cy="10" r="1" fill="currentColor" stroke="none" />
    <circle cx="11.5" cy="7.5" r="1" fill="currentColor" stroke="none" />
    <circle cx="15.5" cy="9" r="1" fill="currentColor" stroke="none" />
  </svg>
);

export const IconSun: React.FC<IconProps> = ({ size = 18, className }) => (
  <svg {...baseProps(size, className)}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2.8v2.2M12 19v2.2M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M2.8 12H5M19 12h2.2M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6" />
  </svg>
);

export const IconMoon: React.FC<IconProps> = ({ size = 18, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M19.5 14.2A7.5 7.5 0 0 1 9.8 4.5a7.8 7.8 0 1 0 9.7 9.7Z" />
  </svg>
);

export const IconRefresh: React.FC<IconProps> = ({ size = 18, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M20 12a8 8 0 1 1-2.3-5.6" />
    <path d="M20 4.5v4.8h-4.8" />
  </svg>
);

export const IconClock: React.FC<IconProps> = ({ size = 18, className }) => (
  <svg {...baseProps(size, className)}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5V12l3.2 2" />
  </svg>
);

export const IconEyeOff: React.FC<IconProps> = ({ size = 18, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M3.5 3.5 20.5 20.5" />
    <path d="M10.4 5.3A8.8 8.8 0 0 1 12 5c5.2 0 8.8 4.4 9.5 7-.3 1.1-1.3 2.9-3 4.3" />
    <path d="M6.4 6.7C4.5 8.2 3.1 10.3 2.5 12c.7 2.6 4.3 7 9.5 7 1.7 0 3.3-.5 4.6-1.2" />
  </svg>
);

export const IconClose: React.FC<IconProps> = ({ size = 20, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M6 6 18 18M18 6 6 18" />
  </svg>
);

export const IconTrash: React.FC<IconProps> = ({ size = 18, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M4.5 6.5h15" />
    <path d="M9.5 3.8h5" />
    <path d="M6.5 6.5 7.5 19a1.6 1.6 0 0 0 1.6 1.5h5.8a1.6 1.6 0 0 0 1.6-1.5l1-12.5" />
  </svg>
);

export const IconTune: React.FC<IconProps> = ({ size = 20, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
    <circle cx="15" cy="7" r="2" />
    <circle cx="9" cy="17" r="2" />
  </svg>
);

export const IconQr: React.FC<IconProps> = ({ size = 18, className }) => (
  <svg {...baseProps(size, className)}>
    <rect x="3.5" y="3.5" width="6.5" height="6.5" rx="1.2" />
    <rect x="14" y="3.5" width="6.5" height="6.5" rx="1.2" />
    <rect x="3.5" y="14" width="6.5" height="6.5" rx="1.2" />
    <path d="M14 14h2.5v2.5H14zM18 18h2.5v2.5H18zM18 14h2.5M14 19h2" />
  </svg>
);

export const IconWave: React.FC<IconProps> = ({ size = 18, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M3 12c1.8-4 3.4-4 5.2 0s3.4 4 5.2 0 3.4-4 5.2 0 1.6 2 2.4 0" />
  </svg>
);

export const IconPlus: React.FC<IconProps> = ({ size = 18, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M12 5v14M5 12h14" />
  </svg>
);

export const IconMenu: React.FC<IconProps> = ({ size = 18, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M4 7h16M4 12h16M4 17h16" />
  </svg>
);

export const IconBell: React.FC<IconProps> = ({ size = 18, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M6 10a6 6 0 0 1 12 0c0 3.4 1.2 5 2 6H4c.8-1 2-2.6 2-6Z" />
    <path d="M9.6 19a2.6 2.6 0 0 0 4.8 0" />
  </svg>
);

export const IconBellOff: React.FC<IconProps> = ({ size = 18, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M3.5 3.5 20.5 20.5" />
    <path d="M8.7 5.2A6 6 0 0 1 18 10c0 2.1.5 3.6 1 4.6" />
    <path d="M6.2 8.7A6 6 0 0 0 6 10c0 3.4-1.2 5-2 6h11.5" />
    <path d="M9.6 19a2.6 2.6 0 0 0 4.8 0" />
  </svg>
);

export const IconReply: React.FC<IconProps> = ({ size = 16, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M9.5 7 4.5 11.5 9.5 16" />
    <path d="M5 11.5h8.5a6 6 0 0 1 6 6v1" />
  </svg>
);

export const IconSmile: React.FC<IconProps> = ({ size = 18, className }) => (
  <svg {...baseProps(size, className)}>
    <circle cx="12" cy="12" r="9" />
    <circle cx="9" cy="10" r="1" fill="currentColor" stroke="none" />
    <circle cx="15" cy="10" r="1" fill="currentColor" stroke="none" />
    <path d="M8.5 14.5a4.2 4.2 0 0 0 7 0" />
  </svg>
);

export const IconExternalLink: React.FC<IconProps> = ({ size = 18, className }) => (
  <svg {...baseProps(size, className)}>
    <path d="M14 5h5v5" />
    <path d="M10 14 19 5" />
    <path d="M19 14v3.5A1.5 1.5 0 0 1 17.5 19h-11A1.5 1.5 0 0 1 5 17.5v-11A1.5 1.5 0 0 1 6.5 5H10" />
  </svg>
);

export const IconMail: React.FC<IconProps> = ({ size = 18, className }) => (
  <svg {...baseProps(size, className)}>
    <rect x="3.5" y="5.5" width="17" height="13" rx="2.5" />
    <path d="m4.5 7 7.5 5.5L19.5 7" />
  </svg>
);
