/**
 * Workers AI transaction categorization.
 *
 * Runs in the Plaid Queue consumer AFTER webhook signature validation and
 * BEFORE the D1 upsert. Plaid's `personal_finance_category.primary` is
 * passed in as `plaidCategoryHint` to improve accuracy without paying for
 * Plaid Enrich.
 *
 * Privacy: financial transaction data stays inside Cloudflare's network —
 * Workers AI does not log requests by default.
 */

import type { CompoundEnv } from "@/lib/db/env";

export const BUDGET_CATEGORIES = [
  "Housing", "Food & Dining", "Transport", "Healthcare",
  "Entertainment", "Shopping", "Utilities", "Income",
  "Savings & Investments", "Personal Care", "Education", "Other",
] as const;

export type BudgetCategory = typeof BUDGET_CATEGORIES[number];
export type AiConfidence = "high" | "medium" | "low";

export interface CategorizationInput {
  plaid_transaction_id: string;
  merchant_name: string;
  amount: number;
  /** Plaid's `personal_finance_category.primary` if available. Boosts accuracy. */
  plaid_category_hint?: string;
}

export interface CategorizationResult {
  category: BudgetCategory;
  /** Clean, human-readable merchant name. */
  merchantName: string;
  confidence: AiConfidence;
}

const BATCH_SIZE = 20;
const MODEL = "@cf/mistral/mistral-7b-instruct-v0.1";

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function buildPrompt(batch: CategorizationInput[]): string {
  return (
`You are a financial transaction categorizer. For each transaction below, return a JSON array of objects with fields: id, category, merchantName, confidence.

Valid categories: ${BUDGET_CATEGORIES.join(", ")}.
confidence is one of: high, medium, low.

Transactions:
${batch.map((t) => {
  const hint = t.plaid_category_hint ? ` [plaid hint: ${t.plaid_category_hint}]` : "";
  return `${t.plaid_transaction_id}: "${t.merchant_name}" $${Math.abs(t.amount).toFixed(2)}${hint}`;
}).join("\n")}

Return ONLY a valid JSON array. No prose, no markdown.`
  );
}

interface ModelResponse {
  response?: string;
}

/**
 * Batch-categorize Plaid transactions. Falls back to `Other` per row on any
 * parse failure or model error — never blocks a sync.
 */
export async function categorizePlaidTransactions(
  transactions: CategorizationInput[],
  env: CompoundEnv,
): Promise<Map<string, CategorizationResult>> {
  const results = new Map<string, CategorizationResult>();
  if (transactions.length === 0) return results;

  const batches = chunk(transactions, BATCH_SIZE);

  for (const batch of batches) {
    try {
      const out = (await env.AI.run(MODEL, {
        messages: [{ role: "user", content: buildPrompt(batch) }],
        max_tokens: 500,
      })) as ModelResponse;

      const raw = out.response ?? "";
      // Extract the first JSON array — small models sometimes leak prose.
      const match = raw.match(/\[[\s\S]*\]/);
      if (!match) throw new Error("no JSON array in response");

      const parsed = JSON.parse(match[0]) as Array<{
        id: string; category: string; merchantName: string; confidence: string;
      }>;

      for (const item of parsed) {
        const cat = BUDGET_CATEGORIES.includes(item.category as BudgetCategory)
          ? (item.category as BudgetCategory)
          : "Other";
        const conf: AiConfidence = (["high", "medium", "low"] as const).includes(item.confidence as AiConfidence)
          ? (item.confidence as AiConfidence)
          : "low";
        results.set(item.id, {
          category: cat,
          merchantName: item.merchantName || (batch.find((b) => b.plaid_transaction_id === item.id)?.merchant_name ?? ""),
          confidence: conf,
        });
      }
    } catch {
      // Per-batch fallback — never let categorization block a sync.
      for (const t of batch) {
        results.set(t.plaid_transaction_id, {
          category: "Other",
          merchantName: t.merchant_name,
          confidence: "low",
        });
      }
    }

    // Defensive: any rows the model dropped from its response get the fallback.
    for (const t of batch) {
      if (!results.has(t.plaid_transaction_id)) {
        results.set(t.plaid_transaction_id, {
          category: "Other",
          merchantName: t.merchant_name,
          confidence: "low",
        });
      }
    }
  }

  return results;
}
