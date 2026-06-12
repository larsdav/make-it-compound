/**
 * PYF session prep — frames the client's month around the three things that
 * matter in this method: the savings transfer (the whole job), the one
 * available-to-spend number, and the transactions the client flagged for
 * review (the coach's agenda items). When the client has been on PYF 60+
 * days with the transfer detected two months running, the prompt carries the
 * graduation cue so the prep suggests introducing a more structured method.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { detectSavingsTransferForUsers } from "@/lib/budget-methods/pay-yourself-first/setup";
import { runSessionPrep } from "@/lib/ai/summaries/shared/session-prep-core";
import { fmtUsd } from "@/lib/ai/summaries/shared/prompt-helpers";
import type { SessionPrepArgs, SessionPrepData } from "@/lib/ai/summaries/shared/types";
import { loadPyfContext, transferLine } from "./context";

const UPGRADE_CUE_AFTER_DAYS = 60;

export async function generate(
  env: CompoundEnv,
  args: SessionPrepArgs,
): Promise<SessionPrepData | null> {
  const ctx = await loadPyfContext(env, args.clientId);

  let setupLines = "  - no budget setup on file";
  let cueBlock = "";
  if (ctx) {
    const md = ctx.setup.payYourselfFirstData;
    const income = ctx.setup.monthlyIncomeCents;
    const flaggedRows = ctx.flagged.slice(0, 5).map(
      (f) => `  - FLAGGED by the client to discuss: ${fmtUsd(f.amountCents)} at ${f.merchant} on ${f.date}`,
    );
    setupLines = [
      `  - setup ${ctx.setup.completedAt ? "complete" : "in progress"}`,
      income !== null ? `  - take-home income: ${fmtUsd(income)}/mo` : null,
      `  - savings target: ${fmtUsd(md.savings_target_cents)}/mo (${md.savings_target_type === "percentage" ? `${md.savings_target_value}% of income` : "fixed amount"})`,
      `  - ${transferLine(ctx.transfer, fmtUsd(md.savings_target_cents))}`,
      `  - spent ${fmtUsd(ctx.activity.spentCents)} of ${fmtUsd(md.available_to_spend_cents)} available to spend this month`,
      ...flaggedRows,
    ].filter((x): x is string => !!x).join("\n");

    // Graduation cue: 60+ days on the method AND the transfer detected this
    // month and last — the on-ramp may have done its job.
    const ageMs = Date.now() - Date.parse(ctx.setup.createdAt);
    if (
      !!ctx.setup.completedAt &&
      Number.isFinite(ageMs) &&
      ageMs >= UPGRADE_CUE_AFTER_DAYS * 86_400_000 &&
      ctx.transfer.status === "detected"
    ) {
      const prevMonthStart = (() => {
        const now = new Date();
        return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 10);
      })();
      const prev = await detectSavingsTransferForUsers(
        [args.clientId], env, prevMonthStart,
        new Map([[args.clientId, md.savings_target_cents]]),
      );
      if (prev.get(args.clientId)?.status === "detected") {
        cueBlock = `
COACHING CUE: this client has saved consistently for 2+ months on Pay Yourself First. Include one talking point suggesting this may be a good time to introduce a more structured budgeting method.`;
      }
    }
  }

  return runSessionPrep(env, args, {
    setupBlock: `Budget setup (pay-yourself-first — a fixed savings transfer comes out first; everything else is one "available to spend" amount with NO categories and NO tracking):
${setupLines}${cueBlock}`,
    styleBlock: `Output style for this client's budgeting framework:
- The headline ALWAYS acknowledges whether the savings transfer happened — that is the whole job of this method. An undetected transfer is "not recorded yet" or "status unknown", NEVER "missed" or "skipped" (detection is best-effort; they may save to an unconnected account).
- Talking points reference the one available-to-spend number (spent vs available, pace through the month) and EVERY transaction the client flagged — flagged items are the client's own agenda.
- Suggested questions explore where the savings are going and whether flagged purchases are recurring needs worth planning for.
- Do NOT use vocabulary from other budgeting frameworks: no categories, no envelopes, no needs/wants/savings splits, no "give every dollar a job", no day-to-day/fixed/sinking-fund buckets.`,
  });
}
