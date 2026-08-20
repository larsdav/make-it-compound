/**
 * GET /api/pay-yourself-first/summary — the PYF dashboard payload: the one
 * number that matters (available to spend = income − savings target, nothing
 * else subtracted), month spend, the savings-transfer detection result, and
 * the plain transaction feed (NO categories — the simplicity is the method).
 *
 * Transfer detection is best-effort: 'untrackable' (no savings account
 * connected) is distinct from 'not_detected' and gets "status unknown" copy.
 * The route also emits the two month-deduped analytics events
 * (pyf.savings_transfer_detected / pyf.over_available) via KV markers so the
 * read path never double-counts.
 */

import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, notFound, serverError } from "@/lib/api-error";
import { jsonPrivate } from "@/lib/http-cache";
import { logger } from "@/lib/log";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import { getBudgetOwnerId } from "@/lib/budget-methods/household";
import { getHouseholdReadScope } from "@/lib/household";
import {
  computePayYourselfFirstActivityForUsers,
  mergePayYourselfFirstActivity,
  detectSavingsTransferForUsers,
  PYF_TRANSFER_TOLERANCE,
} from "@/lib/budget-methods/pay-yourself-first/setup";
import { trackEvent } from "@/lib/analytics/events";
import { loadHouseholdPretax } from "@/lib/savings/pretax";
import { proratePretaxForWindow } from "@/lib/wealth-building";
import type { PayYourselfFirstSummaryResponse } from "@/schemas/api/responses";

const log = logger.child({ module: "api.pay-yourself-first.summary" });

