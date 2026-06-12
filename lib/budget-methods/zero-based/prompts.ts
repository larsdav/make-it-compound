/**
 * Workers AI prompt template for zero-based transaction→category mapping.
 *
 * Prompts are versioned PER METHOD (CLAUDE.md rule) — this file is the
 * zero-based method's template only. Other methods get their own prompt
 * files; never fold them into one mega-prompt that branches inside.
 *
 * The model picks from the USER'S zero_based_categories (id + name + group),
 * not a hardcoded taxonomy, and returns a numeric confidence per row. The
 * caller discards anything below CONFIDENCE_THRESHOLD.
 */

export const ZERO_BASED_PROMPT_VERSION = 2;

export interface ZeroBasedPromptCategory {
  id: string;
  name: string;
  group: string;
}

export interface ZeroBasedPromptTxn {
  id: string;
  merchant: string;
  amountCents: number;
}

/** Guided-JSON schema passed as response_format — constrains decoding to a
 *  valid array so prose/truncation can't break parsing (same fix as
 *  lib/ai/categorize.ts). */
export const ZERO_BASED_RESPONSE_FORMAT = {
  type: "json_schema",
  json_schema: {
    type: "array",
    items: {
      type: "object",
      properties: {
        id:          { type: "string" },
        category_id: { type: "string" },
        confidence:  { type: "number" },
      },
      required: ["id", "category_id", "confidence"],
    },
  },
} as const;

export function buildZeroBasedMappingPrompt(
  batch: ZeroBasedPromptTxn[],
  categories: ZeroBasedPromptCategory[],
): string {
  const catLines = categories
    .map((c) => `${c.id} | ${c.group} > ${c.name}`)
    .join("\n");
  const txnLines = batch
    .map((t) => `${t.id} | ${t.merchant} | $${(t.amountCents / 100).toFixed(2)}`)
    .join("\n");

  return `Match each spending transaction to the single best budget category from the user's list, or to none.

Categories (category_id | group > name):
${catLines}

For each transaction output one JSON object:
{"id":"<transaction id>","category_id":"<category_id from the list, or none>","confidence":<0.0-1.0>}

If a transaction does not clearly belong to one of the categories above, output "category_id":"none" — NEVER force it into the closest category. Bank or credit-card payments, transfers, and anything unrelated to every category name are "none". confidence is YOUR certainty the category is right: 0.9+ for an obvious match (a grocery store to Groceries), 0.5 or lower when you are guessing. Use ONLY category_id values from the list above or "none". Wrap the whole output in a JSON array. No prose.

Transactions (id | merchant | amount):
${txnLines}`;
}
