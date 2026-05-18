// Supabase Edge Function — daily-cost-monitor
//
// Runs once a day to:
//   • Detect Plaid orphans (cancelled-sub users with live Items)
//   • Check cost thresholds: Plaid item count, Supabase DB size, Resend usage
//   • Find users with too many Plaid Items (>5 default)
//   • Email the platform admin a summary when anything fires
//
// Each (metric, threshold, month) tuple fires AT MOST once via the
// cost_alert_history dedup ledger — so a count that sits above the line
// for 30 days produces one email, not 30.
//
// Deployment:
//   supabase functions deploy daily-cost-monitor --no-verify-jwt
//
// Scheduling:
//   Supabase Dashboard → Edge Functions → daily-cost-monitor →
//   "Schedule invocations", `0 13 * * *` (13:00 UTC daily).
//
// Auth model: same shared-secret-bearer pattern as nightly-retention.
// `COST_MONITOR_TRIGGER_SECRET` must be present in the request as
// `Authorization: Bearer <secret>`. Everything else → 404 (anti-enumeration).

// @ts-expect-error - Deno URL import; resolves at runtime in the Supabase Edge runtime
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

declare const Deno: {
  env: { get(key: string): string | undefined };
  serve: (handler: (req: Request) => Promise<Response>) => void;
};

// ── Thresholds (mirror lib/admin/metrics — keep in sync if you change them) ─
const PLAID_ITEM_ALERT_THRESHOLDS = [500, 1000, 2000];
const ITEMS_PER_USER_ALERT_THRESHOLD = 5;
const RESEND_PLAN_LIMIT = 3000;
const EMAIL_USAGE_ALERT_PCT = 0.80;
const SUPABASE_DB_SIZE_FREE_LIMIT_BYTES = 500 * 1024 * 1024;   // 500 MB
const SUPABASE_DB_SIZE_PRO_LIMIT_BYTES  = 7 * 1024 * 1024 * 1024; // 7 GB (alert at, not 8 GB ceiling)

