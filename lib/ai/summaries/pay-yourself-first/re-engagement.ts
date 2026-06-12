/**
 * PYF re-engagement email copy — the hook is the savings transfer (the one
 * habit the method asks for): still set, recorded or not yet this month.
 * Framing stays best-effort ("hasn't gone out yet" / "worth a quick check"),
 * never accusatory — detection can miss a transfer to an unconnected account.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { extractJsonObject, fmtUsd, runFastModel } from "@/lib/ai/summaries/shared/prompt-helpers";
import type { ReengagementCopy } from "@/lib/ai/summaries/shared/types";
import { loadPyfContext, transferLine } from "./context";

const FALLBACK: ReengagementCopy = {
  subject:      "Did your savings transfer go out this month?",
  previewText:  "Your savings target is still set — worth a quick check",
  bodyHeadline: "Pay yourself first, then the rest is yours",
};

export async function generate(
  env: CompoundEnv,
  userId: string,
): Promise<ReengagementCopy> {
  const ctx = await loadPyfContext(env, userId);
  if (!ctx) return FALLBACK;
  const md = ctx.setup.payYourselfFirstData;

  const dayOfMonth = new Date().getUTCDate();
  const lines = [
    `Savings target: ${fmtUsd(md.savings_target_cents)}/mo (still set)`,
    transferLine(ctx.transfer, fmtUsd(md.savings_target_cents)),
    `Day of month: ${dayOfMonth}`,
    `Spent ${fmtUsd(ctx.activity.spentCents)} of ${fmtUsd(md.available_to_spend_cents)} available to spend`,
  ];

  const prompt =
`Generate a re-engagement email for a budgeting app user who hasn't logged in recently. They use a pay-yourself-first approach: one savings transfer first, then the rest is theirs to spend — no categories, no tracking. The hook is the savings transfer: if it isn't recorded yet, gently suggest a quick check (e.g. "your transfer hasn't gone out yet this month — worth a quick check"); if it IS recorded, celebrate the habit. Never accuse them of skipping it — detection is best-effort. Address the reader directly in the second person ("you"/"your") in all copy — never the third person. Do not mention categories, envelopes, or buckets.

User's snapshot (month to date):
${lines.join("\n")}

Return JSON ONLY (no prose):
{"subject": "max 9 words, no emoji, specific", "previewText": "max 12 words", "bodyHeadline": "max 12 words"}`;

  const text = await runFastModel(env, "reengage", prompt, 120, 60 * 60 * 24 * 7);
  const parsed = extractJsonObject(text) as Partial<ReengagementCopy> | null;
  if (!parsed) return FALLBACK;
  return {
    subject:      parsed.subject?.trim()      || FALLBACK.subject,
    previewText:  parsed.previewText?.trim()  || FALLBACK.previewText,
    bodyHeadline: parsed.bodyHeadline?.trim() || FALLBACK.bodyHeadline,
  };
}
