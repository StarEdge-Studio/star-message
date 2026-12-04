import React, { useId } from 'react';

interface BrandLogoProps {
  size?: number;
  className?: string;
}

/**
 * Bespoke Star Message SVG mark: an expressive squircle speech-seal cradling a luminous
 * four-pointed star and warm accent glint. Adapts seamlessly to the active M3E palette.
 */
export const BrandLogo: React.FC<BrandLogoProps> = ({ size = 40, className }) => {
  const uid = useId().replace(/:/g, '');
  const bgId = `sm-bg-${uid}`;
  const starId = `sm-star-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={bgId} x1="6" y1="6" x2="58" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="var(--md-primary)" />
          <stop offset="100%" stopColor="var(--md-secondary)" />
        </linearGradient>
        <linearGradient id={starId} x1="20" y1="16" x2="44" y2="44" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor="var(--md-primary-container)" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="60" height="60" rx="19" fill={`url(#${bgId})`} />
      <path
        d="M15.5 26.2C15.5 18.7 22.5 13.8 31.5 13.8C40.8 13.8 48.2 19.5 48.2 27.6C48.2 35.8 40.8 41.5 31.5 41.5C28.8 41.5 26.2 41 23.9 40.1L17.1 45.6C16.2 46.3 14.9 45.5 15.2 44.3L16.9 37.8C16 34.6 15.5 31 15.5 26.2Z"
        fill="#FFFFFF"
        fillOpacity="0.16"
      />
      <path
        d="M31.5 16.2C32.45 23.7 35.3 26.55 42.8 27.5C35.3 28.45 32.45 31.3 31.5 38.8C30.55 31.3 27.7 28.45 20.2 27.5C27.7 26.55 30.55 23.7 31.5 16.2Z"
        fill={`url(#${starId})`}
      />
      <circle cx="44.8" cy="18.2" r="3.6" fill="var(--md-tertiary-container)" />
    </svg>
  );
};