interface Alert {
  metric:    string;
  threshold: number;
  observed:  number;
  message:   string;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function currentPeriodMonth(): string {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function formatBytes(n: number): string {
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

Deno.serve(async (req: Request): Promise<Response> => {
  // ── Auth ─────────────────────────────────────────────────────────────────
  const provided = req.headers.get("authorization");
  const expected = Deno.env.get("COST_MONITOR_TRIGGER_SECRET");
  if (!expected) return new Response("Server not configured", { status: 500 });
  if (!provided || !provided.startsWith("Bearer ")) return new Response(null, { status: 404 });
  if (!constantTimeEqual(provided.slice(7), expected)) return new Response(null, { status: 404 });

  // ── Setup ────────────────────────────────────────────────────────────────
  const SUPABASE_URL              = Deno.env.get("SUPABASE_URL");
  const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const RESEND_API_KEY            = Deno.env.get("RESEND_API_KEY");
  const ADMIN_ALERT_EMAIL         = Deno.env.get("ADMIN_ALERT_EMAIL") ?? Deno.env.get("ADMIN_EMAIL");
  const RESEND_FROM_EMAIL         = Deno.env.get("RESEND_FROM_EMAIL") ?? "noreply@makeitcompound.com";

  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    return new Response("Missing Supabase env", { status: 500 });
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const startedAt = new Date().toISOString();
  const periodMonth = currentPeriodMonth();
  const alerts: Alert[] = [];

  try {
    // ── 0. Housekeeping: flip stale pending invitations → expired ─────────
    // (See migration 0028 — function exists but had no caller until now.)
    const { error: expireErr } = await supabase.rpc("expire_stale_client_invitations");
    if (expireErr) console.error("[cost-monitor] expire_stale_client_invitations:", expireErr.message);

    // ── 1. Plaid orphan detection ─────────────────────────────────────────
    const { data: orphans, error: orphanErr } = await supabase.rpc("detect_plaid_orphans");
    if (orphanErr) console.error("[cost-monitor] detect_plaid_orphans:", orphanErr.message);
    const orphanCount = (orphans ?? []).length;
    if (orphanCount > 0) {
      alerts.push({
        metric:    "plaid_orphans",
        threshold: 1,
        observed:  orphanCount,
        message:   `${orphanCount} Plaid item(s) belong to cancelled-subscription users. Review at /admin/orphaned-items.`,
      });
    }

    // ── 2. Plaid item count thresholds ────────────────────────────────────
    const { count: activeItems } = await supabase
      .from("plaid_items")
      .select("id", { count: "exact", head: true })
      .eq("status", "active");
    for (const t of PLAID_ITEM_ALERT_THRESHOLDS) {
      if ((activeItems ?? 0) >= t) {
        const should = await shouldFire(supabase, "plaid_items_count", t, periodMonth);
        if (should) {
          alerts.push({
            metric:    "plaid_items_count",
            threshold: t,
            observed:  activeItems ?? 0,
            message:   `Active Plaid Items crossed ${t}: ${activeItems ?? 0}. Estimated extra monthly cost since previous tier.`,
          });
        }
      }
    }

    // ── 3. DB size ────────────────────────────────────────────────────────
    const { data: dbSize } = await supabase.rpc("db_size_bytes");
    const dbBytes = typeof dbSize === "number" ? dbSize : 0;
    if (dbBytes >= SUPABASE_DB_SIZE_FREE_LIMIT_BYTES) {
      const should = await shouldFire(supabase, "db_size_free_breached", SUPABASE_DB_SIZE_FREE_LIMIT_BYTES, periodMonth);
      if (should) {
        alerts.push({
          metric:    "db_size_free_breached",
          threshold: SUPABASE_DB_SIZE_FREE_LIMIT_BYTES,
          observed:  dbBytes,
          message:   `Supabase DB exceeded free-tier 500 MB cap: ${formatBytes(dbBytes)}. If you're not on Pro yet, upgrade now.`,
        });
      }
    }
    if (dbBytes >= SUPABASE_DB_SIZE_PRO_LIMIT_BYTES) {
      const should = await shouldFire(supabase, "db_size_pro_warning", SUPABASE_DB_SIZE_PRO_LIMIT_BYTES, periodMonth);
      if (should) {
        alerts.push({
          metric:    "db_size_pro_warning",
          threshold: SUPABASE_DB_SIZE_PRO_LIMIT_BYTES,
          observed:  dbBytes,
          message:   `Supabase DB at ${formatBytes(dbBytes)} — within 1 GB of Pro 8 GB ceiling. Plan retention/archival.`,
        });
      }
    }

    // ── 4. Email send usage ───────────────────────────────────────────────
    const { data: emailRow } = await supabase
      .from("email_send_counters")
      .select("count")
      .eq("period_month", periodMonth)
      .maybeSingle();
    const sends = emailRow?.count ?? 0;
    if (sends / RESEND_PLAN_LIMIT >= EMAIL_USAGE_ALERT_PCT) {
      const should = await shouldFire(supabase, "email_usage_pct", EMAIL_USAGE_ALERT_PCT * 100, periodMonth);
      if (should) {
        alerts.push({
          metric:    "email_usage_pct",
          threshold: EMAIL_USAGE_ALERT_PCT * 100,
          observed:  sends,
          message:   `Resend sends at ${sends.toLocaleString()} / ${RESEND_PLAN_LIMIT.toLocaleString()} (${((sends / RESEND_PLAN_LIMIT) * 100).toFixed(1)}%) for ${periodMonth}.`,
        });
      }
    }

    // ── 5. Per-user outliers ──────────────────────────────────────────────
    const { data: outliers } = await supabase
      .rpc("users_over_item_threshold", { p_threshold: ITEMS_PER_USER_ALERT_THRESHOLD });
    if ((outliers ?? []).length > 0) {
      const top = (outliers ?? []).slice(0, 5).map((o: { user_id: string; items_count: number }) =>
        `${o.user_id.slice(0, 8)}…: ${o.items_count} items`).join(", ");
      const should = await shouldFire(supabase, "items_per_user_outlier", ITEMS_PER_USER_ALERT_THRESHOLD, periodMonth);
      if (should) {
        alerts.push({
          metric:    "items_per_user_outlier",
          threshold: ITEMS_PER_USER_ALERT_THRESHOLD,
          observed:  (outliers ?? []).length,
          message:   `${(outliers ?? []).length} user(s) have >${ITEMS_PER_USER_ALERT_THRESHOLD} active Plaid Items. Top: ${top}.`,
        });
      }
    }

    // ── 6. Email the admin if anything fired ──────────────────────────────
    let emailSent = false;
    if (alerts.length > 0 && RESEND_API_KEY && ADMIN_ALERT_EMAIL) {
      const html = renderAlertEmail(alerts);
      const resp = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${RESEND_API_KEY}`,
          "Content-Type":  "application/json",
        },
        body: JSON.stringify({
          from:    `Make It Compound <${RESEND_FROM_EMAIL}>`,
          to:      [ADMIN_ALERT_EMAIL],
          subject: `[Cost monitor] ${alerts.length} alert(s) — ${periodMonth}`,
          html,
        }),
      });
      emailSent = resp.ok;
      if (!resp.ok) {
        console.error("[cost-monitor] Resend send failed:", resp.status, await resp.text());
      }

      // Persist the dedup rows so the same threshold doesn't refire this month.
      for (const a of alerts) {
        await supabase
          .from("cost_alert_history")
          .insert({
            metric:       a.metric,
            threshold:    a.threshold,
            observed:     a.observed,
            period_month: periodMonth,
          })
          .then(() => undefined, () => undefined); // ignore unique-constraint conflicts
      }
    }

    return Response.json({
      ok:          true,
      startedAt,
      finishedAt:  new Date().toISOString(),
      orphanCount,
      alerts:      alerts.map((a) => ({ metric: a.metric, observed: a.observed })),
      emailSent,
    });
  } catch (err) {
    console.error("[cost-monitor] threw:", err instanceof Error ? err.message : err);
    return Response.json({ ok: false, startedAt, error: "exception" }, { status: 500 });
  }
});

async function shouldFire(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  metric: string,
  threshold: number,
  periodMonth: string,
): Promise<boolean> {
  const { data } = await supabase
    .from("cost_alert_history")
    .select("id")
    .eq("metric", metric)
    .eq("threshold", threshold)
    .eq("period_month", periodMonth)
    .maybeSingle();
  return !data;
}

function renderAlertEmail(alerts: Alert[]): string {
  const rows = alerts.map((a) => `
    <tr>
      <td style="padding:8px 12px;border-bottom:1px solid #f1f5f9;font-family:monospace;font-size:12px;color:#475569">${a.metric}</td>
      <td style="padding:8px 12px;border-bottom:1px solid #f1f5f9;font-size:13px;color:#1A1A18">${a.message}</td>
    </tr>`).join("");
  return `
<!DOCTYPE html>
<html><body style="font-family:sans-serif;background:#FAF8F4;margin:0;padding:32px 16px">
  <div style="max-width:680px;margin:0 auto;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 1px 4px rgba(0,0,0,.06)">
    <div style="background:#085041;padding:20px 28px">
      <span style="font-size:16px;font-weight:700;color:#fff">Make It <span style="color:#EF9F27">Compound</span> · cost monitor</span>
    </div>
    <div style="padding:24px 28px">
      <h1 style="margin:0 0 12px;font-size:18px;color:#1A1A18">${alerts.length} alert(s) fired</h1>
      <p style="margin:0 0 16px;font-size:13px;color:#475569;line-height:1.6">
        Each row will not re-fire this month. Open the admin overview to investigate.
      </p>
      <table style="width:100%;border-collapse:collapse;font-size:13px">
        <thead><tr style="background:#f8fafc;text-align:left">
          <th style="padding:8px 12px;text-transform:uppercase;letter-spacing:.05em;font-size:11px;color:#64748b">Metric</th>
          <th style="padding:8px 12px;text-transform:uppercase;letter-spacing:.05em;font-size:11px;color:#64748b">Detail</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  </div>
</body></html>`.trim();
}
