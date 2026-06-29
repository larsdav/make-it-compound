/**
 * GET /api/admin/analytics-test
 *
 * Verifies Cloudflare Analytics Engine end-to-end:
 *   1. Emit a known marker event via track()
 *   2. Sleep ~3s (Analytics Engine has a small write→read delay)
 *   3. Query the dataset via the Cloudflare Analytics SQL API
 *   4. Return both the marker we wrote AND the most recent 20 events
 *      so we can confirm the round-trip works
 *
 * Requires CLOUDFLARE_API_TOKEN with "Account Analytics: Read" permission.
 * Admin-email gated.
 */

import { NextResponse } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { unauthorized, forbidden, apiError } from "@/lib/api-error";
import { isPlatformAdmin } from "@/lib/auth/require-admin";
import { track } from "@/lib/analytics/track";

export async function GET() {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();
  // Defense-in-depth: require BOTH ADMIN_EMAIL and profiles.role='admin'
  // (not just the email), matching /api/admin/invite and the /admin/* gate.
  if (!(await isPlatformAdmin(user, env))) return forbidden();

  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const apiToken  = process.env.CLOUDFLARE_API_TOKEN;

  if (!env.ANALYTICS) {
    return apiError(500, "ANALYTICS binding missing — fix wrangler config", { code: "binding_missing" });
  }

  // Emit a marker we can find on the read side. The metadata stamps "from
  // analytics-test" so dashboard noise doesn't confuse us.
  const marker = crypto.randomUUID();
  track(env, "health_score_viewed", {
    userId: user.id,
    value:  1,
    metadata: { marker, source: "analytics-test" },
  });

  // Analytics Engine has an eventually-consistent write→read window
  // (typically 1-3s). Wait briefly so the SELECT below has a chance to
  // see the marker we just wrote.
  await new Promise((r) => setTimeout(r, 3000));

  // Read path via the Analytics SQL API.
  let sqlReachable = false;
  let recentEvents: unknown[] = [];
  let sqlError: string | null = null;
  let totalLastHour = 0;
  let markerFound  = false;

  if (!accountId || !apiToken) {
    sqlError = "CLOUDFLARE_API_TOKEN or CLOUDFLARE_ACCOUNT_ID not set — cannot run SQL read";
  } else {
    try {
      // blob1=event, blob2=userId, blob3=coachId, blob4=metadata JSON.
      // Default time window is last hour for Analytics SQL.
      const sql = `
        SELECT
          blob1 AS event,
          blob2 AS user_id,
          blob4 AS metadata_json,
          _sample_interval,
          timestamp
        FROM compound_events
        WHERE timestamp > NOW() - INTERVAL '1' HOUR
        ORDER BY timestamp DESC
        LIMIT 20
        FORMAT JSON
      `.trim();

      const res = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${accountId}/analytics_engine/sql`,
        {
          method:  "POST",
          headers: {
            "Authorization": `Bearer ${apiToken}`,
            "Content-Type":  "application/json",
          },
          body: sql,
        },
      );
      const text = await res.text();
      sqlReachable = res.ok;
      if (!res.ok) {
        sqlError = `HTTP ${res.status}: ${text.slice(0, 200)}`;
      } else {
        try {
          const parsed = JSON.parse(text) as { data?: Array<Record<string, unknown>> };
          recentEvents = parsed.data ?? [];
          totalLastHour = recentEvents.length;
          markerFound = recentEvents.some((row) => {
            try {
              const r = row as Record<string, unknown>;
              const meta = JSON.parse(String(r.metadata_json ?? "{}")) as Record<string, unknown>;
              return meta.marker === marker;
            } catch { return false; }
          });
        } catch {
          sqlError = `Could not parse SQL response: ${text.slice(0, 200)}`;
        }
      }
    } catch (err) {
      sqlError = err instanceof Error ? err.message : String(err);
    }
  }

  return NextResponse.json({
    timestamp: new Date().toISOString(),
    binding:   env.ANALYTICS ? "present" : "missing",
    write: {
      marker,
      eventName: "health_score_viewed",
      note:      "Fired via track() — should appear in the read below within ~3s",
    },
    read: {
      apiTokenConfigured: !!apiToken,
      sqlReachable,
      sqlError,
      markerFound,
      totalEventsLastHour: totalLastHour,
      recentEvents:        recentEvents.slice(0, 5),
    },
    verdict: env.ANALYTICS
      ? markerFound
        ? "✅ Analytics Engine is firing AND queryable end-to-end."
        : sqlReachable
          ? "⚠️ Binding fires + SQL works, but our marker isn't visible yet (try again in 30s)."
          : sqlError?.includes("CLOUDFLARE_API_TOKEN")
            ? "⚠️ track() fires, but no API token to verify by SQL. Add CLOUDFLARE_API_TOKEN with Account Analytics:Read to read events back."
            : `⚠️ Write fires, read failed: ${sqlError}`
      : "❌ ANALYTICS binding not available to this worker.",
  });
}
