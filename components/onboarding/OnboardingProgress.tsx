/**
 * Shared onboarding progress strip — the single progress story across the
 * whole new-user flow: account wizard (Welcome → About you → Accounts) →
 * budget-method picker → the chosen method's setup flow. Rendered by the
 * wizard, /app/onboarding/method, and each method flow page (the latter two
 * only for a FIRST setup — method changes / restores reuse the same routes
 * and must not look like new-user onboarding).
 *
 * Pure presentational and server-component-safe. The method flows keep their
 * own internal sub-step indicators inside the card; this strip sits above the
 * card and tracks the overall journey.
 */

export const ONBOARDING_PHASES = {
  welcome:  0,
  profile:  1,
  accounts: 2,
  method:   3,
  setup:    4,
} as const;

const PHASE_LABELS = ["Welcome", "About you", "Accounts", "Budget method", "Budget setup"] as const;

export default function OnboardingProgress({ phase, className = "mb-8" }: { phase: number; className?: string }) {
  const current = Math.min(Math.max(phase, 0), PHASE_LABELS.length - 1);
  const pct = Math.round(((current + 1) / PHASE_LABELS.length) * 100);
  return (
    <div
      className={className}
      role="progressbar"
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={`Onboarding step ${current + 1} of ${PHASE_LABELS.length}: ${PHASE_LABELS[current]}`}
    >
      <div className="flex justify-between text-xs text-gray-500 dark:text-ink-50/65 mb-2">
        <span>Step {current + 1} of {PHASE_LABELS.length}</span>
        <span>{PHASE_LABELS[current]}</span>
      </div>
      <div className="flex gap-1.5">
        {PHASE_LABELS.map((label, i) => (
          <div
            key={label}
            className={`h-1.5 flex-1 rounded-full transition-colors duration-500 ${
              i <= current ? "bg-brand-green dark:bg-emerald-400" : "bg-stone-200 dark:bg-ink-700"
            }`}
            aria-hidden
          />
        ))}
      </div>
    </div>
  );
}
