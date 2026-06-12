/**
 * Per-client budget-method rollups for the coach roster — shared by the web
 * coach dashboard (app/(coach)/coach/page.tsx) and the REST mirror
 * (lib/coach/roster.ts) so the two surfaces can't drift.
 *
 * Three core reads + two ledger reads per chunk of 10 clients, mirroring the
 * roster's existing chunked-enrichment shape (D1 100-bound-param limit).
 */

import type { CompoundEnv } from "@/lib/db/env";
import type {
  ClientBudgetSummaryResponse,
  ClientCustomSummaryResponse,
  ClientEnvelopeSummaryResponse,
  ClientFiftyThirtyTwentySummaryResponse,
  ClientPayYourselfFirstSummaryResponse,
  ClientZeroBasedSummaryResponse,
} from "@/schemas/api/responses";
import {
  computeBudgetSetupStatus,
  computeMonthActualsForUsers,
  parseCustomMethodData,
  parseFiftyThirtyTwentyMethodData,
  parseMethodData,
  parseEnvelopeMethodData,
  parsePayYourselfFirstMethodData,
  parseZeroBasedMethodData,
  type BudgetSetupRow,
} from "@/lib/budget-methods/setup";
import { computeZeroBasedSpendForUsers } from "@/lib/budget-methods/zero-based/setup";
import { computeFiftyThirtyTwentySpendForUsers, emptyBucketSpend } from "@/lib/budget-methods/fifty-thirty-twenty/setup";
import { buildCustomMonthSummary } from "@/lib/budget-methods/custom/summary";
import {
  computePayYourselfFirstActivityForUsers,
  detectSavingsTransferForUsers,
} from "@/lib/budget-methods/pay-yourself-first/setup";
import { buildEnvelopeMonthOverview } from "@/lib/budget-methods/envelope/setup";
import { applyProfileTakeHome, resolveProfileTakeHomeForUsers } from "@/lib/budget-methods/income";
import { FIFTY_THIRTY_TWENTY_BUCKETS, type FiftyThirtyTwentyBucket } from "@/lib/budget-methods/types";

const CHUNK = 10;

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export interface ClientBudgetEnrichment {
  summary: ClientBudgetSummaryResponse;
  lastTransactionAt: string | null;
}

