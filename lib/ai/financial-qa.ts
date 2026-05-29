/**
 * Natural-language Q&A over the user's own financial data.
 *
 * Two-step pipeline:
 *   1. Classify the question → intent + date range + optional category/merchant hint.
 *      Uses llama-3.1-8b; result cached 1 h by AI Gateway (same prompt = same classification).
 *   2. Run the matching pre-built parameterized query against DB_LEDGER.
 *      user_id is ALWAYS injected server-side from the verified session — never from LLM output.
 *   3. Narrate the result rows in plain English.
 *
 * Security model: no dynamic SQL. The LLM picks an intent from a fixed enum and
 * optionally supplies a merchant hint (used as a LIKE bind param, not interpolated).
 * All D1 values go through .bind() — SQL injection is not possible.
 */

import type { CompoundEnv } from "@/lib/db/env";
import { aiRunGatewayOpts } from "./gateway";
import { logger } from "@/lib/log";
import { getCategoriesForUser } from "@/lib/categories-cache";
import { getTransferCategoryIds, transferExclusionClause } from "@/lib/categories/system";
import { getHouseholdReadScope, householdScopeSql, type HouseholdReadScope } from "@/lib/household";

const log = logger.child({ module: "ai.financial-qa" });
const MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";

export type QueryIntent =
  | "spending_by_category"
  | "top_spending_categories"
  | "merchant_total"
  | "top_merchants"
  | "income_vs_expenses"
  | "period_comparison"
  | "unknown";

interface Classified {
  intent:           QueryIntent;
  categoryName?:    string;
  merchantHint?:    string;
  dateFrom:         string;
  dateTo:           string;
  compareDateFrom?: string;
  compareDateTo?:   string;
}

export interface QAResult {
  answer: string;
  intent: QueryIntent;
  /**
   * False when the underlying query returned no rows. The route uses this
   * to skip the KV cache for "no transactions found" answers — otherwise a
   * transient empty result (e.g. data not yet synced) gets served for the
   * full 6h TTL even after the transactions land.
   */
  cacheable: boolean;
}

type Row = Record<string, string | number | null>;

function isoToday(): string {
  return new Date().toISOString().slice(0, 10);
}

function daysAgo(n: number): string {
  return new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
}

function monthBounds(monthsAgo: number): { start: string; end: string } {
  const now   = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsAgo,     1));
  const end   = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsAgo + 1, 0));
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) };
}

const VALID_INTENTS: QueryIntent[] = [
  "spending_by_category",
  "top_spending_categories",
  "merchant_total",
  "top_merchants",
  "income_vs_expenses",
  "period_comparison",
  "unknown",
];

