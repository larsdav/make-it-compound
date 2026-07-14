/**
 * Search-analytics dashboard data for /admin/search-analytics.
 *
 * Reads the Analytics Engine metrics written by lib/analytics/metric.ts's
 * writeMetric() (dataset `compound_events` prod / `compound_events_dev` dev —
 * NOT the product-events dataset lib/analytics/queries.ts targets):
 *
 *   index1 = metric name   blob1 = environment   blob2 = label1   blob3 = label2
 *   double1 = value        double2 = value2
 *
 * Relevant metrics:
 *   marketing.content_search  blob2 = query (≤64 chars), double2 = result count
 *                              (double2 = 0 rows are zero-result searches)
 *   marketing.blog_answer     blob2 = query, double2 = 1 if answered, else 0
 *
 * Reading requires the Cloudflare Analytics Engine SQL API, which is a
 * separate credential from the ANALYTICS write binding — a bearer token
 * scoped to "Account Analytics: Read" ONLY (ANALYTICS_SQL_TOKEN). This is
 * deliberately NOT the same secret as CLOUDFLARE_API_TOKEN (that one is
 * scoped to Browser Rendering: Edit for PDF export — reusing it here would
 * either fail (wrong scope) or over-grant it, neither of which we want).
 *
 * Fails closed: any missing config or query error returns `null` (page
 * renders a "not configured" state), never throws.
 */

import { getEnvAsync } from "@/lib/cf-context";
import { logger } from "@/lib/log";

const log = logger.child({ module: "admin.search-analytics" });

const CACHE_KEY = "admin:search-analytics:v1";
const CACHE_TTL_SECS = 5 * 60;
const LOOKBACK_DAYS = 30;
const TOP_N = 15;

export interface SearchQueryRow {
  query: string;
  count: number;
}

export interface BlogAnswerStats {
  total: number;
  answered: number;
  /** 0–100, rounded to 1 decimal. Null when there's no volume yet. */
  answeredRatePct: number | null;
}

export interface SearchAnalyticsData {
  topQueries: SearchQueryRow[];
  zeroResultQueries: SearchQueryRow[];
  blogAnswers: BlogAnswerStats;
  /** ISO timestamp of when this snapshot was computed (cache-aware). */
  generatedAt: string;
  lookbackDays: number;
}

function analyticsDataset(): string {
  return process.env.ENVIRONMENT === "production" ? "compound_events" : "compound_events_dev";
}

interface AeSqlResponse {
  data?: Array<Record<string, unknown>>;
}

async function runAnalyticsSql(sql: string, accountId: string, token: string): Promise<Array<Record<string, unknown>>> {
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/analytics_engine/sql`,
    {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: sql,
    },
  );
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Analytics SQL API HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  const parsed = (await res.json()) as AeSqlResponse;
  return parsed.data ?? [];
}

function topQueriesSql(dataset: string, metric: string, days: number, zeroResultOnly: boolean): string {
  return `
SELECT
  blob2 AS query,
  SUM(_sample_interval) AS count
FROM ${dataset}
WHERE index1 = '${metric}'
  AND timestamp > NOW() - INTERVAL '${days}' DAY
  AND blob2 != ''
  ${zeroResultOnly ? "AND double2 = 0" : ""}
GROUP BY blob2
ORDER BY count DESC
LIMIT ${TOP_N}
FORMAT JSON`.trim();
}

function blogAnswerSql(dataset: string, days: number): string {
  return `
SELECT
  SUM(_sample_interval) AS total,
  SUM(CASE WHEN double2 = 1 THEN _sample_interval ELSE 0 END) AS answered
FROM ${dataset}
WHERE index1 = 'marketing.blog_answer'
  AND timestamp > NOW() - INTERVAL '${days}' DAY
FORMAT JSON`.trim();
}

function toQueryRows(rows: Array<Record<string, unknown>>): SearchQueryRow[] {
  return rows
    .map((r) => ({
      query: String(r.query ?? "").trim(),
      count: Number(r.count ?? 0),
    }))
    .filter((r) => r.query.length > 0);
}

/**
 * Fetch the search-analytics snapshot for the admin dashboard. Returns
 * `null` when ANALYTICS_SQL_TOKEN isn't configured or the SQL API call
 * fails — the page renders a friendly "not configured" state rather than
 * an error, since this is an optional operational credential.
 */
export async function fetchSearchAnalytics(): Promise<SearchAnalyticsData | null> {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.ANALYTICS_SQL_TOKEN;
  if (!accountId || !token) return null;

  try {
    const env = await getEnvAsync();
    const cached = await env.KV_CACHE.get<SearchAnalyticsData>(CACHE_KEY, "json");
    if (cached) return cached;

    const dataset = analyticsDataset();

    const [topRows, zeroRows, answerRows] = await Promise.all([
      runAnalyticsSql(topQueriesSql(dataset, "marketing.content_search", LOOKBACK_DAYS, false), accountId, token),
      runAnalyticsSql(topQueriesSql(dataset, "marketing.content_search", LOOKBACK_DAYS, true), accountId, token),
      runAnalyticsSql(blogAnswerSql(dataset, LOOKBACK_DAYS), accountId, token),
    ]);

    const total = Number(answerRows[0]?.total ?? 0);
    const answered = Number(answerRows[0]?.answered ?? 0);

    const data: SearchAnalyticsData = {
      topQueries: toQueryRows(topRows),
      zeroResultQueries: toQueryRows(zeroRows),
      blogAnswers: {
        total,
        answered,
        answeredRatePct: total > 0 ? Math.round((answered / total) * 1000) / 10 : null,
      },
      generatedAt: new Date().toISOString(),
      lookbackDays: LOOKBACK_DAYS,
    };

    await env.KV_CACHE.put(CACHE_KEY, JSON.stringify(data), { expirationTtl: CACHE_TTL_SECS });
    return data;
  } catch (err) {
    log.error("fetch_failed", { err });
    return null;
  }
}
