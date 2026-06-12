/**
 * Method changes are coach-controlled (Gap 7): the client's coach has
 * allow_client_choice OFF, so self-serve method changes 403 with the stable
 * code `coach_controls_method`. This is EXPECTED behavior (audited as
 * `method_change.blocked_by_coach`, never Sentry) — the message points the
 * client at their coach instead of a dead button.
 */
export default function CoachManagedMethod({
  coachName,
  reason = "settings",
}: {
  coachName: string | null;
  /** `settings` — inline paragraph in the budget-method card;
   *  `blocked` — shown after a direct change attempt was rejected. */
  reason?: "settings" | "blocked";
}) {
  const who = coachName ?? "your coach";
  if (reason === "blocked") {
    return (
      <div role="alert" className="rounded-xl bg-off-white dark:bg-ink-750 border border-stone-200/70 dark:border-white/8 px-4 py-3">
        <p className="text-sm font-semibold text-brand-black dark:text-ink-50">Your coach manages your budget method</p>
        <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed mt-0.5">
          To change your budget method, reach out to {who} directly.
        </p>
      </div>
    );
  }
  return (
    <p className="text-sm text-gray-500 dark:text-ink-50/65 leading-relaxed">
      {coachName ? `${coachName} manages` : "Your coach manages"} your budget method.
      If you&apos;d like to try a different approach, bring it up in your next session.
    </p>
  );
}
