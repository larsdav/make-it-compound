import { getCoachSubscriptionState } from "@/lib/coach/billing";

/**
 * Role gate for the consumer budget-method setup routes
 * (/app/onboarding/method + the four method flows).
 *
 * Coaches and the admin ARE allowed to run personal budget setup — the
 * middleware's onboarding gate lets a coach/admin with an active coach
 * subscription use /app without the customer wizard ("they can set up
 * their personal budgeting later"), and the admin browses everything.
 * Only a coach with NO active subscription is sent to /coach/onboarding
 * (plan selection) first, mirroring that middleware gate. The previous
 * blanket coach|admin redirect dead-ended the admin's own budget setup
 * at the coach client list (2026-06-11 bug).
 */
export async function needsCoachPlanSelection(
  role: string | null | undefined,
  userId: string,
): Promise<boolean> {
  if (role !== "coach") return false; // consumers and admin pass
  const sub = await getCoachSubscriptionState(userId);
  return !sub.hasActive;
}
