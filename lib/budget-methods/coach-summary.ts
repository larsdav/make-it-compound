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
  type MonthActuals,
} from "@/lib/budget-methods/setup";
import { computeZeroBasedSpendForUsers, mergeZeroBasedSpend } from "@/lib/budget-methods/zero-based/setup";
import { computeFiftyThirtyTwentySpendForUsers, mergeFiftyThirtyTwentySpend } from "@/lib/budget-methods/fifty-thirty-twenty/setup";
import { buildCustomMonthSummariesForClients } from "@/lib/budget-methods/custom/summary";
import {
  computePayYourselfFirstActivityForUsers,
  mergePayYourselfFirstActivity,
  detectSavingsTransferForUsers,
} from "@/lib/budget-methods/pay-yourself-first/setup";
import { buildEnvelopeMonthOverviewsForClients } from "@/lib/budget-methods/envelope/setup";
import { applyProfileTakeHome, resolveProfileTakeHomeForUsers } from "@/lib/budget-methods/income";
import { getHouseholdMembersForUsers } from "@/lib/household";
import { FIFTY_THIRTY_TWENTY_BUCKETS, type FiftyThirtyTwentyBucket } from "@/lib/budget-methods/types";

const CHUNK = 10;
// Household expansion can ~2× the user set per chunk; the per-method spend
// queries bind userIds + monthStart + the household exclusion-category ids
// (~4 per member), so cap each spend read at 12 members to stay under D1's
// 100-bound-param limit.
const SPEND_CHUNK = 12;

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Run a per-method spend helper over a household-expanded member set, chunked
 *  to respect the D1 bound-param limit, and flatten the per-member maps. */
