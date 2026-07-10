import type { HTMLAttributes, ReactNode } from "react";

interface CardProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  className?: string;
  /** Add the standard hairline border (in dark mode the shadow is dropped, as
   *  bordered cards do across the app). The most common card style. */
  bordered?: boolean;
  /** Surface elevation (default on). Set false for flat, border-only cards. */
  shadow?: boolean;
  /** Default `bg-white dark:bg-ink-800` fill (default on). Set false when the
   *  caller supplies its own background (e.g. a gradient or a tinted tone
   *  surface) via `className` — border/shadow/radius still apply. */
  surface?: boolean;
}

/**
 * Shared surface card — the canonical content container. `rounded-2xl` is the
 * app's card radius; `bordered` adds the standard hairline border
 * (`stone-200/70` / `white/8`). Pass padding via `className` (`p-6`). Carries
 * dark-mode classes so it's safe in the portal (`.dark`); inert on the
 * light-only marketing pages. Any extra `div` attributes (e.g. `role`,
 * `aria-label`, `aria-labelledby`) pass through to the root element.
 *
 * @category Display
 */
export default function Card({
  children,
  className = "",
  bordered = false,
  shadow = true,
  surface = true,
  ...rest
}: CardProps) {
  const surfaceCls = [
    surface ? "bg-white dark:bg-ink-800" : "",
    "rounded-2xl",
    shadow ? "shadow-sm" : "",
    bordered ? "border border-stone-200/70 dark:border-white/8 dark:shadow-none" : "",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div className={`${surfaceCls} ${className}`} {...rest}>
      {children}
    </div>
  );
}
