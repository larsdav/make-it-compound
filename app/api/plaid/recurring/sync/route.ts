/**
 * POST /api/plaid/recurring/sync
 *
 * Body: { itemId?: string }
 *   - itemId given → sync that one Plaid item (ownership-checked)
 *   - itemId omitted → sync every active Plaid item for the caller
 *
 * On-demand trigger for Plaid's /transactions/recurring/get. Normally
 * recurring streams sync from the RECURRING_TRANSACTIONS webhook (and once
 * at initial link); this endpoint lets you pull on demand to SEE what Plaid
 * detects live — handy during rollout/QA. Returns the freshly-stored streams
 * so the response itself shows the result.
 *
 * COST NOTE — Recurring Transactions is billed per connected account/month
 * (a subscription, not per-call), so manual triggers don't add marginal
 * cost beyond the monthly fee. We still rate-limit to avoid hammering Plaid.
 *
 * COMPOUND PLUS GATE (2026-07-10) — bank-powered recurring/bill-stream sync
 * is a Plus feature (lib/plaid/recurring.ts double-gates the same way). A
 * base-tier caller gets 402 `plus_required` before any rate-limit/DB work,
 * mirroring the other Plus-gated REST routes (e.g. /api/ask, /api/funds/holdings).
 */

import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { ledgerForUser } from "@/lib/db/ledger";
import { validateBody } from "@/lib/validate";
import { rateLimit, rateLimitKv } from "@/lib/rate-limit";
import { syncRecurringStreams } from "@/lib/plaid/recurring";
import { classifyPlaidError } from "@/lib/plaid";
import { isPlusTier, PLUS_REQUIRED_CODE } from "@/lib/billing/tier";
import { apiError, unauthorized, rateLimited } from "@/lib/api-error";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.plaid.recurring.sync" });

const schema = z.object({
  itemId: z.string().min(1).max(200).optional(),
});

function getIp(req: NextRequest): string {
  return (
    req.headers.get("cf-connecting-ip") ??
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown"
  );
}

export async function POST(req: NextRequest) {
  const user = await getApiUser();
  if (!user) return unauthorized();

  const env = await getEnvAsync();

  // Compound Plus gate (2026-07-10) — bank-powered recurring/bill-stream sync
  // is a Plus feature. Checked before the rate limit + any DB work so a
  // base-tier caller gets a clean 402 instead of burning their rate-limit
  // budget on a call that would no-op anyway (lib/plaid/recurring.ts also
  // double-gates the underlying sync, so this is belt-and-suspenders — but
  // the route should never even attempt the call for a base user).
  if (!(await isPlusTier(user.id, env))) {
    return apiError(402, "Bank-powered recurring/bill-stream sync is a Compound Plus feature.", {
      code: PLUS_REQUIRED_CODE,
    });
  }

  const kvBinding = (env as unknown as { KV_CACHE?: import("@cloudflare/workers-types").KVNamespace }).KV_CACHE;

  // 10 manual syncs / 5 min / user — generous for QA, prevents a loop.
  const limit = kvBinding
    ? await rateLimitKv(kvBinding, `plaid-recurring-sync:${user.id}`, 10, 5 * 60_000)
    : rateLimit(`plaid-recurring-sync:${user.id}`, 10, 5 * 60_000);
  if (!limit.allowed) {
    const retryAfter = Math.max(1, Math.ceil((limit.resetAt - Date.now()) / 1000));
    return rateLimited(retryAfter, "Too many recurring-sync attempts. Try again shortly.");
  }

  const parsed = await validateBody(req, schema);
  if (!parsed.ok) return parsed.response;
  const { itemId } = parsed.data;

  // Resolve which items to sync — scoped to the caller in every case.
  let itemIds: string[];
  if (itemId) {
    const item = await env.DB_CORE
      .prepare("SELECT item_id, user_id FROM plaid_items WHERE item_id = ? LIMIT 1")
      .bind(itemId)
      .first<{ item_id: string; user_id: string }>();
    // 404 not 403 — anti-enumeration posture, same as the rest of the app.
    if (!item || item.user_id !== user.id) return new NextResponse(null, { status: 404 });
    itemIds = [item.item_id];
  } else {
    const rows = await env.DB_CORE
      .prepare("SELECT item_id FROM plaid_items WHERE user_id = ? AND status != 'disconnected'")
      .bind(user.id)
      .all<{ item_id: string }>();
    itemIds = (rows.results ?? []).map((r) => r.item_id);
  }

  if (itemIds.length === 0) {
    return NextResponse.json({ ok: true, itemsSynced: 0, streams: [], message: "No connected banks to sync." });
  }

  // Sync each item inline so the response reflects live Plaid data.
  let upserted = 0;
  let tombstoned = 0;
  const errors: { itemId: string; error: string }[] = [];
  for (const id of itemIds) {
    try {
      const stats = await syncRecurringStreams(id, env);
      upserted += stats.upserted;
      tombstoned += stats.tombstoned;
    } catch (err) {
      const info = classifyPlaidError(err);
      log.error("recurring_manual_sync_failed", { itemId: id, code: info.errorCode });
      errors.push({ itemId: id, error: info.userMessage });
    }
  }

  // Read back the stored streams so the caller can inspect what Plaid found.
  const { results: streams } = await ledgerForUser(user.id, env)
    .prepare(
      `SELECT plaid_stream_id, stream_type, merchant_name, description,
              status, frequency, average_amount_cents, last_amount_cents,
              pfc_primary, pfc_detailed, merchant_entity_id, first_date, last_date
       FROM recurring_streams
       WHERE user_id = ?
       ORDER BY stream_type, average_amount_cents DESC`,
    )
    .bind(user.id)
    .all();

  // All items failed → surface the first error rather than a misleading 200.
  if (errors.length === itemIds.length) {
    return apiError(502, errors[0]?.error ?? "Recurring sync failed.", {
      code: "recurring_sync_failed",
      issues: errors,
    });
  }

  return NextResponse.json({
    ok:          true,
    itemsSynced: itemIds.length - errors.length,
    upserted,
    tombstoned,
    errors:      errors.length > 0 ? errors : undefined,
    streams:     streams ?? [],
  });
}