async function computeSpendChunked<T>(
  memberIds: string[],
  fn: (chunkIds: string[]) => Promise<Map<string, T>>,
): Promise<Map<string, T>> {
  const out = new Map<string, T>();
  for (const c of chunk(memberIds, SPEND_CHUNK)) {
    for (const [k, v] of await fn(c)) out.set(k, v);
  }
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

  // Chunks are independent (disjoint client ids, each writes only its own
  // keys into `out`) — fan them out instead of paying one round of D1
  // latency per 10 clients serially. A 300-client roster is 30 chunks; the
  // old sequential `for` awaited each chunk's whole multi-method build
  // before starting the next one.
  await Promise.all(chunk(clientIds, CHUNK).map(async (ids) => {
    const ph = ids.map(() => "?").join(",");

    // Household expansion (Gap 2): each client's spend spans their household, so
    // a partner's own-account transactions count toward the client's shared
    // budget. Setups/sinking/income stay client-keyed (the owner's); fixed
    // bills + every spend read expand to the household member set.
    const membersByClient = await getHouseholdMembersForUsers(ids, env);
    const householdOf = (uid: string): string[] => membersByClient.get(uid) ?? [uid];
    const allExpanded = [...new Set(ids.flatMap(householdOf))];
    const expandedPh = allExpanded.map(() => "?").join(",");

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
        .prepare(`SELECT user_id, merchant_name FROM fixed_bills WHERE user_id IN (${expandedPh})`)
        .bind(...allExpanded)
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
      // Categories belong to the client (owner); spend spans their household.
      // Soft-deleted categories (migration 0094) are excluded like every
      // other read of this table — a client's deleted category must not
      // inflate the roster's category count or over-budget flags.
      const zbExpanded = [...new Set(zbUserIds.flatMap(householdOf))];
      const [zbCategories, zbSpendByMember] = await Promise.all([
        env.DB_CORE
          .prepare(
            `SELECT user_id, id, name, category_group, monthly_budget_cents
             FROM zero_based_categories WHERE user_id IN (${zbPh}) AND deleted_at IS NULL`,
          )
          .bind(...zbUserIds)
          .all<{ user_id: string; id: string; name: string; category_group: string; monthly_budget_cents: number }>(),
        computeSpendChunked(zbExpanded, (c) => computeZeroBasedSpendForUsers(c, env, monthStart)),
      ]);
      const catsByUser = new Map<string, Array<{ id: string; name: string; group: string; budgetCents: number }>>();
      for (const c of zbCategories.results ?? []) {
        const list = catsByUser.get(c.user_id) ?? [];
        list.push({ id: c.id, name: c.name, group: c.category_group, budgetCents: c.monthly_budget_cents });
        catsByUser.set(c.user_id, list);
      }
      for (const uid of zbUserIds) {
        const cats = catsByUser.get(uid) ?? [];
        // Merge the client's household members' spend into the owner's buckets.
        const spent = mergeZeroBasedSpend(
          householdOf(uid).map((m) => zbSpendByMember.get(m)).filter((s): s is NonNullable<typeof s> => !!s),
        ).spentByCategory;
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
      const fttExpanded = [...new Set(fttUserIds.flatMap(householdOf))];
      const fttSpendByMember = await computeSpendChunked(
        fttExpanded, (c) => computeFiftyThirtyTwentySpendForUsers(c, env, monthStart),
      );
      for (const uid of fttUserIds) {
        const setup = setupByUser.get(uid)!;
        const md = setup.fiftyThirtyTwentyData;
        const income = setup.monthlyIncomeCents;
        // Merge the client's household members' per-bucket spend.
        const spent = mergeFiftyThirtyTwentySpend(
          householdOf(uid).map((m) => fttSpendByMember.get(m)).filter((s): s is NonNullable<typeof s> => !!s),
        ).spentByBucket;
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
    // the same shared month-summary the client dashboard renders from,
    // batched across the whole sub-chunk via IN-queries (custom/summary.ts's
    // buildCustomMonthSummariesForClients) instead of one
    // buildCustomMonthSummary call per client (each ~5-7 D1 ops) — the
    // 2026-07-10 perf fix. setupByUser/householdOf are already resolved
    // above, so the batched builder reuses them instead of re-fetching.
    const customUserIds = ids.filter((uid) => setupByUser.get(uid)?.budgetMethod === "custom");
    const customByUser = new Map<string, ClientCustomSummaryResponse>();
    const customOverByUser = new Map<string, number>();
    const customSummaries = await buildCustomMonthSummariesForClients(
      env, customUserIds, monthStart, setupByUser, householdOf,
    );
    for (const [uid, s] of customSummaries) {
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
      const pyfExpanded = [...new Set(pyfUserIds.flatMap(householdOf))];
      // Each member checks against THEIR client's (shared) savings target.
      const targetMap = new Map<string, number>();
      for (const uid of pyfUserIds) {
        const target = setupByUser.get(uid)!.payYourselfFirstData.savings_target_cents;
        for (const m of householdOf(uid)) targetMap.set(m, target);
      }
      const [activityByMember, transferByMember] = await Promise.all([
        computeSpendChunked(pyfExpanded, (c) => computePayYourselfFirstActivityForUsers(c, env, monthStart)),
        computeSpendChunked(pyfExpanded, (c) => detectSavingsTransferForUsers(c, env, monthStart, targetMap)),
      ]);
      for (const uid of pyfUserIds) {
        const setup = setupByUser.get(uid)!;
        const md = setup.payYourselfFirstData;
        const income = setup.monthlyIncomeCents;
        const members = householdOf(uid);
        // Merge the household: spend + flags summed, transfer detected if ANY
        // member made it.
        const activity = mergePayYourselfFirstActivity(
          members.map((m) => activityByMember.get(m)).filter((a): a is NonNullable<typeof a> => !!a),
        );
        const transferDetected = members.some((m) => transferByMember.get(m)?.status === "detected");
        pyfSpendByUser.set(uid, activity.spentCents);
        pyfFlaggedByUser.set(uid, activity.flaggedCount);
        pyfByUser.set(uid, {
          monthlyIncomeCents:    income,
          savingsTargetCents:    md.savings_target_cents,
          savingsTargetPct: income !== null && income > 0
            ? Math.round((md.savings_target_cents / income) * 100)
            : null,
          availableToSpendCents:    md.available_to_spend_cents,
          spentThisMonthCents:      activity.spentCents,
          savingsTransferDetected:  transferDetected,
          flaggedTransactionsCount: activity.flaggedCount,
        });
      }
    }

    // Envelope enrichment for the chunk's envelope clients only. Balances are
    // DERIVED live via the same builder the contract requires of every
    // envelope surface (never persisted). READ-ONLY (2026-07-10 perf fix):
    // the coach roster projects the would-be-rolled values without writing
    // envelope_ledger (see projectEnvelopeMonth in envelope/setup.ts) — a
    // coach's GET must not mutate a client's carry ledger. Batched across the
    // whole sub-chunk via IN-queries (buildEnvelopeMonthOverviewsForClients)
    // instead of one buildEnvelopeMonthOverview call per client (each
    // ~7-9 D1 ops).
    const envUserIds = ids.filter((uid) => setupByUser.get(uid)?.budgetMethod === "envelope");
    const envByUser = new Map<string, ClientEnvelopeSummaryResponse>();
    const envOverByUser = new Map<string, number>();
    const envOverviews = await buildEnvelopeMonthOverviewsForClients(env, envUserIds, monthStart, householdOf);
    for (const [uid, overview] of envOverviews) {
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

    // Plan-ahead actuals (also the day-to-day signal for every method's status)
    // span the household — fixedByUser already carries both spouses' fixed
    // bills, so each member's day-to-day subtracts their own fixed merchants.
    const actualsByMember = await computeSpendChunked(
      allExpanded, (c) => computeMonthActualsForUsers(c, fixedByUser, env, monthStart),
    );
    const mergeActuals = (members: string[]): MonthActuals => {
      let totalSpendCents = 0;
      let daytodayActualCents = 0;
      let lastTransactionAt: string | null = null;
      for (const m of members) {
        const a = actualsByMember.get(m);
        if (!a) continue;
        totalSpendCents += a.totalSpendCents;
        daytodayActualCents += a.daytodayActualCents;
        if (a.lastTransactionAt && (!lastTransactionAt || a.lastTransactionAt > lastTransactionAt)) {
          lastTransactionAt = a.lastTransactionAt;
        }
      }
      return { totalSpendCents, daytodayActualCents, lastTransactionAt };
    };

    for (const uid of ids) {
      const setup = setupByUser.get(uid) ?? null;
      const act = mergeActuals(householdOf(uid));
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
  }));
  return out;
}
