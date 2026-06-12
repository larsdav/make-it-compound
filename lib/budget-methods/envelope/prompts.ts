/**
 * Workers AI prompt template for envelope transaction→envelope mapping.
 *
 * Prompts are versioned PER METHOD (CLAUDE.md rule) — this file is the
 * envelope method's template only; never fold methods into one mega-prompt.
 *
 * The model picks from the USER'S active envelope_buckets (id + name), not a
 * hardcoded taxonomy, and returns a numeric confidence per row. The caller
 * discards anything below CONFIDENCE_THRESHOLD.
 */

export const ENVELOPE_PROMPT_VERSION = 2;

export interface EnvelopePromptBucket {
  id: string;
  name: string;
}

export interface EnvelopePromptTxn {
  id: string;
  merchant: string;
  amountCents: number;
}

/** Guided-JSON schema passed as response_format — constrains decoding to a
 *  valid array so prose/truncation can't break parsing (same fix as
 *  lib/ai/categorize.ts). */
export const ENVELOPE_RESPONSE_FORMAT = {
  type: "json_schema",
  json_schema: {
    type: "array",
    items: {
      type: "object",
      properties: {
        id:          { type: "string" },
        envelope_id: { type: "string" },
        confidence:  { type: "number" },
      },
      required: ["id", "envelope_id", "confidence"],
    },
  },
} as const;

export function buildEnvelopeMappingPrompt(
  batch: EnvelopePromptTxn[],
  envelopes: EnvelopePromptBucket[],
): string {
  const envLines = envelopes
    .map((e) => `${e.id} | ${e.name}`)
    .join("\n");
  const txnLines = batch
    .map((t) => `${t.id} | ${t.merchant} | $${(t.amountCents / 100).toFixed(2)}`)
    .join("\n");

  return `Match each spending transaction to the single best spending envelope from the user's list, or to none. Envelopes are spending-limit buckets the user funds monthly (like cash envelopes). The user's envelopes usually cover only PART of their spending — expect MANY transactions to belong to no envelope at all.

Envelopes (envelope_id | name):
${envLines}

For each transaction output one JSON object:
{"id":"<transaction id>","envelope_id":"<envelope_id from the list, or none>","confidence":<0.0-1.0>}

If a transaction does not clearly belong to one of the envelopes above, output "envelope_id":"none" — NEVER force it into the closest envelope. Bank or credit-card payments, transfers, insurance, government fees, and anything unrelated to every envelope name are "none". confidence is YOUR certainty the envelope is right: 0.9+ for an obvious match (a grocery store to Groceries), 0.5 or lower when you are guessing. Use ONLY envelope_id values from the list above or "none". Wrap the whole output in a JSON array. No prose.

Transactions (id | merchant | amount):
${txnLines}`;
}