export async function buildClientBudgetSummaries(
  clientIds: string[],
  env: CompoundEnv,
): Promise<Map<string, ClientBudgetEnrichment>> {
  const out = new Map<string, ClientBudgetEnrichment>();
  if (clientIds.length === 0) return out;

  const now = new Date();
  const monthStart = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;

  for (const ids of chunk(clientIds, CHUNK)) {
    const ph = ids.map(() => "?").join(",");

    // NOTE: active = archived_at IS NULL AND cancelled_at IS NULL — archived
    // rows are method-change history; cancelled rows belong to a lapsed
    // subscription (the roster shows those clients as "Subscription ended").
    const [setups, fixedBills, sinking] = await Promise.all([
      env.DB_CORE
        .prepare(
          `SELECT id, user_id, budget_method, setup_version, monthly_income_cents,
                  method_data, completed_at, created_at, updated_at
           FROM budget_setup WHERE user_id IN (${ph}) AND archived_at IS NULL AND cancelled_at IS NULL`,
        )
        .bind(...ids)
        .all<{
          id: string;
          user_id: string;
          budget_method: BudgetSetupRow["budgetMethod"];
          setup_version: number;
          monthly_income_cents: number | null;
          method_data: string | null;
          completed_at: string | null;
          created_at: string;
          updated_at: string;
        }>(),
      env.DB_CORE
        .prepare(`SELECT user_id, merchant_name FROM fixed_bills WHERE user_id IN (${ph})`)
        .bind(...ids)
        .all<{ user_id: string; merchant_name: string }>(),
      env.DB_CORE
        .prepare(`SELECT user_id, updated_at FROM sinking_funds WHERE user_id IN (${ph})`)
        .bind(...ids)
        .all<{ user_id: string; updated_at: string }>(),
    ]);

    // Effective income overlay: a client's declared (household-summed)
    // profile take-home wins over the setup's stored income, same as
    // dbGetBudgetSetup (lib/budget-methods/income.ts).
    const takeHomeByUser = await resolveProfileTakeHomeForUsers(env.DB_CORE, ids);

    const setupByUser = new Map<string, BudgetSetupRow>();
    for (const r of setups.results ?? []) {
      setupByUser.set(r.user_id, applyProfileTakeHome({
        id:                    r.id,
        userId:                r.user_id,
        budgetMethod:          r.budget_method,
        setupVersion:          r.setup_version,
        monthlyIncomeCents:    r.monthly_income_cents,
        incomeSource:          r.monthly_income_cents !== null ? "setup" : null,
        methodData:            parseMethodData(r.method_data),
        zeroBasedData:         parseZeroBasedMethodData(r.method_data),
        fiftyThirtyTwentyData: parseFiftyThirtyTwentyMethodData(r.method_data),
        customData:            parseCustomMethodData(r.method_data),
        payYourselfFirstData:  parsePayYourselfFirstMethodData(r.method_data),
        envelopeData:          parseEnvelopeMethodData(r.method_data),
        completedAt:           r.completed_at,
        createdAt:             r.created_at,
        updatedAt:             r.updated_at,
      }, takeHomeByUser.get(r.user_id) ?? null));
    }

    const fixedByUser = new Map<string, string[]>();
    for (const r of fixedBills.results ?? []) {
      const list = fixedByUser.get(r.user_id) ?? [];
      list.push(r.merchant_name);
      fixedByUser.set(r.user_id, list);
    }
    const sinkingByUser = new Map<string, string[]>();
    for (const r of sinking.results ?? []) {
      const list = sinkingByUser.get(r.user_id) ?? [];
      list.push(r.updated_at);
      sinkingByUser.set(r.user_id, list);
    }

    // Zero-based enrichment for the chunk's zero-based clients only.
    const zbUserIds = ids.filter((uid) => setupByUser.get(uid)?.budgetMethod === "zero_based");
    const zbByUser = new Map<string, ClientZeroBasedSummaryResponse>();
    if (zbUserIds.length > 0) {
      const zbPh = zbUserIds.map(() => "?").join(",");
      const [zbCategories, zbSpend] = await Promise.all([
        env.DB_CORE
          .prepare(
            `SELECT user_id, id, name, category_group, monthly_budget_cents
             FROM zero_based_categories WHERE user_id IN (${zbPh})`,
          )
          .bind(...zbUserIds)
          .all<{ user_id: string; id: string; name: string; category_group: string; monthly_budget_cents: number }>(),
        computeZeroBasedSpendForUsers(zbUserIds, env, monthStart),
      ]);
      const catsByUser = new Map<string, Array<{ id: string; name: string; group: string; budgetCents: number }>>();
      for (const c of zbCategories.results ?? []) {
        const list = catsByUser.get(c.user_id) ?? [];
        list.push({ id: c.id, name: c.name, group: c.category_group, budgetCents: c.monthly_budget_cents });
        catsByUser.set(c.user_id, list);
      }
      for (const uid of zbUserIds) {
        const cats = catsByUser.get(uid) ?? [];
        const spent = zbSpend.get(uid)?.spentByCategory ?? new Map<string, number>();
        let overCount = 0;
        let largestOverrun: { name: string; overCents: number } | null = null;
        const groupTotals = new Map<string, { budgetCents: number; spentCents: number }>();
        for (const c of cats) {
          const s = spent.get(c.id) ?? 0;
          const over = s - c.budgetCents;
          if (over > 0) {
            overCount += 1;
            if (!largestOverrun || over > largestOverrun.overCents) {
              largestOverrun = { name: c.name, overCents: over };
            }
          }
          const g = groupTotals.get(c.group) ?? { budgetCents: 0, spentCents: 0 };
          g.budgetCents += c.budgetCents;
          g.spentCents  += s;
          groupTotals.set(c.group, g);
        }
        const topGroups = [...groupTotals.entries()]
          .sort((a, b) => b[1].budgetCents - a[1].budgetCents)
          .slice(0, 3)
          .map(([group, t]) => ({ group, budgetCents: t.budgetCents, spentCents: t.spentCents }));
        zbByUser.set(uid, {
          monthlyIncomeCents:   setupByUser.get(uid)?.monthlyIncomeCents ?? null,
          categoryCount:        cats.length,
          categoriesOverBudget: overCount,
          largestOverrun,
          topGroups,
        });
      }
    }

    // 50/30/20 enrichment for the chunk's 50/30/20 clients only.
    const fttUserIds = ids.filter((uid) => setupByUser.get(uid)?.budgetMethod === "fifty_thirty_twenty");
    const fttByUser = new Map<string, ClientFiftyThirtyTwentySummaryResponse>();
    const fttSpendByUser = new Map<string, Record<FiftyThirtyTwentyBucket, number>>();
    if (fttUserIds.length > 0) {
      const fttSpend = await computeFiftyThirtyTwentySpendForUsers(fttUserIds, env, monthStart);
      for (const uid of fttUserIds) {
        const setup = setupByUser.get(uid)!;
        const md = setup.fiftyThirtyTwentyData;
        const income = setup.monthlyIncomeCents;
        const spent = fttSpend.get(uid)?.spentByBucket ?? emptyBucketSpend();
        fttSpendByUser.set(uid, spent);
        const targetPct = { needs: md.needs_target_pct, wants: md.wants_target_pct, savings: md.savings_target_pct };
        const actualPct = (bucket: FiftyThirtyTwentyBucket): number | null =>
          income !== null && income > 0 ? Math.round((spent[bucket] / income) * 100) : null;
        let mostOffTargetBucket: FiftyThirtyTwentyBucket | null = null;
        let largestDelta = -1;
        for (const bucket of FIFTY_THIRTY_TWENTY_BUCKETS) {
          const actual = actualPct(bucket);
          if (actual === null) continue;
          const delta = Math.abs(actual - targetPct[bucket]);
          if (delta > largestDelta) {
            largestDelta = delta;
            mostOffTargetBucket = bucket;
          }
        }
        fttByUser.set(uid, {
          monthlyIncomeCents: income,
          needsTargetPct:     targetPct.needs,
          wantsTargetPct:     targetPct.wants,
          savingsTargetPct:   targetPct.savings,
          needsActualPct:     actualPct("needs"),
          wantsActualPct:     actualPct("wants"),
          savingsActualPct:   actualPct("savings"),
          mostOffTargetBucket,
        });
      }
    }

    // Custom enrichment for the chunk's custom-method clients only. Reuses
    // the same shared month-summary the client dashboard renders from.
    const customUserIds = ids.filter((uid) => setupByUser.get(uid)?.budgetMethod === "custom");
    const customByUser = new Map<string, ClientCustomSummaryResponse>();
    const customOverByUser = new Map<string, number>();
    for (const uid of customUserIds) {
      const s = await buildCustomMonthSummary(env, uid, monthStart);
      if (!s) continue;
      customOverByUser.set(uid, s.bucketsOverTarget);
      const active = s.buckets.filter((b) => !b.bucket.archived);
      let underCount = 0;
      let mostOff: ClientCustomSummaryResponse["mostOffTargetBucket"] = null;
      let largestAbsDelta = -1;
      for (const b of active) {
        if (b.targetCents === null) continue;
        if (b.actualCents < b.targetCents) underCount += 1;
        const delta = b.actualCents - b.targetCents;
        if (Math.abs(delta) > largestAbsDelta) {
          largestAbsDelta = Math.abs(delta);
          mostOff = {
            name:       b.bucket.name,
            deltaCents: delta,
            deltaPct:   b.targetCents > 0 ? Math.round((delta / b.targetCents) * 100) : null,
          };
        }
      }
      customByUser.set(uid, {
        templateName:       s.clientSetup.snapshot.name,
        bucketCount:        active.length,
        bucketsOverTarget:  s.bucketsOverTarget,
        bucketsUnderTarget: underCount,
        mostOffTargetBucket: mostOff,
        topBuckets: [...active]
          .sort((a, b) => (b.targetCents ?? 0) - (a.targetCents ?? 0))
          .slice(0, 3)
          .map((b) => ({
            name:        b.bucket.name,
            colorRamp:   b.bucket.color_ramp,
            targetCents: b.targetCents,
            actualCents: b.actualCents,
          })),
      });
    }

    // PYF enrichment for the chunk's PYF clients only — month spend + open
    // flags + best-effort transfer detection.
    const pyfUserIds = ids.filter((uid) => setupByUser.get(uid)?.budgetMethod === "pay_yourself_first");
    const pyfByUser = new Map<string, ClientPayYourselfFirstSummaryResponse>();
    const pyfSpendByUser = new Map<string, number>();
    const pyfFlaggedByUser = new Map<string, number>();
    if (pyfUserIds.length > 0) {
      const targetMap = new Map(
        pyfUserIds.map((uid) => [uid, setupByUser.get(uid)!.payYourselfFirstData.savings_target_cents]),
      );
      const [activityMap, transferMap] = await Promise.all([
        computePayYourselfFirstActivityForUsers(pyfUserIds, env, monthStart),
        detectSavingsTransferForUsers(pyfUserIds, env, monthStart, targetMap),
      ]);
      for (const uid of pyfUserIds) {
        const setup = setupByUser.get(uid)!;
        const md = setup.payYourselfFirstData;
        const income = setup.monthlyIncomeCents;
        const activity = activityMap.get(uid);
        pyfSpendByUser.set(uid, activity?.spentCents ?? 0);
        pyfFlaggedByUser.set(uid, activity?.flaggedCount ?? 0);
        pyfByUser.set(uid, {
          monthlyIncomeCents:    income,
          savingsTargetCents:    md.savings_target_cents,
          savingsTargetPct: income !== null && income > 0
            ? Math.round((md.savings_target_cents / income) * 100)
            : null,
          availableToSpendCents:    md.available_to_spend_cents,
          spentThisMonthCents:      activity?.spentCents ?? 0,
          savingsTransferDetected:  transferMap.get(uid)?.status === "detected",
          flaggedTransactionsCount: activity?.flaggedCount ?? 0,
        });
      }
    }

    // Envelope enrichment for the chunk's envelope clients only. Balances are
    // DERIVED live via the same builder the contract requires of every
    // envelope surface (never persisted); the read triggers the lazy month
    // roll, which persists under the client like any envelope-balance read.
    const envUserIds = ids.filter((uid) => setupByUser.get(uid)?.budgetMethod === "envelope");
    const envByUser = new Map<string, ClientEnvelopeSummaryResponse>();
    const envOverByUser = new Map<string, number>();
    for (const uid of envUserIds) {
      const overview = await buildEnvelopeMonthOverview(env, uid, monthStart).catch(() => null);
      if (!overview) continue;
      envOverByUser.set(uid, overview.envelopesOverBudget);
      envByUser.set(uid, {
        envelopeCount:       overview.envelopes.length,
        fundedTotalCents:    overview.fundedTotalCents,
        carryInTotalCents:   overview.carryInTotalCents,
        spentThisMonthCents: overview.spentThisMonthCents,
        remainingTotalCents: overview.remainingTotalCents,
        envelopesOverBudget: overview.envelopesOverBudget,
        topEnvelopes: [...overview.envelopes]
          .sort((a, b) => b.fundedCents - a.fundedCents)
          .slice(0, 3)
          .map((e) => ({ name: e.name, availableCents: e.availableCents, spentCents: e.spentCents })),
      });
    }

    const actuals = await computeMonthActualsForUsers(ids, fixedByUser, env, monthStart);

    for (const uid of ids) {
      const setup = setupByUser.get(uid) ?? null;
      const act = actuals.get(uid) ?? { totalSpendCents: 0, daytodayActualCents: 0, lastTransactionAt: null };
      const status = computeBudgetSetupStatus({
        setup,
        daytodayActualCents:   act.daytodayActualCents,
        sinkingFundUpdatedAts: sinkingByUser.get(uid) ?? [],
        lastTransactionAt:     act.lastTransactionAt,
        zeroBasedCategoriesOverBudget:  zbByUser.get(uid)?.categoriesOverBudget ?? 0,
        fiftyThirtyTwentySpendByBucket: fttSpendByUser.get(uid),
        customBucketsOverTarget:        customOverByUser.get(uid) ?? 0,
        payYourselfFirstSpentCents:     pyfSpendByUser.get(uid),
        payYourselfFirstFlaggedCount:   pyfFlaggedByUser.get(uid),
        envelopesOverBudget:            envOverByUser.get(uid) ?? 0,
      });

      const summary: ClientBudgetSummaryResponse = {
        method:           setup?.budgetMethod ?? null,
        setupComplete:    !!setup?.completedAt,
        setupCompletedAt: setup?.completedAt ?? null,
        status,
      };
      if (setup?.budgetMethod === "plan_ahead") {
        const md = setup.methodData;
        const income = setup.monthlyIncomeCents;
        summary.planAhead = {
          fixedTotalCents:     md.fixed_total_cents,
          daytodayBudgetCents: md.daytoday_budget_cents,
          daytodayActualCents: act.daytodayActualCents,
          sinkingTotalCents:   md.sinking_total_cents,
          remainderCents: income !== null
            ? income - md.fixed_total_cents - md.daytoday_budget_cents - md.sinking_total_cents
            : null,
        };
      }
      if (setup?.budgetMethod === "zero_based") {
        summary.zeroBased = zbByUser.get(uid);
      }
      if (setup?.budgetMethod === "fifty_thirty_twenty") {
        summary.fiftyThirtyTwenty = fttByUser.get(uid);
      }
      if (setup?.budgetMethod === "custom") {
        summary.custom = customByUser.get(uid);
      }
      if (setup?.budgetMethod === "pay_yourself_first") {
        summary.payYourselfFirst = pyfByUser.get(uid);
      }
      if (setup?.budgetMethod === "envelope") {
        summary.envelope = envByUser.get(uid);
      }
      out.set(uid, { summary, lastTransactionAt: act.lastTransactionAt });
    }
  }
  return out;
}
