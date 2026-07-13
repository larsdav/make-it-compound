/**
 * GET /api/insights/recurring — detected recurring charges / subscriptions.
 *
 * REST mirror of the data the web /app/subscriptions page reads via
 * lib/recurring.getRecurringBillsForUser (read-through KV cached). Maps the
 * server-side RecurringBill shape onto the mobile client's RecurringMerchant
 * contract.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized } from "@/lib/api-error";
import { getRecurringBillsForUser } from "@/lib/recurring";
import { computePlanAheadBillsCoverage } from "@/lib/budget-methods/plan-ahead/bills-coverage";
import type { RecurringResponse } from "@/schemas/api/responses";

const DAYS_PER_MONTH = 30.4375;

export async function GET(): Promise<Response> {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  const bills = await getRecurringBillsForUser(user.id, env);

  // Plan-ahead tie-in: per-row "in your plan" chip data (same coverage
  // helper as GET /api/bills, active rows only). Null for every other
  // method / no completed setup. Best-effort.
  const planCoverage = await computePlanAheadBillsCoverage(
    env,
    user.id,
    bills.filter((b) => !b.stale),
  ).catch(() => null);
  const uncoveredSet = planCoverage
    ? new Set(planCoverage.uncovered.map((u) => u.merchant))
    : null;

  const merchants = bills.map((b) => {
    // Normalise to a /month figure: sub-monthly bills (weekly/biweekly) are
    // pro-rated up; monthly+ bills use the per-charge amount (forecast skips
    // the off-months separately via frequencyMonths).
    const monthlyCents = b.frequencyDays
      ? Math.round(b.typicalCents * (DAYS_PER_MONTH / b.frequencyDays))
      : b.typicalCents;

    return {
      key:             b.merchant,
      display:         b.merchant,
      monthlyCents,
      frequencyMonths: b.frequencyMonths || 1,
      // Sub-monthly cadence passthrough (7 = weekly, 14 = biweekly) so
      // clients can label "Weekly" instead of the pro-rated "Monthly".
      frequencyDays:   b.frequencyDays ?? null,
      lastSeenDate:    b.lastDate,
      typicalDay:      b.typicalDay,
      category:        b.category ?? null,
      // Plaid Enrich merchant logo aggregated by lib/recurring (most recent
      // non-null across the group's charges); `?? null` covers KV payloads
      // written before the field existed.
      logoUrl:         b.logoUrl ?? null,
      stale:           b.stale,
      priceChange: b.priceChange
        ? {
            fromCents: b.priceChange.prevCents,
            toCents:   b.priceChange.newCents,
            pctDelta:  b.priceChange.pctUp,
          }
        : null,
      // Absent for non-plan-ahead users and on stale rows (chip is noise on
      // a possibly-cancelled merchant).
      ...(uncoveredSet !== null && !b.stale
        ? { planAheadCovered: !uncoveredSet.has(b.merchant) }
        : {}),
    };
  });

  return NextResponse.json({ merchants } satisfies RecurringResponse);
}