async function classifyQuestion(
  question:      string,
  categoryNames: string[],
  env:           CompoundEnv,
): Promise<Classified> {
  const t         = isoToday();
  const last30    = daysAgo(30);
  const lastMonth = monthBounds(1);
  const thisMonth = monthBounds(0);

  const prompt = `Classify this personal finance question. Extract intent and date parameters.

User's spending categories: ${categoryNames.slice(0, 25).join(", ")}
Today: ${t}

Question: "${question}"

Reply with ONLY a JSON object, no explanation, no markdown:
{
  "intent": <"spending_by_category"|"top_spending_categories"|"merchant_total"|"top_merchants"|"income_vs_expenses"|"period_comparison"|"unknown">,
  "categoryName": <exact category name from the list above, or null>,
  "merchantHint": <merchant/store name if mentioned, or null>,
  "dateFrom": <YYYY-MM-DD>,
  "dateTo": <YYYY-MM-DD>,
  "compareDateFrom": <YYYY-MM-DD or null>,
  "compareDateTo": <YYYY-MM-DD or null>
}

Date rules:
- "last month" → ${lastMonth.start} to ${lastMonth.end}
- "this month" → ${thisMonth.start} to ${t}
- "this year"  → ${t.slice(0, 4)}-01-01 to ${t}
- "last 30 days" or unspecified → ${last30} to ${t}
- For period_comparison: recent period in dateFrom/dateTo, older in compareDateFrom/compareDateTo

Intent guide:
- spending_by_category: "how much on groceries", "what did I spend on dining"
- top_spending_categories: "top expenses", "biggest categories", "where does my money go"
- merchant_total: "how much at Amazon", "Starbucks spending"
- top_merchants: "top stores", "where do I shop most"
- income_vs_expenses: "am I saving", "income vs spending", "do I spend more than I earn"
- period_comparison: "March vs April", "this month vs last month"
- unknown: anything not about personal spending/income`;

  try {
    const out = (await env.AI.run(MODEL, {
      messages: [{ role: "user", content: prompt }],
      max_tokens: 350,
    }, aiRunGatewayOpts("financial-qa-classify", 3_600))) as { response?: string };

    const text = (out.response ?? "").trim();
    const m    = text.match(/\{[\s\S]*\}/);
    if (!m) throw new Error("no_json");

    const parsed = JSON.parse(m[0]) as Partial<Classified & { intent: string }>;
    const intent: QueryIntent = VALID_INTENTS.includes(parsed.intent as QueryIntent)
      ? (parsed.intent as QueryIntent)
      : "top_spending_categories";

    return {
      intent,
      categoryName:    parsed.categoryName    ?? undefined,
      merchantHint:    parsed.merchantHint    ?? undefined,
      dateFrom:        parsed.dateFrom        ?? last30,
      dateTo:          parsed.dateTo          ?? t,
      compareDateFrom: parsed.compareDateFrom ?? undefined,
      compareDateTo:   parsed.compareDateTo   ?? undefined,
    };
  } catch (err) {
    log.error("classify_failed", { model: MODEL, err });
    // Safe fallback: top expenses for last 30 days
    return { intent: "top_spending_categories", dateFrom: last30, dateTo: t };
  }
}

