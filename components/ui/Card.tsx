import type { ReactNode } from "react";

interface CardProps {
  children: ReactNode;
  className?: string;
  /** Add the standard hairline border (in dark mode the shadow is dropped, as
   *  bordered cards do across the app). The most common card style. */
  bordered?: boolean;
  /** Surface elevation (default on). Set false for flat, border-only cards. */
  shadow?: boolean;
}

/**
 * Shared surface card — the canonical content container. `rounded-2xl` is the
 * app's card radius; `bordered` adds the standard hairline border
 * (`stone-200/70` / `white/8`). Pass padding via `className` (`p-6`). Carries
 * dark-mode classes so it's safe in the portal (`.dark`); inert on the
 * light-only marketing pages.
 *
 * @category Display
 */
export default function Card({ children, className = "", bordered = false, shadow = true }: CardProps) {
  const surface = [
    "bg-white dark:bg-ink-800 rounded-2xl",
    shadow ? "shadow-sm" : "",
    bordered ? "border border-stone-200/70 dark:border-white/8 dark:shadow-none" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return <div className={`${surface} ${className}`}>{children}</div>;
}
