/**
 * Envelope re-engagement email copy — references the envelopes that moved
 * (or overdrew) while the user was away, the thing an envelope budgeter
 * actually comes back to check.
 */

import type { CompoundEnv } from "@/lib/db/env";
import {
  computeEnvelopeSpendForUsers,
  dbListEnvelopes,
  ensureEnvelopeMonth,
} from "@/lib/budget-methods/envelope/setup";
import { extractJsonObject, fmtUsd, monthStartUtc, runFastModel } from "@/lib/ai/summaries/shared/prompt-helpers";
import type { ReengagementCopy } from "@/lib/ai/summaries/shared/types";

const FALLBACK: ReengagementCopy = {
  subject:      "Your envelopes have new activity",
  previewText:  "See where your envelope balances landed while you were away",
  bodyHeadline: "Your envelope balances have moved",
};

export async function generate(
  env: CompoundEnv,
  userId: string,
): Promise<ReengagementCopy> {
  const monthStart = monthStartUtc();
  const [envelopes, spendMap] = await Promise.all([
    dbListEnvelopes(env.DB_CORE, userId),
    computeEnvelopeSpendForUsers([userId], env, monthStart),
  ]);
  if (envelopes.length === 0) return FALLBACK;
  const { rows: ledger } = await ensureEnvelopeMonth(env.DB_CORE, env, userId, monthStart);
  const carryByEnvelope = new Map(ledger.map((r) => [r.envelopeId, r]));
  const spend = spendMap.get(userId);

  const overdrawn = envelopes
    .map((e) => {
      const l = carryByEnvelope.get(e.id);
      const available = (l?.fundedCents ?? e.monthlyFundingCents) + (l?.carryInCents ?? 0);
      return { name: e.name, delta: (spend?.spentByEnvelope.get(e.id) ?? 0) - available };
    })
    .filter((e) => e.delta > 0)
    .sort((a, b) => b.delta - a.delta)
    .slice(0, 3);
  const unmappedCount = spend?.unmapped.length ?? 0;

  const lines = [
    overdrawn.length > 0
      ? `Envelopes overdrawn: ${overdrawn.map((e) => `${e.name} (−${fmtUsd(e.delta)})`).join(", ")}`
      : "All envelopes still have money in them this month",
    unmappedCount > 0 ? `${unmappedCount} transactions are waiting for an envelope` : null,
  ].filter((x): x is string => !!x);

  const prompt =
`Generate a re-engagement email for a budgeting app user who hasn't logged in recently. They budget with envelopes (a monthly amount per envelope; leftover or overspent balances carry into next month) — reference the envelope balances that need their attention so it feels personal. Address the reader directly in the second person ("you"/"your") in all copy — never the third person.

User's budget snapshot:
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
