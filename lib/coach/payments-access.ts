/**
 * Coach-payments access gate (v1). Two independent conditions, one choke point:
 *
 *   1. Master kill-switch — `COACH_PAYMENTS_ENABLED`. Off by default in code
 *      terms is "on"; only an EXPLICIT falsey value disables it (mirrors the
 *      other feature flags' "ship dark, flip in prod" pattern). When off, the
 *      whole feature 402s / the page redirects and the recurring generator
 *      no-ops — nothing bills.
 *
 *   2. Plan-tier gate — coach payments is a **Pro-plan** feature (v1 decision:
 *      fold into the existing Pro tier rather than mint a new SKU). A coach must
 *      have an ACTIVE (or live-trial) subscription on the `pro` plan. Lower
 *      tiers (starter/growth) and lapsed subs are gated out.
 *
 * Every write/create seam funnels through `coachCanUsePayments()`:
 *   - the /coach/payments page (redirect to billing when gated)
 *   - the REST routes + Server Actions (402 `payments_not_on_plan`)
 *   - the recurring invoice generator (skip a series whose coach isn't eligible
 *     — a downgrade quietly stops retainers, no orphaned billing)
 *
 * Read-only/terminal actions (list, mark-paid, void) deliberately do NOT gate on
 * this: a coach who DROPS from Pro must still be able to close out invoices they
 * already issued. The gate is on CREATING/SENDING new bills, not on cleanup.
 */

import { getCoachSubscriptionState } from "@/lib/coach/billing";

/** The plan tier that unlocks client invoicing (v1). */
const PAYMENTS_PLAN = "pro" as const;

/**
 * Master kill-switch. Returns false only when `COACH_PAYMENTS_ENABLED` is set to
 * an explicit disabling value ("false"/"0"/"no"/"off") — unset/anything else is
 * enabled, so the feature ships on by default and the flag is the emergency
 * off-switch (flip it in prod without a code deploy).
 */
export function coachPaymentsFeatureEnabled(
  env?: { COACH_PAYMENTS_ENABLED?: string },
): boolean {
  const raw = (env?.COACH_PAYMENTS_ENABLED ?? process.env.COACH_PAYMENTS_ENABLED ?? "").trim().toLowerCase();
  if (raw === "false" || raw === "0" || raw === "no" || raw === "off") return false;
  return true;
}

/**
 * Whether this coach may CREATE/SEND invoices right now: feature on AND on the
 * Pro plan with a live subscription. One DB read (the coach subscription state).
 */
export async function coachCanUsePayments(
  coachId: string,
  env?: { COACH_PAYMENTS_ENABLED?: string },
): Promise<boolean> {
  if (!coachPaymentsFeatureEnabled(env)) return false;
  const state = await getCoachSubscriptionState(coachId);
  return state.hasActive && state.plan === PAYMENTS_PLAN;
}
