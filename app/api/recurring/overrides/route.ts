/**
 * POST /api/recurring/overrides — mobile parity for the web bills page's
 * recurring-merchant overrides (app/(app)/app/bills/actions.ts):
 *
 *   op "exclude"       — "this isn't a bill": drop the merchant from the
 *                        recurring list (lib/recurring-overrides `exclude`).
 *   op "clear"         — undo: remove every override row for the merchant
 *                        (frequency pins included) and return to auto-detect.
 *   op "set_frequency" — pin the billing cadence; exactly one of
 *                        frequencyMonths (1–24) / frequencyDays (1–366), or
 *                        neither to clear the pin back to auto.
 *   op "snooze_stale"  — dismiss the "Possibly cancelled" badge for one
 *                        detection cycle (subscriptions page). Mirrors the
 *                        web `snoozeStaleSubscription` Server Action; the
 *                        snooze window derives from the merchant's cadence
 *                        (frequencyMonths required, frequencyDays optional).
 *
 * Calls the SAME lib/recurring-overrides helpers as the Server Actions
 * (they normalize the merchant key internally) and busts the recurring
 * caches the same way. Stable error code: invalid_frequency.
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import {
  setRecurringOverride,
  clearRecurringOverride,
  setRecurringFrequency,
  setStaleSnoozed,
  type FrequencyValue,
} from "@/lib/recurring-overrides";
import { invalidateRecurringCaches } from "@/lib/recurring";
import { auditAction } from "@/lib/audit";
import { unauthorized, badRequest, apiError, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.recurring-overrides" });

const bodySchema = z.object({
  merchantKey: z.string().min(1).max(256),
  op: z.enum(["exclude", "clear", "set_frequency", "snooze_stale"]),
  /**
   * set_frequency: 1–24 months, mutually exclusive with frequencyDays.
   * snooze_stale: the merchant's known cadence (0–36); 0 is the sentinel for a
   * days-based cadence carried in frequencyDays (weekly/biweekly subs). The
   * snooze window is derived from it (gap × 1.5 + 7 days), matching the web action.
   */
  frequencyMonths: z.number().int().min(0).max(36).optional(),
  /** set_frequency: 1–366 days (7 = weekly, 14 = biweekly). snooze_stale: optional day-based cadence. */
  frequencyDays: z.number().int().min(1).max(366).optional(),
});

export async function POST(request: NextRequest): Promise<Response> {
  const user = await getApiUser();
  if (!user) return unauthorized();

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return badRequest("Invalid JSON body");
  }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return badRequest("Invalid request", parsed.error.issues);
  const { merchantKey, op, frequencyMonths, frequencyDays } = parsed.data;

  if (op === "set_frequency" && frequencyMonths !== undefined && frequencyDays !== undefined) {
    return apiError(400, "Pick a months- or days-based cadence, not both.", { code: "invalid_frequency" });
  }
  // set_frequency keeps its original 1–24 month pin range (the wider schema
  // bound exists for snooze_stale, which accepts up to 36 like the web action).
  // A months pin of 0 is meaningless — only snooze_stale tolerates 0 (it's the
  // sentinel for a days-based cadence carried in frequencyDays).
  if (op === "set_frequency" && frequencyMonths !== undefined && (frequencyMonths < 1 || frequencyMonths > 24)) {
    return apiError(400, "Cadence pins go up to 24 months.", { code: "invalid_frequency" });
  }
  // snooze_stale derives its window from whatever cadence the caller knows.
  // Weekly/biweekly subs send frequencyMonths=0 + frequencyDays — accept either
  // unit, but require at least one.
  if (op === "snooze_stale" && frequencyMonths === undefined && frequencyDays === undefined) {
    return apiError(400, "A cadence (frequencyMonths or frequencyDays) is required to snooze.", { code: "invalid_frequency" });
  }

  const env = await getEnvAsync();
  try {
    if (op === "exclude") {
      await setRecurringOverride(user.id, merchantKey, "exclude", env);
    } else if (op === "clear") {
      await clearRecurringOverride(user.id, merchantKey, env);
    } else if (op === "snooze_stale") {
      await setStaleSnoozed(user.id, merchantKey, frequencyMonths ?? 0, frequencyDays ?? null, env);
      void auditAction({
        userId:       user.id,
        action:       "recurring.override_set",
        resourceType: "recurring_override",
        success:      true,
        metadata:     { merchant: merchantKey, snooze: true },
      });
    } else {
      const frequency: FrequencyValue =
        frequencyMonths !== undefined
          ? { months: frequencyMonths }
          : frequencyDays !== undefined
            ? { days: frequencyDays }
            : null;
      await setRecurringFrequency(user.id, merchantKey, frequency, env);
    }
    await invalidateRecurringCaches(user.id, env);
  } catch (err) {
    log.error("override_failed", { userId: user.id, op, err });
    return serverError();
  }

  return NextResponse.json({ ok: true });
}
