/**
 * Natural-language → structured intent for transaction search.
 *
 * Transaction queries are mostly FILTERS in disguise ("coffee over $20 last
 * month"): embeddings handle the fuzzy noun well and numbers/dates/negation
 * terribly, so the search pipeline (lib/search/transactions-smart.ts) parses
 * the query into structured constraints first and only sends the fuzzy
 * remainder to Vectorize.
 *
 * Two parsers, one output shape:
 *  - `parseTxnQueryDeterministic` — regex/calendar parsing, zero cost, always
 *    runs. This is ALSO the fallback for AI-opted-out users and budget
 *    exhaustion, so it must stay genuinely useful on its own.
 *  - `parseTxnQueryAi` — a small Workers-AI model for phrasings the regexes
 *    can't reach ("that thing we keep paying for at the gym"). Only the QUERY
 *    STRING is sent to the model — never transaction data — so it does not
 *    trip the AI-opt-out contract by itself; callers still skip it for
 *    opted-out users out of caution (specs/ai-features.md).
 *
 * Amounts are ABSOLUTE cents (sign is expressed via `direction` — Plaid
 * convention: positive amount_cents = money out, negative = money in).
 * Dates are inclusive YYYY-MM-DD bounds.
 */

import { z } from "zod";
import { withAiBudget } from "@/lib/ai/budget";
import { extractFirstJsonObject } from "@/lib/ai/json";
import { logger } from "@/lib/log";

const log = logger.child({ module: "search.txn-intent" });

export interface TxnSearchIntent {
  /** Fuzzy remainder for the semantic leg — "" means pure-filter query. */
  semanticText: string;
  dateFrom: string | null;
  dateTo: string | null;
  amountMinCents: number | null;
  amountMaxCents: number | null;
  direction: "spend" | "income" | null;
  /** Keyword candidates for the exact SQL leg (merchant/name LIKE). */
  merchantTokens: string[];
  source: "deterministic" | "ai";
}

export function hasStructure(i: TxnSearchIntent): boolean {
  return Boolean(
    i.dateFrom || i.dateTo || i.amountMinCents !== null || i.amountMaxCents !== null || i.direction,
  );
}

// ── Deterministic parser ─────────────────────────────────────────────────────

const MONTHS = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];

function monthIndex(word: string): number {
  const w = word.toLowerCase();
  return MONTHS.findIndex((m) => m === w || (w.length >= 3 && m.startsWith(w) && w.length <= m.length));
}

function iso(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}
function utc(y: number, m: number, d: number): Date {
  return new Date(Date.UTC(y, m, d));
}
function monthRange(y: number, m: number): { from: string; to: string } {
  return { from: iso(utc(y, m, 1)), to: iso(utc(y, m + 1, 0)) };
}

function toCents(raw: string): number | null {
  const n = Number(raw.replace(/,/g, ""));
  if (!Number.isFinite(n) || n < 0 || n > 1_000_000) return null;
  return Math.round(n * 100);
}

/** Words that carry no retrieval signal once structure is extracted. */
const STOPWORDS = new Set([
  "a", "an", "the", "i", "we", "my", "our", "me", "did", "do", "does", "was",
  "were", "is", "are", "what", "whats", "how", "much", "many", "show", "find",
  "search", "all", "any", "on", "at", "for", "to", "from", "of", "in", "and",
  "or", "with", "that", "this", "it", "transactions", "transaction", "charges",
  "charge", "payments", "payment", "money", "things", "stuff",
]);

// Comma-grouped form requires an actual comma, else "2025" would match as "202".
const NUM = String.raw`\$?\s*(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)\s*(?:dollars|bucks|usd)?`;

