import Link from "next/link";
import type { ReactNode } from "react";
import Heading from "@/components/ui/Heading";

interface SettingsSubpageHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  /** Defaults to the settings index — override for a nested subpage. */
  backHref?: string;
  backLabel?: string;
  /** Set to `null` to omit the eyebrow entirely. */
  eyebrow?: ReactNode | null;
  className?: string;
}

/**
 * Standard `/app/settings/*` subpage header: a back-link to the settings
 * index, a gold uppercase eyebrow, and the page title (+ optional
 * description). Every settings subpage (account, categories, budget-method,
 * …) hand-rolled this exact markup — centralizing it keeps the back-link
 * copy and eyebrow color from drifting per page. Mirrors `PageHeader`'s
 * eyebrow/title styling for the settings-subpage layout specifically (a
 * back-link first, then eyebrow + `<Heading>`, no action slot).
 *
 * @category Display
 */
export default function SettingsSubpageHeader({
  title,
  description,
  backHref = "/app/settings",
  backLabel = "All settings",
  eyebrow = "Settings",
  className = "",
}: SettingsSubpageHeaderProps) {
  return (
    <div className={className}>
      <Link
        href={backHref}
        className="inline-flex items-center gap-1 text-sm text-gray-500 dark:text-ink-50/60 hover:text-brand-black dark:hover:text-ink-50 mb-3 transition-colors"
      >
        <span aria-hidden="true">←</span>
        {backLabel}
      </Link>
      {eyebrow !== null && (
        <p className="text-xs font-bold text-amber-700 dark:text-brand-gold-light uppercase tracking-widest mb-1">
          {eyebrow}
        </p>
      )}
      <Heading level={2}>{title}</Heading>
      {description && (
        <p className="text-sm text-gray-500 dark:text-ink-50/65 mt-1 max-w-lg">{description}</p>
      )}
    </div>
  );
}