async function runQuery(
  c:           Classified,
  userId:      string,
  scope:       HouseholdReadScope,
  catIdByName: Map<string, string>,
  env:         CompoundEnv,
): Promise<Row[]> {
  const transferIds = await getTransferCategoryIds(userId, env);
  const xSc         = transferExclusionClause(transferIds);

  // Scope to every member of the caller's household — not just the caller —
  // so the chat sees the same transactions the dashboard, transactions list,
  // and analytics show (all of which use householdScopeSql). A solo user
  // resolves to a single-id IN (...) clause, identical to user_id = ?.
  const sc = householdScopeSql(scope, "user_id");

  try {
    switch (c.intent) {
      case "spending_by_category": {
        const catId     = c.categoryName ? catIdByName.get(c.categoryName) : undefined;
        const catFilter = catId ? " AND category_id = ?" : "";
        const catBinds  = catId ? [catId] : [];
        const { results } = await env.DB_LEDGER
          .prepare(
            `SELECT category_id, SUM(amount_cents) AS total_cents, COUNT(*) AS txn_count
             FROM transactions
             WHERE ${sc.whereClause} AND date >= ? AND date <= ?
               AND amount_cents > 0 AND pending = 0${catFilter}${xSc.sql}
             GROUP BY category_id ORDER BY total_cents DESC LIMIT 8`,
          )
          .bind(...sc.binds, c.dateFrom, c.dateTo, ...catBinds, ...xSc.binds)
          .all<Row>();
        return results ?? [];
      }

      case "top_spending_categories": {
        const { results } = await env.DB_LEDGER
          .prepare(
            `SELECT category_id, SUM(amount_cents) AS total_cents, COUNT(*) AS txn_count
             FROM transactions
             WHERE ${sc.whereClause} AND date >= ? AND date <= ?
               AND amount_cents > 0 AND pending = 0${xSc.sql}
             GROUP BY category_id ORDER BY total_cents DESC LIMIT 8`,
          )
          .bind(...sc.binds, c.dateFrom, c.dateTo, ...xSc.binds)
          .all<Row>();
        return results ?? [];
      }

      case "merchant_total": {
        const hint = c.merchantHint ? `%${c.merchantHint.toUpperCase()}%` : null;
        if (!hint) return [];
        // Match against the raw Plaid merchant_name too — Enrich may not have
        // populated merchant_name_normalized yet, and a row whose normalized
        // name is null but merchant_name = "Costco" should still be found.
        const { results } = await env.DB_LEDGER
          .prepare(
            `SELECT COALESCE(merchant_name_normalized, merchant_name, name) AS merchant,
                    SUM(amount_cents) AS total_cents, COUNT(*) AS txn_count
             FROM transactions
             WHERE ${sc.whereClause} AND date >= ? AND date <= ?
               AND amount_cents > 0 AND pending = 0
               AND UPPER(COALESCE(merchant_name_normalized, merchant_name, name)) LIKE ?${xSc.sql}
             GROUP BY COALESCE(merchant_name_normalized, merchant_name, name)
             ORDER BY total_cents DESC LIMIT 5`,
          )
          .bind(...sc.binds, c.dateFrom, c.dateTo, hint, ...xSc.binds)
          .all<Row>();
        return results ?? [];
      }

      case "top_merchants": {
        const { results } = await env.DB_LEDGER
          .prepare(
            `SELECT COALESCE(merchant_name_normalized, merchant_name, name) AS merchant,
                    SUM(amount_cents) AS total_cents, COUNT(*) AS txn_count
             FROM transactions
             WHERE ${sc.whereClause} AND date >= ? AND date <= ?
               AND amount_cents > 0 AND pending = 0${xSc.sql}
             GROUP BY COALESCE(merchant_name_normalized, merchant_name, name)
             ORDER BY total_cents DESC LIMIT 10`,
          )
          .bind(...sc.binds, c.dateFrom, c.dateTo, ...xSc.binds)
          .all<Row>();
        return results ?? [];
      }

      case "income_vs_expenses": {
        const { results } = await env.DB_LEDGER
          .prepare(
            `SELECT
               SUM(CASE WHEN amount_cents > 0 THEN  amount_cents       ELSE 0 END) AS expense_cents,
               SUM(CASE WHEN amount_cents < 0 THEN -amount_cents ELSE 0 END) AS income_cents,
               COUNT(*) AS txn_count
             FROM transactions
             WHERE ${sc.whereClause} AND date >= ? AND date <= ?
               AND pending = 0${xSc.sql}`,
          )
          .bind(...sc.binds, c.dateFrom, c.dateTo, ...xSc.binds)
          .all<Row>();
        return results ?? [];
      }

      case "period_comparison": {
        const p2from    = c.compareDateFrom ?? c.dateFrom;
        const p2to      = c.compareDateTo   ?? c.dateTo;
        const catId     = c.categoryName ? catIdByName.get(c.categoryName) : undefined;
        const catFilter = catId ? " AND category_id = ?" : "";
        const catBinds  = catId ? [catId] : [];

        const [r1, r2] = await Promise.all([
          env.DB_LEDGER
            .prepare(
              `SELECT SUM(amount_cents) AS total_cents, COUNT(*) AS txn_count
               FROM transactions
               WHERE ${sc.whereClause} AND date >= ? AND date <= ?
                 AND amount_cents > 0 AND pending = 0${catFilter}${xSc.sql}`,
            )
            .bind(...sc.binds, c.dateFrom, c.dateTo, ...catBinds, ...xSc.binds)
            .all<Row>(),
          env.DB_LEDGER
            .prepare(
              `SELECT SUM(amount_cents) AS total_cents, COUNT(*) AS txn_count
               FROM transactions
               WHERE ${sc.whereClause} AND date >= ? AND date <= ?
                 AND amount_cents > 0 AND pending = 0${catFilter}${xSc.sql}`,
            )
            .bind(...sc.binds, p2from, p2to, ...catBinds, ...xSc.binds)
            .all<Row>(),
        ]);

        return [
          { period: `${c.dateFrom} to ${c.dateTo}`, ...(r1.results?.[0] ?? {}) },
          { period: `${p2from} to ${p2to}`,          ...(r2.results?.[0] ?? {}) },
        ];
      }

      default:
        return [];
    }
  } catch (err) {
    log.error("query_failed", { userId, intent: c.intent, err });
    return [];
  }
}

