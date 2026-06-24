/**
 * Single source of truth for the Resend monthly send allowance.
 *
 * Used by BOTH the email-queue kill switch (src/workers/queue-consumer.ts,
 * stops deferrable mail at EMAIL_PLAN_STOP_FRACTION of the limit) and the
 * cost-alert cron (src/workers/cron/cost-alerts.ts, emails the admin at 80%).
 * Previously the `3000` constant was duplicated across both files and had to
 * be hand-synced — a plan upgrade that touched only one tripped the kill
 * switch at the wrong threshold. Keep it here, override via env at deploy.
 */

/** Resend free-tier monthly send cap. Bump (or set RESEND_PLAN_LIMIT) on upgrade. */
export const RESEND_PLAN_LIMIT_DEFAULT = 3_000;

/** Fraction of the plan limit at which the queue stops sending deferrable mail. */
export const EMAIL_PLAN_STOP_FRACTION = 0.95;

/** Resolve the effective monthly send limit, honoring the RESEND_PLAN_LIMIT env override. */
export function resendPlanLimit(env: { RESEND_PLAN_LIMIT?: string }): number {
  const raw = env.RESEND_PLAN_LIMIT;
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? n : RESEND_PLAN_LIMIT_DEFAULT;
}
