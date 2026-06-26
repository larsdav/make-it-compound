import type { ReactNode } from "react";
import Link from "next/link";

/**
 * Standard portal page header: a brand-gold section eyebrow, an h1 title, an
 * optional description, and an optional right-aligned action slot.
 *
 * Every /app/* page used to hand-roll this exact eyebrow + h1 markup, which
 * drifted (the dashboard had none, the coach view used a larger scale, one
 * page used a rose eyebrow). Centralizing it keeps the scale and the
 * eyebrow colour consistent and gives the dashboard a real header too.
 *
 * The default `mb-6` matches the gap a `space-y-6` shell puts between cards,
 * so the header sits in the same rhythm whether or not the shell is spaced.
 */
export default function PageHeader({
  eyebrow,
  title,
  description,
  action,
  backHref,
  backLabel,
  className = "",
}: {
  eyebrow?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  backHref?: string;
  backLabel?: string;
  className?: string;
}) {
  return (
    <div className={`mb-6 ${className}`}>
      {backHref && (
        <Link
          href={backHref}
          className="inline-flex items-center gap-1 text-sm text-gray-500 dark:text-ink-50/60 hover:text-brand-black dark:hover:text-ink-50 mb-3 transition-colors"
        >
          <span aria-hidden="true">←</span>
          {backLabel ?? "Back"}
        </Link>
      )}
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          {eyebrow && (
            <p className="text-xs font-bold text-amber-700 dark:text-brand-gold-light uppercase tracking-widest mb-1">
              {eyebrow}
            </p>
          )}
          <h1 className="text-2xl font-bold text-brand-black dark:text-ink-50">{title}</h1>
          {description && (
            <p className="text-sm text-gray-500 dark:text-ink-50/65 mt-1 max-w-lg">{description}</p>
          )}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
    </div>
  );
}
