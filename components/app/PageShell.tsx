import type { ReactNode } from "react";

/**
 * Standard content container for every /app/* portal page.
 *
 * Replaces the hand-typed `max-w-… mx-auto px-… py-…` root div that had
 * drifted across screens (widths ranged from max-w-3xl to max-w-5xl, padding
 * and vertical rhythm all varied). Widths:
 *   • "standard" (max-w-4xl) — reading / list / settings-style pages
 *   • "wide"     (max-w-5xl) — data-dense dashboards
 *   • "full"     (max-w-6xl) — coach tables / multi-column cockpits
 *
 * Horizontal padding (px-4 sm:px-6 lg:px-8) and top/bottom padding (py-8) are
 * fixed here so navigating between pages no longer snaps the column width or
 * shifts the vertical start. Pass `className` for per-page extras such as
 * `space-y-6` on a stacked-card page.
 */
export default function PageShell({
  width = "standard",
  className = "",
  children,
}: {
  width?: "standard" | "wide" | "full";
  className?: string;
  children: ReactNode;
}) {
  const maxW = width === "full" ? "max-w-6xl" : width === "wide" ? "max-w-5xl" : "max-w-4xl";
  return (
    <div className={`${maxW} mx-auto px-4 sm:px-6 lg:px-8 py-8 ${className}`}>
      {children}
    </div>
  );
}
