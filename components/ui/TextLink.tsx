import Link from "next/link";
import type { ReactNode } from "react";

interface TextLinkProps {
  href: string;
  children: ReactNode;
  /** Open in a new tab (adds `rel="noopener noreferrer"`). */
  external?: boolean;
  /** Underline the link text (for links inside running copy). Default: no
   *  underline (inline action links like "Learn more →"). */
  underline?: boolean;
  className?: string;
  onClick?: () => void;
  "aria-label"?: string;
}

/**
 * Branded inline link — evergreen → gold on hover (mint → gold-light in dark),
 * the app's standard link treatment. Renders a Next `<Link>` for internal
 * routes; pass `external` for an `<a target="_blank">`. Use `underline` for
 * links inside body copy.
 *
 * @category Actions
 */
export default function TextLink({
  href,
  children,
  external = false,
  underline = false,
  className = "",
  onClick,
  "aria-label": ariaLabel,
}: TextLinkProps) {
  const classes = `font-medium text-brand-green hover:text-brand-gold dark:text-mint dark:hover:text-gold-light transition-colors ${
    underline ? "underline underline-offset-2" : ""
  } ${className}`;

  if (external) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className={classes} onClick={onClick} aria-label={ariaLabel}>
        {children}
      </a>
    );
  }
  return (
    <Link href={href} className={classes} onClick={onClick} aria-label={ariaLabel}>
      {children}
    </Link>
  );
}
