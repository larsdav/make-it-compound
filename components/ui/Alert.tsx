import type { ReactNode } from "react";

type Variant = "info" | "success" | "warning" | "danger";

interface VariantStyle {
  container: string;
  accent: string; // icon + title color
  icon: ReactNode;
}

const ICONS = {
  info: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />,
  success: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />,
  warning: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M5.07 19h13.86c1.54 0 2.5-1.67 1.73-3L13.73 4a2 2 0 00-3.46 0L3.34 16c-.77 1.33.19 3 1.73 3z" />,
  danger: <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />,
} as const;

const VARIANTS: Record<Variant, VariantStyle> = {
  info: {
    container: "bg-stone-100 dark:bg-ink-750 border-stone-200 dark:border-white/10",
    accent: "text-sage dark:text-ink-50",
    icon: ICONS.info,
  },
  success: {
    container: "bg-success-soft dark:bg-success/10 border-success/20",
    accent: "text-success dark:text-mint",
    icon: ICONS.success,
  },
  warning: {
    container: "bg-warning-soft dark:bg-warning/10 border-warning/25",
    accent: "text-warning dark:text-gold-light",
    icon: ICONS.warning,
  },
  danger: {
    container: "bg-danger-soft dark:bg-danger/15 border-danger/25",
    accent: "text-danger dark:text-danger-on-ink",
    icon: ICONS.danger,
  },
};

interface AlertProps {
  variant?: Variant;
  /** Bold first line. */
  title?: ReactNode;
  /** Body copy. */
  children?: ReactNode;
  /** Show the dismiss button; called when clicked. */
  onDismiss?: () => void;
  /** Override the default per-variant icon (or `null` to hide it). */
  icon?: ReactNode | null;
  className?: string;
  /** `role` — defaults to "status"; pass "alert" for errors that must interrupt. */
  role?: "status" | "alert";
}

/**
 * Inline callout / alert — the single, brand-correct way to surface info,
 * success, warning, and error messages. Replaces ad-hoc tinted boxes: status
 * color resolves through the `danger`/`warning`/`success` tokens (+ `-soft`
 * surfaces) so it means one thing everywhere. Body text stays high-contrast;
 * the variant color carries the icon, title, and border.
 *
 * @category Feedback
 */
export default function Alert({
  variant = "info",
  title,
  children,
  onDismiss,
  icon,
  className = "",
  role = variant === "danger" ? "alert" : "status",
}: AlertProps) {
  const v = VARIANTS[variant];
  const showIcon = icon !== null;

  return (
    <div
      role={role}
      className={`flex items-start gap-3 rounded-xl border px-4 py-3 ${v.container} ${className}`}
    >
      {showIcon && (
        <span className={`shrink-0 mt-0.5 ${v.accent}`} aria-hidden="true">
          {icon ?? (
            <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              {v.icon}
            </svg>
          )}
        </span>
      )}
      <div className="min-w-0 flex-1">
        {title && <p className={`text-sm font-semibold ${v.accent}`}>{title}</p>}
        {children && (
          <div className={`text-sm leading-relaxed text-brand-black dark:text-ink-50 ${title ? "mt-0.5" : ""}`}>
            {children}
          </div>
        )}
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          className={`shrink-0 -mr-1 -mt-0.5 rounded-full p-1 transition-colors hover:bg-black/5 dark:hover:bg-white/10 ${v.accent}`}
        >
          <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      )}
    </div>
  );
}