const MAX_TRANSACTIONS = 25;
const UPGRADE_PROMPT_AFTER_DAYS = 60;

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  try {
    const env = await getEnvAsync();
    // Household partner view (Gap 2): setup + the savings target are the BUDGET
    // OWNER's (one shared household target). SPEND spans the whole household —
    // both spouses' own-account spend counts against the shared available-to-
    // spend, and either spouse may make the savings transfer. Solo users/owners
    // resolve to a single-member scope (byte-identical to before).
    const [budgetOwnerId, scope] = await Promise.all([
      getBudgetOwnerId(env, user.id),
      getHouseholdReadScope(user.id, env),
    ]);

    const now = new Date();
    const monthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
    const monthKey = monthStart.slice(0, 7);

    // Activity, the coach-connection check, and the dismiss flag don't need
    // the setup row — fan them out with it. Only transfer detection waits
    // (it keys off the setup's savings target). The no-setup 404 just
    // wastes the others.
    const [setup, activityMap, connection, dismissed] = await Promise.all([
      dbGetBudgetSetup(env.DB_CORE, budgetOwnerId),
      computePayYourselfFirstActivityForUsers(scope.userIds, env, monthStart),
      env.DB_CORE
        .prepare("SELECT id FROM coach_connections WHERE customer_id = ? AND status = 'active' LIMIT 1")
        .bind(budgetOwnerId)
        .first<{ id: string }>()
        .catch(() => null),
      env.KV_CACHE.get(`pyf_upgrade_prompt_dismissed:${budgetOwnerId}`).catch(() => null),
    ]);
    if (!setup || setup.budgetMethod !== "pay_yourself_first") {
      return notFound("No Pay Yourself First setup");
    }
    const md = setup.payYourselfFirstData;

    // Detect the savings transfer for EACH member against the shared household
    // target — either spouse may have made it. Merge: detected if ANY member
    // detected (earliest date, summed amounts).
    const transferMap = await detectSavingsTransferForUsers(
      scope.userIds, env, monthStart,
      new Map(scope.userIds.map((uid) => [uid, md.savings_target_cents])),
    );
    const activity = mergePayYourselfFirstActivity([...activityMap.values()]);
    const memberTransfers = scope.userIds
      .map((uid) => transferMap.get(uid))
      .filter((t): t is NonNullable<typeof t> => !!t);
    // SUM across members, then compare to the shared household target ONCE —
    // a couple who each move half the target did hit it, and merging per-member
    // statuses would report two 'partial's. Mirrors householdSavingsTransfer
    // (lib/budget-methods/pay-yourself-first/setup); kept inline here because
    // this route already resolved the scope + detection map.
    const trackableTransfers = memberTransfers.filter((t) => t.status !== "untrackable");
    const observedCents = trackableTransfers.reduce((s, t) => s + t.savedCents, 0);

    // GROSS basis only: the employee's own 401(k)/HSA already met part of the
    // target before the paycheck landed, so it counts toward attainment.
    // PRORATED onto the month-to-date window because `observedCents` is
    // month-to-date actuals — the declared buckets are monthly, and mixing a
    // full-month figure with actuals-so-far would overstate progress all month
    // (same discipline as the dashboard wealth card). On the take-home basis
    // this is 0 by construction: crediting pre-tax against a take-home target
    // is the basis mismatch the whole design avoids.
    const pretaxCreditCents =
      md.savings_target_basis === "gross"
        ? proratePretaxForWindow(await loadHouseholdPretax(budgetOwnerId, env), 1).ownCents
        : 0;
    const savedCents = observedCents + pretaxCreditCents;
    const transferThreshold = md.savings_target_cents * (1 - PYF_TRANSFER_TOLERANCE);
    const transfer = trackableTransfers.length === 0 && pretaxCreditCents === 0
      ? { status: "untrackable" as const, detectedDate: null, detectedAmountCents: null, savedCents: 0 }
      : savedCents >= transferThreshold
        ? {
            status: "detected" as const,
            detectedDate: trackableTransfers
              .map((t) => t.detectedDate)
              .filter((d): d is string => !!d)
              .sort()[0] ?? null,
            detectedAmountCents: savedCents,
            savedCents,
          }
        : savedCents > 0
          ? { status: "partial" as const, detectedDate: null, detectedAmountCents: null, savedCents }
          : { status: "not_detected" as const, detectedDate: null, detectedAmountCents: null, savedCents: 0 };

    // Month-deduped analytics (KV markers; fire-and-forget — a KV failure
    // never blocks the payload).
    if (transfer.status === "detected" && transfer.detectedDate) {
      void dedupedEvent(env, `pyf_evt:transfer:${budgetOwnerId}:${monthKey}`, () => {
        const day = Number(transfer.detectedDate!.slice(8, 10));
        trackEvent(env, "pyf.savings_transfer_detected", {
          user_id:                budgetOwnerId,
          days_after_month_start: Number.isFinite(day) ? Math.max(0, day - 1) : 0,
        });
      });
    }
    const available = md.available_to_spend_cents;
    if (available > 0 && activity.spentCents > available) {
      void dedupedEvent(env, `pyf_evt:over:${budgetOwnerId}:${monthKey}`, () => {
        trackEvent(env, "pyf.over_available", {
          user_id:       budgetOwnerId,
          over_by_cents: activity.spentCents - available,
          over_by_pct:   Math.round(((activity.spentCents - available) / available) * 100),
        });
      });
    }

    // 60-day upgrade prompt (the on-ramp thesis — CLAUDE.md rule: don't
    // remove without discussion). Eligible = completed setup 60+ days old,
    // not dismissed, and the viewer is the owner (partners never see it).
    const setupAgeMs = Date.now() - Date.parse(setup.createdAt);
    const upgradeEligible =
      !!setup.completedAt &&
      Number.isFinite(setupAgeMs) &&
      setupAgeMs >= UPGRADE_PROMPT_AFTER_DAYS * 86_400_000 &&
      dismissed !== "1" &&
      budgetOwnerId === user.id;

    const body: PayYourselfFirstSummaryResponse = {
      monthlyIncomeCents:    setup.monthlyIncomeCents,
      savingsTargetType:     md.savings_target_type,
      savingsTargetValue:    md.savings_target_value,
      savingsTargetCents:    md.savings_target_cents,
      availableToSpendCents: available,
      spentCents:            activity.spentCents,
      remainingCents:        available - activity.spentCents,
      transferStatus:              transfer.status,
      transferDetectedDate:        transfer.detectedDate,
      transferDetectedAmountCents: transfer.detectedAmountCents,
      transferSavedCents:          transfer.savedCents,
      savingsTargetBasis:          md.savings_target_basis,
      // Present only on the gross basis; lets the UI split "you moved $X" from
      // "$Y came out pre-tax" instead of showing one unexplained larger number.
      transferPretaxCents:         pretaxCreditCents > 0 ? pretaxCreditCents : undefined,
      transactions: activity.transactions.slice(0, MAX_TRANSACTIONS).map((t) => ({
        id:          t.id,
        merchant:    t.merchant,
        amountCents: t.amountCents,
        date:        t.date,
        flagged:     t.flagged,
      })),
      flaggedCount: activity.flaggedCount,
      upgradePrompt: {
        eligible: upgradeEligible,
        hasCoach: !!connection,
      },
    };
    return jsonPrivate(body);
  } catch (err) {
    log.error("get_failed", { userId: user.id, err });
    return serverError();
  }
}

/** Run `emit` once per KV key (30-day TTL covers the month window). */
async function dedupedEvent(
  env: { KV_CACHE: { get(key: string): Promise<string | null>; put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void> } },
  key: string,
  emit: () => void,
): Promise<void> {
  try {
    if (await env.KV_CACHE.get(key)) return;
    emit();
    await env.KV_CACHE.put(key, "1", { expirationTtl: 60 * 60 * 24 * 35 });
  } catch {
    // Best-effort — never block the summary on analytics dedup.
  }
}
