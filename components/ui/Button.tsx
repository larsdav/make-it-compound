"use client";

import Link from "next/link";
import type { ComponentPropsWithoutRef, ReactNode } from "react";

type Variant = "primary" | "solid" | "secondary" | "ghost" | "light";
type Size = "sm" | "md" | "lg";

const variantClasses: Record<Variant, string> = {
  // Gold = the brand "payoff" accent (logo/BRAND.md). Hover darkens the brand
  // hue (brightness) rather than introducing an off-palette amber.
  primary:
    "bg-brand-gold text-brand-black font-semibold hover:brightness-95 transition",
  // Solid evergreen — the brand PRIMARY color (BRAND.md); the app/auth/portal
  // action button (gold `primary` is the marketing payoff CTA). pineDeep keeps
  // white labels AA in dark. Hover darkens the brand hue (no off-palette green).
  solid:
    "bg-brand-green dark:bg-pine-deep text-white font-semibold hover:brightness-90 transition",
  secondary:
    "border-2 border-brand-green text-brand-green font-semibold hover:bg-brand-green hover:text-white transition-colors",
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
