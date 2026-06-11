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
  type FrequencyValue,
} from "@/lib/recurring-overrides";
import { invalidateRecurringCaches } from "@/lib/recurring";
import { unauthorized, badRequest, apiError, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.recurring-overrides" });

const bodySchema = z.object({
  merchantKey: z.string().min(1).max(256),
  op: z.enum(["exclude", "clear", "set_frequency"]),
  /** set_frequency only — 1–24 months. Mutually exclusive with frequencyDays. */
  frequencyMonths: z.number().int().min(1).max(24).optional(),
  /** set_frequency only — 1–366 days (7 = weekly, 14 = biweekly). */
  frequencyDays: z.number().int().min(1).max(366).optional(),
});

export async function POST(request: NextRequest): Promise<NextResponse> {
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

  const env = await getEnvAsync();
  try {
    if (op === "exclude") {
      await setRecurringOverride(user.id, merchantKey, "exclude", env);
    } else if (op === "clear") {
      await clearRecurringOverride(user.id, merchantKey, env);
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
