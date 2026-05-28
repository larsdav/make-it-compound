import { NextResponse, type NextRequest } from "next/server";
import { getApiUser } from "@/lib/auth/api-user";
import { getEnvAsync } from "@/lib/cf-context";
import { enqueueSync } from "@/lib/queue/sync-queue";
import { logger } from "@/lib/log";

const log = logger.child({ module: "api.admin.plaid.backfill" });

/**
 * POST /api/admin/plaid/backfill
 * Body: { userId?: string }  — defaults to the caller's own user id
 *
 * Resets cursor=NULL on every active plaid_items row for the target user
 * and enqueues a manual sync per item. On next process tick, incrementalSync
 * sees cursor IS NULL and falls through to initialSync, which now pulls
 * 24 months of history. upsertTransactions is idempotent on
 * plaid_transaction_id and COALESCEs category_id, so existing rows survive.
 */
export async function POST(request: NextRequest) {
  const user = await getApiUser();
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const env = await getEnvAsync();
  const profile = await env.DB_CORE
    .prepare("SELECT role FROM profiles WHERE id = ? LIMIT 1")
    .bind(user.id)
    .first<{ role: string }>();
  const adminEmail = process.env.ADMIN_EMAIL?.toLowerCase();
  const userEmail  = user.email?.toLowerCase();
  if (profile?.role !== "admin" || !adminEmail || userEmail !== adminEmail) {
    return NextResponse.json({ error: "Not authorized" }, { status: 403 });
  }

  let body: { userId?: string } = {};
  try { body = (await request.json()) as { userId?: string }; } catch (err) { log.warn("body_parse_failed", { err }); }
  const targetUserId = body.userId ?? user.id;

  const { results: items } = await env.DB_CORE
    .prepare(
      `SELECT id, item_id FROM plaid_items
       WHERE user_id = ? AND status = 'active'`,
    )
    .bind(targetUserId)
    .all<{ id: string; item_id: string }>();

  if (!items || items.length === 0) {
    return NextResponse.json({ enqueued: 0, items: [], reason: "no_active_items" });
  }

  // Batch the cursor resets into a single D1 transaction — N round-trips
  // collapse to one. The enqueueSync calls are independent and run in
  // parallel so the response time scales with the slowest, not the sum.
  await env.DB_CORE.batch(
    items.map((item) =>
      env.DB_CORE
        .prepare(
          `UPDATE plaid_items SET cursor = NULL,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
           WHERE id = ?`,
        )
        .bind(item.id),
    ),
  );

  const enqueued = await Promise.all(items.map(async (item) => {
    const res = await enqueueSync({
      plaidItemId: item.item_id,
      userId:      targetUserId,
      trigger:     "manual",
    });
    return {
      plaidItemId:   item.item_id,
      jobId:         res.jobId,
      alreadyQueued: !res.enqueued,
    };
  }));

  await env.DB_AUDIT
    .prepare(
      `INSERT INTO audit_log (id, user_id, action, metadata)
       VALUES (?, ?, 'plaid.history_backfill', ?)`,
    )
    .bind(
      crypto.randomUUID(),
      user.id,
      JSON.stringify({ target_user_id: targetUserId, item_count: items.length }),
    )
    .run();

  return NextResponse.json({ enqueued: enqueued.length, items: enqueued });
}
