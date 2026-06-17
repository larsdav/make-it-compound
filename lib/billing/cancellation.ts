/**
 * Cancellation-flow shared helpers — reason taxonomy + durable reason capture.
 *
 * Used by the consumer cancel route (/api/billing/cancel), the pause route
 * (/api/billing/pause), and the coach cancel route (/api/coach/billing/cancel).
 *
 * INVARIANT: the reason is written to compound-audit BEFORE the billing-provider
 * API call. `recordCancellationReason` THROWS on a failed write (unlike
 * writeAuditLog, which swallows) so the route can 500 without ever telling the
 * provider to cancel — a cancel that succeeds at the provider with no stored
 * reason is unrecoverable, the reverse is a retry.
 */

import { z } from "zod";
import type { D1Database } from "@cloudflare/workers-types";
import { insertAuditRowWithEnv } from "@/lib/audit-core";

export const CANCELLATION_REASONS = [
  "too_expensive",
  "not_using_enough",
  "missing_feature",
  "switching_apps",
  "technical_issues",
  "other",
] as const;

export type CancellationReason = (typeof CANCELLATION_REASONS)[number];

export const CANCELLATION_REASON_LABELS: Record<CancellationReason, string> = {
  too_expensive:    "Too expensive",
  not_using_enough: "I'm not using it enough",
  missing_feature:  "Missing a feature I need",
  switching_apps:   "Switching to a different app",
  technical_issues: "Technical issues",
  other:            "Other",
};

export const cancellationInputSchema = z.object({
  reason:  z.enum(CANCELLATION_REASONS),
  details: z.string().trim().max(1000).optional(),
});

export type CancellationInput = z.infer<typeof cancellationInputSchema>;

/**
 * Durably record the cancellation reason in compound-audit (hash-chained
 * audit_log, action `subscription.cancel_requested` /
 * `coach.subscription.cancel_requested`). Throws on write failure — caller
 * must abort the billing-provider call.
 */
export async function recordCancellationReason(
  dbAudit: D1Database,
  opts: {
    userId:  string;
    kind:    "consumer" | "coach";
    reason:  CancellationReason;
    details: string | null;
    ip?:     string | null;
    userAgent?: string | null;
  },
): Promise<void> {
  await insertAuditRowWithEnv(dbAudit, {
    userId:       opts.userId,
    action:       opts.kind === "coach"
      ? "coach.subscription.cancel_requested"
      : "subscription.cancel_requested",
    resourceType: "subscription",
    resourceId:   opts.userId,
    success:      true,
    metadata:     { reason: opts.reason, details: opts.details ?? null },
    ip:           opts.ip ?? null,
    userAgent:    opts.userAgent ?? null,
  });
}
