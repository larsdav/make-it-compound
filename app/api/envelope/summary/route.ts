/**
 * GET /api/envelope/summary — the envelope dashboard payload: per-envelope
 * funded + carry_in + net spend, and the unmapped transactions awaiting an
 * envelope.
 *
 * This read is also the LAZY ROLL trigger (no cron): ensureEnvelopeMonth
 * materializes the current month's envelope_ledger rows on first access,
 * chaining carries from the last materialized month. Strict semantics —
 * carry_in MAY BE NEGATIVE.
 *
 * AI mapping is LAZY and happens here too: unmapped current-month spend runs
 * through Workers AI (capped + budget-guarded); confident matches persist as
 * source='ai' and the rest stay in `unmapped` for manual review. `?map=0`
 * skips the AI pass (used right after a manual assign).
 */

import { type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { trackEvent } from "@/lib/analytics/events";
import { logger } from "@/lib/log";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import { getBudgetOwnerId } from "@/lib/budget-methods/household";
import { getHouseholdReadScope } from "@/lib/household";
import {
  computeEnvelopeSpendForUsers,
  mergeEnvelopeSpend,
  dbListEnvelopes,
  ensureEnvelopeMonth,
} from "@/lib/budget-methods/envelope/setup";
import { mapUnmappedTransactions } from "@/lib/budget-methods/envelope/categorize";
import { dbListActiveLinksWithTargetNames } from "@/lib/budget-methods/target-links";
import type { EnvelopeSummaryResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.envelope.summary" });

export async function GET(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  try {
    const env = await getEnvAsync();
    // Household partner view (Gap 2): setup, envelopes and the ledger/carry roll
    // are the BUDGET OWNER's (funding is one shared budget). SPEND spans the
    // whole household — both spouses' own-account transactions count toward the
    // shared envelopes. Solo users/owners resolve to a single-member scope
    // (byte-identical to before).
    const [budgetOwnerId, scope] = await Promise.all([
      getBudgetOwnerId(env, user.id),
      getHouseholdReadScope(user.id, env),
    ]);

    const now = new Date();
    const monthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;

    // Everything after the ids is independent — fan out in one round trip
    // instead of serialized awaits. ensureEnvelopeMonth is the lazy month roll
    // (idempotent, INSERT OR IGNORE) and is a no-op for a user with no
    // envelopes, so racing it with the setup read is safe; the no-setup 404
    // just wastes the others.
    const [setup, envelopes, monthRoll, spendMap, linkedTargets] = await Promise.all([
      dbGetBudgetSetup(env.DB_CORE, budgetOwnerId),
      dbListEnvelopes(env.DB_CORE, budgetOwnerId),
      ensureEnvelopeMonth(env.DB_CORE, env, budgetOwnerId, monthStart),
      computeEnvelopeSpendForUsers(scope.userIds, env, monthStart),
      // Goal/debt links (migration 0099) — name-joined for the linked chip.
      dbListActiveLinksWithTargetNames(env.DB_CORE, budgetOwnerId, "envelope"),
    ]);
    if (!setup || setup.budgetMethod !== "envelope") {
      return notFound("No envelope setup");
    }
    const { rows: ledgerRows, rolled } = monthRoll;

    // Lazy AI pass over each member's still-unmapped spend (into the OWNER's
    // envelopes, stamped under the member), then re-aggregate + merge.
    const skipMapping = req.nextUrl.searchParams.get("map") === "0";
    let finalSpendMap = spendMap;
    if (!skipMapping) {
      const writes = await Promise.all(
        [...spendMap.entries()].map(([uid, s]) =>
          s.unmapped.length === 0
            ? Promise.resolve(0)
            : mapUnmappedTransactions(env, budgetOwnerId, s.unmapped, uid).catch((err) => {
                log.error("ai_mapping_failed", { userId: user.id, writerId: uid, err });
                return 0;
              }),
        ),
      );
      if (writes.some((n) => n > 0)) {
        finalSpendMap = await computeEnvelopeSpendForUsers(scope.userIds, env, monthStart);
      }
    }
    const spend = mergeEnvelopeSpend([...finalSpendMap.values()]);

    const carryByEnvelope = new Map(ledgerRows.map((r) => [r.envelopeId, r]));
    const body: EnvelopeSummaryResponse = {
      month:              monthStart,
      monthlyIncomeCents: setup.monthlyIncomeCents,
      fundedTotalCents:   envelopes.reduce((sum, e) => sum + e.monthlyFundingCents, 0),
      envelopes: envelopes.map((e) => {
        const ledger = carryByEnvelope.get(e.id);
        // The ledger snapshot governs the month: funded is the FROZEN value.
        const funded  = ledger?.fundedCents ?? e.monthlyFundingCents;
        const carryIn = ledger?.carryInCents ?? 0;
        const spent   = spend.spentByEnvelope.get(e.id) ?? 0;
        return {
          id:             e.id,
          name:           e.name,
          color:          e.color,
          fundedCents:    funded,
          carryInCents:   carryIn,
          availableCents: funded + carryIn,
          spentCents:     spent,
          remainingCents: funded + carryIn - spent,
          // Standing funding (NOT the frozen month snapshot) — the inline
          // editor's value; changes apply from next month.
          monthlyFundingCents: e.monthlyFundingCents,
          linkedTarget:        linkedTargets.get(e.id) ?? null,
        };
      }),
      unmapped: spend.unmapped.slice(0, 50),
    };

    // Roll telemetry — fires ONLY when this read materialized new ledger
    // rows (at most once per month per envelope set), never on re-reads.
    if (rolled && body.envelopes.length > 0) {
      trackEvent(env, "envelope.month_rolled", {
        user_id:              budgetOwnerId,
        envelopes:            body.envelopes.length,
        negative_carry_count: body.envelopes.filter((e) => e.carryInCents < 0).length,
      });
    }
    return jsonPrivate(body);
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}
