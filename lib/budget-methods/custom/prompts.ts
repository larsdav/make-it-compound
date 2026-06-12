/**
 * Workers AI prompt template for custom-method transaction→bucket mapping.
 *
 * Prompts are versioned PER METHOD (CLAUDE.md rule) — this file is the
 * custom method's template only. The key difference from the other methods:
 * the bucket list is FULLY DYNAMIC per coach/client — names, descriptions,
 * and example transactions all come from the client's template snapshot, so
 * the prompt must work for abstract names ("Joy fund"), short names, and
 * non-English names. Buckets without examples get no example line (the
 * categorizer raises their confidence threshold to compensate).
 */

export const CUSTOM_PROMPT_VERSION = 2;

export interface CustomPromptBucket {
  id: string;
  name: string;
  description: string | null;
  exampleTransactions: string[];
}

export interface CustomPromptTxn {
  id: string;
  merchant: string;
  amountCents: number;
}

/** Guided-JSON schema passed as response_format — bucket_id is constrained to
 *  the user's actual bucket ids (plus the "none" abstain sentinel, which the
 *  categorizer reads as unmapped) so decoding can't invent one. */
export function buildCustomResponseFormat(bucketIds: string[]) {
  return {
    type: "json_schema",
    json_schema: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id:         { type: "string" },
          bucket_id:  { type: "string", enum: [...bucketIds, "none"] },
          confidence: { type: "number" },
        },
        required: ["id", "bucket_id", "confidence"],
      },
    },
  } as const;
}

export function buildCustomMappingPrompt(
  batch: CustomPromptTxn[],
  buckets: CustomPromptBucket[],
): string {
  const bucketLines = buckets
    .map((b) => {
      const parts = [`${b.id} | ${b.name}`];
      if (b.description) parts.push(`   what it covers: ${b.description}`);
      if (b.exampleTransactions.length > 0) {
        parts.push(`   example transactions: ${b.exampleTransactions.join("; ")}`);
      }
      return parts.join("\n");
    })
    .join("\n");
  const txnLines = batch
    .map((t) => `${t.id} | ${t.merchant} | $${(t.amountCents / 100).toFixed(2)}`)
    .join("\n");

  return `Sort each spending transaction into one of the user's budget buckets, or into none. The buckets were defined by the user's financial coach — their names may be unusual or abstract. Judge each transaction against the bucket's name, its "what it covers" description, and its example transactions. If a bucket has no description or examples, match on the name alone and lower your confidence.

The user's buckets (bucket_id | name):
${bucketLines}

For each transaction output one JSON object:
{"id":"<transaction id>","bucket_id":"<bucket_id from the list, or none>","confidence":<0.0-1.0>}

If a transaction does not clearly belong to one of the buckets above, output "bucket_id":"none" — NEVER force it into the closest bucket. Bank or credit-card payments, transfers, and anything unrelated to every bucket are "none". confidence is YOUR certainty the bucket is right: 0.9+ for an obvious match (a merchant listed in the bucket's examples), 0.5 or lower when you are guessing or the bucket's purpose is unclear. Use ONLY bucket_id values from the list above or "none". Wrap the whole output in a JSON array. No prose.

Transactions (id | merchant | amount):
${txnLines}`;
}