function rowsToText(rows: Row[], catNameById: Map<string, string>): string {
  if (!rows.length) return "No transactions found for that period.";
  return rows
    .map((row) => {
      const parts: string[] = [];
      for (const [k, v] of Object.entries(row)) {
        if (v === null || v === undefined) continue;
        if (k === "category_id") {
          parts.push(`category: ${catNameById.get(String(v)) ?? "Uncategorized"}`);
        } else if (k.endsWith("_cents") && typeof v === "number") {
          parts.push(`${k.replace("_cents", "")}: $${(v / 100).toFixed(2)}`);
        } else {
          parts.push(`${k}: ${v}`);
        }
      }
      return parts.join(", ");
    })
    .join("\n");
}

async function narrateResult(
  question:    string,
  rows:        Row[],
  catNameById: Map<string, string>,
  dateFrom:    string,
  dateTo:      string,
  env:         CompoundEnv,
): Promise<string> {
  const data = rowsToText(rows, catNameById);

  const prompt = `You are a helpful assistant that reports on personal financial data. Answer the user's question using only the data below — report what the data shows, nothing more.

Question: "${question}"
Period: ${dateFrom} to ${dateTo}
Data:
${data}

Reply in 1-3 plain sentences. Use specific dollar amounts. Be warm and direct.
If no data: say so and note they may not have transactions for that period yet.
For comparisons: state which period was higher and by how much.
Do not give financial advice, recommendations, or suggest what the user should do — only report the numbers.
No markdown, no bullets.`;

  try {
    const out = (await env.AI.run(MODEL, {
      messages: [{ role: "user", content: prompt }],
      max_tokens: 160,
      // No gateway cache — narration depends on real DB results that change daily.
    }, aiRunGatewayOpts("financial-qa-narrate", 0))) as { response?: string };

    return (out.response ?? "").trim() || "I couldn't generate an answer. Try rephrasing your question.";
  } catch (err) {
    log.error("narrate_failed", { err });
    return "Something went wrong generating your answer. Please try again.";
  }
}

export async function answerFinancialQuestion(
  question: string,
  userId:   string,
  env:      CompoundEnv,
): Promise<QAResult | null> {
  try {
    const cats        = await getCategoriesForUser(userId, env);
    const expenseCats = cats.filter((c) => !c.is_income);
    const catNames    = expenseCats.map((c) => c.name);
    const catIdByName = new Map(cats.map((c) => [c.name, c.id]));
    const catNameById = new Map(cats.map((c) => [c.id,   c.name]));

    const classified = await classifyQuestion(question, catNames, env);

    if (classified.intent === "unknown") {
      return {
        answer: "I can answer questions about your spending, income, and patterns — try something like 'What are my top expenses this month?' or 'How much did I spend on dining last month?'",
        intent: "unknown",
        cacheable: false,
      };
    }

    // Resolve the household read scope so the chat answers over the same
    // combined data the rest of the app shows. Falls back to the solo user
    // if scope resolution fails for any reason.
    const scope = await getHouseholdReadScope(userId, env).catch(
      (): HouseholdReadScope => ({ userIds: [userId], isShared: false, ownerId: null }),
    );

    const rows   = await runQuery(classified, userId, scope, catIdByName, env);
    const answer = await narrateResult(
      question, rows, catNameById,
      classified.dateFrom, classified.dateTo, env,
    );

    // Don't cache empty results — a "no transactions found" answer should
    // not stick for 6h if the data simply hasn't synced yet.
    return { answer, intent: classified.intent, cacheable: rows.length > 0 };
  } catch (err) {
    log.error("answer_failed", { userId, model: MODEL, err });
    return null;
  }
}
