import type { ReactNode } from "react";

type SummaryPadding = "default" | "compact" | "dense";

interface CollapsibleSectionProps {
  title: ReactNode;
  /** Uncontrolled initial open/closed state (native `<details>` — no JS needed). */
  defaultOpen?: boolean;
  /** Optional node rendered next to the title in the summary row (e.g. a count pill). */
  badge?: ReactNode;
  /** Optional right-aligned content rendered before the chevron (e.g. a
   *  short description line) — for denser summary rows that need more than
   *  a title + badge. */
  trailing?: ReactNode;
  /** Panel background. `"surface"` (default) = `bg-white dark:bg-ink-800`.
   *  `"cream"` = `bg-brand-cream/50 dark:bg-ink-800/50` — the tone used by
   *  informational/callout-style disclosures. */
  tone?: "surface" | "cream";
  /** Drop the shadow (default on — `shadow-sm dark:shadow-none`). Some
   *  callout-style panels render flush, with no shadow at all. */
  shadow?: boolean;
  /** Summary row padding. `"default"` (`px-5 py-4`) is the app's standard
   *  disclosure row. `"compact"` (`px-6 py-3.5`) / `"dense"` (`px-6 py-4`)
   *  match denser call sites (e.g. a subsection inside another card, or
   *  admin's tighter layout) — a dedicated prop instead of asking a caller
   *  to override the base padding classes via `summaryClassName`, since two
   *  conflicting `px-*`/`py-*` utility classes in the same class list don't
   *  reliably resolve by source order. */
  summaryPadding?: SummaryPadding;
  /** Extra classes appended to the outer `<details>` element (e.g.
   *  `overflow-hidden`, a top-margin override). Additive only — don't pass
   *  another background/padding/shadow utility here (use `tone`/`shadow`). */
  className?: string;
  /** Extra classes appended to the `<summary>` row (e.g. a hover state).
   *  Additive only — use `summaryPadding` for padding. */
  summaryClassName?: string;
  /** Replaces the default content-wrapper classes entirely when provided.
   *  Padding/spacing/divider treatment differs enough across sites that
   *  appending utility classes on top of the default isn't reliable —
   *  pass the full class string for the body `<div>` instead. */
  bodyClassName?: string;
  children: ReactNode;
}

const TONE_BG: Record<NonNullable<CollapsibleSectionProps["tone"]>, string> = {
  surface: "bg-white dark:bg-ink-800",
  cream: "bg-brand-cream/50 dark:bg-ink-800/50",
};

const SUMMARY_PADDING: Record<SummaryPadding, string> = {
  default: "px-5 py-4",
  compact: "px-6 py-3.5",
  dense: "px-6 py-4",
};

/**
 * Shared collapsible panel — the ONE canonical `<details>`/`<summary>`
 * disclosure treatment in the app (no client JS required), styled to match
 * the shared `Card` surface (`rounded-2xl`, hairline border, optional
 * `shadow-sm`). The chevron rotates via the `group-open:` variant on the
 * `<details>` element — don't hand-roll another chevron/triangle idiom
 * next to this one; use `trailing`/`tone`/`shadow`/`summaryPadding`/
 * `className`/`summaryClassName`/`bodyClassName` to adapt it instead.
 *
 * @category Display
 */
export default function CollapsibleSection({
  title,
  defaultOpen = false,
  badge,
  trailing,
  tone = "surface",
  shadow = true,
  summaryPadding = "default",
  className = "",
  summaryClassName = "",
  bodyClassName,
  children,
}: CollapsibleSectionProps) {
  return (
    <details
      open={defaultOpen}
      className={`group ${TONE_BG[tone]} rounded-2xl border border-stone-200/70 dark:border-white/8 ${shadow ? "shadow-sm dark:shadow-none" : ""} ${className}`}
    >
      <summary
        className={`flex items-center justify-between gap-3 min-h-[44px] cursor-pointer list-none [&::-webkit-details-marker]:hidden select-none ${SUMMARY_PADDING[summaryPadding]} ${summaryClassName}`}
      >
        <span className="flex items-center gap-2 text-sm font-bold text-brand-black dark:text-ink-50 min-w-0">
          {title}
          {badge}
        </span>
        <span className="flex items-center gap-3 shrink-0">
          {trailing}
          <svg
            className="w-4 h-4 shrink-0 text-gray-400 dark:text-ink-50/65 transition-transform duration-150 group-open:rotate-180"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
          </svg>
        </span>
      </summary>
      <div className={bodyClassName ?? "px-5 pb-5 pt-1 space-y-4 border-t border-stone-200/70 dark:border-white/8"}>
        {children}
      </div>
    </details>
  );
}
