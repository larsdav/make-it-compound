import { LEARN_MORE_MAP, type LearnMoreConcept } from "@/lib/content/learn-more-map";

interface LearnMoreLinkProps {
  /** Concept key into LEARN_MORE_MAP — e.g. "sinking-funds", "debt-avalanche". */
  concept: LearnMoreConcept;
  className?: string;
}

/**
 * Subtle inline link from an in-app concept (sinking funds, debt avalanche,
 * envelope budgeting, …) out to the matching marketing blog explainer.
 * Opens in a new tab so the user never loses their place in the app.
 *
 * Defensive: an unknown/typo'd concept key renders nothing rather than a
 * broken link — safe to use even if `LEARN_MORE_MAP` narrows later.
 *
 * @category Actions
 */
export default function LearnMoreLink({ concept, className = "" }: LearnMoreLinkProps) {
  const entry = LEARN_MORE_MAP[concept];
  if (!entry) return null;

  return (
    <a
      href={`/blog/${entry.slug}`}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Learn more: ${entry.title} (opens in a new tab)`}
      className={`inline-flex items-center gap-1 text-xs font-semibold text-brand-green hover:text-brand-gold dark:text-mint dark:hover:text-gold-light transition-colors ${className}`}
    >
      Learn more
      <svg aria-hidden="true" className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
      </svg>
    </a>
  );
}
