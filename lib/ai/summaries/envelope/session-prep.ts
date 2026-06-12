/**
 * Envelope session prep — frames the client's month in ENVELOPE terms: which
 * envelopes are overdrawn (including the carry), which are carrying a
 * surplus, and where the strict negative-carry rule is biting. Prompt
 * template is method-versioned.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { dbGetBudgetSetup } from "@/lib/budget-methods/setup";
import {
  computeEnvelopeSpendForUsers,
  dbListEnvelopes,
  ensureEnvelopeMonth,
} from "@/lib/budget-methods/envelope/setup";
import { runSessionPrep } from "@/lib/ai/summaries/shared/session-prep-core";
import { fmtUsd, monthStartUtc } from "@/lib/ai/summaries/shared/prompt-helpers";
import type { SessionPrepArgs, SessionPrepData } from "@/lib/ai/summaries/shared/types";

export async function generate(
  env: CompoundEnv,
  args: SessionPrepArgs,
): Promise<SessionPrepData | null> {
  const monthStart = monthStartUtc();
  const [setup, envelopes, spendMap] = await Promise.all([
    dbGetBudgetSetup(env.DB_CORE, args.clientId),
    dbListEnvelopes(env.DB_CORE, args.clientId),
    computeEnvelopeSpendForUsers([args.clientId], env, monthStart),
  ]);
  const { rows: ledger } = await ensureEnvelopeMonth(env.DB_CORE, env, args.clientId, monthStart);
  const carryByEnvelope = new Map(ledger.map((r) => [r.envelopeId, r]));
  const spend = spendMap.get(args.clientId);

  let setupLines = "  - no budget setup on file";
  if (setup) {
    const rows = envelopes.map((e) => {
      const l = carryByEnvelope.get(e.id);
      const funded = l?.fundedCents ?? e.monthlyFundingCents;
      const carryIn = l?.carryInCents ?? 0;
      const spent = spend?.spentByEnvelope.get(e.id) ?? 0;
      const remaining = funded + carryIn - spent;
      const carryNote = carryIn !== 0 ? ` (carried ${carryIn > 0 ? "+" : ""}${fmtUsd(carryIn)} in)` : "";
      const status = remaining < 0 ? `OVERDRAWN by ${fmtUsd(-remaining)}` : `${fmtUsd(remaining)} left`;
      return `  - ${e.name}: ${fmtUsd(spent)} of ${fmtUsd(funded + carryIn)} available${carryNote} (${status})`;
    });
    setupLines = [
      `  - setup ${setup.completedAt ? "complete" : "in progress"}`,
      setup.monthlyIncomeCents !== null ? `  - take-home income: ${fmtUsd(setup.monthlyIncomeCents)}/mo` : null,
      `  - monthly funding across envelopes: ${fmtUsd(setup.envelopeData.funded_total_cents)}`,
      ...rows,
    ].filter((x): x is string => !!x).join("\n");
  }

  return runSessionPrep(env, args, {
    setupBlock: `Budget setup (envelope plan — monthly funding per envelope, unspent OR overspent balances carry into the next month):
${setupLines}`,
    styleBlock: `Output style for this client's budgeting framework:
- The headline frames the month in ENVELOPE terms — how many envelopes are overdrawn and which one leads, with the dollar delta (e.g. "has 2 envelopes overdrawn, led by Dining out (−$120)").
- Talking points list specific envelopes with dollar figures, and call out negative carries (an envelope that started the month in the hole) — that is the method's key discipline signal.
- Suggested questions focus on whether funding levels match real spending and whether an overdrawn envelope needs a bigger monthly amount or a habit change.
- Do NOT use vocabulary from other budgeting frameworks: no day-to-day/fixed/savings buckets, no needs/wants percentage targets, no "assign every dollar".`,
  });
}
