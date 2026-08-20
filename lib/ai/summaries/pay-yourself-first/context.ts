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
import { fmtUsd } from "@/lib/ai/summaries/shared/prompt-helpers";
import { dbGetBudgetSetup, type BudgetSetupRow } from "@/lib/budget-methods/setup";
import {
  householdPayYourselfFirstActivity,
  householdSavingsTransfer,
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

  // Household-aware: both spouses' spend + flags, and either may have made the
  // savings transfer against the shared target.
  const [activity, transfer, flagged] = await Promise.all([
    householdPayYourselfFirstActivity(env, userId, monthStart),
    householdSavingsTransfer(env, userId, monthStart, setup.payYourselfFirstData.savings_target_cents),
    dbListOpenFlaggedTransactions(env, userId),
  ]);
  return { setup, activity, transfer, flagged };
}

export function transferLine(transfer: SavingsTransferDetection, targetUsd: string): string {
  switch (transfer.status) {
    case "detected":
      return `Savings transfer of ${targetUsd} CONFIRMED${transfer.detectedDate ? ` on ${transfer.detectedDate}` : ""}`;
    case "partial":
      // FACT ONLY — the model must not editorialise a partial month as falling
      // short. Detection is best-effort, the month may not be over, and they
      // may save somewhere we cannot see.
      return `Savings so far this month: ${fmtUsd(transfer.savedCents)} of the ${targetUsd} target (partial — month may be in progress and detection is best-effort; state the figures, never frame as behind or missing)`;
    case "not_detected":
      return `Savings transfer not recorded yet this month (best-effort detection — they may save to an unconnected account; never frame as confirmed missing)`;
    case "untrackable":
      return `Savings transfer status unknown (no savings account connected — cannot be tracked; never frame as missing)`;
  }
}
