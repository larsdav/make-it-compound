/**
 * Shared PYF prompt context loader — setup + month activity + best-effort
 * transfer detection in one read, used by all four generators so the prompts
 * agree on the numbers.
 *
 * Prompt framing rules (specs/budget-methods.md): PYF summaries focus on
 * exactly three things — (1) did the savings transfer happen (the whole job
 * of the method; 'untrackable' is framed as unknown, never as missing),
 * (2) over/under against the ONE available-to-spend number, and (3) the
 * client's flagged transactions. No categories exist to report on.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { dbGetBudgetSetup, type BudgetSetupRow } from "@/lib/budget-methods/setup";
import {
  computePayYourselfFirstActivityForUsers,
  detectSavingsTransferForUsers,
  dbListOpenFlaggedTransactions,
  type OpenFlaggedTransaction,
  type PayYourselfFirstMonthActivity,
  type SavingsTransferDetection,
} from "@/lib/budget-methods/pay-yourself-first/setup";
import { monthStartUtc } from "@/lib/ai/summaries/shared/prompt-helpers";

export interface PyfContext {
  setup: BudgetSetupRow;
  activity: PayYourselfFirstMonthActivity;
  transfer: SavingsTransferDetection;
  flagged: OpenFlaggedTransaction[];
}

export async function loadPyfContext(
  env: CompoundEnv,
  userId: string,
): Promise<PyfContext | null> {
  const monthStart = monthStartUtc();
  const setup = await dbGetBudgetSetup(env.DB_CORE, userId);
  if (!setup || setup.budgetMethod !== "pay_yourself_first") return null;

  const [activityMap, transferMap, flagged] = await Promise.all([
    computePayYourselfFirstActivityForUsers([userId], env, monthStart),
    detectSavingsTransferForUsers(
      [userId], env, monthStart,
      new Map([[userId, setup.payYourselfFirstData.savings_target_cents]]),
    ),
    dbListOpenFlaggedTransactions(env, userId),
  ]);
  return {
    setup,
    activity: activityMap.get(userId) ?? { spentCents: 0, transactions: [], flaggedCount: 0 },
    transfer: transferMap.get(userId) ?? { status: "untrackable", detectedDate: null, detectedAmountCents: null },
    flagged,
  };
}

export function transferLine(transfer: SavingsTransferDetection, targetUsd: string): string {
  switch (transfer.status) {
    case "detected":
      return `Savings transfer of ${targetUsd} CONFIRMED${transfer.detectedDate ? ` on ${transfer.detectedDate}` : ""}`;
    case "not_detected":
      return `Savings transfer not recorded yet this month (best-effort detection — they may save to an unconnected account; never frame as confirmed missing)`;
    case "untrackable":
      return `Savings transfer status unknown (no savings account connected — cannot be tracked; never frame as missing)`;
  }
}
