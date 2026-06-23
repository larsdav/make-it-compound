import type { ReactNode } from "react";

interface EmptyStateProps {
  /** Optional icon/illustration above the title (an svg, emoji span, etc.). */
  icon?: ReactNode;
  title: string;
  /** Supporting line(s) under the title. */
  description?: ReactNode;
  /** Optional call-to-action (e.g. a `<Button>`). */
  action?: ReactNode;
  className?: string;
}

/**
 * Empty state — the standard "nothing here yet" placeholder (centered icon +
 * title + description + optional action). Use when a list/section has loaded
 * but has no data (distinct from the loading skeleton). Mirrors the mobile
 * `EmptyState`.
 *
 * @category Feedback
 */
export default function EmptyState({ icon, title, description, action, className = "" }: EmptyStateProps) {
  return (
    <div className={`flex flex-col items-center justify-center text-center px-6 py-12 ${className}`}>
      {icon && (
        <div className="mb-4 text-sage dark:text-ink-300 [&>svg]:h-10 [&>svg]:w-10" aria-hidden="true">
          {icon}
        </div>
      )}
      <p className="text-base font-semibold text-brand-black dark:text-ink-50">{title}</p>
      {description && (
        <p className="mt-1.5 max-w-sm text-sm text-sage leading-relaxed">{description}</p>
      )}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}
