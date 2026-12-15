import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function Base({ size = 16, children, ...props }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {children}
    </svg>
  );
}

export const SearchIcon = (p: IconProps) => (
  <Base {...p}>
    <circle cx="7" cy="7" r="4.25" />
    <path d="M10.3 10.3 14 14" />
  </Base>
);
export const StopIcon = (p: IconProps) => (
  <Base {...p}>
    <rect x="3.5" y="3.5" width="9" height="9" rx="1" fill="currentColor" stroke="none" />
  </Base>
);
export const CheckIcon = (p: IconProps) => (
  <Base {...p}>
    <path d="m3 8.5 3.2 3.2L13 4.8" />
  </Base>
);
export const CloseIcon = (p: IconProps) => (
  <Base {...p}>
    <path d="m4 4 8 8M12 4l-8 8" />
  </Base>
);
export const AlertIcon = (p: IconProps) => (
  <Base {...p}>
    <path d="M8 2.2 14.2 13H1.8L8 2.2Z" />
    <path d="M8 6.5v3M8 11.4v.1" />
  </Base>
);
export const InfoIcon = (p: IconProps) => (
  <Base {...p}>
    <circle cx="8" cy="8" r="6" />
    <path d="M8 7.2v3.6M8 5v.1" />
  </Base>
);
export const ChevronIcon = (p: IconProps) => (
  <Base {...p}>
    <path d="m4.5 6.2 3.5 3.6 3.5-3.6" />
  </Base>
);
export const RetryIcon = (p: IconProps) => (
  <Base {...p}>
    <path d="M13 8a5 5 0 1 1-1.6-3.7" />
    <path d="M13 2.5v3h-3" />
  </Base>
);
export const ExternalIcon = (p: IconProps) => (
  <Base {...p}>
    <path d="M9 3h4v4M13 3 7.5 8.5M11 9.5V13H3V5h3.5" />
  </Base>
);
export const PinIcon = (p: IconProps) => (
  <Base {...p}>
    <path d="M8 14s4.5-4.1 4.5-7.5a4.5 4.5 0 0 0-9 0C3.5 9.900 8 14 8 14Z" />
    <circle cx="8" cy="6.5" r="1.5" />
  </Base>
);
export const RoadIcon = (p: IconProps) => (
  <Base {...p}>
    <path d="M5.5 2 3 14M10.5 2 13 14M8 3v2M8 7v2M8 11v2" />
  </Base>
);
export const RailIcon = (p: IconProps) => (
  <Base {...p}>
    <path d="M5 2v12M11 2v12M5 5h6M5 8.500h6M5 12h6" />
  </Base>
);
export const ShieldIcon = (p: IconProps) => (
  <Base {...p}>
    <path d="M8 2 3 4v4c0 3 2.200 5 5 6 2.800-1 5-3 5-6V4L8 2Z" />
  </Base>
);
export const ImageIcon = (p: IconProps) => (
  <Base {...p}>
    <rect x="2" y="3" width="12" height="10" rx="1" />
    <circle cx="5.500" cy="6.500" r="1" />
    <path d="m2.500 12 3.500-3.500 2.500 2.500 2-2 3 3" />
  </Base>
);
export const CloseDotIcon = CloseIcon;

export function Spinner({ size = 14, className = "" }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" className={`spin ${className}`}>
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2" />
      <path d="M14 8a6 6 0 0 0-6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

/** The Condo Scout mark: a building footprint inside a survey crosshair. */
export function Mark({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" fill="none" aria-hidden="true">
      <rect x="1" y="1" width="26" height="26" rx="3" fill="#0f5c55" />
      <path d="M14 4v4M14 20v4M4 14h4M20 14h4" stroke="#f5f0e4" strokeWidth="1.5" strokeLinecap="round" />
      <path d="M9.500 19V11.500L14 9l4.500 2.500V19Z" stroke="#f5f0e4" strokeWidth="1.5" strokeLinejoin="round" />
      <path d="M12.500 19v-3.500h3V19" stroke="#f5f0e4" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}
