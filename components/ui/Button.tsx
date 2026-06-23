"use client";

import Link from "next/link";
import type { ComponentPropsWithoutRef, ReactNode } from "react";

type Variant = "primary" | "accent" | "secondary" | "neutral" | "destructive" | "ghost" | "light";
type Size = "sm" | "md" | "lg";

const variantClasses: Record<Variant, string> = {
  // PRIMARY = Evergreen, the brand's primary color (logo/BRAND.md). The default
  // app/auth/portal action button. pineDeep keeps white labels AA in dark.
  // Hover darkens the brand hue (brightness) — no off-palette green.
  primary:
    "bg-brand-green dark:bg-pine-deep text-white font-semibold hover:brightness-90 transition",
  // ACCENT = Gold, the brand "payoff" accent (BRAND.md) — the marketing CTA.
  // Hover darkens the brand hue rather than introducing an off-palette amber.
  accent:
    "bg-brand-gold text-brand-black font-semibold hover:brightness-95 transition",
  secondary:
    "border-2 border-brand-green text-brand-green font-semibold hover:bg-brand-green hover:text-white transition-colors",
  // NEUTRAL = low-emphasis utility action (copy, download, cancel, sign out).
  // Subtle border + neutral text on a hover wash — no brand fill.
  neutral:
    "border border-stone-200 dark:border-white/10 text-brand-black dark:text-ink-50 font-semibold hover:bg-stone-50 dark:hover:bg-ink-750 transition-colors",
  // DESTRUCTIVE = irreversible/danger action (delete, cancel subscription).
  // Solid danger fill (independent red scale — never a brand green for errors).
  destructive:
    "bg-danger text-white font-semibold hover:brightness-90 transition",
  ghost:
    "text-brand-green font-semibold hover:text-brand-gold transition-colors",
  light:
    "border-2 border-white text-white font-semibold hover:bg-white hover:text-brand-green transition-colors",
};

const sizeClasses: Record<Size, string> = {
  sm: "px-4 py-2.5 text-sm rounded-xl",
  md: "px-6 py-3 text-sm rounded-2xl",
  lg: "px-8 py-4 text-base rounded-2xl",
};

type ButtonProps = {
  variant?: Variant;
  size?: Size;
  href?: string;
  className?: string;
  children: ReactNode;
  onClick?: () => void;
  /** Show a spinner before the label and disable the button. */
  loading?: boolean;
  /** Stretch to the full width of the container. */
  fullWidth?: boolean;
  /** Icon rendered before the label. */
  leadingIcon?: ReactNode;
} & Omit<ComponentPropsWithoutRef<"button">, "children" | "onClick">;

function Spinner() {
  return (
    <svg className="animate-spin w-4 h-4" fill="none" viewBox="0 0 24 24" aria-hidden="true">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
    </svg>
  );
}

export default function Button({
  variant = "primary",
  size = "md",
  href,
  className = "",
  children,
  onClick,
  loading = false,
  fullWidth = false,
  leadingIcon,
  disabled,
  ...props
}: ButtonProps) {
  const classes = `inline-flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold focus-visible:ring-offset-2 focus-visible:ring-offset-white ${
    fullWidth ? "w-full" : ""
  } ${variantClasses[variant]} ${sizeClasses[size]} ${className}`;

  const inner = (
    <>
      {loading ? <Spinner /> : leadingIcon}
      {children}
    </>
  );

  // A link can't be disabled/loading the way a button can — render the anchor
  // only when it's interactive.
  if (href && !loading && !disabled) {
    return (
      <Link href={href} className={classes} onClick={onClick}>
        {inner}
      </Link>
    );
  }

  return (
    <button
      className={classes}
      onClick={onClick}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {inner}
    </button>
  );
}
