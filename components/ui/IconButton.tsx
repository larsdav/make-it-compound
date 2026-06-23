"use client";

import type { ComponentPropsWithoutRef, ReactNode } from "react";

type Variant = "ghost" | "neutral" | "destructive";
type Size = "sm" | "md";

const variantClasses: Record<Variant, string> = {
  ghost: "text-sage hover:text-brand-black dark:hover:text-ink-50 hover:bg-stone-100 dark:hover:bg-ink-750",
  neutral: "border border-stone-200 dark:border-white/10 text-brand-black dark:text-ink-50 hover:bg-stone-50 dark:hover:bg-ink-750",
  destructive: "text-danger hover:bg-danger/10",
};

const sizeClasses: Record<Size, string> = {
  sm: "h-8 w-8",
  md: "h-10 w-10",
};

interface IconButtonProps extends Omit<ComponentPropsWithoutRef<"button">, "children"> {
  /** Accessible name — REQUIRED for an icon-only control. */
  label: string;
  /** The icon (an svg or icon element). */
  children: ReactNode;
  variant?: Variant;
  size?: Size;
}

/**
 * Icon-only button (dismiss, close, overflow menu, inline action). Always
 * carries an `aria-label`; square hit target with a brand-token hover wash.
 * Use a labeled `<Button>` for anything with text.
 */
export default function IconButton({
  label,
  children,
  variant = "ghost",
  size = "md",
  className = "",
  ...props
}: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      className={`inline-flex items-center justify-center rounded-full shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold/50 disabled:opacity-50 disabled:cursor-not-allowed ${variantClasses[variant]} ${sizeClasses[size]} ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}
