"use client";

import Link from "next/link";
import type { ComponentPropsWithoutRef } from "react";
import { trackCtaClick } from "@/lib/analytics";

type Variant = "primary" | "secondary" | "ghost" | "light";
type Size = "sm" | "md" | "lg";

const variantClasses: Record<Variant, string> = {
  primary:
    "bg-brand-gold text-brand-black font-semibold hover:bg-amber-400 transition-colors",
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
  children: React.ReactNode;
  onClick?: () => void;
} & Omit<ComponentPropsWithoutRef<"button">, "children" | "onClick">;

export default function Button({
  variant = "primary",
  size = "md",
  href,
  className = "",
  children,
  onClick,
  ...props
}: ButtonProps) {
  const classes = `inline-flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-gold focus-visible:ring-offset-2 focus-visible:ring-offset-white ${variantClasses[variant]} ${sizeClasses[size]} ${className}`;

  if (href) {
    return (
      <Link
        href={href}
        className={classes}
        onClick={() => {
          trackCtaClick(href);
          onClick?.();
        }}
      >
        {children}
      </Link>
    );
  }

  return (
    <button className={classes} onClick={onClick} {...props}>
      {children}
    </button>
  );
}
