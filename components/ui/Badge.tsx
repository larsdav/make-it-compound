type BadgeVariant =
  | "gold"
  | "green"
  | "default"
  // Status-pill palette (coach roster / invite tables). Colors preserved
  // exactly from the previously hand-rolled badges in ClientsTable.tsx and
  // the invite page.
  | "emerald"
  | "rose"
  | "amber"
  | "neutral"
  // Soft-tinted bordered pills (attention / muted-info states).
  | "rose-outline"
  | "neutral-outline"
  | "green-outline";

const variantClasses: Record<BadgeVariant, string> = {
  gold: "bg-amber-100 text-amber-800",
  green: "bg-brand-green-light text-brand-green",
  default: "bg-gray-100 text-gray-600",
  emerald: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300",
  rose: "bg-rose-100 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300",
  amber: "bg-amber-100 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300",
  neutral: "bg-stone-100 text-gray-600 dark:bg-ink-750 dark:text-ink-50/80",
  "rose-outline":
    "bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 border border-rose-200/70 dark:border-rose-900/40",
  "neutral-outline":
    "bg-stone-100 text-stone-600 dark:bg-ink-750 dark:text-ink-50/65 border border-stone-200/70 dark:border-white/8",
  "green-outline":
    "bg-off-white dark:bg-ink-750 text-brand-green dark:text-emerald-400 border border-stone-200/70 dark:border-white/8",
};

type BadgeSize = "md" | "sm" | "xs";

// "md" is the legacy default — identical classes to the original single-size
// Badge, so existing consumers render unchanged. "sm"/"xs" are the compact
// table-pill sizes (flex so an inline icon sits beside the label).
const sizeClasses: Record<BadgeSize, string> = {
  md: "inline-block px-3 py-1 text-xs",
  sm: "inline-flex items-center gap-1 px-2 py-0.5 text-xs",
  xs: "inline-flex items-center gap-1 px-2 py-0.5 text-[11px]",
};

interface BadgeProps {
  children: React.ReactNode;
  variant?: BadgeVariant;
  size?: BadgeSize;
  className?: string;
  /** Native tooltip — used by roster badges that carry a longer explanation. */
  title?: string;
}

export default function Badge({
  children,
  variant = "default",
  size = "md",
  className = "",
  title,
}: BadgeProps) {
  return (
    <span
      title={title}
      className={`${sizeClasses[size]} font-semibold rounded-full ${variantClasses[variant]} ${className}`}
    >
      {children}
    </span>
  );
}
