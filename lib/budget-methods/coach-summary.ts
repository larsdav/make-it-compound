/**
 * Per-client budget-method rollups for the coach roster — shared by the web
 * coach dashboard (app/(coach)/coach/page.tsx) and the REST mirror
 * (lib/coach/roster.ts) so the two surfaces can't drift.
 *
 * Three core reads + two ledger reads per chunk of 10 clients, mirroring the
 * roster's existing chunked-enrichment shape (D1 100-bound-param limit).
 */

import type { CompoundEnv } from "@/lib/db/env";
import type { ClientBudgetSummaryResponse, ClientZeroBasedSummaryResponse } from "@/schemas/api/responses";
import {
  computeBudgetSetupStatus,
  computeMonthActualsForUsers,
  parseMethodData,
  parseZeroBasedMethodData,
  type BudgetSetupRow,
} from "@/lib/budget-methods/setup";
import { computeZeroBasedSpendForUsers } from "@/lib/budget-methods/zero-based/setup";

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

    const [setups, fixedBills, sinking] = await Promise.all([
      env.DB_CORE
        .prepare(
          `SELECT id, user_id, budget_method, setup_version, monthly_income_cents,
                  method_data, completed_at, created_at, updated_at
           FROM budget_setup WHERE user_id IN (${ph})`,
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

    const setupByUser = new Map<string, BudgetSetupRow>();
    for (const r of setups.results ?? []) {
      setupByUser.set(r.user_id, {
        id:                 r.id,
        userId:             r.user_id,
        budgetMethod:       r.budget_method,
        setupVersion:       r.setup_version,
        monthlyIncomeCents: r.monthly_income_cents,
        methodData:         parseMethodData(r.method_data),
        zeroBasedData:      parseZeroBasedMethodData(r.method_data),
        completedAt:        r.completed_at,
        createdAt:          r.created_at,
        updatedAt:          r.updated_at,
      });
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

    const actuals = await computeMonthActualsForUsers(ids, fixedByUser, env, monthStart);

    for (const uid of ids) {
      const setup = setupByUser.get(uid) ?? null;
      const act = actuals.get(uid) ?? { totalSpendCents: 0, daytodayActualCents: 0, lastTransactionAt: null };
      const status = computeBudgetSetupStatus({
        setup,
        daytodayActualCents:   act.daytodayActualCents,
        sinkingFundUpdatedAts: sinkingByUser.get(uid) ?? [],
        lastTransactionAt:     act.lastTransactionAt,
        zeroBasedCategoriesOverBudget: zbByUser.get(uid)?.categoriesOverBudget ?? 0,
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
      out.set(uid, { summary, lastTransactionAt: act.lastTransactionAt });
    }
  }
  return out;
}