export function parseTxnQueryDeterministic(query: string, now: Date): TxnSearchIntent {
  let q = ` ${query.toLowerCase().trim()} `;
  const intent: TxnSearchIntent = {
    semanticText: "", dateFrom: null, dateTo: null,
    amountMinCents: null, amountMaxCents: null, direction: null,
    merchantTokens: [], source: "deterministic",
  };
  const Y = now.getUTCFullYear(), M = now.getUTCMonth(), D = now.getUTCDate();
  const today = iso(utc(Y, M, D));
  const consume = (re: RegExp, fn: (m: RegExpMatchArray) => void): void => {
    const m = q.match(re);
    if (m) { fn(m); q = q.replace(re, " "); }
  };

  // ── Amounts (before dates — "between 10 and 50" must not look like years) ──
  consume(new RegExp(String.raw`between\s+${NUM}\s+(?:and|-)\s+${NUM}`), (m) => {
    let lo = toCents(m[1]!), hi = toCents(m[2]!);
    if (lo !== null && hi !== null && lo > hi) [lo, hi] = [hi, lo];
    intent.amountMinCents = lo; intent.amountMaxCents = hi;
  });
  consume(new RegExp(String.raw`(?:over|above|more than|greater than|at least|bigger than|\>=?)\s+${NUM}`), (m) => {
    intent.amountMinCents = toCents(m[1]!);
  });
  consume(new RegExp(String.raw`(?:under|below|less than|at most|cheaper than|smaller than|\<=?)\s+${NUM}`), (m) => {
    intent.amountMaxCents = toCents(m[1]!);
  });
  consume(new RegExp(String.raw`(?:around|about|roughly|approximately|~)\s+${NUM}`), (m) => {
    const c = toCents(m[1]!);
    if (c !== null) {
      intent.amountMinCents = Math.round(c * 0.8);
      intent.amountMaxCents = Math.round(c * 1.2);
    }
  });
  // Bare "$40" (currency marker required — a bare number is too ambiguous).
  consume(/\$\s*(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)/, (m) => {
    const c = toCents(m[1]!);
    if (c !== null && intent.amountMinCents === null && intent.amountMaxCents === null) {
      intent.amountMinCents = Math.round(c * 0.99);
      intent.amountMaxCents = Math.round(c * 1.01);
    }
  });

  // ── Date ranges ────────────────────────────────────────────────────────────
  consume(/(?:last|past|previous)\s+(\d{1,2})\s+(day|week|month)s?/, (m) => {
    const n = parseInt(m[1]!, 10);
    const days = m[2] === "day" ? n : m[2] === "week" ? n * 7 : 0;
    const from = m[2] === "month" ? utc(Y, M - n, D) : utc(Y, M, D - days);
    intent.dateFrom = iso(from); intent.dateTo = today;
  });
  consume(/last\s+month/, () => {
    const r = monthRange(Y, M - 1); intent.dateFrom = r.from; intent.dateTo = r.to;
  });
  consume(/this\s+month/, () => {
    intent.dateFrom = iso(utc(Y, M, 1)); intent.dateTo = today;
  });
  consume(/last\s+week/, () => {
    const dow = (now.getUTCDay() + 6) % 7; // Monday = 0
    intent.dateFrom = iso(utc(Y, M, D - dow - 7));
    intent.dateTo = iso(utc(Y, M, D - dow - 1));
  });
  consume(/this\s+week/, () => {
    const dow = (now.getUTCDay() + 6) % 7;
    intent.dateFrom = iso(utc(Y, M, D - dow)); intent.dateTo = today;
  });
  consume(/(?:this\s+year|year\s+to\s+date|ytd)/, () => {
    intent.dateFrom = `${Y}-01-01`; intent.dateTo = today;
  });
  consume(/last\s+year/, () => {
    intent.dateFrom = `${Y - 1}-01-01`; intent.dateTo = `${Y - 1}-12-31`;
  });
  consume(/yesterday/, () => {
    const d = iso(utc(Y, M, D - 1)); intent.dateFrom = d; intent.dateTo = d;
  });
  consume(/today/, () => { intent.dateFrom = today; intent.dateTo = today; });
  // "since june [2026]"
  consume(/since\s+([a-z]{3,9})\s*(\d{4})?/, (m) => {
    const mi = monthIndex(m[1]!);
    if (mi < 0) return;
    const yr = m[2] ? parseInt(m[2]!, 10) : (mi > M ? Y - 1 : Y);
    intent.dateFrom = iso(utc(yr, mi, 1)); intent.dateTo = today;
  });
  // "in june 2026" / "june 2026" / "in june" / bare month name
  if (!intent.dateFrom) {
    const re = new RegExp(String.raw`(?:in\s+)?(${MONTHS.join("|")}|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\.?\s*(\d{4})?(?=\s)`);
    consume(re, (m) => {
      const mi = monthIndex(m[1]!);
      if (mi < 0) return;
      const yr = m[2] ? parseInt(m[2]!, 10) : (mi > M ? Y - 1 : Y);
      const r = monthRange(yr, mi);
      intent.dateFrom = r.from; intent.dateTo = r.to;
    });
  }
  // "in 2025" / bare year
  if (!intent.dateFrom) {
    consume(/(?:in\s+)?\b(20\d{2})\b/, (m) => {
      const yr = parseInt(m[1]!, 10);
      if (yr < 2000 || yr > Y + 1) return;
      intent.dateFrom = `${yr}-01-01`; intent.dateTo = `${yr}-12-31`;
    });
  }

  // ── Direction ──────────────────────────────────────────────────────────────
  consume(/\b(refunds?|refunded|deposits?|deposited|income|received|got\s+back|credited|credits?|reimburse(?:d|ments?)?|paychecks?|payouts?)\b/, () => {
    intent.direction = "income";
  });
  consume(/\b(spent|spend|spending|paid|bought|purchased?|purchases)\b/, () => {
    intent.direction = "spend";
  });

  // ── Remainder → semantic text + merchant tokens ────────────────────────────
  const words = q.split(/[^a-z0-9'&]+/).filter((w) => w && !STOPWORDS.has(w));
  intent.semanticText = words.join(" ");
  intent.merchantTokens = [...new Set(words.filter((w) => w.length >= 3))].slice(0, 4);
  return intent;
}

// ── AI parser (Phase 2) ──────────────────────────────────────────────────────

const INTENT_MODEL = "@cf/meta/llama-3.1-8b-instruct-fast";

const aiIntentSchema = z.object({
  semantic_text: z.string().max(200).nullish(),
  date_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  date_to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  amount_min: z.number().min(0).max(1_000_000).nullish(),
  amount_max: z.number().min(0).max(1_000_000).nullish(),
  direction: z.enum(["spend", "income"]).nullish(),
});

interface AiRunner {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

/**
 * LLM upgrade over the deterministic parse. Returns the deterministic intent
 * on ANY failure (budget, model error, invalid JSON) — search never breaks on
 * the model. `deterministic` also anchors sanity checks: the model may refine
 * structure but an empty/garbage answer never replaces a real parse.
 */
export async function parseTxnQueryAi(
  env: unknown,
  query: string,
  now: Date,
  deterministic: TxnSearchIntent,
): Promise<TxnSearchIntent> {
  const ai = (env as { AI?: AiRunner }).AI;
  if (!ai) return deterministic;

  return withAiBudget(
    env,
    "txn_search_intent",
    async () => {
      const prompt =
        `Today is ${iso(now)}. Parse this personal-finance transaction search query into JSON.\n` +
        `Query: "${query.slice(0, 200)}"\n\n` +
        `Respond with ONLY a JSON object, no prose:\n` +
        `{"semantic_text": string|null,  // the fuzzy WHAT remains after removing dates/amounts/direction, e.g. "coffee" — null if the query is purely a filter\n` +
        ` "date_from": "YYYY-MM-DD"|null, "date_to": "YYYY-MM-DD"|null,  // inclusive; resolve relative phrases against today\n` +
        ` "amount_min": number|null, "amount_max": number|null,  // absolute dollars\n` +
        ` "direction": "spend"|"income"|null}  // income = refunds/deposits/money received`;
      const res = (await ai.run(INTENT_MODEL, {
        messages: [{ role: "user", content: prompt }],
        max_tokens: 200,
        temperature: 0,
      })) as { response?: unknown };
      // Workers AI sometimes returns `response` as a pre-parsed object (not a
      // string) when the whole reply is valid JSON — stringify so both shapes
      // flow through the same extraction.
      const raw = res?.response;
      const text =
        typeof raw === "string" ? raw : raw != null ? JSON.stringify(raw) : "";
      // First BALANCED object, never a greedy first-{-to-last-} regex — a
      // looping model that repeats the (correct) block until max_tokens
      // otherwise turns a good parse into garbage (lib/ai/json.ts).
      const first = extractFirstJsonObject(text);
      if (!first) return deterministic;
      const parsed = aiIntentSchema.safeParse(JSON.parse(first));
      if (!parsed.success) return deterministic;
      const p = parsed.data;

      let lo = p.amount_min != null ? Math.round(p.amount_min * 100) : null;
      let hi = p.amount_max != null ? Math.round(p.amount_max * 100) : null;
      if (lo !== null && hi !== null && lo > hi) [lo, hi] = [hi, lo];

      const semantic = (p.semantic_text ?? "").trim().toLowerCase();
      const words = semantic.split(/[^a-z0-9'&]+/).filter((w) => w && !STOPWORDS.has(w));
      const ai_: TxnSearchIntent = {
        semanticText: words.join(" "),
        dateFrom: p.date_from ?? null,
        dateTo: p.date_to ?? null,
        amountMinCents: lo,
        amountMaxCents: hi,
        direction: p.direction ?? null,
        merchantTokens: [...new Set(words.filter((w) => w.length >= 3))].slice(0, 4),
        source: "ai",
      };
      // Sanity anchor: a model answer with neither structure nor text never
      // replaces a real deterministic parse.
      if (!hasStructure(ai_) && !ai_.semanticText) return deterministic;
      return ai_;
    },
    () => deterministic,
  ).catch((err) => {
    log.warn("ai_intent_failed", { err: String(err) });
    return deterministic;
  });
}
