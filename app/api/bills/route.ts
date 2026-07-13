/**
 * GET /api/bills — recurring bills + recurring income for the bill-reminders
 * surface (mobile mirror of the web /app/bills page, which reads the same
 * lib/recurring helpers server-side). Read-through KV cached inside the
 * helpers; busted by invalidateRecurringCaches like every other recurring
 * read.
 *
 * Shape: `billsResponseSchema` in schemas/api/responses.ts.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, serverError } from "@/lib/api-error";
import { logger } from "@/lib/log";
import { getRecurringBillsForUser, getRecurringIncomeForUser } from "@/lib/recurring";
import { computePlanAheadBillsCoverage } from "@/lib/budget-methods/plan-ahead/bills-coverage";
import type { BillsResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.bills" });

export async function GET(): Promise<Response> {
  const user = await getApiUser();
  if (!user) return unauthorized();

  try {
    const env = await getEnvAsync();
    const timezone = (
      await env.DB_CORE
        .prepare("SELECT preferred_timezone FROM profiles WHERE id = ? LIMIT 1")
        .bind(user.id)
        .first<{ preferred_timezone: string | null }>()
    )?.preferred_timezone;

    const [bills, income] = await Promise.all([
      getRecurringBillsForUser(user.id, env, timezone),
      getRecurringIncomeForUser(user.id, env),
    ]);

    // Plan-ahead tie-in (web /app/bills parity): which detected active bills
    // the fixed-bills bucket covers. Null for other methods; best-effort.
    const planAheadCoverage = await computePlanAheadBillsCoverage(
      env,
      user.id,
      bills.filter((b) => !b.stale),
    ).catch(() => null);

    const body = {
      bills: bills.map((b) => ({
        merchant:         b.merchant,
        icon:             b.icon,
        category:         b.category,
        typicalCents:     b.typicalCents,
        typicalDay:       b.typicalDay,
        seenThisMonth:    b.seenThisMonth,
        frequencyMonths:  b.frequencyMonths,
        // Sub-monthly cadence (7 = weekly, 14 = biweekly); frequencyMonths
        // is 0 when set — clients must prefer this field, same as web.
        frequencyDays:    b.frequencyDays ?? null,
        // Cadence anchors + pinned amount so clients can project this
        // month's occurrences with the same math as the web bills calendar.
        lastDate:         b.lastDate ?? null,
        anchorMonth:      b.anchorMonth ?? null,
        expectedCents:    b.expectedCents ?? null,
        logoUrl:          b.logoUrl ?? null,
      })),
      income: income.map((i) => ({
        source:        i.source,
        icon:          i.icon,
        typicalCents:  i.typicalCents,
        typicalDay:    i.typicalDay,
        seenThisMonth: i.seenThisMonth,
        frequencyDays: i.frequencyDays ?? null,
        logoUrl:       i.logoUrl ?? null,
      })),
      planAheadCoverage,
    } satisfies BillsResponse;

    return NextResponse.json(body);
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}
