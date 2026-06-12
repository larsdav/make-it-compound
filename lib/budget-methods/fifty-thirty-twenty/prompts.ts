/**
 * Workers AI prompt template for 50/30/20 transaction→bucket mapping.
 *
 * Prompts are versioned PER METHOD (CLAUDE.md rule) — this file is the
 * 50/30/20 method's template only. Other methods get their own prompt files;
 * never fold them into one mega-prompt that branches inside.
 *
 * The model picks one of the three fixed buckets (needs / wants / savings)
 * and optionally a category_id from the USER'S example-category list, with a
 * numeric confidence per row. The caller discards anything below
 * CONFIDENCE_THRESHOLD; an unknown category_id degrades to bucket-only.
 */

export const FIFTY_THIRTY_TWENTY_PROMPT_VERSION = 1;

export interface FiftyThirtyTwentyPromptCategory {
  id: string;
  bucket: string;
  name: string;
}

export interface FiftyThirtyTwentyPromptTxn {
  id: string;
  merchant: string;
  amountCents: number;
}

/** Guided-JSON schema passed as response_format — constrains decoding to a
 *  valid array so prose/truncation can't break parsing (same fix as
 *  lib/ai/categorize.ts). */
export const FIFTY_THIRTY_TWENTY_RESPONSE_FORMAT = {
  type: "json_schema",
  json_schema: {
    type: "array",
    items: {
      type: "object",
      properties: {
        id:          { type: "string" },
        bucket:      { type: "string", enum: ["needs", "wants", "savings"] },
        category_id: { type: "string" },
        confidence:  { type: "number" },
      },
      required: ["id", "bucket", "confidence"],
    },
  },
} as const;

export function buildFiftyThirtyTwentyMappingPrompt(
  batch: FiftyThirtyTwentyPromptTxn[],
  categories: FiftyThirtyTwentyPromptCategory[],
): string {
  const catLines = categories
    .map((c) => `${c.id} | ${c.bucket} > ${c.name}`)
    .join("\n") || "(none — assign buckets only)";
  const txnLines = batch
    .map((t) => `${t.id} | ${t.merchant} | $${(t.amountCents / 100).toFixed(2)}`)
    .join("\n");

  return `Sort each spending transaction into one of three budget buckets:
- needs: essentials — housing, utilities, groceries, transportation, insurance, minimum debt payments
- wants: non-essentials — dining out, entertainment, hobbies, subscriptions, shopping, travel
- savings: money toward the future — emergency fund, retirement, investing, extra debt payments

The user's own example categories (category_id | bucket > name):
${catLines}

For each transaction output one JSON object:
{"id":"<transaction id>","bucket":"needs|wants|savings","category_id":"<category_id from the list, omit if none fits>","confidence":<0.0-1.0>}

confidence is YOUR certainty the bucket is right: 0.9+ for an obvious match (a grocery store to needs), 0.5 or lower when you are guessing. Use ONLY bucket values needs, wants, or savings and ONLY category_id values from the list above. Wrap the whole output in a JSON array. No prose.

Transactions (id | merchant | amount):
${txnLines}`;
}
