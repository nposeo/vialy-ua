import type { SVGProps } from 'react';

/** Мінімалістична векторна іконка підвісного мосту (дві опори й дуга тросів). */
export default function BridgeIcon({
  className = 'h-4 w-4',
  ...props
}: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
      {...props}
    >
      <path d="M2 17h20" />
      <path d="M6.5 17V7" />
      <path d="M17.5 17V7" />
      <path d="M2 13 6.5 7c3 4 8 4 11 0L22 13" />
      <path d="M9.8 11.2V17" />
      <path d="M14.2 11.2V17" />
    </svg>
  );
}
