/**
 * useBudgetMethod — the one way mobile components learn the user's budget
 * method. Backed by GET /api/budget-method (the same resolved answer the web
 * settings card renders: coach override → own setup → coach default), so no
 * component ever hardcodes a method string or queries setup state another way.
 *
 * Foreground refetch: a method can change on the web while the app is open
 * (or a coach can reset it) — the dashboard must re-render on return. A
 * single module-level AppState listener invalidates the query on foreground
 * with the data marked stale, so every mounted consumer refreshes together.
 */

import { AppState } from "react-native";
import { useQuery } from "@tanstack/react-query";
import type { BudgetMethodWire } from "@compound/shared";
import { api } from "../lib/api";
import { queryClient } from "../lib/queryClient";
import { queryKeys } from "../constants/queryKeys";

const STALE_MS = 5 * 60 * 1000;

let foregroundListenerInstalled = false;
function installForegroundListener(): void {
  if (foregroundListenerInstalled) return;
  foregroundListenerInstalled = true;
  AppState.addEventListener("change", (state) => {
    if (state !== "active") return;
    // Two guards (2026-07-28 duplicate-fetch finding — this listener was the
    // source of the ×3 launch waves):
    //  1. iOS fires several synthetic 'active' transitions during one
    //     launch/unlock, so only invalidate when the data is actually stale.
    //  2. This key is the PREFIX of every budget-method query — a bare
    //     invalidate refetched the whole mounted subtree (settings + the
    //     method section's summary) on every transition. `exact` scopes it
    //     to the resolved-method settings; a real method change swaps the
    //     dashboard section, whose fresh mount fetches its own summary.
    const qs = queryClient.getQueryState(queryKeys.budgetMethod.settings);
    if (qs?.dataUpdatedAt && Date.now() - qs.dataUpdatedAt < STALE_MS) return;
    void queryClient.invalidateQueries({ queryKey: queryKeys.budgetMethod.settings, exact: true });
  });
}

export interface BudgetMethodState {
  /** Resolved method — null when the user has never picked one. */
  method: BudgetMethodWire | null;
  /** Methodology-neutral display name ("Three buckets", …). */
  methodName: string | null;
  isSetupComplete: boolean;
  /** False = the coach manages the method (no self-serve change UI). */
  allowClientChoice: boolean;
  coachName: string | null;
  /** Household partner view (Gap 2): the caller follows the owner's budget. */
  isSharedBudget: boolean;
  sharedBudgetOwnerName: string | null;
  /** Expected monthly income from the active setup (method bands). Null on
   *  older servers (field is optional on the wire). */
  monthlyIncomeCents: number | null;
  /** Plan-ahead (three buckets) plan totals — only when the resolved method
   *  is plan_ahead with a completed setup. */
  planAhead: {
    fixedTotalCents: number;
    daytodayBudgetCents: number;
    sinkingTotalCents: number;
  } | null;
  /** PYF savings target — only when the resolved method is
   *  pay_yourself_first with a completed setup (goals-screen tie-in). */
  payYourselfFirst: { savingsTargetCents: number } | null;
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
}

export function useBudgetMethod(): BudgetMethodState {
  installForegroundListener();

  const query = useQuery({
    queryKey: queryKeys.budgetMethod.settings,
    queryFn: api.budgetMethod.settings,
    staleTime: STALE_MS,
  });

  return {
    method: query.data?.method ?? null,
    methodName: query.data?.methodName ?? null,
    isSetupComplete: Boolean(query.data?.setupCompletedAt),
    allowClientChoice: query.data?.allowClientChoice ?? false,
    coachName: query.data?.coachName ?? null,
    isSharedBudget: query.data?.isSharedBudget ?? false,
    sharedBudgetOwnerName: query.data?.sharedBudgetOwnerName ?? null,
    monthlyIncomeCents: query.data?.monthlyIncomeCents ?? null,
    planAhead: query.data?.planAhead ?? null,
    payYourselfFirst: query.data?.payYourselfFirst ?? null,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: () => void query.refetch(),
  };
}
